import { getMarketTicker, resolveLiveUsdInrRate, formatInrFirstPnl } from '../utils/marketUtils';
import { computeCamarillaLevels, formatCamarillaPrice } from '../utils/camarillaUtils';
import { computeDailyFibonacciLevels } from '../utils/fibonacciUtils';
import { getDailySessionAnchor } from '../utils/dailyAnchorUtils';
import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { MarketTicker, TradingMode, SniperSignal, SniperActiveTrade, SniperLogEntry, SniperExposureMode, SniperScalpTier, AiAnalysisResult, SniperExecutionTriggerMode, SniperStrategyMode } from '../types';
import { CamarillaPriceGauge } from './CamarillaPriceGauge';
import { ProfitLadder } from './ProfitLadder';
import { usePortfolio } from '../context/PortfolioContext';
import { useAiMatrixCorrelation, evaluateLockedSignalValidity } from '../context/AiMatrixCorrelationContext';
import { useCapitalAllocation } from '../context/CapitalAllocationContext';
import { useLayoutPriority } from '../context/LayoutPriorityContext';
import { useControlState } from '../context/ControlStateContext';
import { useGlobalTrading, normalizePairKey, getPairSpec, roundPriceToPairTick, computePairCoinQty } from '../context/GlobalTradingContext';
import {
  computeAntiWhipsawMinSlDistance,
  isMajorAtrPair,
  isTier1WhitelistedPerp,
  MAX_AUTO_PERP_SPREAD_PCT,
  MAX_CONCURRENT_PERP_POSITIONS,
  TIER1_PERP_LIQUIDITY_WHITELIST,
} from '../utils/pairSpecs';
import { computeStrategyTargetLadderLevels } from '../utils/profitLadder';
import { evaluateGate8DirectionalConfluence } from '../utils/gate8Confluence';
import { CollapsibleTierPanel } from './CollapsibleTierPanel';
import { evaluateUnifiedGates } from '../utils/unifiedConfluence';
import {
  getStrategyContextProfile,
  normalizeStrategyContextId,
  resolveEffectiveDailyRiskCap,
} from '../utils/strategyContext';
import { BtcStrategyReportModal } from './BtcStrategyReportModal';
import { MicroQualityPanel } from './MicroQualityPanel';
import { PaSniperPerformancePanel } from './PaSniperPerformancePanel';
import { useSl70OptionRescueStatus } from '../hooks/useSl70OptionRescueStatus';
import {
  SniperModeBar,
  MarketRegimePanel,
  ActivePositionPanel,
} from './SniperInstitutionalPanels';
import type {
  DirectionalBias as RegimeDirectionalBias,
  SignalLifecycleStatus,
} from '../utils/regimeGates';
import { 
  Crosshair, 
  Zap, 
  Shield,
  ShieldCheck, 
  CheckCircle2, 
  TrendingUp, 
  TrendingDown, 
  Activity, 
  ArrowRight, 
  Check, 
  X, 
  Target,
  Compass,
  ArrowDown,
  ArrowUp,
  MapPin,
  Clock,
  Cpu,
  RefreshCw,
  Radio,
  ChevronDown,
  ChevronUp,
  Trash2,
  Landmark,
  CheckCircle,
  XCircle,
  AlertTriangle,
  ShieldAlert,
  Terminal,
  FileText,
} from 'lucide-react';

function normalizePerpSymbol(sym?: string): string {
  const upper = String(sym || '').toUpperCase().trim();
  if (!upper) return '';
  if (upper.endsWith('USD') && !upper.endsWith('USDT')) {
    return `${upper}T`;
  }
  return upper;
}

interface IntradaySniperEngineProps {
  markets: Record<string, MarketTicker>;
  selectedSymbol: string;
  setSelectedSymbol: (sym: string) => void;
  tradingMode: TradingMode;
  currentSignal: SniperSignal;
  activeTrade: SniperActiveTrade | null;
  isAutoSniperEnabled: boolean;
  setIsAutoSniperEnabled: (val: boolean) => void;
  isExecuting: boolean;
  tradeLogs: SniperLogEntry[];
  onExecuteSniperTrade: () => void;
  onCloseSniperTrade: (reason?: string) => void;
  onClearTradeLogs?: () => void;
  currencyPrefix?: string;
  exchangeRate?: number;
  packetGap?: number;
  directionMode?: 'AUTO' | 'LONG' | 'SHORT';
  setDirectionMode?: (mode: 'AUTO' | 'LONG' | 'SHORT') => void;
  exposureMode?: SniperExposureMode;
  setExposureMode?: (mode: SniperExposureMode) => void;
  scalpTier?: SniperScalpTier;
  setScalpTier?: (tier: SniperScalpTier) => void;
  aiAnalysis?: AiAnalysisResult | null;
  isAiLoading?: boolean;
  onRefreshAiAnalysis?: (symbol: string, timeframe: string) => Promise<void>;
  signalSource?: 'COMMAND_CENTER' | 'QUANT_ALGO';
  setSignalSource?: (source: 'COMMAND_CENTER' | 'QUANT_ALGO') => void;
  isLiveApiAuthenticated?: boolean;
  onOpenSettings?: () => void;
  isSignalStandby?: boolean;
  onConfirmSignal?: () => void;
  onRefreshSignal?: () => void;
  pairCooldowns?: Record<string, number>;
  consecutiveStopsCount?: number;
  circuitBreakerTripped?: boolean;
  circuitBreakerReason?: string | null;
  dailyLossPercent?: number;
  postSlCooldownUntilMs?: number;
  onResetCircuitBreaker?: () => void;
  simulate5mCandleClose?: (symbol: string, forcedClose?: number) => void;
  clearPairCooldown?: (symbol: string) => void;
  bypassHtfFilter?: boolean;
  setBypassHtfFilter?: (val: boolean) => void;
  executionTriggerMode?: SniperExecutionTriggerMode;
  setExecutionTriggerMode?: (mode: SniperExecutionTriggerMode) => void;
  cycleRealizedPnL?: number;
  harvestTargetHit?: boolean;
  cycleWindowRemaining?: string;
  isTransitionWindow?: boolean;
  harvestWindowPauseEnabled?: boolean;
  setHarvestWindowPauseEnabled?: (val: boolean) => void;
  isHarvestWindowClockActive?: boolean;
  manualLotSize?: number | null;
  setManualLotSize?: (lot: number | null) => void;
  pendingLimitOrder?: {
    orderId?: string;
    symbol: string;
    side: 'LONG' | 'SHORT';
    limitPrice: number;
    lotSize: number;
    contracts: number;
    placedAtMs: number;
    expiresAtMs: number;
    mode: TradingMode;
  } | null;
  onCancelPendingLimitOrder?: () => void;
  sniperStrategyMode?: SniperStrategyMode;
  setSniperStrategyMode?: (mode: SniperStrategyMode) => void;
  candles5m?: any[];
  candles15m?: any[];
  candles1h?: any[];
  candles4h?: any[];
  serverGateEvaluation?: any;
  activeSymbolGap?: number;
}

const LiveFiveMinCountdown: React.FC = React.memo(() => {
  const [label, setLabel] = useState<string>(() => {
    const ms = 300000 - (Date.now() % 300000);
    return `${String(Math.floor(ms / 60000)).padStart(2, '0')}:${String(Math.floor((ms % 60000) / 1000)).padStart(2, '0')} to close`;
  });

  useEffect(() => {
    const update = () => {
      const ms = 300000 - (Date.now() % 300000);
      setLabel(`${String(Math.floor(ms / 60000)).padStart(2, '0')}:${String(Math.floor((ms % 60000) / 1000)).padStart(2, '0')} to close`);
    };
    const interval = setInterval(update, 1000);
    return () => clearInterval(interval);
  }, []);

  return <>{label}</>;
});

interface SignalFreshnessHeaderBadgeProps {
  effectiveSignalTimestamp: number;
  signalGenTimeFormatted: string;
  activeSignalValidity: ReturnType<typeof evaluateLockedSignalValidity>;
  canRefresh: boolean;
  onRefresh: () => void;
}

const SignalFreshnessHeaderBadge: React.FC<SignalFreshnessHeaderBadgeProps> = React.memo(({
  effectiveSignalTimestamp,
  signalGenTimeFormatted,
  activeSignalValidity,
  canRefresh,
  onRefresh,
}) => {
  const [ageTick, setAgeTick] = useState<number>(() => Date.now());

  useEffect(() => {
    const interval = setInterval(() => setAgeTick(Date.now()), 1000);
    return () => clearInterval(interval);
  }, []);

  const signalAgeFormatted = useMemo(() => {
    const elapsedSec = Math.max(0, Math.floor((ageTick - effectiveSignalTimestamp) / 1000));
    const mins = Math.floor(elapsedSec / 60);
    const secs = elapsedSec % 60;
    return mins > 0 ? `${mins}m ${String(secs).padStart(2, '0')}s` : `${secs}s`;
  }, [ageTick, effectiveSignalTimestamp]);

  return (
    <>
      <span className="badge-delta badge-delta-standby font-mono-numbers">
        Gen: {signalGenTimeFormatted} ({signalAgeFormatted} ago)
      </span>
      <span
        className={`badge-delta font-mono-numbers ${
          activeSignalValidity.breachType === 'TP1_COMPLETED' || activeSignalValidity.breachType === 'TP4_COMPLETED'
            ? 'badge-delta-live'
            : activeSignalValidity.status === 'OVERDUE'
            ? 'badge-delta-danger'
            : activeSignalValidity.status === 'AGING'
            ? 'badge-delta-paper'
            : 'badge-delta-live'
        }`}
        title={activeSignalValidity.reason || 'Locked signal freshness'}
      >
        {activeSignalValidity.breachType === 'SL_INVALIDATED'
          ? `✕ SL HIT · SETUP INVALIDATED${(activeSignalValidity.cooldownRemainingSec || 0) > 0 ? ` (${activeSignalValidity.cooldownRemainingSec}s)` : ''}`
          : activeSignalValidity.breachType === 'TP1_COMPLETED' || activeSignalValidity.breachType === 'TP4_COMPLETED'
          ? `✓ TP1 REACHED · SETUP COMPLETED${(activeSignalValidity.cooldownRemainingSec || 0) > 0 ? ` (${activeSignalValidity.cooldownRemainingSec}s)` : ''}`
          : activeSignalValidity.status === 'OVERDUE'
          ? '⚠ OVERDUE · STALE SETUP'
          : activeSignalValidity.status === 'AGING'
          ? `◐ AGING (${signalAgeFormatted})`
          : `● FRESH (${signalAgeFormatted})`}
      </span>
      {canRefresh && (
        <button
          type="button"
          onClick={onRefresh}
          className="btn-delta-sm btn-danger"
          title="Re-anchor locked signal levels to live market price"
        >
          <RefreshCw className="w-3 h-3" />
          <span>Refresh Signal</span>
        </button>
      )}
    </>
  );
});

export const IntradaySniperEngine: React.FC<IntradaySniperEngineProps> = React.memo(({
  markets,
  selectedSymbol,
  setSelectedSymbol,
  tradingMode,
  currentSignal,
  activeTrade: propActiveTrade,
  isAutoSniperEnabled: _propAutoSniperEnabled,
  setIsAutoSniperEnabled: _propSetIsAutoSniperEnabled,
  isExecuting,
  tradeLogs,
  onExecuteSniperTrade,
  onCloseSniperTrade,
  onClearTradeLogs,
  currencyPrefix = '$',
  exchangeRate = 1,
  packetGap = 350,
  directionMode = 'AUTO',
  setDirectionMode,
  exposureMode: propExposureMode,
  setExposureMode: propSetExposureMode,
  scalpTier: propScalpTier,
  setScalpTier: propSetScalpTier,
  aiAnalysis,
  isAiLoading = false,
  onRefreshAiAnalysis,
  signalSource = 'COMMAND_CENTER',
  setSignalSource,
  isLiveApiAuthenticated = false,
  onOpenSettings,
  isSignalStandby = false,
  onConfirmSignal,
  onRefreshSignal,
  pairCooldowns = {},
  consecutiveStopsCount = 0,
  circuitBreakerTripped = false,
  circuitBreakerReason = null,
  dailyLossPercent = 0,
  postSlCooldownUntilMs = 0,
  onResetCircuitBreaker,
  simulate5mCandleClose,
  clearPairCooldown,
  bypassHtfFilter = false,
  setBypassHtfFilter,
  executionTriggerMode = 'CANDLE_CLOSE',
  setExecutionTriggerMode,
  cycleRealizedPnL = 0,
  harvestTargetHit = false,
  cycleWindowRemaining = '30m 00s',
  isTransitionWindow = false,
  harvestWindowPauseEnabled = false,
  setHarvestWindowPauseEnabled: _setHarvestWindowPauseEnabled,
  isHarvestWindowClockActive: _isHarvestWindowClockActive = false,
  manualLotSize,
  setManualLotSize,
  pendingLimitOrder,
  onCancelPendingLimitOrder,
  sniperStrategyMode = 'UNIFIED_MTF_PULLBACK',
  setSniperStrategyMode,
  candles5m: propCandles5m,
  candles15m: propCandles15m,
  candles1h: propCandles1h,
  candles4h: propCandles4h,
  serverGateEvaluation: propServerGateEvaluation,
  activeSymbolGap: propActiveSymbolGap,
}) => {
  const {
    autoPilotByPair,
    toggleAutoPilotForPair,
    autoHedgeTriggerR,
    postSlCooldownByPair,
    serverGateEvaluation: ctxServerGateEvaluation,
  } = useGlobalTrading();
  const canonicalSelectedPair = normalizePairKey(selectedSymbol);
  const isAutoSniperEnabled = Boolean(autoPilotByPair[canonicalSelectedPair]);
  const setIsAutoSniperEnabled = (val: boolean) => {
    void toggleAutoPilotForPair(selectedSymbol, val);
  };
  const activeStrategyMode = sniperStrategyMode || currentSignal.sniperStrategyMode || 'UNIFIED_MTF_PULLBACK';
  const activeStrategyContextId = normalizeStrategyContextId(activeStrategyMode);
  const activeStrategyContext = getStrategyContextProfile(activeStrategyContextId);
  const isEma921Mode = activeStrategyContextId === 'EMA_9_21_MOMENTUM_5M';
  const isPaSniper25Mode = activeStrategyContextId === 'PA_SNIPER_25';
  const isCamarilla25Mode = !isPaSniper25Mode && activeStrategyContextId === 'CAMARILLA_SNAPBACK_25';
  const isSmcFvgMode = activeStrategyContextId === 'SMC_FVG_SWEEP';
  const isPaper = tradingMode === 'PAPER';
  const isBypassActive = Boolean(isPaper && (bypassHtfFilter || currentSignal.riskChecks.bypassActive));
  const isLiveUnverified = tradingMode === 'LIVE' && !isLiveApiAuthenticated;
  const {
    lockedActiveSignal,
    signalValidity: contextSignalValidity,
    refreshLockedSignal,
    directionalBias,
    directionalSide,
    directionalStrengthPct,
  } = useAiMatrixCorrelation();
  const {
    isHydrated,
    allowCounterTrendScalps,
    setAllowCounterTrendScalps,
    autoHedgeShieldArmed,
    sl70OptionRescueArmed,
    autoRegimeEnabled,
    setAutoRegimeEnabled,
    regimeTimeframe,
    setRegimeTimeframe,
    autoRegimeState,
    cloudSyncSnapshot,
    reconcileWithExchange,
    isReconcilingExchange,
    toggleAuto,
    strategyTargets,
  } = useControlState();
  const { getActivePairForPosition: getActiveSl70RescuePair } = useSl70OptionRescueStatus(6000);
  const activeSelectedSl70Rescue = getActiveSl70RescuePair(canonicalSelectedPair);
  const {
    defaultLotSize,
    lotSizingMode,
    capitalAllocationMode,
    globalLeverage,
    maxRiskPerTradePct,
    maxLeverageCap,
    marginMode,
    leverageSyncLocked,
    setLotSizingMode,
    getContractsCount,
    resolveEffectiveContractsForPair,
  } = useCapitalAllocation();
  const {
    availableBalance,
    availableMargin,
    totalEquity,
    totalPortfolioRealizedPnlUsd,
    positions,
    positionMismatchWarning,
    clearPositionMismatchWarning,
  } = usePortfolio();
  const { effectiveCompact, syncGeneration, globalTargetExpanded } = useLayoutPriority();

  const [localExposureMode, setLocalExposureMode] = useState<SniperExposureMode>('MACRO');
  const [localStandbyAfterExit, setLocalStandbyAfterExit] = useState<boolean>(false);
  const [selectedTimeframe, setSelectedTimeframe] = useState<string>('5m');
  const [isAiDiagnosticsOpen, setIsAiDiagnosticsOpen] = useState<boolean>(false);
  const [cooldownRemainingSec, setCooldownRemainingSec] = useState<number>(0);
  const [validityTick, setValidityTick] = useState<number>(() => Date.now());
  const [isStrategyReportOpen, setIsStrategyReportOpen] = useState<boolean>(false);

  useEffect(() => {
    if (effectiveCompact || globalTargetExpanded === false) {
      setIsAiDiagnosticsOpen(false);
    } else if (globalTargetExpanded === true) {
      setIsAiDiagnosticsOpen(true);
    }
  }, [effectiveCompact, syncGeneration, globalTargetExpanded]);

  useEffect(() => {
    const interval = setInterval(() => {
      setValidityTick(Date.now());
    }, 5000);
    return () => clearInterval(interval);
  }, []);

  const currentPairCooldown = pairCooldowns[selectedSymbol] || 0;
  const isPairInCooldown = Date.now() < currentPairCooldown;

  useEffect(() => {
    if (!isPairInCooldown) {
      setCooldownRemainingSec(0);
      return;
    }
    const update = () => {
      const rem = Math.max(0, Math.ceil((currentPairCooldown - Date.now()) / 1000));
      setCooldownRemainingSec(rem);
    };
    update();
    const interval = setInterval(update, 1000);
    return () => clearInterval(interval);
  }, [currentPairCooldown, isPairInCooldown]);

  const exposureMode: SniperExposureMode = propExposureMode || currentSignal.exposureMode || localExposureMode;
  const handleSetExposureMode = (mode: SniperExposureMode) => {
    setLocalExposureMode(mode);
    setLocalStandbyAfterExit(false);
    if (onConfirmSignal) onConfirmSignal();
    if (propSetExposureMode) propSetExposureMode(mode);
  };

  const curMarket = getMarketTicker(markets, selectedSymbol);
  const livePrice = curMarket.markPrice;

  // Dynamically resolve live USD/INR exchange rate from Delta Exchange India market feeds (fallback to active currency rate)
  const { rate: liveUsdInrRate, source: fxSource } = useMemo(
    () => resolveLiveUsdInrRate(markets, exchangeRate),
    [markets, exchangeRate]
  );

  // Real-time price movement flash indicator
  const [priceFlash, setPriceFlash] = useState<'UP' | 'DOWN' | null>(null);
  const prevPriceRef = useRef<number>(livePrice);

  useEffect(() => {
    if (prevPriceRef.current !== livePrice) {
      const dir = livePrice > prevPriceRef.current ? 'UP' : 'DOWN';
      setPriceFlash(dir);
      const timer = setTimeout(() => setPriceFlash(null), 600);
      prevPriceRef.current = livePrice;
      return () => clearTimeout(timer);
    }
  }, [livePrice]);

  // Signal & Position Direction Resolution (strictly unified with global directionalBias when staging)
  const effectiveSignal: 'LONG' | 'SHORT' = propActiveTrade
    ? propActiveTrade.signal === 'SHORT'
      ? 'SHORT'
      : 'LONG'
    : directionalSide === 'SHORT'
    ? 'SHORT'
    : directionalSide === 'LONG'
    ? 'LONG'
    : currentSignal.signal;
  const isShort = effectiveSignal === 'SHORT';

  // Single Source of Truth Daily Session Anchor (Delta Exchange India UTC 00:00)
  const dailyAnchor = useMemo(
    () => getDailySessionAnchor(curMarket, livePrice),
    [curMarket, livePrice]
  );

  // Compute live Camarilla Pivot levels (H1–H6, L1–L6) for HUD reference display
  const computedCamarilla = useMemo(() => {
    return computeCamarillaLevels(
      curMarket,
      effectiveSignal,
      selectedTimeframe,
      undefined,
      dailyAnchor
    ).camarilla;
  }, [curMarket, effectiveSignal, selectedTimeframe, dailyAnchor]);
  const camarilla = propActiveTrade?.camarilla || currentSignal.camarilla || computedCamarilla;

  const fmtPrice = (val: number) => {
    const decimals = livePrice < 1 ? 4 : livePrice < 10 ? 3 : 2;
    return val.toLocaleString(undefined, {
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
    });
  };

  // ═══════════════════════════════════════════════════════════
  // POSITION & DYNAMIC TARGET HYDRATION GATES:
  // 1. Stale Level Clearance on Inactive / Standby Signals:
  //    - If no active trade is running AND the signal is inactive, rejected by risk checks,
  //      below 75% conviction, or in 'STANDBY / SCANNING':
  //      * Reset Entry, Stop Loss, and TP1–TP4 display prices to "---"
  //      * Clear target distance and percentage indicators to "---"
  //      * Set Target Trajectory continuum bar and progress indicators to 0% standby
  //      * Keep active Camarilla reference levels (H4, H3, L3, L4, H5, L5) visible on HUD
  // 2. Dynamic Target Hydration:
  //    - Only populate Entry, SL, and TP1–TP4 when a new signal meets >= 75% conviction
  //      and passes all pre-entry risk protection gates (or while an active position is open).
  // ═══════════════════════════════════════════════════════════
  // UNIFIED ACTIVE TRACKED PERPETUAL POSITION SELECTOR
  // Binds immediately to any open perpetual position in positions/livePositions
  // falling back to staged signal preview ONLY when 0 open contracts exist.
  // ═══════════════════════════════════════════════════════════
  const effectiveActiveTrade = useMemo(() => {
    if (isLiveUnverified) return null;
    const normSelected = normalizePerpSymbol(selectedSymbol);
    if (
      propActiveTrade &&
      propActiveTrade.status !== 'CLOSED' &&
      !['STOPPED_OUT', 'COMPLETED', 'REVERSED', 'TIME_EXIT'].includes(propActiveTrade.tradeStatus) &&
      normalizePerpSymbol(propActiveTrade.symbol) === normSelected
    ) {
      return propActiveTrade;
    }
    const activePerps = (Array.isArray(positions) ? positions : []).filter((p) => {
      const sym = String(p.product_symbol || p.rawSymbol || p.symbol || '').toUpperCase();
      const isOpt =
        p.contract_type === 'call_options' ||
        p.contract_type === 'put_options' ||
        sym.startsWith('C-') ||
        sym.startsWith('P-');
      if (isOpt) return false;
      const rawSize = Math.abs(Number(p.size ?? 0));
      const rawContracts = Math.abs(Number(p.contracts ?? 0));
      return rawSize > 0 || rawContracts > 0;
    });

    if (activePerps.length === 0) return null;

    const matched = activePerps.find(
      (p) => normalizePerpSymbol(p.product_symbol || p.rawSymbol || p.symbol) === normSelected
    );
    if (!matched) return null;

    const rawSym = String(matched.product_symbol || matched.rawSymbol || matched.symbol || selectedSymbol).toUpperCase();
    const sideStr = String(matched.side || '').toUpperCase();
    const side: 'LONG' | 'SHORT' =
      sideStr === 'SHORT' || sideStr === 'SELL' || Number(matched.signedSize ?? matched.size ?? 0) < 0
        ? 'SHORT'
        : 'LONG';

    const rawAbsSize = Math.abs(Number(matched.size ?? 0));
    const rawContracts = Math.abs(Number(matched.contracts ?? 0));
    const pairSpec = getPairSpec(rawSym);
    const cVal = Number(matched.contractValue || pairSpec.contractSize);
    const coinSize = rawContracts > 0 && Math.abs(rawAbsSize - rawContracts) < 1e-6 && cVal < 1
      ? rawContracts * cVal
      : rawAbsSize > 0
      ? rawAbsSize
      : rawContracts * cVal;
    const contracts = rawContracts > 0 ? rawContracts : Math.max(1, Math.round(coinSize / Math.max(1e-9, cVal)));
    const entryPx = Number(matched.entryPrice ?? matched.entry_price ?? livePrice);
    const slDist = entryPx * 0.0028;

    return {
      id: matched.id || `pos-${rawSym}`,
      symbol: rawSym,
      side,
      direction: side,
      signal: side,
      lotSize: coinSize,
      remainingSize: coinSize,
      contractsCount: contracts,
      entryPrice: entryPx,
      currentPrice: livePrice > 0 ? livePrice : entryPx,
      initialStopLoss: Number(matched.stopLoss ?? 0) > 0 ? Number(matched.stopLoss) : (side === 'SHORT' ? entryPx + slDist : entryPx - slDist),
      currentStopLoss: Number(matched.stopLoss ?? 0) > 0 ? Number(matched.stopLoss) : (side === 'SHORT' ? entryPx + slDist : entryPx - slDist),
      tp1: Number(matched.takeProfit ?? 0) > 0 ? Number(matched.takeProfit) : (side === 'SHORT' ? entryPx - slDist * 1.25 : entryPx + slDist * 1.25),
      tp2: side === 'SHORT' ? entryPx - slDist * 2.0 : entryPx + slDist * 2.0,
      tp3: side === 'SHORT' ? entryPx - slDist * 2.75 : entryPx + slDist * 2.75,
      tp4: side === 'SHORT' ? entryPx - slDist * 3.5 : entryPx + slDist * 3.5,
      tradeStatus: 'ACTIVE',
      status: 'OPEN',
      openedAt: matched.openedAt || Date.now(),
      unrealizedPnlUsd: side === 'LONG' ? (livePrice - entryPx) * coinSize : (entryPx - livePrice) * coinSize,
      unrealisedProfitUsd: side === 'LONG' ? (livePrice - entryPx) * coinSize : (entryPx - livePrice) * coinSize,
      bookedProfitUsd: 0,
      adoptedFromExchange: true,
    } as any;
  }, [isLiveUnverified, propActiveTrade, positions, selectedSymbol, livePrice]);

  const activeTrade = effectiveActiveTrade;

  const isPositionOpen = Boolean(
    activeTrade &&
    activeTrade.status !== 'CLOSED' &&
    !['STOPPED_OUT', 'COMPLETED', 'REVERSED', 'TIME_EXIT'].includes(activeTrade.tradeStatus)
  );
  const isTradeForSelected = Boolean(isPositionOpen);

  // Detect position exit and immediately wipe levels to "---"
  const prevTradeIdRef = useRef<string | null>(isTradeForSelected && activeTrade ? activeTrade.id : null);
  useEffect(() => {
    const curId = isTradeForSelected && activeTrade ? activeTrade.id : null;
    if (prevTradeIdRef.current && !curId) {
      setLocalStandbyAfterExit(true);
    } else if (curId) {
      setLocalStandbyAfterExit(false);
    }
    prevTradeIdRef.current = curId;
  }, [isTradeForSelected, activeTrade]);

  const effectiveStandby = Boolean(
    !isAutoSniperEnabled && !isTradeForSelected && (isSignalStandby || localStandbyAfterExit || currentSignal.isStandby)
  );

  const effectiveExposureMode: SniperExposureMode = isTradeForSelected && activeTrade
    ? (activeTrade.exposureMode || exposureMode)
    : exposureMode;
  const activeScalpTier: SniperScalpTier = isTradeForSelected && activeTrade
    ? (activeTrade.scalpTier || (activeTrade.exposureMode === 'MICRO_15' ? 'TIER_15' : activeTrade.exposureMode === 'MICRO_25' ? 'TIER_25' : 'TIER_50'))
    : (propScalpTier || currentSignal.scalpTier || (isEma921Mode ? 'TIER_15' : (isPaSniper25Mode || isCamarilla25Mode) ? 'TIER_25' : effectiveExposureMode === 'MICRO_15' ? 'TIER_15' : effectiveExposureMode === 'MICRO_25' ? 'TIER_25' : 'TIER_50'));
  const isMicro15 = activeScalpTier === 'TIER_15' || effectiveExposureMode === 'MICRO_15' || isEma921Mode;
  const isMicro25 = !isMicro15 && (activeScalpTier === 'TIER_25' || effectiveExposureMode === 'MICRO_25' || isPaSniper25Mode || isCamarilla25Mode);
  const isMicro50 = !isMicro15 && !isMicro25;
  const isMicroScalp = isMicro15 || isMicro25 || isMicro50;

  const calculatedRiskLotSize = currentSignal.lotSize > 0 ? currentSignal.lotSize : defaultLotSize;
  const effectiveLotSize = isTradeForSelected && activeTrade
    ? activeTrade.lotSize
    : typeof manualLotSize === 'number' && manualLotSize > 0
    ? manualLotSize
    : calculatedRiskLotSize;
  const effectiveContractsCount =
    typeof manualLotSize === 'number' && manualLotSize > 0
      ? getContractsCount(selectedSymbol, effectiveLotSize)
      : (currentSignal.contractsCount ?? getContractsCount(selectedSymbol, effectiveLotSize));
  const selectedPairSpec = getPairSpec(selectedSymbol);
  const cleanSymbolBase = selectedPairSpec.baseAsset;
  const lotStep = selectedPairSpec.contractSize;
  const effectiveCoinQty = computePairCoinQty(Math.max(1, effectiveContractsCount || 1), selectedSymbol);
  const deltaPrice = (isMicro15 ? 15 : isMicro25 ? 25 : 50) / Math.max(1e-9, effectiveCoinQty);

  const isSignalEntryInScale =
    currentSignal.entryPrice > 0 &&
    (!currentSignal.symbol || normalizePerpSymbol(currentSignal.symbol) === normalizePerpSymbol(selectedSymbol)) &&
    (livePrice <= 0 ||
      (currentSignal.entryPrice / livePrice >= 0.4 && currentSignal.entryPrice / livePrice <= 2.5));

  // Dynamic Trade Parameters Calculation anchored to selected pair's live mark price & PAIR_SPECS
  const plannedEntry = roundPriceToPairTick(
    isSignalEntryInScale ? currentSignal.entryPrice : livePrice,
    selectedSymbol
  );

  const plannedSlFloor = computeAntiWhipsawMinSlDistance({
    symbol: selectedSymbol,
    entryPrice: plannedEntry,
    atr14: Number(currentSignal.camarilla?.atr5m || 0),
  });
  const plannedSlDist = plannedEntry > 0 ? Math.max(plannedSlFloor.minSlDistance, selectedPairSpec.tickSize * 4) : 0;
  const plannedStopLoss = roundPriceToPairTick(
    isShort ? plannedEntry + plannedSlDist : plannedEntry - plannedSlDist,
    selectedSymbol
  );

  const plannedStrategyLevels = computeStrategyTargetLadderLevels({
    side: isShort ? 'SHORT' : 'LONG',
    entryPrice: plannedEntry,
    contracts: Math.max(1, effectiveContractsCount || 1),
    symbol: selectedSymbol,
    strategyType: isMicro15
      ? 'PERP_MICRO_15'
      : isPaSniper25Mode
      ? 'PERP_PA_SNIPER_25'
      : isCamarilla25Mode
      ? 'PERP_CAMARILLA_25'
      : isMicro25
      ? 'PERP_PA_SNIPER_25'
      : isSmcFvgMode
      ? 'PERP_SMC_FVG_SWEEP'
      : 'PERP_STANDARD_50',
    usdInrRate: liveUsdInrRate,
  });

  const plannedTp1 = plannedStrategyLevels.tp1;
  const plannedTp2 = plannedStrategyLevels.tp2;
  const plannedTp3 = plannedStrategyLevels.tp3;
  const plannedTp4 = plannedStrategyLevels.tp4;

  const matchingLockedSnapshot =
    !isTradeForSelected &&
    lockedActiveSignal &&
    normalizePerpSymbol(lockedActiveSignal.symbol) === normalizePerpSymbol(selectedSymbol) &&
    lockedActiveSignal.direction === effectiveSignal &&
    (livePrice <= 0 ||
      (lockedActiveSignal.entryPrice / livePrice >= 0.4 && lockedActiveSignal.entryPrice / livePrice <= 2.5))
      ? lockedActiveSignal
      : null;

  const rawEffectiveEntry = isTradeForSelected && activeTrade
    ? activeTrade.entryPrice
    : matchingLockedSnapshot && matchingLockedSnapshot.entryPrice > 0
    ? matchingLockedSnapshot.entryPrice
    : isSignalEntryInScale
    ? currentSignal.entryPrice
    : plannedEntry;
  const effectiveEntry = rawEffectiveEntry > 0 ? roundPriceToPairTick(rawEffectiveEntry, selectedSymbol) : 0;

  const isSignalSlInScale =
    currentSignal.initialStopLoss > 0 &&
    (!currentSignal.symbol || normalizePerpSymbol(currentSignal.symbol) === normalizePerpSymbol(selectedSymbol)) &&
    (effectiveEntry <= 0 ||
      (currentSignal.initialStopLoss / effectiveEntry >= 0.4 && currentSignal.initialStopLoss / effectiveEntry <= 2.5));

  const rawEffectiveInitialStopLoss = isTradeForSelected && activeTrade
    ? (activeTrade.initialStopLoss || activeTrade.currentStopLoss)
    : matchingLockedSnapshot && matchingLockedSnapshot.stopLoss > 0
    ? matchingLockedSnapshot.stopLoss
    : isSignalSlInScale
    ? currentSignal.initialStopLoss
    : plannedStopLoss;
  const effectiveInitialStopLoss =
    rawEffectiveInitialStopLoss > 0 ? roundPriceToPairTick(rawEffectiveInitialStopLoss, selectedSymbol) : 0;

  const rawEffectiveStopLoss = isTradeForSelected && activeTrade
    ? (activeTrade.hybridRunnerTrailSl || activeTrade.currentStopLoss || activeTrade.initialStopLoss)
    : effectiveInitialStopLoss;
  const effectiveStopLoss = rawEffectiveStopLoss > 0 ? roundPriceToPairTick(rawEffectiveStopLoss, selectedSymbol) : 0;

  const syncedSniperLadder = useMemo(
    () =>
      computeStrategyTargetLadderLevels({
        side: isShort ? 'SHORT' : 'LONG',
        entryPrice: effectiveEntry,
        contracts: Math.max(1, effectiveContractsCount || 1),
        symbol: selectedSymbol,
        stopLoss: effectiveInitialStopLoss,
        slDistance:
          effectiveEntry > 0 && effectiveInitialStopLoss > 0 && Math.abs(effectiveEntry - effectiveInitialStopLoss) >= selectedPairSpec.tickSize
            ? Math.abs(effectiveEntry - effectiveInitialStopLoss)
            : undefined,
        atr5m: currentSignal.camarilla?.atr5m,
        strategyType: isMicro15
          ? 'PERP_MICRO_15'
          : isPaSniper25Mode
          ? 'PERP_PA_SNIPER_25'
          : isCamarilla25Mode
          ? 'PERP_CAMARILLA_25'
          : isMicro25
          ? 'PERP_PA_SNIPER_25'
          : isSmcFvgMode
          ? 'PERP_SMC_FVG_SWEEP'
          : 'PERP_STANDARD_50',
        usdInrRate: liveUsdInrRate,
      }),
    [
      isShort,
      effectiveEntry,
      effectiveInitialStopLoss,
      effectiveContractsCount,
      selectedSymbol,
      selectedPairSpec.tickSize,
      currentSignal.camarilla?.atr5m,
      isMicro15,
      isMicro25,
      liveUsdInrRate,
    ]
  );

  const effectiveTp1 = syncedSniperLadder.tp1 > 0 ? syncedSniperLadder.tp1 : plannedTp1;
  const effectiveTp2 = syncedSniperLadder.tp2 > 0 ? syncedSniperLadder.tp2 : plannedTp2;
  const effectiveTp3 = syncedSniperLadder.tp3 > 0 ? syncedSniperLadder.tp3 : plannedTp3;
  const effectiveTp4 = syncedSniperLadder.tp4 > 0 ? syncedSniperLadder.tp4 : plannedTp4;

  const effectiveSignalTimestamp = isTradeForSelected && activeTrade
    ? activeTrade.openedAt
    : matchingLockedSnapshot?.timestamp || currentSignal.timestamp || validityTick;

  const activeSignalValidity = useMemo(() => {
    if (matchingLockedSnapshot) {
      return contextSignalValidity;
    }
    return evaluateLockedSignalValidity(
      {
        direction: effectiveSignal,
        entryPrice: effectiveEntry,
        stopLoss: effectiveStopLoss,
        tp1: effectiveTp1,
        tp4: effectiveTp4,
        timestamp: effectiveSignalTimestamp,
      },
      livePrice,
      validityTick,
      isTradeForSelected
    );
  }, [
    matchingLockedSnapshot,
    contextSignalValidity,
    effectiveSignal,
    effectiveEntry,
    effectiveStopLoss,
    effectiveTp1,
    effectiveTp4,
    effectiveSignalTimestamp,
    livePrice,
    validityTick,
    isTradeForSelected,
  ]);

  const isInvalidated = Boolean(
    !isTradeForSelected &&
      (activeSignalValidity.breachType === 'SL_INVALIDATED' ||
        activeSignalValidity.breachType === 'TP1_COMPLETED' ||
        activeSignalValidity.breachType === 'TP4_COMPLETED')
  );
  const isOverdue = Boolean(!isTradeForSelected && activeSignalValidity.status === 'OVERDUE');
  const isOverdueOnly = Boolean(isOverdue && !isInvalidated);
  const narrowCprOverrideActive = Boolean(
    currentSignal.riskChecks?.narrowCprOverrideActive ||
    currentSignal.isNarrow5mCpr ||
    currentSignal.isNarrow5mCprAutoRouted
  );
  const isWideCprBlocked = Boolean(
    !isEma921Mode &&
    currentSignal.camarilla?.isWideCpr &&
    !narrowCprOverrideActive &&
    !isBypassActive
  );
  const isMarginCapBlocked = currentSignal.riskChecks?.marginUtilizationSafe === false;
  const isAntiChopBlocked = !isEma921Mode && isMicro15 && currentSignal.riskChecks?.microAntiChopPassed === false;

  // Dynamic Strategy-Specific Pre-Entry Gates (Single Source of Truth across Trading Desk, Sniper Engine, and AI Command):
  const effectiveSymbolGap = propActiveSymbolGap ?? packetGap ?? 350;
  const sniperAvailMarginUsd =
    Number(availableMargin || availableBalance || 0) ||
    (tradingMode === 'LIVE' ? 135.95 : 1000);
  const sniperTotalEquityUsd = Math.max(
    sniperAvailMarginUsd,
    Number(totalEquity || availableBalance || sniperAvailMarginUsd)
  );
  const sniperDailyNetPnlUsd = Number(totalPortfolioRealizedPnlUsd ?? 0);
  const sniperDailyRiskCap = useMemo(
    () =>
      resolveEffectiveDailyRiskCap({
        dailyNetPnlUsd: sniperDailyNetPnlUsd,
        walletEquityUsd: sniperTotalEquityUsd,
        configuredMaxRiskPct: maxRiskPerTradePct,
      }),
    [sniperDailyNetPnlUsd, sniperTotalEquityUsd, maxRiskPerTradePct]
  );

  const sniperAutoSizedPlan = useMemo(() => {
    const slDist = Math.max(
      effectiveEntry > 0 && effectiveStopLoss > 0 ? Math.abs(effectiveEntry - effectiveStopLoss) : 0,
      plannedSlDist,
      livePrice * 0.0045
    );
    const basePlan = resolveEffectiveContractsForPair({
      pair: canonicalSelectedPair,
      availableMarginUsd: sniperAvailMarginUsd,
      availableEquityUsd: sniperTotalEquityUsd,
      markPrice: livePrice,
      slDistanceUsd: slDist,
      leverage: globalLeverage,
    });
    if (capitalAllocationMode === 'fixed_lots') return basePlan;
    const recoveryRiskBudgetUsd = (sniperTotalEquityUsd * sniperDailyRiskCap.effectiveMaxRiskPct) / 100;
    const riskPerContract = slDist * selectedPairSpec.contractSize;
    const recoveryContracts =
      riskPerContract > 0
        ? Math.max(1, Math.floor(recoveryRiskBudgetUsd / riskPerContract))
        : basePlan.effectiveContracts;
    return {
      ...basePlan,
      effectiveContracts: Math.max(1, Math.min(basePlan.effectiveContracts, recoveryContracts)),
    };
  }, [
    resolveEffectiveContractsForPair,
    canonicalSelectedPair,
    sniperAvailMarginUsd,
    sniperTotalEquityUsd,
    livePrice,
    effectiveEntry,
    effectiveStopLoss,
    plannedSlDist,
    globalLeverage,
    capitalAllocationMode,
    sniperDailyRiskCap.effectiveMaxRiskPct,
    selectedPairSpec.contractSize,
  ]);

  const syncedGateContracts = Math.max(
    1,
    Math.round(
      isTradeForSelected && activeTrade
        ? activeTrade.contractsCount || effectiveContractsCount || 1
        : typeof manualLotSize === 'number' && manualLotSize > 0
        ? getContractsCount(selectedSymbol, manualLotSize)
        : sniperAutoSizedPlan.effectiveContracts || effectiveContractsCount || 1
    )
  );
  const syncedGateLotSize =
    isTradeForSelected && activeTrade && activeTrade.lotSize > 0
      ? activeTrade.lotSize
      : typeof manualLotSize === 'number' && manualLotSize > 0
      ? manualLotSize
      : computePairCoinQty(syncedGateContracts, canonicalSelectedPair);

  const micro5mCprVal = Number(
    (currentSignal as any).dualCpr?.cpr5mWidthPct ??
      currentSignal.cpr5mWidthPct ??
      currentSignal.camarilla?.cpr5mWidthPct ??
      (currentSignal.camarilla?.cprWidthRatio ? currentSignal.camarilla.cprWidthRatio * 100 : 0)
  );
  const candles5mArr = Array.isArray(propCandles5m) && propCandles5m.length > 0
    ? propCandles5m
    : Array.isArray((currentSignal as any)?.candles5m)
    ? (currentSignal as any).candles5m
    : [];
  const candles15mArr = Array.isArray(propCandles15m) && propCandles15m.length > 0
    ? propCandles15m
    : Array.isArray((currentSignal as any)?.candles15m)
    ? (currentSignal as any).candles15m
    : [];
  const candles1hArr = Array.isArray(propCandles1h) && propCandles1h.length > 0
    ? propCandles1h
    : Array.isArray((currentSignal as any)?.candles1h)
    ? (currentSignal as any).candles1h
    : [];
  const candles4hArr = Array.isArray(propCandles4h) && propCandles4h.length > 0
    ? propCandles4h
    : Array.isArray((currentSignal as any)?.candles4h)
    ? (currentSignal as any).candles4h
    : [];

  const activeSrvGate = propServerGateEvaluation ?? ctxServerGateEvaluation;
  const scopedSrvGate =
    activeSrvGate &&
    (!activeSrvGate.symbol || normalizePairKey(activeSrvGate.symbol) === canonicalSelectedPair)
      ? activeSrvGate
      : null;

  const unifiedSniperGatesRes = useMemo(() => {
    const rc = currentSignal?.riskChecks;
    const camSnap = currentSignal?.camarillaSnapback;
    const atr5mLive = Number(currentSignal?.camarilla?.atr5m || 0);
    const unifiedAdx = Number(
      (currentSignal as any)?.adx14 ??
        currentSignal?.regimeRouter?.adx14_15m ??
        rc?.adx15m ??
        0
    );
    const htfClose1h = Number(
      scopedSrvGate?.close1h ?? rc?.close1h ?? currentSignal?.regimeRouter?.mtfBias?.close1h ?? 0
    );
    const htfEma50_1h = Number(
      scopedSrvGate?.ema50_1h ?? rc?.ema50_1h ?? currentSignal?.regimeRouter?.mtfBias?.ema50_1h ?? 0
    );
    const isBelow1hEma50 = Boolean(
      scopedSrvGate?.isBelow1hEma50 ??
        rc?.htfBelow1hEma50 ??
        (htfClose1h > 0 && htfEma50_1h > 0 && htfClose1h < htfEma50_1h)
    );
    const hasBearish1hCrt = Boolean(
      scopedSrvGate?.hasBearish1hCrt ??
        rc?.hasBearish1hCrt ??
        String(scopedSrvGate?.crt1hBias || rc?.crt1hBias || '').toUpperCase() === 'BEARISH'
    );
    const pairSlTs = Number(postSlCooldownByPair?.[canonicalSelectedPair] || 0);
    const srvSlRemSec =
      scopedSrvGate?.postSlCooldownPair === canonicalSelectedPair
        ? Number(scopedSrvGate?.postSlCooldownRemainingSec || 0)
        : 0;

    return evaluateUnifiedGates(activeStrategyContextId, {
      symbol: canonicalSelectedPair,
      strategyMode: activeStrategyContextId,
      candles5m: candles5mArr,
      candles15m: candles15mArr,
      candles1h: candles1hArr,
      candles4h: candles4hArr,
      cpr5mWidthPct: micro5mCprVal > 0 ? micro5mCprVal : null,
      adx14: isPaSniper25Mode ? null : (unifiedAdx > 0 ? unifiedAdx : null),
      atr5m: isPaSniper25Mode ? null : (atr5mLive > 0 ? atr5mLive : null),
      markPrice: livePrice,
      side: effectiveSignal,
      entryPrice: effectiveEntry,
      stopLossPrice: effectiveStopLoss,
      walletBalance: sniperAvailMarginUsd,
      contracts: syncedGateContracts,
      lotSize: syncedGateLotSize,
      leverage: globalLeverage,
      dailyRiskCap: {
        ...sniperDailyRiskCap,
        dailyLossPct: Math.max(sniperDailyRiskCap.dailyLossPct, dailyLossPercent),
        isDailyLossBreakerTripped: Boolean(
          sniperDailyRiskCap.isDailyLossBreakerTripped || circuitBreakerTripped
        ),
        breakerReason: (circuitBreakerReason || sniperDailyRiskCap.breakerReason) ?? undefined,
      },
      configuredMaxRiskPct: maxRiskPerTradePct,
      isAuthReady: tradingMode === 'PAPER' || !isLiveUnverified,
      isFeedHealthy: effectiveSymbolGap <= 15_000,
      activeSymbolGap: effectiveSymbolGap,
      camarilla: !isPaSniper25Mode && camarilla
        ? {
            l3: Number(camarilla.l3 || 0),
            l4: Number(camarilla.l4 || 0),
            h3: Number(camarilla.h3 || 0),
            h4: Number(camarilla.h4 || 0),
            pdl: Number((camarilla as any).pdl || 0),
            pdh: Number((camarilla as any).pdh || 0),
            pivot: Number(camarilla.pivot || 0),
            isWideCpr: Boolean(camarilla.isWideCpr),
            cprWidthPct: Number(camarilla.cpr5mWidthPct ?? (camarilla as any).cprWidthPct ?? camarilla.cprWidthRatio ?? 0),
          }
        : null,
      camSnapbackEval: isPaSniper25Mode ? null : camSnap,
      precomputedPaEval: currentSignal?.paSniper ?? null,
      htfBelow1hEma50: isBelow1hEma50,
      hasBearish1hCrt,
      crt1hBias: (scopedSrvGate?.crt1hBias || rc?.crt1hBias || null) as any,
      cooldown: {
        pairCooldownUntilMs: Number(
          pairCooldowns?.[canonicalSelectedPair] || pairCooldowns?.[selectedSymbol] || 0
        ),
        postSlHitAtMs: pairSlTs,
        postSlCooldownRemainingSec: Math.max(srvSlRemSec, Number(rc?.postSlCooldownRemainingSec ?? 0)),
        postTpCooldownRemainingSec: Number(rc?.postTpCooldownRemainingSec ?? 0),
        daily3SlHalted: Boolean(rc?.daily3SlHalted),
        sl24hCount: Number(scopedSrvGate?.sl24hCount ?? rc?.sl24hCount ?? 0),
        nowMs: validityTick,
      },
      serverGateEvaluation: scopedSrvGate,
      deadChopAdxThreshold: scopedSrvGate?.deadChopAdxThreshold ?? 15.0,
      marketRegime: scopedSrvGate?.marketRegime ?? null,
    });
  }, [
    activeStrategyContextId,
    canonicalSelectedPair,
    selectedSymbol,
    candles5mArr,
    candles15mArr,
    candles1hArr,
    candles4hArr,
    micro5mCprVal,
    livePrice,
    effectiveSignal,
    effectiveEntry,
    effectiveStopLoss,
    sniperAvailMarginUsd,
    syncedGateContracts,
    syncedGateLotSize,
    globalLeverage,
    sniperDailyRiskCap,
    dailyLossPercent,
    circuitBreakerTripped,
    circuitBreakerReason,
    maxRiskPerTradePct,
    tradingMode,
    isLiveUnverified,
    effectiveSymbolGap,
    camarilla,
    currentSignal,
    scopedSrvGate,
    postSlCooldownByPair,
    pairCooldowns,
    validityTick,
  ]);

  const micro3GatesPassedCount = unifiedSniperGatesRes.passedCount;
  const micro3AllPassed = unifiedSniperGatesRes.allPassed;
  const activeStrategyGatesCount = unifiedSniperGatesRes.totalCount;
  const activeStrategyPassedCount = unifiedSniperGatesRes.passedCount;
  const activeStrategyAllGatesPassed = unifiedSniperGatesRes.allPassed;

  const swingAdxVal = Number(
    unifiedSniperGatesRes.sharedMetrics.adx14 ||
      currentSignal.riskChecks?.adx15m ||
      currentSignal.regimeRouter?.adx14_15m ||
      0
  );
  const swing4AllPassed = activeStrategyAllGatesPassed;

  const isGate1Fail = !isBypassActive && !activeStrategyAllGatesPassed;
  const isNoTradeRegime = isEma921Mode
    ? !isBypassActive && !micro3AllPassed
    : Boolean(currentSignal.regimeRouter?.isNoTrade && !isBypassActive);
  const isUtcCapBlocked = !isEma921Mode && (currentSignal.utcDayTradesCount ?? 0) >= 3 && !isBypassActive;
  const isPostSlBarsBlocked = !isEma921Mode && (currentSignal.postSlCooldownBarsRemaining ?? 0) > 0 && !isBypassActive;
  const isHardBlocked = Boolean(
    !isTradeForSelected &&
      (isEma921Mode
        ? isLiveUnverified || isInvalidated || isMarginCapBlocked || (!micro3AllPassed && !isBypassActive)
        : isLiveUnverified ||
          isOverdue ||
          isInvalidated ||
          isNoTradeRegime ||
          isUtcCapBlocked ||
          isPostSlBarsBlocked ||
          isWideCprBlocked ||
          isGate1Fail ||
          isMarginCapBlocked ||
          isAntiChopBlocked)
  );
  const isExecutionBlocked = Boolean(
    !isTradeForSelected &&
      (isHardBlocked || (!activeStrategyAllGatesPassed && !currentSignal.riskChecks.tradeApproved && !isBypassActive))
  );

  const liveAdx15m = swingAdxVal;
  const dynamicMaxAtrMult = liveAdx15m >= 20 ? 1.0 : 0.8;
  const activeGateStatusWhenBlocked = unifiedSniperGatesRes.statusBannerLabel;

  const blockSummaryLabel = isInvalidated
    ? activeSignalValidity.breachType === 'SL_INVALIDATED'
      ? 'INVALIDATED (SL HIT)'
      : 'COMPLETED (TP HIT)'
    : activeStrategyAllGatesPassed
    ? unifiedSniperGatesRes.statusBannerLabel
    : isUtcCapBlocked
    ? 'UTC CAP REACHED (3/3)'
    : isPostSlBarsBlocked
    ? `POST-SL COOLDOWN (${currentSignal.postSlCooldownBarsRemaining}B)`
    : isOverdueOnly
    ? 'BLOCKED (OVERDUE)'
    : unifiedSniperGatesRes.statusBannerLabel;

  const blockButtonPrimaryLabel = isInvalidated
    ? activeSignalValidity.breachType === 'SL_INVALIDATED'
      ? 'EXECUTION PAUSED · SL INVALIDATED (REFRESH)'
      : 'EXECUTION PAUSED · TARGET COMPLETED (REFRESH)'
    : isUtcCapBlocked
    ? 'DAILY UTC LIMIT REACHED (3/3 TRADES)'
    : isPostSlBarsBlocked
    ? `POST-SL COOLDOWN (${currentSignal.postSlCooldownBarsRemaining} BARS REMAINING)`
    : isOverdueOnly
    ? 'EXECUTION PAUSED · SIGNAL OVERDUE (REFRESH)'
    : `STANDBY · ${unifiedSniperGatesRes.statusBannerLabel}`;

  const blockGateStatusLabel = isInvalidated
    ? activeSignalValidity.breachType === 'SL_INVALIDATED'
      ? 'SL HIT · SETUP INVALIDATED'
      : 'TP REACHED · SETUP COMPLETED'
    : isUtcCapBlocked
    ? 'BLOCKED · 3/3 UTC DAILY LIMIT'
    : isPostSlBarsBlocked
    ? 'BLOCKED · 3-BAR POST-SL COOLDOWN'
    : isOverdueOnly
    ? 'SIGNAL OVERDUE · REFRESH SETUP'
    : unifiedSniperGatesRes.statusBannerLabel;

  const handleRefreshSignalAction = useCallback(() => {
    refreshLockedSignal();
    if (onRefreshSignal) onRefreshSignal();
    if (onConfirmSignal) onConfirmSignal();
  }, [refreshLockedSignal, onRefreshSignal, onConfirmSignal]);

  const isArmedConditional = Boolean(
    !isEma921Mode &&
      !isHardBlocked &&
      (currentSignal.riskChecks.executionStatus === 'ARMED_CONDITIONAL' ||
        (currentSignal.validation?.htfDivergenceWarning &&
          currentSignal.confidence >= 75 &&
          currentSignal.riskChecks.confidenceThresholdMet &&
          currentSignal.riskChecks.sufficientMargin &&
          currentSignal.riskChecks.riskLimitsNotBreached))
  );

  const isSignalConfirmedPass = isEma921Mode
    ? Boolean(!isLiveUnverified && !isInvalidated && (micro3AllPassed || isBypassActive) && (currentSignal.entryPrice > 0 || livePrice > 0))
    : Boolean(
        !isHardBlocked &&
          (!effectiveStandby || isAutoSniperEnabled || isBypassActive) &&
          (activeStrategyAllGatesPassed || isBypassActive || currentSignal.riskChecks.tradeApproved || isArmedConditional) &&
          (currentSignal.entryPrice > 0 || livePrice > 0)
      );

  const isTargetsHydrated = Boolean(
    isTradeForSelected ||
      (!isHardBlocked &&
        (isSignalConfirmedPass ||
          isBypassActive ||
          isArmedConditional ||
          activeStrategyAllGatesPassed))
  );

  const signalGenTimeFormatted = useMemo(() => {
    if (!(effectiveSignalTimestamp > 0)) return '--:--:--';
    return new Date(effectiveSignalTimestamp).toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    });
  }, [effectiveSignalTimestamp]);

  const fmtTargetPrice = (val: number) => (val > 0 ? `$${fmtPrice(val)}` : '---');
  const displayEntry = `${isShort ? '≤ ' : '≥ '}$${fmtPrice(effectiveEntry)}`;
  const displayStopLoss = `$${fmtPrice(effectiveStopLoss)}`;
  const displayTp1 = `$${fmtPrice(effectiveTp1)}`;
  const displayTp2 = `$${fmtPrice(effectiveTp2)}`;
  const displayTp3 = `$${fmtPrice(effectiveTp3)}`;
  const displayTp4 = `$${fmtPrice(effectiveTp4)}`;

  // ═══════════════════════════════════════════════════════════
  // REAL-TIME INR-FIRST PnL TELEMETRY CALCULATIONS
  // Primary: Indian Rupees (₹) in bold green/red · Secondary: (≈ $USD)
  // Recalculates tick-by-tick on every WebSocket markPrice update
  // ═══════════════════════════════════════════════════════════
  const liveOpenUnrealisedUsd = useMemo(() => {
    if (isLiveUnverified || !isTradeForSelected || !activeTrade) return 0;
    const entryPx = Number(activeTrade.entryPrice || 0);
    const remSize = Number(activeTrade.remainingSize > 0 ? activeTrade.remainingSize : activeTrade.lotSize || 0);
    if (entryPx <= 0 || remSize <= 0 || livePrice <= 0) {
      return Number(activeTrade.unrealizedPnlUsd || activeTrade.unrealisedProfitUsd || 0);
    }
    const isShortTrade = activeTrade.side === 'SHORT' || activeTrade.signal === 'SHORT';
    const rawDiff = isShortTrade
      ? (entryPx - livePrice) * remSize
      : (livePrice - entryPx) * remSize;
    return Number.isFinite(rawDiff) ? +rawDiff.toFixed(2) : (activeTrade.unrealisedProfitUsd || 0);
  }, [isLiveUnverified, isTradeForSelected, activeTrade, livePrice]);

  const bookedLadderRealisedUsd = useMemo(() => {
    if (isLiveUnverified) return 0;
    if (isTradeForSelected && activeTrade) {
      return +(activeTrade.bookedProfitUsd || 0).toFixed(2);
    }
    return 0;
  }, [isLiveUnverified, isTradeForSelected, activeTrade]);

  const totalSniperNetPnlUsd = +(liveOpenUnrealisedUsd + bookedLadderRealisedUsd).toFixed(2);

  // Zero Pre-Execution Projection Rule:
  // Only compute and display projected target profit once a trade is actively open and running in the market
  const ladderStageTargets = useMemo(() => {
    const lot = effectiveLotSize > 0 ? effectiveLotSize : 0.15;
    const calcAmt = (tpPrice: number, fallbackUsd: number) =>
      effectiveEntry > 0 && tpPrice > 0 ? +(Math.abs(tpPrice - effectiveEntry) * lot).toFixed(2) : fallbackUsd;

    const isM15 = isMicro15;
    const targets = {
      tp1: calcAmt(effectiveTp1, isM15 ? 3.75 : 12.50),
      tp2: calcAmt(effectiveTp2, isM15 ? 7.50 : 25.00),
      tp3: calcAmt(effectiveTp3, isM15 ? 11.25 : 37.50),
      tp4: calcAmt(effectiveTp4, isM15 ? 15.00 : 50.00),
      riskCap: isM15 ? 15 : 50,
    };

    const fmtClean = (amt: number) => {
      const inr = +(amt * liveUsdInrRate).toFixed(2);
      const inrStr = inr.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      const usdStr = amt.toFixed(2);
      return {
        usd: `+$${usdStr}`,
        inr: `₹${inrStr}`,
        display: `+$${usdStr} (₹${inrStr})`,
        amount: amt,
        inrAmount: inr,
        combined: `+$${usdStr} (₹${inrStr})`,
      };
    };

    return {
      tp1: fmtClean(targets.tp1),
      tp2: fmtClean(targets.tp2),
      tp3: fmtClean(targets.tp3),
      tp4: fmtClean(targets.tp4),
      finalUsd: targets.tp4,
      riskCapUsd: targets.riskCap,
      tierName: isM15 ? '$15 Target · 5m EMA 9/21 Cross' : '$50 Target · 15m MTF Pullback',
    };
  }, [isMicro15, liveUsdInrRate, effectiveLotSize, effectiveEntry, effectiveTp1, effectiveTp2, effectiveTp3, effectiveTp4]);

  const projectedTargetPnlUsd = useMemo(() => {
    if (isLiveUnverified || !isTradeForSelected || !activeTrade) return 0;
    if (effectiveTp4 > 0 && effectiveEntry > 0 && effectiveLotSize > 0) {
      return +(Math.abs(effectiveTp4 - effectiveEntry) * effectiveLotSize).toFixed(2);
    }
    if (isMicro15) return 15;
    if (isMicro50) return 50;
    return 0;
  }, [isLiveUnverified, isTradeForSelected, activeTrade, isMicro15, isMicro50, effectiveTp4, effectiveEntry, effectiveLotSize]);

  const targetGoalDisplay = useMemo(() => {
    const goalAmt = ladderStageTargets.finalUsd;
    const goalFmt = formatInrFirstPnl(goalAmt, liveUsdInrRate, { showPlusSign: true });
    return {
      formatted: `${goalFmt.combined} · 1.0:1 (Terminal Cap)`,
      value: goalFmt.combined,
      rr: '1.0:1 (Terminal Cap)',
    };
  }, [ladderStageTargets.finalUsd, liveUsdInrRate]);

  const sniperNetPnlFmt = formatInrFirstPnl(totalSniperNetPnlUsd, liveUsdInrRate, { showPlusSign: true });
  const sniperUnrealisedFmt = useMemo(() => {
    const baseFmt = formatInrFirstPnl(liveOpenUnrealisedUsd, liveUsdInrRate, { showPlusSign: true });
    if (
      tradingMode === 'LIVE' &&
      isTradeForSelected &&
      activeTrade &&
      typeof activeTrade.unrealizedPnlInr === 'number' &&
      Number.isFinite(activeTrade.unrealizedPnlInr)
    ) {
      const exactInr = activeTrade.unrealizedPnlInr;
      const isZero = exactInr === 0 || Object.is(exactInr, -0);
      const isPos = exactInr > 0;
      const isNeg = exactInr < 0;
      const sign = isPos ? '+' : isNeg ? '-' : '';
      const inrText = `${sign}₹${Math.abs(exactInr).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
      return {
        ...baseFmt,
        inrAmount: exactInr,
        inrText,
        combined: `${inrText} (≈ ${baseFmt.usdText})`,
        isZero,
        isPositive: isPos,
        isNegative: isNeg,
        sentimentClass: isPos ? 'text-[#10B981]' : isNeg ? 'text-[#F87171]' : 'text-[#E2E8F0]',
        badgeClass: isPos
          ? 'bg-[#0E1626] text-[#10B981] border-[#23324B]'
          : isNeg
          ? 'bg-[#0E1626] text-[#F87171] border-[#23324B]'
          : 'bg-[#0E1626] text-[#94A3B8] border-[#23324B]',
      };
    }
    return baseFmt;
  }, [liveOpenUnrealisedUsd, liveUsdInrRate, tradingMode, isTradeForSelected, activeTrade]);
  const sniperBookedFmt = formatInrFirstPnl(bookedLadderRealisedUsd, liveUsdInrRate, { showPlusSign: true });
  const sniperTargetProjectedFmt = formatInrFirstPnl(projectedTargetPnlUsd, liveUsdInrRate, { showPlusSign: true });

  const m12Fmt = ladderStageTargets.tp1;
  const m25Fmt = ladderStageTargets.tp2;
  const m37Fmt = ladderStageTargets.tp3;
  const m50Fmt = ladderStageTargets.tp4;

  // ═══════════════════════════════════════════════════════════
  // LIVE PRICE POSITION & TP TARGET CONTINUUM ANALYSIS
  // When no active trade is open, reset progress tracker & continuum to 0% (STANDBY / SCANNING)
  // When signal is unhydrated/standby, clear target distance and percentage indicators to "---"
  // ═══════════════════════════════════════════════════════════
  let activeTargetIndex: 1 | 2 | 3 | 4 = 1;
  let activeTargetPrice = isTargetsHydrated ? effectiveTp1 : 0;
  let targetProgressPct = 0; // 0 to 100% towards active target
  let distanceToTargetUsd = isTargetsHydrated && effectiveTp1 > 0 && effectiveEntry > 0
    ? +Math.abs(effectiveTp1 - effectiveEntry).toFixed(2)
    : 0;
  let distanceToTargetPct = isTargetsHydrated && effectiveEntry > 0
    ? +((distanceToTargetUsd / effectiveEntry) * 100).toFixed(2)
    : 0;
  let currentPriceZone = 'STANDBY_SCANNING';

  const base1to1Span = Math.abs(effectiveTp2 - effectiveEntry);
  const displacementTowardsBase = isShort
    ? (effectiveEntry - livePrice)
    : (livePrice - effectiveEntry);
  const progressTowardsBasePct = isTradeForSelected && isTargetsHydrated && base1to1Span > 0
    ? Math.min(100, Math.max(0, Math.round((displacementTowardsBase / base1to1Span) * 100)))
    : 0;

  if (isTradeForSelected && isTargetsHydrated) {
    if (isShort) {
      if (livePrice > effectiveStopLoss) {
        currentPriceZone = 'STOP_LOSS_BREACHED';
        activeTargetIndex = 1;
        activeTargetPrice = effectiveTp1;
        targetProgressPct = 0;
      } else if (livePrice > effectiveEntry) {
        currentPriceZone = 'DRAWDOWN_PRE_ENTRY';
        activeTargetIndex = 1;
        activeTargetPrice = effectiveTp1;
        distanceToTargetUsd = +(livePrice - effectiveTp1).toFixed(2);
        distanceToTargetPct = +((distanceToTargetUsd / livePrice) * 100).toFixed(2);
        targetProgressPct = 0;
      } else if (livePrice > effectiveTp1) {
        // Between Entry & TP1
        currentPriceZone = 'ENTRY_TO_TP1';
        activeTargetIndex = 1;
        activeTargetPrice = effectiveTp1;
        distanceToTargetUsd = +(livePrice - effectiveTp1).toFixed(2);
        distanceToTargetPct = +((distanceToTargetUsd / livePrice) * 100).toFixed(2);
        const totalSpan = effectiveEntry - effectiveTp1;
        const traversed = effectiveEntry - livePrice;
        targetProgressPct = totalSpan > 0 ? Math.min(100, Math.max(0, Math.round((traversed / totalSpan) * 100))) : 50;
      } else if (livePrice > effectiveTp2) {
        // Between TP1 & TP2
        currentPriceZone = 'TP1_TO_TP2';
        activeTargetIndex = 2;
        activeTargetPrice = effectiveTp2;
        distanceToTargetUsd = +(livePrice - effectiveTp2).toFixed(2);
        distanceToTargetPct = +((distanceToTargetUsd / livePrice) * 100).toFixed(2);
        const totalSpan = effectiveTp1 - effectiveTp2;
        const traversed = effectiveTp1 - livePrice;
        targetProgressPct = totalSpan > 0 ? Math.min(100, Math.max(0, Math.round((traversed / totalSpan) * 100))) : 50;
      } else if (livePrice > effectiveTp3) {
        // Between TP2 & TP3
        currentPriceZone = 'TP2_TO_TP3';
        activeTargetIndex = 3;
        activeTargetPrice = effectiveTp3;
        distanceToTargetUsd = +(livePrice - effectiveTp3).toFixed(2);
        distanceToTargetPct = +((distanceToTargetUsd / livePrice) * 100).toFixed(2);
        const totalSpan = effectiveTp2 - effectiveTp3;
        const traversed = effectiveTp2 - livePrice;
        targetProgressPct = totalSpan > 0 ? Math.min(100, Math.max(0, Math.round((traversed / totalSpan) * 100))) : 50;
      } else if (livePrice > effectiveTp4) {
        // Between TP3 & TP4
        currentPriceZone = 'TP3_TO_TP4';
        activeTargetIndex = 4;
        activeTargetPrice = effectiveTp4;
        distanceToTargetUsd = +(livePrice - effectiveTp4).toFixed(2);
        distanceToTargetPct = +((distanceToTargetUsd / livePrice) * 100).toFixed(2);
        const totalSpan = effectiveTp3 - effectiveTp4;
        const traversed = effectiveTp3 - livePrice;
        targetProgressPct = totalSpan > 0 ? Math.min(100, Math.max(0, Math.round((traversed / totalSpan) * 100))) : 50;
      } else {
        currentPriceZone = 'TP4_COMPLETED';
        activeTargetIndex = 4;
        activeTargetPrice = effectiveTp4;
        targetProgressPct = 100;
      }
    } else {
      // LONG Trajectory
      if (livePrice < effectiveStopLoss) {
        currentPriceZone = 'STOP_LOSS_BREACHED';
        activeTargetIndex = 1;
        activeTargetPrice = effectiveTp1;
        targetProgressPct = 0;
      } else if (livePrice < effectiveEntry) {
        currentPriceZone = 'DRAWDOWN_PRE_ENTRY';
        activeTargetIndex = 1;
        activeTargetPrice = effectiveTp1;
        distanceToTargetUsd = +(effectiveTp1 - livePrice).toFixed(2);
        distanceToTargetPct = +((distanceToTargetUsd / livePrice) * 100).toFixed(2);
        targetProgressPct = 0;
      } else if (livePrice < effectiveTp1) {
        // Between Entry & TP1
        currentPriceZone = 'ENTRY_TO_TP1';
        activeTargetIndex = 1;
        activeTargetPrice = effectiveTp1;
        distanceToTargetUsd = +(effectiveTp1 - livePrice).toFixed(2);
        distanceToTargetPct = +((distanceToTargetUsd / livePrice) * 100).toFixed(2);
        const totalSpan = effectiveTp1 - effectiveEntry;
        const traversed = livePrice - effectiveEntry;
        targetProgressPct = totalSpan > 0 ? Math.min(100, Math.max(0, Math.round((traversed / totalSpan) * 100))) : 50;
      } else if (livePrice < effectiveTp2) {
        // Between TP1 & TP2
        currentPriceZone = 'TP1_TO_TP2';
        activeTargetIndex = 2;
        activeTargetPrice = effectiveTp2;
        distanceToTargetUsd = +(effectiveTp2 - livePrice).toFixed(2);
        distanceToTargetPct = +((distanceToTargetUsd / livePrice) * 100).toFixed(2);
        const totalSpan = effectiveTp2 - effectiveTp1;
        const traversed = livePrice - effectiveTp1;
        targetProgressPct = totalSpan > 0 ? Math.min(100, Math.max(0, Math.round((traversed / totalSpan) * 100))) : 50;
      } else if (livePrice < effectiveTp3) {
        // Between TP2 & TP3
        currentPriceZone = 'TP2_TO_TP3';
        activeTargetIndex = 3;
        activeTargetPrice = effectiveTp3;
        distanceToTargetUsd = +(effectiveTp3 - livePrice).toFixed(2);
        distanceToTargetPct = +((distanceToTargetUsd / livePrice) * 100).toFixed(2);
        const totalSpan = effectiveTp3 - effectiveTp2;
        const traversed = livePrice - effectiveTp2;
        targetProgressPct = totalSpan > 0 ? Math.min(100, Math.max(0, Math.round((traversed / totalSpan) * 100))) : 50;
      } else if (livePrice < effectiveTp4) {
        // Between TP3 & TP4
        currentPriceZone = 'TP3_TO_TP4';
        activeTargetIndex = 4;
        activeTargetPrice = effectiveTp4;
        distanceToTargetUsd = +(effectiveTp4 - livePrice).toFixed(2);
        distanceToTargetPct = +((distanceToTargetUsd / livePrice) * 100).toFixed(2);
        const totalSpan = effectiveTp4 - effectiveTp3;
        const traversed = livePrice - effectiveTp3;
        targetProgressPct = totalSpan > 0 ? Math.min(100, Math.max(0, Math.round((traversed / totalSpan) * 100))) : 50;
      } else {
        currentPriceZone = 'TP4_COMPLETED';
        activeTargetIndex = 4;
        activeTargetPrice = effectiveTp4;
        targetProgressPct = 100;
      }
    }
  }

  const displayTargetInPlay = activeTargetPrice > 0
    ? `TP${activeTargetIndex} (${fmtTargetPrice(activeTargetPrice)})`
    : `TP1 (${fmtTargetPrice(effectiveTp1)})`;
  const displayDistance = activeTargetPrice > 0 && distanceToTargetUsd > 0
    ? `$${distanceToTargetUsd} (${distanceToTargetPct}%)`
    : `$${Math.abs(effectiveEntry - effectiveTp1).toFixed(2)} (${((Math.abs(effectiveEntry - effectiveTp1) / (effectiveEntry || 1)) * 100).toFixed(2)}%)`;

  const confidenceColor = {
    'Ultra Strong': 'bg-[#0E1626] border-[#23324B] text-[#10B981]',
    'Confluence Active': 'bg-[#1B283E] border-[#38BDF8]/60 text-[#38BDF8]',
    'Strong': 'bg-[#0E1626] border-[#23324B] text-[#10B981]',
    'Moderate': 'bg-[#0E1626] border-[#23324B] text-[#F59E0B]',
    'Weak': 'bg-[#0E1626] border-[#23324B] text-[#F59E0B]',
    'No Trade': 'bg-[#0E1626] border-[#23324B] text-[#F87171]',
  }[currentSignal.confidenceStatus] || 'bg-[#1B283E] border-[#38BDF8]/60 text-[#38BDF8]';

  // Helper for Target Status Badge
  const getTargetBadge = (targetNum: 1 | 2 | 3 | 4, _price: number) => {
    if (!isTradeForSelected) {
      return (
        <span className="text-[10px] text-[#94A3B8] font-mono-numbers px-1.5 py-0.5 rounded bg-[#0E1626] border border-[#23324B]">
          {isTargetsHydrated ? 'PRIMED' : 'STANDBY'}
        </span>
      );
    }

    const isHit = targetNum === 1 
      ? activeTrade?.tp1Hit 
      : targetNum === 2 
      ? activeTrade?.tp2Hit 
      : targetNum === 3 
      ? activeTrade?.tp3Hit 
      : activeTrade?.tp4Hit;

    if (isHit) {
      return (
        <span className="inline-flex items-center gap-1 text-[#10B981] font-bold text-[10px] bg-[#1B283E] px-1.5 py-0.5 rounded border border-[#23324B]">
          <Check className="w-3 h-3 text-[#10B981]" />
          <span>ACHIEVED</span>
        </span>
      );
    }

    if (activeTargetIndex === targetNum) {
      return (
        <span className="inline-flex items-center gap-1 text-[#38BDF8] font-bold text-[10px] bg-[#1B283E] px-2 py-0.5 rounded border border-[#38BDF8]/60">
          <Target className="w-3 h-3 text-[#38BDF8]" />
          <span>ACTIVE TARGET IN PLAY</span>
        </span>
      );
    }

    if (activeTargetIndex < targetNum) {
      return (
        <span className="text-[10px] text-[#64748B] font-mono-numbers px-1.5 py-0.5 rounded bg-[#0E1626] border border-[#23324B]">
          PENDING NEXT
        </span>
      );
    }

    return (
      <span className="text-[10px] text-[#10B981] font-mono-numbers">
        PASSED
      </span>
    );
  };

  const syncedPosForView = (cloudSyncSnapshot?.openPositions || []).find(
    (p) => normalizePerpSymbol(p.symbol) === normalizePerpSymbol(selectedSymbol)
  );
  const resolvedRegimeAdx = Number(autoRegimeState?.lastConfirmedAdx || swingAdxVal || 0);
  const resolvedRegimeBias: RegimeDirectionalBias =
    autoRegimeState?.directionalBias ||
    (directionalSide === 'LONG'
      ? 'BULLISH'
      : directionalSide === 'SHORT'
      ? 'BEARISH'
      : directionalBias === 'BULLISH'
      ? 'BULLISH'
      : directionalBias === 'BEARISH'
      ? 'BEARISH'
      : 'NEUTRAL');
  const hasActivePosForView = Boolean(syncedPosForView || (isTradeForSelected && activeTrade));
  const isSetupEligibleForView = Boolean(
    !isHardBlocked && (activeStrategyAllGatesPassed || currentSignal.riskChecks?.tradeApproved || isBypassActive)
  );
  const signalLifecycleForView: SignalLifecycleStatus = hasActivePosForView
    ? 'POSITION ACTIVE'
    : pendingLimitOrder || isExecuting
    ? 'ORDER PENDING'
    : isInvalidated
    ? 'INVALIDATED'
    : isAiLoading
    ? 'VALIDATING'
    : isSetupEligibleForView
    ? effectiveSignal === 'SHORT'
      ? 'SHORT SIGNAL'
      : 'LONG SIGNAL'
    : isHardBlocked || isNoTradeRegime
    ? 'NO TRADE'
    : 'WAITING';
  const activeStageNumForView = syncedPosForView
    ? syncedPosForView.profitLadderStage
    : activeTrade?.tp3Hit
    ? 3
    : activeTrade?.tp2Hit
    ? 2
    : activeTrade?.tp1Hit
    ? 1
    : 0;
  const stageLabelMapForView: Record<number, string> = {
    0: 'STEP 01 — FEE-BUFFERED BE / ARM',
    1: 'STEP 02 — FIRST PROFIT LOCK',
    2: 'STEP 03 — MID PROFIT RATCHET',
    3: 'STEP 04 — FULL NET TARGET FLOOR',
    4: 'RUNNER — EXTENDED RUNNER',
  };
  const posEntryForView = syncedPosForView?.entryPrice || activeTrade?.entryPrice || effectiveEntry;
  const posInitSlForView =
    syncedPosForView?.initialStopLoss || activeTrade?.initialStopLoss || effectiveInitialStopLoss;
  const posActiveSlForView =
    syncedPosForView?.activeStopLoss ||
    activeTrade?.hybridRunnerTrailSl ||
    activeTrade?.currentStopLoss ||
    effectiveStopLoss;
  const posContractsForView = syncedPosForView?.contracts || effectiveContractsCount || 1;
  const posFloorForView = syncedPosForView?.protectedFloor || posActiveSlForView;
  const posRUnitForView = Math.abs(posEntryForView - posInitSlForView);
  const posFloorRForView =
    posRUnitForView > 0
      ? ((syncedPosForView?.side || (isShort ? 'SHORT' : 'LONG')) === 'LONG'
          ? (posFloorForView - posEntryForView) / posRUnitForView
          : (posEntryForView - posFloorForView) / posRUnitForView)
      : undefined;

  return (
    <div className="w-full max-w-[1440px] mx-auto flex flex-col gap-5 min-w-0">
      {/* ═══════════════════════════════════════════════════════════
          TOP SUMMARY KPI ROWS (Unified under StrategyEngine Editorial Header)
          ═══════════════════════════════════════════════════════════ */}
      <div className="order-1 space-y-5 min-w-0">
        {/* ROW 1: 3 Equal-Width Primary Summary Cards */}
        <section aria-label="Sniper Live Performance" className="grid grid-cols-1 md:grid-cols-3 gap-4 font-mono-numbers">
          <div className="panel-delta p-5 flex flex-col justify-between gap-3">
            <div className="flex items-center justify-between text-xs text-[#94A3B8] font-medium font-sans">
              <span>Open PnL</span>
              <span className={`badge-delta ${isTradeForSelected ? (sniperUnrealisedFmt.isPositive ? 'badge-delta-live' : sniperUnrealisedFmt.isNegative ? 'badge-delta-danger' : 'badge-delta-standby') : 'badge-delta-standby'}`}>
                {isTradeForSelected ? sniperUnrealisedFmt.usdText : 'Standby'}
              </span>
            </div>
            <div className={`text-3xl font-semibold tabular-nums ${!isTradeForSelected ? 'text-[#64748B]' : sniperUnrealisedFmt.sentimentClass}`}>
              {isTradeForSelected ? sniperUnrealisedFmt.inrText : '---'}
            </div>
            <div className="flex items-center justify-between text-[11px] text-[#64748B] pt-2 border-t border-[#23324B]/80 tabular-nums">
              <span>{isTradeForSelected && activeTrade ? `${effectiveContractsCount} contracts open` : '0 active contracts'}</span>
              <span>{selectedSymbol}</span>
            </div>
          </div>

          <div className="panel-delta p-5 flex flex-col justify-between gap-3">
            <div className="flex items-center justify-between text-xs text-[#94A3B8] font-medium font-sans">
              <span>Booked Profit</span>
              <span className={`badge-delta ${sniperBookedFmt.isPositive ? 'badge-delta-live' : sniperBookedFmt.isNegative ? 'badge-delta-danger' : 'badge-delta-standby'}`}>
                {sniperBookedFmt.usdText}
              </span>
            </div>
            <div className={`text-3xl font-semibold tabular-nums ${sniperBookedFmt.sentimentClass}`}>
              {sniperBookedFmt.inrText}
            </div>
            <div className="flex items-center justify-between text-[11px] text-[#64748B] pt-2 border-t border-[#23324B]/80">
              <span>{activeTrade?.profitLocked ? 'Profit Locked @ TP1+' : 'Awaiting TP1 Milestone'}</span>
              <span>Profit Ladder</span>
            </div>
          </div>

          <div className="panel-delta p-5 flex flex-col justify-between gap-3">
            <div className="flex items-center justify-between text-xs text-[#94A3B8] font-medium font-sans">
              <span>Target Goal</span>
              <span className={`badge-delta ${isTradeForSelected ? 'badge-delta-live' : 'badge-delta-standby'}`}>
                {isTradeForSelected ? (isMicro15 ? '$15 · 5m' : '$50 · 15m') : 'Standby'}
              </span>
            </div>
            <div className="flex items-baseline justify-between gap-2">
              <span className={`text-3xl font-semibold tabular-nums ${isTradeForSelected ? 'text-[#10B981]' : 'text-[#F8FAFC]'}`}>
                {targetGoalDisplay.value}
              </span>
              <span className="text-xs font-semibold text-[#38BDF8] tabular-nums">
                {targetGoalDisplay.rr}
              </span>
            </div>
            <div className="flex items-center justify-between text-[11px] text-[#64748B] pt-2 border-t border-[#23324B]/80 tabular-nums">
              <span>UTC Trades {currentSignal.utcDayTradesCount ?? 0}/3</span>
              <span>Max {MAX_CONCURRENT_PERP_POSITIONS} Perps</span>
            </div>
          </div>
        </section>

        {/* ROW 2: 4 Equal-Width Secondary Metric Cards */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 font-mono-numbers">
          <div className="rounded-lg bg-[#141E30] border border-[#23324B] p-4 space-y-2 flex flex-col justify-between">
            <div className="text-xs font-medium text-[#94A3B8] font-sans">Market Regime &amp; ADX</div>
            <div className="flex items-baseline justify-between gap-2">
              <span className="text-2xl font-semibold tabular-nums text-[#F8FAFC]">
                {resolvedRegimeAdx.toFixed(1)}
              </span>
              <span className={`text-xs font-semibold ${resolvedRegimeBias === 'BULLISH' ? 'text-[#10B981]' : resolvedRegimeBias === 'BEARISH' ? 'text-[#F87171]' : 'text-[#F59E0B]'}`}>
                {resolvedRegimeBias}
              </span>
            </div>
            <div className="flex items-center justify-between text-xs text-[#94A3B8] pt-1.5 border-t border-[#23324B]">
              <span>TF {regimeTimeframe}</span>
              <span>{autoRegimeEnabled ? 'AUTO Routing' : 'Manual Mode'}</span>
            </div>
          </div>

          <div className="rounded-lg bg-[#141E30] border border-[#23324B] p-4 space-y-2 flex flex-col justify-between">
            <div className="flex items-center justify-between text-xs text-[#94A3B8] font-medium font-sans">
              <span>Gate Readiness</span>
              <span className="font-mono text-[10px] font-bold text-[#38BDF8]">{unifiedSniperGatesRes.strategyBadge}</span>
            </div>
            <div className="flex items-baseline justify-between gap-2">
              <span
                className={`text-2xl font-semibold tabular-nums ${
                  unifiedSniperGatesRes.overallStatus === 'PASSED'
                    ? 'text-[#10B981]'
                    : unifiedSniperGatesRes.overallStatus === 'BLOCKED'
                    ? 'text-[#F87171]'
                    : 'text-[#F59E0B]'
                }`}
              >
                {activeStrategyPassedCount}/{activeStrategyGatesCount}
              </span>
              <span
                className={`text-xs font-semibold ${
                  unifiedSniperGatesRes.overallStatus === 'PASSED' || isBypassActive
                    ? 'text-[#10B981]'
                    : unifiedSniperGatesRes.overallStatus === 'BLOCKED'
                    ? 'text-[#F87171]'
                    : 'text-[#F59E0B]'
                }`}
              >
                {unifiedSniperGatesRes.overallStatus === 'PASSED'
                  ? 'READY'
                  : isBypassActive
                  ? 'OVERRIDE'
                  : unifiedSniperGatesRes.overallStatus}
              </span>
            </div>
            <div className="flex items-center justify-between text-xs text-[#94A3B8] pt-1.5 border-t border-[#23324B]">
              <span>Side {effectiveSignal}</span>
              <span className="truncate max-w-[120px]">{signalLifecycleForView}</span>
            </div>
          </div>

          <div className="rounded-lg bg-[#141E30] border border-[#23324B] p-4 space-y-2 flex flex-col justify-between">
            <div className="text-xs font-medium text-[#94A3B8] font-sans">SL Floor &amp; 1R Cap</div>
            <div className="flex items-baseline justify-between gap-2">
              <span className="text-2xl font-semibold tabular-nums text-[#38BDF8]">
                &le;1.0%
              </span>
              <span className="text-xs text-[#94A3B8]">Equity 1R</span>
            </div>
            <div className="flex items-center justify-between text-xs text-[#94A3B8] pt-1.5 border-t border-[#23324B]">
              <span>{isMajorAtrPair(selectedSymbol) ? '1.5× ATR / 0.45%' : '1.8× ATR / 0.80%'}</span>
              <span className={isTier1WhitelistedPerp(selectedSymbol) ? 'text-[#10B981]' : 'text-[#F59E0B]'}>
                {isTier1WhitelistedPerp(selectedSymbol) ? 'Tier-1' : 'Non-T1'}
              </span>
            </div>
          </div>

          <div className="rounded-lg bg-[#141E30] border border-[#23324B] p-4 space-y-2 flex flex-col justify-between">
            <div className="text-xs font-medium text-[#94A3B8] font-sans">AI Command Consensus</div>
            <div className="flex items-baseline justify-between gap-2">
              <span className="text-2xl font-semibold tabular-nums text-[#10B981]">
                {currentSignal.confidence}%
              </span>
              <span className="text-xs text-[#94A3B8] truncate">{currentSignal.confidenceStatus}</span>
            </div>
            <div className="flex items-center justify-between text-xs text-[#94A3B8] pt-1.5 border-t border-[#23324B]">
              <span className={directionalBias === 'BEARISH' ? 'text-[#F87171]' : directionalBias === 'BULLISH' ? 'text-[#10B981]' : 'text-[#F59E0B]'}>
                {directionalBias === 'BEARISH' ? `${directionalStrengthPct}% Bear` : directionalBias === 'BULLISH' ? `${directionalStrengthPct}% Bull` : '50% Neutral'}
              </span>
              <span>Spread &le;{MAX_AUTO_PERP_SPREAD_PCT.toFixed(2)}%</span>
            </div>
          </div>
        </div>
      </div>

      {/* ═══════════════════════════════════════════════════════════
          FULL-WIDTH: PERPETUALS EXECUTION CONTROL + MARKET REGIME
          ═══════════════════════════════════════════════════════════ */}
      <div className="order-2 space-y-4 min-w-0 max-w-full">
      <div className="panel-delta p-5 relative z-10 space-y-4 min-w-0 max-w-full">
        <div className="flex flex-wrap items-center justify-between gap-3 min-w-0">
          <div className="flex items-center gap-2.5 min-w-0 max-w-full">
            <div className="w-8 h-8 rounded-md bg-[#0E1626] border border-[#38BDF8]/45 flex items-center justify-center shrink-0">
              <Crosshair className="w-4 h-4 text-[#10B981]" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap min-w-0">
                <span className="panel-delta-title" title="Sniper Execution Control">
                  Perpetuals Execution Control
                </span>
                <span className="text-xs font-mono-numbers text-[#94A3B8]">
                  · {tradingMode} · {isSmcFvgMode ? 'SMC FVG Sweep · 24H Liquidity + 50% CE' : isEma921Mode ? '$15 Micro · Pure 5M EMA 9/21 (3-Gate)' : isPaSniper25Mode ? '$25 PA SNIPER — Pure Price Action (12-Gate)' : isCamarilla25Mode ? '$25 Trend & S/R Pivot' : '$50 Swing · 15M MTF (4-Gate)'}
                </span>
                <SignalFreshnessHeaderBadge
                  effectiveSignalTimestamp={effectiveSignalTimestamp}
                  signalGenTimeFormatted={signalGenTimeFormatted}
                  activeSignalValidity={activeSignalValidity}
                  canRefresh={isOverdue || isInvalidated}
                  onRefresh={handleRefreshSignalAction}
                />
              </div>
              <div className="text-[11px] text-[#94A3B8] font-mono-numbers mt-0.5 break-words tabular-nums">
                {isSmcFvgMode ? '24H Liquidity Sweep + 50% FVG CE Retest' : isEma921Mode ? '5M EMA 9/21 Cross / Pullback · 5M CPR (<0.40%) · 5m SL (0.25%–0.45%)' : isPaSniper25Mode ? '4H/1H/15M/5M Liquidity Sweep + BOS/CHoCH + Displacement + FVG + PD Zone' : isCamarilla25Mode ? 'Daily S/R Pivot Mean Reversion' : '1H Trend & 15M EMA Pullback · ADX >= 20 · Anti-Whipsaw ATR Floor'}
              </div>
            </div>
          </div>

          {/* Right Controls: Unified Strategy Mode Bar + Signal Direction + Bypass Toggle + Instrument + Timeframe + Auto-Pilot */}
          <div className="flex flex-wrap items-center gap-1.5 text-xs min-w-0 max-w-full">
            {setSniperStrategyMode && (
              <SniperModeBar
                activeStrategyMode={activeStrategyMode}
                autoRegimeEnabled={Boolean(autoRegimeEnabled)}
                onSelectAutoRegime={() => {
                  if (setAutoRegimeEnabled) void setAutoRegimeEnabled(true);
                }}
                onSelectStrategy={(mode) => {
                  if (setAutoRegimeEnabled) void setAutoRegimeEnabled(false);
                  setSniperStrategyMode(mode);
                  if (mode === 'PA_SNIPER_25' || mode === 'CAMARILLA_SNAPBACK_25' || mode === 'EMA_9_21_MOMENTUM_5M') {
                    setSelectedTimeframe('5m');
                  }
                }}
              />
            )}
            {/* Signal Direction Selector */}
            {setDirectionMode && (
              <div className="inline-flex flex-wrap items-center p-1 bg-[#0E1626] border border-[#23324B] rounded-md text-xs gap-1 max-w-full">
                <span className="text-[#94A3B8] px-1.5 text-[10px] uppercase font-bold">Signal:</span>
                <button
                  type="button"
                  onClick={() => setDirectionMode('AUTO')}
                  className={`btn-delta-sm ${directionMode === 'AUTO' ? 'btn-toggle-active' : 'btn-secondary'}`}
                  title="Automatic Signal Direction based on trend and VWAP"
                >
                  <Cpu className="w-3.5 h-3.5" />
                  <span>AUTO</span>
                </button>
                <button
                  type="button"
                  onClick={() => setDirectionMode('LONG')}
                  className={`btn-delta-sm ${directionMode === 'LONG' ? 'btn-primary' : 'btn-secondary'}`}
                  title="LONG: Force bullish setup"
                >
                  <ArrowUp className="w-3.5 h-3.5" />
                  <span>LONG</span>
                </button>
                <button
                  type="button"
                  onClick={() => setDirectionMode('SHORT')}
                  className={`btn-delta-sm ${directionMode === 'SHORT' ? 'btn-danger' : 'btn-secondary'}`}
                  title="SHORT: Force bearish setup"
                >
                  <ArrowDown className="w-3.5 h-3.5" />
                  <span>SHORT</span>
                </button>
              </div>
            )}

            {/* Bypass HTF Filter (Paper Demo Only) Toggle Button */}
            {setBypassHtfFilter && (
              <label
                className={`btn-delta-sm font-mono-numbers ${
                  isBypassActive ? 'btn-toggle-active' : 'btn-secondary'
                } ${!isPaper ? 'opacity-40 cursor-not-allowed' : ''}`}
                title="Bypass HTF / VWAP Guard (Paper): Forces Gate #1 to PASS (OVERRIDE) and unlocks manual execution"
              >
                <input
                  type="checkbox"
                  checked={isBypassActive}
                  disabled={!isPaper}
                  onChange={(e) => setBypassHtfFilter(e.target.checked)}
                  className="sr-only"
                />
                <div
                  className={`w-5 h-3 rounded-full relative transition-colors ${
                    isBypassActive ? 'bg-[#F59E0B]' : 'bg-[#1B283E]'
                  }`}
                >
                  <div
                    className={`w-2 h-2 rounded-full bg-[#E2E8F0] absolute top-0.5 transition-transform ${
                      isBypassActive ? 'translate-x-2.5' : 'translate-x-0.5'
                    }`}
                  />
                </div>
                <span>Bypass HTF / VWAP (Paper)</span>
              </label>
            )}

            {/* Instrument Selector */}
            <div className="flex items-center gap-1.5 bg-[#0E1626] border border-[#23324B] rounded-md px-2.5 h-7">
              <span className="text-[10px] text-[#94A3B8]">Pair:</span>
              <select
                value={selectedSymbol}
                onChange={(e) => {
                  const newSym = e.target.value;
                  setSelectedSymbol(newSym);
                  if (onRefreshAiAnalysis) {
                    onRefreshAiAnalysis(newSym, selectedTimeframe);
                  }
                }}
                className="bg-transparent text-xs font-bold text-[#E2E8F0] font-mono-numbers focus:outline-none cursor-pointer"
              >
                {Object.keys(markets).map((sym) => (
                  <option key={sym} value={sym} className="bg-[#0E1626] text-[#E2E8F0]">
                    {sym} · ${(markets[sym]?.markPrice || 0).toLocaleString()}
                  </option>
                ))}
              </select>
            </div>

            {/* Timeframe Selector */}
            <div className="flex items-center gap-1 bg-[#0E1626] border border-[#23324B] rounded-md px-2.5 h-7 font-mono-numbers">
              <span className="text-[10px] text-[#94A3B8] uppercase font-bold">TF:</span>
              <select
                value={selectedTimeframe}
                onChange={(e) => {
                  const newTf = e.target.value;
                  setSelectedTimeframe(newTf);
                  if (onRefreshAiAnalysis) {
                    onRefreshAiAnalysis(selectedSymbol, newTf);
                  }
                }}
                className="bg-transparent text-xs font-bold text-[#38BDF8] focus:outline-none cursor-pointer"
              >
                <option value="1m" className="bg-[#0E1626] text-[#E2E8F0]">1m</option>
                <option value="5m" className="bg-[#0E1626] text-[#E2E8F0]">5m</option>
                <option value="15m" className="bg-[#0E1626] text-[#E2E8F0]">15m</option>
                <option value="1h" className="bg-[#0E1626] text-[#E2E8F0]">1h</option>
              </select>
            </div>

            {/* Auto-Pilot Switch */}
            <div
              className="flex items-center gap-2 px-2.5 h-7 bg-[#0E1626] border border-[#23324B] rounded-md"
              title={
                isLiveUnverified
                  ? 'Connect Delta Exchange API Keys in Settings to trade live'
                  : 'Auto-Pilot Automated Order Dispatch'
              }
            >
              <span className="text-[11px] text-[#E2E8F0] font-medium">Auto:</span>
              {!isHydrated ? (
                <div className="relative inline-flex h-4 w-8 shrink-0 items-center justify-center rounded-full bg-[#1B283E] border border-[#23324B] select-none">
                  <div className="w-1.5 h-1.5 rounded-full bg-[#38BDF8]" />
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    const nextVal = !isAutoSniperEnabled;
                    setIsAutoSniperEnabled(nextVal);
                    if (nextVal) {
                      setLocalStandbyAfterExit(false);
                      if (onConfirmSignal) onConfirmSignal();
                    }
                  }}
                  disabled={isLiveUnverified}
                  className={`relative inline-flex h-4 w-8 shrink-0 rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none ${
                    isLiveUnverified
                      ? 'bg-[#1B283E] opacity-50 cursor-not-allowed'
                      : isAutoSniperEnabled
                      ? 'bg-[#10B981] cursor-pointer'
                      : 'bg-[#23324B] cursor-pointer'
                  }`}
                >
                  <span
                    className={`pointer-events-none inline-block h-3 w-3 transform rounded-full bg-[#E2E8F0] ring-0 transition duration-200 ease-in-out ${
                      isAutoSniperEnabled && !isLiveUnverified ? 'translate-x-4' : 'translate-x-0'
                    }`}
                  />
                </button>
              )}
              <span className={`badge-delta font-mono-numbers ${!isHydrated ? 'badge-delta-standby' : isLiveUnverified ? 'badge-delta-paper' : isAutoSniperEnabled ? 'badge-delta-live' : 'badge-delta-standby'}`}>
                {!isHydrated
                  ? 'SYNCING...'
                  : isLiveUnverified
                  ? 'KEYS REQ'
                  : !isAutoSniperEnabled
                  ? 'OFF'
                  : activeTrade
                  ? 'ARMED · MANAGING OPEN LEG'
                  : activeStrategyAllGatesPassed || isBypassActive
                  ? `ARMED · ${activeStrategyPassedCount}/${activeStrategyGatesCount} READY`
                  : `ARMED · ${activeStrategyPassedCount}/${activeStrategyGatesCount} WAITING`}
              </span>
            </div>

            {/* Auto-Hedge Shield Toggle Pill */}
            <button
              type="button"
              onClick={() => toggleAuto('autoHedgeShieldArmed', !autoHedgeShieldArmed)}
              className={`flex items-center gap-1.5 px-2.5 h-7 rounded-md border text-xs font-mono transition select-none cursor-pointer ${
                autoHedgeShieldArmed
                  ? 'bg-[#1B283E] border-[#38BDF8]/60 text-[#38BDF8]'
                  : 'bg-[#0E1626] border-[#23324B] text-[#94A3B8] hover:text-[#E2E8F0]'
              }`}
              title={`Auto-Hedge Shield (Triggers at ${autoHedgeTriggerR.toFixed(2)}R adverse move; bypasses entry gates with zero-margin reduce-only fallback)`}
            >
              <Shield className={`w-3.5 h-3.5 ${autoHedgeShieldArmed ? 'text-[#38BDF8]' : 'text-[#64748B]'}`} />
              <span>Auto-Hedge ({autoHedgeTriggerR.toFixed(2)}R): <strong className={autoHedgeShieldArmed ? 'text-[#38BDF8]' : 'text-[#64748B]'}>{autoHedgeShieldArmed ? 'ARMED' : 'OFF'}</strong></span>
            </button>

            {/* 70% SL Covered Call & Covered Put Option Rescue Toggle Pill (BTCUSD & ETHUSD Only) */}
            <button
              type="button"
              onClick={() => toggleAuto('sl70OptionRescueArmed', !sl70OptionRescueArmed)}
              className={`flex items-center gap-1.5 px-2.5 h-7 rounded-md border text-xs font-mono transition select-none cursor-pointer ${
                activeSelectedSl70Rescue
                  ? 'bg-[#0E1626] border-[#F59E0B] text-[#F59E0B]'
                  : sl70OptionRescueArmed
                  ? 'bg-[#0E1626] border-[#23324B] text-[#F59E0B]'
                  : 'bg-[#0E1626] border-[#23324B] text-[#94A3B8] hover:text-[#E2E8F0]'
              }`}
              title="70% SL Option Rescue (BTCUSD & ETHUSD only · Sells 1:1 0.40–0.50Δ Call/Put >= 2 DTE at 0.70R drawdown · Hard 1.0R SL active + linked reduce_only exit)"
            >
              <ShieldCheck className={`w-3.5 h-3.5 ${sl70OptionRescueArmed || activeSelectedSl70Rescue ? 'text-[#F59E0B]' : 'text-[#64748B]'}`} />
              <span>
                70% SL Rescue (BTC/ETH):{' '}
                <strong className={sl70OptionRescueArmed ? 'text-[#F59E0B]' : 'text-[#64748B]'}>
                  {sl70OptionRescueArmed ? 'ARMED' : 'OFF'}
                </strong>
                {activeSelectedSl70Rescue && (
                  <span className="ml-1.5 text-[#10B981] font-bold">
                    · Adj BE ${activeSelectedSl70Rescue.adjustedBreakevenPrice.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                  </span>
                )}
              </span>
            </button>
          </div>
        </div>

        {/* Institutional Market Regime & Signal Status Panel */}
        <MarketRegimePanel
          adx={resolvedRegimeAdx}
          regimeTimeframe={regimeTimeframe}
          onChangeRegimeTimeframe={(tf) => void setRegimeTimeframe(tf)}
          directionalBias={resolvedRegimeBias}
          selectedStrategy={activeStrategyMode}
          autoRegimeEnabled={Boolean(autoRegimeEnabled)}
          isEligible={isSetupEligibleForView}
          eligibilityReason={
            isSetupEligibleForView
              ? `${activeStrategyPassedCount}/${activeStrategyGatesCount} gates passed`
              : blockSummaryLabel
          }
          signalStatus={signalLifecycleForView}
          signalDetail={blockSummaryLabel}
          pendingCandidate={autoRegimeState?.pendingCandidate ?? null}
          consecutiveConfirmations={autoRegimeState?.consecutiveConfirmations ?? 0}
          requiredConfirmations={2}
        />
      </div>
      </div>

      {/* ═══════════════════════════════════════════════════════════
          BALANCED 2-COLUMN WORKSPACE: EXECUTION COCKPIT + CAMARILLA / FIBONACCI
          ═══════════════════════════════════════════════════════════ */}
      <div className="order-4 grid grid-cols-1 xl:grid-cols-2 gap-4 items-start min-w-0 max-w-full">
      <div className="xl:order-2 space-y-4 min-w-0 max-w-full">
        {/* Pure Price Action & 12-Gate Intelligence Panel ($25 PA SNIPER) OR Camarilla Visual Gauge */}
        {isPaSniper25Mode ? (
          (() => {
            const pa = currentSignal?.paSniper;
            const scoreTotal = Number(pa?.score?.total ?? 0);
            const scoreTier = pa?.score?.tier || 'REJECT';
            const activeFvg = pa?.activeFvg;
            const fvgText = activeFvg
              ? `$${activeFvg.lower.toFixed(1)}–$${activeFvg.upper.toFixed(1)} (${activeFvg.mitigationPct?.toFixed(0) ?? 0}% mit)`
              : 'NONE';
            const pdZone = pa?.structure15m?.dealingRange?.zone || pa?.structure4h?.dealingRange?.zone || '—';
            const pdPct = pa?.structure15m?.dealingRange?.positionPct ?? pa?.structure4h?.dealingRange?.positionPct;
            const waitReason =
              pa?.verdict === 'QUALIFIED' && pa.direction !== 'NEUTRAL'
                ? `${pa.direction} READY (${pa.pathway || 'PURE_PA'})`
                : pa?.hardNoTradeReasons?.[0] || unifiedSniperGatesRes.blockReason || 'Awaiting closed 5M PA confirmation';
            return (
              <div className="panel-delta p-4 space-y-3 font-mono-numbers" data-testid="pa-sniper-intel-panel">
                <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-[#23324B]">
                  <div>
                    <h3 className="text-xs font-bold text-[#F8FAFC] uppercase tracking-wider">
                      $25 PA SNIPER — Pure Price Action &amp; 12-Gate Engine
                    </h3>
                    <p className="text-[10px] text-[#94A3B8]">
                      4H/1H/15M/5M structure, liquidity sweeps, BOS/CHoCH, displacement &amp; FVG · Zero ADX/RSI/EMA/Legacy Pivots/ATR
                    </p>
                  </div>
                  <span
                    className={`px-2 py-0.5 rounded text-[10px] font-bold border ${
                      scoreTotal >= 85
                        ? 'bg-[#064E3B]/40 text-[#10B981] border-[#10B981]/50'
                        : scoreTotal >= 75
                        ? 'bg-[#1B283E] text-[#38BDF8] border-[#38BDF8]/50'
                        : 'bg-[#0E1626] text-[#F59E0B] border-[#23324B]'
                    }`}
                  >
                    PA SCORE {scoreTotal}/100 · {scoreTier}
                  </span>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2 text-[10.5px]">
                  <div className="p-2 rounded bg-[#060B14] border border-[#23324B]">
                    <span className="text-[9px] text-[#94A3B8] uppercase block">Regime / Pathway</span>
                    <strong className="text-[#E2E8F0]">{pa?.regime || 'WAIT'}</strong>
                    <span className="text-[9px] text-[#38BDF8] block truncate">{pa?.pathway || 'NONE'}</span>
                  </div>
                  <div className="p-2 rounded bg-[#060B14] border border-[#23324B]">
                    <span className="text-[9px] text-[#94A3B8] uppercase block">4H / 1H / 15M Bias</span>
                    <strong className="text-[#E2E8F0]">
                      {pa?.structure4h?.bias || '—'} / {pa?.structure1h?.bias || '—'} / {pa?.structure15m?.bias || '—'}
                    </strong>
                    <span className="text-[9px] text-[#94A3B8] block truncate">5M: {pa?.structure5m?.bias || '—'}</span>
                  </div>
                  <div className="p-2 rounded bg-[#060B14] border border-[#23324B]">
                    <span className="text-[9px] text-[#94A3B8] uppercase block">Dealing Range / PD</span>
                    <strong className="text-[#E2E8F0]">{pdZone}</strong>
                    <span className="text-[9px] text-[#94A3B8] block tabular-nums">
                      {typeof pdPct === 'number' ? `${pdPct.toFixed(1)}% of range` : 'Equilibrium —'}
                    </span>
                  </div>
                  <div className="p-2 rounded bg-[#060B14] border border-[#23324B]">
                    <span className="text-[9px] text-[#94A3B8] uppercase block">Liquidity Sweep</span>
                    <strong className={pa?.sweep?.detected ? 'text-[#10B981]' : 'text-[#94A3B8]'}>
                      {pa?.sweep?.detected ? `${pa.sweep.direction} ${pa.sweep.rejectedBackInside ? 'RECLAIMED' : 'UNRECLAIMED'}` : 'NONE'}
                    </strong>
                    <span className="text-[9px] text-[#94A3B8] block truncate">{pa?.sweep?.poolType || 'BSL/SSL watch'}</span>
                  </div>
                  <div className="p-2 rounded bg-[#060B14] border border-[#23324B]">
                    <span className="text-[9px] text-[#94A3B8] uppercase block">BOS / CHoCH</span>
                    <strong className={pa?.bosChochValid ? 'text-[#10B981]' : 'text-[#94A3B8]'}>
                      {pa?.bosChochValid ? 'CONFIRMED' : 'PENDING'}
                    </strong>
                    <span className="text-[9px] text-[#94A3B8] block truncate">
                      {pa?.structure5m?.lastChoch?.direction || pa?.structure5m?.lastBos?.direction || 'Awaiting shift'}
                    </span>
                  </div>
                  <div className="p-2 rounded bg-[#060B14] border border-[#23324B]">
                    <span className="text-[9px] text-[#94A3B8] uppercase block">Displacement</span>
                    <strong className={pa?.displacement?.detected ? 'text-[#10B981]' : 'text-[#94A3B8]'}>
                      {pa?.displacement?.detected ? `${pa.displacement.direction} OK` : 'NOT YET'}
                    </strong>
                    <span className="text-[9px] text-[#94A3B8] block truncate">
                      {pa?.displacement?.bodyRatio ? `Body ${(pa.displacement.bodyRatio * 100).toFixed(0)}%` : 'Body/Range —'}
                    </span>
                  </div>
                  <div className="p-2 rounded bg-[#060B14] border border-[#23324B]">
                    <span className="text-[9px] text-[#94A3B8] uppercase block">FVG &amp; Retest</span>
                    <strong className={pa?.fvgRetestValid ? 'text-[#10B981]' : 'text-[#94A3B8]'}>
                      {pa?.fvgRetestValid ? 'VALID ZONE' : 'WAIT / NONE'}
                    </strong>
                    <span className="text-[9px] text-[#94A3B8] block truncate" title={fvgText}>{fvgText}</span>
                  </div>
                  <div className="p-2 rounded bg-[#060B14] border border-[#23324B]">
                    <span className="text-[9px] text-[#94A3B8] uppercase block">Last Closed 5M</span>
                    <strong className="text-[#E2E8F0] tabular-nums">
                      {pa?.lastClosed5mTimeMs ? new Date(pa.lastClosed5mTimeMs).toISOString().slice(11, 19) + 'Z' : '—'}
                    </strong>
                    <span className="text-[9px] text-[#F59E0B] block truncate" title={waitReason}>
                      {waitReason}
                    </span>
                  </div>
                </div>

                {/* Compact 12-Gate Status Strip */}
                <div className="pt-2 border-t border-[#23324B]">
                  <div className="flex items-center justify-between text-[10px] text-[#94A3B8] mb-1.5">
                    <span>12-GATE PROFILE ({activeStrategyPassedCount}/{activeStrategyGatesCount} PASSED)</span>
                    <span className={unifiedSniperGatesRes.overallStatus === 'PASSED' ? 'text-[#10B981] font-bold' : 'text-[#F59E0B] font-bold'}>
                      {unifiedSniperGatesRes.overallStatus}
                    </span>
                  </div>
                  <div className="grid grid-cols-3 sm:grid-cols-4 lg:grid-cols-6 gap-1.5 text-[9.5px]">
                    {unifiedSniperGatesRes.gates.map((g, idx) => (
                      <div
                        key={g.id}
                        title={`${g.label}: ${g.detail}`}
                        className={`px-1.5 py-1 rounded border truncate ${
                          g.status === 'PASSED'
                            ? 'bg-[#064E3B]/25 border-[#10B981]/40 text-[#10B981]'
                            : g.status === 'BLOCKED'
                            ? 'bg-[#7F1D1D]/25 border-[#F87171]/40 text-[#F87171]'
                            : 'bg-[#0E1626] border-[#23324B] text-[#94A3B8]'
                        }`}
                      >
                        G{String(idx + 1).padStart(2, '0')} · {g.label.replace(/^G\d+\s*·\s*/, '')}
                      </div>
                    ))}
                  </div>
                </div>

                {/* Live Paper Results & Historical Backtest View for $25 PA SNIPER */}
                <PaSniperPerformancePanel
                  defaultSymbol={selectedSymbol}
                  exchangeRate={exchangeRate}
                />
              </div>
            );
          })()
        ) : (
          <CamarillaPriceGauge
            camarilla={camarilla}
            currentPrice={livePrice}
            direction={effectiveSignal}
            currencyPrefix="$"
            timeframe={selectedTimeframe}
            virginCprZones={camarilla.virginCprZones}
            nearestVirginCpr={camarilla.nearestVirginCpr}
            dailyAnchor={dailyAnchor}
          />
        )}

        {/* Visual Card & Progress Track Layout for FIBONACCI SWING STRUCTURE (Y-HL) */}
        {(() => {
          const fib = currentSignal.fibonacci || computeDailyFibonacciLevels(curMarket, livePrice, undefined, effectiveSignal, dailyAnchor);
          const fmtFibPrice = (val: number) =>
            val.toLocaleString(undefined, {
              minimumFractionDigits: 2,
              maximumFractionDigits: livePrice > 10 ? 2 : 4,
            });

          const isBull = fib.isBullish;

          const pdl = fib.swingLow;
          const pdh = fib.swingHigh;

          const isUpsideExp = livePrice > pdh;
          const isDownsideExp = livePrice < pdl;

          let leftBoundPrice = pdl;
          let rightBoundPrice = pdh;

          if (isUpsideExp) {
            rightBoundPrice = livePrice >= fib.ext1618Upside
              ? fib.ext2000Upside
              : livePrice >= fib.ext1500Upside
              ? fib.ext1618Upside
              : livePrice >= fib.ext1382Upside
              ? fib.ext1500Upside
              : fib.ext1382Upside;
          } else if (isDownsideExp) {
            leftBoundPrice = livePrice <= fib.ext0618Downside
              ? fib.ext1000Downside
              : livePrice <= fib.ext0500Downside
              ? fib.ext0618Downside
              : livePrice <= fib.ext0382Downside
              ? fib.ext0500Downside
              : fib.ext0382Downside;
          }

          const railRange = Math.max(0.0001, rightBoundPrice - leftBoundPrice);
          const positionRatio = (livePrice - leftBoundPrice) / railRange;

          const fillPct = Math.min(100, Math.max(0, positionRatio * 100));
          const pointerLeftPct = Math.min(96, Math.max(4, positionRatio * 100));

          const checkProximity = (targetPrice: number) => {
            if (!targetPrice || targetPrice <= 0) return { isNear: false, diffUsd: 0, pct: 0 };
            const diffUsd = (livePrice - targetPrice);
            const pct = (Math.abs(livePrice - targetPrice) / targetPrice) * 100;
            const isNear = pct <= 0.15;
            return { isNear, diffUsd, pct };
          };

          let level1, level2, level3, level4, level5;

          if (isUpsideExp) {
            level1 = {
              label: '0.0 (PDL)',
              sub: 'Prior Day Low (Floor)',
              price: pdl,
              color: 'text-[#F87171] font-bold',
              badgeBg: 'bg-[#0E1626] text-[#F87171] border border-[#23324B]',
            };
            level2 = {
              label: '0.500 EQ',
              sub: 'Equilibrium (Fair Value)',
              price: fib.fib500,
              color: 'text-[#38BDF8] font-bold',
              badgeBg: 'bg-[#1B283E] border border-[#38BDF8]/50 text-[#38BDF8]',
            };
            level3 = {
              label: '1.0 (PDH)',
              sub: 'PDH Breakout Base',
              price: pdh,
              color: 'text-[#10B981] font-black',
              badgeBg: 'bg-[#0E1626] text-[#10B981] border border-[#23324B]',
            };
            level4 = {
              label: '+1.236 Ext',
              sub: 'Upper Extension Tier 1',
              price: fib.ext1236Upside,
              color: 'text-[#F59E0B] font-bold',
              badgeBg: 'bg-[#0E1626] border border-[#23324B] text-[#F59E0B]',
            };
            level5 = {
              label: livePrice >= fib.ext1500Upside ? '+1.500 / +1.618 GP' : '+1.382 / +1.500 Exp',
              sub: 'Discovery Target',
              price: rightBoundPrice,
              color: 'text-[#38BDF8] font-black',
              badgeBg: 'bg-[#1B283E] border border-[#38BDF8]/60 text-[#E2E8F0]',
            };
          } else if (isDownsideExp) {
            level1 = {
              label: livePrice <= fib.ext0500Downside ? '-0.500 / -0.618 GP' : '-0.382 / -0.500 Exp',
              sub: 'Cascade Target Floor',
              price: leftBoundPrice,
              color: 'text-[#F87171] font-black',
              badgeBg: 'bg-[#0E1626] border border-[#23324B] text-[#F87171]',
            };
            level2 = {
              label: '-0.236 Ext',
              sub: 'Lower Extension Tier 1',
              price: fib.ext0236Downside,
              color: 'text-[#F59E0B] font-bold',
              badgeBg: 'bg-[#0E1626] border border-[#23324B] text-[#F59E0B]',
            };
            level3 = {
              label: '0.0 (PDL)',
              sub: 'PDL Breakdown Floor',
              price: pdl,
              color: 'text-[#F87171] font-black',
              badgeBg: 'bg-[#0E1626] text-[#F87171] border border-[#23324B]',
            };
            level4 = {
              label: '0.500 EQ',
              sub: 'Equilibrium (Fair Value)',
              price: fib.fib500,
              color: 'text-[#38BDF8] font-bold',
              badgeBg: 'bg-[#1B283E] border border-[#38BDF8]/50 text-[#38BDF8]',
            };
            level5 = {
              label: '1.0 (PDH)',
              sub: 'Prior Day High (Ceiling)',
              price: pdh,
              color: 'text-[#10B981] font-bold',
              badgeBg: 'bg-[#0E1626] text-[#10B981] border border-[#23324B]',
            };
          } else {
            level1 = {
              label: '0.0 (PDL)',
              sub: 'Prior Day Low (Floor)',
              price: pdl,
              color: 'text-[#F87171] font-bold',
              badgeBg: 'bg-[#0E1626] text-[#F87171] border border-[#23324B]',
            };
            level2 = {
              label: '0.382',
              sub: 'Retracement 38.2%',
              price: fib.fib382,
              color: 'text-[#38BDF8] font-medium',
              badgeBg: 'bg-[#1B283E] border border-[#38BDF8]/45 text-[#E2E8F0]',
            };
            level3 = {
              label: '0.500 EQ',
              sub: 'Equilibrium (Fair Value)',
              price: fib.fib500,
              color: 'text-[#38BDF8] font-bold',
              badgeBg: 'bg-[#1B283E] border border-[#38BDF8]/50 text-[#38BDF8]',
            };
            level4 = {
              label: '0.618 / 0.650 GP',
              sub: 'Golden Pocket (OTE)',
              price: fib.fib618,
              color: 'text-[#F59E0B] font-bold',
              badgeBg: 'bg-[#0E1626] border border-[#23324B] text-[#F59E0B]',
            };
            level5 = {
              label: '1.0 (PDH)',
              sub: 'Prior Day High (Ceiling)',
              price: pdh,
              color: 'text-[#10B981] font-bold',
              badgeBg: 'bg-[#0E1626] text-[#10B981] border border-[#23324B]',
            };
          }

          const levels = [
            { key: 'l1', ...level1, prox: checkProximity(level1.price) },
            { key: 'l2', ...level2, prox: checkProximity(level2.price) },
            { key: 'l3', ...level3, prox: checkProximity(level3.price) },
            { key: 'l4', ...level4, prox: checkProximity(level4.price) },
            { key: 'l5', ...level5, prox: checkProximity(level5.price) },
          ];

          const isAboveEq = livePrice >= fib.fib500;

          const pointerBadgeLeftPct = Math.min(82, Math.max(18, pointerLeftPct));

          return (
            <div className="w-full panel-delta p-5 space-y-3 font-mono select-none overflow-hidden min-w-0">
              {/* Header Row */}
              <div className="flex flex-wrap items-center justify-between gap-1.5 sm:gap-2 pb-2 border-b border-[#23324B] min-w-0">
                <div className="flex flex-wrap items-center gap-1.5 min-w-0 max-w-full">
                  {isAboveEq ? (
                    <span className="badge-delta badge-delta-live" title="Bullish Trend: Price is trading above the 0.5 Equilibrium level">
                      <ArrowUp className="w-3 h-3 shrink-0" />
                      <span>BULLISH (&gt; 0.5 EQ)</span>
                    </span>
                  ) : (
                    <span className="badge-delta badge-delta-danger" title="Bearish Trend: Price is trading below the 0.5 Equilibrium level">
                      <ArrowDown className="w-3 h-3 shrink-0" />
                      <span>BEARISH (&lt; 0.5 EQ)</span>
                    </span>
                  )}
                  <h3 className="panel-delta-title !whitespace-normal whitespace-normal overflow-visible text-clip break-words leading-snug ml-0 sm:ml-1">
                    FIBONACCI SWING STRUCTURE (Y-HL)
                  </h3>
                  <span className="badge-delta badge-delta-armed">
                    UTC 00:00 Auto-Roll
                  </span>
                </div>

                <div className="flex items-center gap-2 w-full sm:w-auto min-w-0">
                  <span className={`badge-delta flex-wrap !whitespace-normal whitespace-normal break-words leading-snug text-[11px] shrink min-w-0 max-w-full rounded-md px-2.5 py-1 sm:py-0.5 text-left ${
                    fib.isExpansionMode
                      ? fib.expansionDirection === 'UPSIDE'
                        ? 'badge-delta-live'
                        : 'badge-delta-danger'
                      : isBull
                      ? 'badge-delta-live'
                      : 'badge-delta-danger'
                  }`}>
                    <span className="w-1.5 h-1.5 rounded-full bg-[#F59E0B] shrink-0" />
                    <span className="min-w-0 break-words whitespace-normal">{fib.activeZoneLabel}</span>
                  </span>
                </div>
              </div>

              {/* Visual Segmented Gradient Level Rail (0.0 PDL -> 0.500 EQ -> 1.0 PDH) */}
              <div className="space-y-2 px-1 pt-4 pb-1">
                <div className="relative w-full bg-[#060B14] h-3.5 rounded-full border border-[#23324B] overflow-visible flex items-center">
                  {/* Active Segment Fill: Clean Directional Reference Fill */}
                  <div
                    className={`h-full rounded-full transition-all duration-300 ${isBull ? 'bg-[#10B981]' : 'bg-[#F87171]'}`}
                    style={{ width: `${fillPct}%` }}
                  />

                  {/* 5 Anchor Tick Marks */}
                  {[0, 25, 50, 75, 100].map((pct, idx) => (
                    <div
                      key={`tick-${idx}`}
                      className="absolute top-0 bottom-0 w-0.5 bg-[#23324B] z-0"
                      style={{ left: `${pct}%` }}
                    />
                  ))}

                  {/* Clamped Floating Live Price Pill (Prevents Edge Clipping on 375px Mobile) */}
                  <div
                    className="absolute -top-5 transform -translate-x-1/2 z-20 pointer-events-none transition-all duration-300"
                    style={{ left: `${pointerBadgeLeftPct}%` }}
                  >
                    <span className="px-2 py-0.5 rounded bg-[#38BDF8] text-[#082F49] text-[9.5px] font-extrabold whitespace-nowrap flex items-center gap-1 tabular-nums">
                      <Target className="w-2.5 h-2.5 shrink-0" />
                      <span>LIVE: ${fmtFibPrice(livePrice)}</span>
                    </span>
                  </div>

                  {/* Exact Price Position Diamond Pointer */}
                  <div
                    className="absolute -top-1 transform -translate-x-1/2 z-20 pointer-events-none transition-all duration-300"
                    style={{ left: `${pointerLeftPct}%` }}
                  >
                    <div className="w-2 h-2 bg-[#38BDF8] rotate-45" />
                  </div>
                </div>

                {/* Rail Boundary Anchor Labels */}
                <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 text-[9px] sm:text-[9.5px] text-[#94A3B8] font-mono px-0.5 pt-1 tabular-nums">
                  <span className={isDownsideExp ? 'text-[#F87171] font-extrabold' : 'text-[#F87171] font-bold'}>
                    {level1.label} (${fmtFibPrice(level1.price)})
                  </span>
                  <span className="hidden sm:inline text-[#38BDF8]">{level2.label}</span>
                  <span className="text-[#38BDF8] font-semibold">{level3.label}</span>
                  <span className="hidden sm:inline text-[#F59E0B] font-semibold">{level4.label}</span>
                  <span className={isUpsideExp ? 'text-[#38BDF8] font-extrabold' : 'text-[#10B981] font-bold'}>
                    {level5.label} (${fmtFibPrice(level5.price)})
                  </span>
                </div>
              </div>

              {/* Compact Tabular 5-Key Level Matrix (Fits 4-Column Bento Center Cleanly) */}
              <div className="rounded-md border border-[#23324B] bg-[#060B14] divide-y divide-[#23324B] overflow-hidden">
                {levels.map((lvl) => {
                  const isNear = lvl.prox.isNear;
                  const diffText = lvl.prox.diffUsd >= 0 ? `+$${lvl.prox.diffUsd.toFixed(1)}` : `-$${Math.abs(lvl.prox.diffUsd).toFixed(1)}`;
                  const pctText = `${lvl.prox.pct.toFixed(2)}%`;

                  return (
                    <div
                      key={lvl.key}
                      className={`px-2.5 py-1.5 flex items-center justify-between gap-2 text-[10.5px] font-mono tabular-nums ${
                        isNear ? 'bg-[#141E30]' : 'bg-[#060B14]'
                      }`}
                    >
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span className={`px-1.5 py-0.5 rounded font-bold border text-[9px] shrink-0 ${lvl.badgeBg}`}>
                          {lvl.label}
                        </span>
                        <span className="text-[9.5px] text-[#94A3B8] truncate font-sans">
                          {lvl.sub}
                        </span>
                        {isNear && (
                          <span className="px-1 py-0.5 rounded bg-[#38BDF8] text-[#082F49] text-[8px] font-extrabold uppercase shrink-0">
                            MAGNET
                          </span>
                        )}
                      </div>
                      <div className="text-right shrink-0">
                        <span className={`text-[11px] font-bold ${lvl.color}`}>
                          ${fmtFibPrice(lvl.price)}
                        </span>
                        <span className={`ml-1.5 text-[9px] ${isNear ? 'text-[#38BDF8] font-bold' : 'text-[#64748B]'}`}>
                          {diffText} ({pctText})
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          );
        })()}
      </div>

      {/* EXECUTION COCKPIT (Left of Balanced 2-Column Workspace) */}
      <div className="xl:order-1 min-w-0 max-w-full panel-delta p-5 flex flex-col justify-between space-y-3">
        <div className="space-y-3 font-mono-numbers min-w-0">
            {/* Position Mismatch Warning Alert Banner */}
            {positionMismatchWarning && (
              <div className="p-2.5 bg-[#0E1626] border border-[#23324B] rounded-md text-[#F87171] text-xs flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 text-[#F87171] shrink-0" />
                  <span className="font-semibold text-[#F87171]">{positionMismatchWarning}</span>
                </div>
                <button
                  type="button"
                  onClick={clearPositionMismatchWarning}
                  className="px-2 py-0.5 rounded bg-[#0E1626] hover:bg-[#1B283E] border border-[#23324B] text-[10px] text-[#E2E8F0] shrink-0 cursor-pointer"
                >
                  Dismiss
                </button>
              </div>
            )}

            {/* Header */}
            <div className="flex flex-wrap items-center justify-between gap-1.5 pb-2 border-b border-[#23324B] min-w-0">
              <div className="flex items-center gap-2 flex-wrap min-w-0">
                <Crosshair className="w-4 h-4 text-[#38BDF8] shrink-0" />
                <h2 className="panel-delta-title">
                  Execution Cockpit
                </h2>
                <span className="text-[10px] text-[#94A3B8] font-mono-numbers">
                  · UTC {currentSignal.utcDayTradesCount ?? 0}/3
                  {(currentSignal.postSlCooldownBarsRemaining ?? 0) > 0
                    ? ` · Cooldown ${currentSignal.postSlCooldownBarsRemaining}b`
                    : ''}
                  {isTradeForSelected && activeTrade?.adoptedFromExchange ? ' · Exchange Synced' : ''}
                </span>
              </div>
              <div className="flex items-center gap-2 flex-wrap text-[10px] font-mono-numbers text-[#94A3B8]">
                {setExecutionTriggerMode && (
                  <button
                    type="button"
                    onClick={() => setExecutionTriggerMode(executionTriggerMode === 'IMMEDIATE_TOUCH' ? 'CANDLE_CLOSE' : 'IMMEDIATE_TOUCH')}
                    className={`btn-delta-sm ${executionTriggerMode === 'IMMEDIATE_TOUCH' ? 'btn-secondary' : 'btn-toggle-active'}`}
                    title="Toggle between Immediate Touch and 15m Close Confirmation"
                  >
                    <Clock className="w-3 h-3" />
                    <span>{executionTriggerMode === 'IMMEDIATE_TOUCH' ? 'Immediate Touch' : 'Bar Close Guard'}</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setIsStrategyReportOpen(true)}
                  className="btn-delta-sm btn-secondary text-[#38BDF8] hover:text-[#38BDF8] border-[#38BDF8]/40"
                  title="View full 9-section institutional BTC strategy report"
                >
                  <FileText className="w-3 h-3 text-[#38BDF8]" />
                  <span>Strategy Report</span>
                </button>
                <span>Gen {signalGenTimeFormatted}</span>
              </div>
            </div>

            {/* Strategy Status Card: Driven by Unified 4-Strategy Gate Engine */}
            <div
              className={`p-2 rounded-md border text-[10.5px] font-mono-numbers ${
                unifiedSniperGatesRes.overallStatus === 'PASSED'
                  ? 'bg-[#0E1626] border-[#23324B] text-[#10B981]'
                  : unifiedSniperGatesRes.overallStatus === 'BLOCKED'
                  ? 'bg-[#0E1626] border-[#23324B] text-[#F87171]'
                  : 'bg-[#0E1626] border-[#23324B] text-[#F59E0B]'
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-1.5">
                <span className="font-bold tracking-wide inline-flex items-center gap-1.5">
                  <span className="px-1.5 py-0.5 rounded bg-[#141E30] border border-[#23324B] text-[#38BDF8] text-[9.5px]">
                    {unifiedSniperGatesRes.strategyBadge}
                  </span>
                  <span>{unifiedSniperGatesRes.statusBannerLabel}</span>
                </span>
                <span className="text-[10px] text-[#E2E8F0] tabular-nums">
                  {isPaSniper25Mode
                    ? `${activeStrategyPassedCount}/${activeStrategyGatesCount} GATES · PURE PA ${currentSignal?.paSniper?.score?.total ?? 0}/100`
                    : `${activeStrategyPassedCount}/${activeStrategyGatesCount} GATES · 5M CPR ${unifiedSniperGatesRes.sharedMetrics.cpr5mWidthPct.toFixed(2)}% · ADX ${unifiedSniperGatesRes.sharedMetrics.adx14.toFixed(1)}`}
                </span>
              </div>
              {unifiedSniperGatesRes.blockReason && (
                <div className="text-[10px] opacity-90 mt-0.5 truncate" title={unifiedSniperGatesRes.blockReason}>
                  {unifiedSniperGatesRes.blockReason}
                </div>
              )}
            </div>

            {/* Resting Post-Only Maker Limit Order Banner (Auto-cancels after 3 bars / 45m) */}
            {pendingLimitOrder && !isTradeForSelected && (
              <div className="p-2 rounded-md bg-[#1B283E] border border-[#38BDF8]/40 text-[10.5px] font-mono-numbers flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="font-bold text-[#38BDF8] truncate">
                    POST-ONLY LIMIT WORKING · {pendingLimitOrder.side} {pendingLimitOrder.lotSize.toFixed(3)} {cleanSymbolBase} @ ${fmtPrice(pendingLimitOrder.limitPrice)}
                  </div>
                  <div className="text-[10px] text-[#94A3B8] tabular-nums">
                    15m EMA 20 / VWAP Maker Zone · Auto-cancels in{' '}
                    {Math.max(1, Math.ceil((pendingLimitOrder.expiresAtMs - Date.now()) / 60000))}m (3-bar TTL)
                  </div>
                </div>
                {onCancelPendingLimitOrder && (
                  <button
                    type="button"
                    onClick={onCancelPendingLimitOrder}
                    className="btn-delta-sm btn-danger shrink-0"
                  >
                    Cancel Limit
                  </button>
                )}
              </div>
            )}

            {/* Active Strategy Gate Summary Card */}
            <div className="p-2.5 rounded-md bg-[#060B14] border border-[#23324B] text-xs font-mono-numbers space-y-1.5">
              <div className="flex flex-wrap items-center justify-between gap-1.5">
                <div className="flex items-center gap-1.5 min-w-0">
                  <span className="text-[10px] text-[#94A3B8] uppercase tracking-wider font-semibold">Active Strategy:</span>
                  <span className="px-1.5 py-0.5 rounded bg-[#0E1626] border border-[#23324B] font-bold text-[#38BDF8] text-[10.5px] shrink-0">
                    {unifiedSniperGatesRes.strategyBadge}
                  </span>
                  <span className="text-[10.5px] text-[#E2E8F0] truncate">
                    {activeStrategyContext.contextTitle}
                  </span>
                </div>
                <span
                  className={`px-2 py-0.5 rounded text-[10px] font-extrabold border tabular-nums ${
                    unifiedSniperGatesRes.overallStatus === 'PASSED'
                      ? 'bg-[#0E1626] border-[#23324B] text-[#10B981]'
                      : unifiedSniperGatesRes.overallStatus === 'BLOCKED'
                      ? 'bg-[#0E1626] border-[#23324B] text-[#F87171]'
                      : 'bg-[#0E1626] border-[#23324B] text-[#F59E0B]'
                  }`}
                >
                  {activeStrategyPassedCount}/{activeStrategyGatesCount} GATES {unifiedSniperGatesRes.overallStatus}
                </span>
              </div>
            </div>

            {/* Signal & Strategy Row */}
            <div className="grid grid-cols-2 gap-2 text-xs">
              <div className="p-2.5 bg-[#060B14] rounded-md border border-[#23324B]">
                <span className="text-[#94A3B8] text-[10px] uppercase tracking-wider block">Signal Side</span>
                <div className="flex items-center gap-1.5 mt-0.5">
                  {effectiveSignal === 'LONG' ? (
                    <span className="text-[#10B981] font-bold text-sm flex items-center gap-1">
                      <TrendingUp className="w-4 h-4" /> LONG (BUY)
                    </span>
                  ) : (
                    <span className="text-[#F87171] font-bold text-sm flex items-center gap-1">
                      <TrendingDown className="w-4 h-4" /> SHORT (SELL)
                    </span>
                  )}
                </div>
                <span className="text-[9px] text-[#38BDF8] font-mono-numbers mt-0.5 block">
                  {unifiedSniperGatesRes.strategyBadge} · {activeStrategyContext.contextSummary}
                </span>
              </div>

              <div className="p-2.5 bg-[#060B14] rounded-md border border-[#23324B]">
                <span className="text-[#94A3B8] text-[10px] uppercase tracking-wider block">Gate Readiness</span>
                <div className="flex items-baseline gap-1.5 mt-0.5">
                  <span
                    className={`font-bold text-sm tabular-nums ${
                      unifiedSniperGatesRes.overallStatus === 'PASSED'
                        ? 'text-[#10B981]'
                        : unifiedSniperGatesRes.overallStatus === 'BLOCKED'
                        ? 'text-[#F87171]'
                        : 'text-[#F59E0B]'
                    }`}
                  >
                    {activeStrategyPassedCount}/{activeStrategyGatesCount} {unifiedSniperGatesRes.overallStatus}
                  </span>
                </div>
                <span className="text-[9px] text-[#94A3B8] font-mono-numbers mt-0.5 block truncate">
                  {unifiedSniperGatesRes.statusBannerLabel}
                </span>
              </div>
            </div>

            {/* Sizing (Direct Manual Lot Input + Risk Management), Leverage & R:R */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs">
              <div className="p-2 bg-[#060B14] rounded-md border border-[#23324B]">
                <div className="flex items-center justify-between gap-1">
                  <span className="text-[#94A3B8] text-[9.5px] uppercase">Lot Size ({cleanSymbolBase})</span>
                  {typeof manualLotSize === 'number' && manualLotSize > 0 && setManualLotSize && !isTradeForSelected && (
                    <button
                      type="button"
                      onClick={() => setManualLotSize(null)}
                      className="text-[9px] text-[#38BDF8] hover:text-[#38BDF8] underline cursor-pointer"
                      title="Reset to Risk Management calculated lot size"
                    >
                      Auto
                    </button>
                  )}
                </div>
                <div className="mt-1 flex items-center gap-1">
                  <input
                    type="number"
                    min={lotStep}
                    step={lotStep}
                    disabled={isTradeForSelected}
                    value={Number.isFinite(effectiveLotSize) ? effectiveLotSize : lotStep}
                    onChange={(e) => {
                      const val = parseFloat(e.target.value);
                      if (setManualLotSize) {
                        setManualLotSize(Number.isFinite(val) && val > 0 ? val : null);
                      }
                    }}
                    aria-label="Manual Lot Size"
                    className="w-full min-h-[44px] sm:min-h-0 bg-[#0E1626] border border-[#23324B] focus:border-[#38BDF8] rounded px-2 sm:px-1.5 py-1 sm:py-0.5 text-[#E2E8F0] font-bold text-xs tabular-nums focus:outline-none disabled:opacity-60"
                  />
                </div>
                <span className="text-[9px] block truncate text-[#38BDF8] mt-0.5 tabular-nums">
                  {effectiveContractsCount} cts · {typeof manualLotSize === 'number' && manualLotSize > 0 ? 'Manual' : `Risk ${maxRiskPerTradePct}%`}
                </span>
              </div>

              <div className="p-2 bg-[#060B14] rounded-md border border-[#23324B]">
                <span className="text-[#94A3B8] text-[9.5px] uppercase block">Leverage</span>
                <div className="mt-0.5 text-[#E2E8F0] font-bold text-xs truncate tabular-nums">
                  {Math.min(currentSignal.leverage || 10, maxLeverageCap)}x
                </div>
                <span className="text-[9px] text-[#38BDF8] block truncate">
                  {marginMode === 'CROSS' ? 'Cross' : 'Isolated'} · {leverageSyncLocked ? 'Global Sync' : `Cap ${maxLeverageCap}x`}
                </span>
              </div>

              <div className="p-2 bg-[#060B14] rounded-md border border-[#23324B]">
                <span className="text-[#94A3B8] text-[9.5px] uppercase block">R:R Target</span>
                <div className="mt-0.5 text-[#10B981] font-bold text-xs truncate tabular-nums">
                  {currentSignal.riskRewardRatio || `1 : ${currentSignal.riskRewardNumeric || 2.85}`}
                </div>
                <span className="text-[9px] text-[#94A3B8] block truncate">
                  {isEma921Mode ? '60%@+100pt · 40%→+220pt' : '2.50R–3.25R Trail'}
                </span>
              </div>
            </div>

            {/* Entry Price & Stop Loss */}
            <div className="grid grid-cols-2 gap-2 text-xs">
              <div className="p-2.5 bg-[#060B14] rounded-md border border-[#23324B]">
                <div className="flex items-center justify-between">
                  <span className="text-[#94A3B8] text-[10px] uppercase tracking-wider">
                    {isEma921Mode ? '5m Cross Entry' : 'Post-Only Limit Entry'}
                  </span>
                  <span className="text-[9px] text-[#38BDF8] font-bold">
                    {isEma921Mode ? '0.0236% TP Maker' : '0.02% Maker'}
                  </span>
                </div>
                <span className={`font-bold text-sm block mt-0.5 tabular-nums ${isTargetsHydrated ? 'text-[#E2E8F0]' : 'text-[#64748B]'}`}>
                  {displayEntry}
                </span>
              </div>

              <div className="p-2.5 bg-[#060B14] rounded-md border border-[#23324B]">
                <div className="flex items-center justify-between">
                  <span className="text-[#94A3B8] text-[10px] uppercase tracking-wider">
                    Stop Loss
                  </span>
                  <span className={`text-[9px] font-bold ${
                    activeTrade?.riskStatus === 'RISK-FREE' || activeTrade?.riskStatus === 'PROFIT_LOCKED'
                      ? 'text-[#10B981]'
                      : activeTrade?.trailingStopActive
                      ? 'text-[#38BDF8]'
                      : 'text-[#F87171]'
                  }`}>
                    {activeTrade?.riskStatus === 'RISK-FREE'
                      ? (isEma921Mode ? 'ENTRY ± $35 BE' : 'FEE-ADJ BE (+1.35R)')
                      : activeTrade?.trailingStopActive
                      ? (isEma921Mode ? '5M EMA 21 TRAIL' : '15M EMA 20 TRAIL')
                      : (isEma921Mode ? '1.2x 5M ATR' : '1.5x 15M ATR')}
                  </span>
                </div>
                <span className={`font-bold text-sm block mt-0.5 tabular-nums ${
                  !isTargetsHydrated
                    ? 'text-[#64748B]'
                    : activeTrade?.riskStatus === 'RISK-FREE' || activeTrade?.riskStatus === 'PROFIT_LOCKED'
                    ? 'text-[#10B981]'
                    : 'text-[#F87171]'
                }`}>
                  {displayStopLoss}
                </span>
              </div>
            </div>

            {/* CPR Width Regime & 5m Candle Wick Protection Row */}
            <div className="grid grid-cols-2 gap-2 text-xs">
              <div className={`p-2 bg-[#060B14] rounded-md border ${
                narrowCprOverrideActive
                  ? 'border-[#23324B]'
                  : currentSignal.camarilla?.isWideCpr
                  ? 'border-[#23324B]'
                  : 'border-[#23324B]'
              }`}>
                <span className="text-[#94A3B8] text-[9.5px] uppercase block">Dual-TF CPR Regime</span>
                <div className="mt-0.5">
                  {narrowCprOverrideActive ? (
                    <span className="text-[10px] font-bold text-[#10B981] block truncate inline-flex items-center gap-1" title="5m/15m Narrow CPR <= 0.15% overrides Stretched CPR Standby and routes directly to $15 Micro Sniper">
                      <Zap className="w-3.5 h-3.5 text-[#F59E0B] inline mr-0.5 shrink-0" />
                      <span>5m NARROW ({(currentSignal.cpr5mWidthPct ?? 0).toFixed(2)}%) → $15 MICRO</span>
                    </span>
                  ) : currentSignal.camarilla?.isWideCpr ? (
                    <span className="text-[10px] font-bold text-[#F87171] block truncate inline-flex items-center gap-1" title="WIDE CPR - CHOP RISK - BREAKOUT SUPPRESSED">
                      <AlertTriangle className="w-3.5 h-3.5 text-[#F59E0B] inline mr-1 shrink-0" />
                      <span>WIDE CPR (CHOP RISK)</span>
                    </span>
                  ) : (
                    <span className="text-[10px] font-bold text-[#10B981] block truncate inline-flex items-center gap-1">
                      <CheckCircle className="w-3.5 h-3.5 text-[#10B981] inline mr-1 shrink-0" />
                      <span>{currentSignal.camarilla?.cprRegime || 'AVERAGE'} CPR (PASS)</span>
                    </span>
                  )}
                </div>
                <span className="text-[9px] text-[#94A3B8] block truncate font-mono-numbers">
                  5m: {(currentSignal.cpr5mWidthPct ?? 0).toFixed(2)}% · 4h: {(currentSignal.cpr4hWidthPct ?? 0).toFixed(2)}% ·{' '}
                  {currentSignal.isWide4hCpr ? 'Iron Condor Armed' : narrowCprOverrideActive ? 'Override Active' : 'Breakouts OK'}
                </span>
              </div>

              <div className={`p-2 bg-[#060B14] rounded-md border ${
                !currentSignal.validation?.candleConfirmed ? 'border-[#23324B]' : 'border-[#23324B]'
              }`}>
                <div className="flex items-center justify-between">
                  <span className="text-[#94A3B8] text-[9.5px] uppercase">5m Candle Close</span>
                  {simulate5mCandleClose && (
                    <button
                      type="button"
                      onClick={() => simulate5mCandleClose(selectedSymbol, effectiveSignal === 'LONG' ? (camarilla.h4 * 1.0005) : (camarilla.l4 * 0.9995))}
                      className="text-[9px] text-[#38BDF8] hover:text-[#38BDF8] underline cursor-pointer"
                      title="Simulate 5m candle close confirmation for paper testing"
                    >
                      Confirm Bar
                    </button>
                  )}
                </div>
                <div className="mt-0.5">
                  {currentSignal.validation?.candleConfirmed ? (
                    <span className="text-[10px] font-bold text-[#10B981] block truncate inline-flex items-center gap-1">
                      <CheckCircle className="w-3.5 h-3.5 text-[#10B981] inline mr-1 shrink-0" />
                      <span>5M BAR CLOSED (PASS)</span>
                    </span>
                  ) : (
                    <span className="text-[10px] font-bold text-[#F59E0B] block truncate inline-flex items-center gap-1" title="Do NOT enter trades on intra-candle touches">
                      <Clock className="w-3.5 h-3.5 text-[#F59E0B] inline mr-1 shrink-0" />
                      <span>AWAITING 5M CLOSE (<LiveFiveMinCountdown />)</span>
                    </span>
                  )}
                </div>
                <span className="text-[9px] text-[#64748B] block truncate">
                  {currentSignal.validation?.candleConfirmed ? (effectiveSignal === 'LONG' ? 'Closed >= H4' : 'Closed <= L4') : 'Wick touch protected'}
                </span>
              </div>
            </div>

            {/* Telemetry Grid: Pure 5m EMA 9/21 + Narrow 5M CPR + Bounded 5m SL/TP in $15 Micro mode */}
            {isEma921Mode && currentSignal.ema921Cross ? (
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5 text-[9.5px] font-mono-numbers">
                <div className="px-2 py-1 rounded-md bg-[#060B14] border border-[#23324B]">
                  <span className="text-[#64748B] block uppercase">5m EMA 9 / 21</span>
                  <span className={`font-bold ${currentSignal.ema921Cross.ema9_5m >= currentSignal.ema921Cross.ema21_5m ? 'text-[#10B981]' : 'text-[#F87171]'} tabular-nums`}>
                    ${currentSignal.ema921Cross.ema9_5m.toFixed(0)} / ${currentSignal.ema921Cross.ema21_5m.toFixed(0)}
                  </span>
                </div>
                <div className="px-2 py-1 rounded-md bg-[#060B14] border border-[#23324B]">
                  <span className="text-[#64748B] block uppercase">5M CPR (&lt;0.40%)</span>
                  {(() => {
                    const cprPassed = Boolean(unifiedSniperGatesRes.gates[1]?.passed);
                    const cprVal = unifiedSniperGatesRes.sharedMetrics.cpr5mWidthPct;
                    return (
                      <span className={`font-bold ${cprPassed ? 'text-[#10B981]' : 'text-[#F59E0B]'} tabular-nums`}>
                        {cprVal.toFixed(2)}% ({cprPassed ? 'NARROW' : 'WIDE'})
                      </span>
                    );
                  })()}
                </div>
                <div className="px-2 py-1 rounded-md bg-[#060B14] border border-[#23324B]">
                  <span className="text-[#64748B] block uppercase">5m SL Band</span>
                  <span className="font-bold text-[#38BDF8] tabular-nums">
                    0.25%–0.45% (1.0% Cap)
                  </span>
                </div>
                <div className="px-2 py-1 rounded-md bg-[#060B14] border border-[#23324B]">
                  <span className="text-[#64748B] block uppercase">TP &amp; Primary Exit</span>
                  <span className="font-bold text-[#10B981] tabular-nums">
                    Min(2.0R, $15) · Opp Cross
                  </span>
                </div>
              </div>
            ) : (
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5 text-[9.5px] font-mono-numbers">
                <div className="px-2 py-1 rounded-md bg-[#060B14] border border-[#23324B]">
                  <span className="text-[#64748B] block uppercase">EMA 9 / EMA 21</span>
                  <span className={`font-bold ${(currentSignal.ema9 ?? 0) >= (currentSignal.ema21 ?? currentSignal.ema20 ?? 0) ? 'text-[#10B981]' : 'text-[#F87171]'}`}>
                    ${(currentSignal.ema9 ?? 0).toFixed(0)} / ${(currentSignal.ema21 ?? currentSignal.ema20 ?? 0).toFixed(0)}
                  </span>
                </div>
                <div className="px-2 py-1 rounded-md bg-[#060B14] border border-[#23324B]">
                  <span className="text-[#64748B] block uppercase">Parallel Slots</span>
                  <span className="font-bold text-[#38BDF8]">
                    Perp {currentSignal.riskChecks?.perpMicroSlotOccupied ? '1/1' : '0/1'} · Opt {currentSignal.riskChecks?.optionsSpreadSlotOccupied ? '1/1' : '0/1'}
                  </span>
                </div>
                <div className="px-2 py-1 rounded-md bg-[#060B14] border border-[#23324B]">
                  <span className="text-[#64748B] block uppercase">Margin Util (&lt;65%)</span>
                  <span className={`font-bold ${(currentSignal.riskChecks?.marginUtilizationSafe ?? true) ? 'text-[#10B981]' : 'text-[#F87171]'}`}>
                    {(currentSignal.riskChecks?.accountMarginUtilizationPct ?? 0).toFixed(1)}% / 65%
                  </span>
                </div>
                <div className="px-2 py-1 rounded-md bg-[#060B14] border border-[#23324B]">
                  <span className="text-[#64748B] block uppercase">Micro Anti-Chop</span>
                  <span className={`font-bold ${(currentSignal.riskChecks?.microAntiChopPassed ?? true) ? 'text-[#F59E0B]' : 'text-[#F87171]'}`}>
                    {currentSignal.riskChecks?.microTradesLastHour ?? 0}/3 hr ·{' '}
                    {(currentSignal.riskChecks?.microSlCooldownRemainingSec ?? 0) > 0
                      ? `${Math.floor((currentSignal.riskChecks?.microSlCooldownRemainingSec ?? 0) / 60)}m${(currentSignal.riskChecks?.microSlCooldownRemainingSec ?? 0) % 60}s SL`
                      : 'Ready'}
                  </span>
                </div>
              </div>
            )}

            {/* Gate #8 Directional Confluence Badge & Counter-Trend Override Switch */}
            {(() => {
              const g8Fallback = evaluateGate8DirectionalConfluence({
                signalDirection: isShort ? 'SHORT' : 'LONG',
                aiBias: currentSignal.riskChecks?.gate8AiBias || 'NEUTRAL',
                sniperTier: isMicro15 ? 'MICRO_15' : 'STANDARD_50',
                allowCounterTrendScalps: Boolean(allowCounterTrendScalps),
              });
              const g8Passed =
                currentSignal.riskChecks?.gate8Passed !== undefined
                  ? Boolean(currentSignal.riskChecks.gate8Passed)
                  : g8Fallback.passed;
              const g8Label = currentSignal.riskChecks?.gate8StatusLabel || g8Fallback.statusLabel;
              const g8Reason = currentSignal.riskChecks?.gate8Reason || g8Fallback.reason;
              return (
                <div className="px-2.5 py-2 rounded-md bg-[#060B14] border border-[#23324B] flex flex-col gap-1.5 text-[10px] font-mono-numbers">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span
                      className={`px-2 py-0.5 rounded border font-bold inline-flex items-center gap-1.5 text-[10px] ${
                        g8Passed
                          ? 'bg-[#0E1626] border-[#23324B] text-[#10B981]'
                          : 'bg-[#0E1626] border-[#23324B] text-[#F87171]'
                      }`}
                      title={g8Reason}
                    >
                      {g8Passed ? (
                        <ShieldCheck className="w-3 h-3 text-[#10B981] shrink-0" />
                      ) : (
                        <ShieldAlert className="w-3 h-3 text-[#F87171] shrink-0" />
                      )}
                      <span>{g8Label}</span>
                    </span>

                    <label
                      className="inline-flex items-center gap-1.5 text-[9.5px] text-[#E2E8F0] select-none cursor-pointer shrink-0"
                      title="Allow 5m counter-trend scalps across all tiers (logs [COUNTER-TREND OVERRIDE])"
                    >
                      <input
                        type="checkbox"
                        checked={Boolean(allowCounterTrendScalps)}
                        onChange={(e) => {
                          void setAllowCounterTrendScalps(e.target.checked);
                        }}
                        className="sr-only"
                      />
                      <span className="text-[#94A3B8]">Counter-Trend Override</span>
                      <div
                        className={`w-6 h-3.5 rounded-full relative transition-colors ${
                          allowCounterTrendScalps ? 'bg-[#F59E0B]' : 'bg-[#1B283E] border border-[#23324B]'
                        }`}
                      >
                        <div
                          className={`w-2.5 h-2.5 rounded-full bg-[#E2E8F0] absolute top-0.5 transition-transform ${
                            allowCounterTrendScalps ? 'translate-x-3' : 'translate-x-0.5'
                          }`}
                        />
                      </div>
                    </label>
                  </div>
                  {!g8Passed && (
                    <div className="text-[9.5px] text-[#F87171]/90 leading-snug">
                      {g8Reason}
                    </div>
                  )}
                </div>
              );
            })()}

            {/* 15m Post-Stop Cooldown Active Notification */}
            {isPairInCooldown && (
              <div className="p-2.5 rounded-md bg-[#0E1626] border border-[#23324B] text-[#F59E0B] text-[11px] font-mono-numbers flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Clock className="w-3.5 h-3.5 text-[#F59E0B] animate-spin-slow shrink-0" />
                  <div>
                    <span className="font-bold text-[11px] block">15-Minute Post-Stop Cooldown</span>
                    <span className="text-[10px] text-[#F59E0B]/80 block">
                      Auto-Pilot entries locked: <strong>{Math.floor(cooldownRemainingSec / 60)}m {cooldownRemainingSec % 60}s</strong> remaining
                    </span>
                  </div>
                </div>
                {clearPairCooldown && (
                  <button
                    type="button"
                    onClick={() => clearPairCooldown(selectedSymbol)}
                    className="btn-delta-sm btn-secondary"
                  >
                    Clear Cooldown
                  </button>
                )}
              </div>
            )}

            {/* Circuit Breaker Lock Banner */}
            {(circuitBreakerTripped || consecutiveStopsCount >= 3 || (dailyLossPercent !== undefined && dailyLossPercent >= 1.5)) && (
              <div className="p-3 rounded-md bg-[#0E1626] border border-[#23324B] text-[11px] font-mono-numbers text-[#F87171] space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 font-bold text-[#F87171]">
                    <ShieldAlert className="w-4 h-4 text-[#F87171] shrink-0" />
                    <span>CIRCUIT BREAKER: AUTO-PILOT PAUSED</span>
                  </div>
                  {onResetCircuitBreaker && (
                    <button
                      type="button"
                      onClick={onResetCircuitBreaker}
                      className="px-2 py-0.5 rounded bg-[#141E30] hover:bg-[#1B283E] text-[#F87171] font-extrabold text-[10px] uppercase border border-[#F87171]/50 cursor-pointer transition"
                    >
                      [RESET & RE-ARM]
                    </button>
                  )}
                </div>
                <p className="text-[10.5px] text-[#F87171]">
                  {circuitBreakerReason ||
                    (consecutiveStopsCount >= 3
                      ? `3 Consecutive Losses (${consecutiveStopsCount}/3) Hit. Auto-Pilot paused to preserve equity.`
                      : `Daily loss limit reached (${(dailyLossPercent || 0).toFixed(2)}% >= 1.5% max risk). Auto-Pilot paused to preserve equity.`)}
                </p>
              </div>
            )}

            {/* Post-SL 1-Candle Cooldown Badge */}
            {((postSlCooldownUntilMs && postSlCooldownUntilMs > Date.now()) || (currentSignal.postSlCooldownBarsRemaining && currentSignal.postSlCooldownBarsRemaining > 0)) && (
              <div className="p-2.5 rounded-md bg-[#0E1626] border border-[#23324B] text-[11px] font-mono-numbers text-[#F59E0B] flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <Clock className="w-3.5 h-3.5 text-[#F59E0B] shrink-0 animate-spin" />
                  <span>
                    1-CANDLE COOLDOWN ACTIVE · Awaiting completed 15M candle close before next entry
                  </span>
                </div>
                {onResetCircuitBreaker && (
                  <button
                    type="button"
                    onClick={onResetCircuitBreaker}
                    className="px-1.5 py-0.5 rounded bg-[#1B283E] hover:bg-[#1B283E] text-[#F59E0B] text-[9.5px] font-bold uppercase border border-[#23324B] cursor-pointer"
                  >
                    Skip Cooldown
                  </button>
                )}
              </div>
            )}

            {/* Operational Status Strips */}
            <div className="grid grid-cols-2 gap-2 text-[11px]">
              <div className="p-2 bg-[#060B14] rounded-md border border-[#23324B] flex items-center justify-between">
                <span className="text-[#94A3B8] text-[9.5px] uppercase">Trade Status:</span>
                <span className={`font-bold text-[10px] ${
                  isPositionOpen && activeTrade
                    ? 'text-[#38BDF8]'
                    : isHardBlocked
                    ? 'text-[#F87171]'
                    : isTargetsHydrated
                    ? 'text-[#10B981]'
                    : 'text-[#94A3B8]'
                }`}>
                  {isPositionOpen && activeTrade
                    ? activeTrade.tradeStatus
                    : isHardBlocked
                    ? blockSummaryLabel
                    : isTargetsHydrated
                    ? 'CONFIRMED (PASS)'
                    : 'STANDBY'}
                </span>
              </div>

              <div className="p-2 bg-[#060B14] rounded-md border border-[#23324B] flex items-center justify-between">
                <span className="text-[#94A3B8] text-[9.5px] uppercase">Risk Status:</span>
                <span className={`font-bold text-[10px] ${
                  isPositionOpen && activeTrade?.riskStatus === 'RISK-FREE' 
                    ? 'text-[#10B981]' 
                    : isPositionOpen && activeTrade?.riskStatus === 'PROFIT_LOCKED'
                    ? 'text-[#F59E0B]'
                    : isHardBlocked
                    ? 'text-[#F87171]'
                    : isTargetsHydrated
                    ? 'text-[#10B981]'
                    : 'text-[#94A3B8]'
                }`}>
                  {isPositionOpen && activeTrade
                    ? activeTrade.riskStatus === 'RISK-FREE' ? 'BREAK-EVEN LOCK' : activeTrade.riskStatus
                    : isHardBlocked
                    ? 'EXECUTION PAUSED'
                    : isTargetsHydrated
                    ? 'READY (PASS)'
                    : 'STANDBY'}
                </span>
              </div>
            </div>

            {/* Intelligence Verdict */}
            <div className="p-2.5 bg-[#060B14] rounded-md border border-[#23324B] text-xs">
              <span className="text-[#38BDF8] font-bold text-[9.5px] uppercase tracking-wider block mb-0.5">
                AI Verdict:
              </span>
              <p className="italic text-[#E2E8F0] font-mono text-[10.5px] leading-relaxed line-clamp-2">
                "{isPositionOpen && activeTrade?.aiVerdict ? activeTrade.aiVerdict : currentSignal.aiVerdict}"
              </p>
            </div>
          </div>

          {/* Action Trigger Pad */}
          <div className="pt-2 border-t border-[#23324B] space-y-2">
            {isTradeForSelected && activeTrade?.bracketWarning && (
              <div className="p-2 rounded-md bg-[#1B283E] border border-[#23324B] text-[10.5px] text-[#F59E0B] font-mono-numbers flex items-start gap-2">
                <AlertTriangle className="w-3.5 h-3.5 text-[#F59E0B] shrink-0 mt-0.5" />
                <span>
                  <strong>Position Open · Bracket Note:</strong> {activeTrade.bracketWarning}
                </span>
              </div>
            )}
            {isLiveUnverified && (
              <div className="p-2.5 rounded-md bg-[#0E1626] border border-[#23324B] text-[11px] text-[#F59E0B] font-mono-numbers flex items-center justify-between gap-2">
                <span>API Keys Required — Connect in Settings</span>
                {onOpenSettings && (
                  <button
                    type="button"
                    onClick={onOpenSettings}
                    className="btn-delta-sm btn-primary shrink-0"
                  >
                    Settings
                  </button>
                )}
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2">
              {!isPositionOpen || !activeTrade ? (
                <>
                  {(isOverdue || isInvalidated) && !isLiveUnverified && (
                    <button
                      type="button"
                      onClick={handleRefreshSignalAction}
                      className="btn-delta-lg btn-danger uppercase"
                      title="Re-anchor stale signal levels to live market price"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      <span>Refresh Signal</span>
                    </button>
                  )}
                  {effectiveStandby && !isLiveUnverified && !isHardBlocked && (
                    <button
                      type="button"
                      onClick={() => {
                        setLocalStandbyAfterExit(false);
                        if (onConfirmSignal) onConfirmSignal();
                      }}
                      className="flex-1 btn-delta btn-toggle-active uppercase"
                    >
                      <ShieldCheck className="w-4 h-4" />
                      <span>Confirm Signal (PASS)</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => onExecuteSniperTrade()}
                    disabled={
                      isExecuting ||
                      isExecutionBlocked ||
                      (!isTargetsHydrated && !isBypassActive)
                    }
                    title={
                      isLiveUnverified
                        ? 'Connect Delta Exchange API Keys in Settings to trade live'
                        : isOverdue
                        ? 'Execution paused: Signal is overdue/stale. Refresh signal first.'
                        : isWideCprBlocked
                        ? 'Execution paused: WIDE CPR (CHOP RISK). Check Bypass HTF / VWAP Guard to override in Paper mode.'
                        : isGate1Fail
                        ? 'Execution paused: Gate 1 Signal Validation failed.'
                        : isBypassActive
                        ? `[EXECUTE ${effectiveSignal}] — [Bypass HTF / VWAP Guard (Paper)] Active`
                        : !isTargetsHydrated
                        ? 'Targets in Standby (---). Confirm signal (PASS) to hydrate targets.'
                        : `Execute Sniper ${effectiveSignal} (${effectiveLotSize} ${selectedSymbol})`
                    }
                    className={`w-full flex-1 min-h-[44px] h-auto px-4 py-2.5 rounded-xl font-bold text-xs tracking-wide inline-flex items-center justify-center gap-2 whitespace-normal text-center uppercase select-none cursor-pointer transition-all duration-150 disabled:opacity-55 disabled:cursor-not-allowed ${isShort ? 'btn-danger' : 'btn-primary'}`}
                  >
                    <Zap className="w-4 h-4 fill-current shrink-0" />
                    <div className="flex flex-col items-center justify-center leading-snug text-center min-w-0">
                      <span className="whitespace-normal break-words">
                        {isLiveUnverified
                          ? 'Connect API Keys'
                          : isExecuting
                          ? 'Routing...'
                          : isExecutionBlocked
                          ? blockButtonPrimaryLabel
                          : !isTargetsHydrated && !isBypassActive
                          ? 'Standby (---)'
                          : isShort
                          ? `EXECUTE SHORT (${effectiveLotSize.toFixed(3)} ${cleanSymbolBase} · ${effectiveContractsCount} cts)`
                          : `EXECUTE LONG (${effectiveLotSize.toFixed(3)} ${cleanSymbolBase} · ${effectiveContractsCount} cts)`}
                      </span>
                      {(!isExecutionBlocked || !blockButtonPrimaryLabel.includes(blockGateStatusLabel)) && (
                        <span className="text-[10px] font-mono opacity-85 whitespace-normal break-words mt-0.5">
                          {isExecutionBlocked
                            ? blockGateStatusLabel
                            : isAutoSniperEnabled
                            ? 'AUTO-FIRING ON TOUCH'
                            : 'MANUAL CONFIRM REQUIRED'}
                        </span>
                      )}
                    </div>
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    setLocalStandbyAfterExit(true);
                    onCloseSniperTrade('Manual Hard Reset');
                  }}
                  className="w-full min-h-[44px] h-auto px-4 py-2.5 rounded-xl font-bold text-xs tracking-wide inline-flex items-center justify-center gap-2 whitespace-normal text-center btn-danger uppercase cursor-pointer"
                >
                  <X className="w-4 h-4 shrink-0" />
                  <span>
                    Close Sniper Position ({sniperNetPnlFmt.combined})
                  </span>
                </button>
              )}
            </div>
          </div>
        </div>
        </div>

        {/* ═══════════════════════════════════════════════════════════
            FULL-WIDTH: ACTIVE POSITION + 5-STAGE PROFIT LADDER (HORIZONTAL STEP ROWS)
            ═══════════════════════════════════════════════════════════ */}
        <div className="order-3 w-full min-w-0 max-w-full flex flex-col items-stretch gap-4">
          {hasActivePosForView && posEntryForView > 0 && (
            <ActivePositionPanel
              symbol={syncedPosForView?.symbol || selectedSymbol}
              side={syncedPosForView?.side || (isShort ? 'SHORT' : 'LONG')}
              entryPrice={posEntryForView}
              initialStopLoss={posInitSlForView}
              activeStopLoss={posActiveSlForView}
              tp1={effectiveTp1}
              tp2={effectiveTp2}
              tp3={effectiveTp3}
              currentStageLabel={stageLabelMapForView[activeStageNumForView] || 'STEP 01 — FEE-BUFFERED BE / ARM'}
              protectedFloorPrice={posFloorForView}
              protectedFloorR={posFloorRForView}
              contracts={posContractsForView}
              ownerStrategyId={syncedPosForView?.ownerStrategyId || activeStrategyMode}
              signalId={syncedPosForView?.signalId || activeTrade?.id}
              exchangeSyncStatus={
                syncedPosForView?.exchangeSyncStatus ||
                cloudSyncSnapshot?.exchangeSyncState?.status ||
                'SYNCED'
              }
              exchangeSyncError={
                syncedPosForView?.exchangeSyncError ||
                cloudSyncSnapshot?.exchangeSyncState?.error ||
                null
              }
              isReconciling={isReconcilingExchange}
              onReconcile={() => void reconcileWithExchange()}
            />
          )}

          {currentSignal.virginCpr?.hasWarning && currentSignal.virginCpr.warningMessage && (
            <div className="px-3 py-1.5 rounded-md bg-[#1B283E] border border-[#23324B] text-[#F59E0B] text-[10.5px] font-mono-numbers flex items-center gap-2 min-w-0 max-w-full">
              <AlertTriangle className="w-3.5 h-3.5 text-[#F59E0B] shrink-0" />
              <span
                className="truncate min-w-0"
                title={`VIRGIN CPR TP GUARD: ${currentSignal.virginCpr.warningMessage}${
                  currentSignal.virginCpr.suggestedTpCap ? ` (Cap: ${currencyPrefix}${currentSignal.virginCpr.suggestedTpCap.toLocaleString()})` : ''
                }`}
              >
                <strong className="text-[#F59E0B]">VIRGIN CPR TP GUARD:</strong> {currentSignal.virginCpr.warningMessage}
                {currentSignal.virginCpr.suggestedTpCap ? ` (Cap: ${currencyPrefix}${currentSignal.virginCpr.suggestedTpCap.toLocaleString()})` : ''}
              </span>
            </div>
          )}
          <ProfitLadder
            side={
              isTradeForSelected && activeTrade
                ? activeTrade.signal === 'SHORT'
                  ? 'SHORT'
                  : 'LONG'
                : isShort
                ? 'SHORT'
                : 'LONG'
            }
            limitEntryPrice={effectiveEntry}
            initialStopLoss={effectiveInitialStopLoss}
            stopLossPrice={effectiveStopLoss}
            entryPrice={effectiveEntry}
            markPrice={livePrice}
            stopLoss={effectiveInitialStopLoss}
            activeStopLoss={effectiveStopLoss}
            size={effectiveCoinQty}
            contracts={
              (isTradeForSelected ? (activeTrade as any)?.contractsCount ?? (activeTrade as any)?.contracts : undefined) ??
              effectiveContractsCount
            }
            strategyType={
              isMicro15
                ? 'PERP_MICRO_15'
                : isPaSniper25Mode
                ? 'PERP_PA_SNIPER_25'
                : isCamarilla25Mode
                ? 'PERP_CAMARILLA_25'
                : isMicro25
                ? 'PERP_PA_SNIPER_25'
                : isSmcFvgMode
                ? 'PERP_SMC_FVG_SWEEP'
                : 'PERP_STANDARD_50'
            }
            symbol={normalizePairKey(selectedSymbol)}
            activePositionSymbol={isTradeForSelected && activeTrade ? activeTrade.symbol : undefined}
            isTradeActive={isTradeForSelected}
            unrealizedPnlUsd={isTradeForSelected ? liveOpenUnrealisedUsd : undefined}
            hitFlags={[
              Boolean(isTradeForSelected && activeTrade?.tp1Hit),
              Boolean(isTradeForSelected && activeTrade?.tp2Hit),
              Boolean(isTradeForSelected && activeTrade?.tp3Hit),
              Boolean(isTradeForSelected && activeTrade?.tp4Hit),
            ]}
            usdInrRate={liveUsdInrRate}
            currencyPrefix={currencyPrefix}
            ema9_5m={currentSignal.ema921Cross?.ema9_5m || currentSignal.ema9}
            ema21_5m={currentSignal.ema921Cross?.ema21_5m || currentSignal.ema21}
            atr5m={currentSignal.camarilla?.atr5m}
            extendedRunnerEnabled={Boolean(
              (isTradeForSelected ? (activeTrade as any)?.extendedRunnerEnabled : undefined) ??
                strategyTargets?.extendedRunnerEnabled ??
                true
            )}
          />
        </div>

      {/* ═══════════════════════════════════════════════════════════
          BALANCED 2-COLUMN WORKSPACE: AI INSTITUTIONAL CONDUIT + SIGNAL VALIDATOR & RISK GATES
          ═══════════════════════════════════════════════════════════ */}
      <div className="order-5 grid grid-cols-1 xl:grid-cols-2 gap-4 items-start min-w-0 max-w-full">
      <div className="panel-delta font-mono-numbers">
        <div className="p-5 space-y-3">
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <div className="w-7 h-7 rounded-md bg-[#1B283E] border border-[#38BDF8]/40 flex items-center justify-center text-[#38BDF8] shrink-0">
                <Cpu className="w-3.5 h-3.5" />
              </div>
              <div className="min-w-0">
                <span className="panel-delta-title text-xs block truncate">
                  AI Institutional Command Conduit
                </span>
                <div className="text-[10px] text-[#94A3B8] mt-0.5 tabular-nums">
                  Consensus <strong className="text-[#10B981]">{currentSignal.confidence}%</strong> · {currentSignal.confidenceStatus}
                </div>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            {setSignalSource && (
              <div className="inline-flex items-center p-0.5 bg-[#0E1626] border border-[#23324B] rounded-md gap-1">
                <button
                  type="button"
                  onClick={() => setSignalSource('COMMAND_CENTER')}
                  className={`btn-delta-sm ${signalSource === 'COMMAND_CENTER' ? 'btn-toggle-active' : 'btn-secondary'}`}
                  title="Source signals directly from AI Command Center"
                >
                  <Zap className="w-3 h-3" />
                  <span>AI</span>
                </button>
                <button
                  type="button"
                  onClick={() => setSignalSource('QUANT_ALGO')}
                  className={`btn-delta-sm ${signalSource === 'QUANT_ALGO' ? 'btn-toggle-active' : 'btn-secondary'}`}
                  title="Source signals from quantitative algorithmic rules"
                >
                  Quant
                </button>
              </div>
            )}

            {onRefreshAiAnalysis && (
              <button
                type="button"
                onClick={() => onRefreshAiAnalysis(selectedSymbol, selectedTimeframe)}
                disabled={isAiLoading}
                className="btn-delta-sm btn-secondary"
                title="Fetch latest real-time reasoning"
              >
                <RefreshCw className={`w-3 h-3 ${isAiLoading ? 'animate-spin' : ''}`} />
                <span>{isAiLoading ? 'Sync...' : 'Re-Run'}</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => setIsAiDiagnosticsOpen(!isAiDiagnosticsOpen)}
              className="btn-delta-sm btn-secondary"
            >
              <span>{isAiDiagnosticsOpen ? 'Hide' : 'Agents'}</span>
              {isAiDiagnosticsOpen ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
            </button>
          </div>
        </div>

        {isAiDiagnosticsOpen && (
          <div className="p-5 pt-3 border-t border-[#23324B] space-y-3 text-xs">
            <div className="grid grid-cols-1 gap-2">
              <div className="p-2 bg-[#060B14] rounded-md border border-[#23324B]">
                <div className="flex items-center justify-between mb-0.5">
                  <span className="text-[#38BDF8] font-bold">Trend Agent</span>
                  <span className="text-[9.5px] text-[#10B981]">ALIGNED</span>
                </div>
                <p className="text-[#E2E8F0] text-[10.5px] leading-snug line-clamp-2">
                  {currentSignal.commandCenterAgentConsensus?.trendAgent || aiAnalysis?.multiAgentConsensus?.trendAgent || 'EMA 50 stacked above EMA 200 on 1h.'}
                </p>
              </div>
              <div className="p-2 bg-[#060B14] rounded-md border border-[#23324B]">
                <div className="flex items-center justify-between mb-0.5">
                  <span className="text-[#10B981] font-bold">Scalper Agent</span>
                  <span className="text-[9.5px] text-[#10B981]">CONFIRMED</span>
                </div>
                <p className="text-[#E2E8F0] text-[10.5px] leading-snug line-clamp-2">
                  {currentSignal.commandCenterAgentConsensus?.scalperAgent || aiAnalysis?.multiAgentConsensus?.scalperAgent || '5m volume cluster confirmed absorption.'}
                </p>
              </div>
              <div className="p-2 bg-[#060B14] rounded-md border border-[#23324B]">
                <div className="flex items-center justify-between mb-0.5">
                  <span className="text-[#F59E0B] font-bold">Sentiment / Risk</span>
                  <span className="text-[9.5px] text-[#10B981]">SAFE R:R</span>
                </div>
                <p className="text-[#E2E8F0] text-[10.5px] leading-snug line-clamp-2">
                  {currentSignal.commandCenterAgentConsensus?.riskAgent || aiAnalysis?.multiAgentConsensus?.riskAgent || 'Invalidation strictly beyond trailing threshold.'}
                </p>
              </div>
            </div>
            <div className="pt-1.5 border-t border-[#23324B] text-[10px] text-[#94A3B8] space-y-1">
              <div className="flex items-center justify-between">
                <span>Sentiment:</span>
                <strong className={directionalBias === 'BEARISH' ? 'text-[#F87171]' : directionalBias === 'BULLISH' ? 'text-[#10B981]' : 'text-[#F59E0B]'}>
                  {directionalBias === 'BEARISH'
                    ? `${directionalStrengthPct}% Bearish`
                    : directionalBias === 'BULLISH'
                    ? `${directionalStrengthPct}% Bullish`
                    : '50% Neutral'}
                </strong>
              </div>
              <div className="flex items-center justify-between">
                <span>Fear &amp; Greed:</span>
                <strong className="text-[#F59E0B]">{currentSignal.commandCenterFearGreed?.score || 71} ({currentSignal.commandCenterFearGreed?.label || 'Greed'})</strong>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* SIGNAL VALIDATOR & RISK GATES */}
      <CollapsibleTierPanel
        id="sniper-validation-and-risk-gates"
        title={`Signal Validator (${unifiedSniperGatesRes.strategyBadge} · ${activeStrategyGatesCount}-Gate)`}
        tierLabel="PRE-FLIGHT"
        bodyClassName="p-4"
        icon={<ShieldCheck className="w-4 h-4 text-[#10B981]" />}
        defaultExpandedWhenIdle={!activeTrade}
        summary={
          <>
            <span
              className={`font-bold tabular-nums ${
                unifiedSniperGatesRes.overallStatus === 'PASSED'
                  ? 'text-[#10B981]'
                  : unifiedSniperGatesRes.overallStatus === 'BLOCKED'
                  ? 'text-[#F87171]'
                  : 'text-[#F59E0B]'
              }`}
            >
              {activeStrategyPassedCount}/{activeStrategyGatesCount} GATES {unifiedSniperGatesRes.overallStatus}
            </span>
            <span className="text-[#64748B]">·</span>
            <span
              className={
                activeStrategyAllGatesPassed || isBypassActive
                  ? 'text-[#10B981] font-bold'
                  : unifiedSniperGatesRes.overallStatus === 'BLOCKED'
                  ? 'text-[#F87171] font-semibold'
                  : 'text-[#F59E0B] font-semibold'
              }
            >
              {activeStrategyAllGatesPassed
                ? 'PASS / READY'
                : isBypassActive
                ? 'APPROVED (OVERRIDE)'
                : unifiedSniperGatesRes.statusBannerLabel}
            </span>
          </>
        }
      >
        <div id="ai-signal-validator" className="panel-delta overflow-hidden">
          <div className="panel-delta-header">
            <div className="panel-delta-title">
              <ShieldCheck className="w-4 h-4 text-[#10B981] shrink-0" />
              <span className="truncate">
                {unifiedSniperGatesRes.strategyBadge} ({activeStrategyContext.contextTitle}) — {activeStrategyGatesCount}-Gate Unified Validator
              </span>
            </div>
            <span
              className={`badge-delta font-mono-numbers ${
                unifiedSniperGatesRes.overallStatus === 'PASSED' || isBypassActive
                  ? 'badge-delta-live'
                  : unifiedSniperGatesRes.overallStatus === 'BLOCKED'
                  ? 'badge-delta-danger'
                  : 'badge-delta-paper'
              }`}
            >
              {activeStrategyAllGatesPassed
                ? `${activeStrategyPassedCount}/${activeStrategyGatesCount} PASS · READY`
                : isBypassActive
                ? 'OVERRIDE ACTIVE'
                : `${activeStrategyPassedCount}/${activeStrategyGatesCount} ${unifiedSniperGatesRes.overallStatus}`}
            </span>
          </div>
          <div className="panel-delta-body space-y-2">
            <div
              className={`grid gap-1.5 h-1.5 ${
                unifiedSniperGatesRes.gates.length === 3
                  ? 'grid-cols-3'
                  : unifiedSniperGatesRes.gates.length === 4
                  ? 'grid-cols-4'
                  : unifiedSniperGatesRes.gates.length === 12
                  ? 'grid-cols-12'
                  : 'grid-cols-7'
              }`}
            >
              {unifiedSniperGatesRes.gates.map((g) => (
                <div
                  key={`bar-${g.index}`}
                  className={`h-full rounded-full ${
                    g.status === 'PASSED'
                      ? 'bg-[#10B981]'
                      : g.status === 'BLOCKED'
                      ? 'bg-[#F87171]'
                      : 'bg-[#F59E0B]/60'
                  }`}
                />
              ))}
            </div>
            <div className="grid grid-cols-1 gap-2 text-xs font-mono-numbers">
              {unifiedSniperGatesRes.gates.map((gate) => (
                <div
                  key={gate.id}
                  className="p-2.5 rounded-lg border border-[#23324B] bg-[#0E1626] flex flex-col gap-1 min-w-0"
                >
                  <div className="flex flex-wrap items-center justify-between gap-1.5 min-w-0">
                    <span className="text-[#E2E8F0] font-semibold text-[11px] flex items-center gap-1 min-w-0">
                      <span className="text-[#64748B] shrink-0">{gate.index} ·</span>
                      {gate.status === 'PASSED' ? (
                        <CheckCircle className="w-3 h-3 text-[#10B981] shrink-0" />
                      ) : gate.status === 'BLOCKED' ? (
                        <XCircle className="w-3 h-3 text-[#F87171] shrink-0" />
                      ) : (
                        <Clock className="w-3 h-3 text-[#F59E0B] shrink-0" />
                      )}
                      <span className="break-words whitespace-normal">{gate.label}</span>
                    </span>
                    <span
                      className={`px-1.5 py-0.5 rounded text-[9.5px] font-bold border border-[#23324B] bg-[#060B14] shrink-0 tabular-nums ${
                        gate.status === 'PASSED'
                          ? 'text-[#10B981]'
                          : gate.status === 'BLOCKED'
                          ? 'text-[#F87171]'
                          : 'text-[#F59E0B]'
                      }`}
                    >
                      {gate.readout}
                    </span>
                  </div>
                  {gate.pullbackTargetText && (
                    <div className={`text-[10px] pl-4 font-semibold ${gate.status === 'PASSED' ? 'text-[#10B981]' : 'text-[#F59E0B]'}`}>
                      {gate.pullbackTargetText}
                    </div>
                  )}
                  <p className="text-[10px] text-[#94A3B8] leading-snug pl-4 break-words">{gate.detail}</p>
                </div>
              ))}
            </div>
            {unifiedSniperGatesRes.blockReason && (
              <div
                className={`text-[10px] pt-1 border-t border-[#23324B] ${
                  unifiedSniperGatesRes.overallStatus === 'BLOCKED' ? 'text-[#F87171]' : 'text-[#F59E0B]'
                }`}
              >
                {unifiedSniperGatesRes.blockReason}
              </div>
            )}
          </div>
        </div>
      </CollapsibleTierPanel>

      {isEma921Mode && (
        <div className="xl:col-span-2 min-w-0">
          <MicroQualityPanel
            symbol={selectedSymbol}
            tradingMode={tradingMode}
            candles4h={candles4hArr}
            candles1h={candles1hArr}
            candles15m={candles15mArr}
            candles5m={candles5mArr}
            externalGateOutcome={{
              evaluated: true,
              passed: activeStrategyAllGatesPassed,
              reason: unifiedSniperGatesRes.blockReason,
            }}
          />
        </div>
      )}
      </div>

      {/* ═══════════════════════════════════════════════════════════
          FULL-WIDTH: SNIPER SCALPING REAL-TIME AUDIT LOG
          ═══════════════════════════════════════════════════════════ */}
      <CollapsibleTierPanel
        id="sniper-audit-log-tray"
        title="Sniper Scalping Real-Time Audit Log"
        tierLabel="AUDIT LOG"
        className="order-6 w-full"
        bodyClassName="p-4"
        icon={<Activity className="w-4 h-4 text-[#38BDF8]" />}
        defaultExpandedWhenIdle={false}
        summary={
          <>
            <span className="px-1.5 py-0.5 rounded bg-[#141E30] border border-[#38BDF8]/40 text-[#38BDF8] font-bold">
              {tradeLogs.length} events
            </span>
            {tradeLogs.length > 0 && (
              <>
                <span className="text-[#64748B]">·</span>
                <span className="truncate max-w-[240px] text-[#E2E8F0]">Latest: {tradeLogs[0]?.title}</span>
              </>
            )}
          </>
        }
        headerActions={
          <button
            type="button"
            onClick={() => onClearTradeLogs && onClearTradeLogs()}
            disabled={tradeLogs.length === 0}
            className="btn-delta-sm btn-secondary"
            title="Clear audit log history"
          >
            <Trash2 className="w-3 h-3" />
            <span>Clear</span>
          </button>
        }
      >
        {tradeLogs.length === 0 ? (
          <div className="py-4 text-center text-xs text-[#64748B] font-mono-numbers">
            Sniper engine active. Waiting for signal execution or target triggers...
          </div>
        ) : (
          <div className="space-y-1.5 max-h-48 overflow-y-auto pr-1 text-xs font-mono-numbers divide-y divide-[#23324B]">
            {tradeLogs.map((log) => (
              <div key={log.id} className="pt-2 flex items-start justify-between gap-3">
                <div className="space-y-0.5">
                  <div className="flex items-center gap-2">
                    <span className={`badge-delta ${
                      log.type === 'ENTRY' || log.type === 'EXECUTION' || log.type === 'AUTOPILOT'
                        ? 'badge-delta-live'
                        : log.type === 'CONDUIT' || log.type === 'SIGNAL' || log.type === 'TP1' || log.type === 'TP2' || log.type === 'TP3' || log.type === 'TP4'
                        ? 'badge-delta-armed'
                        : log.type === 'TRAILING'
                        ? 'badge-delta-paper'
                        : log.type === 'POSITION_MISMATCH_DETECTED'
                        ? 'bg-[#0E1626] text-[#F87171] border border-[#23324B]'
                        : 'badge-delta-danger'
                    }`}>
                      {log.type === 'POSITION_MISMATCH_DETECTED' ? (
                        <span className="inline-flex items-center gap-1 font-bold text-[#F87171]">
                          <AlertTriangle className="w-2.5 h-2.5" />
                          <span>MISMATCH</span>
                        </span>
                      ) : log.type === 'CONDUIT' ? (
                        <span className="inline-flex items-center gap-1">
                          <Cpu className="w-2.5 h-2.5" />
                          <span>CONDUIT</span>
                        </span>
                      ) : (
                        log.type
                      )}
                    </span>
                    <span className="font-bold text-[#E2E8F0] text-xs">{log.title}</span>
                  </div>
                  <p className="text-[#94A3B8] text-[11px] font-sans">{log.description}</p>
                </div>
                <span className="text-[10px] text-[#64748B] whitespace-nowrap">
                  {new Date(log.timestamp).toLocaleTimeString()}
                </span>
              </div>
            ))}
          </div>
        )}
      </CollapsibleTierPanel>

      <BtcStrategyReportModal
        isOpen={isStrategyReportOpen}
        onClose={() => setIsStrategyReportOpen(false)}
        currentSignal={currentSignal}
        currencyPrefix={currencyPrefix}
      />
    </div>
  );
});

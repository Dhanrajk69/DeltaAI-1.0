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
import { computeStrategyTargetLadderLevels } from '../utils/profitLadder';
import { evaluateGate8DirectionalConfluence } from '../utils/gate8Confluence';
import { CollapsibleTierPanel } from './CollapsibleTierPanel';
import { BtcStrategyReportModal } from './BtcStrategyReportModal';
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
            ? 'badge-delta-danger animate-pulse'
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
  manualLotSize,
  setManualLotSize,
  pendingLimitOrder,
  onCancelPendingLimitOrder,
  sniperStrategyMode = 'UNIFIED_MTF_PULLBACK',
  setSniperStrategyMode,
}) => {
  const { autoPilotByPair, toggleAutoPilotForPair, autoHedgeTriggerR } = useGlobalTrading();
  const canonicalSelectedPair = normalizePairKey(selectedSymbol);
  const isAutoSniperEnabled = Boolean(autoPilotByPair[canonicalSelectedPair]);
  const setIsAutoSniperEnabled = (val: boolean) => {
    void toggleAutoPilotForPair(selectedSymbol, val);
  };
  const activeStrategyMode = sniperStrategyMode || currentSignal.sniperStrategyMode || 'UNIFIED_MTF_PULLBACK';
  const isEma921Mode = activeStrategyMode === 'EMA_9_21_MOMENTUM_5M';
  const isCamarilla25Mode = activeStrategyMode === 'CAMARILLA_SNAPBACK_25';
  const isPaper = tradingMode === 'PAPER';
  const isBypassActive = Boolean(isPaper && (bypassHtfFilter || currentSignal.riskChecks.bypassActive));
  const isLiveUnverified = tradingMode === 'LIVE' && !isLiveApiAuthenticated;
  const {
    lockedActiveSignal,
    signalValidity: contextSignalValidity,
    refreshLockedSignal,
  } = useAiMatrixCorrelation();
  const {
    isHydrated,
    allowCounterTrendScalps,
    setAllowCounterTrendScalps,
    autoHedgeShieldArmed,
    autoRegimeEnabled,
    setAutoRegimeEnabled,
    toggleAuto,
  } = useControlState();
  const {
    defaultLotSize,
    lotSizingMode,
    maxRiskPerTradePct,
    maxLeverageCap,
    marginMode,
    leverageSyncLocked,
    setLotSizingMode,
    getContractsCount,
  } = useCapitalAllocation();
  const { positions, positionMismatchWarning, clearPositionMismatchWarning } = usePortfolio();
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

  // Signal & Position Direction Resolution
  const effectiveSignal: 'LONG' | 'SHORT' = propActiveTrade ? (propActiveTrade.signal === 'SHORT' ? 'SHORT' : 'LONG') : currentSignal.signal;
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
    : (propScalpTier || currentSignal.scalpTier || (isEma921Mode ? 'TIER_15' : isCamarilla25Mode ? 'TIER_25' : effectiveExposureMode === 'MICRO_15' ? 'TIER_15' : effectiveExposureMode === 'MICRO_25' ? 'TIER_25' : 'TIER_50'));
  const isMicro15 = activeScalpTier === 'TIER_15' || effectiveExposureMode === 'MICRO_15' || isEma921Mode;
  const isMicro25 = activeScalpTier === 'TIER_25' || effectiveExposureMode === 'MICRO_25' || isCamarilla25Mode;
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

  const plannedSlDist = plannedEntry > 0 ? Math.max(plannedEntry * 0.0045, selectedPairSpec.tickSize * 4) : 0;
  const plannedStopLoss = roundPriceToPairTick(
    isShort ? plannedEntry + plannedSlDist : plannedEntry - plannedSlDist,
    selectedSymbol
  );

  const plannedStrategyLevels = computeStrategyTargetLadderLevels({
    side: isShort ? 'SHORT' : 'LONG',
    entryPrice: plannedEntry,
    contracts: Math.max(1, effectiveContractsCount || 1),
    symbol: selectedSymbol,
    strategyType: isMicro15 ? 'PERP_MICRO_15' : isMicro25 ? 'PERP_CAMARILLA_25' : 'PERP_STANDARD_50',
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

  const effectiveEntry = isTradeForSelected && activeTrade
    ? activeTrade.entryPrice
    : matchingLockedSnapshot && matchingLockedSnapshot.entryPrice > 0
    ? matchingLockedSnapshot.entryPrice
    : isSignalEntryInScale
    ? currentSignal.entryPrice
    : plannedEntry;

  const isSignalSlInScale =
    currentSignal.initialStopLoss > 0 &&
    (!currentSignal.symbol || normalizePerpSymbol(currentSignal.symbol) === normalizePerpSymbol(selectedSymbol)) &&
    (effectiveEntry <= 0 ||
      (currentSignal.initialStopLoss / effectiveEntry >= 0.4 && currentSignal.initialStopLoss / effectiveEntry <= 2.5));

  const effectiveStopLoss = isTradeForSelected && activeTrade
    ? activeTrade.currentStopLoss
    : matchingLockedSnapshot && matchingLockedSnapshot.stopLoss > 0
    ? matchingLockedSnapshot.stopLoss
    : isSignalSlInScale
    ? currentSignal.initialStopLoss
    : plannedStopLoss;

  const effectiveTp1 = isTradeForSelected && activeTrade
    ? activeTrade.tp1
    : matchingLockedSnapshot && matchingLockedSnapshot.tp1 > 0
    ? matchingLockedSnapshot.tp1
    : currentSignal.tp1 > 0
    ? currentSignal.tp1
    : plannedTp1;

  const effectiveTp2 = isTradeForSelected && activeTrade
    ? activeTrade.tp2
    : matchingLockedSnapshot && matchingLockedSnapshot.tp2 > 0
    ? matchingLockedSnapshot.tp2
    : currentSignal.tp2 > 0
    ? currentSignal.tp2
    : plannedTp2;

  const effectiveTp3 = isTradeForSelected && activeTrade
    ? activeTrade.tp3
    : matchingLockedSnapshot && matchingLockedSnapshot.tp3 > 0
    ? matchingLockedSnapshot.tp3
    : currentSignal.tp3 > 0
    ? currentSignal.tp3
    : plannedTp3;

  const effectiveTp4 = isTradeForSelected && activeTrade
    ? activeTrade.tp4
    : matchingLockedSnapshot && matchingLockedSnapshot.tp4 > 0
    ? matchingLockedSnapshot.tp4
    : currentSignal.tp4 > 0
    ? currentSignal.tp4
    : plannedTp4;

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
  const isAntiChopBlocked = isMicro15 && currentSignal.riskChecks?.microAntiChopPassed === false;
  const isGate1Fail = Boolean(
    !isBypassActive &&
    !currentSignal.riskChecks.signalValidationPassed
  );
  const isNoTradeRegime = isEma921Mode
    ? Boolean(currentSignal.ema921Cross && !currentSignal.ema921Cross.filtersPassed && !isBypassActive)
    : Boolean(currentSignal.regimeRouter?.isNoTrade && !isBypassActive);
  const isUtcCapBlocked = (currentSignal.utcDayTradesCount ?? 0) >= 3 && !isBypassActive;
  const isPostSlBarsBlocked = (currentSignal.postSlCooldownBarsRemaining ?? 0) > 0 && !isBypassActive;
  const isHardBlocked = Boolean(
    !isTradeForSelected &&
    (isLiveUnverified || isOverdue || isInvalidated || isNoTradeRegime || isUtcCapBlocked || isPostSlBarsBlocked || isWideCprBlocked || isGate1Fail || isMarginCapBlocked || isAntiChopBlocked)
  );
  const isExecutionBlocked = Boolean(
    !isTradeForSelected &&
    (isHardBlocked || (!currentSignal.riskChecks.tradeApproved && !isBypassActive))
  );

  const blockSummaryLabel = isInvalidated
    ? activeSignalValidity.breachType === 'SL_INVALIDATED'
      ? 'INVALIDATED (SL HIT)'
      : 'COMPLETED (TP HIT)'
    : isNoTradeRegime
    ? isEma921Mode
      ? '5M EMA 9/21 FILTER'
      : 'NO TRADE (CHOP / LOW VOLATILITY)'
    : isUtcCapBlocked
    ? 'UTC CAP REACHED (3/3)'
    : isPostSlBarsBlocked
    ? `POST-SL COOLDOWN (${currentSignal.postSlCooldownBarsRemaining}B)`
    : isOverdueOnly
    ? 'BLOCKED (OVERDUE)'
    : isMarginCapBlocked
    ? 'BLOCKED (MARGIN >= 65%)'
    : isAntiChopBlocked
    ? (currentSignal.riskChecks?.microSlCooldownRemainingSec ?? 0) > 0
      ? 'COOLDOWN (POST-SL)'
      : 'CAP REACHED'
    : isWideCprBlocked
    ? 'BLOCKED (WIDE CPR CHOP)'
    : isGate1Fail
    ? 'BLOCKED (GATE FAIL)'
    : 'BLOCKED (RISK GATE)';

  const blockButtonPrimaryLabel = isInvalidated
    ? activeSignalValidity.breachType === 'SL_INVALIDATED'
      ? 'EXECUTION PAUSED · SL INVALIDATED (REFRESH)'
      : 'EXECUTION PAUSED · TARGET COMPLETED (REFRESH)'
    : isNoTradeRegime
    ? isEma921Mode
      ? 'NO TRADE · 5M EMA 9/21 CHOP FILTER ACTIVE'
      : 'NO TRADE (CHOP / LOW VOLATILITY)'
    : isUtcCapBlocked
    ? 'DAILY UTC LIMIT REACHED (3/3 TRADES)'
    : isPostSlBarsBlocked
    ? `POST-SL COOLDOWN (${currentSignal.postSlCooldownBarsRemaining} BARS REMAINING)`
    : isOverdueOnly
    ? 'EXECUTION PAUSED · SIGNAL OVERDUE (REFRESH)'
    : isMarginCapBlocked
    ? 'EXECUTION PAUSED · ACCOUNT MARGIN >= 65%'
    : isAntiChopBlocked
    ? (currentSignal.riskChecks?.microSlCooldownRemainingSec ?? 0) > 0
      ? `ANTI-CHOP · POST-SL COOLDOWN (${Math.ceil((currentSignal.riskChecks?.microSlCooldownRemainingSec ?? 0) / 60)}m)`
      : 'ANTI-CHOP · CAP REACHED'
    : isWideCprBlocked
    ? 'EXECUTION PAUSED · WIDE CPR CHOP FILTER'
    : isGate1Fail
    ? 'EXECUTION PAUSED · GATE VALIDATION PENDING'
    : 'EXECUTION PAUSED · RISK GATE HOLD';

  const blockGateStatusLabel = isInvalidated
    ? activeSignalValidity.breachType === 'SL_INVALIDATED'
      ? 'SL HIT · SETUP INVALIDATED'
      : 'TP REACHED · SETUP COMPLETED'
    : isNoTradeRegime
    ? isEma921Mode
      ? 'NO TRADE (5M EMA 9/21 FILTER)'
      : 'NO TRADE (CHOP / LOW VOLATILITY)'
    : isUtcCapBlocked
    ? 'BLOCKED · 3/3 UTC DAILY LIMIT'
    : isPostSlBarsBlocked
    ? 'BLOCKED · 3-BAR POST-SL COOLDOWN'
    : isOverdueOnly
    ? 'SIGNAL OVERDUE · REFRESH SETUP'
    : isMarginCapBlocked
    ? 'BLOCKED · MARGIN UTILIZATION >= 65%'
    : isAntiChopBlocked
    ? 'BLOCKED · ANTI-CHOP GUARD'
    : isWideCprBlocked
    ? 'BLOCKED · WIDE CPR CHOP FILTER'
    : isGate1Fail
    ? 'BLOCKED · GATE VALIDATION FAIL'
    : 'TRADE BLOCKED · RISK GATE';

  const handleRefreshSignalAction = useCallback(() => {
    refreshLockedSignal();
    if (onRefreshSignal) onRefreshSignal();
    if (onConfirmSignal) onConfirmSignal();
  }, [refreshLockedSignal, onRefreshSignal, onConfirmSignal]);

  const isArmedConditional = Boolean(
    !isHardBlocked &&
    (currentSignal.riskChecks.executionStatus === 'ARMED_CONDITIONAL' ||
      (currentSignal.validation?.htfDivergenceWarning &&
        currentSignal.confidence >= 75 &&
        currentSignal.riskChecks.confidenceThresholdMet &&
        currentSignal.riskChecks.sufficientMargin &&
        currentSignal.riskChecks.riskLimitsNotBreached))
  );

  const isSignalConfirmedPass = Boolean(
    !isHardBlocked &&
    (!effectiveStandby || isAutoSniperEnabled || isBypassActive) &&
    (currentSignal.confidence >= 75 || isBypassActive) &&
    currentSignal.confidenceStatus !== 'No Trade' &&
    (currentSignal.riskChecks.signalValidationPassed || isBypassActive) &&
    currentSignal.riskChecks.confidenceThresholdMet &&
    (currentSignal.riskChecks.tradeApproved || isBypassActive || isArmedConditional || isAutoSniperEnabled) &&
    (currentSignal.entryPrice > 0 || livePrice > 0)
  );

  const isTargetsHydrated = Boolean(
    isTradeForSelected ||
    (!isHardBlocked && (
      isSignalConfirmedPass ||
      isBypassActive ||
      isArmedConditional ||
      (isAutoSniperEnabled && currentSignal.confidence >= 75)
    ))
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
        sentimentClass: isPos ? 'text-emerald-400' : isNeg ? 'text-rose-400' : 'text-slate-300',
        badgeClass: isPos
          ? 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30'
          : isNeg
          ? 'bg-rose-500/15 text-rose-400 border-rose-500/30'
          : 'bg-slate-800/80 text-slate-300 border-slate-700/60',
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
    'Ultra Strong': 'bg-emerald-950/80 border-emerald-500 text-emerald-300 shadow-[0_0_12px_rgba(16,185,129,0.25)]',
    'Confluence Active': 'bg-cyan-950/80 border-cyan-500 text-cyan-300 shadow-[0_0_12px_rgba(6,182,212,0.35)]',
    'Strong': 'bg-teal-950/80 border-teal-500 text-teal-300',
    'Moderate': 'bg-amber-950/80 border-amber-500 text-amber-300',
    'Weak': 'bg-orange-950/80 border-orange-500 text-orange-300',
    'No Trade': 'bg-rose-950/80 border-rose-500 text-rose-300',
  }[currentSignal.confidenceStatus] || 'bg-cyan-950/80 border-cyan-500 text-cyan-300';

  // Helper for Target Status Badge
  const getTargetBadge = (targetNum: 1 | 2 | 3 | 4, _price: number) => {
    if (!isTradeForSelected) {
      return (
        <span className="text-[10px] text-slate-400 font-mono-numbers px-1.5 py-0.5 rounded bg-slate-900 border border-slate-800">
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
        <span className="inline-flex items-center gap-1 text-emerald-400 font-bold text-[10px] bg-emerald-950/80 px-1.5 py-0.5 rounded border border-emerald-700">
          <Check className="w-3 h-3 text-emerald-400" />
          <span>ACHIEVED</span>
        </span>
      );
    }

    if (activeTargetIndex === targetNum) {
      return (
        <span className="inline-flex items-center gap-1 text-cyan-300 font-bold text-[10px] bg-cyan-950 px-2 py-0.5 rounded border border-cyan-500 animate-pulse shadow-sm shadow-cyan-500/40">
          <Target className="w-3 h-3 text-cyan-400" />
          <span>ACTIVE TARGET IN PLAY</span>
        </span>
      );
    }

    if (activeTargetIndex < targetNum) {
      return (
        <span className="text-[10px] text-slate-500 font-mono-numbers px-1.5 py-0.5 rounded bg-slate-900 border border-slate-800">
          PENDING NEXT
        </span>
      );
    }

    return (
      <span className="text-[10px] text-emerald-400 font-mono-numbers">
        PASSED
      </span>
    );
  };

  return (
    <div className="flex flex-col gap-3 w-full min-w-0 max-w-full">
      {/* ═══════════════════════════════════════════════════════════
          COMPACT INTRADAY SNIPER CONTROLLER DOCK
          ═══════════════════════════════════════════════════════════ */}
      <div className="order-[10] panel-delta panel-delta-body relative z-10 space-y-2.5 min-w-0 max-w-full">
        <div className="flex flex-wrap items-center justify-between gap-2 min-w-0">
          <div className="flex items-center gap-2.5 min-w-0 max-w-full">
            <div className="w-8 h-8 rounded-lg bg-gradient-to-tr from-cyan-600 to-emerald-500 p-[1px] flex items-center justify-center shrink-0">
              <div className="w-full h-full bg-[#030718] rounded-[7px] flex items-center justify-center">
                <Crosshair className="w-4 h-4 text-emerald-400" />
              </div>
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap min-w-0">
                <span className="panel-delta-title" title="Sniper Execution Control">
                  Perpetuals Execution Control
                </span>
                <span className="text-[11px] font-mono-numbers text-slate-400">
                  · {tradingMode} · {isEma921Mode ? '5m EMA 9/21 Momentum (100pt Scalp)' : isCamarilla25Mode ? 'Camarilla Snapback ($25 Mean-Rev)' : '15m Post-Only Maker'}
                </span>
                <SignalFreshnessHeaderBadge
                  effectiveSignalTimestamp={effectiveSignalTimestamp}
                  signalGenTimeFormatted={signalGenTimeFormatted}
                  activeSignalValidity={activeSignalValidity}
                  canRefresh={isOverdue || isInvalidated}
                  onRefresh={handleRefreshSignalAction}
                />
              </div>
              <div className="text-[10px] text-slate-400 font-mono-numbers mt-0.5 break-words tabular-nums">
                INR/USD ₹{liveUsdInrRate.toFixed(2)} · {isEma921Mode ? '5m Cross + 15m EMA50 + VWAP + ADX≥20' : isCamarilla25Mode ? 'L3/L4/H3/H4/PDH/PDL Snapback + 5m RSI≤32/≥68' : '4H+1H+15M Regime Router'} · UTC Trades {currentSignal.utcDayTradesCount ?? 0}/3
              </div>
            </div>
          </div>

          {/* Right Controls: Strategy Switcher + Signal Direction + Bypass Toggle + Instrument + Timeframe + Auto-Pilot */}
          <div className="flex flex-wrap items-center gap-1.5 text-xs min-w-0 max-w-full">
            {setSniperStrategyMode && (
              <div className="inline-flex flex-wrap items-center p-1 bg-slate-900/90 border border-slate-800/80 rounded-lg text-xs gap-1 max-w-full">
                <span className="text-slate-400 px-1.5 text-[10px] uppercase font-bold">Mode:</span>
                <button
                  type="button"
                  onClick={() => {
                    if (setAutoRegimeEnabled) setAutoRegimeEnabled(false);
                    setSniperStrategyMode('UNIFIED_MTF_PULLBACK');
                  }}
                  className={`btn-delta-sm ${!isEma921Mode && !isCamarilla25Mode ? 'btn-toggle-active' : 'btn-secondary'}`}
                  title="$50 Target — 15m MTF Pullback (runs 15m EMA50 + VWAP + 5m Maker Pullback engine, session profit goal +$50.00 / +₹4,250.00, 10x Isolated)"
                >
                  <span>$50 Target</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (setAutoRegimeEnabled) setAutoRegimeEnabled(false);
                    setSniperStrategyMode('CAMARILLA_SNAPBACK_25');
                    setSelectedTimeframe('5m');
                  }}
                  className={`btn-delta-sm ${isCamarilla25Mode ? 'btn-toggle-active' : 'btn-secondary'}`}
                  title="$25 Target — Camarilla Snapback (fades L3/L4/PDL oversold PIN+/ENG+ RSI<=32 & H3/H4/PDH/Virgin CPR overbought PIN-/ENG- RSI>=68, 0.5*ATR SL, TP1 VWAP/EMA21, TP2 Pivot P, 15x Isolated)"
                >
                  <span>$25 Target</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (setAutoRegimeEnabled) setAutoRegimeEnabled(false);
                    setSniperStrategyMode('EMA_9_21_MOMENTUM_5M');
                    setSelectedTimeframe('5m');
                  }}
                  className={`btn-delta-sm ${isEma921Mode ? 'btn-toggle-active' : 'btn-secondary'}`}
                  title="$15 Target — 5m EMA 9/21 Cross (runs 5m bar-close EMA 9/21 Momentum Cross engine, session profit goal +$15.00 / +₹1,275.00, 25x Isolated)"
                >
                  <Zap className="w-3 h-3" />
                  <span>$15 Target</span>
                </button>
                <button
                  type="button"
                  onClick={() => setAutoRegimeEnabled && setAutoRegimeEnabled(!autoRegimeEnabled)}
                  className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider border transition-colors cursor-pointer ${
                    autoRegimeEnabled
                      ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/50 shadow-[0_0_8px_rgba(16,185,129,0.2)]'
                      : 'bg-slate-800/80 text-slate-400 border-slate-700 hover:text-slate-200'
                  }`}
                  title="Automatic Market-Direction Router: Routes between $50 Target (Strong Trend 15m ADX>=24), $15 Target (Narrow CPR<=0.45% + 5m ADX>=20), and $25 Target (Range/Wide CPR) when flat"
                >
                  Auto-Regime: {autoRegimeEnabled ? 'ON' : 'OFF'}
                </button>
              </div>
            )}
            {/* Signal Direction Selector */}
            {setDirectionMode && (
              <div className="inline-flex flex-wrap items-center p-1 bg-slate-900/90 border border-slate-800/80 rounded-lg text-xs gap-1 max-w-full">
                <span className="text-slate-400 px-1.5 text-[10px] uppercase font-bold">Signal:</span>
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
                    isBypassActive ? 'bg-amber-500' : 'bg-slate-700'
                  }`}
                >
                  <div
                    className={`w-2 h-2 rounded-full bg-white absolute top-0.5 transition-transform ${
                      isBypassActive ? 'translate-x-2.5' : 'translate-x-0.5'
                    }`}
                  />
                </div>
                <span>Bypass HTF / VWAP (Paper)</span>
              </label>
            )}

            {/* Instrument Selector */}
            <div className="flex items-center gap-1.5 bg-slate-900/90 border border-slate-800/80 rounded-lg px-2.5 h-7">
              <span className="text-[10px] text-slate-400">Pair:</span>
              <select
                value={selectedSymbol}
                onChange={(e) => {
                  const newSym = e.target.value;
                  setSelectedSymbol(newSym);
                  if (onRefreshAiAnalysis) {
                    onRefreshAiAnalysis(newSym, selectedTimeframe);
                  }
                }}
                className="bg-transparent text-xs font-bold text-white font-mono-numbers focus:outline-none cursor-pointer"
              >
                {Object.keys(markets).map((sym) => (
                  <option key={sym} value={sym} className="bg-slate-900 text-white">
                    {sym} · ${(markets[sym]?.markPrice || 0).toLocaleString()}
                  </option>
                ))}
              </select>
            </div>

            {/* Timeframe Selector */}
            <div className="flex items-center gap-1 bg-slate-900/90 border border-slate-800/80 rounded-lg px-2.5 h-7 font-mono-numbers">
              <span className="text-[10px] text-slate-400 uppercase font-bold">TF:</span>
              <select
                value={selectedTimeframe}
                onChange={(e) => {
                  const newTf = e.target.value;
                  setSelectedTimeframe(newTf);
                  if (onRefreshAiAnalysis) {
                    onRefreshAiAnalysis(selectedSymbol, newTf);
                  }
                }}
                className="bg-transparent text-xs font-bold text-cyan-300 focus:outline-none cursor-pointer"
              >
                <option value="1m" className="bg-slate-900 text-white">1m</option>
                <option value="5m" className="bg-slate-900 text-white">5m</option>
                <option value="15m" className="bg-slate-900 text-white">15m</option>
                <option value="1h" className="bg-slate-900 text-white">1h</option>
              </select>
            </div>

            {/* Auto-Pilot Switch */}
            <div
              className="flex items-center gap-2 px-2.5 h-7 bg-slate-900/90 border border-slate-800/80 rounded-lg"
              title={
                isLiveUnverified
                  ? 'Connect Delta Exchange API Keys in Settings to trade live'
                  : 'Auto-Pilot Automated Order Dispatch'
              }
            >
              <span className="text-[11px] text-slate-300 font-medium">Auto:</span>
              {!isHydrated ? (
                <div className="relative inline-flex h-4 w-8 shrink-0 items-center justify-center rounded-full bg-slate-800/80 border border-slate-700 animate-pulse select-none">
                  <div className="w-1.5 h-1.5 rounded-full bg-cyan-400 animate-ping" />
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
                      ? 'bg-slate-800 opacity-50 cursor-not-allowed'
                      : isAutoSniperEnabled
                      ? 'bg-emerald-500 cursor-pointer'
                      : 'bg-slate-700 cursor-pointer'
                  }`}
                >
                  <span
                    className={`pointer-events-none inline-block h-3 w-3 transform rounded-full bg-white shadow-lg ring-0 transition duration-200 ease-in-out ${
                      isAutoSniperEnabled && !isLiveUnverified ? 'translate-x-4' : 'translate-x-0'
                    }`}
                  />
                </button>
              )}
              <span className={`badge-delta font-mono-numbers ${!isHydrated ? 'badge-delta-standby animate-pulse' : isLiveUnverified ? 'badge-delta-paper' : isAutoSniperEnabled && !activeTrade && (
                  currentSignal?.riskChecks?.gate8Passed === false ||
                  !(currentSignal?.riskChecks?.tradeApproved || (tradingMode === 'PAPER' && bypassHtfFilter)) ||
                  Boolean(currentSignal?.timestamp && Date.now() - currentSignal.timestamp > 15 * 60 * 1000) ||
                  currentSignal?.regimeRouter?.isNoTrade
                ) ? 'badge-delta-danger' : isAutoSniperEnabled ? 'badge-delta-live' : 'badge-delta-standby'}`}>
                {!isHydrated
                  ? 'SYNCING...'
                  : isLiveUnverified
                  ? 'KEYS REQ'
                  : !isAutoSniperEnabled
                  ? 'OFF'
                  : activeTrade
                  ? 'ARMED · MANAGING OPEN LEG'
                  : currentSignal?.riskChecks?.gate8Passed === false ||
                    !(currentSignal?.riskChecks?.tradeApproved || (tradingMode === 'PAPER' && bypassHtfFilter)) ||
                    Boolean(currentSignal?.timestamp && Date.now() - currentSignal.timestamp > 15 * 60 * 1000) ||
                    currentSignal?.regimeRouter?.isNoTrade
                  ? 'AUTO-PILOT: STANDBY (GATE_BLOCKED)'
                  : 'ARMED'}
              </span>
            </div>

            {/* Auto-Hedge Shield Toggle Pill */}
            <button
              type="button"
              onClick={() => toggleAuto('autoHedgeShieldArmed', !autoHedgeShieldArmed)}
              className={`flex items-center gap-1.5 px-2.5 h-7 rounded-lg border text-xs font-mono transition select-none cursor-pointer ${
                autoHedgeShieldArmed
                  ? 'bg-cyan-950/80 border-cyan-500/80 text-cyan-300 shadow-[0_0_8px_rgba(6,182,212,0.3)]'
                  : 'bg-slate-900/90 border-slate-800/80 text-slate-400 hover:text-slate-300'
              }`}
              title={`Auto-Hedge Shield (Triggers at ${autoHedgeTriggerR.toFixed(2)}R adverse move; bypasses entry gates with zero-margin reduce-only fallback)`}
            >
              <Shield className={`w-3.5 h-3.5 ${autoHedgeShieldArmed ? 'text-cyan-400' : 'text-slate-500'}`} />
              <span>Auto-Hedge ({autoHedgeTriggerR.toFixed(2)}R): <strong className={autoHedgeShieldArmed ? 'text-cyan-300' : 'text-slate-500'}>{autoHedgeShieldArmed ? 'ARMED' : 'OFF'}</strong></span>
            </button>
          </div>
        </div>

        {/* Daily Session Anchor Telemetry Toolbar (Delta India UTC 00:00) */}
        <div className="w-full panel-delta px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs font-mono">
          <div className="flex items-center gap-2">
            <span className="w-2 h-2 rounded-full bg-cyan-400 animate-pulse shadow-[0_0_8px_rgba(6,182,212,0.8)]" />
            <span className="text-[11px] font-bold text-cyan-300 tracking-wider uppercase">
              DELTA 1D SETTLED
            </span>
            <span className="badge-delta badge-delta-standby">
              UTC 00:00 · {dailyAnchor.source}
            </span>
          </div>
          <div className="flex items-center gap-2 sm:gap-3 text-xs font-bold text-slate-200 tabular-nums">
            <span className="flex items-center gap-1.5 bg-[#131922] px-2.5 py-1 rounded-md border border-slate-800/60">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
              <span className="text-emerald-400 font-semibold">H:</span> ${dailyAnchor.prevHigh.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: livePrice > 10 ? 2 : 4 })}
            </span>
            <span className="flex items-center gap-1.5 bg-[#131922] px-2.5 py-1 rounded-md border border-slate-800/60">
              <span className="w-1.5 h-1.5 rounded-full bg-rose-400" />
              <span className="text-rose-400 font-semibold">L:</span> ${dailyAnchor.prevLow.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: livePrice > 10 ? 2 : 4 })}
            </span>
            <span className="flex items-center gap-1.5 bg-[#131922] px-2.5 py-1 rounded-md border border-slate-800/60">
              <span className="w-1.5 h-1.5 rounded-full bg-sky-400" />
              <span className="text-sky-300 font-semibold">C:</span> ${dailyAnchor.prevClose.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: livePrice > 10 ? 2 : 4 })}
            </span>
            <span className="flex items-center gap-1.5 bg-[#131922] px-2.5 py-1 rounded-md border border-slate-800/60">
              <span className="w-1.5 h-1.5 rounded-full bg-amber-400" />
              <span className="text-amber-400 font-semibold">Range:</span> ${dailyAnchor.range.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: livePrice > 10 ? 2 : 4 })}
            </span>
          </div>
        </div>

        {/* Camarilla Visual Price-Position Gauge */}
        <CamarillaPriceGauge
          camarilla={camarilla}
          currentPrice={livePrice}
          direction={effectiveSignal}
          currencyPrefix="$"
          timeframe={selectedTimeframe}
          virginCprZones={camarilla.virginCprZones}
          nearestVirginCpr={camarilla.nearestVirginCpr}
        />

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
              color: 'text-rose-400 font-bold',
              badgeBg: 'bg-rose-500/10 text-rose-400 border border-rose-500/30',
            };
            level2 = {
              label: '0.500 EQ',
              sub: 'Equilibrium (Fair Value)',
              price: fib.fib500,
              color: 'text-cyan-400 font-bold',
              badgeBg: 'bg-cyan-950/80 border-cyan-500/60 text-cyan-300',
            };
            level3 = {
              label: '1.0 (PDH)',
              sub: 'PDH Breakout Base',
              price: pdh,
              color: 'text-emerald-400 font-black',
              badgeBg: 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/50',
            };
            level4 = {
              label: '+1.236 Ext',
              sub: 'Upper Extension Tier 1',
              price: fib.ext1236Upside,
              color: 'text-amber-400 font-bold',
              badgeBg: 'bg-amber-500/10 border border-amber-400/30 text-amber-300',
            };
            level5 = {
              label: livePrice >= fib.ext1500Upside ? '+1.500 / +1.618 GP' : '+1.382 / +1.500 Exp',
              sub: 'Discovery Target',
              price: rightBoundPrice,
              color: 'text-cyan-300 font-black',
              badgeBg: 'bg-cyan-950/90 border border-cyan-400/80 text-cyan-200 shadow-[0_0_12px_rgba(34,211,238,0.4)]',
            };
          } else if (isDownsideExp) {
            level1 = {
              label: livePrice <= fib.ext0500Downside ? '-0.500 / -0.618 GP' : '-0.382 / -0.500 Exp',
              sub: 'Cascade Target Floor',
              price: leftBoundPrice,
              color: 'text-rose-300 font-black',
              badgeBg: 'bg-rose-950/90 border border-rose-400/80 text-rose-200 shadow-[0_0_12px_rgba(244,63,94,0.4)]',
            };
            level2 = {
              label: '-0.236 Ext',
              sub: 'Lower Extension Tier 1',
              price: fib.ext0236Downside,
              color: 'text-amber-400 font-bold',
              badgeBg: 'bg-amber-500/10 border border-amber-400/30 text-amber-300',
            };
            level3 = {
              label: '0.0 (PDL)',
              sub: 'PDL Breakdown Floor',
              price: pdl,
              color: 'text-rose-400 font-black',
              badgeBg: 'bg-rose-500/20 text-rose-300 border border-rose-500/50',
            };
            level4 = {
              label: '0.500 EQ',
              sub: 'Equilibrium (Fair Value)',
              price: fib.fib500,
              color: 'text-cyan-400 font-bold',
              badgeBg: 'bg-cyan-950/80 border-cyan-500/60 text-cyan-300',
            };
            level5 = {
              label: '1.0 (PDH)',
              sub: 'Prior Day High (Ceiling)',
              price: pdh,
              color: 'text-emerald-400 font-bold',
              badgeBg: 'bg-emerald-500/10 text-emerald-400 border border-emerald-500/30',
            };
          } else {
            level1 = {
              label: '0.0 (PDL)',
              sub: 'Prior Day Low (Floor)',
              price: pdl,
              color: 'text-rose-400 font-bold',
              badgeBg: 'bg-rose-500/10 text-rose-400 border border-rose-500/30',
            };
            level2 = {
              label: '0.382',
              sub: 'Retracement 38.2%',
              price: fib.fib382,
              color: 'text-sky-300 font-medium',
              badgeBg: 'bg-sky-950/80 border-sky-500/50 text-sky-200',
            };
            level3 = {
              label: '0.500 EQ',
              sub: 'Equilibrium (Fair Value)',
              price: fib.fib500,
              color: 'text-cyan-400 font-bold',
              badgeBg: 'bg-cyan-950/80 border-cyan-500/60 text-cyan-300',
            };
            level4 = {
              label: '0.618 / 0.650 GP',
              sub: 'Golden Pocket (OTE)',
              price: fib.fib618,
              color: 'text-amber-400 font-bold',
              badgeBg: 'bg-amber-500/10 border border-amber-400/30 text-amber-300',
            };
            level5 = {
              label: '1.0 (PDH)',
              sub: 'Prior Day High (Ceiling)',
              price: pdh,
              color: 'text-emerald-400 font-bold',
              badgeBg: 'bg-emerald-500/10 text-emerald-400 border border-emerald-500/30',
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

          return (
            <div className="w-full panel-delta panel-delta-body space-y-2.5 font-mono mt-1.5 select-none">
              {/* Header Row */}
              <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-800/80">
                <div className="flex items-center gap-2 flex-wrap">
                  <div className="flex items-center gap-1.5">
                    {isAboveEq ? (
                      <span className="badge-delta badge-delta-live" title="Bullish Trend: Price is trading above the 0.5 Equilibrium level">
                        <ArrowUp className="w-3 h-3" />
                        <span>BULLISH (&gt; 0.5 EQ)</span>
                      </span>
                    ) : (
                      <span className="badge-delta badge-delta-danger" title="Bearish Trend: Price is trading below the 0.5 Equilibrium level">
                        <ArrowDown className="w-3 h-3" />
                        <span>BEARISH (&lt; 0.5 EQ)</span>
                      </span>
                    )}
                    <h3 className="panel-delta-title ml-1">
                      FIBONACCI SWING STRUCTURE (Y-HL)
                    </h3>
                  </div>
                  <span className="badge-delta badge-delta-armed">
                    UTC 00:00 Auto-Roll
                  </span>
                </div>

                <div className="flex items-center gap-2">
                  <span className={`badge-delta ${
                    fib.isExpansionMode
                      ? fib.expansionDirection === 'UPSIDE'
                        ? 'badge-delta-live'
                        : 'badge-delta-danger'
                      : isBull
                      ? 'badge-delta-live'
                      : 'badge-delta-danger'
                  }`}>
                    <span className="w-1.5 h-1.5 rounded-full bg-amber-400 animate-pulse" />
                    <span>{fib.activeZoneLabel}</span>
                  </span>
                </div>
              </div>

              {/* Visual Segmented Gradient Level Rail (0.0 PDL -> 0.500 EQ -> 1.0 PDH) */}
              <div className="space-y-2 px-1 py-1">
                <div className="relative w-full bg-[#131922] h-3.5 rounded-full border border-slate-800/80 overflow-visible flex items-center">
                  {/* Active Segment Fill: Smooth Segmented Gradient Rail */}
                  <div
                    className="h-full rounded-full bg-gradient-to-r from-rose-500/70 via-cyan-400/80 to-emerald-500/80 transition-all duration-300 shadow-[0_0_12px_rgba(6,182,212,0.4)]"
                    style={{ width: `${fillPct}%` }}
                  />

                  {/* 5 Anchor Tick Marks */}
                  {[0, 25, 50, 75, 100].map((pct, idx) => (
                    <div
                      key={`tick-${idx}`}
                      className="absolute top-0 bottom-0 w-0.5 bg-slate-700/80 z-0"
                      style={{ left: `${pct}%` }}
                    />
                  ))}

                  {/* Animated Pulsing Price Cursor Indicator */}
                  <div
                    className="absolute -top-3.5 transform -translate-x-1/2 z-20 flex flex-col items-center pointer-events-none transition-all duration-300"
                    style={{ left: `${pointerLeftPct}%` }}
                  >
                    <span className="px-2 py-0.5 rounded bg-cyan-400 text-slate-950 text-[9.5px] font-extrabold shadow-[0_0_14px_rgba(34,211,238,0.9)] whitespace-nowrap animate-pulse flex items-center gap-1 tabular-nums">
                      <Target className="w-2.5 h-2.5" />
                      <span>LIVE: ${fmtFibPrice(livePrice)}</span>
                    </span>
                    <div className="w-2 h-2 bg-cyan-400 rotate-45 -mt-1 shadow-[0_0_8px_rgba(34,211,238,0.8)]" />
                  </div>
                </div>

                {/* Rail Boundary Anchor Labels */}
                <div className="flex items-center justify-between text-[9.5px] text-slate-400 font-mono px-0.5 pt-1 tabular-nums">
                  <span className={isDownsideExp ? 'text-rose-300 font-extrabold' : 'text-rose-400 font-bold'}>
                    {level1.label} (${fmtFibPrice(level1.price)})
                  </span>
                  <span className="text-sky-300">{level2.label}</span>
                  <span className="text-cyan-400 font-semibold">{level3.label}</span>
                  <span className="text-amber-400 font-semibold">{level4.label}</span>
                  <span className={isUpsideExp ? 'text-cyan-300 font-extrabold' : 'text-emerald-400 font-bold'}>
                    {level5.label} (${fmtFibPrice(level5.price)})
                  </span>
                </div>
              </div>

              {/* Segmented 5-Key Level Metric Cards Grid */}
              <div className="grid grid-cols-1 md:grid-cols-3 lg:grid-cols-5 gap-2.5 pt-0.5">
                {levels.map((lvl) => {
                  const isNear = lvl.prox.isNear;
                  const diffText = lvl.prox.diffUsd >= 0 ? `+$${lvl.prox.diffUsd.toFixed(1)}` : `-$${Math.abs(lvl.prox.diffUsd).toFixed(1)}`;
                  const pctText = `${lvl.prox.pct.toFixed(2)}%`;

                  return (
                    <div
                      key={lvl.key}
                      className={`p-2.5 rounded-lg border transition-all duration-200 flex flex-col justify-between space-y-1 ${
                        isNear
                          ? 'bg-cyan-950/60 border-cyan-400 ring-1 ring-cyan-400/80 shadow-[0_0_16px_rgba(6,182,212,0.4)] animate-pulse'
                          : 'bg-[#131922] border-slate-800/60 hover:border-slate-700/90'
                      }`}
                    >
                      <div className="flex items-center justify-between text-[10px] gap-1">
                        <span className={`px-2 py-0.5 rounded font-bold border text-[9px] ${lvl.badgeBg}`}>
                          {lvl.label}
                        </span>
                        {isNear && (
                          <span className="px-1.5 py-0.2 rounded bg-cyan-400 text-slate-950 text-[8px] font-extrabold uppercase animate-ping">
                            MAGNET
                          </span>
                        )}
                      </div>

                      <div className="mt-1">
                        <span className="text-[9.5px] text-slate-400 font-semibold block truncate">
                          {lvl.sub}
                        </span>
                        <div className={`text-xs font-extrabold font-mono mt-0.5 tabular-nums ${lvl.color}`}>
                          ${fmtFibPrice(lvl.price)}
                        </div>
                      </div>

                      {/* Proximity / Distance Delta Chip */}
                      <div className="text-[8.5px] font-mono pt-1.5 border-t border-slate-800/60 flex items-center justify-between text-slate-400">
                        {isNear ? (
                          <span className="text-cyan-300 font-bold truncate flex items-center gap-1 tabular-nums">
                            <span className="w-1.5 h-1.5 rounded-full bg-cyan-400 animate-pulse" />
                            Testing ({diffText} · {pctText})
                          </span>
                        ) : (
                          <span className="text-slate-400 truncate tabular-nums">
                            Δ {diffText} ({pctText})
                          </span>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          );
        })()}
      </div>

      {/* ═══════════════════════════════════════════════════════════
          TIER 1A: COMPACT PnL TELEMETRY STRIP (3-METRIC KPI BAR)
          [Open PnL] | [Booked Profit] | [Target Goal (+$50 / +₹4,261)]
          ═══════════════════════════════════════════════════════════ */}
      <div className="order-[20] panel-delta font-mono-numbers overflow-hidden">
        <div className="grid grid-cols-1 md:grid-cols-3 divide-y md:divide-y-0 md:divide-x divide-slate-800/80">
          {/* KPI 1: Open PnL */}
          <div className="p-3 flex items-center justify-between">
            <div>
              <span className="text-[10px] uppercase font-bold text-slate-400 tracking-wider block">
                Open PnL (Unrealized)
              </span>
              <div className={`text-base lg:text-lg font-extrabold mt-0.5 ${
                !isTradeForSelected
                  ? 'text-slate-500'
                  : sniperUnrealisedFmt.sentimentClass
              }`}>
                {isTradeForSelected ? sniperUnrealisedFmt.inrText : '---'}
              </div>
            </div>
            <div className="text-right">
              <span className={`badge-delta ${
                isTradeForSelected
                  ? sniperUnrealisedFmt.isPositive
                    ? 'badge-delta-live'
                    : sniperUnrealisedFmt.isNegative
                    ? 'badge-delta-danger'
                    : 'badge-delta-standby'
                  : 'badge-delta-standby'
              }`}>
                {isTradeForSelected ? `${sniperUnrealisedFmt.usdText} · ACTIVE` : 'Standby'}
              </span>
              <span className="text-[9.5px] text-slate-400 block mt-1 font-mono">
                {isTradeForSelected && activeTrade
                  ? `${effectiveContractsCount} Lots (${effectiveLotSize} ${cleanSymbolBase})`
                  : '0.00 Lots'}
              </span>
            </div>
          </div>

          {/* KPI 2: Booked Profit */}
          <div className="p-3 flex items-center justify-between">
            <div>
              <span className="text-[10px] uppercase font-bold text-slate-400 tracking-wider block">
                Booked Profit (Realized)
              </span>
              <div className={`text-base lg:text-lg font-extrabold mt-0.5 ${sniperBookedFmt.sentimentClass}`}>
                {sniperBookedFmt.inrText}
              </div>
            </div>
            <div className="text-right">
              <span className={`badge-delta ${
                sniperBookedFmt.isPositive
                  ? 'badge-delta-live'
                  : sniperBookedFmt.isNegative
                  ? 'badge-delta-danger'
                  : 'badge-delta-standby'
              }`}>
                {sniperBookedFmt.usdText}
              </span>
              <span className="text-[9.5px] text-slate-500 block mt-1">
                {activeTrade?.profitLocked ? 'Locked @ TP1+' : 'Awaiting TP1'}
              </span>
            </div>
          </div>

          {/* KPI 3: Target Goal */}
          <div className="p-3 flex items-center justify-between">
            <div>
              <span className="text-[10px] uppercase font-bold text-slate-400 tracking-wider block">
                Target Goal
              </span>
              <div className={`text-base lg:text-lg font-extrabold mt-0.5 flex items-baseline gap-1.5 flex-wrap ${
                isTradeForSelected ? 'text-emerald-400' : 'text-slate-300'
              }`}>
                <span>{targetGoalDisplay.value}</span>
                <span className="text-xs font-semibold text-cyan-400/90 font-mono-numbers">
                  · {targetGoalDisplay.rr}
                </span>
              </div>
            </div>
            <div className="text-right">
              <span className={`badge-delta ${isTradeForSelected ? 'badge-delta-live' : 'badge-delta-standby'}`}>
                {isTradeForSelected
                  ? (isMicro15 ? '$15 Target · 5m EMA' : '$50 Target · 15m MTF')
                  : 'Awaiting Execution'}
              </span>
              <span className="text-[9.5px] text-slate-500 block mt-1">
                {isMicroScalp ? (isMicro15 ? 'Session Goal: +$15.00 (+₹1,275)' : 'Session Goal: +$50.00 (+₹4,250)') : 'Institutional Goal'}
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* ═══════════════════════════════════════════════════════════
          TIER 2: COLLAPSIBLE AI CONDUIT
          Single compact bar with [View Diagnostics ▾ / ▴] toggle
          ═══════════════════════════════════════════════════════════ */}
      <div className="order-[40] panel-delta font-mono-numbers">
        <div className="p-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="w-7 h-7 rounded-lg bg-cyan-950 border border-cyan-600/60 flex items-center justify-center text-cyan-400 shrink-0">
              <Cpu className="w-3.5 h-3.5" />
            </div>
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <span className="panel-delta-title">
                  AI Institutional Command Conduit
                </span>
                <span className="badge-delta badge-delta-armed">
                  GEMINI 3.8 FLASH
                </span>
                <span className="badge-delta badge-delta-live">
                  Consensus: {currentSignal.confidence}% ({currentSignal.confidenceStatus})
                </span>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 text-xs flex-wrap">
            {setSignalSource && (
              <div className="inline-flex items-center p-1 bg-slate-900/90 border border-slate-800/80 rounded-lg gap-1">
                <button
                  type="button"
                  onClick={() => setSignalSource('COMMAND_CENTER')}
                  className={`btn-delta-sm ${signalSource === 'COMMAND_CENTER' ? 'btn-toggle-active' : 'btn-secondary'}`}
                  title="Source signals directly from AI Command Center"
                >
                  <Zap className="w-3 h-3" />
                  <span>AI Command</span>
                </button>
                <button
                  type="button"
                  onClick={() => setSignalSource('QUANT_ALGO')}
                  className={`btn-delta-sm ${signalSource === 'QUANT_ALGO' ? 'btn-toggle-active' : 'btn-secondary'}`}
                  title="Source signals from quantitative algorithmic rules"
                >
                  Quant Algo
                </button>
              </div>
            )}

            {onRefreshAiAnalysis && (
              <button
                type="button"
                onClick={() => onRefreshAiAnalysis(selectedSymbol, selectedTimeframe)}
                disabled={isAiLoading}
                className="btn-delta-sm btn-secondary"
                title="Fetch latest real-time reasoning from Gemini 3.8 Flash"
              >
                <RefreshCw className={`w-3 h-3 ${isAiLoading ? 'animate-spin' : ''}`} />
                <span>{isAiLoading ? 'Syncing...' : 'Re-Analyze'}</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => setIsAiDiagnosticsOpen(!isAiDiagnosticsOpen)}
              className="btn-delta-sm btn-secondary"
            >
              <span>{isAiDiagnosticsOpen ? 'Hide Diagnostics' : 'View Diagnostics'}</span>
              {isAiDiagnosticsOpen ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
            </button>
          </div>
        </div>

        {/* Collapsible Details */}
        {isAiDiagnosticsOpen && (
          <div className="p-3 pt-0 border-t border-slate-800/80 space-y-3">
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-2.5 text-xs pt-3">
              <div className="p-2.5 bg-slate-950/90 rounded border border-slate-800">
                <div className="flex items-center justify-between text-[11px] mb-1">
                  <span className="text-cyan-400 font-bold">Trend Agent</span>
                  <span className="text-[10px] text-emerald-400">ALIGNED</span>
                </div>
                <p className="text-slate-300 text-[11px] leading-relaxed line-clamp-2">
                  {currentSignal.commandCenterAgentConsensus?.trendAgent || aiAnalysis?.multiAgentConsensus?.trendAgent || 'EMA 50 stacked above EMA 200 on 1h, supporting continued upside continuation.'}
                </p>
              </div>

              <div className="p-2.5 bg-slate-950/90 rounded border border-slate-800">
                <div className="flex items-center justify-between text-[11px] mb-1">
                  <span className="text-emerald-400 font-bold">Scalper Agent</span>
                  <span className="text-[10px] text-emerald-400">CONFIRMED</span>
                </div>
                <p className="text-slate-300 text-[11px] leading-relaxed line-clamp-2">
                  {currentSignal.commandCenterAgentConsensus?.scalperAgent || aiAnalysis?.multiAgentConsensus?.scalperAgent || '5m volume cluster confirmed absorption at local support band.'}
                </p>
              </div>

              <div className="p-2.5 bg-slate-950/90 rounded border border-slate-800">
                <div className="flex items-center justify-between text-[11px] mb-1">
                  <span className="text-amber-400 font-bold">Sentiment Agent</span>
                  <span className="text-[10px] text-amber-400">POSITIVE</span>
                </div>
                <p className="text-slate-300 text-[11px] leading-relaxed line-clamp-2">
                  {currentSignal.commandCenterAgentConsensus?.sentimentAgent || aiAnalysis?.multiAgentConsensus?.sentimentAgent || 'Delta Exchange India funding rate positive and stable.'}
                </p>
              </div>

              <div className="p-2.5 bg-slate-950/90 rounded border border-slate-800">
                <div className="flex items-center justify-between text-[11px] mb-1">
                  <span className="text-rose-400 font-bold">Risk Officer</span>
                  <span className="text-[10px] text-emerald-400">SAFE R:R</span>
                </div>
                <p className="text-slate-300 text-[11px] leading-relaxed line-clamp-2">
                  {currentSignal.commandCenterAgentConsensus?.riskAgent || aiAnalysis?.multiAgentConsensus?.riskAgent || 'Invalidation placed strictly beyond the trailing threshold.'}
                </p>
              </div>
            </div>

            <div className="pt-2 border-t border-slate-800/80 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
              <div className="flex items-center gap-2 max-w-2xl">
                <span className="text-cyan-400 font-bold">Catalyst Rationale:</span>
                <span className="text-slate-200 italic">
                  "{currentSignal.commandCenterCatalyst || aiAnalysis?.sentiment?.summary || 'Strong institutional order flow absorbing supply above VWAP with positive funding divergence.'}"
                </span>
              </div>
              <div className="flex items-center gap-3 font-mono-numbers">
                <span>Sentiment: <strong className="text-emerald-400">{currentSignal.commandCenterSentiment?.bullishPercent || 82}% Bullish</strong></span>
                <span>•</span>
                <span>Fear & Greed: <strong className="text-amber-400">{currentSignal.commandCenterFearGreed?.score || 71} ({currentSignal.commandCenterFearGreed?.label || 'Greed'})</strong></span>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* ═══════════════════════════════════════════════════════════
          TIER 1B: 2-COLUMN EXECUTION COCKPIT + 4-STAGE PROFIT LADDER (PROMOTED ABOVE THE FOLD)
          - Left: Execution Cockpit (40% width -> lg:col-span-5)
          - Right: 4-Stage Profit Ladder (60% width -> lg:col-span-7)
          ═══════════════════════════════════════════════════════════ */}
      <div className="order-[22] grid grid-cols-1 lg:grid-cols-12 gap-3 items-start min-w-0 max-w-full">
        {/* Left Column (40% width): EXECUTION COCKPIT */}
        <div className="lg:col-span-5 min-w-0 max-w-full panel-delta panel-delta-body flex flex-col justify-between space-y-3">
          <div className="space-y-2.5 font-mono-numbers min-w-0">
            {/* Position Mismatch Warning Alert Banner */}
            {positionMismatchWarning && (
              <div className="p-2.5 bg-rose-950/90 border border-rose-500/80 rounded-lg text-rose-200 text-xs flex items-center justify-between gap-2 shadow-[0_0_15px_rgba(244,63,94,0.3)] animate-pulse">
                <div className="flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
                  <span className="font-semibold text-rose-100">{positionMismatchWarning}</span>
                </div>
                <button
                  type="button"
                  onClick={clearPositionMismatchWarning}
                  className="px-2 py-0.5 rounded bg-rose-500/20 hover:bg-rose-500/30 border border-rose-500/40 text-[10px] text-white shrink-0 cursor-pointer"
                >
                  Dismiss
                </button>
              </div>
            )}

            {/* Header */}
            <div className="flex flex-wrap items-center justify-between gap-1.5 pb-2 border-b border-slate-800/80 min-w-0">
              <div className="flex items-center gap-2 flex-wrap min-w-0">
                <Crosshair className="w-4 h-4 text-cyan-400 shrink-0" />
                <h2 className="panel-delta-title">
                  Execution Cockpit
                </h2>
                <span className="text-[10px] text-slate-400 font-mono-numbers">
                  · UTC {currentSignal.utcDayTradesCount ?? 0}/3
                  {(currentSignal.postSlCooldownBarsRemaining ?? 0) > 0
                    ? ` · Cooldown ${currentSignal.postSlCooldownBarsRemaining}b`
                    : ''}
                  {isTradeForSelected && activeTrade?.adoptedFromExchange ? ' · Exchange Synced' : ''}
                </span>
              </div>
              <div className="flex items-center gap-2 flex-wrap text-[10px] font-mono-numbers text-slate-400">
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
                  className="btn-delta-sm btn-secondary text-cyan-300 hover:text-cyan-200 border-cyan-500/40"
                  title="View full 9-section institutional BTC strategy report"
                >
                  <FileText className="w-3 h-3 text-cyan-400" />
                  <span>Strategy Report</span>
                </button>
                <span>Gen {signalGenTimeFormatted}</span>
              </div>
            </div>

            {/* Strategy Status Card: 5m EMA 9/21 Momentum Cross OR Unified MTF Regime Router */}
            {isEma921Mode ? (
              <div
                className={`p-2 rounded border text-[10.5px] font-mono-numbers ${
                  currentSignal.ema921Cross?.filtersPassed
                    ? 'bg-emerald-950/40 border-emerald-500/40 text-emerald-200'
                    : 'bg-amber-950/50 border-amber-500/40 text-amber-200'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-1.5">
                  <span className="font-bold tracking-wide">
                    {currentSignal.ema921Cross?.filtersPassed
                      ? `5M EMA 9/21 ${currentSignal.ema921Cross.crossDirection} CROSSOVER CONFIRMED`
                      : '5M EMA 9/21 MOMENTUM CROSS · AWAITING FILTERED CROSS'}
                  </span>
                  {currentSignal.ema921Cross && (
                    <span className="text-[10px] text-slate-300 tabular-nums">
                      ADX {currentSignal.ema921Cross.adx14_5m.toFixed(1)} · ATR5m ${currentSignal.ema921Cross.atr14_5m.toFixed(1)} · 60%@+100pt / 40%→+220pt
                    </span>
                  )}
                </div>
                {currentSignal.ema921Cross && !currentSignal.ema921Cross.filtersPassed && currentSignal.ema921Cross.rejectionReasons.length > 0 && (
                  <div className="text-[10px] text-amber-300/85 mt-0.5">
                    {currentSignal.ema921Cross.rejectionReasons.join(' · ')}
                  </div>
                )}
              </div>
            ) : (
              <div
                className={`p-2 rounded border text-[10.5px] font-mono-numbers ${
                  currentSignal.regimeRouter?.isNoTrade
                    ? 'bg-amber-950/50 border-amber-500/40 text-amber-200'
                    : currentSignal.regimeRouter?.routeDestination === 'OPTIONS_DEBIT_SPREAD'
                    ? 'bg-cyan-950/40 border-cyan-500/40 text-cyan-200'
                    : 'bg-slate-950/80 border-slate-800 text-slate-200'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-1.5">
                  <span className="font-bold tracking-wide">
                    {currentSignal.regimeStatusLabel ||
                      (currentSignal.regimeRouter?.isNoTrade
                        ? 'NO TRADE (CHOP / LOW VOLATILITY)'
                        : '4H + 1H + 15M UNIFIED ROUTER ACTIVE')}
                  </span>
                  {currentSignal.regimeRouter && (
                    <span className="text-[10px] text-slate-400 tabular-nums">
                      ADX {currentSignal.regimeRouter.adx14_15m.toFixed(1)} · ATR {currentSignal.regimeRouter.atrPct_15m.toFixed(2)}% · CPR P{Math.round(currentSignal.regimeRouter.cprPercentile)}
                    </span>
                  )}
                </div>
                {currentSignal.regimeRouter?.isNoTrade && currentSignal.regimeRouter.noTradeReasons.length > 0 && (
                  <div className="text-[10px] text-amber-300/80 mt-0.5">
                    {currentSignal.regimeRouter.noTradeReasons.join(' · ')}
                  </div>
                )}
                {currentSignal.regimeRouter && !currentSignal.regimeRouter.isNoTrade && currentSignal.regimeRouter.routeDestination === 'OPTIONS_DEBIT_SPREAD' && (
                  <div className="text-[10px] text-cyan-300/90 mt-0.5">
                    High Volatility / Wide CPR ({'>='}80th pct): Recommended Options Lab {currentSignal.regimeRouter.recommendedOptionsStrategy}
                  </div>
                )}
              </div>
            )}

            {/* Resting Post-Only Maker Limit Order Banner (Auto-cancels after 3 bars / 45m) */}
            {pendingLimitOrder && !isTradeForSelected && (
              <div className="p-2 rounded bg-cyan-950/40 border border-cyan-500/40 text-[10.5px] font-mono-numbers flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="font-bold text-cyan-200 truncate">
                    POST-ONLY LIMIT WORKING · {pendingLimitOrder.side} {pendingLimitOrder.lotSize.toFixed(3)} {cleanSymbolBase} @ ${fmtPrice(pendingLimitOrder.limitPrice)}
                  </div>
                  <div className="text-[10px] text-slate-400 tabular-nums">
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
            {/* Institutional Intraday Strategy Confluence Card (16-Point Score, Grade, Active Setup) */}
            <div className="p-2.5 rounded-lg bg-slate-950/90 border border-slate-800/90 text-xs font-mono-numbers space-y-1.5">
              <div className="flex flex-wrap items-center justify-between gap-1.5">
                <div className="flex items-center gap-1.5 min-w-0">
                  <span className="text-[10px] text-slate-400 uppercase tracking-wider font-semibold">Institutional Setup:</span>
                  <span className="font-bold text-cyan-300 truncate">
                    {currentSignal.activeSetupName || 'Camarilla Breakout (Setup A)'}
                  </span>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <span className={`px-2 py-0.5 rounded text-[10px] font-extrabold border ${
                    (currentSignal.setupGrade === 'A+' || (!currentSignal.setupGrade && currentSignal.confidence >= 90))
                      ? 'bg-emerald-950/80 border-emerald-500 text-emerald-300 shadow-[0_0_8px_rgba(16,185,129,0.3)]'
                      : (currentSignal.setupGrade === 'A' || (!currentSignal.setupGrade && currentSignal.confidence >= 75))
                      ? 'bg-cyan-950/80 border-cyan-500 text-cyan-300'
                      : (currentSignal.setupGrade === 'B')
                      ? 'bg-amber-950/80 border-amber-500 text-amber-300'
                      : 'bg-rose-950/80 border-rose-500 text-rose-300'
                  }`}>
                    Grade {currentSignal.setupGrade || (currentSignal.confidence >= 90 ? 'A+' : currentSignal.confidence >= 75 ? 'A' : 'B')}
                  </span>
                  <span className="text-slate-300 font-bold tabular-nums">
                    {currentSignal.setupScore16 ?? (currentSignal.confidence >= 90 ? 15 : currentSignal.confidence >= 75 ? 13 : 9)}/16 Pts
                  </span>
                </div>
              </div>
              {currentSignal.hardNoTradeReasons && currentSignal.hardNoTradeReasons.length > 0 && (
                <div className="text-[10px] text-rose-300/90 bg-rose-950/50 p-1.5 rounded border border-rose-500/40 flex items-center gap-1.5">
                  <ShieldAlert className="w-3.5 h-3.5 text-rose-400 shrink-0" />
                  <span className="truncate">Hard Filter Active: {currentSignal.hardNoTradeReasons[0]}</span>
                </div>
              )}
            </div>

            {/* Signal & Conviction Row */}
            <div className="grid grid-cols-2 gap-2 text-xs">
              <div className="p-2.5 bg-slate-950/80 rounded border border-slate-800">
                <span className="text-slate-400 text-[10px] uppercase tracking-wider block">Signal Side</span>
                <div className="flex items-center gap-1.5 mt-0.5">
                  {effectiveSignal === 'LONG' ? (
                    <span className="text-emerald-400 font-bold text-sm flex items-center gap-1">
                      <TrendingUp className="w-4 h-4" /> LONG (BUY)
                    </span>
                  ) : (
                    <span className="text-rose-400 font-bold text-sm flex items-center gap-1">
                      <TrendingDown className="w-4 h-4" /> SHORT (SELL)
                    </span>
                  )}
                </div>
                <span className="text-[9px] text-cyan-400/90 font-mono-numbers mt-0.5 block">
                  {isEma921Mode ? '5m Closed Bar EMA 9/21 Cross' : '15m EMA 20 / VWAP Retest (Post-Only)'}
                </span>
              </div>

              <div className="p-2.5 bg-slate-950/80 rounded border border-slate-800">
                <span className="text-slate-400 text-[10px] uppercase tracking-wider block">Regime Bias</span>
                <div className="flex items-baseline gap-1 mt-0.5">
                  <span className="text-emerald-400 font-bold text-sm tabular-nums">{currentSignal.confidence}%</span>
                  <span className="text-[10px] text-slate-400">({currentSignal.confidenceStatus})</span>
                </div>
                <span className="text-[9px] text-slate-400 font-mono-numbers mt-0.5 block">
                  {isEma921Mode ? '5m EMA21 Slope · VWAP · 15m EMA50' : '4H EMA20/50 · 1H EMA50 & VWAP'}
                </span>
              </div>
            </div>

            {/* Sizing (Direct Manual Lot Input + Risk Management), Leverage & R:R */}
            <div className="grid grid-cols-3 gap-2 text-xs">
              <div className="p-2 bg-slate-950/80 rounded border border-slate-800">
                <div className="flex items-center justify-between gap-1">
                  <span className="text-slate-400 text-[9.5px] uppercase">Lot Size ({cleanSymbolBase})</span>
                  {typeof manualLotSize === 'number' && manualLotSize > 0 && setManualLotSize && !isTradeForSelected && (
                    <button
                      type="button"
                      onClick={() => setManualLotSize(null)}
                      className="text-[9px] text-cyan-400 hover:text-cyan-300 underline cursor-pointer"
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
                    className="w-full bg-slate-900 border border-slate-700 focus:border-cyan-400 rounded px-1.5 py-0.5 text-white font-bold text-xs tabular-nums focus:outline-none disabled:opacity-60"
                  />
                </div>
                <span className="text-[9px] block truncate text-cyan-400 mt-0.5 tabular-nums">
                  {effectiveContractsCount} cts · {typeof manualLotSize === 'number' && manualLotSize > 0 ? 'Manual' : `Risk ${maxRiskPerTradePct}%`}
                </span>
              </div>

              <div className="p-2 bg-slate-950/80 rounded border border-slate-800">
                <span className="text-slate-400 text-[9.5px] uppercase block">Leverage</span>
                <div className="mt-0.5 text-white font-bold text-xs truncate tabular-nums">
                  {Math.min(currentSignal.leverage || 10, maxLeverageCap)}x
                </div>
                <span className="text-[9px] text-cyan-400 block truncate">
                  {marginMode === 'CROSS' ? 'Cross' : 'Isolated'} · {leverageSyncLocked ? 'Global Sync' : `Cap ${maxLeverageCap}x`}
                </span>
              </div>

              <div className="p-2 bg-slate-950/80 rounded border border-slate-800">
                <span className="text-slate-400 text-[9.5px] uppercase block">R:R Target</span>
                <div className="mt-0.5 text-emerald-400 font-bold text-xs truncate tabular-nums">
                  {currentSignal.riskRewardRatio || `1 : ${currentSignal.riskRewardNumeric || 2.85}`}
                </div>
                <span className="text-[9px] text-slate-400 block truncate">
                  {isEma921Mode ? '60%@+100pt · 40%→+220pt' : '2.50R–3.25R Trail'}
                </span>
              </div>
            </div>

            {/* Entry Price & Stop Loss */}
            <div className="grid grid-cols-2 gap-2 text-xs">
              <div className="p-2.5 bg-slate-950/80 rounded border border-slate-800">
                <div className="flex items-center justify-between">
                  <span className="text-slate-400 text-[10px] uppercase tracking-wider">
                    {isEma921Mode ? '5m Cross Entry' : 'Post-Only Limit Entry'}
                  </span>
                  <span className="text-[9px] text-cyan-400 font-bold">
                    {isEma921Mode ? '0.0236% TP Maker' : '0.02% Maker'}
                  </span>
                </div>
                <span className={`font-bold text-sm block mt-0.5 tabular-nums ${isTargetsHydrated ? 'text-white' : 'text-slate-500'}`}>
                  {displayEntry}
                </span>
              </div>

              <div className="p-2.5 bg-slate-950/80 rounded border border-slate-800">
                <div className="flex items-center justify-between">
                  <span className="text-slate-400 text-[10px] uppercase tracking-wider">
                    Stop Loss
                  </span>
                  <span className={`text-[9px] font-bold ${
                    activeTrade?.riskStatus === 'RISK-FREE' || activeTrade?.riskStatus === 'PROFIT_LOCKED'
                      ? 'text-emerald-400'
                      : activeTrade?.trailingStopActive
                      ? 'text-cyan-400'
                      : 'text-rose-400'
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
                    ? 'text-slate-500'
                    : activeTrade?.riskStatus === 'RISK-FREE' || activeTrade?.riskStatus === 'PROFIT_LOCKED'
                    ? 'text-emerald-400'
                    : 'text-rose-400'
                }`}>
                  {displayStopLoss}
                </span>
              </div>
            </div>

            {/* CPR Width Regime & 5m Candle Wick Protection Row */}
            <div className="grid grid-cols-2 gap-2 text-xs">
              <div className={`p-2 bg-slate-950/80 rounded border ${
                narrowCprOverrideActive
                  ? 'border-emerald-600/80'
                  : currentSignal.camarilla?.isWideCpr
                  ? 'border-rose-700/80'
                  : 'border-slate-800'
              }`}>
                <span className="text-slate-400 text-[9.5px] uppercase block">Dual-TF CPR Regime</span>
                <div className="mt-0.5">
                  {narrowCprOverrideActive ? (
                    <span className="text-[10px] font-bold text-emerald-300 block truncate inline-flex items-center gap-1" title="5m/15m Narrow CPR <= 0.15% overrides Stretched CPR Standby and routes directly to $15 Micro Sniper">
                      <Zap className="w-3.5 h-3.5 text-amber-400 inline mr-0.5 shrink-0" />
                      <span>5m NARROW ({(currentSignal.cpr5mWidthPct ?? 0).toFixed(2)}%) → $15 MICRO</span>
                    </span>
                  ) : currentSignal.camarilla?.isWideCpr ? (
                    <span className="text-[10px] font-bold text-rose-400 block truncate inline-flex items-center gap-1" title="WIDE CPR - CHOP RISK - BREAKOUT SUPPRESSED">
                      <AlertTriangle className="w-3.5 h-3.5 text-amber-400 inline mr-1 shrink-0" />
                      <span>WIDE CPR (CHOP RISK)</span>
                    </span>
                  ) : (
                    <span className="text-[10px] font-bold text-emerald-400 block truncate inline-flex items-center gap-1">
                      <CheckCircle className="w-3.5 h-3.5 text-emerald-400 inline mr-1 shrink-0" />
                      <span>{currentSignal.camarilla?.cprRegime || 'AVERAGE'} CPR (PASS)</span>
                    </span>
                  )}
                </div>
                <span className="text-[9px] text-slate-400 block truncate font-mono-numbers">
                  5m: {(currentSignal.cpr5mWidthPct ?? 0).toFixed(2)}% · 4h: {(currentSignal.cpr4hWidthPct ?? 0).toFixed(2)}% ·{' '}
                  {currentSignal.isWide4hCpr ? 'Iron Condor Armed' : narrowCprOverrideActive ? 'Override Active' : 'Breakouts OK'}
                </span>
              </div>

              <div className={`p-2 bg-slate-950/80 rounded border ${
                !currentSignal.validation?.candleConfirmed ? 'border-amber-700/80' : 'border-slate-800'
              }`}>
                <div className="flex items-center justify-between">
                  <span className="text-slate-400 text-[9.5px] uppercase">5m Candle Close</span>
                  {simulate5mCandleClose && (
                    <button
                      type="button"
                      onClick={() => simulate5mCandleClose(selectedSymbol, effectiveSignal === 'LONG' ? (camarilla.h4 * 1.0005) : (camarilla.l4 * 0.9995))}
                      className="text-[9px] text-cyan-400 hover:text-cyan-300 underline cursor-pointer"
                      title="Simulate 5m candle close confirmation for paper testing"
                    >
                      Confirm Bar
                    </button>
                  )}
                </div>
                <div className="mt-0.5">
                  {currentSignal.validation?.candleConfirmed ? (
                    <span className="text-[10px] font-bold text-emerald-400 block truncate inline-flex items-center gap-1">
                      <CheckCircle className="w-3.5 h-3.5 text-emerald-400 inline mr-1 shrink-0" />
                      <span>5M BAR CLOSED (PASS)</span>
                    </span>
                  ) : (
                    <span className="text-[10px] font-bold text-amber-400 block truncate inline-flex items-center gap-1 animate-pulse" title="Do NOT enter trades on intra-candle touches">
                      <Clock className="w-3.5 h-3.5 text-amber-400 inline mr-1 shrink-0" />
                      <span>AWAITING 5M CLOSE (<LiveFiveMinCountdown />)</span>
                    </span>
                  )}
                </div>
                <span className="text-[9px] text-slate-500 block truncate">
                  {currentSignal.validation?.candleConfirmed ? (effectiveSignal === 'LONG' ? 'Closed >= H4' : 'Closed <= L4') : 'Wick touch protected'}
                </span>
              </div>
            </div>

            {/* Telemetry Grid: EMA 9/21 & VWAP/15m EMA50 in 5m Momentum mode OR Dual-TF CPR Telemetry */}
            {isEma921Mode && currentSignal.ema921Cross ? (
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5 text-[9.5px] font-mono-numbers">
                <div className="px-2 py-1 rounded bg-slate-950/90 border border-slate-800/90">
                  <span className="text-slate-500 block uppercase">5m EMA 9 / 21</span>
                  <span className={`font-bold ${currentSignal.ema921Cross.ema9_5m >= currentSignal.ema921Cross.ema21_5m ? 'text-emerald-300' : 'text-rose-300'} tabular-nums`}>
                    ${currentSignal.ema921Cross.ema9_5m.toFixed(0)} / ${currentSignal.ema921Cross.ema21_5m.toFixed(0)}
                  </span>
                </div>
                <div className="px-2 py-1 rounded bg-slate-950/90 border border-slate-800/90">
                  <span className="text-slate-500 block uppercase">15m EMA50 / VWAP</span>
                  <span className={`font-bold ${currentSignal.ema921Cross.vwapAligned && currentSignal.ema921Cross.ema50Aligned ? 'text-emerald-300' : 'text-amber-300'} tabular-nums`}>
                    ${currentSignal.ema921Cross.ema50_15m.toFixed(0)} / ${currentSignal.ema921Cross.sessionVwap.toFixed(0)}
                  </span>
                </div>
                <div className="px-2 py-1 rounded bg-slate-950/90 border border-slate-800/90">
                  <span className="text-slate-500 block uppercase">5m ADX(14) &amp; Slope</span>
                  <span className={`font-bold ${currentSignal.ema921Cross.adx14_5m >= 20 && (currentSignal.ema921Cross.ema21SlopeUp || currentSignal.ema921Cross.ema21SlopeDown) ? 'text-emerald-300' : 'text-rose-400'} tabular-nums`}>
                    {currentSignal.ema921Cross.adx14_5m.toFixed(1)} · {(currentSignal.ema921Cross.ema21_5m - currentSignal.ema921Cross.ema21Prev2_5m) >= 0 ? '+' : ''}{(currentSignal.ema921Cross.ema21_5m - currentSignal.ema921Cross.ema21Prev2_5m).toFixed(1)}
                  </span>
                </div>
                <div className="px-2 py-1 rounded bg-slate-950/90 border border-slate-800/90">
                  <span className="text-slate-500 block uppercase">Scalp Split / BE</span>
                  <span className="font-bold text-cyan-300 tabular-nums">
                    60% +100pt · ±$35 BE
                  </span>
                </div>
              </div>
            ) : (
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5 text-[9.5px] font-mono-numbers">
                <div className="px-2 py-1 rounded bg-slate-950/90 border border-slate-800/90">
                  <span className="text-slate-500 block uppercase">EMA 9 / EMA 21</span>
                  <span className={`font-bold ${(currentSignal.ema9 ?? 0) >= (currentSignal.ema21 ?? currentSignal.ema20 ?? 0) ? 'text-emerald-300' : 'text-rose-300'}`}>
                    ${(currentSignal.ema9 ?? 0).toFixed(0)} / ${(currentSignal.ema21 ?? currentSignal.ema20 ?? 0).toFixed(0)}
                  </span>
                </div>
                <div className="px-2 py-1 rounded bg-slate-950/90 border border-slate-800/90">
                  <span className="text-slate-500 block uppercase">Parallel Slots</span>
                  <span className="font-bold text-cyan-300">
                    Perp {currentSignal.riskChecks?.perpMicroSlotOccupied ? '1/1' : '0/1'} · Opt {currentSignal.riskChecks?.optionsSpreadSlotOccupied ? '1/1' : '0/1'}
                  </span>
                </div>
                <div className="px-2 py-1 rounded bg-slate-950/90 border border-slate-800/90">
                  <span className="text-slate-500 block uppercase">Margin Util (&lt;65%)</span>
                  <span className={`font-bold ${(currentSignal.riskChecks?.marginUtilizationSafe ?? true) ? 'text-emerald-300' : 'text-rose-400'}`}>
                    {(currentSignal.riskChecks?.accountMarginUtilizationPct ?? 0).toFixed(1)}% / 65%
                  </span>
                </div>
                <div className="px-2 py-1 rounded bg-slate-950/90 border border-slate-800/90">
                  <span className="text-slate-500 block uppercase">Micro Anti-Chop</span>
                  <span className={`font-bold ${(currentSignal.riskChecks?.microAntiChopPassed ?? true) ? 'text-amber-300' : 'text-rose-400'}`}>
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
                <div className="px-2.5 py-2 rounded-lg bg-slate-950/90 border border-slate-800/90 flex flex-col gap-1.5 text-[10px] font-mono-numbers">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span
                      className={`px-2 py-0.5 rounded border font-bold inline-flex items-center gap-1.5 text-[10px] ${
                        g8Passed
                          ? 'bg-emerald-950/80 border-emerald-500/60 text-emerald-300'
                          : 'bg-rose-950/80 border-rose-500/60 text-rose-300'
                      }`}
                      title={g8Reason}
                    >
                      {g8Passed ? (
                        <ShieldCheck className="w-3 h-3 text-emerald-400 shrink-0" />
                      ) : (
                        <ShieldAlert className="w-3 h-3 text-rose-400 shrink-0" />
                      )}
                      <span>{g8Label}</span>
                    </span>

                    <label
                      className="inline-flex items-center gap-1.5 text-[9.5px] text-slate-300 select-none cursor-pointer shrink-0"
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
                      <span className="text-slate-400">Counter-Trend Override</span>
                      <div
                        className={`w-6 h-3.5 rounded-full relative transition-colors ${
                          allowCounterTrendScalps ? 'bg-amber-500' : 'bg-slate-700'
                        }`}
                      >
                        <div
                          className={`w-2.5 h-2.5 rounded-full bg-white absolute top-0.5 transition-transform ${
                            allowCounterTrendScalps ? 'translate-x-3' : 'translate-x-0.5'
                          }`}
                        />
                      </div>
                    </label>
                  </div>
                  {!g8Passed && (
                    <div className="text-[9.5px] text-rose-300/90 leading-snug">
                      {g8Reason}
                    </div>
                  )}
                </div>
              );
            })()}

            {/* 15m Post-Stop Cooldown Active Notification */}
            {isPairInCooldown && (
              <div className="p-2.5 rounded bg-amber-950/90 border border-amber-600/90 text-amber-300 text-[11px] font-mono-numbers flex items-center justify-between gap-2 shadow-sm">
                <div className="flex items-center gap-2">
                  <Clock className="w-3.5 h-3.5 text-amber-400 animate-spin-slow shrink-0" />
                  <div>
                    <span className="font-bold text-[11px] block">15-Minute Post-Stop Cooldown</span>
                    <span className="text-[10px] text-amber-300/80 block">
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
              <div className="p-3 rounded-lg bg-rose-950/90 border border-rose-500/80 text-[11px] font-mono-numbers text-rose-200 space-y-2 animate-pulse shadow-lg">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 font-bold text-rose-100">
                    <ShieldAlert className="w-4 h-4 text-rose-400 shrink-0" />
                    <span>CIRCUIT BREAKER: AUTO-PILOT PAUSED</span>
                  </div>
                  {onResetCircuitBreaker && (
                    <button
                      type="button"
                      onClick={onResetCircuitBreaker}
                      className="px-2 py-0.5 rounded bg-rose-600 hover:bg-rose-500 text-white font-extrabold text-[10px] uppercase border border-rose-400 cursor-pointer shadow transition"
                    >
                      [RESET & RE-ARM]
                    </button>
                  )}
                </div>
                <p className="text-[10.5px] text-rose-300">
                  {circuitBreakerReason ||
                    (consecutiveStopsCount >= 3
                      ? `3 Consecutive Losses (${consecutiveStopsCount}/3) Hit. Auto-Pilot paused to preserve equity.`
                      : `Daily loss limit reached (${(dailyLossPercent || 0).toFixed(2)}% >= 1.5% max risk). Auto-Pilot paused to preserve equity.`)}
                </p>
              </div>
            )}

            {/* Post-SL 1-Candle Cooldown Badge */}
            {((postSlCooldownUntilMs && postSlCooldownUntilMs > Date.now()) || (currentSignal.postSlCooldownBarsRemaining && currentSignal.postSlCooldownBarsRemaining > 0)) && (
              <div className="p-2.5 rounded-lg bg-amber-950/70 border border-amber-500/60 text-[11px] font-mono-numbers text-amber-200 flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <Clock className="w-3.5 h-3.5 text-amber-400 shrink-0 animate-spin" />
                  <span>
                    1-CANDLE COOLDOWN ACTIVE · Awaiting completed 15M candle close before next entry
                  </span>
                </div>
                {onResetCircuitBreaker && (
                  <button
                    type="button"
                    onClick={onResetCircuitBreaker}
                    className="px-1.5 py-0.5 rounded bg-amber-800/80 hover:bg-amber-700 text-white text-[9.5px] font-bold uppercase border border-amber-400 cursor-pointer"
                  >
                    Skip Cooldown
                  </button>
                )}
              </div>
            )}

            {/* Operational Status Strips */}
            <div className="grid grid-cols-2 gap-2 text-[11px]">
              <div className="p-2 bg-slate-950 rounded-lg border border-slate-800 flex items-center justify-between">
                <span className="text-slate-500 text-[9.5px] uppercase">Trade Status:</span>
                <span className={`font-bold text-[10px] ${
                  isPositionOpen && activeTrade
                    ? 'text-cyan-400'
                    : isHardBlocked
                    ? 'text-rose-400'
                    : isTargetsHydrated
                    ? 'text-emerald-400'
                    : 'text-slate-400'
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

              <div className="p-2 bg-slate-950 rounded-lg border border-slate-800 flex items-center justify-between">
                <span className="text-slate-500 text-[9.5px] uppercase">Risk Status:</span>
                <span className={`font-bold text-[10px] ${
                  isPositionOpen && activeTrade?.riskStatus === 'RISK-FREE' 
                    ? 'text-emerald-400' 
                    : isPositionOpen && activeTrade?.riskStatus === 'PROFIT_LOCKED'
                    ? 'text-amber-400'
                    : isHardBlocked
                    ? 'text-rose-400'
                    : isTargetsHydrated
                    ? 'text-emerald-400'
                    : 'text-slate-400'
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
            <div className="p-2.5 bg-slate-950 rounded-lg border border-slate-800 text-xs">
              <span className="text-cyan-400 font-bold text-[9.5px] uppercase tracking-wider block mb-0.5">
                AI Verdict:
              </span>
              <p className="italic text-slate-300 font-mono text-[10.5px] leading-relaxed line-clamp-2">
                "{isPositionOpen && activeTrade?.aiVerdict ? activeTrade.aiVerdict : currentSignal.aiVerdict}"
              </p>
            </div>
          </div>

          {/* Action Trigger Pad */}
          <div className="pt-2 border-t border-slate-800/80 space-y-2">
            {isTradeForSelected && activeTrade?.bracketWarning && (
              <div className="p-2 rounded-lg bg-amber-950/60 border border-amber-500/40 text-[10.5px] text-amber-200 font-mono-numbers flex items-start gap-2">
                <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0 mt-0.5" />
                <span>
                  <strong>Position Open · Bracket Note:</strong> {activeTrade.bracketWarning}
                </span>
              </div>
            )}
            {isLiveUnverified && (
              <div className="p-2.5 rounded-lg bg-amber-950/60 border border-amber-500/40 text-[11px] text-amber-300 font-mono-numbers flex items-center justify-between gap-2">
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
                    className={`flex-1 btn-delta-lg uppercase ${isShort ? 'btn-danger' : 'btn-primary'}`}
                  >
                    <Zap className="w-4 h-4 fill-current shrink-0" />
                    <div className="flex flex-col items-center leading-tight text-center">
                      <span>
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
                      <span className="text-[9px] font-mono opacity-85">
                        {isExecutionBlocked
                          ? blockGateStatusLabel
                          : isAutoSniperEnabled
                          ? 'AUTO-FIRING ON TOUCH'
                          : 'MANUAL CONFIRM REQUIRED'}
                      </span>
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
                  className="w-full btn-delta-lg btn-danger uppercase"
                >
                  <X className="w-4 h-4" />
                  <span>
                    Close Sniper Position ({sniperNetPnlFmt.combined})
                  </span>
                </button>
              )}
            </div>
          </div>
        </div>

        {/* Right Column (60% width): 4-STAGE PROFIT LADDER (Dashdark X Style) */}
        <div className="lg:col-span-7 min-w-0 max-w-full flex flex-col items-start gap-3">
          {currentSignal.virginCpr?.hasWarning && currentSignal.virginCpr.warningMessage && (
            <div className="px-3 py-1.5 rounded-lg bg-purple-950/70 border border-purple-500/60 text-purple-200 text-[10.5px] font-mono-numbers flex items-center gap-2 shadow-sm min-w-0 max-w-full">
              <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0" />
              <span
                className="truncate min-w-0"
                title={`VIRGIN CPR TP GUARD: ${currentSignal.virginCpr.warningMessage}${
                  currentSignal.virginCpr.suggestedTpCap ? ` (Cap: ${currencyPrefix}${currentSignal.virginCpr.suggestedTpCap.toLocaleString()})` : ''
                }`}
              >
                <strong className="text-purple-100">VIRGIN CPR TP GUARD:</strong> {currentSignal.virginCpr.warningMessage}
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
            entryPrice={effectiveEntry}
            markPrice={livePrice}
            stopLoss={(isTradeForSelected && activeTrade?.initialStopLoss) || effectiveStopLoss}
            activeStopLoss={
              (isTradeForSelected && (activeTrade?.hybridRunnerTrailSl || activeTrade?.currentStopLoss)) ||
              effectiveStopLoss
            }
            size={effectiveCoinQty}
            contracts={
              (isTradeForSelected ? (activeTrade as any)?.contractsCount ?? (activeTrade as any)?.contracts : undefined) ??
              effectiveContractsCount
            }
            strategyType={isMicro15 ? 'PERP_MICRO_15' : isMicro25 ? 'PERP_CAMARILLA_25' : 'PERP_STANDARD_50'}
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
            netBreakevenPrice={
              effectiveEntry > 0
                ? roundPriceToPairTick(
                    isShort
                      ? effectiveEntry - 1.34 / Math.max(1e-9, effectiveCoinQty)
                      : effectiveEntry + 1.34 / Math.max(1e-9, effectiveCoinQty),
                    selectedSymbol
                  )
                : undefined
            }
            totalFrictionUsd={1.34}
            ema9_5m={currentSignal.ema921Cross?.ema9_5m || currentSignal.ema9}
            ema21_5m={currentSignal.ema921Cross?.ema21_5m || currentSignal.ema21}
            atr5m={currentSignal.camarilla?.atr5m}
          />
        </div>
      </div>

      {/* ═══════════════════════════════════════════════════════════
          TIER 3A: 9 SIGNAL VALIDATION CRITERIA & 7-GATE RISK PROTECTION (COLLAPSIBLE)
          ═══════════════════════════════════════════════════════════ */}
      <CollapsibleTierPanel
        id="sniper-validation-and-risk-gates"
        title="Signal Validator (Camarilla 9 Criteria) & 7-Gate Risk Protection"
        tierLabel="TIER 3 · PRE-FLIGHT"
        className="order-[80]"
        bodyClassName="p-3"
        icon={<ShieldCheck className="w-4 h-4 text-emerald-400" />}
        defaultExpandedWhenIdle={!activeTrade}
        summary={
          <>
            <span className={currentSignal.confidence >= 75 ? 'text-emerald-400 font-bold' : 'text-amber-300 font-bold'}>
              Conf {currentSignal.confidence}%
            </span>
            <span className="text-slate-600">·</span>
            <span className={
              isHardBlocked
                ? 'text-rose-400 font-bold'
                : isTargetsHydrated && (currentSignal.riskChecks.tradeApproved || isBypassActive)
                ? 'text-emerald-400 font-bold'
                : 'text-amber-300 font-semibold'
            }>
              {isHardBlocked
                ? blockGateStatusLabel
                : isTargetsHydrated && (currentSignal.riskChecks.tradeApproved || isBypassActive)
                ? isBypassActive
                  ? 'APPROVED (OVERRIDE)'
                  : '7/7 GATES PASS'
                : isArmedConditional
                ? 'ARMED / CONDITIONAL'
                : 'STANDBY / SCANNING'}
            </span>
          </>
        }
      >
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 min-w-0 max-w-full">
        {/* Signal Validation Layer (6 cols) */}
        <div id="ai-signal-validator" className="lg:col-span-6 min-w-0 max-w-full panel-delta overflow-hidden transition-all duration-300">
          <div className="panel-delta-header">
            <div className="panel-delta-title" title="1. AI Command Signal Validator (Camarilla H1–H5 / L1–L5)">
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
              <span className="truncate">1. AI Command Signal Validator (Camarilla H1–H5 / L1–L5)</span>
            </div>
            <span className="badge-delta badge-delta-live font-mono-numbers">
              ALL REQUIRED FOR ENTRY
            </span>
          </div>
          <div className="panel-delta-body space-y-2.5">

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs font-mono-numbers min-w-0">
            <div className="p-2 bg-slate-950 rounded border border-slate-800/80 flex flex-wrap items-center justify-between gap-1.5 min-w-0">
              <span className="text-slate-300 text-[11px] truncate" title="HTF Trend Confirmation">HTF Trend Confirmation</span>
              <span className="font-bold flex items-center gap-1">
                {currentSignal.validation.higherTimeframeTrendStatus === 'PASS' || (currentSignal.validation.higherTimeframeTrend && !currentSignal.validation.htfDivergenceWarning) ? (
                  <span className="text-emerald-400 flex items-center gap-1"><Check className="w-3 h-3" /> PASS</span>
                ) : currentSignal.validation.higherTimeframeTrendStatus === 'WARNING' || currentSignal.validation.htfDivergenceWarning || currentSignal.confidence >= 75 ? (
                  <span className="px-1.5 py-0.5 rounded text-[10px] bg-amber-500/15 border border-amber-500/40 text-amber-300 flex items-center gap-1">
                    <AlertTriangle className="w-2.5 h-2.5 text-amber-400" /> WARNING (ADVISORY)
                  </span>
                ) : (
                  <span className="text-rose-400 flex items-center gap-1"><X className="w-3 h-3" /> FAIL</span>
                )}
              </span>
            </div>

            <div className="p-2 bg-slate-950 rounded border border-slate-800/80 flex items-center justify-between">
              <span className="text-slate-300 text-[11px]">VWAP Alignment</span>
              <span className="font-bold flex items-center gap-1">
                {currentSignal.validation.vwapAlignmentStatus === 'PASS' || (currentSignal.validation.vwapAlignment && !currentSignal.validation.htfDivergenceWarning) ? (
                  <span className="text-emerald-400 flex items-center gap-1"><Check className="w-3 h-3" /> PASS</span>
                ) : currentSignal.validation.vwapAlignmentStatus === 'WARNING' || currentSignal.validation.htfDivergenceWarning || currentSignal.confidence >= 75 ? (
                  <span className="px-1.5 py-0.5 rounded text-[10px] bg-amber-500/15 border border-amber-500/40 text-amber-300 flex items-center gap-1">
                    <AlertTriangle className="w-2.5 h-2.5 text-amber-400" /> WARNING (SUB-OPTIMAL)
                  </span>
                ) : (
                  <span className="text-rose-400 flex items-center gap-1"><X className="w-3 h-3" /> FAIL</span>
                )}
              </span>
            </div>

            <div className="p-2 bg-slate-950 rounded border border-slate-800/80 flex items-center justify-between">
              <span className="text-slate-300 text-[11px]">EMA Structure Confirmation</span>
              <span className={`${currentSignal.validation.emaStructure ? 'text-emerald-400' : 'text-rose-400'} font-bold flex items-center gap-1`}>
                {currentSignal.validation.emaStructure ? <><Check className="w-3 h-3" /> PASS</> : <><X className="w-3 h-3" /> FAIL</>}
              </span>
            </div>

            <div className="p-2 bg-slate-950 rounded border border-slate-800/80 flex items-center justify-between">
              <span className="text-slate-300 text-[11px]">Volume Confirmation</span>
              <span className={`${currentSignal.validation.volumeConfirmation ? 'text-emerald-400' : 'text-rose-400'} font-bold flex items-center gap-1`}>
                {currentSignal.validation.volumeConfirmation ? <><Check className="w-3 h-3" /> PASS</> : <><X className="w-3 h-3" /> FAIL</>}
              </span>
            </div>

            <div className="p-2 bg-slate-950 rounded border border-slate-800/80 flex items-center justify-between">
              <span className="text-slate-300 text-[11px]">RSI Momentum Validation</span>
              <span className={`${currentSignal.validation.rsiMomentum ? 'text-emerald-400' : 'text-rose-400'} font-bold flex items-center gap-1`}>
                {currentSignal.validation.rsiMomentum ? <><Check className="w-3 h-3" /> PASS</> : <><X className="w-3 h-3" /> FAIL</>}
              </span>
            </div>

            <div className="p-2 bg-slate-950 rounded border border-slate-800/80 flex items-center justify-between">
              <span className="text-slate-300 text-[11px]">Market Sentiment Alignment</span>
              <span className={`${currentSignal.validation.marketSentiment ? 'text-emerald-400' : 'text-rose-400'} font-bold flex items-center gap-1`}>
                {currentSignal.validation.marketSentiment ? <><Check className="w-3 h-3" /> PASS</> : <><X className="w-3 h-3" /> FAIL</>}
              </span>
            </div>

            <div className="p-2 bg-slate-950 rounded border border-slate-800/80 flex items-center justify-between">
              <span className="text-slate-300 text-[11px]">Camarilla Breakout ({isShort ? 'L4/L3' : 'H4/H3'})</span>
              <span className={`${currentSignal.validation.supportResistance ? 'text-emerald-400' : 'text-rose-400'} font-bold flex items-center gap-1`}>
                {currentSignal.validation.supportResistance ? <><Check className="w-3 h-3" /> PASS</> : <><X className="w-3 h-3" /> FAIL</>}
              </span>
            </div>

            <div className="p-2 bg-slate-950 rounded border border-slate-800/80 flex items-center justify-between">
              <span className="text-slate-300 text-[11px]">Camarilla Ladder ({isShort ? 'L5→L6' : 'H5→H6'})</span>
              <span className={`${currentSignal.validation.riskRewardThreshold ? 'text-emerald-400' : 'text-rose-400'} font-bold flex items-center gap-1`}>
                {currentSignal.validation.riskRewardThreshold ? (
                  <>
                    <Check className="w-3 h-3" /> {currentSignal.riskRewardNumeric ? `${currentSignal.riskRewardNumeric}R` : '3.8R'}
                  </>
                ) : (
                  <>
                    <X className="w-3 h-3" /> FAIL
                  </>
                )}
              </span>
            </div>

            <div className="p-2 bg-slate-950 rounded border border-slate-800/80 sm:col-span-2 flex flex-wrap items-center justify-between gap-1.5 min-w-0">
              <span className="text-slate-300 text-[11px]">Fibonacci Swing Confluence (&plusmn;0.15%)</span>
              <span className="font-bold text-[10.5px] flex items-center gap-1 min-w-0 break-words">
                {currentSignal.validation.fibonacciConfluenceStatus === 'PASS' || currentSignal.fibConfluence?.status === 'PASS' ? (
                  <span className="text-emerald-400 flex items-center gap-1 break-words">
                    <Check className="w-3 h-3 text-emerald-400 shrink-0" /> <span>{currentSignal.validation.fibonacciConfluenceDesc || currentSignal.fibConfluence?.description || 'PASS'}</span>
                  </span>
                ) : currentSignal.validation.fibonacciConfluenceStatus === 'ALIGNING' || currentSignal.fibConfluence?.status === 'ALIGNING' ? (
                  <span className="text-amber-300 flex items-center gap-1 break-words">
                    <AlertTriangle className="w-2.5 h-2.5 text-amber-400 shrink-0" /> <span>{currentSignal.validation.fibonacciConfluenceDesc || currentSignal.fibConfluence?.description || 'ALIGNING'}</span>
                  </span>
                ) : (
                  <span className="text-slate-400 flex items-center gap-1">
                    NEUTRAL (No Confluence)
                  </span>
                )}
              </span>
            </div>

            <div className="p-2 bg-slate-950 rounded border border-slate-800/80 sm:col-span-2 flex flex-wrap items-center justify-between gap-1.5 min-w-0">
              <span className="text-slate-300 text-[11px]">Virgin CPR Magnet (3D Unmitigated)</span>
              <span className="font-bold text-[10.5px] flex items-center gap-1 text-left sm:text-right min-w-0 break-words">
                {currentSignal.virginCpr?.hasConfluence ? (
                  <span className="text-purple-300 flex items-center gap-1 break-words">
                    <Check className="w-3 h-3 text-purple-400 shrink-0" />
                    <span>+8% CONVICTION BOOST · {currentSignal.virginCpr.alignedZone?.relation === 'BELOW' ? 'SUPPORT FLOOR' : 'RESISTANCE CEILING'}</span>
                  </span>
                ) : currentSignal.virginCpr?.hasWarning ? (
                  <span className="text-amber-300 flex items-center gap-1 break-words">
                    <AlertTriangle className="w-3 h-3 text-amber-400 shrink-0" />
                    <span>TP FRONT-RUN GUARD (${currentSignal.virginCpr.blockingZone?.cprLow.toLocaleString()}–${currentSignal.virginCpr.blockingZone?.cprHigh.toLocaleString()})</span>
                  </span>
                ) : camarilla.nearestVirginCpr ? (
                  <span className="text-purple-300/90 break-words">
                    MAGNET {camarilla.nearestVirginCpr.relation} (${camarilla.nearestVirginCpr.cprLow.toLocaleString()}–${camarilla.nearestVirginCpr.cprHigh.toLocaleString()} · {camarilla.nearestVirginCpr.distancePct.toFixed(2)}%)
                  </span>
                ) : (
                  <span className="text-slate-400">NONE IN 3D WINDOW</span>
                )}
              </span>
            </div>

            <div className="p-2 bg-slate-950 rounded border border-slate-800/80 sm:col-span-2 flex flex-wrap items-center justify-between gap-1.5 min-w-0">
              <span className="text-slate-300 text-[11px]">Confidence &ge; 75% Minimum Threshold</span>
              <span className={`${currentSignal.confidence >= 75 ? 'text-emerald-400' : 'text-rose-400'} font-bold flex items-center gap-1 shrink-0`}>
                {currentSignal.confidence >= 75 ? <Check className="w-3 h-3" /> : <X className="w-3 h-3" />} {currentSignal.confidence}% ({currentSignal.confidenceStatus})
              </span>
            </div>
          </div>
          </div>
        </div>

        {/* 7-Gate Risk Protection Layer (6 cols) */}
        <div className="lg:col-span-6 min-w-0 max-w-full panel-delta overflow-hidden">
          <div className="panel-delta-header">
            <div className="panel-delta-title" title="7. Risk Protection Layer (Pre-Entry Gates)">
              <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0" />
              <span className="truncate">7. Risk Protection Layer (Pre-Entry Gates)</span>
            </div>
            <span className={`badge-delta font-mono-numbers whitespace-normal break-words ${
              isHardBlocked
                ? 'badge-delta-danger'
                : isTargetsHydrated && (currentSignal.riskChecks.tradeApproved || isBypassActive)
                ? isBypassActive
                  ? 'badge-delta-paper'
                  : 'badge-delta-live'
                : isArmedConditional
                ? 'badge-delta-armed'
                : effectiveStandby && !isLiveUnverified
                ? 'badge-delta-standby'
                : 'badge-delta-danger'
            }`}>
              {isHardBlocked
                ? blockGateStatusLabel
                : isTargetsHydrated && (currentSignal.riskChecks.tradeApproved || isBypassActive)
                ? isBypassActive
                  ? 'TRADE APPROVED (OVERRIDE)'
                  : 'TRADE APPROVED (PASS)'
                : isArmedConditional
                ? 'ARMED / CONDITIONAL'
                : effectiveStandby && !isLiveUnverified
                ? 'STANDBY / SCANNING'
                : blockGateStatusLabel}
            </span>
          </div>
          <div className="panel-delta-body space-y-2.5">

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs font-mono-numbers min-w-0">
            <div className="p-2 bg-slate-950 rounded border border-slate-800/80 flex flex-wrap items-center justify-between gap-1.5 min-w-0">
              <span className="text-slate-300 text-[11px] truncate" title="1. Signal Validation Passed">1. Signal Validation Passed</span>
              <span>
                {isBypassActive ? (
                  <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-amber-500/20 text-amber-300 border border-amber-500/50 inline-flex items-center gap-1 shadow-[0_0_8px_rgba(245,158,11,0.2)]" title="Gate #1 overridden for manual Paper Demo testing">
                    <CheckCircle className="w-3 h-3 text-amber-400 inline" />
                    <span>PASS (OVERRIDE)</span>
                  </span>
                ) : (currentSignal.riskChecks.signalValidationPassed && currentSignal.validation?.htfDivergenceWarning) ? (
                  <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-amber-500/15 text-amber-300 border border-amber-500/40 inline-flex items-center gap-1" title="Advisory Warning: AI Conviction >= 75% permits conditional execution">
                    <AlertTriangle className="w-3 h-3 text-amber-400 inline" />
                    <span>PASS (WARNING)</span>
                  </span>
                ) : currentSignal.riskChecks.signalValidationPassed ? (
                  <span className="text-emerald-400 font-bold inline-flex items-center gap-1">
                    <CheckCircle className="w-3.5 h-3.5 text-emerald-400 inline mr-1" />
                    <span>PASS</span>
                  </span>
                ) : !currentSignal.validation?.candleConfirmed ? (
                  <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-amber-500/15 text-amber-300 border border-amber-500/40 inline-flex items-center gap-1 animate-pulse" title="Intra-candle touch protected. Auto-entry locked until 5m bar closes">
                    <Clock className="w-3 h-3 text-amber-400" />
                    <span>AWAITING 5M CLOSE (<LiveFiveMinCountdown />)</span>
                  </span>
                ) : (
                  <span className="text-rose-400 font-bold inline-flex items-center gap-1">
                    <XCircle className="w-3.5 h-3.5 text-rose-400 inline mr-1" />
                    <span>FAIL</span>
                  </span>
                )}
              </span>
            </div>

            <div className="p-2 bg-slate-950 rounded border border-slate-800/80 flex items-center justify-between">
              <span className="text-slate-300 text-[11px]">2. Confidence Threshold Met (&ge;75%)</span>
              <span className={currentSignal.riskChecks.confidenceThresholdMet ? 'text-emerald-400 font-bold inline-flex items-center gap-1' : 'text-rose-400 font-bold inline-flex items-center gap-1'}>
                {currentSignal.riskChecks.confidenceThresholdMet ? (
                  <>
                    <CheckCircle className="w-3.5 h-3.5 text-emerald-400 inline mr-1" />
                    <span>PASS</span>
                  </>
                ) : (
                  <>
                    <XCircle className="w-3.5 h-3.5 text-rose-400 inline mr-1" />
                    <span>FAIL</span>
                  </>
                )}
              </span>
            </div>

            <div className="p-2 bg-slate-950 rounded border border-slate-800/80 flex items-center justify-between">
              <span className="text-slate-300 text-[11px]">3. Position Size Received</span>
              <span className={currentSignal.riskChecks.positionSizeReceived ? 'text-emerald-400 font-bold inline-flex items-center gap-1' : 'text-rose-400 font-bold inline-flex items-center gap-1'}>
                {currentSignal.riskChecks.positionSizeReceived ? (
                  <>
                    <CheckCircle className="w-3.5 h-3.5 text-emerald-400 inline mr-1" />
                    <span>{currentSignal.lotSize}</span>
                  </>
                ) : (
                  <>
                    <XCircle className="w-3.5 h-3.5 text-rose-400 inline mr-1" />
                    <span>0</span>
                  </>
                )}
              </span>
            </div>

            <div className="p-2 bg-slate-950 rounded border border-slate-800/80 flex items-center justify-between">
              <span className="text-slate-300 text-[11px]">4. Delta Leverage Available</span>
              <span className={currentSignal.riskChecks.deltaLeverageAvailable ? 'text-emerald-400 font-bold inline-flex items-center gap-1' : 'text-rose-400 font-bold inline-flex items-center gap-1'}>
                {currentSignal.riskChecks.deltaLeverageAvailable ? (
                  <>
                    <CheckCircle className="w-3.5 h-3.5 text-emerald-400 inline mr-1" />
                    <span>{Math.min(currentSignal.leverage || 10, maxLeverageCap)}x {marginMode}</span>
                  </>
                ) : (
                  <>
                    <XCircle className="w-3.5 h-3.5 text-rose-400 inline mr-1" />
                    <span>N/A</span>
                  </>
                )}
              </span>
            </div>

            <div className="p-2 bg-slate-950 rounded border border-slate-800/80 flex items-center justify-between">
              <span className="text-slate-300 text-[11px]">5. Sufficient Margin Available</span>
              {currentSignal.riskChecks.sufficientMargin ? (
                <span className="text-emerald-400 font-bold inline-flex items-center gap-1">
                  <CheckCircle className="w-3.5 h-3.5 text-emerald-400 inline mr-1" />
                  <span>PASS</span>
                </span>
              ) : (
                <div className="flex items-center gap-1.5 flex-wrap justify-end">
                  <span className="text-rose-400 font-bold inline-flex items-center gap-1 text-[11px]">
                    <XCircle className="w-3.5 h-3.5 text-rose-400 inline" />
                    <span>INSUFFICIENT</span>
                  </span>
                  <button
                    type="button"
                    onClick={() => handleSetExposureMode('MICRO_50')}
                    className="btn-delta-sm btn-toggle-active"
                    title="Switch to $50 Micro Scalp to lower margin requirements and unlock execution gate"
                  >
                    <Zap className="w-3 h-3 text-amber-300" />
                    <span>Switch to $50 Micro Scalp</span>
                  </button>
                </div>
              )}
            </div>

            <div className="p-2 bg-slate-950 rounded border border-slate-800/80 flex items-center justify-between">
              <span className="text-slate-300 text-[11px]">6. Risk Limits Not Breached</span>
              <span className={currentSignal.riskChecks.riskLimitsNotBreached ? 'text-emerald-400 font-bold inline-flex items-center gap-1' : 'text-rose-400 font-bold inline-flex items-center gap-1'}>
                {currentSignal.riskChecks.riskLimitsNotBreached ? (
                  <>
                    <CheckCircle className="w-3.5 h-3.5 text-emerald-400 inline mr-1" />
                    <span>PASS</span>
                  </>
                ) : (
                  <>
                    <XCircle className="w-3.5 h-3.5 text-rose-400 inline mr-1" />
                    <span>BLOCKED</span>
                  </>
                )}
              </span>
            </div>

            <div className="p-2 bg-slate-950 rounded border border-slate-800/80 sm:col-span-2 flex items-center justify-between">
              <span className="text-slate-300 text-[11px]">7. Trade Execution Status</span>
              <span className={
                isHardBlocked
                  ? 'text-rose-400 font-bold inline-flex items-center gap-1'
                  : isTargetsHydrated && (currentSignal.riskChecks.tradeApproved || isBypassActive)
                  ? isBypassActive
                    ? 'text-amber-300 font-bold inline-flex items-center gap-1'
                    : 'text-emerald-400 font-bold inline-flex items-center gap-1'
                  : isArmedConditional
                  ? 'text-cyan-300 font-bold inline-flex items-center gap-1'
                  : effectiveStandby && !isLiveUnverified
                  ? 'text-slate-400 font-bold inline-flex items-center gap-1'
                  : 'text-rose-400 font-bold inline-flex items-center gap-1'
              }>
                {isHardBlocked ? (
                  <>
                    <XCircle className="w-3.5 h-3.5 text-rose-400 inline mr-1" />
                    <span>{blockGateStatusLabel}</span>
                  </>
                ) : isTargetsHydrated && (currentSignal.riskChecks.tradeApproved || isBypassActive) ? (
                  <>
                    <CheckCircle className="w-3.5 h-3.5 text-emerald-400 inline mr-1" />
                    <span>{isBypassActive ? 'TRADE APPROVED (OVERRIDE)' : 'TRADE APPROVED (PASS)'}</span>
                  </>
                ) : isArmedConditional ? (
                  <span className="badge-delta badge-delta-armed">
                    <ShieldCheck className="w-3.5 h-3.5 text-cyan-400" />
                    <span>ARMED / CONDITIONAL</span>
                  </span>
                ) : effectiveStandby && !isLiveUnverified ? (
                  <>
                    <Clock className="w-3.5 h-3.5 text-slate-400 inline mr-1" />
                    <span>STANDBY / SCANNING (TARGETS CLEARED)</span>
                  </>
                ) : (
                  <>
                    <XCircle className="w-3.5 h-3.5 text-rose-400 inline mr-1" />
                    <span>{blockGateStatusLabel}</span>
                  </>
                )}
              </span>
            </div>

            <div className="p-2.5 bg-slate-950 rounded border border-slate-800/80 sm:col-span-2 flex flex-wrap items-center justify-between gap-1.5 min-w-0">
              <div className="flex items-center gap-1.5 min-w-0">
                <Crosshair className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
                <span className="text-slate-300 text-[11px] font-semibold truncate">
                  Institutional Intraday Confluence (BTC): {currentSignal.activeSetupName || 'Camarilla Setup A'}
                </span>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <span className={`px-2 py-0.5 rounded text-[10px] font-extrabold border ${
                  currentSignal.setupGrade === 'A+' ? 'bg-emerald-950/80 border-emerald-500 text-emerald-300' :
                  currentSignal.setupGrade === 'A' ? 'bg-cyan-950/80 border-cyan-500 text-cyan-300' :
                  'bg-amber-950/80 border-amber-500 text-amber-300'
                }`}>
                  Grade {currentSignal.setupGrade || 'A'}
                </span>
                <span className="font-bold text-slate-200">{currentSignal.setupScore16 ?? 13}/16 Pts</span>
              </div>
            </div>

            {currentSignal.hardNoTradeReasons && currentSignal.hardNoTradeReasons.length > 0 && (
              <div className="p-2.5 bg-rose-950/60 rounded border border-rose-500/60 sm:col-span-2 text-rose-200 text-[10.5px] space-y-1">
                <div className="font-bold flex items-center gap-1.5 text-rose-300">
                  <ShieldAlert className="w-3.5 h-3.5 text-rose-400 shrink-0" />
                  <span>Hard No-Trade Circuit Breakers Active ({currentSignal.hardNoTradeReasons.length}):</span>
                </div>
                <div className="text-[10px] text-rose-300/85 pl-5">
                  {currentSignal.hardNoTradeReasons.join(' · ')}
                </div>
              </div>
            )}
          </div>
          </div>
        </div>
      </div>
      </CollapsibleTierPanel>

      {/* ═══════════════════════════════════════════════════════════
          TIER 3B: DOCKED REAL-TIME AUDIT LOG TRAY (COLLAPSIBLE)
          ═══════════════════════════════════════════════════════════ */}
      <CollapsibleTierPanel
        id="sniper-audit-log-tray"
        title="Sniper Scalping Real-Time Audit Log"
        tierLabel="TIER 3 · LOGS"
        className="order-[82]"
        bodyClassName="p-3.5"
        icon={<Activity className="w-4 h-4 text-cyan-400" />}
        defaultExpandedWhenIdle={false}
        summary={
          <>
            <span className="px-1.5 py-0.5 rounded bg-cyan-950/70 border border-cyan-500/35 text-cyan-300 font-bold">
              {tradeLogs.length} events
            </span>
            {tradeLogs.length > 0 && (
              <>
                <span className="text-slate-600">·</span>
                <span className="truncate max-w-[240px] text-slate-300">Latest: {tradeLogs[0]?.title}</span>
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
          <div className="py-6 text-center text-xs text-slate-500 font-mono-numbers">
            Sniper engine active. Waiting for signal execution or target triggers...
          </div>
        ) : (
          <div className="space-y-2 max-h-56 overflow-y-auto pr-1 text-xs font-mono-numbers divide-y divide-slate-800/50">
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
                        ? 'bg-rose-950/80 text-rose-300 border border-rose-500/60 shadow-[0_0_8px_rgba(244,63,94,0.3)]'
                        : 'badge-delta-danger'
                    }`}>
                      {log.type === 'POSITION_MISMATCH_DETECTED' ? (
                        <span className="inline-flex items-center gap-1 font-bold text-rose-300">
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
                    <span className="font-bold text-white text-xs">{log.title}</span>
                  </div>
                  <p className="text-slate-400 text-[11px] font-sans">{log.description}</p>
                </div>
                <span className="text-[10px] text-slate-500 whitespace-nowrap">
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

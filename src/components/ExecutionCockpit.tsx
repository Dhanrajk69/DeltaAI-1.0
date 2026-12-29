import React from 'react';
import {
  Zap,
  Shield,
  ShieldCheck,
  TrendingUp,
  TrendingDown,
  AlertTriangle,
  Clock,
  CheckCircle,
  X,
  Compass,
  ShieldAlert,
  Sliders,
  DollarSign,
  Loader2,
  Lock,
  Unlock,
  Crosshair,
  Gauge,
  Minus,
  Plus,
  Award,
  Target,
} from 'lucide-react';
import { SniperSignal, SniperActiveTrade, SniperLogEntry, SniperScalpTier, SniperExposureMode, SniperExecutionTriggerMode } from '../types';
import { useCapitalAllocation } from '../context/CapitalAllocationContext';
import { calculateSniperFriction } from '../utils/frictionUtils';
import { normalizeContractSymbol } from '../utils/positionMatcher';
import {
  markGlobalPositionSuppressed,
  dispatchPositionClosedEvent,
} from '../utils/modeStorage';
import { ProfitLadder } from './ProfitLadder';
import {
  computeStrategyTargetLadderLevels,
  resolveStrategyTargetUsd,
} from '../utils/profitLadder';
import { usePortfolio } from '../context/PortfolioContext';
import { useControlState } from '../context/ControlStateContext';
import { evaluateGate8DirectionalConfluence } from '../utils/gate8Confluence';
import { useAiMatrixCorrelation } from '../context/AiMatrixCorrelationContext';
import {
  useGlobalTrading,
  normalizePairKey,
  getPairSpec,
  roundPriceToPairTick,
  formatPairPrice,
  computePairCoinQty,
  getSideColorClasses,
} from '../context/GlobalTradingContext';
import { buildLiveSetupState } from '../utils/liveSetupState';
import {
  useSl70OptionRescueStatus,
  isEligibleSl70RescuePerp,
} from '../hooks/useSl70OptionRescueStatus';
import { SniperModeBar } from './SniperInstitutionalPanels';
import type { FinalExecutionDiagnostic, FinalExecutionCheckStatus } from '../utils/finalExecutionAuthorization';
import { authFetch } from '../services/firebaseClient';

export interface ExecutionCockpitProps {
  currentSignal: SniperSignal;
  activeTrade: SniperActiveTrade | null;
  tradingMode: 'PAPER' | 'LIVE';
  selectedSymbol: string;
  bypassHtfFilter?: boolean;
  setBypassHtfFilter?: (bypass: boolean) => void;
  scalpTier?: SniperScalpTier;
  setScalpTier?: (tier: SniperScalpTier) => void;
  exposureMode?: SniperExposureMode;
  setExposureMode?: (mode: SniperExposureMode) => void;
  isTargetsHydrated: boolean;
  isExecuting: boolean;
  isLiveUnverified: boolean;
  effectiveStandby: boolean;
  onExecuteSniperTrade: () => void;
  onCloseSniperTrade: (reason?: string) => void;
  onConfirmSignal?: () => void;
  onOpenSettings?: () => void;
  currencyPrefix?: string;
  exchangeRate?: number;
  fiveMinBarCountdown?: string;
  tradeLogs?: SniperLogEntry[];
  executionTriggerMode?: SniperExecutionTriggerMode;
  setExecutionTriggerMode?: (mode: SniperExecutionTriggerMode) => void;
  onResetCircuitBreaker?: () => void;
  consecutiveStopsCount?: number;
  circuitBreakerTripped?: boolean;
  circuitBreakerReason?: string | null;
  dailyLossPercent?: number;
  postSlCooldownUntilMs?: number;
  pairCooldowns?: Record<string, number>;
  cycleRealizedPnL?: number;
  harvestTargetHit?: boolean;
  cycleWindowRemaining?: string;
  isTransitionWindow?: boolean;
  harvestWindowPauseEnabled?: boolean;
  setHarvestWindowPauseEnabled?: (val: boolean) => void;
  isHarvestWindowClockActive?: boolean;
  onResetCycleTarget?: () => void;
  isEmaAlignmentPending?: boolean;
  className?: string;
}

function normalizePerpSymbol(sym?: string): string {
  if (!sym) return 'BTCUSDT';
  const up = String(sym).toUpperCase().trim();
  if (up === 'BTCUSD' || up === 'BTCUSDT' || up.includes('BTC')) return 'BTCUSDT';
  if (up === 'ETHUSD' || up === 'ETHUSDT' || up.includes('ETH')) return 'ETHUSDT';
  if (up === 'PAXGUSD' || up === 'PAXGUSDT' || up.includes('PAXG')) return 'PAXGUSDT';
  if (up.endsWith('USD') && !up.endsWith('USDT')) return `${up}T`;
  return up;
}

export const ExecutionCockpit: React.FC<ExecutionCockpitProps> = ({
  currentSignal,
  activeTrade,
  tradingMode,
  selectedSymbol,
  bypassHtfFilter,
  setBypassHtfFilter,
  scalpTier,
  setScalpTier,
  exposureMode,
  setExposureMode,
  isTargetsHydrated,
  isExecuting,
  isLiveUnverified,
  effectiveStandby,
  onExecuteSniperTrade,
  onCloseSniperTrade,
  onConfirmSignal,
  onOpenSettings,
  currencyPrefix = '$',
  exchangeRate = 1,
  fiveMinBarCountdown = '02:45',
  executionTriggerMode = 'CANDLE_CLOSE',
  setExecutionTriggerMode,
  onResetCircuitBreaker,
  consecutiveStopsCount = 0,
  circuitBreakerTripped = false,
  circuitBreakerReason = null,
  dailyLossPercent = 0,
  postSlCooldownUntilMs = 0,
  pairCooldowns = {},
  cycleRealizedPnL = 0,
  harvestTargetHit = false,
  cycleWindowRemaining = '30m 00s',
  isTransitionWindow = false,
  harvestWindowPauseEnabled = false,
  setHarvestWindowPauseEnabled,
  isHarvestWindowClockActive = false,
  onResetCycleTarget,
  isEmaAlignmentPending = false,
  className = '',
}) => {
  const {
    capitalAllocationMode,
    allocationMode,
    setCapitalAllocationMode,
    getPairFixedContracts,
    setPairFixedContracts,
    maxRiskPerTradePct,
    setMaxRiskPerTradePct,
    resolveEffectiveContractsForPair,
    globalLeverage,
    maxLeverageCap,
    marginMode,
    leverageSyncLocked,
    clampLeverage,
  } = useCapitalAllocation();
  const isFixedLotsMode = capitalAllocationMode === 'fixed_lots' || allocationMode === 'fixed_lots';
  const {
    positions,
    availableBalance: portfolioAvailableBalance,
    availableMargin: portfolioAvailableMargin,
    totalEquity: portfolioTotalEquity,
    positionMismatchWarning,
    clearPositionMismatchWarning,
  } = usePortfolio();
  const {
    activeStopLoss,
    ratchetStage,
    getConfirmedStopLossForSymbol,
    getLockedStopLossForSymbol,
    isKillSwitchActive: globalKillSwitchActive,
    circuitBreakerTripped: globalCircuitBreakerTripped,
    circuitBreakerReason: globalCircuitBreakerReason,
    normalisationCountdownLabel,
    deactivateAndResetKillSwitch,
    autoPilotByPair,
    toggleAutoPilotForPair,
    autoHedgeTriggerR,
    entryOrderType,
    setEntryOrderType,
    postSlCooldownByPair,
    serverPairDiagnostics,
    serverAutoDiagnostic,
  } = useGlobalTrading();
  const { directionalSide } = useAiMatrixCorrelation();
  const cleanPair = normalizePairKey(selectedSymbol);
  const isAutoSniperEnabled = Boolean(autoPilotByPair[cleanPair]);
  const setIsAutoSniperEnabled = (val: boolean) => {
    void toggleAutoPilotForPair(cleanPair, val);
  };
  const {
    isHydrated,
    allowCounterTrendScalps,
    setAllowCounterTrendScalps,
    killSwitchActive,
    resetKillSwitch,
    autoHedgeShieldArmed,
    sl70OptionRescueArmed,
    toggleAuto,
    sniperStrategyMode,
    setSniperStrategyMode,
    strategyTargets,
    setStrategyTargets,
    autoRegimeEnabled,
    setAutoRegimeEnabled,
    autoRegimeLastRoutedReason,
  } = useControlState();
  const { getActivePairForPosition: getActiveSl70RescuePair } = useSl70OptionRescueStatus(6000);
  const [internalBypass, setInternalBypass] = React.useState<boolean>(false);
  const [isClosingPosition, setIsClosingPosition] = React.useState<boolean>(false);
  const [closeSuccessMsg, setCloseSuccessMsg] = React.useState<string | null>(null);
  const [closeErrorMsg, setCloseErrorMsg] = React.useState<string | null>(null);
  const [manualSubmittingSide, setManualSubmittingSide] = React.useState<'LONG' | 'SHORT' | null>(null);
  const [manualFeedback, setManualFeedback] = React.useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [backendFinalAuth, setBackendFinalAuth] = React.useState<FinalExecutionDiagnostic | null>(null);
  const [backendFinalAuthFetchedAt, setBackendFinalAuthFetchedAt] = React.useState<number>(0);

  React.useEffect(() => {
    let active = true;
    // Clear stale verdict immediately on mode or symbol switch (strict PAPER/LIVE isolation)
    setBackendFinalAuth(null);
    const loadFinalAuth = async () => {
      try {
        const res = await authFetch(`/api/server-auto-engine/status?mode=${encodeURIComponent(tradingMode)}`, {
          cache: 'no-store',
        });
        if (!res.ok) return;
        const json = await res.json();
        const byPair = json?.status?.finalExecutionAuthorizationByPair;
        const diag: FinalExecutionDiagnostic | null =
          byPair && typeof byPair === 'object' ? byPair[cleanPair] || null : null;
        if (active) {
          setBackendFinalAuth(diag && diag.mode === tradingMode ? diag : null);
          setBackendFinalAuthFetchedAt(Date.now());
        }
      } catch {}
    };
    void loadFinalAuth();
    const timer = window.setInterval(() => {
      void loadFinalAuth();
    }, 5000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [tradingMode, cleanPair]);

  const handleEmergencyCloseClick = async () => {
    setIsClosingPosition(true);
    setCloseSuccessMsg(null);
    setCloseErrorMsg(null);
    try {
      const res = await authFetch('/api/delta/emergency-close', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          activateKillSwitch: false,
          symbol: selectedSymbol || 'BTCUSD',
          mode: tradingMode,
          tradingMode,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.ok) {
        const closedSym = selectedSymbol || 'BTCUSD';
        markGlobalPositionSuppressed(tradingMode, [closedSym]);
        dispatchPositionClosedEvent(tradingMode, [closedSym]);
        setCloseSuccessMsg(data.message || `[${tradingMode}] Position closed successfully.`);
        if (onCloseSniperTrade) onCloseSniperTrade('Emergency Close API Success');
        try {
          window.dispatchEvent(new CustomEvent('delta_portfolio_refresh'));
        } catch {}
        setTimeout(() => setCloseSuccessMsg(null), 4000);
      } else {
        setCloseErrorMsg(data.error || 'Failed to close position on Delta Exchange');
      }
    } catch (err: any) {
      setCloseErrorMsg(err?.message || 'Network error calling emergency close');
    } finally {
      setIsClosingPosition(false);
    }
  };

  React.useEffect(() => {
    const handleBypassToggle = (e: Event) => {
      const detail = (e as CustomEvent).detail;
      if (detail && typeof detail.bypass === 'boolean') {
        setInternalBypass(detail.bypass);
      }
    };
    window.addEventListener('delta_bypass_toggle', handleBypassToggle as EventListener);
    return () => {
      window.removeEventListener('delta_bypass_toggle', handleBypassToggle as EventListener);
    };
  }, []);

  const effectiveBypass = bypassHtfFilter !== undefined ? bypassHtfFilter : internalBypass;
  const isPaper = tradingMode === 'PAPER';
  const isBypassActive = isPaper && effectiveBypass;
  const unifiedStagedSide: 'LONG' | 'SHORT' =
    activeTrade?.signal === 'SHORT'
      ? 'SHORT'
      : activeTrade?.signal === 'LONG'
      ? 'LONG'
      : directionalSide === 'SHORT'
      ? 'SHORT'
      : directionalSide === 'LONG'
      ? 'LONG'
      : currentSignal.signal === 'SHORT'
      ? 'SHORT'
      : 'LONG';
  const isShort = unifiedStagedSide === 'SHORT';
  const effectiveSignal: 'LONG' | 'SHORT' = unifiedStagedSide;

  // Active Scalp Tier Resolution
  const activeStrategyMode = currentSignal.sniperStrategyMode || sniperStrategyMode;
  const activeScalpTier: SniperScalpTier =
    activeStrategyMode === 'EMA_9_21_MOMENTUM_5M'
      ? 'TIER_15'
      : activeStrategyMode === 'PA_SNIPER_25' || activeStrategyMode === 'CAMARILLA_SNAPBACK_25'
      ? 'TIER_25'
      : scalpTier ||
        activeTrade?.scalpTier ||
        currentSignal.scalpTier ||
        ((activeTrade?.exposureMode || currentSignal.exposureMode || exposureMode) === 'MICRO_15'
          ? 'TIER_15'
          : (activeTrade?.exposureMode || currentSignal.exposureMode || exposureMode) === 'MICRO_25'
          ? 'TIER_25'
          : 'TIER_50');

  const isMicro15 = activeScalpTier === 'TIER_15' || activeStrategyMode === 'EMA_9_21_MOMENTUM_5M';
  const isMicro25 = !isMicro15 && (activeScalpTier === 'TIER_25' || activeStrategyMode === 'PA_SNIPER_25' || activeStrategyMode === 'CAMARILLA_SNAPBACK_25');
  const isMicro50 = !isMicro15 && !isMicro25;
  const isMicroScalp = isMicro15 || isMicro25 || isMicro50;
  const isMicro = isMicro15 || isMicro25;
  const maxRiskCap = isMicro15 ? 15 : isMicro25 ? 25 : 50;

  const pairSpec = getPairSpec(cleanPair);
  const isSignalForSelectedPair =
    !currentSignal.symbol || normalizePairKey(currentSignal.symbol) === cleanPair;
  const signalSide: 'LONG' | 'SHORT' = unifiedStagedSide;
  const matchedPairPositionMark = React.useMemo(() => {
    const matched = (Array.isArray(positions) ? positions : []).find((p) => {
      const pSym = String(p.product_symbol || p.rawSymbol || p.symbol || '').toUpperCase();
      return !pSym.startsWith('C-') && !pSym.startsWith('P-') && normalizePairKey(pSym) === cleanPair;
    });
    return Number(matched?.markPrice || matched?.entryPrice || 0);
  }, [positions, cleanPair]);
  const activeMarkPrice =
    (isSignalForSelectedPair && Number(currentSignal.entryPrice) > 0
      ? roundPriceToPairTick(Number(currentSignal.entryPrice), cleanPair)
      : 0) ||
    (matchedPairPositionMark > 0 ? roundPriceToPairTick(matchedPairPositionMark, cleanPair) : 0);
  const currentPrice = activeMarkPrice;
  const h4 =
    isSignalForSelectedPair && currentSignal.camarilla?.h4
      ? roundPriceToPairTick(currentSignal.camarilla.h4, cleanPair)
      : roundPriceToPairTick(activeMarkPrice * 1.005, cleanPair);
  const l4 =
    isSignalForSelectedPair && currentSignal.camarilla?.l4
      ? roundPriceToPairTick(currentSignal.camarilla.l4, cleanPair)
      : roundPriceToPairTick(activeMarkPrice * 0.995, cleanPair);

  const liveFxRate = exchangeRate && exchangeRate > 1 ? exchangeRate : 85.0;

  const activeStrategyTargetUsd = React.useMemo(
    () =>
      resolveStrategyTargetUsd(
        activeStrategyMode,
        activeTrade?.selectedTargetUsd ?? currentSignal?.selectedTargetUsd,
        strategyTargets
      ),
    [activeStrategyMode, activeTrade?.selectedTargetUsd, currentSignal?.selectedTargetUsd, strategyTargets]
  );

  const tierTargets = React.useMemo(() => {
    const fmtClean = (amt: number) => {
      const inrVal = +(amt * liveFxRate).toFixed(2);
      const inrStr = inrVal.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      return {
        usd: `+$${amt.toFixed(2)}`,
        inr: `₹${inrStr}`,
        combined: `+$${amt.toFixed(2)} (+₹${inrStr})`,
        amount: amt,
      };
    };

    return {
      tp1: fmtClean(activeStrategyTargetUsd * 0.5),
      tp2: fmtClean(activeStrategyTargetUsd * 0.75),
      tp3: fmtClean(activeStrategyTargetUsd),
      tp4: fmtClean(activeStrategyTargetUsd),
      riskCap: activeStrategyTargetUsd,
      rrRatio: '1.0:1',
    };
  }, [activeStrategyTargetUsd, liveFxRate]);

  // Dynamic lot sizing & margin based on active tier, global leverage, and canonical PAIR_SPECS
  const tierDefaultLeverage = isMicro15 ? 25 : isMicro25 ? 15 : 10;
  const deltaLeverage = clampLeverage(currentSignal.leverage || tierDefaultLeverage || globalLeverage);

  const effectiveActiveTrade = React.useMemo(() => {
    if (isLiveUnverified) return null;
    if (
      activeTrade &&
      normalizePairKey(activeTrade.symbol) === cleanPair &&
      activeTrade.status !== 'CLOSED' &&
      !['STOPPED_OUT', 'COMPLETED', 'REVERSED', 'TIME_EXIT'].includes(activeTrade.tradeStatus)
    ) {
      return activeTrade;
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
      (p) => normalizePairKey(p.product_symbol || p.rawSymbol || p.symbol) === cleanPair
    );

    if (!matched) return null;

    const rawSym = String(matched.product_symbol || matched.rawSymbol || matched.symbol || selectedSymbol).toUpperCase();
    const matchedSpec = getPairSpec(rawSym);
    const sideStr = String(matched.side || '').toUpperCase();
    const side: 'LONG' | 'SHORT' =
      sideStr === 'SHORT' || sideStr === 'SELL' || Number(matched.signedSize ?? matched.size ?? 0) < 0
        ? 'SHORT'
        : 'LONG';

    const rawAbsSize = Math.abs(Number(matched.size ?? 0));
    const rawContracts = Math.abs(Number(matched.contracts ?? 0));
    const cVal = Number(matched.contractValue || matchedSpec.contractSize);
    const coinSize =
      rawContracts > 0 && Math.abs(rawAbsSize - rawContracts) < 1e-6 && cVal !== 1
        ? +(rawContracts * cVal).toFixed(6)
        : rawAbsSize > 0
        ? rawAbsSize
        : +(rawContracts * cVal).toFixed(6);
    const contracts = rawContracts > 0 ? rawContracts : Math.max(1, Math.round(coinSize / Math.max(1e-9, cVal)));
    const entryPx = roundPriceToPairTick(
      Number(matched.entryPrice ?? matched.entry_price ?? activeMarkPrice),
      cleanPair
    );
    const atr5mVal = Number(currentSignal?.camarilla?.atr5m || 0);
    const slDist = roundPriceToPairTick(
      Math.max(1.5 * atr5mVal, entryPx * 0.0045, matchedSpec.tickSize),
      cleanPair
    );
    const resolvedStopLoss =
      Number(matched.stopLoss ?? 0) > 0
        ? roundPriceToPairTick(Number(matched.stopLoss), cleanPair)
        : roundPriceToPairTick(
            side === 'SHORT' ? entryPx + slDist : Math.max(matchedSpec.tickSize, entryPx - slDist),
            cleanPair
          );

    const strategyLevels = computeStrategyTargetLadderLevels({
      side,
      entryPrice: entryPx,
      contracts,
      symbol: cleanPair,
      stopLoss: resolvedStopLoss,
      slDistance: slDist,
      atr5m: atr5mVal,
      strategyType: isMicro15
        ? 'PERP_MICRO_15'
        : isMicro25
        ? (activeStrategyMode === 'CAMARILLA_SNAPBACK_25' ? 'PERP_CAMARILLA_25' : 'PERP_PA_SNIPER_25')
        : activeStrategyMode === 'SMC_FVG_SWEEP'
        ? 'PERP_SMC_FVG_SWEEP'
        : 'PERP_STANDARD_50',
      usdInrRate: liveFxRate,
    });

    return {
      id: matched.id || `pos-${rawSym}`,
      symbol: cleanPair,
      side,
      direction: side,
      signal: side,
      lotSize: coinSize,
      remainingSize: coinSize,
      contractsCount: contracts,
      entryPrice: entryPx,
      currentPrice: activeMarkPrice > 0 ? activeMarkPrice : entryPx,
      initialStopLoss:
        Number(matched.stopLoss ?? 0) > 0
          ? roundPriceToPairTick(Number(matched.stopLoss), cleanPair)
          : roundPriceToPairTick(side === 'SHORT' ? entryPx + slDist : Math.max(matchedSpec.tickSize, entryPx - slDist), cleanPair),
      currentStopLoss:
        Number(matched.stopLoss ?? 0) > 0
          ? roundPriceToPairTick(Number(matched.stopLoss), cleanPair)
          : roundPriceToPairTick(side === 'SHORT' ? entryPx + slDist : Math.max(matchedSpec.tickSize, entryPx - slDist), cleanPair),
      tp1: strategyLevels.tp1,
      tp2: strategyLevels.tp2,
      tp3: strategyLevels.tp3,
      tp4: strategyLevels.tp4,
      tradeStatus: 'ACTIVE',
      status: 'OPEN',
      openedAt: matched.openedAt || Date.now(),
      unrealizedPnlUsd:
        matched.unrealisedPnl !== undefined && Number.isFinite(Number(matched.unrealisedPnl))
          ? Number(matched.unrealisedPnl)
          : side === 'SHORT'
          ? (entryPx - activeMarkPrice) * Math.abs(coinSize)
          : (activeMarkPrice - entryPx) * Math.abs(coinSize),
      unrealisedProfitUsd:
        matched.unrealisedPnl !== undefined && Number.isFinite(Number(matched.unrealisedPnl))
          ? Number(matched.unrealisedPnl)
          : side === 'SHORT'
          ? (entryPx - activeMarkPrice) * Math.abs(coinSize)
          : (activeMarkPrice - entryPx) * Math.abs(coinSize),
      bookedProfitUsd: 0,
      adoptedFromExchange: true,
    } as any;
  }, [isLiveUnverified, activeTrade, positions, selectedSymbol, cleanPair, activeMarkPrice, isMicro15, isMicro25, liveFxRate]);

  // Single Source of Truth: Exact contracts & coin quantity via Auto Risk-Margin (default) or per-pair Fixed Lots override
  const liveAvailMarginUsd =
    portfolioAvailableMargin > 0
      ? portfolioAvailableMargin
      : portfolioAvailableBalance > 0
      ? portfolioAvailableBalance
      : tradingMode === 'LIVE'
      ? 135.95
      : 1000;
  const liveTotalEquityUsd =
    portfolioTotalEquity > 0 ? Math.max(portfolioTotalEquity, liveAvailMarginUsd) : liveAvailMarginUsd;
  const signalSlCandidate = Number(
    currentSignal?.initialStopLoss ?? (currentSignal as any)?.stopLoss ?? 0
  );
  const derivedCockpitSlDist =
    isSignalForSelectedPair &&
    Number(currentSignal?.entryPrice) > 0 &&
    signalSlCandidate > 0
      ? Math.abs(Number(currentSignal.entryPrice) - signalSlCandidate)
      : activeMarkPrice * 0.005;

  const cockpitSizedPlan = React.useMemo(
    () =>
      resolveEffectiveContractsForPair({
        pair: cleanPair,
        availableMarginUsd: liveAvailMarginUsd,
        availableEquityUsd: liveTotalEquityUsd,
        markPrice: activeMarkPrice,
        slDistanceUsd: derivedCockpitSlDist,
        leverage: deltaLeverage,
      }),
    [
      resolveEffectiveContractsForPair,
      cleanPair,
      liveAvailMarginUsd,
      liveTotalEquityUsd,
      activeMarkPrice,
      derivedCockpitSlDist,
      deltaLeverage,
    ]
  );

  const activeContracts = Math.max(
    1,
    Math.round(
      Number(
        effectiveActiveTrade?.contractsCount ??
          effectiveActiveTrade?.contracts ??
          cockpitSizedPlan.effectiveContracts ??
          1
      )
    )
  );
  const effectiveLotSize =
    effectiveActiveTrade && effectiveActiveTrade.lotSize > 0
      ? effectiveActiveTrade.lotSize
      : computePairCoinQty(activeContracts, cleanPair);
  const calculatedMargin = +((effectiveLotSize * activeMarkPrice) / Math.max(1, deltaLeverage)).toFixed(2);

  const friction = (isSignalForSelectedPair && currentSignal.friction) || calculateSniperFriction({
    entryPrice: activeMarkPrice,
    direction: effectiveSignal || 'LONG',
    lotSize: effectiveLotSize,
    isTaker: true,
  });

  const isFrictionAlert = isMicro15 && friction.totalFrictionUsd > 1.80; // >12% of $15

  const handleToggleBypass = (nextVal: boolean) => {
    if (setBypassHtfFilter) {
      setBypassHtfFilter(nextVal);
    }
    setInternalBypass(nextVal);
    try {
      window.dispatchEvent(new CustomEvent('delta_bypass_toggle', { detail: { bypass: nextVal } }));
    } catch {}
  };

  const liveOpenUnrealisedUsd = React.useMemo(() => {
    if (!effectiveActiveTrade) return 0;
    const normSel = normalizeContractSymbol(effectiveActiveTrade.symbol || selectedSymbol);
    const matchedLivePos = Array.isArray(positions)
      ? positions.find((p) => {
          const pSym = String(p.product_symbol || p.rawSymbol || p.symbol || '').toUpperCase();
          return !pSym.startsWith('C-') && !pSym.startsWith('P-') && normalizeContractSymbol(pSym) === normSel;
        })
      : undefined;
    if (matchedLivePos && Number.isFinite(Number(matchedLivePos.unrealisedPnl ?? matchedLivePos.unrealized_pnl))) {
      return +Number(matchedLivePos.unrealisedPnl ?? matchedLivePos.unrealized_pnl).toFixed(4);
    }
    const entryPx = Number(effectiveActiveTrade.entryPrice || 0);
    const remSize = Math.abs(Number(effectiveActiveTrade.remainingSize > 0 ? effectiveActiveTrade.remainingSize : effectiveActiveTrade.lotSize || 0));
    if (entryPx <= 0 || remSize <= 0 || activeMarkPrice <= 0) {
      return Number(effectiveActiveTrade.unrealizedPnlUsd || effectiveActiveTrade.unrealisedProfitUsd || 0);
    }
    const isShortTrade = effectiveActiveTrade.side === 'SHORT' || effectiveActiveTrade.signal === 'SHORT';
    const rawDiff = isShortTrade
      ? (entryPx - activeMarkPrice) * remSize
      : (activeMarkPrice - entryPx) * remSize;
    return Number.isFinite(rawDiff) ? +rawDiff.toFixed(4) : (effectiveActiveTrade.unrealisedProfitUsd || 0);
  }, [effectiveActiveTrade, activeMarkPrice, positions, selectedSymbol]);

  const hedgeTelemetry = React.useMemo(() => {
    const triggerMag = Math.abs(autoHedgeTriggerR || -0.35);
    const hedgeSym = cleanPair === 'BTCUSD' ? 'BTCUSDT' : cleanPair;
    if (!autoHedgeShieldArmed) {
      return { armed: false, triggerPrice: 0, status: 'OFF', symbol: hedgeSym, currentR: 0, isFiring: false };
    }
    const trade = effectiveActiveTrade;
    if (!trade || !trade.entryPrice || normalizePairKey(trade.symbol) !== cleanPair) {
      return { armed: true, triggerPrice: 0, status: 'STANDBY', symbol: hedgeSym, currentR: 0, isFiring: false };
    }
    const isShortTrade = trade.side === 'SHORT' || trade.direction === 'SHORT';
    const entry = Number(trade.entryPrice);
    const sl = Number(trade.initialStopLoss || trade.currentStopLoss || (isShortTrade ? entry * 1.0028 : entry * 0.9972));
    const riskDist = Math.abs(entry - sl) || Math.max(entry * 0.0028, pairSpec.tickSize);
    const triggerPrice = roundPriceToPairTick(
      Math.max(pairSpec.tickSize, isShortTrade ? entry + triggerMag * riskDist : entry - triggerMag * riskDist),
      cleanPair
    );
    const currentR = riskDist > 0 && activeMarkPrice > 0 ? +((isShortTrade ? entry - activeMarkPrice : activeMarkPrice - entry) / riskDist).toFixed(2) : 0;
    const isFiring = currentR <= autoHedgeTriggerR;

    const activePerps = Array.isArray(positions) ? positions : [];
    const hedgePos = activePerps.find((p) => {
      const s = String(p.product_symbol || p.rawSymbol || p.symbol || '').toUpperCase();
      return (s === hedgeSym || s.includes(hedgeSym)) && Math.abs(Number(p.size ?? p.contracts ?? 0)) > 0;
    });

    let status = 'STANDBY';
    if (hedgePos) {
      status = `HEDGED 1:1 ON ${hedgeSym} · LOSS FROZEN`;
    } else if (isFiring) {
      status = 'FIRING';
    } else {
      status = 'STANDBY';
    }

    return {
      armed: true,
      triggerPrice,
      status,
      symbol: hedgeSym,
      currentR,
      isFiring,
    };
  }, [autoHedgeShieldArmed, autoHedgeTriggerR, effectiveActiveTrade, cleanPair, pairSpec.tickSize, positions, activeMarkPrice]);

  const sl70RescueTelemetry = React.useMemo(() => {
    const isEligible = isEligibleSl70RescuePerp(cleanPair);
    const trade =
      effectiveActiveTrade && normalizePairKey(effectiveActiveTrade.symbol) === cleanPair
        ? effectiveActiveTrade
        : null;
    const tradeSide: 'LONG' | 'SHORT' | undefined = trade
      ? trade.side === 'SHORT' || trade.direction === 'SHORT'
        ? 'SHORT'
        : 'LONG'
      : undefined;
    const activePair = isEligible ? getActiveSl70RescuePair(cleanPair, tradeSide) : null;
    if (!isEligible) {
      return { isEligible: false, activePair: null, triggerPrice70R: 0, rescueLabel: '' };
    }
    if (activePair) {
      return {
        isEligible: true,
        activePair,
        triggerPrice70R: activePair.triggerPrice70R,
        rescueLabel: activePair.rescueType === 'COVERED_CALL' ? 'Covered Call' : 'Covered Put',
      };
    }
    if (!trade || !trade.entryPrice) {
      return { isEligible: true, activePair: null, triggerPrice70R: 0, rescueLabel: '' };
    }
    const isShortTrade = tradeSide === 'SHORT';
    const entry = Number(trade.entryPrice);
    const sl = Number(trade.initialStopLoss || trade.currentStopLoss || 0);
    const slDist = sl > 0 ? Math.abs(entry - sl) : 0;
    const triggerPrice70R =
      slDist > 0
        ? roundPriceToPairTick(isShortTrade ? entry + 0.7 * slDist : entry - 0.7 * slDist, cleanPair)
        : 0;
    return {
      isEligible: true,
      activePair: null,
      triggerPrice70R,
      rescueLabel: isShortTrade ? 'Covered Put' : 'Covered Call',
    };
  }, [cleanPair, effectiveActiveTrade, getActiveSl70RescuePair]);

  const isPositionOpen = Boolean(
    effectiveActiveTrade &&
      normalizePairKey(effectiveActiveTrade.symbol) === cleanPair &&
      !['STOPPED_OUT', 'COMPLETED', 'REVERSED', 'TIME_EXIT'].includes(effectiveActiveTrade.tradeStatus)
  );

  // Format price helper using exact PAIR_SPECS tick precision
  const fmt = (p: number | undefined) => {
    if (!p || p <= 0) return '0.00';
    return formatPairPrice(p, cleanPair);
  };

  const rc = currentSignal.riskChecks || ({} as any);
  const signalMatrixScore = Number(currentSignal.signalScore ?? 0);
  const isGradeAMatrixQualified = signalMatrixScore >= 150;
  const gate8Eval = React.useMemo(() => {
    const signalDir: 'LONG' | 'SHORT' = isShort ? 'SHORT' : 'LONG';
    const aiBias = rc.gate8AiBias || 'NEUTRAL';
    const sniperTier = isMicro15 ? 'MICRO_15' : 'STANDARD_50';
    return evaluateGate8DirectionalConfluence({
      signalDirection: signalDir,
      aiBias,
      sniperTier,
      allowCounterTrendScalps: Boolean(allowCounterTrendScalps),
      aiMatrixScore: signalMatrixScore,
      sevenGatesPassed: Boolean(rc.tradeApproved || rc.signalValidationPassed),
      isStrongOppositeConflict: Boolean(rc.gate8StrongOppositeConflict),
    });
  }, [
    isShort,
    rc.gate8AiBias,
    rc.tradeApproved,
    rc.signalValidationPassed,
    rc.gate8StrongOppositeConflict,
    isMicro15,
    allowCounterTrendScalps,
    signalMatrixScore,
  ]);

  const unifiedAllPassed = Boolean(
    currentSignal?.allGatesPassed ?? currentSignal?.unifiedGatesResult?.allPassed
  );
  const unifiedPassedCount = Number(
    currentSignal?.unifiedGatesResult?.passedCount ??
      (unifiedAllPassed ? (isMicro15 ? 3 : 4) : 0)
  );
  const unifiedTotalCount = Number(
    currentSignal?.unifiedGatesResult?.totalCount ?? (isMicro15 ? 3 : 7)
  );
  const isGate8Passed =
    unifiedAllPassed ||
    (rc.gate8Passed !== undefined ? Boolean(rc.gate8Passed) : gate8Eval.passed);
  const gate8StatusLabel = rc.gate8StatusLabel || gate8Eval.statusLabel;
  const gate8Reason = rc.gate8Reason || gate8Eval.reason;

  const isTradeApproved =
    unifiedAllPassed || ((rc.tradeApproved || isBypassActive) && isGate8Passed);
  const isArmedConditional = isGate8Passed && (rc.executionStatus === 'ARMED_CONDITIONAL' || (currentSignal.confidence >= 75 && !rc.signalValidationPassed));
  const isStaleSetup = Boolean(currentSignal?.timestamp && Date.now() - currentSignal.timestamp > 15 * 60 * 1000);
  const isOptionalNoTradeBlocked =
    Boolean(currentSignal.regimeRouter?.isNoTrade) && !(isGradeAMatrixQualified && isTradeApproved);
  const activePairServerDiagnostic =
    serverPairDiagnostics?.[cleanPair] ||
    (serverAutoDiagnostic &&
    (!serverAutoDiagnostic.symbol || normalizePairKey(serverAutoDiagnostic.symbol) === cleanPair)
      ? serverAutoDiagnostic
      : null);
  const autoPilotSubStatus: string | null =
    !isAutoSniperEnabled
      ? null
      : isPositionOpen
      ? 'ARMED · MANAGING OPEN LEG'
      : unifiedAllPassed || (isTradeApproved && !isStaleSetup && !isOptionalNoTradeBlocked)
      ? `ARMED · SCANNING ${unifiedPassedCount}/${unifiedTotalCount} READY`
      : 'ARMED · WAITING FOR GATE';

  // Execution button enabled if not already executing and credentials are verified when LIVE
  const isButtonEnabled =
    !isExecuting &&
    !manualSubmittingSide &&
    !isLiveUnverified;

  // Compute canonical Entry, SL, 4-stage Profit Ladder, and Auto-Hedge preview values via unified buildLiveSetupState
  const effSideForPreview: 'LONG' | 'SHORT' = effectiveActiveTrade
    ? effectiveActiveTrade.side === 'SHORT' || effectiveActiveTrade.signal === 'SHORT'
      ? 'SHORT'
      : 'LONG'
    : isShort
    ? 'SHORT'
    : 'LONG';
  const atr5mPreview = Number(currentSignal?.camarilla?.atr5m || 0);

  const cockpitLiveSetup = React.useMemo(() => {
    return buildLiveSetupState({
      symbol: cleanPair,
      side: effSideForPreview,
      markPrice: activeMarkPrice || currentPrice,
      activeTrade: effectiveActiveTrade,
      currentSignal,
      atr5m: atr5mPreview,
      walletEquityUsd: liveTotalEquityUsd,
      autoHedgeTriggerR,
    });
  }, [
    cleanPair,
    effSideForPreview,
    activeMarkPrice,
    currentPrice,
    effectiveActiveTrade,
    currentSignal,
    atr5mPreview,
    liveTotalEquityUsd,
    autoHedgeTriggerR,
  ]);

  const displayEntry = cockpitLiveSetup.entryPrice;
  const confirmedSlPreview = effectiveActiveTrade ? getConfirmedStopLossForSymbol(cleanPair) : null;
  const matchedExPosPreview = React.useMemo(() => {
    return Array.isArray(positions)
      ? positions.find((p) => {
          const pSym = String(p.product_symbol || p.rawSymbol || p.symbol || '').toUpperCase();
          return !pSym.startsWith('C-') && !pSym.startsWith('P-') && normalizePairKey(pSym) === cleanPair;
        })
      : undefined;
  }, [positions, cleanPair]);
  const exchangeSlPreview = Number(
    matchedExPosPreview?.exchangeStopLoss || (matchedExPosPreview as any)?.stop_loss_price || 0
  );
  const lockedSlPreview = effectiveActiveTrade
    ? getLockedStopLossForSymbol(cleanPair, effSideForPreview, displayEntry)
    : null;
  const previewSlCandidates = [
    lockedSlPreview,
    effectiveActiveTrade?.hybridRunnerTrailSl,
    effectiveActiveTrade?.currentStopLoss,
  ].filter((v): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0);

  const rawSyncedDisplaySl =
    effectiveActiveTrade && confirmedSlPreview && confirmedSlPreview > 0
      ? confirmedSlPreview
      : effectiveActiveTrade && exchangeSlPreview > 0
      ? exchangeSlPreview
      : effectiveActiveTrade && previewSlCandidates.length > 0
      ? effSideForPreview === 'SHORT'
        ? Math.min(...previewSlCandidates)
        : Math.max(...previewSlCandidates)
      : cockpitLiveSetup.stopLossPrice;
  const syncedDisplaySl = rawSyncedDisplaySl > 0 ? roundPriceToPairTick(rawSyncedDisplaySl, cleanPair) : cockpitLiveSetup.stopLossPrice;
  const limitEntryPrice = displayEntry;
  const stopLossPrice = syncedDisplaySl;
  const hasRatchetSl = Boolean(effectiveActiveTrade && (confirmedSlPreview || exchangeSlPreview > 0 || lockedSlPreview));
  const rawExactOneR = limitEntryPrice > 0 && stopLossPrice > 0 ? Math.abs(limitEntryPrice - stopLossPrice) : 0;
  const slDistPts = roundPriceToPairTick(
    rawExactOneR >= pairSpec.tickSize ? rawExactOneR : cockpitLiveSetup.oneRDistance,
    cleanPair
  );
  const oneRSlRiskUsd = +(slDistPts * effectiveLotSize).toFixed(2);
  const previewNotionalUsd = effectiveLotSize * limitEntryPrice;
  const estimatedFeeUsd = +(
    previewNotionalUsd * (entryOrderType === 'maker_limit' ? 0.0002 : 0.0005) * 2 * 1.18
  ).toFixed(2);
  const previewTp1 = cockpitLiveSetup.tp1Price;
  const previewTp2 = cockpitLiveSetup.tp2Price;
  const previewTp3 = cockpitLiveSetup.tp3Price;
  const previewAutoHedgePrice = cockpitLiveSetup.autoHedgePrice;

  const pairFixedContracts = getPairFixedContracts(cleanPair);
  const displayedContractsInput = isFixedLotsMode ? pairFixedContracts : activeContracts;

  const hasBackendBlock = Boolean(
    backendFinalAuth &&
      (backendFinalAuth.finalAuthorization === 'BLOCKED' ||
        backendFinalAuth.finalAuthorization === 'EXECUTION_FAILED')
  );
  const backendAuthorizedReady = Boolean(
    backendFinalAuth && backendFinalAuth.finalAuthorization === 'READY_TO_EXECUTE'
  );

  const cockpitHeaderStatus: {
    label: string;
    tone: string;
    dot: string;
  } = backendFinalAuth?.finalAuthorization === 'EXECUTION_FAILED'
    ? {
        label: `EXECUTION FAILED · ${backendFinalAuth.blockingStage}`,
        tone: 'bg-[#2A0E12] border-[#EF4444]/60 text-[#F87171]',
        dot: 'bg-[#EF4444]',
      }
    : hasBackendBlock && backendFinalAuth
    ? {
        label:
          backendFinalAuth.blockingStage === 'AUTO_MODE' && !isAutoSniperEnabled
            ? 'STANDBY · AUTO OFF'
            : `BLOCKED · ${backendFinalAuth.blockingStage}${
                backendFinalAuth.counterOrLimit
                  ? ` (${backendFinalAuth.counterOrLimit.current}/${backendFinalAuth.counterOrLimit.limit})`
                  : ''
              }`,
        tone: 'bg-[#261A0A] border-[#F59E0B]/60 text-[#FBBF24]',
        dot: 'bg-[#F59E0B]',
      }
    : !isAutoSniperEnabled
    ? {
        label: 'STANDBY',
        tone: 'bg-[#0E1626] border-[#23324B] text-[#94A3B8]',
        dot: 'bg-[#64748B]',
      }
    : backendAuthorizedReady && (unifiedAllPassed || (isTradeApproved && !isStaleSetup && !isOptionalNoTradeBlocked))
    ? {
        label: `READY TO EXECUTE · ${unifiedPassedCount}/${unifiedTotalCount}`,
        tone: 'bg-[#0E1626] border-[#10B981]/60 text-[#10B981]',
        dot: 'bg-[#10B981]',
      }
    : unifiedAllPassed || (isTradeApproved && !isStaleSetup && !isOptionalNoTradeBlocked)
    ? {
        label: backendFinalAuthFetchedAt > 0 ? 'SYNCING BACKEND AUTH' : 'VERIFYING BACKEND',
        tone: 'bg-[#0E1626] border-[#23324B] text-[#38BDF8]',
        dot: 'bg-[#38BDF8]',
      }
    : {
        label: 'WAITING FOR GATE',
        tone: 'bg-[#0E1626] border-[#23324B] text-[#F59E0B]',
        dot: 'bg-[#F59E0B]',
      };

  const emitStagedRrPreview = (side: 'LONG' | 'SHORT' | null) => {
    try {
      if (!side || !(displayEntry > 0) || isPositionOpen) {
        window.dispatchEvent(new CustomEvent('delta:staged-rr-preview', { detail: { active: false } }));
        return;
      }
      const sl = roundPriceToPairTick(
        side === 'LONG' ? Math.max(pairSpec.tickSize, displayEntry - slDistPts) : displayEntry + slDistPts,
        cleanPair
      );
      const tp1 = roundPriceToPairTick(
        side === 'LONG' ? displayEntry + slDistPts * 1.5 : Math.max(pairSpec.tickSize, displayEntry - slDistPts * 1.5),
        cleanPair
      );
      const tp2 = roundPriceToPairTick(
        side === 'LONG' ? displayEntry + slDistPts * 2.5 : Math.max(pairSpec.tickSize, displayEntry - slDistPts * 2.5),
        cleanPair
      );
      const tp3 = roundPriceToPairTick(
        side === 'LONG' ? displayEntry + slDistPts * 3.5 : Math.max(pairSpec.tickSize, displayEntry - slDistPts * 3.5),
        cleanPair
      );
      window.dispatchEvent(
        new CustomEvent('delta:staged-rr-preview', {
          detail: {
            active: true,
            symbol: cleanPair,
            side,
            entryPrice: displayEntry,
            stopLoss: sl,
            tp1,
            tp2,
            tp3,
            contracts: activeContracts,
            coinQty: effectiveLotSize,
            riskUsd: oneRSlRiskUsd,
            rewardTp1Usd: +(oneRSlRiskUsd * 1.5).toFixed(2),
            rewardTp3Usd: +(oneRSlRiskUsd * 3.5).toFixed(2),
            label: `STAGED ${side}`,
          },
        })
      );
    } catch {}
  };

  const handleManualOverrideClick = async (side: 'LONG' | 'SHORT') => {
    if (!isButtonEnabled) return;
    setManualFeedback(null);
    // If clicking the currently staged side and gates/trade are approved, delegate directly to onExecuteSniperTrade
    if (side === signalSide && (isTradeApproved || isBypassActive || isArmedConditional)) {
      onExecuteSniperTrade();
      return;
    }
    setManualSubmittingSide(side);
    try {
      const refEntry = displayEntry > 0 ? displayEntry : activeMarkPrice;
      const computedSl = roundPriceToPairTick(
        side === 'LONG' ? Math.max(pairSpec.tickSize, refEntry - slDistPts) : refEntry + slDistPts,
        cleanPair
      );
      const computedTp = roundPriceToPairTick(
        side === 'LONG' ? refEntry + slDistPts * 1.5 : Math.max(pairSpec.tickSize, refEntry - slDistPts * 1.5),
        cleanPair
      );
      const res = await authFetch('/api/delta/order', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          symbol: cleanPair,
          side: side === 'LONG' ? 'buy' : 'sell',
          size: activeContracts,
          orderType: entryOrderType === 'maker_limit' ? 'limit_order' : 'market_order',
          limitPrice: entryOrderType === 'maker_limit' ? refEntry : undefined,
          postOnly: entryOrderType === 'maker_limit',
          stopLoss: computedSl,
          takeProfit: computedTp,
          leverage: deltaLeverage,
          marginMode,
          mode: tradingMode,
          sniperStrategyMode: activeStrategyMode,
          strategyTargetUsd: activeStrategyTargetUsd,
          extendedRunnerEnabled: Boolean(strategyTargets?.extendedRunnerEnabled ?? true),
          source: 'MANUAL_COCKPIT_OVERRIDE',
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.ok !== false) {
        setManualFeedback({
          type: 'ok',
          text: `${side} order dispatched (${activeContracts} cts ${cleanPair})`,
        });
        try {
          window.dispatchEvent(new CustomEvent('delta_portfolio_refresh'));
        } catch {}
        setTimeout(() => setManualFeedback(null), 4000);
      } else {
        setManualFeedback({
          type: 'err',
          text: data.error || `Failed to dispatch ${side} override order`,
        });
      }
    } catch (err: any) {
      setManualFeedback({
        type: 'err',
        text: err?.message || `Network error submitting ${side} order`,
      });
    } finally {
      setManualSubmittingSide(null);
    }
  };

  return (
    <div className={`grid grid-cols-1 lg:grid-cols-12 gap-3 items-start ${className}`}>
      {/* ═══════════════════════════════════════════════════════════
          LEFT COLUMN: PERPETUALS EXECUTION CONTROL
          ═══════════════════════════════════════════════════════════ */}
      <div className="lg:col-span-5 bg-[#141E30] border border-[#23324B] rounded-lg p-3.5 relative overflow-hidden flex flex-col justify-between space-y-3 min-w-0 max-w-full trading-card shadow-none">

        {/* TOP PRIORITY AUTO-PILOT CONTROL BAR */}
        <div className="bg-[#0E1626] border border-[#38BDF8]/40 rounded-lg p-2.5 flex flex-wrap items-center justify-between gap-2 shadow-sm">
          <div className="flex items-center gap-2 min-w-0">
            <div className="w-6 h-6 rounded bg-[#1B283E] border border-[#38BDF8]/30 flex items-center justify-center text-[#38BDF8] shrink-0">
              <Zap className="w-3.5 h-3.5 animate-pulse" />
            </div>
            <div className="min-w-0">
              <div className="text-[10px] font-extrabold uppercase tracking-wider text-[#38BDF8] leading-tight">
                Sniper Auto-Pilot Engine
              </div>
              <div className="text-[9.5px] font-mono text-[#94A3B8] truncate">
                {killSwitchActive
                  ? `${tradingMode === 'PAPER' ? 'Paper' : 'Live'} Kill Switch Tripped`
                  : isAutoSniperEnabled
                  ? tradingMode === 'PAPER'
                    ? 'Persistently Armed · Paper Simulation'
                    : 'Persistently Armed · Live Execution'
                  : 'Standby · Manual Override'}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {!isHydrated ? (
              <div className="px-2.5 py-1 rounded text-[10px] font-bold border border-[#23324B] bg-[#141E30] text-[#94A3B8] flex items-center gap-1.5">
                <Loader2 className="w-3 h-3 animate-spin text-[#38BDF8]" />
                <span>SYNCING...</span>
              </div>
            ) : setIsAutoSniperEnabled && (
              <button
                type="button"
                onClick={() => {
                  if (killSwitchActive && resetKillSwitch) {
                    resetKillSwitch();
                  } else if (setIsAutoSniperEnabled) {
                    setIsAutoSniperEnabled(!isAutoSniperEnabled);
                  }
                }}
                className={`px-3 py-1.5 rounded-md text-[10.5px] font-extrabold font-mono uppercase tracking-wide border transition flex items-center gap-1.5 cursor-pointer select-none active:scale-95 shadow-sm ${
                  killSwitchActive
                    ? 'bg-[#F59E0B] text-[#060B14] border-[#F59E0B] hover:bg-[#FBBF24]'
                    : isAutoSniperEnabled
                    ? 'bg-[#10B981] text-[#060B14] border-[#10B981] hover:bg-[#34D399]'
                    : 'bg-[#1B283E] text-[#38BDF8] border-[#38BDF8]/50 hover:bg-[#23324B]'
                }`}
                title={killSwitchActive ? 'Kill Switch Active — Click to Reset' : 'Auto-Pilot stays persistently ARMED until manually clicked OFF'}
              >
                <span className={`w-2 h-2 rounded-full ${killSwitchActive ? 'bg-[#060B14]' : isAutoSniperEnabled ? 'bg-[#060B14]' : 'bg-[#38BDF8]'}`} />
                <span>{killSwitchActive ? 'RESET KILL SWITCH' : isAutoSniperEnabled ? 'AUTO-PILOT: ON' : 'AUTO-PILOT: OFF'}</span>
              </button>
            )}
          </div>
        </div>

        {/* Position Mismatch Warning Alert Banner */}
        {positionMismatchWarning && (
          <div className="p-3 bg-[#0E1626] border border-[#23324B] rounded-lg text-[#F87171] text-xs flex items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-[#F87171] shrink-0" />
              <span className="font-semibold text-[#F87171]">{positionMismatchWarning}</span>
            </div>
            <button
              type="button"
              onClick={clearPositionMismatchWarning}
              className="px-2 py-0.5 rounded bg-[#141E30] hover:bg-[#1B283E] border border-[#F87171]/50 text-[10px] text-[#F87171] shrink-0 cursor-pointer"
            >
              Dismiss
            </button>
          </div>
        )}

        {/* Kill Switch Locked Banner */}
        {killSwitchActive && (
          <div className="p-3 bg-[#0E1626] border border-[#23324B] rounded-lg text-[#F59E0B] text-xs flex items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <ShieldAlert className="w-4 h-4 text-[#F59E0B] shrink-0" />
              <span className="font-semibold text-[#F59E0B]">KILL SWITCH LOCKED — Click "Reset Kill Switch" to re-enable Auto-Pilot</span>
            </div>
            <button
              type="button"
              onClick={() => resetKillSwitch()}
              className="px-2.5 py-1 rounded bg-[#F59E0B] hover:bg-[#FBBF24] text-[#060B14] text-[10px] font-extrabold uppercase tracking-wider shrink-0 cursor-pointer"
            >
              Reset Kill Switch
            </button>
          </div>
        )}

        {/* Institutional Header: PERPETUALS EXECUTION CONTROL + Right-Aligned Status Pill */}
        <div className="space-y-2.5 pb-2.5 border-b border-[#23324B]">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <div className="w-7 h-7 rounded-lg bg-[#0E1626] border border-[#23324B] flex items-center justify-center text-[#38BDF8] shrink-0">
                <Crosshair className="w-3.5 h-3.5" />
              </div>
              <div className="min-w-0">
                <h3 className="text-[11px] font-bold text-[#E2E8F0] uppercase tracking-wider leading-tight whitespace-normal font-display">
                  PERPETUALS EXECUTION CONTROL
                </h3>
                <div className="flex items-center gap-1.5 text-[10px] text-[#94A3B8] font-mono truncate">
                  <Lock className="w-2.5 h-2.5 text-[#10B981] shrink-0" />
                  <span className="truncate">
                    {activeStrategyMode === 'SMC_FVG_SWEEP'
                      ? 'SMC FVG Sweep · 24H Liquidity'
                      : isMicro15
                      ? '$15 Micro · 5m EMA 9/21'
                      : isMicro25
                      ? (activeStrategyMode === 'CAMARILLA_SNAPBACK_25' ? '$25 S/R Pivot' : '$25 PA SNIPER · Pure PA')
                      : '$50 Swing · 15m MTF'}
                  </span>
                </div>
              </div>
            </div>

            <span
              data-testid="cockpit-status-pill"
              className={`px-2.5 py-1 rounded-md text-[10px] font-mono font-semibold border flex items-center gap-1.5 shrink-0 ${cockpitHeaderStatus.tone}`}
            >
              <span className={`w-1.5 h-1.5 rounded-full ${cockpitHeaderStatus.dot}`} />
              <span>{cockpitHeaderStatus.label}</span>
            </span>
          </div>

          {/* Unified Mode Bar: AUTO REGIME | $15 MICRO | $25 PA SNIPER | $50 SWING | SMC FVG SWEEP */}
          <div className="pt-0.5 flex flex-col gap-1.5 bg-[#0E1626] p-2 rounded-lg border border-[#23324B] trading-subcard">
            <SniperModeBar
              compact
              activeStrategyMode={activeStrategyMode}
              autoRegimeEnabled={Boolean(autoRegimeEnabled)}
              onSelectAutoRegime={() => void setAutoRegimeEnabled(true)}
              onSelectStrategy={(mode) => {
                void setSniperStrategyMode(mode, {
                  autoRegimeEnabled: false,
                  autoRegimeReason: `MANUAL_OVERRIDE (${mode})`,
                });
                if (mode === 'EMA_9_21_MOMENTUM_5M') {
                  if (setScalpTier) setScalpTier('TIER_15');
                  if (setExposureMode) setExposureMode('MICRO_15');
                } else if (mode === 'PA_SNIPER_25' || mode === 'CAMARILLA_SNAPBACK_25') {
                  if (setScalpTier) setScalpTier('TIER_25');
                  if (setExposureMode) setExposureMode('MICRO_25');
                } else {
                  if (setScalpTier) setScalpTier('TIER_50');
                  if (setExposureMode) setExposureMode('MICRO_50');
                }
              }}
            />

            {/* Live Auto-Routed Market Condition Badge */}
            <div className="flex items-center justify-between gap-2 px-2 py-1 rounded bg-[#141E30] border border-[#23324B] text-[9px] font-mono">
              <span
                className={`font-bold tracking-wide flex items-center gap-1.5 ${
                  autoRegimeEnabled
                    ? isMicro25
                      ? 'text-[#38BDF8]'
                      : isMicro15
                      ? 'text-[#F59E0B]'
                      : 'text-[#38BDF8]'
                    : 'text-[#94A3B8]'
                }`}
              >
                <span className={`w-1.5 h-1.5 rounded-full ${autoRegimeEnabled ? 'bg-[#10B981]' : 'bg-[#64748B]'}`} />
                <span>
                  {autoRegimeEnabled
                    ? (currentSignal.autoRoutedBadge ||
                        (isMicro25
                          ? 'AUTO-ROUTED: $25 PA SNIPER · PURE PA'
                          : isMicro15
                          ? 'AUTO-ROUTED: $15 MICRO · ADX 18–25'
                          : 'AUTO-ROUTED: $50 SWING · ADX > 25'))
                    : `MANUAL MODE: ${
                        activeStrategyMode === 'SMC_FVG_SWEEP'
                          ? 'SMC FVG SWEEP (INDEPENDENT)'
                          : isMicro25
                          ? '$25 PA SNIPER · PURE PRICE ACTION'
                          : isMicro15
                          ? '$15 MICRO · 5M EMA 9/21'
                          : '$50 SWING · 15M MTF'
                      }`}
                </span>
              </span>
              <span className="text-[#64748B] truncate max-w-[180px]" title={currentSignal.autoRegimeReason || autoRegimeLastRoutedReason}>
                {isPositionOpen ? 'LOCKED MID-TRADE' : (currentSignal.autoRegimeReason || autoRegimeLastRoutedReason || '1% Equity Risk Sizing')}
              </span>
            </div>

            {/* Compact 3-Bar AI Strategy Suitability Strip */}
            {(() => {
              const s50 = currentSignal.strategySuitabilityScores?.mtf50Score ?? (isMicro50 ? 84 : 46);
              const s25 = currentSignal.strategySuitabilityScores?.camarilla25Score ?? (isMicro25 ? 81 : 42);
              const s15 = currentSignal.strategySuitabilityScores?.ema15Score ?? (isMicro15 ? 82 : 61);
              return (
                <div
                  data-testid="ai-strategy-suitability-strip"
                  className="px-2 py-1.5 rounded bg-[#141E30] border border-[#23324B] space-y-1.5 font-mono"
                >
                  <div className="flex items-center justify-between text-[9px]">
                    <span className="text-[#94A3B8] font-bold uppercase tracking-wider">AI Suitability Matrix (≥10% Lead Switch):</span>
                    <span className="text-[#E2E8F0] font-bold tabular-nums">
                      $50 MTF: <strong className="text-[#38BDF8]">{s50}%</strong> · $25 Cam: <strong className="text-[#7DD3FC]">{s25}%</strong> · $15 EMA: <strong className="text-[#F59E0B]">{s15}%</strong>
                    </span>
                  </div>
                  <div className="grid grid-cols-3 gap-1.5">
                    <div className="space-y-0.5">
                      <div className="h-1.5 w-full rounded-full bg-[#1B283E] overflow-hidden">
                        <div className="h-full bg-[#38BDF8] transition-all duration-300" style={{ width: `${Math.min(100, Math.max(8, s50))}%` }} />
                      </div>
                    </div>
                    <div className="space-y-0.5">
                      <div className="h-1.5 w-full rounded-full bg-[#1B283E] overflow-hidden">
                        <div className="h-full bg-[#7DD3FC] transition-all duration-300" style={{ width: `${Math.min(100, Math.max(8, s25))}%` }} />
                      </div>
                    </div>
                    <div className="space-y-0.5">
                      <div className="h-1.5 w-full rounded-full bg-[#1B283E] overflow-hidden">
                        <div className="h-full bg-[#F59E0B] transition-all duration-300" style={{ width: `${Math.min(100, Math.max(8, s15))}%` }} />
                      </div>
                    </div>
                  </div>
                </div>
              );
            })()}

            {/* Unified Net Profit Target Profile & Extended Runner Control */}
            <div
              data-testid="strategy-net-target-panel"
              className="px-2 py-1.5 rounded bg-[#141E30] border border-[#23324B] space-y-1.5 font-mono"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 text-[9.5px]">
                <div className="flex items-center gap-1.5">
                  <Target className="w-3 h-3 text-[#10B981] shrink-0" />
                  <span className="text-[#94A3B8] font-bold uppercase">
                    {activeStrategyMode === 'SMC_FVG_SWEEP'
                      ? 'FVG Net Target (Independent):'
                      : 'Net Profit Objective:'}
                  </span>
                  <span className="text-[#10B981] font-extrabold tabular-nums">
                    ${activeStrategyTargetUsd.toFixed(2)} NET
                  </span>
                </div>

                {activeStrategyMode === 'SMC_FVG_SWEEP' ? (
                  <div className="flex items-center gap-1" data-testid="fvg-target-selector">
                    {([15, 25, 50] as const).map((preset) => {
                      const selected = Math.abs((strategyTargets?.fvgSweepUsd ?? 25) - preset) < 0.01;
                      return (
                        <button
                          key={preset}
                          type="button"
                          onClick={() => void setStrategyTargets({ fvgSweepUsd: preset })}
                          className={`px-2 py-0.5 rounded text-[9.5px] font-bold border transition cursor-pointer ${
                            selected
                              ? 'bg-[#10B981] border-[#10B981] text-[#022C22]'
                              : 'bg-[#0E1626] border-[#23324B] text-[#94A3B8] hover:text-[#E2E8F0]'
                          }`}
                        >
                          ${preset}
                        </button>
                      );
                    })}
                  </div>
                ) : (
                  <div className="flex items-center gap-1">
                    <span className="text-[#64748B] text-[9px]">Goal $</span>
                    <input
                      type="number"
                      min={5}
                      max={1000}
                      step={5}
                      aria-label="Configurable strategy net profit target USD"
                      value={activeStrategyTargetUsd}
                      onChange={(e) => {
                        const val = Number(e.target.value);
                        if (!Number.isFinite(val) || val < 5 || val > 1000) return;
                        if (isMicro15) void setStrategyTargets({ micro15Usd: val });
                        else if (isMicro25) void setStrategyTargets({ snapback25Usd: val });
                        else void setStrategyTargets({ swing50Usd: val });
                      }}
                      className="w-14 bg-[#0E1626] border border-[#23324B] rounded px-1.5 py-0.5 text-[10px] text-[#E2E8F0] font-bold text-right tabular-nums focus:outline-none focus:border-[#38BDF8]"
                    />
                  </div>
                )}
              </div>

              <div className="flex items-center justify-between gap-2 pt-1 border-t border-[#23324B]/80 text-[9px]">
                <span className="text-[#94A3B8]">
                  STEP 04 Action:{' '}
                  <strong className={(strategyTargets?.extendedRunnerEnabled ?? true) ? 'text-[#38BDF8]' : 'text-[#E2E8F0]'}>
                    {(strategyTargets?.extendedRunnerEnabled ?? true)
                      ? 'Lock 100% Floor + Activate RUNNER'
                      : '100% Full Target Exit (Runner OFF)'}
                  </strong>
                </span>
                <button
                  type="button"
                  onClick={() =>
                    void setStrategyTargets({
                      extendedRunnerEnabled: !(strategyTargets?.extendedRunnerEnabled ?? true),
                    })
                  }
                  className={`px-2 py-0.5 rounded border text-[9px] font-bold transition cursor-pointer ${
                    (strategyTargets?.extendedRunnerEnabled ?? true)
                      ? 'bg-[#38BDF8]/15 border-[#38BDF8] text-[#38BDF8]'
                      : 'bg-[#0E1626] border-[#23324B] text-[#94A3B8] hover:text-[#E2E8F0]'
                  }`}
                >
                  {(strategyTargets?.extendedRunnerEnabled ?? true) ? 'RUNNER: ON' : 'RUNNER: OFF'}
                </button>
              </div>
            </div>

            {/* SMC FVG SWEEP Institutional Telemetry Strip */}
            {activeStrategyMode === 'SMC_FVG_SWEEP' && (
              <div
                data-testid="smc-fvg-telemetry-strip"
                className="px-2 py-1.5 rounded bg-[#141E30] border border-[#23324B] space-y-1 font-mono text-[9.5px]"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[#38BDF8] font-bold uppercase tracking-wider">
                    SMC FVG Sweep · 50% CE Institutional Telemetry
                  </span>
                  <span className="text-[#E2E8F0] font-bold">
                    {currentSignal.fvgIntelligence?.qualityGrade
                      ? `Grade ${currentSignal.fvgIntelligence.qualityGrade} (${currentSignal.fvgIntelligence.qualityScore}/100)`
                      : 'Event-Driven Scan'}
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-x-3 gap-y-0.5 text-[9px] text-[#94A3B8] tabular-nums">
                  <span>
                    50% CE Limit:{' '}
                    <strong className="text-[#E2E8F0]">
                      ${fmt(currentSignal.fvgCePrice || currentSignal.fvgZone?.ceMidpoint || displayEntry)}
                    </strong>
                  </span>
                  <span>
                    FVG Zone:{' '}
                    <strong className="text-[#E2E8F0]">
                      {currentSignal.fvgZone
                        ? `$${fmt(currentSignal.fvgZone.bottom)}–$${fmt(currentSignal.fvgZone.top)}`
                        : 'Pending FVG'}
                    </strong>
                  </span>
                  <span>
                    24H Sweep Ref:{' '}
                    <strong className="text-[#E2E8F0]">
                      {currentSignal.liquiditySweepRef
                        ? `${fmt(currentSignal.liquiditySweepRef.low)} / ${fmt(currentSignal.liquiditySweepRef.high)}`
                        : 'Prev UTC Day H/L'}
                    </strong>
                  </span>
                  <span>
                    Zone / Disp:{' '}
                    <strong className="text-[#10B981]">
                      {currentSignal.fvgIntelligence?.zoneType || 'EQUILIBRIUM'} ·{' '}
                      {currentSignal.fvgIntelligence?.displacementScore ?? currentSignal.displacementScore ?? 0}
                      {currentSignal.fvgIntelligence?.eqhEqlDetected ? ' · EQH/EQL' : ''}
                    </strong>
                  </span>
                </div>
              </div>
            )}
          </div>

          {/* CPR Regime Conduit Status (Bypassed for $15 Micro & $25 Trend & S/R Pivot Tier) */}
          <div className="pt-0.5 flex items-center justify-between bg-[#0E1626] px-2.5 py-1.5 rounded-lg border border-[#23324B] text-[10px]">
            <span className="text-[#94A3B8] font-semibold flex items-center gap-1.5">
              <span className={`w-1.5 h-1.5 rounded-full ${isMicro15 ? 'bg-[#10B981]' : isMicro25 ? 'bg-[#F59E0B]' : 'bg-[#38BDF8]'}`} />
              <span>Conduit Status:</span>
            </span>
            <span className={`font-mono font-bold px-2 py-0.5 rounded text-[9.5px] border ${
              isMicro15
                ? 'bg-[#0E1626] border-[#23324B] text-[#10B981]'
                : isMicro25
                ? 'bg-[#0E1626] border-[#23324B] text-[#F59E0B]'
                : 'bg-[#1B283E] border-[#23324B] text-[#38BDF8]'
            }`}>
              {isMicro15
                ? 'CPR REGIME: NARROW CPR BREAKOUT ($15 TARGET)'
                : isMicro25
                ? (activeStrategyMode === 'CAMARILLA_SNAPBACK_25'
                    ? (currentSignal.camarillaSnapback?.statusLabel || '$25 S/R PIVOT · ARCHIVED')
                    : (currentSignal.paSniper?.summaryText || `$25 PA SNIPER: ${currentSignal.paSniper?.regime || 'PURE PRICE ACTION'}`))
                : (currentSignal.riskChecks?.cprStatus || 'AVERAGE CPR (BREAKOUT ARMED)')}
            </span>
          </div>

          {/* Authoritative Backend Final Execution Authorization Diagnostics */}
          {backendFinalAuth && (
            <div
              data-testid="final-execution-auth-panel"
              className={`px-2.5 py-2 rounded-lg border font-mono text-[9.5px] space-y-1.5 ${
                backendFinalAuth.finalAuthorization === 'READY_TO_EXECUTE'
                  ? 'bg-[#0A1D17] border-[#10B981]/50'
                  : backendFinalAuth.finalAuthorization === 'EXECUTION_FAILED'
                  ? 'bg-[#251014] border-[#EF4444]/50'
                  : 'bg-[#141E30] border-[#F59E0B]/40'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-[#94A3B8] font-bold uppercase tracking-wider">
                  Final Execution Check ({backendFinalAuth.mode})
                </span>
                <span
                  data-testid="final-execution-verdict"
                  className={`font-extrabold ${
                    backendFinalAuth.finalAuthorization === 'READY_TO_EXECUTE'
                      ? 'text-[#10B981]'
                      : backendFinalAuth.finalAuthorization === 'EXECUTION_FAILED'
                      ? 'text-[#F87171]'
                      : 'text-[#FBBF24]'
                  }`}
                >
                  FINAL STATUS: {backendFinalAuth.finalAuthorization.replace(/_/g, ' ')}
                </span>
              </div>

              <div className="grid grid-cols-2 gap-x-3 gap-y-0.5 text-[9px]">
                {(
                  [
                    ['Strategy Confirmation', backendFinalAuth.checks.strategyConfirmation],
                    ['Trading Intelligence', backendFinalAuth.checks.tradingIntelligence],
                    ['Risk Validation', backendFinalAuth.checks.riskValidation],
                    ['Daily Guard', backendFinalAuth.checks.dailyGuard],
                    ['Auto Mode', backendFinalAuth.checks.autoMode === 'PASSED' ? 'ENABLED' : backendFinalAuth.checks.autoMode],
                    ['Position Check', backendFinalAuth.checks.positionCheck],
                    ['Execution Readiness', backendFinalAuth.checks.executionReadiness],
                  ] as Array<[string, FinalExecutionCheckStatus | 'ENABLED']>
                ).map(([label, status]) => (
                  <div key={label} className="flex items-center justify-between gap-1">
                    <span className="text-[#94A3B8] truncate">{label}:</span>
                    <span
                      className={`font-bold shrink-0 ${
                        status === 'PASSED' || status === 'ENABLED'
                          ? 'text-[#10B981]'
                          : status === 'FAILED'
                          ? 'text-[#F87171]'
                          : status === 'WAITING'
                          ? 'text-[#38BDF8]'
                          : 'text-[#FBBF24]'
                      }`}
                    >
                      {status}
                    </span>
                  </div>
                ))}
              </div>

              {backendFinalAuth.finalAuthorization !== 'READY_TO_EXECUTE' && (
                <div className="pt-1 border-t border-[#23324B] text-[9px] text-[#E2E8F0] space-y-0.5">
                  <div className="flex flex-wrap items-center justify-between gap-1">
                    <span className="text-[#FBBF24] font-bold">
                      {backendFinalAuth.blockingStage} · {backendFinalAuth.reasonCode}
                    </span>
                    {backendFinalAuth.counterOrLimit && (
                      <span className="text-[#94A3B8] tabular-nums">
                        {backendFinalAuth.counterOrLimit.label}: {backendFinalAuth.counterOrLimit.current}/{backendFinalAuth.counterOrLimit.limit}
                      </span>
                    )}
                  </div>
                  <div className="text-[#CBD5E1] leading-snug">{backendFinalAuth.reason}</div>
                </div>
              )}
            </div>
          )}

          {/* Gate #8 Directional Confluence Badge & Counter-Trend Override Control */}
          <div className="pt-0.5 flex flex-col gap-1.5 bg-[#0E1626] px-2.5 py-2 rounded-lg border border-[#23324B] text-[10px]">
            <div className="flex flex-wrap items-center justify-between gap-1.5">
              <span
                className={`font-mono font-bold px-2 py-0.5 rounded text-[9.5px] border inline-flex items-center gap-1.5 ${
                  isGate8Passed
                    ? 'bg-[#0E1626] border-[#23324B] text-[#10B981]'
                    : 'bg-[#0E1626] border-[#23324B] text-[#F87171]'
                }`}
                title={gate8Reason}
                data-testid="gate8-ai-bias-badge"
              >
                {isGate8Passed ? (
                  <ShieldCheck className="w-3 h-3 text-[#10B981] shrink-0" />
                ) : (
                  <ShieldAlert className="w-3 h-3 text-[#F87171] shrink-0" />
                )}
                <span>{gate8StatusLabel}</span>
              </span>

              <label
                className="inline-flex items-center gap-1.5 text-[9.5px] font-semibold text-[#E2E8F0] select-none cursor-pointer shrink-0"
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
                <span className="text-[#94A3B8]">Override</span>
                <div
                  className={`w-6 h-3.5 rounded-full relative transition-colors ${
                    allowCounterTrendScalps ? 'bg-[#F59E0B]' : 'bg-[#23324B]'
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
            {!isGate8Passed && (
              <div className="text-[9.5px] text-[#F87171] leading-snug">
                {gate8Reason}
              </div>
            )}
          </div>

          {/* Toggle Switch: [Bypass HTF / VWAP Guard (Paper)] */}
          <div className="pt-0.5 flex items-center justify-between bg-[#0E1626] p-2 rounded-lg border border-[#23324B]">
            <span className="text-[10px] text-[#E2E8F0] font-bold flex items-center gap-1.5">
              <Sliders className="w-3 h-3 text-[#38BDF8]" />
              <span>Bypass HTF / VWAP Guard (Paper)</span>
            </span>

            <label
              className={`inline-flex items-center gap-1.5 text-[10px] font-bold select-none cursor-pointer ${
                !isPaper ? 'opacity-40 cursor-not-allowed' : ''
              }`}
            >
              <input
                type="checkbox"
                checked={isBypassActive}
                disabled={!isPaper}
                onChange={(e) => handleToggleBypass(e.target.checked)}
                className="sr-only"
              />
              <div
                className={`w-6 h-3.5 rounded-full relative transition-colors ${
                  isBypassActive ? 'bg-[#F59E0B]' : 'bg-[#23324B]'
                }`}
              >
                <div
                  className={`w-2.5 h-2.5 rounded-full bg-[#E2E8F0] absolute top-0.5 transition-transform ${
                    isBypassActive ? 'translate-x-3' : 'translate-x-0.5'
                  }`}
                />
              </div>
              <span className={`font-mono text-[9px] ${isBypassActive ? 'text-[#F59E0B] font-bold' : 'text-[#64748B]'}`}>
                {isBypassActive ? 'ON' : 'OFF'}
              </span>
            </label>
          </div>

          {/* Execution Speed Toggle & Armed State Bar */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-0.5">
            <div className="flex items-center justify-between bg-[#0E1626] p-2 rounded-lg border border-[#23324B]">
              <span className="text-[10px] text-[#94A3B8] font-medium flex items-center gap-1">
                <Clock className="w-3 h-3 text-[#38BDF8]" />
                <span>Speed Mode:</span>
              </span>

              {setExecutionTriggerMode && (
                <button
                  type="button"
                  onClick={() => setExecutionTriggerMode(executionTriggerMode === 'IMMEDIATE_TOUCH' ? 'CANDLE_CLOSE' : 'IMMEDIATE_TOUCH')}
                  className={`px-2 py-0.5 rounded text-[9.5px] font-bold border transition flex items-center gap-1 cursor-pointer select-none active:scale-95 ${
                    executionTriggerMode === 'IMMEDIATE_TOUCH'
                      ? 'bg-[#0E1626] border-[#23324B] text-[#F59E0B]'
                      : 'bg-[#1B283E] border-[#23324B] text-[#38BDF8]'
                  }`}
                  title="Toggle between Immediate Touch (disarms anti-wick lock) and 5m Close Guard"
                >
                  <Zap className="w-2.5 h-2.5" />
                  <span>{executionTriggerMode === 'IMMEDIATE_TOUCH' ? 'Immediate Touch' : '5m Close Guard'}</span>
                </button>
              )}
            </div>

            <div className="flex flex-col gap-1.5 bg-[#0E1626] p-2 rounded-lg border border-[#23324B]">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[10px] text-[#94A3B8] font-medium flex items-center gap-1">
                  <Shield className="w-3 h-3 text-[#38BDF8]" />
                  <span>Protections:</span>
                </span>

                <div className="flex items-center gap-1.5 flex-wrap justify-end">

                  <button
                    type="button"
                    onClick={() => toggleAuto('autoHedgeShieldArmed', !autoHedgeShieldArmed)}
                    className={`px-2 py-0.5 rounded text-[9.5px] font-bold border transition flex items-center gap-1 cursor-pointer select-none active:scale-95 ${
                      autoHedgeShieldArmed
                        ? 'bg-[#1B283E] border-[#23324B] text-[#38BDF8]'
                        : 'bg-[#141E30] border-[#23324B] text-[#94A3B8]'
                    }`}
                    title={`Auto-Hedge Shield (Triggers at ${autoHedgeTriggerR.toFixed(2)}R adverse move; bypasses entry gates with zero-margin reduce-only fallback)`}
                  >
                    <Shield className="w-2.5 h-2.5 text-[#38BDF8]" />
                    <span>Auto-Hedge: {autoHedgeShieldArmed ? 'ARMED' : 'OFF'}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => toggleAuto('sl70OptionRescueArmed', !sl70OptionRescueArmed)}
                    className={`px-2 py-0.5 rounded text-[9.5px] font-bold border transition flex items-center gap-1 cursor-pointer select-none active:scale-95 ${
                      sl70OptionRescueArmed
                        ? 'bg-[#0E1626] border-[#23324B] text-[#F59E0B]'
                        : 'bg-[#141E30] border-[#23324B] text-[#94A3B8]'
                    }`}
                    title="70% SL Option Rescue (BTCUSD & ETHUSD only · Sells 1:1 0.40–0.50Δ Call/Put >= 2 DTE at 0.70R drawdown · Hard 1.0R SL intact + linked reduce_only exit)"
                  >
                    <ShieldCheck className="w-2.5 h-2.5 text-[#F59E0B]" />
                    <span>70% SL Rescue: {sl70OptionRescueArmed ? 'ARMED' : 'OFF'}</span>
                  </button>
                </div>
              </div>
              {autoPilotSubStatus && (
                <div
                  className={`px-2 py-0.5 rounded text-[9px] font-mono font-bold border text-center tracking-wide ${
                    autoPilotSubStatus === 'ARMED · MANAGING OPEN LEG'
                      ? 'bg-[#1B283E] border-[#23324B] text-[#38BDF8]'
                      : autoPilotSubStatus === 'ARMED · WAITING FOR GATE'
                      ? 'bg-[#0E1626] border-[#23324B] text-[#F59E0B]'
                      : 'bg-[#0E1626] border-[#23324B] text-[#10B981]'
                  }`}
                >
                  {autoPilotSubStatus}
                </div>
              )}
              {activePairServerDiagnostic && (
                <div
                  className="px-2 py-1 rounded bg-[#141E30] border border-[#23324B] text-[9.5px] font-mono tabular-nums flex items-center justify-between gap-2"
                  title={activePairServerDiagnostic.reason}
                >
                  <span className="truncate text-slate-300">
                    <span className="text-slate-500">{cleanPair} Blocker:</span>{' '}
                    <span
                      className={
                        activePairServerDiagnostic.state === 'EXECUTING' || activePairServerDiagnostic.state === 'READY'
                          ? 'text-[#10B981] font-semibold'
                          : activePairServerDiagnostic.state === 'SKIPPED'
                          ? 'text-[#F87171] font-semibold'
                          : 'text-[#F59E0B] font-semibold'
                      }
                    >
                      {activePairServerDiagnostic.primaryBlocker || activePairServerDiagnostic.label}
                    </span>
                  </span>
                  {activePairServerDiagnostic.nextCandleCloseUtc && (
                    <span className="shrink-0 text-slate-500">
                      5M {activePairServerDiagnostic.nextCandleCloseUtc}
                    </span>
                  )}
                </div>
              )}
              {autoHedgeShieldArmed && (
                <div className="flex items-center justify-between px-2 py-1 rounded bg-[#141E30] border border-[#23324B] text-[9.5px] font-mono tabular-nums text-[#E2E8F0]">
                  <div className="flex items-center gap-1 truncate">
                    <span className="text-[#94A3B8]">Hedge:</span>
                    <span className={hedgeTelemetry.isFiring || hedgeTelemetry.status.includes('HEDGED') ? 'text-[#F59E0B] font-bold' : 'text-[#38BDF8] font-semibold'}>
                      Current: {hedgeTelemetry.currentR >= 0 ? '+' : ''}{hedgeTelemetry.currentR.toFixed(2)}R / Trigger: {autoHedgeTriggerR.toFixed(2)}R{hedgeTelemetry.isFiring ? ' → FIRING' : ''}
                    </span>
                  </div>
                  <div className="shrink-0 text-[#94A3B8] ml-1.5">
                    @ <span className="text-[#E2E8F0] font-bold">{hedgeTelemetry.triggerPrice > 0 ? `$${hedgeTelemetry.triggerPrice.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : 'Standby'}</span>
                  </div>
                </div>
              )}
              {(sl70OptionRescueArmed || sl70RescueTelemetry.activePair) && (
                <div
                  className={`px-2 py-1 rounded border text-[9.5px] font-mono tabular-nums ${
                    sl70RescueTelemetry.activePair
                      ? 'bg-[#0E1626] border-[#23324B] text-[#F59E0B]'
                      : 'bg-[#141E30] border-[#23324B] text-[#E2E8F0]'
                  }`}
                >
                  {sl70RescueTelemetry.activePair ? (
                    <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5">
                      <span className="font-bold text-[#F59E0B]">
                        {sl70RescueTelemetry.rescueLabel.toUpperCase()} ACTIVE · {sl70RescueTelemetry.activePair.contracts}x {sl70RescueTelemetry.activePair.optionSymbol}
                      </span>
                      <span className="font-extrabold text-[#10B981]">
                        Adj BE: ${sl70RescueTelemetry.activePair.adjustedBreakevenPrice.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                        {' '}({sl70RescueTelemetry.activePair.perpSide === 'LONG' ? '-' : '+'}${sl70RescueTelemetry.activePair.netOptionPremium.toFixed(2)} net prem)
                      </span>
                    </div>
                  ) : !sl70RescueTelemetry.isEligible ? (
                    <div className="flex items-center justify-between gap-2 text-[#94A3B8]">
                      <span>70% SL Option Rescue: <strong className="text-[#F59E0B]">BTCUSD &amp; ETHUSD Only</strong></span>
                      <span className="text-[#64748B]">{cleanPair} Skipped</span>
                    </div>
                  ) : (
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate">
                        <span className="text-[#F59E0B] font-bold">70% SL Rescue</span>
                        {' '}({sl70RescueTelemetry.rescueLabel || 'Call/Put'} 0.40–0.50Δ &ge;2DTE · Hard 1R SL Intact)
                      </span>
                      <span className="shrink-0 text-[#E2E8F0] font-bold">
                        {sl70RescueTelemetry.triggerPrice70R > 0
                          ? `@ $${sl70RescueTelemetry.triggerPrice70R.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
                          : 'Standby'}
                      </span>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Session Profit Goal Widget */}
        <div className="p-3 bg-[#0E1626] border border-[#23324B] rounded-lg font-mono space-y-2">
          <div className="flex items-center justify-between text-[11px]">
            <span className="font-bold text-[#E2E8F0] uppercase tracking-wider flex items-center gap-1.5">
              <DollarSign className="w-3.5 h-3.5 text-[#10B981]" />
              {isMicro15
                ? '[$15 Target · 5m EMA 9/21 Cross] · +$15.00/30M'
                : isMicro25
                ? '[$25 Target · $25 PA SNIPER] · +$25.00/30M'
                : '[$50 Target · 15m MTF Pullback] · +$50.00/30M'}
            </span>
            <span className="text-[10px] text-[#38BDF8] font-semibold flex items-center gap-1 bg-[#141E30] px-2 py-0.5 rounded border border-[#23324B]">
              <Clock className="w-3 h-3 text-[#38BDF8]" />
              <span>{cycleWindowRemaining || '30m 00s'}</span>
            </span>
          </div>

          {/* Progress Bar */}
          {(() => {
            const goalUsd = isMicro15 ? 15.00 : isMicro25 ? 25.00 : 50.00;
            const goalInr = isMicro15 ? 1275 : isMicro25 ? 2125 : 4250;
            const currentUsd = cycleRealizedPnL || 0;
            const currentInr = Math.round(currentUsd * 85);
            const pct = Math.min(100, Math.max(0, Math.round((currentUsd / goalUsd) * 100)));
            return (
              <div className="space-y-1">
                <div className="flex items-center justify-between text-[10px] font-bold">
                  <span className="text-[#E2E8F0]">
                    ${currentUsd.toFixed(2)} / ${goalUsd.toFixed(2)} (₹{currentInr.toLocaleString()} / ₹{goalInr.toLocaleString()})
                  </span>
                  <span className={harvestTargetHit ? 'text-[#10B981] font-extrabold' : 'text-[#38BDF8]'}>
                    {pct}%
                  </span>
                </div>
                <div className="w-full h-2 bg-[#060B14] rounded-full overflow-hidden border border-[#23324B] p-0.5">
                  <div
                    className={`h-full rounded-full transition-all duration-500 ${
                      harvestTargetHit
                        ? 'bg-[#10B981]'
                        : 'bg-[#38BDF8]'
                    }`}
                    style={{ width: `${pct}%` }}
                  />
                </div>
              </div>
            );
          })()}

          {/* Status Badges */}
          {harvestTargetHit ? (
            <div className="px-2.5 py-1 rounded bg-[#1B283E] border border-[#23324B] text-[#10B981] text-[10px] font-bold uppercase tracking-wider flex items-center justify-between">
              <span className="inline-flex items-center gap-1.5">
                <Award className="w-3.5 h-3.5 text-[#10B981] shrink-0" />
                <span>SESSION TARGET SECURED</span>
              </span>
              {onResetCycleTarget && (
                <button
                  type="button"
                  onClick={onResetCycleTarget}
                  className="text-[9px] underline hover:text-white cursor-pointer ml-2"
                >
                  RESET
                </button>
              )}
            </div>
          ) : parseInt(cycleWindowRemaining?.split('m')[0] || '30') < 2 ? (
            <div className="px-2.5 py-1 rounded bg-[#1B283E] border border-[#23324B] text-[#F59E0B] text-[10px] font-bold uppercase tracking-wider flex items-center gap-1.5">
              <span className="w-1.5 h-1.5 rounded-full bg-[#F59E0B]" />
              <span>PRE-OPENING ANALYSIS</span>
            </div>
          ) : isTransitionWindow ? (
            <div className="px-2.5 py-1 rounded bg-[#1B283E] border border-[#23324B] text-[#F59E0B] text-[10px] font-bold uppercase tracking-wider flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5">
                <span className="w-1.5 h-1.5 rounded-full bg-[#F59E0B]" />
                <span>ROLLING TO NEXT CANDLE</span>
              </span>
              {setHarvestWindowPauseEnabled && (
                <button
                  type="button"
                  onClick={() => setHarvestWindowPauseEnabled(false)}
                  className="text-[9px] px-1.5 py-0.5 rounded bg-[#0E1626] border border-[#F59E0B]/40 text-[#F59E0B] hover:text-white cursor-pointer"
                >
                  30M PAUSE: ON
                </button>
              )}
            </div>
          ) : (
            <div 
              className="px-2.5 py-1 rounded bg-[#1B283E] border border-[#23324B] text-[#38BDF8] text-[10px] font-bold uppercase tracking-wider flex items-center justify-between gap-2 cursor-help"
              title={`Cycle resets in ${cycleWindowRemaining || '0m 00s'}${isHarvestWindowClockActive ? ' · :23/:53 transition clock active' : ''}`}
            >
              <span className="inline-flex items-center gap-1.5">
                <span className="w-1.5 h-1.5 rounded-full bg-[#38BDF8]" />
                <span>ACTIVE 30M CANDLE</span>
              </span>
              {setHarvestWindowPauseEnabled && (
                <button
                  type="button"
                  onClick={() => setHarvestWindowPauseEnabled(!harvestWindowPauseEnabled)}
                  title="Optional 30m Harvest Transition Pause (:23–:29 / :53–:59 UTC). Default OFF."
                  className="text-[9px] px-1.5 py-0.5 rounded bg-[#0E1626] border border-[#23324B] text-[#94A3B8] hover:text-white cursor-pointer"
                >
                  30M PAUSE: {harvestWindowPauseEnabled ? 'ON' : 'OFF'}
                </button>
              )}
            </div>
          )}
        </div>

        {/* Circuit Breaker Warning Banner */}
        {(circuitBreakerTripped || globalKillSwitchActive || globalCircuitBreakerTripped || killSwitchActive || (consecutiveStopsCount && consecutiveStopsCount >= 3) || (dailyLossPercent !== undefined && dailyLossPercent >= 1.5)) && (
          <div className="p-3 bg-[#0E1626] border border-[#23324B] rounded-lg text-xs font-mono text-[#F87171] my-2 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <span className="p-1 rounded-md bg-[#1B283E] text-[#F87171] border border-[#23324B] shrink-0">
                <AlertTriangle className="w-4 h-4 text-[#F87171] shrink-0" />
              </span>
              <div>
                <strong className="text-[#E2E8F0] uppercase font-bold text-xs flex items-center gap-2">
                  <span>CIRCUIT BREAKER: AUTO-PILOT HALTED</span>
                  <span className="badge-delta badge-delta-danger font-mono-numbers">LOCKED</span>
                </strong>
                <span className="text-[11px] text-[#F87171] block font-mono-numbers mt-0.5">
                  {circuitBreakerReason || globalCircuitBreakerReason ||
                    (consecutiveStopsCount >= 3
                      ? `Auto-pilot halted after 3 consecutive stops (${consecutiveStopsCount}/3) to preserve capital.`
                      : `Daily loss limit reached (${(dailyLossPercent || 0).toFixed(2)}% >= 1.5% max risk).`)}
                </span>
                <div className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded bg-[#060B14] border border-[#23324B] text-[10px] font-mono-numbers text-[#F59E0B] mt-1.5">
                  <Clock className="w-3 h-3 text-[#F59E0B] shrink-0" />
                  <span>{normalisationCountdownLabel}</span>
                </div>
              </div>
            </div>

            <div className="flex items-center gap-2 font-mono-numbers shrink-0 w-full sm:w-auto justify-end">
              <button
                type="button"
                onClick={async () => {
                  await deactivateAndResetKillSwitch();
                  onResetCircuitBreaker?.();
                }}
                className="px-2.5 py-1 rounded bg-[#1B283E] hover:bg-[#5B2204] text-[#F59E0B] border border-[#23324B] text-[10px] font-bold uppercase transition-all active:scale-95 cursor-pointer"
              >
                Reset Now
              </button>
              <button
                type="button"
                onClick={async () => {
                  await deactivateAndResetKillSwitch();
                  onResetCircuitBreaker?.();
                }}
                className="px-3 py-1.5 rounded-md bg-[#10B981] hover:bg-[#34D399] active:scale-95 text-[#022C22] font-extrabold text-[11px] uppercase tracking-wider border-0 shadow-none flex items-center gap-1.5 transition-all cursor-pointer"
              >
                <Unlock className="w-3.5 h-3.5 text-[#022C22] shrink-0" />
                <span>Deactivate &amp; Reset Kill Switch</span>
              </button>
            </div>
          </div>
        )}

        {/* Post-SL (30m Per-Pair) & Post-TP (15m) Cooldown Banner */}
        {(() => {
          const pairSlTs = Number(postSlCooldownByPair?.[cleanPair] || 0);
          const pairCooldownSec =
            pairSlTs > 0 ? Math.max(0, Math.ceil((30 * 60 * 1000 - (Date.now() - pairSlTs)) / 1000)) : 0;
          const postSlSec = Math.max(
            pairCooldownSec,
            currentSignal?.riskChecks?.postSlCooldownRemainingSec || 0,
            postSlCooldownUntilMs && postSlCooldownUntilMs > Date.now()
              ? Math.ceil((postSlCooldownUntilMs - Date.now()) / 1000)
              : 0
          );
          const postTpSec = currentSignal?.riskChecks?.postTpCooldownRemainingSec || 0;
          const slBarsRem = currentSignal?.postSlCooldownBarsRemaining || 0;
          if (postSlSec <= 0 && postTpSec <= 0 && slBarsRem <= 0) return null;

          const isSlCooldown = postSlSec > 0 || slBarsRem > 0;
          const remSec = isSlCooldown ? postSlSec : postTpSec;
          const remMins = Math.max(1, Math.ceil(remSec / 60));
          const mins = Math.floor(remSec / 60);
          const secs = remSec % 60;
          const timeStr = remSec > 0 ? `${mins}m ${String(secs).padStart(2, '0')}s` : `${slBarsRem} bars`;
          const sl24hCount = currentSignal?.riskChecks?.sl24hCount ?? consecutiveStopsCount ?? 0;

          return (
            <div className="p-2.5 bg-[#0E1626] border border-[#23324B] rounded-lg text-xs font-mono text-[#F59E0B] my-1 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Clock className="w-4 h-4 text-[#F59E0B] shrink-0 animate-spin" />
                <div>
                  <strong className="text-[#F59E0B] uppercase font-bold text-[11px] block">
                    {isSlCooldown
                      ? `30M POST-SL COOLDOWN (${cleanPair}) · Cooldown: ${remMins}m remaining (24H SLs: ${sl24hCount}/3)`
                      : `15M POST-TP COOLDOWN · ${timeStr}`}
                  </strong>
                  <span className="text-[10px] text-[#F59E0B]/85 block">
                    {currentSignal?.riskChecks?.cooldownReason ||
                      (isSlCooldown
                        ? `Enforcing 30-minute per-pair cooldown on ${cleanPair} after SL Hit (${timeStr} left) to prevent revenge re-entry.`
                        : 'Enforcing 15-minute cooldown (3 x 5m candles) after TP exit before next Auto-Pilot entry.')}
                  </span>
                </div>
              </div>
              {onResetCircuitBreaker && (
                <button
                  type="button"
                  onClick={onResetCircuitBreaker}
                  className="px-2 py-0.5 rounded bg-[#F59E0B] hover:bg-[#FBBF24] text-[#060B14] font-bold text-[10px] uppercase cursor-pointer shrink-0"
                >
                  Skip Cooldown
                </button>
              )}
            </div>
          );
        })()}

        {/* Dynamic Trend Cooldown / EMA Realignment Banner */}
        {isEmaAlignmentPending && (
          <div className="p-3 bg-[#0E1626] border border-[#23324B] rounded-lg text-xs font-mono text-[#F59E0B] my-1 space-y-2">
            <div className="flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-[#F59E0B] shrink-0" />
              <strong className="text-[#E2E8F0] uppercase font-bold text-[11px]">DYNAMIC TREND COOLDOWN · 9/20 EMA REALIGNMENT</strong>
            </div>
            <div className="text-[10px] text-[#F59E0B]/85 space-y-1">
              <div>EMA 9: ${fmt(currentSignal.ema9)} | EMA 21: ${fmt(currentSignal.ema21)} | Spread: ${fmt(Math.abs((currentSignal.ema9 || 0) - (currentSignal.ema21 || 0)))}</div>
              <div className="text-[#F59E0B] font-semibold italic">Awaiting 5m 9/20 EMA Trend Alignment (Auto-Unlocks on Confirmation)</div>
            </div>
            {onResetCircuitBreaker && (
              <button
                type="button"
                onClick={onResetCircuitBreaker}
                className="w-full px-2.5 py-1.5 rounded bg-[#F59E0B] hover:bg-[#FBBF24] active:scale-95 text-[#060B14] font-extrabold text-[10px] uppercase tracking-wider transition-all cursor-pointer"
              >
                [Clear Cooldown / Force Ready]
              </button>
            )}
          </div>
        )}

        {/* Signal Direction & AI Confidence HUD */}
        <div className="space-y-2.5">
          <div className="grid grid-cols-2 gap-2 text-xs">
            <div className="p-2.5 bg-[#0E1626] rounded-lg border border-[#23324B] flex flex-col justify-between">
              <div className="flex items-center justify-between">
                <span className="text-[#94A3B8] text-[10px] uppercase tracking-wider font-semibold">
                  Directional Bias
                </span>
                <span className={`text-[9px] font-bold px-1.5 py-0.5 rounded ${getSideColorClasses(signalSide).badge}`}>
                  {isMicro ? (signalSide === 'LONG' ? '[EMA 9/21 PULLBACK LONG]' : '[EMA 9/21 REJECTION SHORT]') : (signalSide === 'LONG' ? '>= H4 / BREAK' : '<= L4 / RETEST')}
                </span>
              </div>
              <div className="flex items-center gap-1.5 mt-1">
                {isShort ? (
                  <span className={`${getSideColorClasses('SHORT').text} font-extrabold text-sm flex items-center gap-1 tracking-tight`}>
                    <TrendingDown className="w-4 h-4" /> SHORT (SELL)
                  </span>
                ) : (
                  <span className={`${getSideColorClasses('LONG').text} font-extrabold text-sm flex items-center gap-1 tracking-tight`}>
                    <TrendingUp className="w-4 h-4" /> LONG (BUY)
                  </span>
                )}
              </div>
              <span className="text-[9.5px] text-[#94A3B8] font-mono mt-0.5 block truncate">
                {isMicro && currentSignal.ema9 && currentSignal.ema21
                  ? `EMA 9: $${currentSignal.ema9.toLocaleString()} | EMA 21: $${currentSignal.ema21.toLocaleString()}`
                  : currentSignal.commandCenterCatalyst || (isShort ? 'Bearish rejection / breakdown setup' : 'Bullish momentum / breakout setup')}
              </span>
            </div>

            {/* Circular Arc AI Confidence Gauge */}
            <div className="p-2.5 bg-[#0E1626] rounded-lg border border-[#23324B] flex items-center justify-between gap-2">
              <div className="flex flex-col justify-between space-y-0.5 min-w-0">
                <div className="flex items-center gap-1">
                  <span className="text-[#94A3B8] text-[10px] uppercase tracking-wider font-semibold truncate">
                    AI Confidence
                  </span>
                  <span className="text-[8.5px] text-[#10B981] font-bold px-1 py-0.2 rounded bg-[#1B283E] border border-[#23324B] shrink-0">
                    PASS
                  </span>
                </div>
                <div className="flex items-baseline gap-1 mt-0.5">
                  <span className="text-[#10B981] font-extrabold text-sm tabular-nums">
                    {currentSignal.confidence}%
                  </span>
                  <span className="text-[9.5px] text-[#E2E8F0] font-medium truncate">
                    {currentSignal.confidenceStatus || 'High Conviction'}
                  </span>
                </div>
                <span className="text-[8.5px] text-[#94A3B8] font-mono truncate block">
                  Consensus Validated
                </span>
              </div>

              {/* SVG Circular Arc Donut */}
              <div className="relative w-11 h-11 flex items-center justify-center shrink-0">
                <svg className="w-11 h-11 -rotate-90" viewBox="0 0 44 44">
                  <defs>
                    <linearGradient id="cockpitAiDonutGrad" x1="0%" y1="0%" x2="100%" y2="100%">
                      <stop offset="0%" stopColor="#38BDF8" />
                      <stop offset="100%" stopColor="#10B981" />
                    </linearGradient>
                  </defs>
                  <circle
                    cx="22"
                    cy="22"
                    r="17"
                    stroke="#23324B"
                    strokeWidth="3.5"
                    fill="none"
                  />
                  <circle
                    cx="22"
                    cy="22"
                    r="17"
                    stroke="url(#cockpitAiDonutGrad)"
                    strokeWidth="3.5"
                    strokeDasharray={2 * Math.PI * 17}
                    strokeDashoffset={2 * Math.PI * 17 * (1 - Math.min(100, Math.max(0, currentSignal.confidence || 82)) / 100)}
                    strokeLinecap="round"
                    fill="none"
                    className="transition-all duration-700 ease-out"
                  />
                </svg>
                <span className="absolute text-[9px] font-black font-mono text-[#38BDF8] tabular-nums">
                  {currentSignal.confidence}%
                </span>
              </div>
            </div>
          </div>

          {/* ── SIZING & LEVERAGE COMMAND CARD ─────────────────────── */}
          <div className="bg-[#0E1626] border border-[#23324B] rounded-lg p-3 space-y-2.5 trading-subcard">
            {/* Top Row: Segmented Toggle AUTO RISK (1%) vs FIXED LOT (CTS) + Leverage & Maker Badges */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5 rounded-lg bg-[#060B14] border border-[#23324B] p-1">
                <button
                  type="button"
                  onClick={() => void setCapitalAllocationMode('risk_margin')}
                  className={`px-2 py-1 rounded-md text-[10px] font-semibold tracking-wide transition cursor-pointer whitespace-nowrap ${
                    !isFixedLotsMode
                      ? 'bg-[#38BDF8] border border-[#38BDF8] text-[#082F49]'
                      : 'border border-transparent text-[#94A3B8] hover:text-[#E2E8F0]'
                  }`}
                >
                  AUTO RISK ({maxRiskPerTradePct.toFixed(1)}%)
                </button>
                <button
                  type="button"
                  onClick={() => void setCapitalAllocationMode('fixed_lots')}
                  className={`px-2 py-1 rounded-md text-[10px] font-semibold tracking-wide transition cursor-pointer whitespace-nowrap ${
                    isFixedLotsMode
                      ? 'bg-[#38BDF8] border border-[#38BDF8] text-[#082F49]'
                      : 'border border-transparent text-[#94A3B8] hover:text-[#E2E8F0]'
                  }`}
                >
                  FIXED LOT (CTS)
                </button>
              </div>

              <div className="flex items-center gap-1.5 flex-wrap">
                <span
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-[#141E30] border border-[#23324B] text-[10px] font-mono font-semibold text-[#E2E8F0]"
                  title={leverageSyncLocked ? 'Leverage synced with exchange' : `Leverage capped at ${maxLeverageCap}x`}
                >
                  <Gauge className="w-3 h-3 text-[#38BDF8] shrink-0" />
                  <span>{deltaLeverage}x {marginMode === 'CROSS' ? 'Cross' : 'Iso'}</span>
                </span>
                <button
                  type="button"
                  onClick={() =>
                    void setEntryOrderType(
                      entryOrderType === 'maker_limit' ? 'market_immediate' : 'maker_limit'
                    )
                  }
                  className={`inline-flex items-center gap-1 px-2 py-1 rounded-md text-[10px] font-mono font-semibold border transition cursor-pointer ${
                    entryOrderType === 'maker_limit'
                      ? 'bg-[#0E1626] border-[#23324B] text-[#10B981]'
                      : 'bg-[#0E1626] border-[#23324B] text-[#F59E0B]'
                  }`}
                  title="Toggle Maker post_only limit entry vs Market immediate taker entry"
                >
                  <Shield className="w-3 h-3 shrink-0" />
                  <span>{entryOrderType === 'maker_limit' ? 'MAKER post_only' : 'TAKER MARKET'}</span>
                </button>
              </div>
            </div>

            {/* Middle Row: Numeric Steppers for Contract Size (cts) & Max Risk % */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {/* Contract Size (cts) */}
              <div className="bg-[#141E30] border border-[#23324B] rounded-lg px-2.5 py-2 space-y-1">
                <div className="flex items-center justify-between text-[10px]">
                  <span className="text-[#94A3B8] font-medium whitespace-nowrap">Lots</span>
                  <span className="text-[#64748B] font-mono tabular-nums">
                    {pairSpec.contractSize} {pairSpec.baseAsset} / ct
                  </span>
                </div>
                <div className="flex items-center justify-between gap-1.5">
                  <button
                    type="button"
                    aria-label="Decrease contract size"
                    onClick={() => {
                      const next = Math.max(1, displayedContractsInput - 1);
                      if (!isFixedLotsMode) void setCapitalAllocationMode('fixed_lots');
                      void setPairFixedContracts(cleanPair, next);
                    }}
                    className="stepper-btn min-h-[44px] min-w-[44px] sm:min-h-6 sm:min-w-6 w-11 h-11 sm:w-6 sm:h-6 rounded bg-[#0E1626] border border-[#23324B] hover:border-[#38BDF8] text-[#94A3B8] hover:text-[#E2E8F0] flex items-center justify-center transition cursor-pointer shrink-0"
                  >
                    <Minus className="w-3.5 h-3.5 sm:w-3 sm:h-3" />
                  </button>
                  <input
                    type="number"
                    min={1}
                    max={5000}
                    step={1}
                    value={displayedContractsInput}
                    onChange={(e) => {
                      const parsed = Math.max(1, Math.min(5000, Math.round(Number(e.target.value) || 1)));
                      if (!isFixedLotsMode) void setCapitalAllocationMode('fixed_lots');
                      void setPairFixedContracts(cleanPair, parsed);
                    }}
                    className="w-full bg-transparent text-center font-mono text-xs font-bold text-[#E2E8F0] tabular-nums focus:outline-none min-h-[44px] sm:min-h-0"
                  />
                  <button
                    type="button"
                    aria-label="Increase contract size"
                    onClick={() => {
                      const next = Math.min(5000, displayedContractsInput + 1);
                      if (!isFixedLotsMode) void setCapitalAllocationMode('fixed_lots');
                      void setPairFixedContracts(cleanPair, next);
                    }}
                    className="stepper-btn min-h-[44px] min-w-[44px] sm:min-h-6 sm:min-w-6 w-11 h-11 sm:w-6 sm:h-6 rounded bg-[#0E1626] border border-[#23324B] hover:border-[#38BDF8] text-[#94A3B8] hover:text-[#E2E8F0] flex items-center justify-center transition cursor-pointer shrink-0"
                  >
                    <Plus className="w-3.5 h-3.5 sm:w-3 sm:h-3" />
                  </button>
                </div>
              </div>

              {/* Max Risk % */}
              <div className="bg-[#141E30] border border-[#23324B] rounded-lg px-2.5 py-2 space-y-1">
                <div className="flex items-center justify-between text-[10px]">
                  <span className="text-[#94A3B8] font-medium whitespace-nowrap">Risk %</span>
                  <span className="text-[#64748B] font-mono tabular-nums">
                    {effectiveLotSize} {pairSpec.baseAsset}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-1.5">
                  <button
                    type="button"
                    aria-label="Decrease max risk percent"
                    onClick={() => {
                      const next = Math.max(0.25, +(maxRiskPerTradePct - 0.25).toFixed(2));
                      void setMaxRiskPerTradePct(next);
                    }}
                    className="stepper-btn min-h-[44px] min-w-[44px] sm:min-h-6 sm:min-w-6 w-11 h-11 sm:w-6 sm:h-6 rounded bg-[#0E1626] border border-[#23324B] hover:border-[#38BDF8] text-[#94A3B8] hover:text-[#E2E8F0] flex items-center justify-center transition cursor-pointer shrink-0"
                  >
                    <Minus className="w-3.5 h-3.5 sm:w-3 sm:h-3" />
                  </button>
                  <div className="flex-1 text-center font-mono text-xs font-bold text-[#E2E8F0] tabular-nums min-h-[44px] sm:min-h-0 flex items-center justify-center">
                    {maxRiskPerTradePct.toFixed(1)}%
                  </div>
                  <button
                    type="button"
                    aria-label="Increase max risk percent"
                    onClick={() => {
                      const next = Math.min(5.0, +(maxRiskPerTradePct + 0.25).toFixed(2));
                      void setMaxRiskPerTradePct(next);
                    }}
                    className="stepper-btn min-h-[44px] min-w-[44px] sm:min-h-6 sm:min-w-6 w-11 h-11 sm:w-6 sm:h-6 rounded bg-[#0E1626] border border-[#23324B] hover:border-[#38BDF8] text-[#94A3B8] hover:text-[#E2E8F0] flex items-center justify-center transition cursor-pointer shrink-0"
                  >
                    <Plus className="w-3.5 h-3.5 sm:w-3 sm:h-3" />
                  </button>
                </div>
              </div>
            </div>

            {/* Live Telemetry Strip */}
            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 pt-1.5 border-t border-[#23324B] font-mono text-[10.5px] tabular-nums text-[#E2E8F0]">
              <span>
                Est. Margin: <strong className="text-[#38BDF8]">${calculatedMargin.toFixed(2)}</strong>
              </span>
              <span>
                1R SL Risk: <strong className="text-[#F87171]">-${oneRSlRiskUsd.toFixed(2)}</strong>
              </span>
              <span>
                Fee Est: <strong className="text-[#E2E8F0]">${estimatedFeeUsd.toFixed(2)}</strong>
              </span>
            </div>
          </div>

              {/* ── ENTRY, STOP-LOSS & PROFIT LADDER VISUALIZER ── */}
          <div className="bg-[#0E1626] border border-[#23324B] rounded-lg p-2.5 font-mono text-xs space-y-2">
            <div className="flex items-center justify-between gap-2 pb-1.5 border-b border-[#23324B]">
              <span className="text-[10px] font-semibold uppercase tracking-wider text-[#94A3B8]">
                Entry, Stop-Loss &amp; Profit Ladder
              </span>
              <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded border ${
                effSideForPreview === 'SHORT'
                  ? 'bg-[#0E1626] border-[#23324B] text-[#F87171]'
                  : 'bg-[#0E1626] border-[#23324B] text-[#10B981]'
              }`}>
                {effSideForPreview} · {activeContracts} cts
              </span>
            </div>

            <div className="grid grid-cols-2 gap-x-3 gap-y-2">
              {/* Entry */}
              <div className="min-w-0">
                <div
                  className="text-[10px] text-[#94A3B8] whitespace-nowrap"
                  title={`Entry (${entryOrderType === 'maker_limit' ? 'post_only' : 'market'})`}
                >
                  Entry · {entryOrderType === 'maker_limit' ? 'PostOnly' : 'Mkt'}
                </div>
                <div className="text-xs font-bold text-[#38BDF8] tabular-nums mt-0.5">
                  ${fmt(displayEntry)}
                </div>
              </div>

              {/* Stop-Loss */}
              <div className="min-w-0 text-right">
                <div className="text-[10px] text-[#94A3B8] truncate">
                  Stop-Loss ({hasRatchetSl ? ratchetStage : '1.5x ATR'})
                </div>
                <div className="text-xs font-bold text-[#F87171] tabular-nums mt-0.5">
                  ${fmt(syncedDisplaySl)}{' '}
                  <span className="text-[10px] font-semibold text-[#F87171]/80">
                    (-${oneRSlRiskUsd.toFixed(2)})
                  </span>
                </div>
              </div>

              {/* TP1 */}
              <div className="min-w-0 pt-1.5 border-t border-[#23324B]">
                <div className="text-[10px] text-[#94A3B8] truncate" title="STEP 02 · TP1 · 1.5R (STEP 01 Fee-Buffered BE at +1.0R)">
                  TP1 (1.5R · 40% · BE+0.22% @ 1.2R)
                </div>
                <div className="text-xs font-bold text-[#10B981] tabular-nums mt-0.5">
                  ${fmt(previewTp1)}{' '}
                  <span className="text-[10px] font-semibold text-[#10B981]/80">
                    (+${(oneRSlRiskUsd * 1.5).toFixed(2)})
                  </span>
                </div>
              </div>

              {/* TP2 */}
              <div className="min-w-0 pt-1.5 border-t border-[#23324B] text-right">
                <div className="text-[10px] text-[#94A3B8] truncate" title="STEP 03 · TP2 · 2.5R (SL -> TP1)">
                  TP2 (2.5R · 30% · SL → TP1)
                </div>
                <div className="text-xs font-bold text-[#10B981] tabular-nums mt-0.5">
                  ${fmt(previewTp2)}{' '}
                  <span className="text-[10px] font-semibold text-[#10B981]/80">
                    (+${(oneRSlRiskUsd * 2.5).toFixed(2)})
                  </span>
                </div>
              </div>

              {/* TP3 + Runner */}
              <div className="min-w-0 pt-1.5 border-t border-[#23324B]">
                <div className="text-[10px] text-[#94A3B8] truncate" title="STEP 04 · TP3 · 3.5R (SL -> TP2) + RUNNER (9-EMA Trail)">
                  TP3 (3.5R · 20% + 10% Runner)
                </div>
                <div className="text-xs font-bold text-[#34D399] tabular-nums mt-0.5 flex items-center gap-1.5 flex-wrap">
                  <span>${fmt(previewTp3)}</span>
                  <span className="text-[9px] px-1.5 py-0.5 rounded bg-[#1B283E] border border-[#23324B] text-[#10B981] font-semibold">
                    9-EMA Trail
                  </span>
                </div>
              </div>

              {/* Auto-Hedge */}
              <div className="min-w-0 pt-1.5 border-t border-[#23324B] text-right">
                <div className="text-[10px] text-[#94A3B8] truncate">
                  Auto-Hedge ({autoHedgeTriggerR.toFixed(2)}R)
                </div>
                <div className="text-xs font-bold text-[#38BDF8] tabular-nums mt-0.5 flex items-center justify-end gap-1.5 flex-wrap">
                  <span>${fmt(previewAutoHedgePrice)}</span>
                  <span className="text-[9px] px-1.5 py-0.5 rounded bg-[#1B283E] border border-[#23324B] text-[#38BDF8] font-semibold">
                    50% reduce_only
                  </span>
                </div>
              </div>
            </div>
          </div>

          {/* Slippage Alert for $15 Micro if friction exceeds 12% ($1.80) */}
          {(isFrictionAlert || currentSignal.frictionWarning) && (
            <div className="p-2 bg-[#1B283E] border border-[#23324B] rounded-lg text-[10px] text-[#F59E0B] flex items-center justify-between gap-1.5 font-mono">
              <div className="flex items-center gap-1.5 min-w-0">
                <AlertTriangle className="w-3.5 h-3.5 text-[#F59E0B] shrink-0" />
                <span className="truncate">
                  Roundtrip friction (${friction.totalFrictionUsd.toFixed(2)}) exceeds 12% of $15 envelope.
                </span>
              </div>
              <span className="px-1.5 py-0.5 rounded bg-[#1B283E] text-[#F59E0B] text-[8.5px] font-bold border border-[#23324B] uppercase shrink-0">
                BUFFER ALERT
              </span>
            </div>
          )}

          {/* 5m Candle Wick Confirmation row */}
          <div className="px-2.5 py-2 bg-[#0E1626] rounded-lg border border-[#23324B] flex items-center justify-between gap-2 text-xs font-mono">
            <span className="text-[#94A3B8] text-[10px] uppercase font-semibold">5M Candle Wick Lock</span>
            {isMicro ? (
              <span className="text-[10px] font-bold text-[#10B981] border border-[#23324B] bg-[#1B283E] px-2 py-0.5 rounded flex items-center gap-1">
                <CheckCircle className="w-3 h-3 text-[#10B981] shrink-0" />
                <span>5M Bar Closed · PASS</span>
              </span>
            ) : (
              <span className="text-[10px] font-bold text-[#F59E0B] flex items-center gap-1 tabular-nums">
                <Clock className="w-3 h-3 text-[#F59E0B] shrink-0" />
                <span>Close in {fiveMinBarCountdown}</span>
              </span>
            )}
          </div>
        </div>

        {/* High-Contrast Manual Override Action Buttons (BUY / LONG & SELL / SHORT) */}
        <div className="pt-1 space-y-2">
          {!isPositionOpen ? (
            <div className="grid grid-cols-2 gap-2 w-full">
              <button
                type="button"
                onMouseEnter={() => emitStagedRrPreview('LONG')}
                onMouseLeave={() => emitStagedRrPreview(null)}
                onFocus={() => emitStagedRrPreview('LONG')}
                onBlur={() => emitStagedRrPreview(null)}
                onClick={() => void handleManualOverrideClick('LONG')}
                disabled={!isButtonEnabled}
                className="w-full min-h-[44px] px-3 py-2.5 rounded-lg bg-[#10B981] hover:bg-[#34D399] disabled:bg-[#1B283E] disabled:text-[#64748B] text-[#022C22] font-semibold text-xs uppercase tracking-wider border-0 shadow-none transition-all duration-150 flex items-center justify-center gap-1.5 active:scale-[0.99] cursor-pointer disabled:cursor-not-allowed select-none"
              >
                {manualSubmittingSide === 'LONG' || (isExecuting && !isShort) ? (
                  <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                ) : (
                  <TrendingUp className="w-4 h-4 shrink-0" />
                )}
                <span>BUY / LONG</span>
              </button>
              <button
                type="button"
                onMouseEnter={() => emitStagedRrPreview('SHORT')}
                onMouseLeave={() => emitStagedRrPreview(null)}
                onFocus={() => emitStagedRrPreview('SHORT')}
                onBlur={() => emitStagedRrPreview(null)}
                onClick={() => void handleManualOverrideClick('SHORT')}
                disabled={!isButtonEnabled}
                className="w-full min-h-[44px] px-3 py-2.5 rounded-lg bg-[#F87171] hover:bg-[#FCA5A5] disabled:bg-[#1B283E] disabled:text-[#64748B] text-[#1C1C1C] font-semibold text-xs uppercase tracking-wider border-0 shadow-none transition-all duration-150 flex items-center justify-center gap-1.5 active:scale-[0.99] cursor-pointer disabled:cursor-not-allowed select-none"
              >
                {manualSubmittingSide === 'SHORT' || (isExecuting && isShort) ? (
                  <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                ) : (
                  <TrendingDown className="w-4 h-4 shrink-0" />
                )}
                <span>SELL / SHORT</span>
              </button>
            </div>
          ) : (
            <div className="flex flex-col gap-2 w-full">
              <button
                type="button"
                disabled={isClosingPosition}
                onClick={handleEmergencyCloseClick}
                className="w-full min-h-[44px] px-4 py-2 rounded-lg bg-[#141E30] hover:bg-[#1B283E] border border-[#F87171]/50 text-[#F87171] font-bold text-xs uppercase tracking-wider shadow-none transition-all duration-150 flex items-center justify-center gap-2 cursor-pointer active:scale-[0.99] select-none disabled:opacity-60"
              >
                {isClosingPosition ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin text-[#F87171] shrink-0" />
                    <span>Closing Live Position...</span>
                  </>
                ) : (
                  <>
                    <X className="w-4 h-4 text-[#F87171] shrink-0" />
                    <span>Close Active Sniper Position</span>
                  </>
                )}
              </button>
              {closeSuccessMsg && (
                <div className="text-[10px] text-[#10B981] font-mono font-semibold bg-[#1B283E] p-1.5 rounded border border-[#23324B] text-center">
                  {closeSuccessMsg}
                </div>
              )}
              {closeErrorMsg && (
                <div className="text-[10px] text-[#F87171] font-mono font-semibold bg-[#1B283E] p-1.5 rounded border border-[#23324B] text-center">
                  {closeErrorMsg}
                </div>
              )}
            </div>
          )}

          {manualFeedback && (
            <div
              className={`text-[10px] font-mono font-semibold p-1.5 rounded border text-center ${
                manualFeedback.type === 'ok'
                  ? 'bg-[#0E1626] border-[#23324B] text-[#10B981]'
                  : 'bg-[#0E1626] border-[#23324B] text-[#F87171]'
              }`}
            >
              {manualFeedback.text}
            </div>
          )}

          {isBypassActive && (
            <div className="flex items-center justify-center gap-1.5 text-[10px] text-[#F59E0B] font-mono font-semibold">
              <Zap className="w-3 h-3 text-[#F59E0B] shrink-0" />
              <span>Paper Demo Bypass Active · Execution Unlocked</span>
            </div>
          )}
        </div>
      </div>

      {/* ═══════════════════════════════════════════════════════════
          RIGHT COLUMN: 4-STAGE PROFIT LADDER
          ═══════════════════════════════════════════════════════════ */}
      <div className="lg:col-span-7 flex flex-col items-start gap-3">
        <ProfitLadder
          side={effSideForPreview}
          limitEntryPrice={limitEntryPrice}
          initialStopLoss={effectiveActiveTrade?.initialStopLoss || stopLossPrice}
          stopLossPrice={stopLossPrice}
          entryPrice={limitEntryPrice}
          markPrice={activeMarkPrice}
          stopLoss={effectiveActiveTrade?.initialStopLoss || stopLossPrice}
          activeStopLoss={isPositionOpen && exchangeSlPreview > 0 ? exchangeSlPreview : stopLossPrice}
          size={effectiveLotSize}
          contracts={activeContracts}
          strategyType={
            isMicro15
              ? 'PERP_MICRO_15'
              : isMicro25
              ? (activeStrategyMode === 'CAMARILLA_SNAPBACK_25' ? 'PERP_CAMARILLA_25' : 'PERP_PA_SNIPER_25')
              : activeStrategyMode === 'SMC_FVG_SWEEP'
              ? 'PERP_SMC_FVG_SWEEP'
              : 'PERP_STANDARD_50'
          }
          symbol={cleanPair}
          activePositionSymbol={effectiveActiveTrade?.symbol}
          isTradeActive={isPositionOpen}
          unrealizedPnlUsd={liveOpenUnrealisedUsd}
          strategyTargetUsd={activeStrategyTargetUsd}
          extendedRunnerEnabled={Boolean(
            effectiveActiveTrade?.extendedRunnerEnabled ?? strategyTargets?.extendedRunnerEnabled ?? true
          )}
          hitFlags={[
            Boolean(effectiveActiveTrade?.tp1Hit),
            Boolean(effectiveActiveTrade?.tp2Hit),
            Boolean(effectiveActiveTrade?.tp3Hit),
            Boolean(effectiveActiveTrade?.tp4Hit),
          ]}
          usdInrRate={liveFxRate}
          currencyPrefix={currencyPrefix}
          netBreakevenPrice={friction.netBreakevenPrice}
          totalFrictionUsd={friction.totalFrictionUsd}
          ema9_5m={isSignalForSelectedPair ? (currentSignal.ema921Cross?.ema9_5m || currentSignal.ema9) : undefined}
          ema21_5m={isSignalForSelectedPair ? (currentSignal.ema921Cross?.ema21_5m || currentSignal.ema21) : undefined}
          atr5m={isSignalForSelectedPair ? currentSignal.camarilla?.atr5m : undefined}
          earlyBeArmed={Boolean(effectiveActiveTrade?.earlyBeArmed || effectiveActiveTrade?.beArmed)}
        />

        {/* Real-time Trajectory Guidance */}
        <div className="p-3.5 bg-[#141E30] rounded-lg border border-[#23324B] shadow-none relative overflow-hidden space-y-1.5 font-mono trading-card w-full">
          <div className="flex items-center justify-between text-xs">
            <span className="text-[#E2E8F0] font-bold">Structure &amp; Execution Trajectory:</span>
            <span className="text-[11px] text-[#38BDF8] font-bold">
              Base {isMicroScalp ? '1 : 1.0 (1:1)' : (currentSignal.riskRewardRatio || '1 : 1.0')} R:R
            </span>
          </div>
          <p className="text-[11px] text-[#94A3B8] leading-relaxed font-sans">
            {currentSignal.aiVerdict}
          </p>
        </div>
      </div>
    </div>
  );
};

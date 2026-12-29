import React, { useState, useMemo, useEffect, useRef, useCallback } from 'react';
import { getSideColorClasses } from '../utils/themeColors';
import {
  MarketTicker,
  TradingMode,
  OptionStrategyName,
  OptionStrategyPosition,
  OptionLeg,
  OptionProfitTargetBasis,
  OptionsPayoffMetrics,
  AiAnalysisResult,
  SniperSignal,
  CorrelatedSignal,
} from '../types';
import {
  computeOptionsPayoffMetrics,
  resolveAuthoritativeBasketMarginUsd,
} from '../utils/optionsStrategyPayoffEngine';
import { useOptionsStrategyEngine } from '../hooks/useOptionsStrategyEngine';
import { OptionsPayoffChart } from './OptionsPayoffChart';
import { OptionsLivePriceTracker } from './OptionsLivePriceTracker';
import { resolveAuthoritativeOptionBasketNetPnlUsd } from '../utils/optionsProfitLadder';
import { OptionsLabRiskGatesCompact } from './OptionsLabRiskGatesCompact';
import { OptionsLabUpgradePanel } from './OptionsLabUpgradePanel';
import { TradeAuditTimelinePanel } from './TradeAuditTimelinePanel';
import { getMarketTicker, resolveLiveUsdInrRate, formatInrFirstPnl } from '../utils/marketUtils';
import { usePortfolio } from '../context/PortfolioContext';
import { useCapitalAllocation } from '../context/CapitalAllocationContext';
import { useAiMatrixCorrelation } from '../context/AiMatrixCorrelationContext';
import { useLayoutPriority } from '../context/LayoutPriorityContext';
import { useControlState } from '../context/ControlStateContext';
import { useGlobalTrading } from '../context/GlobalTradingContext';
import {
  OptionsExpiryInfo,
  RangeThetaOptionsRecommendation,
  LiveIronCondorSetup,
  LiveDebitSpreadSetup,
  LiveSingleLegOptionSetup,
  selectLiveIronCondorFromChain,
  selectLiveDebitSpreadFromChain,
  selectLiveSingleLegOptionFromChain,
  extractPairBaseSymbol,
  resolveSupportedOptionsUnderlying,
  MIN_SAFE_OPTION_DTE_DAYS,
  calculateExactDteDays,
  getNextSafeMinDteExpiry,
  OPTIONS_LAB_CPR_THRESHOLDS,
  resolveOptionsLabTargetExpiry,
  isOptionsLabExpiryAllowed,
  OPTIONS_NO_SL_LABEL,
  OPTIONS_SINGLE_STRATEGY_LOCK_MSG,
  formatOptionPerSymbolLockMsg,
} from '../utils/optionsExpiryUtils';
import {
  SINGLE_LEG_MIN_RISK_PCT,
  SINGLE_LEG_MAX_RISK_PCT,
  isSingleLegOptionStrategy,
  calculateSingleLegRiskSizing,
} from '../utils/optionsSingleLeg';
import { hasOpenOptionForSymbol } from '../utils/unifiedConfluence';
import { OPTIONS_LAB_CONTEXT } from '../utils/strategyContext';
import { cancelLegacyDeltaOptionStopLosses, getStoredDeltaCredentials } from '../services/deltaExchangeService';
import { useVoiceAlerts } from '../hooks/useVoiceAlerts';
import { getOptionPositionUnderlying } from '../utils/modeStorage';
import { BtcStrategyReportModal } from './BtcStrategyReportModal';
import { PortalPopover } from './PortalPopover';
import {
  ShieldCheck,
  Zap,
  TrendingUp,
  TrendingDown,
  Activity,
  RefreshCw,
  CheckCircle2,
  AlertTriangle,
  Sliders,
  Compass,
  Clock,
  Cpu,
  Info,
  ChevronDown,
  ChevronUp,
  ShieldAlert,
  Play,
  Check,
  XCircle,
  FileText,
  Minus,
  Plus,
  Lock,
  Brain,
  BarChart2,
  Layers,
} from 'lucide-react';
import { authFetch } from '../services/firebaseClient';

interface OptionsStrategyEngineProps {
  markets: Record<string, MarketTicker>;
  tradingMode: TradingMode;
  selectedSymbol?: string;
  onSelectSymbol?: (sym: string) => void;
  onSendNotification: (title: string, message: string, type: 'INFO' | 'TRADE' | 'RISK' | 'AI') => void;
  currencyPrefix?: string;
  exchangeRate?: number;
  aiAnalysis?: AiAnalysisResult | null;
  onRefreshAiAnalysis?: (symbol: string, timeframe: string) => Promise<void>;
  isAiLoading?: boolean;
  isLiveApiAuthenticated?: boolean;
  onOpenSettings?: () => void;
  sniperSignal?: SniperSignal | null;
  correlatedSignal?: CorrelatedSignal | null;
  onPlaySound?: () => void;
  isExchangeHydrated?: boolean;
  appBootTimestamp?: number;
  showPageHeader?: boolean;
  sidebarCompact?: boolean;
}

export const OptionsStrategyEngine: React.FC<OptionsStrategyEngineProps> = React.memo(({
  markets,
  tradingMode,
  selectedSymbol = 'BTCUSDT',
  onSelectSymbol,
  onSendNotification,
  currencyPrefix = '$',
  exchangeRate = 1,
  aiAnalysis,
  onRefreshAiAnalysis,
  isLiveApiAuthenticated = false,
  onOpenSettings,
  sniperSignal,
  correlatedSignal,
  onPlaySound,
  isExchangeHydrated = true,
  appBootTimestamp,
  showPageHeader = false,
  sidebarCompact = false,
}) => {
  // Isolated LIVE-ready Options Lab mode (no forced PAPER lock; follows global tradingMode when API is connected)
  const optionsLabMode: 'PAPER' | 'LIVE' =
    tradingMode === 'LIVE' && isLiveApiAuthenticated ? 'LIVE' : 'PAPER';
  const isPaperLabMode = optionsLabMode === 'PAPER';
  const isLiveUnverified = tradingMode === 'LIVE' && !isLiveApiAuthenticated;

  const [isStrategyDropdownOpen, setIsStrategyDropdownOpen] = useState(false);
  const [isUnderlyingDropdownOpen, setIsUnderlyingDropdownOpen] = useState(false);
  const [isExpiryDropdownOpen, setIsExpiryDropdownOpen] = useState(false);
  const strategyButtonRef = useRef<HTMLButtonElement | null>(null);
  const underlyingButtonRef = useRef<HTMLButtonElement | null>(null);
  const expiryButtonRef = useRef<HTMLButtonElement | null>(null);

  // Dynamically resolve live USD/INR exchange rate synchronized globally via shared PortfolioContext
  const portfolioTelemetry = usePortfolio();
  const {
    globalLeverage,
    marginMode,
    clampLeverage,
  } = useCapitalAllocation();
  const effectiveGlobalLeverage = clampLeverage(globalLeverage);
  const {
    maSlopeData,
    lockedActiveSignal,
    signalValidity,
    refreshLockedSignal,
    correlatedSignal: ctxCorrelatedSignal,
  } = useAiMatrixCorrelation();
  const liveUsdInrRate = portfolioTelemetry.usdInrRate || resolveLiveUsdInrRate(markets, 85.0).rate;

  const controlState = useControlState();
  const optionsEngine = useOptionsStrategyEngine({
    markets,
    selectedSymbol,
    tradingMode: optionsLabMode,
    availableBalance: portfolioTelemetry.availableMargin || portfolioTelemetry.availableBalance,
    isLiveApiAuthenticated,
    isExchangeHydrated,
    appBootTimestamp,
    onSendNotification,
    onPlaySound,
    aiAnalysis,
    onRefreshAiAnalysis,
    sniperSignal,
    correlatedSignal: correlatedSignal ?? ctxCorrelatedSignal,
    lockedActiveSignal,
    signalValidity,
    positions: portfolioTelemetry.positions,
    maSlopePct: maSlopeData?.slopePct,
    externalAutoPilotArmed: controlState.optionsAutoPilotArmed,
    onToggleExternalAutoPilot: (val) => {
      void controlState.toggleAuto('optionsAutoPilotArmed', val);
    },
    killSwitchActive:
      tradingMode === 'PAPER'
        ? Boolean(controlState.killSwitchActive_paper)
        : Boolean(controlState.killSwitchActive_live ?? controlState.killSwitchActive),
    threeSlLocked: tradingMode === 'LIVE' ? controlState.threeSlLocked : false,
  });

  const {
    selectedStrategyName,
    setSelectedStrategyName,
    activePosition,
    hasPhantomLocalPosition,
    clearPhantomLocalPosition,
    allStrategies,
    auditLogs,
    isExecuting,
    executeStrategy,
    handleRollAction,
    closeStrategyPosition,
    generateLegsForStrategy,
    decorateLegsWithTpSl,
    isAutoPilotEnabled,
    setIsAutoPilotEnabled,
    isAutoCprEnabled,
    setIsAutoCprEnabled,
    isAutoPilotPaused,
    autoPilotPauseReason,
    autoPilotSubStatus,
    sessionRealisedPnlUsd,
    standardExpiries,
    selectedExpiryCycle,
    setSelectedExpiryCycle,
    intradayMode,
    signalOptionsCorrelation,
    applyCorrelatedIntradayStrategy,
    intradayCalibration,
    liveOptionPositions,
    closeSingleOptionLeg,
    autoPilotGates,
    singleStrategyLockMessage,
    hasTimeframeConflict,
    conflictMessage,
    forceSpotDirection,
    setForceSpotDirection,
    effectiveResolvedStrategy,
    executionLane,
    nextAutoScanSec,
    basketLots,
    autoBasketLots,
    isCustomBasketLots,
    setBasketLots,
    resetBasketLotsToAuto,
    netSpreadMarginPerLotUsd,
    liveAvailableEquityUsd,
    nearMissReason,
    regimeRouter,
    maxNetDebitAllowedUsd,
    estimatedNetDebitUsd,
    utcDayTradesCount,
    institutionalSniperResult,
    isNeutralThetaStrategy,
    isRangeThetaCprApproved,
    adx15mValue,
    isHardNoTradeBlocked,
    hardNoTradeReasons,
    optionsLabCprRouting,
    targetBasis,
    setTargetBasis,
    alternativeTargetValue,
    setAlternativeTargetValue,
    emergencyPolicy,
    setEmergencyPolicy,
    emergencyRiskEvaluation,
    optionsLockSnapshot,
    recoveryRequired,
    isRecoveringExit,
    retryRecoveryExit,
    currentPayoffMetrics,
    currentGreeksReport,
    currentScenarioMatrix,
    currentLiquidityReport,
    optionsAnalytics,
    optionsTradeDnaHistory,
    aiAnalystReport,
    isLoadingAiAnalyst,
    runOptionsAiAnalysis,
    accountTotalMarginUsedUsd,
    accountTotalWalletEquityUsd,
    isSingleLegSelected,
    singleLegRiskPercent,
    setSingleLegRiskPercent,
    singleLegSizingPreview,
    singleLegDirectionalSetupApproved,
    setPreviewSingleLegSymbol,
    effectiveAutoPilotArmed,
    autoPilotEvaluation,
    updateLiveChainTelemetry,
  } = optionsEngine;

  const [isReportModalOpen, setIsReportModalOpen] = useState<boolean>(false);

  // Global Options 0.50 Delta Auto-Roll + Auto-Theta (ADX < 18) + Range/Theta One-Click Route State
  const {
    optionsAutoRollArmed,
    setOptionsAutoRollArmed,
    optionsDeltaRollThreshold,
    optionsProfitTargetPct,
    setOptionsProfitTargetPct,
    optionsRollCountByGroup,
    pendingOptionsLabRoute,
    clearPendingOptionsLabRoute,
  } = useGlobalTrading();
  const [isCancellingOptionSl, setIsCancellingOptionSl] = useState<boolean>(false);
  const [activeRoutedSetup, setActiveRoutedSetup] = useState<RangeThetaOptionsRecommendation | null>(null);
  const [liveIronCondorSetup, setLiveIronCondorSetup] = useState<LiveIronCondorSetup | null>(null);
  const [liveDebitSpreadSetup, setLiveDebitSpreadSetup] = useState<LiveDebitSpreadSetup | null>(null);
  const [liveSingleLegSetup, setLiveSingleLegSetup] = useState<LiveSingleLegOptionSetup | null>(null);
  const [isLoadingLiveChain, setIsLoadingLiveChain] = useState<boolean>(false);
  const [liveChainError, setLiveChainError] = useState<string | null>(null);
  const [manualCircuitBreakerOverride, setManualCircuitBreakerOverride] = useState<boolean>(false);
  const [liveGreeksBySymbol, setLiveGreeksBySymbol] = useState<
    Record<
      string,
      {
        delta: number;
        absDelta: number;
        gamma: number;
        theta: number;
        vega: number;
        markPrice: number;
        bestBid?: number;
        bestAsk?: number;
        iv: number;
      }
    >
  >({});

  // Strictly Per-Symbol Options Auto-Pilot & 24/7 Auto-CPR state (partitioned by _paper / _live)
  const isOptionsAutoArmed = Boolean(effectiveAutoPilotArmed);

  const activeModeKillSwitchBlocked =
    tradingMode === 'PAPER'
      ? Boolean(controlState.killSwitchActive_paper)
      : Boolean(controlState.killSwitchActive_live ?? controlState.killSwitchActive);
  const activeModeThreeSlBlocked = tradingMode === 'LIVE' && Boolean(controlState.threeSlLocked);

  const handleToggleOptionsAutoPilot = useCallback(() => {
    if (isLiveUnverified) return;
    const nextArmed = !isOptionsAutoArmed;
    if (nextArmed && (activeModeKillSwitchBlocked || activeModeThreeSlBlocked)) {
      setIsAutoPilotEnabled(true);
      return;
    }
    setIsAutoPilotEnabled(nextArmed);
    setIsAutoCprEnabled(nextArmed);
  }, [
    isLiveUnverified,
    isOptionsAutoArmed,
    activeModeKillSwitchBlocked,
    activeModeThreeSlBlocked,
    setIsAutoPilotEnabled,
    setIsAutoCprEnabled,
  ]);

  const handleToggleAutoCprLive = useCallback(() => {
    const nextVal = !isAutoCprEnabled;
    if (nextVal && (activeModeKillSwitchBlocked || activeModeThreeSlBlocked)) {
      setIsAutoPilotEnabled(true);
      return;
    }
    setIsAutoCprEnabled(nextVal);
    if (!isLiveUnverified) {
      setIsAutoPilotEnabled(nextVal);
    }
  }, [
    isAutoCprEnabled,
    isLiveUnverified,
    activeModeKillSwitchBlocked,
    activeModeThreeSlBlocked,
    setIsAutoCprEnabled,
    setIsAutoPilotEnabled,
  ]);

  // Auto-disable manual circuit breaker override whenever Auto-Pilot is turned ON
  useEffect(() => {
    if (isOptionsAutoArmed && manualCircuitBreakerOverride) {
      setManualCircuitBreakerOverride(false);
    }
  }, [isOptionsAutoArmed, manualCircuitBreakerOverride]);

  const effectiveHardNoTradeBlocked =
    isHardNoTradeBlocked && !(manualCircuitBreakerOverride && !isOptionsAutoArmed);

  const fetchLiveIronCondorChain = useCallback(
    async (
      underlyingInput?: 'BTC' | 'ETH',
      preferredExpiryDdMmYy?: string,
      equityOverrideUsd?: number,
      spotOverride?: number,
      strategyOverride?: OptionStrategyName
    ) => {
      const targetUnderlying = underlyingInput || resolveSupportedOptionsUnderlying(selectedSymbol);
      if (!targetUnderlying) {
        setLiveChainError(null);
        setIsLoadingLiveChain(false);
        return null;
      }
      const targetStrat = strategyOverride || selectedStrategyName;
      setIsLoadingLiveChain(true);
      setLiveChainError(null);
      try {
        const res = await fetch(
          `/api/delta/options/chain?underlying=${encodeURIComponent(targetUnderlying)}`,
          { cache: 'no-store' }
        );
        const json = await res.json();
        if (!res.ok || json?.status !== 'success' || !Array.isArray(json?.tickers)) {
          throw new Error(json?.error || 'Live option chain unavailable');
        }
        const equityUsd =
          Number(equityOverrideUsd || 0) > 0
            ? Number(equityOverrideUsd)
            : Number(liveAvailableEquityUsd || 0);
        const spotRef =
          Number(json?.spotPrice || 0) > 0
            ? Number(json.spotPrice)
            : Number(spotOverride || optionsEngine.curMarket?.markPrice || 0);

        if (targetStrat === 'Long Call' || targetStrat === 'Long Put') {
          const singleSetup = selectLiveSingleLegOptionFromChain({
            tickers: json.tickers,
            underlying: targetUnderlying,
            strategyName: targetStrat,
            preferredExpiryDdMmYy,
            accountBalanceUsd: equityUsd,
            riskPercent: singleLegRiskPercent,
            fallbackSpotPrice: spotRef,
            maxBidAskSpreadPct: OPTIONS_LAB_CPR_THRESHOLDS.maxBidAskSpreadPct,
          });
          if (!singleSetup) {
            setLiveSingleLegSetup(null);
            throw new Error(
              `No liquid ${targetUnderlying} ${targetStrat} contract passing <= ${OPTIONS_LAB_CPR_THRESHOLDS.maxBidAskSpreadPct}% Bid-Ask Spread & >=2 DTE`
            );
          }
          setLiveSingleLegSetup(singleSetup);
          setPreviewSingleLegSymbol(singleSetup.leg.symbol);
          if (singleSetup.lots >= 1) {
            setBasketLots(singleSetup.lots);
          }
          return singleSetup;
        }

        if (targetStrat === 'Bull Call Spread' || targetStrat === 'Bear Put Spread') {
          const debitSetup = selectLiveDebitSpreadFromChain({
            tickers: json.tickers,
            underlying: targetUnderlying,
            strategyName: targetStrat,
            preferredExpiryDdMmYy,
            walletEquityUsd: equityUsd,
            fallbackSpotPrice: spotRef,
            maxBidAskSpreadPct: OPTIONS_LAB_CPR_THRESHOLDS.maxBidAskSpreadPct,
          });
          if (!debitSetup) {
            setLiveDebitSpreadSetup(null);
            throw new Error(
              `No liquid ${targetUnderlying} ${targetStrat} strikes passing <= ${OPTIONS_LAB_CPR_THRESHOLDS.maxBidAskSpreadPct}% Bid-Ask Spread & >=2 DTE`
            );
          }
          setLiveDebitSpreadSetup(debitSetup);
          setBasketLots(debitSetup.lots);
          return debitSetup;
        }

        const setup = selectLiveIronCondorFromChain({
          tickers: json.tickers,
          underlying: targetUnderlying,
          preferredExpiryDdMmYy,
          walletEquityUsd: equityUsd,
          fallbackSpotPrice: spotRef,
          r1: optionsLabCprRouting.r1,
          s1: optionsLabCprRouting.s1,
          maxBidAskSpreadPct: OPTIONS_LAB_CPR_THRESHOLDS.maxBidAskSpreadPct,
        });
        if (!setup) {
          setLiveIronCondorSetup(null);
          throw new Error(
            `No liquid ${targetUnderlying} 4-leg Iron Condor wings passing <= ${OPTIONS_LAB_CPR_THRESHOLDS.maxBidAskSpreadPct}% Bid-Ask Spread & >=2 DTE`
          );
        }
        setLiveIronCondorSetup(setup);
        setBasketLots(setup.lots);
        return setup;
      } catch (err: any) {
        setLiveChainError(err?.message || 'Failed to load live option chain');
        return null;
      } finally {
        setIsLoadingLiveChain(false);
      }
    },
    [
      selectedSymbol,
      selectedStrategyName,
      liveAvailableEquityUsd,
      optionsEngine.curMarket?.markPrice,
      optionsLabCprRouting.r1,
      optionsLabCprRouting.s1,
      singleLegRiskPercent,
      setPreviewSingleLegSymbol,
      setBasketLots,
    ]
  );

  const buildOptionLegsFromLiveIronCondor = useCallback(
    (setup: LiveIronCondorSetup): OptionLeg[] => {
      return setup.legs.map((leg, idx) => {
        const entryPrem = leg.midPrice > 0 ? leg.midPrice : leg.limitPrice > 0 ? leg.limitPrice : leg.markPrice;
        const markPrem = leg.midPrice > 0 ? leg.midPrice : leg.markPrice > 0 ? leg.markPrice : leg.limitPrice;
        return {
          id: `ic-live-${idx + 1}-${leg.symbol}`,
          symbol: leg.symbol,
          type: leg.optionType,
          action: leg.action,
          strike: leg.strike,
          expiry: setup.expiryDisplay,
          dte: Math.max(MIN_SAFE_OPTION_DTE_DAYS, selectedExpiryCycle?.dte ?? MIN_SAFE_OPTION_DTE_DAYS),
          contracts: setup.lots,
          contractValue: setup.contractMultiplier,
          premiumEntry: entryPrem,
          premiumCurrent: markPrem,
          entryPremium: entryPrem,
          markPremium: markPrem,
          bestBid: leg.bestBid,
          bestAsk: leg.bestAsk,
          iv: 50,
          delta: leg.delta,
          gamma: 0,
          theta: 0,
          vega: 0,
          pnlUsd: 0,
        };
      });
    },
    [selectedExpiryCycle?.dte]
  );

  const buildOptionLegsFromLiveDebitSpread = useCallback(
    (setup: LiveDebitSpreadSetup): OptionLeg[] => {
      return setup.legs.map((leg, idx) => {
        const entryPrem = leg.midPrice > 0 ? leg.midPrice : leg.limitPrice > 0 ? leg.limitPrice : leg.markPrice;
        const markPrem = leg.midPrice > 0 ? leg.midPrice : leg.markPrice > 0 ? leg.markPrice : leg.limitPrice;
        return {
          id: `ds-live-${idx + 1}-${leg.symbol}`,
          symbol: leg.symbol,
          type: leg.optionType,
          action: leg.action,
          strike: leg.strike,
          expiry: setup.expiryDisplay,
          dte: Math.max(MIN_SAFE_OPTION_DTE_DAYS, selectedExpiryCycle?.dte ?? MIN_SAFE_OPTION_DTE_DAYS),
          contracts: setup.lots,
          contractValue: setup.contractMultiplier,
          premiumEntry: entryPrem,
          premiumCurrent: markPrem,
          entryPremium: entryPrem,
          markPremium: markPrem,
          bestBid: leg.bestBid,
          bestAsk: leg.bestAsk,
          iv: 50,
          delta: leg.delta,
          gamma: 0,
          theta: 0,
          vega: 0,
          pnlUsd: 0,
        };
      });
    },
    [selectedExpiryCycle?.dte]
  );

  const buildOptionLegFromLiveSingleLeg = useCallback(
    (setup: LiveSingleLegOptionSetup, lotsOverride?: number): OptionLeg[] => {
      const leg = setup.leg;
      const entryPrem = leg.midPrice > 0 ? leg.midPrice : leg.limitPrice > 0 ? leg.limitPrice : leg.markPrice;
      const markPrem = leg.midPrice > 0 ? leg.midPrice : leg.markPrice > 0 ? leg.markPrice : leg.limitPrice;
      const lots =
        typeof lotsOverride === 'number' && Number.isFinite(lotsOverride)
          ? Math.max(0, Math.floor(lotsOverride))
          : setup.lots;
      return [
        {
          id: `sl-live-1-${leg.symbol}`,
          symbol: leg.symbol,
          productId: leg.productId,
          type: leg.optionType,
          action: 'BUY',
          strike: leg.strike,
          expiry: setup.expiryDisplay,
          dte: Math.max(MIN_SAFE_OPTION_DTE_DAYS, selectedExpiryCycle?.dte ?? MIN_SAFE_OPTION_DTE_DAYS),
          contracts: lots,
          contractValue: setup.contractMultiplier,
          premiumEntry: entryPrem,
          premiumCurrent: markPrem,
          entryPremium: entryPrem,
          markPremium: markPrem,
          bestBid: leg.bestBid,
          bestAsk: leg.bestAsk,
          iv: 50,
          delta: leg.delta,
          gamma: 0,
          theta: 0,
          vega: 0,
          pnlUsd: 0,
        },
      ];
    },
    [selectedExpiryCycle?.dte]
  );

  // Hydrate pre-filled 4-Leg Iron Condor & immediately fetch live Delta Exchange India option chain
  useEffect(() => {
    if (!pendingOptionsLabRoute) return;
    setActiveRoutedSetup(pendingOptionsLabRoute);
    if (onSelectSymbol && pendingOptionsLabRoute.underlyingPair && selectedSymbol !== pendingOptionsLabRoute.underlyingPair) {
      onSelectSymbol(pendingOptionsLabRoute.underlyingPair);
    }
    setSelectedStrategyName('Iron Condor');
    const routedDteSafe =
      pendingOptionsLabRoute.expiryInfo &&
      calculateExactDteDays(pendingOptionsLabRoute.expiryInfo.timestamp) >= MIN_SAFE_OPTION_DTE_DAYS;
    setSelectedExpiryCycle(routedDteSafe ? pendingOptionsLabRoute.expiryInfo : getNextSafeMinDteExpiry());
    setBasketLots(pendingOptionsLabRoute.recommendedLots);
    setViewMode('PREVIEW');
    clearPendingOptionsLabRoute();
    void fetchLiveIronCondorChain(
      pendingOptionsLabRoute.underlying,
      routedDteSafe ? pendingOptionsLabRoute.expiryDdMmYy : undefined,
      liveAvailableEquityUsd > 0 ? liveAvailableEquityUsd : pendingOptionsLabRoute.walletEquityUsd,
      (optionsEngine.curMarket?.markPrice || 0) > 0
        ? optionsEngine.curMarket!.markPrice
        : pendingOptionsLabRoute.spotPrice,
      'Iron Condor'
    );
  }, [
    pendingOptionsLabRoute,
    onSelectSymbol,
    selectedSymbol,
    setSelectedStrategyName,
    setSelectedExpiryCycle,
    setBasketLots,
    clearPendingOptionsLabRoute,
    fetchLiveIronCondorChain,
    liveAvailableEquityUsd,
    optionsEngine.curMarket?.markPrice,
  ]);

  // Auto-populate liquidity-filtered live Delta India option strikes for Iron Condor, Spreads, & Single-Leg Long Call / Long Put
  useEffect(() => {
    if (activePosition?.status === 'ACTIVE') return;
    const isLiveChainSupported =
      selectedStrategyName === 'Iron Condor' ||
      selectedStrategyName === 'Bull Call Spread' ||
      selectedStrategyName === 'Bear Put Spread' ||
      selectedStrategyName === 'Long Call' ||
      selectedStrategyName === 'Long Put';
    if (!isLiveChainSupported) return;
    const expectedUnderlying = resolveSupportedOptionsUnderlying(selectedSymbol);
    if (!expectedUnderlying) {
      setLiveChainError(null);
      return;
    }

    if (
      selectedStrategyName === 'Iron Condor' &&
      liveIronCondorSetup &&
      liveIronCondorSetup.underlying === expectedUnderlying &&
      Date.now() - liveIronCondorSetup.fetchedAt < 60_000
    ) {
      return;
    }
    if (
      (selectedStrategyName === 'Bull Call Spread' || selectedStrategyName === 'Bear Put Spread') &&
      liveDebitSpreadSetup &&
      liveDebitSpreadSetup.underlying === expectedUnderlying &&
      liveDebitSpreadSetup.strategyName === selectedStrategyName &&
      Date.now() - liveDebitSpreadSetup.fetchedAt < 60_000
    ) {
      return;
    }
    if (
      (selectedStrategyName === 'Long Call' || selectedStrategyName === 'Long Put') &&
      liveSingleLegSetup &&
      liveSingleLegSetup.underlying === expectedUnderlying &&
      liveSingleLegSetup.strategyName === selectedStrategyName &&
      Date.now() - liveSingleLegSetup.fetchedAt < 60_000
    ) {
      return;
    }

    void fetchLiveIronCondorChain(
      expectedUnderlying,
      activeRoutedSetup?.expiryDdMmYy,
      undefined,
      undefined,
      selectedStrategyName
    );
  }, [
    selectedStrategyName,
    selectedSymbol,
    activePosition?.status,
    activeRoutedSetup?.expiryDdMmYy,
    liveIronCondorSetup,
    liveDebitSpreadSetup,
    liveSingleLegSetup,
    fetchLiveIronCondorChain,
  ]);

  // Keep live chain fresh while Auto-Pilot is armed and flat so quotes/spreads never go stale silently
  useEffect(() => {
    if (!isOptionsAutoArmed || activePosition?.status === 'ACTIVE') return;
    const interval = setInterval(() => {
      const targetUnderlying = resolveSupportedOptionsUnderlying(selectedSymbol);
      if (!targetUnderlying) return;
      const targetStrat = autoPilotEvaluation?.riskGates?.[0]?.passed
        ? (optionsLabCprRouting?.recommendedStrategy || selectedStrategyName)
        : selectedStrategyName;
      void fetchLiveIronCondorChain(
        targetUnderlying,
        activeRoutedSetup?.expiryDdMmYy,
        undefined,
        undefined,
        targetStrat
      );
    }, 45_000);
    return () => clearInterval(interval);
  }, [
    isOptionsAutoArmed,
    activePosition?.status,
    selectedSymbol,
    selectedStrategyName,
    optionsLabCprRouting?.recommendedStrategy,
    activeRoutedSetup?.expiryDdMmYy,
    fetchLiveIronCondorChain,
    autoPilotEvaluation?.riskGates,
  ]);

  useEffect(() => {
    const onRefreshChain = () => {
      const targetUnderlying = resolveSupportedOptionsUnderlying(selectedSymbol);
      if (!targetUnderlying) return;
      void fetchLiveIronCondorChain(
        targetUnderlying,
        activeRoutedSetup?.expiryDdMmYy,
        undefined,
        undefined,
        selectedStrategyName
      );
    };
    window.addEventListener('delta-refresh-options-chain', onRefreshChain);
    return () => window.removeEventListener('delta-refresh-options-chain', onRefreshChain);
  }, [selectedSymbol, selectedStrategyName, activeRoutedSetup?.expiryDdMmYy, fetchLiveIronCondorChain]);

  // Poll live option Greeks (GET /api/delta/options/greeks) for every active option leg
  const trackedOptionSymbolsKey = useMemo(() => {
    const syms = new Set<string>();
    const activeLegs = activePosition?.legs || [];
    for (const l of activeLegs) {
      const sym = String(l?.symbol || '').trim();
      if (/^[CP]-/i.test(sym)) syms.add(sym);
    }
    for (const p of liveOptionPositions || []) {
      const sym = String((p as any)?.symbol || (p as any)?.product_symbol || '').trim();
      if (/^[CP]-/i.test(sym)) syms.add(sym);
    }
    return Array.from(syms).sort().join(',');
  }, [activePosition?.legs, liveOptionPositions]);

  useEffect(() => {
    if (!trackedOptionSymbolsKey) return;
    let cancelled = false;
    const fetchGreeks = async () => {
      try {
        const res = await fetch(
          `/api/delta/options/greeks?symbols=${encodeURIComponent(trackedOptionSymbolsKey)}`,
          { cache: 'no-store' }
        );
        if (!res.ok) return;
        const json = await res.json();
        if (!cancelled && json?.greeksBySymbol && typeof json.greeksBySymbol === 'object') {
          setLiveGreeksBySymbol(json.greeksBySymbol);
        }
      } catch {
        // Keep last known live Greeks on transient hiccup
      }
    };
    void fetchGreeks();
    const timer = setInterval(() => {
      void fetchGreeks();
    }, 6000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [trackedOptionSymbolsKey]);

  // VOICE ALERT SYNCHRONIZATION WITH ACTIVE CORRELATED STRATEGY
  const { announceOptionsStrategy } = useVoiceAlerts();

  const correlatedStrategyName = signalOptionsCorrelation?.recommendedStrategy || intradayCalibration?.strategyName || selectedStrategyName;

  const handleAnnounceDirectionalStrategy = useCallback(
    (customStrategyName?: OptionStrategyName) => {
      const strat = customStrategyName || (intradayMode ? correlatedStrategyName : selectedStrategyName);
      announceOptionsStrategy({
        intradayMode,
        correlatedStrategyName: customStrategyName || correlatedStrategyName,
        selectedStrategyName: strat,
        delta: intradayCalibration?.targetNetDelta || signalOptionsCorrelation?.targetNetDelta,
        targetStrike:
          signalOptionsCorrelation?.suggestedStrikes?.shortStrike ||
          intradayCalibration?.strikes?.shortCallStrike ||
          intradayCalibration?.strikes?.shortPutStrike,
        strikeType: strat.toLowerCase().includes('put') ? 'Put' : 'Call',
        signalSide: signalOptionsCorrelation?.signalSide,
        symbol: selectedSymbol,
        mode: optionsLabMode,
        barCloseTime: signalOptionsCorrelation?.signalTimestamp,
      });
    },
    [
      announceOptionsStrategy,
      intradayMode,
      correlatedStrategyName,
      selectedStrategyName,
      intradayCalibration,
      signalOptionsCorrelation,
      selectedSymbol,
      optionsLabMode,
    ]
  );

  const { setOptionsPnl } = usePortfolio();

  const handleCloseActiveStrategy = () => {
    const activePos = !isLiveUnverified && activePosition && activePosition.status === 'ACTIVE' ? activePosition : null;
    const netRealisedUsd = +(activeUnrealisedUsd + activeRealisedUsd).toFixed(2);

    closeStrategyPosition();
    setOptionsPnl(0, sessionRealisedPnlUsd);
    setShowConfirmExitModal(false);

    const logMessage = `[MANUAL_CLOSE] ${activePos?.strategyName || 'Options Strategy'} (${activePos?.legs?.length || 2} Legs) closed at market. Final Net Realized PnL: +$${netRealisedUsd.toFixed(2)} (≈ +₹${(netRealisedUsd * liveUsdInrRate).toFixed(2)}). Margins released.`;
    onSendNotification('STRATEGY CLOSED', logMessage, 'TRADE');
  };

  // GLOBAL PNL SYNCHRONIZATION WITH PORTFOLIOCONTEXT is performed below (using fee-inclusive activeUnrealisedUsd)

  const { reportActivePositionSource } = useLayoutPriority();
  const isLiveOptionsActive = Boolean(
    !isLiveUnverified && activePosition && activePosition.status === 'ACTIVE'
  );
  useEffect(() => {
    reportActivePositionSource('options-lab', isLiveOptionsActive ? 1 : 0);
  }, [isLiveOptionsActive, reportActivePositionSource]);
  useEffect(() => {
    return () => {
      reportActivePositionSource('options-lab', 0);
    };
  }, [reportActivePositionSource]);

  const [showExactOutputModal, setShowExactOutputModal] = useState<boolean>(false);
  const [viewMode, setViewMode] = useState<'ACTIVE' | 'PREVIEW'>('ACTIVE');
  const [showConfirmExitModal, setShowConfirmExitModal] = useState<boolean>(false);
  const [activeDiagnosticTab, setActiveDiagnosticTab] = useState<
    'GREEKS' | 'LIQUIDITY' | 'DNA' | 'AI_ANALYST' | 'PREFLIGHT' | 'PRESETS' | 'AUDIT' | null
  >(null);
  const [auditViewMode, setAuditViewMode] = useState<'OPTIONS_LOG' | 'UNIFIED'>('OPTIONS_LOG');
  const [isReconcilingOptions, setIsReconcilingOptions] = useState<boolean>(false);
  const [optionsReconcileFeedback, setOptionsReconcileFeedback] = useState<string | null>(null);

  const handleRunOptionsReconcile = useCallback(async () => {
    if (isReconcilingOptions) return;
    setIsReconcilingOptions(true);
    setOptionsReconcileFeedback(null);
    try {
      const res = await authFetch('/api/reliability/reconcile-now', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: optionsLabMode }),
      });
      const data = await res.json().catch(() => ({}));
      portfolioTelemetry.syncNow();
      const optHealth = data?.optionsSyncHealth;
      if (optHealth?.recoveryRequired) {
        setOptionsReconcileFeedback(
          `Recovery required on ${optHealth.activeUnderlying || 'Options'} — retry coordinated exit.`
        );
      } else if (data?.discrepancies?.length > 0) {
        setOptionsReconcileFeedback(`${data.discrepancies.length} exchange discrepancy item(s) flagged.`);
      } else {
        setOptionsReconcileFeedback(`Futures + Options (${optionsLabMode}) parity verified.`);
      }
    } catch (err: any) {
      setOptionsReconcileFeedback(err?.message || 'Reconcile request failed.');
    } finally {
      setIsReconcilingOptions(false);
    }
  }, [isReconcilingOptions, optionsLabMode, portfolioTelemetry]);

  const renderBlockerActionButton = useCallback(
    (compactSize = false) => {
      const btnCls = compactSize
        ? 'px-2 py-0.5 rounded text-[10px] font-bold bg-[#0E1626] hover:bg-[#1B283E] border border-[#38BDF8]/50 text-[#38BDF8] inline-flex items-center gap-1 cursor-pointer shrink-0 disabled:opacity-50'
        : 'px-2.5 py-1 rounded-md text-[10.5px] font-bold bg-[#0E1626] hover:bg-[#1B283E] border border-[#38BDF8]/50 text-[#38BDF8] inline-flex items-center gap-1.5 cursor-pointer shrink-0 disabled:opacity-50';

      if (isLiveUnverified && onOpenSettings) {
        return (
          <button type="button" onClick={() => onOpenSettings()} className={btnCls}>
            <span>Open Settings</span>
          </button>
        );
      }
      if (!isOptionsAutoArmed || !autoPilotEvaluation.blockReason) return null;

      const stage = autoPilotEvaluation.blockStage || '';
      if (stage === 'RECOVERY_REQUIRED') {
        return (
          <button
            type="button"
            disabled={isRecoveringExit}
            onClick={() => void retryRecoveryExit()}
            className={btnCls}
          >
            <RefreshCw className={`w-3 h-3 ${isRecoveringExit ? 'animate-spin' : ''}`} />
            <span>{isRecoveringExit ? 'Retrying...' : 'Retry Exit'}</span>
          </button>
        );
      }
      if (stage === 'SPREAD_GUARD' || stage === 'STALE_QUOTE' || stage === 'ANALYZING') {
        const refreshUnderlying = resolveSupportedOptionsUnderlying(selectedSymbol);
        if (!refreshUnderlying) return null;
        return (
          <button
            type="button"
            disabled={isLoadingLiveChain}
            onClick={() =>
              void fetchLiveIronCondorChain(
                refreshUnderlying,
                activeRoutedSetup?.expiryDdMmYy,
                undefined,
                undefined,
                effectiveResolvedStrategy || selectedStrategyName
              )
            }
            className={btnCls}
          >
            <RefreshCw className={`w-3 h-3 ${isLoadingLiveChain ? 'animate-spin' : ''}`} />
            <span>{isLoadingLiveChain ? 'Refreshing...' : 'Refresh Chain'}</span>
          </button>
        );
      }
      if (stage === 'DUPLICATE_LOCK') {
        const lockUnderlying = optionsLockSnapshot?.underlying;
        const activeOptUnderlying = resolveSupportedOptionsUnderlying(selectedSymbol);
        if (lockUnderlying && lockUnderlying !== activeOptUnderlying && onSelectSymbol) {
          return (
            <button
              type="button"
              onClick={() => onSelectSymbol(`${lockUnderlying}USDT`)}
              className={btnCls}
            >
              <span>View {lockUnderlying}</span>
            </button>
          );
        }
        return (
          <button
            type="button"
            onClick={() => window.dispatchEvent(new CustomEvent('delta-open-unified-audit'))}
            className={btnCls}
          >
            <span>Unified Audit</span>
          </button>
        );
      }
      if (stage === 'DAILY_GUARD' || stage === 'COOLDOWN' || stage === 'HOURLY_CAP') {
        return (
          <button
            type="button"
            onClick={() => {
              setActiveDiagnosticTab('PREFLIGHT');
              setTimeout(() => {
                document.getElementById('options-diagnostics-drawer')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
              }, 50);
            }}
            className={btnCls}
          >
            <span>Inspect Gates</span>
          </button>
        );
      }
      if (stage === 'API_KEYS_REQUIRED' && onOpenSettings) {
        return (
          <button type="button" onClick={() => onOpenSettings()} className={btnCls}>
            <span>Open Settings</span>
          </button>
        );
      }
      return (
        <button
          type="button"
          disabled={isReconcilingOptions}
          onClick={() => void handleRunOptionsReconcile()}
          className={btnCls}
        >
          <RefreshCw className={`w-3 h-3 ${isReconcilingOptions ? 'animate-spin' : ''}`} />
          <span>Reconcile</span>
        </button>
      );
    },
    [
      isLiveUnverified,
      onOpenSettings,
      isOptionsAutoArmed,
      autoPilotEvaluation.blockReason,
      autoPilotEvaluation.blockStage,
      effectiveResolvedStrategy,
      isRecoveringExit,
      retryRecoveryExit,
      isLoadingLiveChain,
      fetchLiveIronCondorChain,
      selectedSymbol,
      activeRoutedSetup?.expiryDdMmYy,
      selectedStrategyName,
      optionsLockSnapshot?.underlying,
      onSelectSymbol,
      isReconcilingOptions,
      handleRunOptionsReconcile,
    ]
  );

  // Live market ticker with automatic pair resolution
  const curMarket = getMarketTicker(markets, selectedSymbol);
  const livePrice = curMarket.markPrice;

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

  const selectedTemplate = allStrategies.find((s) => s.name === selectedStrategyName) || allStrategies[10];

  const selectedBaseSymbol = extractPairBaseSymbol(selectedSymbol);
  const supportedUnderlying = resolveSupportedOptionsUnderlying(selectedSymbol);
  const isOptionsSupportedForSymbol = supportedUnderlying !== null;
  const selectedUnderlyingCode = supportedUnderlying || selectedBaseSymbol;
  const btcSwitchSymbol = useMemo(() => {
    const keys = Object.keys(markets);
    return keys.find((s) => extractPairBaseSymbol(s) === 'BTC') || 'BTCUSDT';
  }, [markets]);
  const ethSwitchSymbol = useMemo(() => {
    const keys = Object.keys(markets);
    return keys.find((s) => extractPairBaseSymbol(s) === 'ETH') || 'ETHUSDT';
  }, [markets]);

  const rawActivePos =
    !isLiveUnverified && activePosition && activePosition.status === 'ACTIVE' ? activePosition : null;
  const rawActivePosUnderlying = rawActivePos ? getOptionPositionUnderlying(rawActivePos) : '';
  const pos =
    supportedUnderlying &&
    rawActivePos &&
    (!rawActivePosUnderlying || rawActivePosUnderlying === supportedUnderlying)
      ? rawActivePos
      : null;
  const otherPairActivePos =
    rawActivePos && rawActivePosUnderlying && rawActivePosUnderlying !== supportedUnderlying
      ? rawActivePos
      : null;
  const otherPairSwitchSymbol = useMemo(() => {
    if (!rawActivePosUnderlying) return null;
    const match = Object.keys(markets).find(
      (sym) => extractPairBaseSymbol(sym) === rawActivePosUnderlying
    );
    return match || `${rawActivePosUnderlying}USDT`;
  }, [rawActivePosUnderlying, markets]);

  const isSingleLegStrategyActive =
    isSingleLegSelected || isSingleLegOptionStrategy(selectedStrategyName);

  const activeSingleLegSizing = useMemo(() => {
    if (!isSingleLegStrategyActive) return null;
    if (
      supportedUnderlying &&
      liveSingleLegSetup &&
      liveSingleLegSetup.underlying === supportedUnderlying &&
      liveSingleLegSetup.strategyName === selectedStrategyName
    ) {
      return calculateSingleLegRiskSizing({
        accountBalanceUsd: liveAvailableEquityUsd,
        riskPercent: singleLegRiskPercent,
        entryPremium: liveSingleLegSetup.entryPremium,
        contractMultiplier: liveSingleLegSetup.contractMultiplier,
      });
    }
    return singleLegSizingPreview;
  }, [
    isSingleLegStrategyActive,
    supportedUnderlying,
    liveSingleLegSetup,
    selectedStrategyName,
    liveAvailableEquityUsd,
    singleLegRiskPercent,
    singleLegSizingPreview,
  ]);

  // Push live chain snapshots & Spread Guard telemetry directly into the hook's authoritative 7/7 evaluator & auto-dispatcher
  useEffect(() => {
    const parseDdMmYyToUtcMs = (ddMmYy?: string): number | undefined => {
      const clean = String(ddMmYy || '').trim();
      if (!/^\d{6}$/.test(clean)) return undefined;
      const dd = Number(clean.slice(0, 2));
      const mm = Number(clean.slice(2, 4));
      const yy = 2000 + Number(clean.slice(4, 6));
      if (!dd || !mm) return undefined;
      return Date.UTC(yy, mm - 1, dd, 12, 0, 0, 0);
    };

    const telemetryUnderlying = resolveSupportedOptionsUnderlying(selectedSymbol);
    const matchingIc =
      telemetryUnderlying && liveIronCondorSetup && liveIronCondorSetup.underlying === telemetryUnderlying
        ? liveIronCondorSetup
        : null;
    const matchingDebit =
      telemetryUnderlying && liveDebitSpreadSetup && liveDebitSpreadSetup.underlying === telemetryUnderlying
        ? liveDebitSpreadSetup
        : null;
    const matchingSingle =
      telemetryUnderlying && liveSingleLegSetup && liveSingleLegSetup.underlying === telemetryUnderlying
        ? liveSingleLegSetup
        : null;

    updateLiveChainTelemetry({
      underlying: telemetryUnderlying || 'BTC',
      strategyName: selectedStrategyName,
      ironCondor: matchingIc
        ? {
            underlying: matchingIc.underlying,
            expiryDisplay: matchingIc.expiryDisplay,
            expiryDdMmYy: matchingIc.expiryDdMmYy,
            expiryTimestampMs: parseDdMmYyToUtcMs(matchingIc.expiryDdMmYy),
            lots: matchingIc.lots,
            maxDefinedLossUsd: matchingIc.maxDefinedLossUsd,
            netCreditUsd: matchingIc.netCreditUsd,
            maxLegSpreadPct: matchingIc.maxLegSpreadPct,
            liquidityGuardPassed: matchingIc.liquidityGuardPassed,
            spotPrice: matchingIc.spotPrice,
            fetchedAt: matchingIc.fetchedAt,
            legs: buildOptionLegsFromLiveIronCondor(matchingIc),
          }
        : null,
      debitSpread: matchingDebit
        ? {
            strategyName: matchingDebit.strategyName,
            underlying: matchingDebit.underlying,
            expiryDisplay: matchingDebit.expiryDisplay,
            expiryDdMmYy: matchingDebit.expiryDdMmYy,
            expiryTimestampMs: parseDdMmYyToUtcMs(matchingDebit.expiryDdMmYy),
            lots: matchingDebit.lots,
            maxDefinedLossUsd: matchingDebit.maxDefinedLossUsd,
            maxLegSpreadPct: matchingDebit.maxLegSpreadPct,
            liquidityGuardPassed: matchingDebit.liquidityGuardPassed,
            spotPrice: matchingDebit.spotPrice,
            fetchedAt: matchingDebit.fetchedAt,
            legs: buildOptionLegsFromLiveDebitSpread(matchingDebit),
          }
        : null,
      singleLeg: matchingSingle
        ? {
            strategyName: matchingSingle.strategyName,
            underlying: matchingSingle.underlying,
            expiryDisplay: matchingSingle.expiryDisplay,
            expiryDdMmYy: matchingSingle.expiryDdMmYy,
            expiryTimestampMs: parseDdMmYyToUtcMs(matchingSingle.expiryDdMmYy),
            lots: activeSingleLegSizing?.lots ?? matchingSingle.lots,
            maxDefinedLossUsd:
              activeSingleLegSizing?.maxDefinedLossUsd ?? matchingSingle.maxDefinedLossUsd,
            canExecute: Boolean(activeSingleLegSizing?.canExecute ?? matchingSingle.canExecute),
            blockReason: activeSingleLegSizing?.blockReason ?? matchingSingle.blockReason ?? null,
            maxLegSpreadPct: matchingSingle.maxLegSpreadPct,
            liquidityGuardPassed: matchingSingle.liquidityGuardPassed,
            spotPrice: matchingSingle.spotPrice,
            fetchedAt: matchingSingle.fetchedAt,
            legs: buildOptionLegFromLiveSingleLeg(
              matchingSingle,
              activeSingleLegSizing?.lots ?? matchingSingle.lots
            ),
          }
        : null,
      chainError: telemetryUnderlying ? liveChainError : `Options unavailable for ${extractPairBaseSymbol(selectedSymbol)} — switch to BTC/ETH`,
      isLoading: telemetryUnderlying ? isLoadingLiveChain : false,
    });
  }, [
    selectedSymbol,
    selectedStrategyName,
    liveIronCondorSetup,
    liveDebitSpreadSetup,
    liveSingleLegSetup,
    activeSingleLegSizing,
    liveChainError,
    isLoadingLiveChain,
    updateLiveChainTelemetry,
    buildOptionLegsFromLiveIronCondor,
    buildOptionLegsFromLiveDebitSpread,
    buildOptionLegFromLiveSingleLeg,
  ]);

  // Synthesize position for selected strategy preview when in PREVIEW mode
  // Zero Pre-Execution Projection Rule: Do not populate theoretical returns on staged/unfilled option spreads
  const previewPosition = useMemo((): OptionStrategyPosition => {
    const tmpl = selectedTemplate;
    const isSingleLegTmpl = isSingleLegOptionStrategy(tmpl.name);
    const maxPreviewLegs =
      tmpl.name === 'Iron Condor' || tmpl.name === 'Iron Butterfly'
        ? 4
        : isSingleLegTmpl
        ? 1
        : 2;
    const isRatio = /Ratio/i.test(tmpl.name);
    const unifiedLots = isSingleLegTmpl
      ? Math.max(0, Number(activeSingleLegSizing?.lots ?? 0))
      : Math.max(1, Math.round(basketLots));
    const useRoutedOverride =
      Boolean(activeRoutedSetup) &&
      activeRoutedSetup!.strategyName === tmpl.name;
    const effectiveExpiryForPreview = useRoutedOverride
      ? activeRoutedSetup!.expiryInfo
      : selectedExpiryCycle;
    const useLiveChainIronCondor =
      Boolean(supportedUnderlying) &&
      tmpl.name === 'Iron Condor' &&
      Boolean(liveIronCondorSetup) &&
      liveIronCondorSetup!.underlying === supportedUnderlying;
    const useLiveChainDebitSpread =
      Boolean(supportedUnderlying) &&
      (tmpl.name === 'Bull Call Spread' || tmpl.name === 'Bear Put Spread') &&
      Boolean(liveDebitSpreadSetup) &&
      liveDebitSpreadSetup!.underlying === supportedUnderlying &&
      liveDebitSpreadSetup!.strategyName === tmpl.name;
    const useLiveChainSingleLeg =
      Boolean(supportedUnderlying) &&
      isSingleLegTmpl &&
      Boolean(liveSingleLegSetup) &&
      liveSingleLegSetup!.underlying === supportedUnderlying &&
      liveSingleLegSetup!.strategyName === tmpl.name;

    const rawLegs = useLiveChainIronCondor && liveIronCondorSetup
      ? buildOptionLegsFromLiveIronCondor(liveIronCondorSetup)
      : useLiveChainDebitSpread && liveDebitSpreadSetup
      ? buildOptionLegsFromLiveDebitSpread(liveDebitSpreadSetup)
      : useLiveChainSingleLeg && liveSingleLegSetup
      ? buildOptionLegFromLiveSingleLeg(liveSingleLegSetup, activeSingleLegSizing?.lots)
      : generateLegsForStrategy
      ? generateLegsForStrategy(tmpl.name, curMarket.markPrice, effectiveExpiryForPreview)
          .slice(0, maxPreviewLegs)
          .map((l) => {
            let nextStrike = l.strike;
            let nextLots = isRatio
              ? Math.max(1, Math.round(l.contracts || 1))
              : isSingleLegTmpl
              ? Math.max(0, Number(activeSingleLegSizing?.lots ?? 0))
              : unifiedLots;
            let nextSym = l.symbol;
            if (useRoutedOverride && activeRoutedSetup) {
              nextLots = activeRoutedSetup.recommendedLots;
              if (activeRoutedSetup.strategyName === 'Iron Condor') {
                if (l.action === 'SELL' && l.type === 'PUT') nextStrike = activeRoutedSetup.shortPutStrike;
                if (l.action === 'SELL' && l.type === 'CALL') nextStrike = activeRoutedSetup.shortCallStrike;
                if (l.action === 'BUY' && l.type === 'PUT' && activeRoutedSetup.longPutStrike) {
                  nextStrike = activeRoutedSetup.longPutStrike;
                }
                if (l.action === 'BUY' && l.type === 'CALL' && activeRoutedSetup.longCallStrike) {
                  nextStrike = activeRoutedSetup.longCallStrike;
                }
              } else if (activeRoutedSetup.strategyName === 'Short Straddle') {
                if (l.type === 'PUT') nextStrike = activeRoutedSetup.shortPutStrike;
                if (l.type === 'CALL') nextStrike = activeRoutedSetup.shortCallStrike;
              }
              nextSym = `${l.type === 'CALL' ? 'C' : 'P'}-${activeRoutedSetup.underlying}-${nextStrike}-${activeRoutedSetup.expiryDdMmYy}`;
            }
            return {
              ...l,
              strike: nextStrike,
              contracts: nextLots,
              symbol: nextSym,
              expiry: useRoutedOverride ? activeRoutedSetup!.expiryInfo.display : l.expiry,
              dte: useRoutedOverride ? activeRoutedSetup!.expiryInfo.dte : l.dte,
            };
          })
      : (pos?.legs || []);
    const legs = decorateLegsWithTpSl ? decorateLegsWithTpSl(rawLegs) : rawLegs;
    return {
      id: `preview-${tmpl.name}`,
      strategyName: tmpl.name,
      category: tmpl.category,
      symbol: selectedSymbol,
      underlyingPrice:
        useLiveChainIronCondor && liveIronCondorSetup
          ? liveIronCondorSetup.spotPrice
          : useLiveChainDebitSpread && liveDebitSpreadSetup
          ? liveDebitSpreadSetup.spotPrice
          : useLiveChainSingleLeg && liveSingleLegSetup
          ? liveSingleLegSetup.spotPrice
          : curMarket.markPrice,
      entryUnderlyingPrice:
        useLiveChainIronCondor && liveIronCondorSetup
          ? liveIronCondorSetup.spotPrice
          : useLiveChainDebitSpread && liveDebitSpreadSetup
          ? liveDebitSpreadSetup.spotPrice
          : useLiveChainSingleLeg && liveSingleLegSetup
          ? liveSingleLegSetup.spotPrice
          : curMarket.markPrice,
      marketOutlook: tmpl.marketOutlook,
      volatilityOutlook: tmpl.volatilityOutlook,
      confidence: 92,
      signalStrength: 'Strong',
      lotSize:
        useLiveChainIronCondor && liveIronCondorSetup
          ? liveIronCondorSetup.lots
          : useLiveChainDebitSpread && liveDebitSpreadSetup
          ? liveDebitSpreadSetup.lots
          : useLiveChainSingleLeg && activeSingleLegSizing
          ? activeSingleLegSizing.lots
          : unifiedLots,
      leverage: effectiveGlobalLeverage,
      marginMode,
      maxProfitTargetPercent: optionsProfitTargetPct,
      currentProfitPercent: 0,
      netPremiumCollectedOrPaid:
        useLiveChainIronCondor && liveIronCondorSetup
          ? liveIronCondorSetup.netCreditUsd
          : useLiveChainDebitSpread && liveDebitSpreadSetup
          ? -liveDebitSpreadSetup.netDebitUsd
          : isSingleLegTmpl && activeSingleLegSizing
          ? -activeSingleLegSizing.maxDefinedLossUsd
          : 0,
      unrealisedPnlUsd: 0,
      realisedPnlUsd: 0,
      maxRiskUsd:
        useLiveChainIronCondor && liveIronCondorSetup
          ? liveIronCondorSetup.maxDefinedLossUsd
          : useLiveChainDebitSpread && liveDebitSpreadSetup
          ? liveDebitSpreadSetup.maxDefinedLossUsd
          : isSingleLegTmpl && activeSingleLegSizing
          ? activeSingleLegSizing.maxDefinedLossUsd
          : 0,
      maxProfitUsd:
        useLiveChainIronCondor && liveIronCondorSetup
          ? liveIronCondorSetup.netCreditUsd
          : useLiveChainDebitSpread && liveDebitSpreadSetup
          ? liveDebitSpreadSetup.maxProfitUsd
          : isSingleLegTmpl && activeSingleLegSizing
          ? activeSingleLegSizing.fullDefinedTwoRProfitUsd
          : 0,
      legs,
      greeks: pos?.greeks || {
        netDelta: currentGreeksReport.netDelta ?? 0,
        netGamma: currentGreeksReport.netGamma ?? 0,
        netTheta: currentGreeksReport.netTheta ?? 0,
        netVega: currentGreeksReport.netVega ?? 0,
        averageIv: currentGreeksReport.averageIvPct ?? 0,
        thetaStatus: currentGreeksReport.thetaStatus === 'Unavailable' ? 'Neutral' : currentGreeksReport.thetaStatus,
        vegaStatus: currentGreeksReport.vegaStatus === 'Unavailable' ? 'Healthy' : currentGreeksReport.vegaStatus,
        dataConfidence: currentGreeksReport.dataConfidence,
        missingGreeksLegs: currentGreeksReport.missingGreeksLegs,
      },
      riskStatus: 'Normal',
      marginStatus: 'Safe',
      rollingRequired: false,
      expiryStatus: 'Healthy',
      openedAt: Date.now(),
      status: 'CLOSED_INTELLIGENCE',
      aiVerdict: useLiveChainIronCondor && liveIronCondorSetup
        ? `LIVE CHAIN 4-LEG IRON CONDOR (${liveIronCondorSetup.underlying} ${liveIronCondorSetup.expiryDdMmYy} · ${liveIronCondorSetup.lots} LOTS · Max Spread ${liveIronCondorSetup.maxLegSpreadPct}% · Net Credit $${liveIronCondorSetup.netCreditUsd.toFixed(2)}) — Ready for 2-Wave Maker Atomic deployment.`
        : useLiveChainDebitSpread && liveDebitSpreadSetup
        ? `LIVE CHAIN ${liveDebitSpreadSetup.strategyName.toUpperCase()} (${liveDebitSpreadSetup.underlying} ${liveDebitSpreadSetup.expiryDdMmYy} · ${liveDebitSpreadSetup.lots} LOTS · Max Spread ${liveDebitSpreadSetup.maxLegSpreadPct}% · Net Debit $${liveDebitSpreadSetup.netDebitUsd.toFixed(2)}) — Ready for 2-Wave Maker Atomic deployment.`
        : useLiveChainSingleLeg && liveSingleLegSetup && activeSingleLegSizing
        ? `LIVE CHAIN 1-LEG ${liveSingleLegSetup.strategyName.toUpperCase()} (${liveSingleLegSetup.leg.symbol} · ${activeSingleLegSizing.lots} LOTS @ ${activeSingleLegSizing.riskPercent}% CAP · Max Loss -$${activeSingleLegSizing.maxDefinedLossUsd.toFixed(2)} · 2R Target $${activeSingleLegSizing.suggestedTwoRTargetPremium.toFixed(2)})`
        : `STAGED STRUCTURE (${tmpl.name.toUpperCase()} · 1:1 BALANCED ${unifiedLots} CTS/LEG) — Awaiting Execution.`,
    };
  }, [selectedTemplate, generateLegsForStrategy, decorateLegsWithTpSl, viewMode === 'PREVIEW' ? curMarket.markPrice : 0, selectedSymbol, pos, selectedExpiryCycle, basketLots, effectiveGlobalLeverage, marginMode, optionsProfitTargetPct, activeRoutedSetup, liveIronCondorSetup, liveDebitSpreadSetup, liveSingleLegSetup, activeSingleLegSizing, buildOptionLegsFromLiveIronCondor, buildOptionLegsFromLiveDebitSpread, buildOptionLegFromLiveSingleLeg]);

  useEffect(() => {
    const nextSym = isSingleLegStrategyActive
      ? liveSingleLegSetup?.leg?.symbol || previewPosition?.legs?.[0]?.symbol || null
      : null;
    setPreviewSingleLegSymbol(nextSym);
  }, [isSingleLegStrategyActive, liveSingleLegSetup?.leg?.symbol, previewPosition?.legs, setPreviewSingleLegSymbol]);

  const displayPosition = useMemo(() => {
    const base = pos && viewMode === 'ACTIVE' ? pos : previewPosition;
    const legs = base.legs || [];
    const groupText = String(
      base.strategyGroupName || legs.find((l) => l.strategyGroupName)?.strategyGroupName || ''
    ).toLowerCase();
    let resolvedStrategyName: OptionStrategyName = base.strategyName;
    if (groupText.includes('iron butterfly')) {
      resolvedStrategyName = 'Iron Butterfly';
    } else if (groupText.includes('iron condor')) {
      resolvedStrategyName = 'Iron Condor';
    } else if (legs.length >= 3 && base.strategyName !== 'Iron Butterfly') {
      const shortCalls = legs.filter((l) => l.type === 'CALL' && l.action === 'SELL');
      const shortPuts = legs.filter((l) => l.type === 'PUT' && l.action === 'SELL');
      resolvedStrategyName =
        shortCalls.length === 1 && shortPuts.length === 1 && shortCalls[0].strike === shortPuts[0].strike
          ? 'Iron Butterfly'
          : 'Iron Condor';
    }
    return {
      ...base,
      strategyName: resolvedStrategyName,
      maxProfitTargetPercent: optionsProfitTargetPct,
      targetBasis,
      targetBasisValue: alternativeTargetValue,
      usedMarginUsd: base.usedMarginUsd ?? estimatedNetDebitUsd,
    };
  }, [pos, viewMode, previewPosition, optionsProfitTargetPct, targetBasis, alternativeTargetValue, estimatedNetDebitUsd]);

  const isLiveIronCondorPreview =
    Boolean(supportedUnderlying) &&
    !(pos && viewMode === 'ACTIVE') &&
    selectedStrategyName === 'Iron Condor' &&
    Boolean(liveIronCondorSetup) &&
    liveIronCondorSetup!.underlying === supportedUnderlying;
  const isLiveDebitSpreadPreview =
    Boolean(supportedUnderlying) &&
    !(pos && viewMode === 'ACTIVE') &&
    (selectedStrategyName === 'Bull Call Spread' || selectedStrategyName === 'Bear Put Spread') &&
    Boolean(liveDebitSpreadSetup) &&
    liveDebitSpreadSetup!.underlying === supportedUnderlying &&
    liveDebitSpreadSetup!.strategyName === selectedStrategyName;
  const isLiveSingleLegPreview =
    Boolean(supportedUnderlying) &&
    !(pos && viewMode === 'ACTIVE') &&
    isSingleLegStrategyActive &&
    Boolean(liveSingleLegSetup) &&
    liveSingleLegSetup!.underlying === supportedUnderlying &&
    liveSingleLegSetup!.strategyName === selectedStrategyName;

  const authoritativeBasketMarginUsd = useMemo<number>(() => {
    if (isLiveIronCondorPreview && liveIronCondorSetup) {
      return resolveAuthoritativeBasketMarginUsd({
        legs: liveIronCondorSetup.legs,
        netSpreadMarginPerLotUsd,
        explicitBasketMarginUsd: pos?.usedMarginUsd ?? estimatedNetDebitUsd,
      });
    }
    if (isLiveDebitSpreadPreview && liveDebitSpreadSetup) {
      return resolveAuthoritativeBasketMarginUsd({
        legs: liveDebitSpreadSetup.legs,
        netSpreadMarginPerLotUsd,
        explicitBasketMarginUsd: pos?.usedMarginUsd ?? estimatedNetDebitUsd,
      });
    }
    if (isLiveSingleLegPreview && liveSingleLegSetup) {
      return activeSingleLegSizing && activeSingleLegSizing.lots >= 1
        ? +activeSingleLegSizing.maxDefinedLossUsd.toFixed(2)
        : +liveSingleLegSetup.oneLotMaxLossUsd.toFixed(2);
    }
    return resolveAuthoritativeBasketMarginUsd({
      legs: (displayPosition?.legs || []).map((l) => ({ contracts: l.contracts })),
      netSpreadMarginPerLotUsd,
      explicitBasketMarginUsd: pos?.usedMarginUsd ?? estimatedNetDebitUsd,
    });
  }, [
    isLiveIronCondorPreview,
    liveIronCondorSetup,
    isLiveDebitSpreadPreview,
    liveDebitSpreadSetup,
    isLiveSingleLegPreview,
    liveSingleLegSetup,
    activeSingleLegSizing,
    displayPosition?.legs,
    netSpreadMarginPerLotUsd,
    pos?.usedMarginUsd,
    estimatedNetDebitUsd,
  ]);

  const unifiedPayoffMetrics = useMemo<OptionsPayoffMetrics>(() => {
    const legs = (displayPosition?.legs || []).map((l) => ({
      id: l.id,
      symbol: l.symbol,
      type: l.type,
      action: l.action,
      strike: l.strike,
      contracts: l.contracts,
      contractValue:
        Number(l.contractValue) > 0
          ? Number(l.contractValue)
          : /ETH/i.test(String(l.symbol || selectedSymbol))
          ? 0.01
          : 0.001,
      entryPremium: Number(l.entryPremium ?? l.premiumEntry ?? l.markPremium ?? l.premiumCurrent ?? 0),
      markPremium: Number(l.markPremium ?? l.premiumCurrent ?? l.entryPremium ?? l.premiumEntry ?? 0),
      bestBid: l.bestBid,
      bestAsk: l.bestAsk,
      feePaidUsd: l.feesUsd,
      pnlSource: l.pnlSource,
    }));
    return computeOptionsPayoffMetrics({
      legs,
      currentSpot: pos && viewMode === 'ACTIVE' ? (pos.underlyingPrice || curMarket.markPrice) : curMarket.markPrice,
      targetPct: optionsProfitTargetPct,
      targetBasis,
      alternativeTargetValue,
      marginRequiredUsd: authoritativeBasketMarginUsd,
      availableMarginUsd: liveAvailableEquityUsd,
    });
  }, [
    displayPosition?.legs,
    selectedSymbol,
    pos,
    viewMode,
    curMarket.markPrice,
    optionsProfitTargetPct,
    targetBasis,
    alternativeTargetValue,
    authoritativeBasketMarginUsd,
    liveAvailableEquityUsd,
  ]);

  const handleCancelLegacyOptionSl = useCallback(async () => {
    if (isCancellingOptionSl) return;
    setIsCancellingOptionSl(true);
    try {
      const creds = getStoredDeltaCredentials();
      const legSymbols = (pos?.legs || [])
        .map((l) => l.symbol)
        .filter((s): s is string => typeof s === 'string' && s.trim().length > 0);
      const res = await cancelLegacyDeltaOptionStopLosses(
        {
          mode: optionsLabMode,
          ...(legSymbols.length > 0 ? { symbols: legSymbols } : {}),
        },
        creds
      );
      if (res.ok) {
        const msg =
          res.message ||
          (res.cancelledCount > 0
            ? `Cancelled ${res.cancelledCount} legacy option SL order(s) — SL: NONE enforced.`
            : '0 legacy option SL orders found — SL: NONE verified.');
        onSendNotification('Option SL Cleanup', msg, 'RISK');
      } else {
        onSendNotification('Option SL Cleanup Failed', res.error || 'Could not cancel legacy option SL orders.', 'RISK');
      }
    } finally {
      setIsCancellingOptionSl(false);
    }
  }, [isCancellingOptionSl, pos, optionsLabMode, onSendNotification]);

  // Real-time INR-first PnL telemetry calculations (Zero Pre-Execution Projection when pos === null)
  // Uses the single authoritative fee-inclusive helper shared with LIVE PRICE & TAKE PROFIT TRACKER.
  const isStrategyActive = pos !== null && pos.legs && pos.legs.length > 0;

  const rawActiveRealisedUsd = isLiveUnverified ? 0 : pos ? pos.realisedPnlUsd : sessionRealisedPnlUsd;

  const activeUnrealisedUsd = !isLiveUnverified && isStrategyActive
    ? resolveAuthoritativeOptionBasketNetPnlUsd(pos, unifiedPayoffMetrics, true)
    : 0;
  const activeRealisedUsd = isStrategyActive ? rawActiveRealisedUsd : (sessionRealisedPnlUsd || 0);

  // GLOBAL PNL SYNCHRONIZATION WITH PORTFOLIOCONTEXT (exact fee-inclusive net MTM parity with Header Net P&L)
  useEffect(() => {
    if (isLiveUnverified) {
      setOptionsPnl(0, 0);
      return;
    }
    if (pos && pos.status === 'ACTIVE') {
      setOptionsPnl(activeUnrealisedUsd, sessionRealisedPnlUsd || 0);
      return;
    }
    if (activePosition && activePosition.status === 'ACTIVE') {
      const otherPairMtm = resolveAuthoritativeOptionBasketNetPnlUsd(
        activePosition,
        activePosition.payoffMetrics,
        true
      );
      setOptionsPnl(otherPairMtm, sessionRealisedPnlUsd || 0);
      return;
    }
    setOptionsPnl(0, sessionRealisedPnlUsd || 0);
  }, [
    isLiveUnverified,
    pos,
    activePosition,
    activeUnrealisedUsd,
    sessionRealisedPnlUsd,
    setOptionsPnl,
  ]);

  const totalNetPnlUsd = +(activeUnrealisedUsd + activeRealisedUsd).toFixed(4);
  const maxRiskUsdVal = !isLiveUnverified && pos ? pos.maxRiskUsd : 0;

  const liveMtmFormatted = formatInrFirstPnl(activeUnrealisedUsd, liveUsdInrRate, { showPlusSign: true });
  const netPnlFormatted = formatInrFirstPnl(totalNetPnlUsd, liveUsdInrRate, { showPlusSign: true });
  const activeFeesAndCashflowsUsd = !isLiveUnverified
    ? pos?.totalFeesAndCashflowsUsd ??
      optionsEngine.liveFeesAndCashflowsUsd ??
      portfolioTelemetry.totalFeesAndCashflowsUsd ??
      0
    : 0;
  const auditCashflowsFormatted = formatInrFirstPnl(
    portfolioTelemetry.totalFeesAndCashflowsUsd ?? activeFeesAndCashflowsUsd,
    liveUsdInrRate,
    { showPlusSign: true, showApproxSymbol: false }
  );

  const underlyingCode = supportedUnderlying || selectedBaseSymbol;

  const resolvedExpiryPolicy = useMemo(
    () => optionsEngine.resolvedExpiryPolicy || resolveOptionsLabTargetExpiry(Date.now()),
    [optionsEngine.resolvedExpiryPolicy, standardExpiries]
  );

  const activeSingleLegContractSym = isSingleLegStrategyActive
    ? String(liveSingleLegSetup?.leg?.symbol || previewPosition?.legs?.[0]?.symbol || '').trim().toUpperCase()
    : '';

  const activePosMatchesSelected = Boolean(
    rawActivePos &&
      rawActivePos.status === 'ACTIVE' &&
      (activeSingleLegContractSym
        ? hasOpenOptionForSymbol(
            [
              {
                symbol: rawActivePos.symbol,
                contract_type: 'call_options',
                legs: rawActivePos.legs,
                mode: rawActivePos.mode || optionsLabMode,
              },
            ],
            activeSingleLegContractSym,
            optionsLabMode,
            optionsLabMode,
            [activeSingleLegContractSym]
          )
        : !rawActivePos.symbol ||
          getOptionPositionUnderlying({ symbol: rawActivePos.symbol }) === underlyingCode ||
          (rawActivePos.legs || []).some(
            (l) => getOptionPositionUnderlying({ symbol: l.symbol }) === underlyingCode
          ))
  );
  const liveOptMatchesSelected = Boolean(
    liveOptionPositions &&
      (activeSingleLegContractSym
        ? hasOpenOptionForSymbol(
            liveOptionPositions,
            activeSingleLegContractSym,
            'LIVE',
            'LIVE',
            [activeSingleLegContractSym]
          )
        : liveOptionPositions.some((p) => getOptionPositionUnderlying(p) === underlyingCode))
  );
  const isSingleStrategyLocked = Boolean(
    optionsEngine.isSinglePositionLocked ||
      activePosMatchesSelected ||
      liveOptMatchesSelected
  );
  const activePerSymbolLockMsg =
    isSingleLegStrategyActive && activeSingleLegContractSym
      ? formatOptionPerSymbolLockMsg(activeSingleLegContractSym, optionsLabMode)
      : singleStrategyLockMessage ||
        formatOptionPerSymbolLockMsg(selectedSymbol, optionsLabMode);

  // Default 0-DTE when >= 12h remain before today's 12:00 UTC settlement; automatically roll to 2-DTE when < 12h remain
  const expiryOptions = useMemo(() => {
    const targetExp = resolvedExpiryPolicy.expiry;
    const raw = [
      { label: resolvedExpiryPolicy.rolledTo2Dte ? '2-DTE' : '0-DTE', cycle: targetExp },
      { label: 'Wk', cycle: standardExpiries.currentWeek },
      { label: '2W', cycle: standardExpiries.nextWeek },
      { label: 'Mo', cycle: standardExpiries.monthly },
    ]
      .filter((item): item is { label: string; cycle: OptionsExpiryInfo } => item.cycle !== null)
      .filter((item) => isOptionsLabExpiryAllowed(item.cycle.timestamp));
    return raw.filter((item, idx, arr) => arr.findIndex((other) => other.cycle.dateStr === item.cycle.dateStr) === idx);
  }, [standardExpiries, resolvedExpiryPolicy]);

  const isSelectedExpiryTooClose = useMemo(
    () => !isOptionsLabExpiryAllowed(selectedExpiryCycle.timestamp),
    [selectedExpiryCycle.timestamp]
  );

  const preFlightPassedCount = autoPilotEvaluation.preFlightPassedCount;

  const totalRollCount = useMemo(
    () => Object.values(optionsRollCountByGroup || {}).reduce((acc, v) => acc + Number(v || 0), 0),
    [optionsRollCountByGroup]
  );

  const strikeBounds = useMemo(() => {
    const strikes = (displayPosition.legs || []).map((l) => Number(l.strike || 0)).filter((s) => s > 0);
    if (strikes.length === 0) return null;
    return { min: Math.min(...strikes), max: Math.max(...strikes) };
  }, [displayPosition.legs]);

  const handleDeployPrimaryStrategy = () => {
    if (isSingleStrategyLocked) {
      onSendNotification('Per-Symbol Options Lock', activePerSymbolLockMsg, 'RISK');
      return;
    }
    const targetExpiry = isSelectedExpiryTooClose ? resolvedExpiryPolicy.expiry : selectedExpiryCycle;
    if (isSelectedExpiryTooClose) {
      setSelectedExpiryCycle(targetExpiry);
    }
    if (selectedStrategyName === 'Long Call' || selectedStrategyName === 'Long Put') {
      if (!activeSingleLegSizing || !activeSingleLegSizing.canExecute || activeSingleLegSizing.lots < 1) {
        onSendNotification(
          'Single-Leg Risk Cap Blocked',
          activeSingleLegSizing?.blockReason || 'Risk exceeds 2% cap for 1 lot',
          'RISK'
        );
        return;
      }
      const singleLegs =
        liveSingleLegSetup &&
        liveSingleLegSetup.underlying === underlyingCode &&
        liveSingleLegSetup.strategyName === selectedStrategyName
          ? buildOptionLegFromLiveSingleLeg(liveSingleLegSetup, activeSingleLegSizing.lots)
          : previewPosition.legs.slice(0, 1).map((l) => ({
              ...l,
              action: 'BUY' as const,
              contracts: activeSingleLegSizing.lots,
            }));
      void executeStrategy(selectedStrategyName, 'MANUAL', {
        legs: singleLegs,
        lots: activeSingleLegSizing.lots,
        riskPercent: singleLegRiskPercent,
        expiryInfo: targetExpiry,
        maxRiskUsd: activeSingleLegSizing.maxDefinedLossUsd,
      });
    } else if (selectedStrategyName === 'Iron Condor' && liveIronCondorSetup && liveIronCondorSetup.underlying === underlyingCode) {
      const customLegs = buildOptionLegsFromLiveIronCondor(liveIronCondorSetup);
      void executeStrategy('Iron Condor', 'MANUAL', {
        legs: customLegs,
        lots: liveIronCondorSetup.lots,
        expiryInfo: targetExpiry,
        maxRiskUsd: liveIronCondorSetup.maxDefinedLossUsd,
        netCreditUsd: liveIronCondorSetup.netCreditUsd,
      });
    } else if (
      (selectedStrategyName === 'Bull Call Spread' || selectedStrategyName === 'Bear Put Spread') &&
      liveDebitSpreadSetup &&
      liveDebitSpreadSetup.underlying === underlyingCode &&
      liveDebitSpreadSetup.strategyName === selectedStrategyName
    ) {
      const customLegs = buildOptionLegsFromLiveDebitSpread(liveDebitSpreadSetup);
      void executeStrategy(selectedStrategyName, 'MANUAL', {
        legs: customLegs,
        lots: liveDebitSpreadSetup.lots,
        expiryInfo: targetExpiry,
        maxRiskUsd: liveDebitSpreadSetup.maxDefinedLossUsd,
      });
    } else if (activeRoutedSetup && selectedStrategyName === 'Iron Condor') {
      const safeExpiry = isOptionsLabExpiryAllowed(activeRoutedSetup.expiryInfo.timestamp)
        ? activeRoutedSetup.expiryInfo
        : resolvedExpiryPolicy.expiry;
      void executeStrategy('Iron Condor', 'MANUAL', {
        lots: activeRoutedSetup.recommendedLots,
        expiryInfo: safeExpiry,
      });
    } else {
      void executeStrategy(selectedStrategyName, 'MANUAL', { expiryInfo: targetExpiry });
    }
    if (activeRoutedSetup) {
      setActiveRoutedSetup(null);
    }
  };

  const hasPhantomWarning =
    hasPhantomLocalPosition ||
    (optionsLabMode === 'LIVE' &&
      Boolean(pos) &&
      portfolioTelemetry.positions.length === 0 &&
      (liveOptionPositions?.length || 0) === 0 &&
      Boolean(pos?.legs.some((l) => !l.orderId)));

  const toggleDiagnosticTab = (
    tab: 'GREEKS' | 'LIQUIDITY' | 'DNA' | 'AI_ANALYST' | 'PREFLIGHT' | 'PRESETS' | 'AUDIT'
  ) => {
    setActiveDiagnosticTab((prev) => (prev === tab ? null : tab));
  };

  if (sidebarCompact) {
    if (!isOptionsSupportedForSymbol) {
      return (
        <div
          id="options-sidebar-compact"
          className="w-full min-w-0 max-w-full rounded-xl bg-[#0E1626] border border-[#23324B] p-4 space-y-3"
        >
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="w-4 h-4 text-[#F59E0B] shrink-0 mt-0.5" />
            <div className="space-y-1 min-w-0">
              <div className="text-xs font-bold text-[#F8FAFC]">
                Options unavailable for {selectedBaseSymbol} — switch to BTC/ETH
              </div>
              <p className="text-[11px] text-[#94A3B8] leading-snug">
                Delta Exchange India options chains and active leg panels are only available for BTC and ETH.
              </p>
            </div>
          </div>
          {onSelectSymbol && (
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => onSelectSymbol(btcSwitchSymbol)}
                className="px-2.5 py-1.5 rounded-md bg-[#1B283E] hover:bg-[#23324B] border border-[#38BDF8]/40 text-[11px] font-mono font-bold text-[#38BDF8] cursor-pointer transition-colors"
              >
                Switch to BTC
              </button>
              <button
                type="button"
                onClick={() => onSelectSymbol(ethSwitchSymbol)}
                className="px-2.5 py-1.5 rounded-md bg-[#1B283E] hover:bg-[#23324B] border border-[#38BDF8]/40 text-[11px] font-mono font-bold text-[#38BDF8] cursor-pointer transition-colors"
              >
                Switch to ETH
              </button>
            </div>
          )}
        </div>
      );
    }

    const activeSpot =
      pos && viewMode === 'ACTIVE'
        ? pos.underlyingPrice || curMarket.markPrice
        : curMarket.markPrice;
    const isPosActive = Boolean(pos && viewMode === 'ACTIVE');

    return (
      <div
        id="options-sidebar-compact"
        className="w-full min-w-0 max-w-full space-y-3 overflow-x-hidden"
      >
        {otherPairActivePos && !pos && (
          <div className="px-2.5 py-2 rounded-lg bg-[#0E1626] border border-[#38BDF8]/40 flex flex-wrap items-center justify-between gap-2 text-[10.5px]">
            <span className="text-[#94A3B8]">No Active {underlyingCode} Position ($0.00)</span>
            {onSelectSymbol && otherPairSwitchSymbol ? (
              <button
                type="button"
                onClick={() => onSelectSymbol(otherPairSwitchSymbol)}
                className="px-2 py-0.5 rounded bg-[#1B283E] hover:bg-[#23324B] border border-[#38BDF8]/40 text-[#38BDF8] font-mono font-semibold whitespace-nowrap cursor-pointer transition-colors"
              >
                Active position on {rawActivePosUnderlying}USD (Switch to {rawActivePosUnderlying})
              </button>
            ) : (
              <span className="px-2 py-0.5 rounded bg-[#1B283E] border border-[#38BDF8]/30 text-[#38BDF8] font-mono whitespace-nowrap">
                Active position on {rawActivePosUnderlying}USD
              </span>
            )}
          </div>
        )}
        {/* 1. Live Price & Take Profit Tracker */}
        <OptionsLivePriceTracker
          position={displayPosition}
          currentSpot={activeSpot}
          currencyPrefix={currencyPrefix}
          usdInrRate={liveUsdInrRate}
          isPositionActive={isPosActive}
          onUpdateProfitTargetPct={(pct) => void setOptionsProfitTargetPct(pct)}
          payoffMetrics={unifiedPayoffMetrics}
          compact
        />

        {/* 2. Options Lab Risk Gates */}
        <OptionsLabRiskGatesCompact
          cprWidthPct={Number(optionsLabCprRouting?.cprWidthPct ?? 0)}
          allowCprAutoPilot={Boolean(optionsLabCprRouting?.allowAutoPilot)}
          isLiveUnverified={Boolean(isLiveUnverified)}
          isHardNoTradeBlocked={Boolean(isHardNoTradeBlocked)}
          hardNoTradeReasons={hardNoTradeReasons}
          tradingMode={optionsLabMode}
          legsCount={displayPosition?.legs?.length ?? 0}
          basketLots={isSingleLegStrategyActive && activeSingleLegSizing ? activeSingleLegSizing.lots : basketLots}
          expiryLabel={resolvedExpiryPolicy.dteLabel}
          rolledTo2Dte={Boolean(resolvedExpiryPolicy.rolledTo2Dte)}
          marginRequiredUsd={unifiedPayoffMetrics.marginRequiredUsd}
          availableMarginUsd={unifiedPayoffMetrics.availableMarginUsd}
          accountMarginUtilPct={emergencyRiskEvaluation.accountMarginUtilPct}
          marginExhaustionCeilingPct={emergencyPolicy.marginExhaustionCeilingPct}
          emergencySeverity={emergencyRiskEvaluation.severity}
          emergencyTriggered={Boolean(emergencyRiskEvaluation.triggered)}
          emergencyReasons={emergencyRiskEvaluation.reasons}
          lockLifecycleState={optionsLockSnapshot?.lifecycleState || 'IDLE'}
          isSingleLeg={isSingleLegStrategyActive}
          singleLegDirectionalApproved={singleLegDirectionalSetupApproved}
          riskCapPct={isSingleLegStrategyActive ? singleLegRiskPercent : 1}
          spreadGuardBlocked={autoPilotEvaluation.riskGates[1]?.blockStage === 'SPREAD_GUARD'}
          maxLegSpreadPct={
            selectedStrategyName === 'Iron Condor' && liveIronCondorSetup?.underlying === underlyingCode
              ? liveIronCondorSetup.maxLegSpreadPct
              : (selectedStrategyName === 'Bull Call Spread' || selectedStrategyName === 'Bear Put Spread') &&
                liveDebitSpreadSetup?.underlying === underlyingCode
              ? liveDebitSpreadSetup.maxLegSpreadPct
              : isSingleLegStrategyActive && liveSingleLegSetup?.underlying === underlyingCode
              ? liveSingleLegSetup.maxLegSpreadPct
              : null
          }
          gate1PassedOverride={Boolean(autoPilotEvaluation.riskGates[0]?.passed)}
          gate2PassedOverride={Boolean(autoPilotEvaluation.riskGates[1]?.passed)}
          gate1DetailOverride={autoPilotEvaluation.riskGates[0]?.detail}
          gate2DetailOverride={autoPilotEvaluation.riskGates[1]?.detail}
        />

        {/* 2b. Options Lab P0/P1/P2 Reliability, Sizing, Staged TP & Scenario Simulator */}
        <OptionsLabUpgradePanel
          mode={optionsLabMode}
          strategyName={displayPosition.strategyName}
          legs={(displayPosition?.legs || []).map((l) => ({
            id: l.id,
            symbol: l.symbol || `${l.type === 'CALL' ? 'C' : 'P'}-${rawActivePosUnderlying || 'BTC'}-${l.strike}`,
            type: l.type,
            action: l.action,
            strike: l.strike,
            contracts: l.contracts,
            contractValue:
              Number(l.contractValue) > 0
                ? Number(l.contractValue)
                : /ETH/i.test(String(l.symbol || selectedSymbol))
                ? 0.01
                : 0.001,
            entryPremium: Number(l.entryPremium ?? l.premiumEntry ?? l.markPremium ?? l.premiumCurrent ?? 0),
            markPremium: Number(l.markPremium ?? l.premiumCurrent ?? l.entryPremium ?? l.premiumEntry ?? 0),
            bestBid: l.bestBid,
            bestAsk: l.bestAsk,
            bidSize: l.bidSize,
            askSize: l.askSize,
            volume24h: l.volume24h,
            openInterest: l.openInterest,
            quoteTimestampMs: l.quoteTimestampMs,
            dte: l.dte,
            delta: l.delta,
            gamma: l.gamma,
            theta: l.theta,
            vega: l.vega,
            iv: l.iv,
            feePaidUsd: l.feesUsd,
          }))}
          currentSpot={activeSpot}
          maxProfitUsd={Number(unifiedPayoffMetrics.maxPossibleNetProfitUsd ?? 0)}
          maxLossUsd={unifiedPayoffMetrics.maxDefinedLossUsd}
          marginRequiredUsd={Number(unifiedPayoffMetrics.marginRequiredUsd ?? 0)}
          availableCollateralUsd={Number(unifiedPayoffMetrics.availableMarginUsd ?? liveAvailableEquityUsd ?? 0)}
          approvedRiskBudgetUsd={
            Math.max(
              0,
              Number(liveAvailableEquityUsd || 0) *
                ((isSingleLegStrategyActive ? singleLegRiskPercent : 1) / 100)
            )
          }
          isPositionActive={Boolean(isPosActive)}
          trendBias={
            sniperSignal?.signal === 'LONG'
              ? 'BULLISH'
              : sniperSignal?.signal === 'SHORT'
              ? 'BEARISH'
              : 'NEUTRAL'
          }
          adx14={Number(sniperSignal?.regimeRouter?.adx14_15m ?? 0) || null}
          dteDays={displayPosition?.legs?.[0]?.dte ?? null}
        />

        {/* 3. Payoff Curve */}
        <OptionsPayoffChart
          strategyName={displayPosition.strategyName}
          legs={displayPosition.legs}
          currentSpot={activeSpot}
          entrySpot={displayPosition.entryUnderlyingPrice}
          unrealisedPnl={isPosActive ? activeUnrealisedUsd : 0}
          currentProfitPercent={displayPosition.currentProfitPercent}
          currencyPrefix={currencyPrefix}
          usdInrRate={liveUsdInrRate}
          isPositionActive={isPosActive}
          configuredTargetUsd={unifiedPayoffMetrics.configuredTargetUsd}
          targetBasisLabel={unifiedPayoffMetrics.targetBasis}
          payoffMetrics={unifiedPayoffMetrics}
          tradingMode={optionsLabMode}
          compact
        />
      </div>
    );
  }

  if (!isOptionsSupportedForSymbol) {
    return (
      <div className="w-full max-w-[1440px] mx-auto space-y-5 min-w-0">
        {showPageHeader && (
          <div className="space-y-1">
            <h1 className="text-2xl sm:text-[26px] font-semibold tracking-tight text-[#F8FAFC] leading-tight font-display">
              Options Strategy Lab
            </h1>
            <p className="text-sm text-[#94A3B8]">
              Active pair: <span className="font-mono text-[#E2E8F0]">{selectedSymbol}</span> (Spot ${livePrice.toLocaleString(undefined, { maximumFractionDigits: livePrice >= 100 ? 2 : 4 })})
            </p>
          </div>
        )}
        <div
          id="options-unsupported-pair-state"
          className="panel-delta p-8 flex flex-col items-center justify-center text-center gap-4 border border-[#F59E0B]/35 bg-[#0E1626]"
        >
          <div className="w-12 h-12 rounded-xl bg-[#1B283E] border border-[#F59E0B]/40 flex items-center justify-center text-[#F59E0B]">
            <AlertTriangle className="w-6 h-6" />
          </div>
          <div className="space-y-1.5 max-w-lg">
            <h2 className="text-lg font-bold text-[#F8FAFC]">
              Options unavailable for {selectedBaseSymbol} — switch to BTC/ETH
            </h2>
            <p className="text-xs text-[#94A3B8] leading-relaxed">
              Delta Exchange India options chains, Iron Condor builder, and active option leg panels are supported strictly for <strong className="text-[#E2E8F0]">BTC</strong> and <strong className="text-[#E2E8F0]">ETH</strong>. No BTC data is shown while <span className="font-mono text-[#E2E8F0]">{selectedSymbol}</span> is selected.
            </p>
          </div>
          {otherPairActivePos && (
            <div className="px-3 py-1.5 rounded-md bg-[#1B283E] border border-[#38BDF8]/35 text-[11px] font-mono text-[#38BDF8]">
              You have an open {rawActivePosUnderlying} options basket ({otherPairActivePos.strategyName}) — Open (not in Trade History until closed).
            </div>
          )}
          {onSelectSymbol && (
            <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
              <button
                type="button"
                onClick={() => onSelectSymbol(btcSwitchSymbol)}
                className="px-4 py-2 rounded-lg bg-[#1B283E] hover:bg-[#23324B] border border-[#38BDF8]/50 text-xs font-mono font-bold text-[#38BDF8] cursor-pointer transition-colors"
              >
                Switch to BTC ({btcSwitchSymbol})
              </button>
              <button
                type="button"
                onClick={() => onSelectSymbol(ethSwitchSymbol)}
                className="px-4 py-2 rounded-lg bg-[#1B283E] hover:bg-[#23324B] border border-[#38BDF8]/50 text-xs font-mono font-bold text-[#38BDF8] cursor-pointer transition-colors"
              >
                Switch to ETH ({ethSwitchSymbol})
              </button>
            </div>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="w-full max-w-[1440px] mx-auto space-y-5 min-w-0">
      {/* TOP PRIORITY OPTIONS LAB AUTO-PILOT CONTROL BAR */}
      <div className="bg-[#141E30] border border-[#10B981]/40 rounded-xl p-3.5 flex flex-wrap items-center justify-between gap-3 shadow-md font-mono-numbers">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-8 h-8 rounded-lg bg-[#0E1626] border border-[#10B981]/40 flex items-center justify-center text-[#10B981] shrink-0">
            <Zap className="w-4 h-4 animate-pulse" />
          </div>
          <div className="min-w-0">
            <div className="text-[11px] font-extrabold uppercase tracking-wider text-[#10B981] leading-tight">
              Options Lab Auto-Pilot &amp; 24/7 Auto-CPR
            </div>
            <div className="flex flex-wrap items-center gap-2 min-w-0">
              <div className="text-[10px] text-[#94A3B8] truncate" title={autoPilotEvaluation.blockReason || autoPilotEvaluation.nearMissReason}>
                {isLiveUnverified
                  ? 'Connect Exchange Keys in Settings'
                  : isOptionsAutoArmed
                  ? autoPilotEvaluation.blockReason
                    ? `[${autoPilotEvaluation.blockStage || 'GUARD'}] ${autoPilotEvaluation.blockReason}`
                    : `${isPaperLabMode ? 'Paper Simulation' : 'Live Execution'} · ${underlyingCode} · ${autoPilotEvaluation.totalPassedCount}/7 Gates · ${autoPilotEvaluation.bannerText}`
                  : `Standby (${underlyingCode}) · ${autoPilotEvaluation.totalPassedCount}/7 Gates Ready · Click to Arm`}
              </div>
              {renderBlockerActionButton(true)}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            disabled={isLiveUnverified}
            onClick={handleToggleOptionsAutoPilot}
            title={
              isLiveUnverified
                ? 'Connect Delta Exchange API Keys in Settings to arm Live Options Auto-Pilot'
                : autoPilotEvaluation.blockReason ||
                  autoPilotPauseReason ||
                  'Toggle Options Lab Auto-Pilot & 24/7 Auto-CPR simultaneous multi-leg execution'
            }
            className={`px-3 py-2 rounded-lg text-xs font-extrabold font-mono uppercase tracking-wide inline-flex items-center gap-2 border transition cursor-pointer whitespace-nowrap disabled:opacity-45 disabled:cursor-not-allowed shadow-sm ${
              isOptionsAutoArmed
                ? autoPilotEvaluation.phase === 'BLOCKED' || autoPilotEvaluation.phase === 'HALTED'
                  ? 'bg-[#2A0E14] border-[#F87171] text-[#F87171]'
                  : isAutoPilotPaused
                  ? 'bg-[#2A1708] border-[#F59E0B] text-[#F59E0B]'
                  : 'bg-[#0E2E20] border-[#10B981] text-[#10B981]'
                : 'bg-[#1B283E] border-[#38BDF8]/50 text-[#38BDF8] hover:border-[#38BDF8]'
            }`}
          >
            {isOptionsAutoArmed && !isAutoPilotPaused && (
              <span className="h-2 w-2 rounded-full bg-[#10B981] shrink-0 animate-ping" />
            )}
            <Zap className="w-4 h-4 shrink-0" />
            <span>
              AUTO-PILOT: {autoPilotEvaluation.bannerText}
            </span>
          </button>

          <label
            className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg bg-[#0E1626] border border-[#23324B] cursor-pointer select-none whitespace-nowrap"
            title="24/7 Headless Isolated CPR Options Engine (0-DTE >=12h else auto 2-DTE · NO SL · Simultaneous All-Leg Profit Target Close or Hold to Expiry · 1 Active Strategy Lock)."
          >
            <button
              type="button"
              role="switch"
              aria-checked={isAutoCprEnabled}
              aria-label={isPaperLabMode ? 'Toggle 24/7 Auto-CPR (Paper)' : 'Toggle 24/7 Auto-CPR Live'}
              onClick={handleToggleAutoCprLive}
              className={`relative inline-flex h-4 w-8 shrink-0 rounded-full border-2 border-transparent transition-colors cursor-pointer ${
                isAutoCprEnabled
                  ? 'bg-[#10B981]'
                  : 'bg-[#23324B]'
              }`}
            >
              <span
                className={`pointer-events-none inline-block h-3 w-3 transform rounded-full bg-[#E2E8F0] transition ${
                  isAutoCprEnabled ? 'translate-x-4' : 'translate-x-0'
                }`}
              />
            </button>
            <span className="text-[11px] font-bold text-[#E2E8F0]">
              {isPaperLabMode ? '24/7 Auto-CPR (Paper)' : '24/7 Auto-CPR Live'}
            </span>
          </label>
        </div>
      </div>

      {showPageHeader && (
        <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
          <div className="space-y-1 min-w-0">
            <h1 className="text-2xl sm:text-[26px] font-semibold tracking-tight text-[#F8FAFC] leading-tight font-display">
              Options Strategy Lab
            </h1>
            <p className="text-sm text-[#94A3B8]">
              0-DTE (auto 2-DTE &lt;12h) defined-risk options · SL: NONE · Simultaneous all-leg Profit Target ({optionsProfitTargetPct >= 100 ? '100% / Expiry' : `+${optionsProfitTargetPct}%`}).
            </p>
          </div>
          <div className="segmented-track self-start lg:self-auto shrink-0 flex-wrap">
            {(
              [
                { name: 'Iron Condor' as OptionStrategyName, label: 'Iron Condor' },
                { name: 'Short Strangle' as OptionStrategyName, label: 'Strangle' },
                { name: 'Bull Put Spread' as OptionStrategyName, label: 'Bull Put Spread' },
                { name: 'Long Call' as OptionStrategyName, label: 'Long Call (1-Leg)' },
                { name: 'Long Put' as OptionStrategyName, label: 'Long Put (1-Leg)' },
              ] as const
            ).map((item) => {
              const isSelected = selectedStrategyName === item.name;
              return (
                <button
                  key={item.name}
                  type="button"
                  onClick={() => {
                    setSelectedStrategyName(item.name);
                    setViewMode('PREVIEW');
                  }}
                  className={isSelected ? 'segmented-tab-active' : 'segmented-tab'}
                >
                  {item.label}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* CRITICAL RECOVERY_REQUIRED BANNER (Holds 1/1 Single-Strategy Lock Until Coordinated Exit Reconciles Flat) */}
      {recoveryRequired && (!optionsLockSnapshot?.mode || optionsLockSnapshot.mode === optionsLabMode) && (
        <div
          role="alert"
          className="rounded-xl bg-[#2A0E14] border border-[#F87171] p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 font-mono-numbers"
        >
          <div className="space-y-1 min-w-0">
            <div className="flex items-center gap-2 text-[#F87171] font-extrabold text-xs uppercase tracking-wider">
              <ShieldAlert className="w-4 h-4 shrink-0" />
              <span>RECOVERY REQUIRED · 1/1 STRATEGY LOCK HELD ({optionsLockSnapshot?.mode || optionsLabMode})</span>
            </div>
            <p className="text-xs text-[#FECACA] break-words">
              {optionsLockSnapshot?.lastError ||
                'Multi-leg exit or rollback left residual exposure or pending exchange reconciliation. Retry coordinated exit before opening new trades.'}
            </p>
            {optionsLockSnapshot?.strategyGroupId && (
              <div className="text-[10.5px] text-[#FCA5A5]">
                Group: {optionsLockSnapshot.strategyGroupId} · Lifecycle: {optionsLockSnapshot.lifecycleState}
              </div>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={isRecoveringExit}
              onClick={() => void retryRecoveryExit()}
              className="px-3.5 py-2 rounded-lg bg-[#F87171] hover:bg-[#FCA5A5] disabled:opacity-50 text-[#1C1C1C] font-extrabold text-xs uppercase tracking-wide inline-flex items-center justify-center gap-1.5 shrink-0 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isRecoveringExit ? 'animate-spin' : ''}`} />
              <span>{isRecoveringExit ? 'Reconciling...' : 'Retry Coordinated Exit'}</span>
            </button>
            <button
              type="button"
              onClick={() => window.dispatchEvent(new CustomEvent('delta-open-unified-audit'))}
              className="px-3 py-2 rounded-lg bg-[#0E1626] hover:bg-[#1B283E] border border-[#23324B] text-[#38BDF8] font-bold text-xs uppercase tracking-wide inline-flex items-center justify-center gap-1.5 shrink-0 cursor-pointer"
            >
              <span>Unified Audit</span>
            </button>
          </div>
        </div>
      )}

      {/* EMERGENCY STRATEGY RISK BANNER (Deterministic, AI-Independent) */}
      {emergencyRiskEvaluation.triggered && !recoveryRequired && (
        <div className="rounded-xl bg-[#2A1708] border border-[#F59E0B] p-3.5 flex flex-wrap items-center justify-between gap-3 font-mono-numbers">
          <div className="flex items-start gap-2 min-w-0">
            <AlertTriangle className="w-4 h-4 text-[#F59E0B] shrink-0 mt-0.5" />
            <div className="text-xs text-[#FDE68A] space-y-0.5">
              <div className="font-bold uppercase">
                Strategy Emergency Risk Monitor ({emergencyRiskEvaluation.severity})
              </div>
              <div className="text-[11px]">{emergencyRiskEvaluation.reasons.join(' · ')}</div>
            </div>
          </div>
          <button
            type="button"
            onClick={() => {
              const el = document.getElementById('options-risk-gates-panel');
              el?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
            }}
            className="px-2.5 py-1 rounded bg-[#0E1626] border border-[#F59E0B]/60 text-[#F59E0B] text-[10.5px] font-bold cursor-pointer"
          >
            Inspect Risk Rules
          </button>
        </div>
      )}

      {/* ROW 1: 3 Equal-Width Primary Summary Cards */}
      <section aria-label="Options Primary Summary" className="grid grid-cols-1 md:grid-cols-3 gap-4 font-mono-numbers">
        <div className="panel-delta p-5 flex flex-col justify-between gap-3">
          <div className="flex items-center justify-between text-xs text-[#94A3B8] font-medium font-sans">
            <span>
              {otherPairActivePos && !pos
                ? `No Active ${underlyingCode} Position`
                : isLiveIronCondorPreview
                ? 'Net Credit (Preview)'
                : isLiveDebitSpreadPreview
                ? 'Net Debit (Preview)'
                : isSingleLegStrategyActive && !(pos && viewMode === 'ACTIVE')
                ? 'Defined Premium Risk (1-Leg)'
                : pos && viewMode === 'ACTIVE'
                ? isPaperLabMode
                  ? 'Active Paper MTM'
                  : 'Active Live MTM'
                : 'Estimated Margin'}
            </span>
            <span className="text-[11px] font-mono text-[#38BDF8]">{optionsLabMode} · {underlyingCode}</span>
          </div>
          <div className="flex flex-col gap-1">
            <div
              className={`text-3xl font-semibold tabular-nums ${
                otherPairActivePos && !pos
                  ? 'text-[#94A3B8]'
                  : isLiveIronCondorPreview
                  ? 'text-[#10B981]'
                  : isSingleLegStrategyActive && activeSingleLegSizing && !activeSingleLegSizing.canExecute && !(pos && viewMode === 'ACTIVE')
                  ? 'text-[#F59E0B]'
                  : pos && viewMode === 'ACTIVE'
                  ? liveMtmFormatted.sentimentClass
                  : 'text-[#38BDF8]'
              }`}
            >
              {otherPairActivePos && !pos
                ? '$0.00'
                : isLiveIronCondorPreview && liveIronCondorSetup
                ? `+$${liveIronCondorSetup.netCreditUsd.toFixed(2)}`
                : isLiveDebitSpreadPreview && liveDebitSpreadSetup
                ? `$${liveDebitSpreadSetup.netDebitUsd.toFixed(2)}`
                : isSingleLegStrategyActive && activeSingleLegSizing && !(pos && viewMode === 'ACTIVE')
                ? `$${activeSingleLegSizing.maxDefinedLossUsd.toFixed(2)}`
                : pos && viewMode === 'ACTIVE'
                ? liveMtmFormatted.usdText
                : `$${estimatedNetDebitUsd.toFixed(2)}`}
            </div>
            {pos && viewMode === 'ACTIVE' && (
              <div className="text-[10.5px] font-sans font-medium text-[#F59E0B]">
                Open (not in Trade History until closed) · incl. est. fees
              </div>
            )}
          </div>
          {otherPairActivePos && !pos && (
            <div className="flex items-center gap-2 text-[10.5px]">
              {onSelectSymbol && otherPairSwitchSymbol ? (
                <button
                  type="button"
                  onClick={() => onSelectSymbol(otherPairSwitchSymbol)}
                  className="px-2 py-0.5 rounded bg-[#1B283E] hover:bg-[#23324B] border border-[#38BDF8]/40 text-[#38BDF8] font-mono font-semibold whitespace-nowrap cursor-pointer transition-colors"
                >
                  Active position on {rawActivePosUnderlying}USD (Switch to {rawActivePosUnderlying})
                </button>
              ) : (
                <span className="px-2 py-0.5 rounded bg-[#1B283E] border border-[#38BDF8]/30 text-[#38BDF8] font-mono whitespace-nowrap">
                  Active position on {rawActivePosUnderlying}USD
                </span>
              )}
            </div>
          )}
          <div className="flex items-center justify-between text-[11px] text-[#64748B] pt-2 border-t border-[#23324B]/80">
            <span className="truncate">
              {otherPairActivePos && !pos
                ? `1/1 lock held on ${rawActivePosUnderlying}USD`
                : displayPosition.strategyName}
            </span>
            <span>Spot ${curMarket.markPrice.toLocaleString()}</span>
          </div>
        </div>

        <div className="panel-delta p-5 flex flex-col justify-between gap-3">
          <div className="flex items-center justify-between text-xs text-[#94A3B8] font-medium font-sans">
            <span>CPR Regime &amp; Routing</span>
            <span className="text-[11px] font-mono text-[#94A3B8]">
              Width {optionsLabCprRouting.cprWidthPct.toFixed(2)}%
            </span>
          </div>
          <div
            className={`text-2xl sm:text-3xl font-semibold tracking-tight ${
              optionsLabCprRouting.regime === 'NARROW_BREAKOUT' && optionsLabCprRouting.allowAutoPilot
                ? 'text-[#38BDF8]'
                : optionsLabCprRouting.regime === 'WIDE_RANGE'
                ? 'text-[#10B981]'
                : 'text-[#F59E0B]'
            }`}
          >
            {optionsLabCprRouting.regime === 'NARROW_BREAKOUT'
              ? 'Narrow Breakout'
              : optionsLabCprRouting.regime === 'WIDE_RANGE'
              ? 'Wide Range'
              : 'Neutral CPR'}
          </div>
          <div className="flex items-center justify-between text-[11px] text-[#64748B] pt-2 border-t border-[#23324B]/80 tabular-nums">
            <span>BC ${optionsLabCprRouting.bc.toLocaleString(undefined, { maximumFractionDigits: 0 })}</span>
            <span>TC ${optionsLabCprRouting.tc.toLocaleString(undefined, { maximumFractionDigits: 0 })}</span>
          </div>
        </div>

        <div className="panel-delta p-5 flex flex-col justify-between gap-3">
          <div className="flex items-center justify-between text-xs text-[#94A3B8] font-medium font-sans">
            <span>Profit Target &amp; Expiry Policy</span>
            <span className="text-[11px] font-mono text-[#10B981]">{resolvedExpiryPolicy.dteLabel}</span>
          </div>
          <div className="flex items-baseline justify-between gap-2">
            <span className="text-3xl font-semibold tabular-nums text-[#10B981]">
              +{optionsProfitTargetPct}%
            </span>
            <span className="text-xs font-semibold text-[#38BDF8]">{OPTIONS_NO_SL_LABEL}</span>
          </div>
          <div className="flex items-center justify-between text-[11px] text-[#64748B] pt-2 border-t border-[#23324B]/80 tabular-nums">
            <span>Lev {effectiveGlobalLeverage}x · {marginMode}</span>
            <span>UTC {utcDayTradesCount}/3</span>
          </div>
        </div>
      </section>

      {/* ROW 2: 4 Equal-Width Secondary Metric Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 font-mono-numbers">
        <div className="rounded-lg bg-[#141E30] border border-[#23324B] p-4 space-y-2 flex flex-col justify-between">
          <div className="text-xs font-medium text-[#94A3B8] font-sans">
            {isSingleLegStrategyActive
              ? `Max Risk (${singleLegRiskPercent.toFixed(1)}% Cap)`
              : 'Max Risk (1% Cap)'}
          </div>
          <div
            className={`text-2xl font-semibold tabular-nums ${
              (isLiveIronCondorPreview && liveIronCondorSetup?.exceedsOnePctRiskCap) ||
              (isLiveDebitSpreadPreview && liveDebitSpreadSetup?.exceedsOnePctRiskCap) ||
              (isSingleLegStrategyActive && activeSingleLegSizing && !activeSingleLegSizing.canExecute)
                ? 'text-[#F59E0B]'
                : 'text-[#F87171]'
            }`}
          >
            {isLiveIronCondorPreview && liveIronCondorSetup
              ? `-$${liveIronCondorSetup.maxDefinedLossUsd.toFixed(2)}`
              : isLiveDebitSpreadPreview && liveDebitSpreadSetup
              ? `-$${liveDebitSpreadSetup.maxDefinedLossUsd.toFixed(2)}`
              : isSingleLegStrategyActive && activeSingleLegSizing && !(pos && viewMode === 'ACTIVE')
              ? activeSingleLegSizing.canExecute
                ? `-$${activeSingleLegSizing.maxDefinedLossUsd.toFixed(2)}`
                : `-$${activeSingleLegSizing.oneLotMaxLossUsd.toFixed(2)} (1L)`
              : pos && viewMode === 'ACTIVE' && maxRiskUsdVal > 0
              ? `-$${Math.abs(maxRiskUsdVal).toFixed(2)}`
              : `≤$${maxNetDebitAllowedUsd.toFixed(2)}`}
          </div>
          <div className="flex items-center justify-between text-xs text-[#94A3B8] pt-1.5 border-t border-[#23324B]">
            <span>{isSingleLegStrategyActive ? 'Defined Max Loss' : 'Defined Risk Cap'}</span>
            <span>
              {isSingleLegStrategyActive
                ? `${singleLegRiskPercent.toFixed(1)}% Cap (1–2%)`
                : '1.0% Equity'}
            </span>
          </div>
        </div>

        <div className="rounded-lg bg-[#141E30] border border-[#23324B] p-4 space-y-2 flex flex-col justify-between">
          <div className="text-xs font-medium text-[#94A3B8] font-sans">Breakeven Range</div>
          <div className="text-lg font-semibold tabular-nums text-[#F8FAFC] leading-snug">
            {unifiedPayoffMetrics.breakevens.length >= 2
              ? `$${unifiedPayoffMetrics.breakevens[0].toLocaleString(undefined, {
                  minimumFractionDigits: 2,
                  maximumFractionDigits: 2,
                })} – $${unifiedPayoffMetrics.breakevens[unifiedPayoffMetrics.breakevens.length - 1].toLocaleString(undefined, {
                  minimumFractionDigits: 2,
                  maximumFractionDigits: 2,
                })}`
              : unifiedPayoffMetrics.breakevens.length === 1
              ? `$${unifiedPayoffMetrics.breakevens[0].toLocaleString(undefined, {
                  minimumFractionDigits: 2,
                  maximumFractionDigits: 2,
                })}`
              : isLiveIronCondorPreview && liveIronCondorSetup
              ? `$${liveIronCondorSetup.lowerBreakeven.toLocaleString(undefined, {
                  minimumFractionDigits: 2,
                  maximumFractionDigits: 2,
                })} – $${liveIronCondorSetup.upperBreakeven.toLocaleString(undefined, {
                  minimumFractionDigits: 2,
                  maximumFractionDigits: 2,
                })}`
              : isLiveDebitSpreadPreview && liveDebitSpreadSetup
              ? `$${liveDebitSpreadSetup.breakevenPrice.toLocaleString(undefined, {
                  minimumFractionDigits: 2,
                  maximumFractionDigits: 2,
                })}`
              : isLiveSingleLegPreview && liveSingleLegSetup
              ? `$${liveSingleLegSetup.breakevenPrice.toLocaleString(undefined, {
                  minimumFractionDigits: 2,
                  maximumFractionDigits: 2,
                })}`
              : strikeBounds
              ? strikeBounds.min === strikeBounds.max && isSingleLegStrategyActive && activeSingleLegSizing
                ? `$${(selectedStrategyName === 'Long Put'
                    ? strikeBounds.min - activeSingleLegSizing.entryPremium
                    : strikeBounds.min + activeSingleLegSizing.entryPremium
                  ).toLocaleString(undefined, {
                    minimumFractionDigits: 2,
                    maximumFractionDigits: 2,
                  })}`
                : `$${strikeBounds.min.toLocaleString(undefined, {
                    minimumFractionDigits: 2,
                    maximumFractionDigits: 2,
                  })} – $${strikeBounds.max.toLocaleString(undefined, {
                    minimumFractionDigits: 2,
                    maximumFractionDigits: 2,
                  })}`
              : `$${livePrice.toLocaleString(undefined, { maximumFractionDigits: 0 })}`}
          </div>
          <div className="flex items-center justify-between text-xs text-[#94A3B8] pt-1.5 border-t border-[#23324B]">
            <span>Spread Guard</span>
            <span>&le;{OPTIONS_LAB_CPR_THRESHOLDS.maxBidAskSpreadPct}%</span>
          </div>
        </div>

        <button
          type="button"
          onClick={() => void setOptionsAutoRollArmed(!optionsAutoRollArmed)}
          title={`Headless Server ${optionsDeltaRollThreshold.toFixed(2)} Delta Auto-Roll: Automatically rolls tested short legs via reduce_only to ~0.25 Delta OTM (max 2 rolls)`}
          className={`rounded-lg border p-4 space-y-2 flex flex-col justify-between text-left transition cursor-pointer ${
            optionsAutoRollArmed
              ? 'bg-[#141E30] border-[#23324B] hover:border-[#10B981]'
              : 'bg-[#141E30] border-[#23324B] hover:border-[#38BDF8]/60'
          }`}
        >
          <div className="text-xs font-medium text-[#94A3B8] font-sans">
            {optionsDeltaRollThreshold.toFixed(2)}Δ Auto-Roll Guard
          </div>
          <div className={`text-2xl font-semibold ${optionsAutoRollArmed ? 'text-[#10B981]' : 'text-[#94A3B8]'}`}>
            {optionsAutoRollArmed ? 'ARMED' : 'OFF'}
          </div>
          <div className="flex items-center justify-between text-xs text-[#94A3B8] pt-1.5 border-t border-[#23324B] w-full">
            <span>Rolls Used</span>
            <span>{totalRollCount}/2</span>
          </div>
        </button>

        <div
          className="rounded-lg bg-[#141E30] border border-[#23324B] p-4 space-y-2 flex flex-col justify-between"
          title={autoPilotEvaluation.blockReason || autoPilotEvaluation.nearMissReason}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-[#94A3B8] font-sans">Pre-Flight Gates</span>
            <span className="text-[10px] font-bold text-[#94A3B8] tabular-nums">
              Total {autoPilotEvaluation.totalPassedCount}/7
            </span>
          </div>
          <div className="flex items-baseline justify-between gap-2">
            <span className={`text-2xl font-semibold tabular-nums ${preFlightPassedCount >= 5 ? 'text-[#10B981]' : 'text-[#F59E0B]'}`}>
              {preFlightPassedCount}/5
            </span>
            <span className="text-xs text-[#94A3B8]">
              {autoPilotEvaluation.all7Passed && autoPilotEvaluation.canDispatchNow
                ? '7/7 READY'
                : `Scan ${nextAutoScanSec}s`}
            </span>
          </div>
          <div className="flex items-center justify-between text-xs text-[#94A3B8] pt-1.5 border-t border-[#23324B] gap-2">
            {autoPilotEvaluation.blockStage ? (
              <span className="text-[#F59E0B] font-bold truncate" title={autoPilotEvaluation.blockReason || undefined}>
                {autoPilotEvaluation.blockStage}
              </span>
            ) : (
              <span>Cutoff 12:00 UTC</span>
            )}
            <span className="shrink-0">{optionsEngine.squareOffTime}</span>
          </div>
        </div>
      </div>

      {/* ═══════════════════════════════════════════════════════════════════════
          SIDE-BY-SIDE ANALYTICS: PAYOFF CURVE (7 COL) & RISK GATES + STRATEGY RISK ENGINE (5 COL)
          ═══════════════════════════════════════════════════════════════════════ */}
      <section
        aria-label="Options Payoff Curve and Risk Gates"
        className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-stretch min-w-0"
      >
        <div className="xl:col-span-7 min-w-0 flex flex-col">
          <OptionsPayoffChart
            strategyName={displayPosition.strategyName}
            legs={displayPosition.legs}
            currentSpot={pos && viewMode === 'ACTIVE' ? (pos.underlyingPrice || curMarket.markPrice) : curMarket.markPrice}
            entrySpot={displayPosition.entryUnderlyingPrice}
            unrealisedPnl={pos && viewMode === 'ACTIVE' ? activeUnrealisedUsd : 0}
            currentProfitPercent={displayPosition.currentProfitPercent}
            currencyPrefix={currencyPrefix}
            usdInrRate={liveUsdInrRate}
            isPositionActive={Boolean(pos && viewMode === 'ACTIVE')}
            configuredTargetUsd={unifiedPayoffMetrics.configuredTargetUsd}
            targetBasisLabel={unifiedPayoffMetrics.targetBasis}
            payoffMetrics={unifiedPayoffMetrics}
            tradingMode={optionsLabMode}
          />
        </div>

        <div
          id="options-risk-gates-panel"
          className="xl:col-span-5 panel-delta p-5 flex flex-col justify-between gap-4 min-w-0 font-mono-numbers"
        >
          {(() => {
            const cprWidthVal = Number(optionsLabCprRouting?.cprWidthPct ?? 0);
            const isNarrowCpr = cprWidthVal > 0 && cprWidthVal < 0.25;
            const isWideCpr = cprWidthVal >= 0.45;
            const riskGate1 = autoPilotEvaluation.riskGates[0];
            const riskGate2 = autoPilotEvaluation.riskGates[1];
            const gate1Pass = Boolean(riskGate1?.passed);
            const gate2Pass = Boolean(riskGate2?.passed);
            const passedCount = autoPilotEvaluation.riskPassedCount;
            const isSpreadBlocked = riskGate2?.blockStage === 'SPREAD_GUARD';

            return (
              <>
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-[#23324B]">
                    <div className="flex items-center gap-2 min-w-0">
                      <ShieldCheck className="w-4 h-4 text-[#38BDF8] shrink-0" />
                      <div className="min-w-0">
                        <h2 className="text-sm font-semibold text-[#F8FAFC] font-display truncate">
                          Options Lab Risk Gates &amp; Strategy Risk Engine
                        </h2>
                        <p className="text-[11px] text-[#94A3B8] font-sans">
                          2-Gate CPR filter · Spread &lt;=1.5% · {OPTIONS_NO_SL_LABEL}
                        </p>
                      </div>
                    </div>
                    <span
                      className={`px-2.5 py-1 rounded-md text-[10.5px] font-bold border tabular-nums shrink-0 ${
                        emergencyRiskEvaluation.severity === 'EMERGENCY' || isSpreadBlocked
                          ? 'bg-[#2A0E14] border-[#F87171] text-[#F87171]'
                          : passedCount === 2
                          ? 'bg-[#141E30] border-[#10B981]/50 text-[#10B981]'
                          : 'bg-[#141E30] border-[#F59E0B]/50 text-[#F59E0B]'
                      }`}
                    >
                      {passedCount}/2 GATES · {emergencyRiskEvaluation.severity}
                    </span>
                  </div>

                  {/* 2-Gate CPR-Only Checks */}
                  <div className="space-y-2 text-xs">
                    <div className="p-3 rounded-lg bg-[#141E30] border border-[#23324B] flex items-center justify-between gap-2">
                      <span
                        className="text-[#E2E8F0] truncate font-sans font-medium"
                        title={riskGate1?.detail || '01 · CPR Width Regime / Directional Alignment'}
                      >
                        <span className="text-[#64748B] font-mono mr-1.5">01</span>
                        {riskGate1?.title || (isSingleLegStrategyActive ? 'Directional Setup & CPR' : 'CPR Width Regime')}
                      </span>
                      <span
                        className={`px-2 py-0.5 rounded text-[10.5px] font-bold border shrink-0 tabular-nums ${
                          gate1Pass
                            ? 'bg-[#0E1626] border-[#23324B] text-[#10B981]'
                            : 'bg-[#0E1626] border-[#23324B] text-[#F59E0B]'
                        }`}
                        title={riskGate1?.detail}
                      >
                        {isSingleLegStrategyActive
                          ? gate1Pass
                            ? `${selectedStrategyName} · Aligned`
                            : `${cprWidthVal.toFixed(2)}% (Standby)`
                          : isNarrowCpr && gate1Pass
                          ? `${cprWidthVal.toFixed(2)}% (Spread)`
                          : isWideCpr && gate1Pass
                          ? `${cprWidthVal.toFixed(2)}% (Condor)`
                          : `Neutral ${cprWidthVal.toFixed(2)}%`}
                      </span>
                    </div>

                    <div className="p-3 rounded-lg bg-[#141E30] border border-[#23324B] flex items-center justify-between gap-2">
                      <span
                        className="text-[#E2E8F0] truncate font-sans font-medium"
                        title={riskGate2?.detail || '02 · Simultaneous All-Leg Dispatch, Spread Guard <=1.5% & Risk Cap'}
                      >
                        <span className="text-[#64748B] font-mono mr-1.5">02</span>
                        {isSingleLegStrategyActive
                          ? `1-Leg Dispatch & ${singleLegRiskPercent.toFixed(1)}% Cap`
                          : 'All-Leg, Spread <=1.5% & 1% Cap'}
                      </span>
                      <span
                        className={`px-2 py-0.5 rounded text-[10.5px] font-bold border shrink-0 tabular-nums ${
                          gate2Pass
                            ? 'bg-[#0E1626] border-[#23324B] text-[#10B981]'
                            : 'bg-[#0E1626] border-[#23324B] text-[#F87171]'
                        }`}
                        title={riskGate2?.detail}
                      >
                        {gate2Pass
                          ? riskGate2?.detail || `${displayPosition.legs.length}L · <=${isSingleLegStrategyActive ? singleLegRiskPercent.toFixed(1) : '1'}%`
                          : isSpreadBlocked
                          ? 'Spread >1.5% (Blocked)'
                          : isLiveUnverified
                          ? 'API Keys Req'
                          : riskGate2?.detail || 'Risk Hold'}
                      </span>
                    </div>
                  </div>

                  {/* Strategy-Level Margin & Exposure Snapshot */}
                  <div className="grid grid-cols-3 gap-2.5 text-xs">
                    <div className="p-3 rounded-lg bg-[#141E30] border border-[#23324B]">
                      <span className="text-[10px] text-[#94A3B8] uppercase block">Margin Req</span>
                      <span className="text-sm font-bold text-[#38BDF8] tabular-nums">
                        ${unifiedPayoffMetrics.marginRequiredUsd.toFixed(2)}
                      </span>
                    </div>
                    <div className="p-3 rounded-lg bg-[#141E30] border border-[#23324B]">
                      <span className="text-[10px] text-[#94A3B8] uppercase block">Avail Margin</span>
                      <span className="text-sm font-bold text-[#10B981] tabular-nums">
                        ${unifiedPayoffMetrics.availableMarginUsd.toFixed(2)}
                      </span>
                    </div>
                    <div className="p-3 rounded-lg bg-[#141E30] border border-[#23324B]">
                      <span className="text-[10px] text-[#94A3B8] uppercase block">Acct Util</span>
                      <span className="text-sm font-bold text-[#E2E8F0] tabular-nums">
                        {emergencyRiskEvaluation.accountMarginUtilPct.toFixed(1)}%
                      </span>
                    </div>
                  </div>

                  {/* Strategy-Level Deterministic Emergency Thresholds */}
                  <div className="grid grid-cols-3 gap-2.5 p-3 rounded-lg bg-[#060B14] border border-[#23324B] text-xs">
                    <label className="space-y-1">
                      <span className="text-[10px] text-[#94A3B8] uppercase block truncate">Max Loss ($)</span>
                      <input
                        type="number"
                        min={0}
                        step={10}
                        value={emergencyPolicy.maxStrategyLossUsd ?? ''}
                        placeholder="Optional"
                        onChange={(e) => {
                          const n = Number(e.target.value);
                          setEmergencyPolicy({
                            ...emergencyPolicy,
                            maxStrategyLossUsd: Number.isFinite(n) && n > 0 ? n : null,
                          });
                        }}
                        className="w-full px-2 py-1.5 rounded bg-[#0E1626] border border-[#23324B] text-xs font-bold text-[#E2E8F0]"
                      />
                    </label>
                    <label className="space-y-1">
                      <span className="text-[10px] text-[#94A3B8] uppercase block truncate">Drawdown %</span>
                      <input
                        type="number"
                        min={10}
                        max={100}
                        step={5}
                        value={emergencyPolicy.maxDrawdownPctOfMargin ?? ''}
                        placeholder="55"
                        onChange={(e) => {
                          const n = Number(e.target.value);
                          setEmergencyPolicy({
                            ...emergencyPolicy,
                            maxDrawdownPctOfMargin: Number.isFinite(n) && n > 0 ? n : null,
                          });
                        }}
                        className="w-full px-2 py-1.5 rounded bg-[#0E1626] border border-[#23324B] text-xs font-bold text-[#E2E8F0]"
                      />
                    </label>
                    <label className="space-y-1">
                      <span className="text-[10px] text-[#94A3B8] uppercase block truncate">Mgn Ceil %</span>
                      <input
                        type="number"
                        min={25}
                        max={98}
                        step={5}
                        value={emergencyPolicy.marginExhaustionCeilingPct}
                        onChange={(e) => {
                          const n = Number(e.target.value);
                          if (Number.isFinite(n) && n >= 25 && n <= 98) {
                            setEmergencyPolicy({
                              ...emergencyPolicy,
                              marginExhaustionCeilingPct: n,
                            });
                          }
                        }}
                        className="w-full px-2 py-1.5 rounded bg-[#0E1626] border border-[#23324B] text-xs font-bold text-[#E2E8F0]"
                      />
                    </label>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-[#23324B] text-[11px] font-sans">
                  <label className="inline-flex items-center gap-2 cursor-pointer text-[#E2E8F0]">
                    <input
                      type="checkbox"
                      checked={emergencyPolicy.autoTriggerCoordinatedExit}
                      onChange={(e) =>
                        setEmergencyPolicy({ ...emergencyPolicy, autoTriggerCoordinatedExit: e.target.checked })
                      }
                      className="accent-[#10B981]"
                    />
                    <span>Auto coordinated exit on breach</span>
                  </label>
                  <span className="text-[#94A3B8] font-mono">
                    Lock: <strong className="text-[#38BDF8]">{optionsLockSnapshot?.lifecycleState || 'IDLE'}</strong>
                  </span>
                </div>
              </>
            );
          })()}
        </div>
      </section>

      {/* ═══════════════════════════════════════════════════════════════════════
          BALANCED 2-COLUMN WORKSPACE: STRATEGY BUILDER & LIVE PRICE TRACKER
          ═══════════════════════════════════════════════════════════════════════ */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-4 items-start min-w-0">
      <div className="@container bg-[#0E1626] border border-[#23324B] shadow-none rounded-xl space-y-4 min-w-0 max-w-full trading-card p-5">
        {/* Header Strip: Strategy Dropdown · Underlying · Status Badge · Quick Tools */}
        <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-[#23324B]">
          <div className="flex flex-wrap items-center gap-1.5 min-w-0">
            <button
              ref={strategyButtonRef}
              type="button"
              onClick={() => {
                setIsUnderlyingDropdownOpen(false);
                setIsExpiryDropdownOpen(false);
                setIsStrategyDropdownOpen((prev) => !prev);
              }}
              aria-haspopup="listbox"
              aria-expanded={isStrategyDropdownOpen}
              aria-label="Select Options Strategy"
              className={`flex items-center gap-1.5 bg-[#0E1626] border rounded-md px-2.5 h-8 min-w-0 transition-colors cursor-pointer ${
                isStrategyDropdownOpen
                  ? 'border-[#38BDF8] text-[#38BDF8]'
                  : 'border-[#23324B] hover:border-[#38BDF8]/60 text-[#E2E8F0]'
              }`}
            >
              <Sliders className="w-3.5 h-3.5 text-[#38BDF8] shrink-0" />
              <span className="text-xs font-extrabold truncate max-w-[165px]">
                {selectedStrategyName}
              </span>
              <ChevronDown
                className={`w-3.5 h-3.5 text-[#94A3B8] shrink-0 transition-transform duration-150 ${
                  isStrategyDropdownOpen ? 'rotate-180 text-[#38BDF8]' : ''
                }`}
              />
            </button>

            <PortalPopover
              isOpen={isStrategyDropdownOpen}
              onClose={() => setIsStrategyDropdownOpen(false)}
              triggerRef={strategyButtonRef}
              align="left"
              role="listbox"
              ariaLabel="Options strategy selector"
              className="w-64 rounded-md bg-[#0E1626] border border-[#23324B] p-1.5 shadow-none"
            >
              <div className="px-2 py-1 mb-1 border-b border-[#23324B] flex items-center justify-between">
                <span className="text-[10px] font-bold uppercase tracking-wider text-[#94A3B8]">
                  Options Strategies ({allStrategies.length})
                </span>
                <span className="text-[9.5px] font-mono text-[#38BDF8]">{underlyingCode}</span>
              </div>
              <div className="max-h-72 overflow-y-auto space-y-0.5 pr-0.5">
                {allStrategies.map((strat) => {
                  const isActive = strat.name === selectedStrategyName;
                  return (
                    <button
                      key={strat.name}
                      type="button"
                      role="option"
                      aria-selected={isActive}
                      onClick={() => {
                        setSelectedStrategyName(strat.name as OptionStrategyName);
                        setViewMode('PREVIEW');
                        setIsStrategyDropdownOpen(false);
                      }}
                      className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-md text-left text-xs transition-colors cursor-pointer ${
                        isActive
                          ? 'bg-[#1B283E] border border-[#23324B] text-[#38BDF8] font-bold'
                          : 'border border-transparent text-[#E2E8F0] hover:bg-[#1B283E] font-medium'
                      }`}
                    >
                      <span className="truncate flex items-center gap-1.5">
                        <span>{strat.name}</span>
                        {isSingleLegOptionStrategy(strat.name) && (
                          <span className="text-[9.5px] px-1 py-0.5 rounded bg-[#0E1626] border border-[#23324B] text-[#10B981] font-mono shrink-0">
                            1-Leg · 1–2%
                          </span>
                        )}
                      </span>
                      {isActive && <Check className="w-3.5 h-3.5 text-[#38BDF8] shrink-0" />}
                    </button>
                  );
                })}
              </div>
            </PortalPopover>

            {onSelectSymbol ? (
              <>
                <button
                  ref={underlyingButtonRef}
                  type="button"
                  onClick={() => {
                    setIsStrategyDropdownOpen(false);
                    setIsExpiryDropdownOpen(false);
                    setIsUnderlyingDropdownOpen((prev) => !prev);
                  }}
                  aria-haspopup="listbox"
                  aria-expanded={isUnderlyingDropdownOpen}
                  aria-label="Select Underlying Pair"
                  className={`flex items-center gap-1.5 bg-[#0E1626] border rounded-md px-2 h-8 font-mono-numbers transition-colors cursor-pointer ${
                    isUnderlyingDropdownOpen
                      ? 'border-[#38BDF8]'
                      : 'border-[#23324B] hover:border-[#38BDF8]/60'
                  }`}
                >
                  <span className="text-[11px] font-bold text-[#38BDF8]">
                    {underlyingCode}
                  </span>
                  <span
                    className={`text-[11px] font-bold tabular-nums px-1 py-0.5 rounded transition-colors ${
                      priceFlash === 'UP'
                        ? 'text-[#10B981] bg-[#0E1626]'
                        : priceFlash === 'DOWN'
                        ? 'text-[#F87171] bg-[#0E1626]'
                        : 'text-[#E2E8F0]'
                    }`}
                  >
                    ${livePrice.toLocaleString(undefined, { maximumFractionDigits: 0 })}
                  </span>
                  <ChevronDown
                    className={`w-3 h-3 text-[#94A3B8] shrink-0 transition-transform duration-150 ${
                      isUnderlyingDropdownOpen ? 'rotate-180 text-[#38BDF8]' : ''
                    }`}
                  />
                </button>

                <PortalPopover
                  isOpen={isUnderlyingDropdownOpen}
                  onClose={() => setIsUnderlyingDropdownOpen(false)}
                  triggerRef={underlyingButtonRef}
                  align="left"
                  role="listbox"
                  ariaLabel="Underlying pair selector"
                  className="w-56 rounded-md bg-[#0E1626] border border-[#23324B] p-1.5 font-mono-numbers shadow-none"
                >
                  <div className="px-2 py-1 mb-1 border-b border-[#23324B] text-[10px] font-sans font-bold uppercase tracking-wider text-[#94A3B8]">
                    Underlying Asset
                  </div>
                  <div className="max-h-64 overflow-y-auto space-y-0.5 pr-0.5">
                    {Object.keys(markets).map((sym) => {
                      const isActive = sym === selectedSymbol;
                      const mktPrice = Number(markets[sym]?.markPrice || 0);
                      return (
                        <button
                          key={sym}
                          type="button"
                          role="option"
                          aria-selected={isActive}
                          onClick={() => {
                            onSelectSymbol(sym);
                            setIsUnderlyingDropdownOpen(false);
                          }}
                          className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-md text-left text-[11px] transition-colors cursor-pointer ${
                            isActive
                              ? 'bg-[#1B283E] border border-[#23324B] text-[#38BDF8] font-bold'
                              : 'border border-transparent text-[#E2E8F0] hover:bg-[#1B283E]'
                          }`}
                        >
                          <span className="flex items-center gap-1.5 truncate">
                            <span className="font-bold text-[#38BDF8]">{extractPairBaseSymbol(sym)}</span>
                            <span className="text-[10px] text-[#94A3B8]">{sym}</span>
                          </span>
                          <span className="flex items-center gap-1.5 shrink-0 tabular-nums text-[#E2E8F0]">
                            {mktPrice > 0 && (
                              <span>${mktPrice.toLocaleString(undefined, { maximumFractionDigits: mktPrice >= 100 ? 0 : 2 })}</span>
                            )}
                            {isActive && <Check className="w-3 h-3 text-[#38BDF8]" />}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </PortalPopover>
              </>
            ) : (
              <span className="inline-flex items-center gap-1.5 px-2 h-8 rounded-md bg-[#0E1626] border border-[#23324B] text-[11px] font-mono-numbers font-bold text-[#38BDF8] tabular-nums">
                <span>{underlyingCode}</span>
                <span className="text-[#E2E8F0]">${livePrice.toLocaleString(undefined, { maximumFractionDigits: 0 })}</span>
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Explicit Exact Blocker / Execution State Strip when Armed */}
            {isOptionsAutoArmed && autoPilotEvaluation.blockReason && (
              <div className="inline-flex flex-wrap items-center gap-1.5 px-2 py-1 rounded-md border border-[#23324B] bg-[#0E1626]">
                <span
                  className={`px-2 py-0.5 rounded text-[10px] font-mono font-bold border max-w-[340px] truncate ${
                    autoPilotEvaluation.phase === 'BLOCKED' || autoPilotEvaluation.phase === 'HALTED'
                      ? 'bg-[#2A0E14] border-[#F87171]/50 text-[#FCA5A5]'
                      : 'bg-[#1B283E] border-[#F59E0B]/40 text-[#FCD34D]'
                  }`}
                  title={`[${autoPilotEvaluation.blockStage || 'GUARD'}] ${autoPilotEvaluation.blockReason}`}
                >
                  [{autoPilotEvaluation.blockStage || 'GUARD'}] {autoPilotEvaluation.blockReason}
                </span>
                {renderBlockerActionButton(true)}
              </div>
            )}

            {/* Status Badge */}
            {isHardNoTradeBlocked ? (
              <div className="flex items-center gap-1.5">
                <span
                  className={`inline-flex items-center gap-1 px-2 py-1 rounded-md border text-[10px] font-bold uppercase tracking-wide whitespace-nowrap ${
                    manualCircuitBreakerOverride && !isOptionsAutoArmed
                      ? 'bg-[#0E1626] border-[#23324B] text-[#F59E0B]'
                      : 'bg-[#0E1626] border-[#23324B] text-[#F87171]'
                  }`}
                >
                  {manualCircuitBreakerOverride && !isOptionsAutoArmed ? (
                    <AlertTriangle className="w-3 h-3 text-[#F59E0B] shrink-0" />
                  ) : (
                    <ShieldAlert className="w-3 h-3 text-[#F87171] shrink-0" />
                  )}
                  <span>
                    {manualCircuitBreakerOverride && !isOptionsAutoArmed
                      ? 'MANUAL OVERRIDE'
                      : 'HARD FILTER LOCKED'}
                  </span>
                </span>
                {!isOptionsAutoArmed && (
                  <button
                    type="button"
                    onClick={() => setManualCircuitBreakerOverride((prev) => !prev)}
                    className="px-2 py-1 rounded-md bg-[#0E1626] hover:bg-[#1B283E] border border-[#23324B] text-[10px] font-bold text-[#E2E8F0] transition cursor-pointer whitespace-nowrap"
                    title="Manual staging override while Auto-Pilot is OFF (<=1% Risk & 0.50 Delta Auto-Roll remain strictly enforced)"
                  >
                    {manualCircuitBreakerOverride ? 'Re-Lock' : 'Override'}
                  </button>
                )}
              </div>
            ) : optionsLabCprRouting.allowAutoPilot ? (
              <span
                className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-[#1B283E] border border-[#23324B] text-[#10B981] text-[10px] font-bold uppercase tracking-wide whitespace-nowrap"
                title={optionsLabCprRouting.statusMessage}
              >
                <ShieldCheck className="w-3 h-3 text-[#10B981] shrink-0" />
                <span>{optionsLabCprRouting.statusBadge}</span>
              </span>
            ) : (
              <span
                className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-[#1B283E] border border-[#23324B] text-[#F59E0B] text-[10px] font-bold uppercase tracking-wide whitespace-nowrap"
                title={optionsLabCprRouting.statusMessage}
              >
                <Compass className="w-3 h-3 text-[#F59E0B] shrink-0" />
                <span>{optionsLabCprRouting.statusBadge}</span>
              </span>
            )}

            {/* Utility Icon Buttons */}
            <button
              type="button"
              disabled={isLoadingLiveChain}
              onClick={() =>
                void fetchLiveIronCondorChain(
                  activeRoutedSetup?.underlying || supportedUnderlying || undefined,
                  activeRoutedSetup?.expiryDdMmYy
                )
              }
              title="Refresh live Delta Exchange India option chain"
              className="h-7 w-7 rounded-md bg-[#0E1626] hover:bg-[#1B283E] border border-[#23324B] text-[#38BDF8] flex items-center justify-center disabled:opacity-40 transition cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isLoadingLiveChain ? 'animate-spin' : ''}`} />
            </button>
            <button
              type="button"
              onClick={() => setIsReportModalOpen(true)}
              title="View Institutional Strategy Report"
              className="h-7 w-7 rounded-md bg-[#0E1626] hover:bg-[#1B283E] border border-[#23324B] text-[#94A3B8] hover:text-[#38BDF8] flex items-center justify-center transition cursor-pointer"
            >
              <FileText className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setShowExactOutputModal(true)}
              title="View Strategy Output Specification"
              className="h-7 w-7 rounded-md bg-[#0E1626] hover:bg-[#1B283E] border border-[#23324B] text-[#94A3B8] hover:text-[#38BDF8] flex items-center justify-center transition cursor-pointer"
            >
              <Info className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* Sub-Header Controls: Expiry Pills + 1:1 Equal Lots Stepper */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          {/* Expiry Selector (Portal Dropdown + Quick Pills on Wide Views) */}
          <div className="flex flex-wrap items-center gap-1.5 min-w-0">
            <button
              ref={expiryButtonRef}
              type="button"
              onClick={() => {
                setIsStrategyDropdownOpen(false);
                setIsUnderlyingDropdownOpen(false);
                setIsExpiryDropdownOpen((prev) => !prev);
              }}
              aria-haspopup="listbox"
              aria-expanded={isExpiryDropdownOpen}
              aria-label="Select Options Expiry"
              title={`Expiry settles 12:00 UTC (17:30 IST) on ${selectedExpiryCycle.dateStr}`}
              className={`inline-flex items-center gap-1.5 px-2 py-1 rounded-md border text-[10.5px] font-mono-numbers font-bold transition-colors cursor-pointer whitespace-nowrap ${
                isExpiryDropdownOpen
                  ? 'bg-[#1B283E] border-[#38BDF8] text-[#38BDF8]'
                  : 'bg-[#0E1626] border-[#23324B] hover:border-[#38BDF8]/60 text-[#38BDF8]'
              }`}
            >
              <Clock className="w-3 h-3 text-[#38BDF8] shrink-0" />
              <span className="text-[#94A3B8] font-sans uppercase text-[9.5px] tracking-wider">Exp</span>
              <span>
                {selectedExpiryCycle.dateStr} ({selectedExpiryCycle.dte === 0 ? '0d' : `${selectedExpiryCycle.dte}d`})
              </span>
              <ChevronDown
                className={`w-3 h-3 text-[#94A3B8] transition-transform duration-150 ${
                  isExpiryDropdownOpen ? 'rotate-180 text-[#38BDF8]' : ''
                }`}
              />
            </button>

            <PortalPopover
              isOpen={isExpiryDropdownOpen}
              onClose={() => setIsExpiryDropdownOpen(false)}
              triggerRef={expiryButtonRef}
              align="left"
              role="listbox"
              ariaLabel="Options expiry selector"
              className="w-60 rounded-md bg-[#0E1626] border border-[#23324B] p-1.5 font-mono-numbers shadow-none"
            >
              <div className="px-2 py-1 mb-1 border-b border-[#23324B] flex items-center justify-between text-[10px] font-sans">
                <span className="font-bold uppercase tracking-wider text-[#94A3B8]">Expiry Cycle</span>
                <span className="text-[9.5px] font-mono text-[#10B981] font-bold">
                  {resolvedExpiryPolicy.rolledTo2Dte ? '2-DTE AUTO-ROLL' : '0-DTE · 12:00 UTC'}
                </span>
              </div>
              <div className="space-y-0.5">
                {expiryOptions.map(({ label, cycle }) => {
                  const isSelected = selectedExpiryCycle.dateStr === cycle.dateStr;
                  return (
                    <button
                      key={`${label}-${cycle.dateStr}`}
                      type="button"
                      role="option"
                      aria-selected={isSelected}
                      onClick={() => {
                        setSelectedExpiryCycle(cycle);
                        setIsExpiryDropdownOpen(false);
                      }}
                      className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-md text-left text-[11px] transition-colors cursor-pointer ${
                        isSelected
                          ? 'bg-[#1B283E] border border-[#23324B] text-[#38BDF8] font-bold'
                          : 'border border-transparent text-[#E2E8F0] hover:bg-[#1B283E]'
                      }`}
                    >
                      <span className="flex items-center gap-1.5">
                        <span>{cycle.dateStr}</span>
                        <span className="text-[10px] text-[#94A3B8] font-sans">({label})</span>
                      </span>
                      <span className="flex items-center gap-1.5 shrink-0">
                        <span className="px-1.5 py-0.5 rounded bg-[#060B14] border border-[#23324B] text-[9.5px] text-[#38BDF8]">
                          {cycle.dte === 0 ? '0d' : `${cycle.dte}d`}
                        </span>
                        {isSelected && <Check className="w-3 h-3 text-[#38BDF8]" />}
                      </span>
                    </button>
                  );
                })}
              </div>
            </PortalPopover>

            {/* Pre-Flight 0-DTE / 2-DTE Roll-Forward Policy Badge */}
            <span
              className={`inline-flex items-center gap-1 px-2 py-1 rounded-md border text-[10px] font-mono-numbers font-bold whitespace-normal break-words ${
                resolvedExpiryPolicy.rolledTo2Dte
                  ? 'bg-[#0E1626] border-[#23324B] text-[#F59E0B]'
                  : 'bg-[#0E1626] border-[#23324B] text-[#10B981]'
              }`}
              title={`Today's 0-DTE settlement is 12:00 UTC (17:30 IST). Hours remaining: ${resolvedExpiryPolicy.hoursUntilTodayExpiry.toFixed(1)}h.`}
            >
              <Clock className="w-3 h-3 shrink-0" />
              <span>{resolvedExpiryPolicy.badgeText}</span>
            </span>
          </div>

          {/* Single-Leg 1%-2% Risk Cap Auto-Sizer OR Multi-Leg 1:1 Equal Lots Stepper */}
          {isSingleLegStrategyActive ? (
            <div
              className="flex flex-wrap items-center gap-2 bg-[#0E1626] border border-[#23324B] rounded-md px-2.5 py-1.5 font-mono-numbers"
              title="Defined-risk Single-Leg lot sizing strictly clamped between 1% and 2% of active mode account balance (default 1%)."
            >
              <span className="text-[10px] font-bold text-[#94A3B8] uppercase tracking-wider">
                Risk Cap (1–2%)
              </span>
              <input
                type="range"
                min={SINGLE_LEG_MIN_RISK_PCT}
                max={SINGLE_LEG_MAX_RISK_PCT}
                step={0.25}
                value={singleLegRiskPercent}
                onChange={(e) => setSingleLegRiskPercent(Number(e.target.value))}
                aria-label="Single-Leg Risk Percent Slider"
                className="w-20 accent-[#10B981] cursor-pointer"
              />
              <input
                type="number"
                min={SINGLE_LEG_MIN_RISK_PCT}
                max={SINGLE_LEG_MAX_RISK_PCT}
                step={0.25}
                value={singleLegRiskPercent}
                onChange={(e) => {
                  const val = Number(e.target.value);
                  if (Number.isFinite(val)) setSingleLegRiskPercent(val);
                }}
                aria-label="Single-Leg Risk Percent Input"
                className="w-14 h-6 rounded bg-[#141E30] border border-[#23324B] text-center text-[11px] font-extrabold text-[#38BDF8] focus:outline-none focus:border-[#38BDF8] tabular-nums"
              />
              <span className="text-[10px] font-bold text-[#94A3B8]">%</span>
              <span
                className={`px-1.5 py-0.5 rounded border text-[10px] font-extrabold tabular-nums ${
                  activeSingleLegSizing && activeSingleLegSizing.canExecute
                    ? 'bg-[#141E30] border-[#10B981]/50 text-[#10B981]'
                    : 'bg-[#2A0E14] border-[#F87171]/60 text-[#F87171]'
                }`}
              >
                {activeSingleLegSizing ? `${activeSingleLegSizing.lots} Lots` : '0 Lots'}
              </span>
            </div>
          ) : (
            <div
              className="flex items-center gap-1 bg-[#0E1626] border border-[#23324B] rounded-md px-2 py-1 font-mono-numbers"
              title={`1:1 Equal Lots across all ${displayPosition.legs.length} legs (~$${netSpreadMarginPerLotUsd.toFixed(2)}/lot · Auto=${autoBasketLots})`}
            >
              <span className="text-[10px] font-bold text-[#94A3B8] uppercase tracking-wider mr-0.5">
                1:1 Lots
              </span>
              <button
                type="button"
                onClick={() => setBasketLots((prev) => Math.max(1, prev - 1))}
                disabled={basketLots <= 1}
                aria-label="Decrease Equal Lots"
                className="h-9 w-9 sm:h-5 sm:w-5 rounded bg-[#141E30] border border-[#23324B] hover:border-[#38BDF8] text-[#38BDF8] flex items-center justify-center disabled:opacity-40 cursor-pointer"
              >
                <Minus className="w-3 h-3" />
              </button>
              <input
                type="number"
                min={1}
                max={500}
                step={1}
                value={basketLots}
                onChange={(e) => {
                  const parsed = parseInt(e.target.value, 10);
                  if (Number.isFinite(parsed) && parsed >= 1) {
                    setBasketLots(parsed);
                  }
                }}
                aria-label="1:1 Equal Lots"
                className="w-12 sm:w-10 h-9 sm:h-5 rounded bg-[#141E30] border border-[#23324B] text-center text-[11px] font-extrabold text-[#10B981] focus:outline-none focus:border-[#38BDF8] tabular-nums"
              />
              <button
                type="button"
                onClick={() => setBasketLots((prev) => Math.min(500, prev + 1))}
                aria-label="Increase Equal Lots"
                className="h-9 w-9 sm:h-5 sm:w-5 rounded bg-[#141E30] border border-[#23324B] hover:border-[#38BDF8] text-[#38BDF8] flex items-center justify-center cursor-pointer"
              >
                <Plus className="w-3 h-3" />
              </button>
              {isCustomBasketLots && (
                <button
                  type="button"
                  onClick={resetBasketLotsToAuto}
                  title={`Reset to auto-calculated ${autoBasketLots} lots`}
                  className="ml-0.5 min-h-[36px] sm:min-h-0 px-2 sm:px-1.5 py-1 sm:py-0.5 rounded bg-[#38BDF8] border border-[#38BDF8] text-[9px] font-bold text-[#082F49] hover:bg-[#7DD3FC] cursor-pointer"
                >
                  AUTO
                </button>
              )}
            </div>
          )}
        </div>

        {/* Per-Symbol Options Lock Banner (Blocks Manual & Auto-Pilot only for this underlying/contract in active mode) */}
        {isSingleStrategyLocked && (
          <div className="flex flex-wrap items-center justify-between gap-2 px-2.5 py-2 rounded-md bg-[#1B283E] border border-[#23324B] text-[#F59E0B] text-[10.5px] font-mono-numbers">
            <div className="flex items-center gap-1.5 min-w-0">
              <Lock className="w-3.5 h-3.5 text-[#F59E0B] shrink-0" />
              <span className="font-extrabold tracking-wide break-words">
                {activePerSymbolLockMsg}
              </span>
            </div>
            {pos?.strategyGroupId && (
              <span className="text-[9.5px] text-[#F59E0B]/80 whitespace-nowrap">
                Group: {pos.strategyGroupId}
              </span>
            )}
          </div>
        )}

        {/* Active Position Banner (Only when a real/paper position is open) */}
        {pos && (
          <div className="flex flex-wrap items-center justify-between gap-2 px-2.5 py-2 rounded-md bg-[#1B283E] border border-[#23324B] text-[11px] font-mono-numbers">
            <div className="flex flex-wrap items-center gap-2 min-w-0">
              <span className="inline-flex items-center gap-1.5 font-extrabold text-[#10B981]">
                <span className="h-2 w-2 rounded-full bg-[#10B981]" />
                <span>ACTIVE: {pos.strategyName} ({pos.legs.length} Legs)</span>
              </span>
              <span className={`font-extrabold tabular-nums ${liveMtmFormatted.sentimentClass}`}>
                {liveMtmFormatted.usdText}
                <span className="text-[10px] text-[#94A3B8] font-normal ml-1">({liveMtmFormatted.inrText})</span>
              </span>
              <span className="text-[10px] text-[#F59E0B] font-sans font-medium">
                Open (not in Trade History until closed)
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => setViewMode(viewMode === 'ACTIVE' ? 'PREVIEW' : 'ACTIVE')}
                className="min-h-[40px] sm:min-h-0 px-2.5 sm:px-2 py-1 sm:py-0.5 rounded bg-[#0E1626] border border-[#23324B] text-[10px] font-bold text-[#38BDF8] hover:border-[#38BDF8] transition cursor-pointer"
              >
                {viewMode === 'ACTIVE' ? 'Preview' : 'View Active'}
              </button>
              <button
                type="button"
                onClick={() => void handleCancelLegacyOptionSl()}
                disabled={isCancellingOptionSl || isLiveUnverified}
                title="Cancel any legacy exchange stop-loss orders on open option legs to match SL: NONE"
                className="min-h-[40px] sm:min-h-0 px-2.5 sm:px-2 py-1 sm:py-0.5 rounded bg-[#1B283E] hover:bg-[#5B2204] disabled:opacity-50 border border-[#23324B] text-[10px] font-bold text-[#F59E0B] inline-flex items-center gap-1 transition cursor-pointer whitespace-nowrap"
              >
                <ShieldCheck className="w-3 h-3 shrink-0" />
                <span>{isCancellingOptionSl ? 'Clearing SL...' : 'Cancel Option SL'}</span>
              </button>
              <button
                type="button"
                onClick={() => setShowConfirmExitModal(true)}
                className="min-h-[40px] sm:min-h-0 px-3 sm:px-2.5 py-1 sm:py-0.5 rounded bg-[#141E30] hover:bg-[#1B283E] border border-[#F87171]/50 text-[#F87171] text-[10px] font-bold inline-flex items-center gap-1 transition cursor-pointer"
              >
                <XCircle className="w-3 h-3" />
                <span>Close Entire Strategy</span>
              </button>
            </div>
          </div>
        )}

        {/* Critical Timeframe Conflict / Hard Filter / Phantom Alerts (Compact) */}
        {hasTimeframeConflict && !forceSpotDirection && (
          <div className="px-2.5 py-2 rounded-md bg-[#0E1626] border border-[#23324B] text-[#F59E0B] flex flex-wrap items-center justify-between gap-2 text-[11px]">
            <div className="flex items-center gap-1.5 min-w-0 flex-1">
              <AlertTriangle className="w-3.5 h-3.5 text-[#F59E0B] shrink-0" />
              <span className="font-semibold truncate" title={conflictMessage || undefined}>
                {conflictMessage}
              </span>
            </div>
            <button
              type="button"
              onClick={() => setForceSpotDirection(true)}
              className="px-2 py-0.5 rounded bg-[#1B283E] hover:bg-[#23324B] border border-[#23324B] text-[#F59E0B] text-[10px] font-bold cursor-pointer shrink-0"
            >
              Force Spot
            </button>
          </div>
        )}

        {isHardNoTradeBlocked && hardNoTradeReasons.length > 0 && (
          <div
            className={`px-2.5 py-2 rounded-md border border-[#23324B] bg-[#0E1626] text-[10.5px] font-mono-numbers space-y-0.5 ${
              manualCircuitBreakerOverride && !isAutoPilotEnabled
                ? 'text-[#F59E0B]'
                : 'text-[#F87171]'
            }`}
          >
            {hardNoTradeReasons.map((reason, idx) => (
              <div key={idx} className="flex items-start gap-1.5">
                <AlertTriangle className="w-3 h-3 shrink-0 mt-0.5 opacity-80" />
                <span className="break-words">{reason}</span>
              </div>
            ))}
          </div>
        )}

        {hasPhantomWarning && (
          <div className="px-2.5 py-1.5 rounded-md bg-[#1B283E] border border-[#23324B] flex items-center justify-between gap-2 text-[10.5px] text-[#F87171]">
            <span>Unverified local option state detected (0 live exchange legs).</span>
            <button
              type="button"
              onClick={() => clearPhantomLocalPosition()}
              className="px-2 py-0.5 rounded bg-[#F87171] hover:bg-[#FCA5A5] text-[#1C1C1C] font-bold text-[10px] cursor-pointer shrink-0"
            >
              Clear Local
            </button>
          </div>
        )}

        {/* Multi-Leg / Single-Leg Compact Grid with Live Bid/Ask Spread % & Net Margin Required */}
        <div className="rounded-md bg-[#0E1626] border border-[#23324B] overflow-hidden">
          {isLoadingLiveChain &&
          ((selectedStrategyName === 'Iron Condor' && !liveIronCondorSetup) ||
            ((selectedStrategyName === 'Bull Call Spread' || selectedStrategyName === 'Bear Put Spread') &&
              !liveDebitSpreadSetup) ||
            ((selectedStrategyName === 'Long Call' || selectedStrategyName === 'Long Put') &&
              !liveSingleLegSetup)) ? (
            <div className="flex items-center gap-2 px-3 py-3 text-[11px] font-mono text-[#38BDF8]">
              <RefreshCw className="w-3.5 h-3.5 animate-spin shrink-0" />
              <span>
                Filtering Delta India chain ({resolvedExpiryPolicy.dteLabel} · Bid/Ask Spread &le; {OPTIONS_LAB_CPR_THRESHOLDS.maxBidAskSpreadPct}%)...
              </span>
            </div>
          ) : (
            <div className="divide-y divide-[#23324B] font-mono-numbers">
              {(isLiveIronCondorPreview && liveIronCondorSetup
                ? liveIronCondorSetup.legs.map((leg) => ({
                    id: leg.symbol,
                    symbol: leg.symbol,
                    action: leg.action,
                    type: leg.optionType,
                    strike: leg.strike,
                    delta: leg.delta,
                    price: leg.midPrice > 0 ? leg.midPrice : leg.markPrice,
                    spreadPct: leg.bidAskSpreadPct,
                    netMarginUsd: leg.netMarginRequiredUsd,
                    contracts: leg.contracts,
                    isActiveLeg: false,
                    rawLeg: null as OptionLeg | null,
                  }))
                : isLiveDebitSpreadPreview && liveDebitSpreadSetup
                ? liveDebitSpreadSetup.legs.map((leg) => ({
                    id: leg.symbol,
                    symbol: leg.symbol,
                    action: leg.action,
                    type: leg.optionType,
                    strike: leg.strike,
                    delta: leg.delta,
                    price: leg.midPrice > 0 ? leg.midPrice : leg.markPrice,
                    spreadPct: leg.bidAskSpreadPct,
                    netMarginUsd: leg.netMarginRequiredUsd,
                    contracts: leg.contracts,
                    isActiveLeg: false,
                    rawLeg: null as OptionLeg | null,
                  }))
                : isLiveSingleLegPreview && liveSingleLegSetup
                ? [
                    {
                      id: liveSingleLegSetup.leg.symbol,
                      symbol: liveSingleLegSetup.leg.symbol,
                      action: liveSingleLegSetup.leg.action,
                      type: liveSingleLegSetup.leg.optionType,
                      strike: liveSingleLegSetup.leg.strike,
                      delta: liveSingleLegSetup.leg.delta,
                      price: liveSingleLegSetup.entryPremium,
                      spreadPct: liveSingleLegSetup.leg.bidAskSpreadPct,
                      netMarginUsd:
                        activeSingleLegSizing && activeSingleLegSizing.lots >= 1
                          ? activeSingleLegSizing.maxDefinedLossUsd
                          : liveSingleLegSetup.oneLotMaxLossUsd,
                      contracts: activeSingleLegSizing?.lots ?? liveSingleLegSetup.lots,
                      isActiveLeg: false,
                      rawLeg: null as OptionLeg | null,
                    },
                  ]
                : displayPosition.legs.map((leg, idx) => {
                    const liveG = leg.symbol ? liveGreeksBySymbol[leg.symbol] : undefined;
                    const legMid =
                      liveG && Number(liveG.bestBid || 0) > 0 && Number(liveG.bestAsk || 0) >= Number(liveG.bestBid || 0)
                        ? +((Number(liveG.bestBid) + Number(liveG.bestAsk)) / 2).toFixed(2)
                        : liveG && liveG.markPrice > 0
                        ? liveG.markPrice
                        : leg.premiumCurrent || leg.premiumEntry || 0;
                    const legSpread =
                      liveG && Number(liveG.bestBid || 0) > 0 && Number(liveG.bestAsk || 0) >= Number(liveG.bestBid || 0) && legMid > 0
                        ? +(((Number(liveG.bestAsk) - Number(liveG.bestBid)) / legMid) * 100).toFixed(2)
                        : null;
                    const estLegMargin = +(
                      authoritativeBasketMarginUsd / Math.max(1, displayPosition.legs.length)
                    ).toFixed(2);
                    return {
                      id: leg.id || leg.symbol || `leg-${idx}`,
                      symbol: leg.symbol || '',
                      action: leg.action,
                      type: leg.type,
                      strike: leg.strike,
                      delta: liveG ? liveG.delta : leg.delta,
                      price: legMid,
                      spreadPct: legSpread,
                      netMarginUsd: estLegMargin,
                      contracts: leg.contracts,
                      isActiveLeg: Boolean(pos && viewMode === 'ACTIVE'),
                      rawLeg: leg as OptionLeg | null,
                    };
                  })
              ).map((leg) => {
                const isSell = leg.action === 'SELL';
                const absDelta = Math.abs(Number(leg.delta || 0));
                const isRollDanger = isSell && absDelta >= optionsDeltaRollThreshold;
                const spreadTooWide =
                  typeof leg.spreadPct === 'number' &&
                  leg.spreadPct > OPTIONS_LAB_CPR_THRESHOLDS.maxBidAskSpreadPct;
                return (
                  <div
                    key={leg.id}
                    title={leg.symbol}
                    className="flex flex-wrap items-center justify-between gap-2 px-2.5 py-2 text-[11px]"
                  >
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span
                        className={`px-1.5 py-0.5 rounded text-[9.5px] font-extrabold uppercase tracking-wider shrink-0 border ${
                          isSell
                            ? 'bg-[#0E1626] border-[#23324B] text-[#F87171]'
                            : 'bg-[#0E1626] border-[#23324B] text-[#10B981]'
                        }`}
                      >
                        {leg.action} {leg.type}
                      </span>
                      <span className="font-extrabold text-[#E2E8F0] tabular-nums whitespace-nowrap">
                        ${Number(leg.strike || 0).toLocaleString()}
                      </span>
                      <span
                        className={`text-[10.5px] tabular-nums whitespace-nowrap ${
                          isRollDanger ? 'text-[#F59E0B] font-bold' : 'text-[#94A3B8]'
                        }`}
                      >
                        · Δ {Number(leg.delta || 0).toFixed(2)}
                      </span>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0 tabular-nums">
                      <span className="text-[#38BDF8] font-semibold whitespace-nowrap" title="Live Mid-Price">
                        ${Number(leg.price || 0).toFixed(1)}
                      </span>
                      {typeof leg.spreadPct === 'number' && leg.spreadPct > 0 && (
                        <span
                          className={`px-1 py-0.5 rounded border text-[9.5px] font-bold whitespace-nowrap ${
                            spreadTooWide
                              ? 'bg-[#0E1626] border-[#23324B] text-[#F87171]'
                              : 'bg-[#0E1626] border-[#23324B] text-[#10B981]'
                          }`}
                          title="Live Bid-Ask Spread % (Guard <= 1.5%)"
                        >
                          Sprd {leg.spreadPct.toFixed(2)}%
                        </span>
                      )}
                      <span
                        className="px-1 py-0.5 rounded bg-[#141E30] border border-[#23324B] text-[9.5px] text-[#E2E8F0] whitespace-nowrap"
                        title="Estimated Net Margin Required for Leg"
                      >
                        Mgn ${Number(leg.netMarginUsd || 0).toFixed(2)}
                      </span>
                      <span className="px-1.5 py-0.5 rounded bg-[#141E30] border border-[#23324B] text-[10px] font-bold text-[#E2E8F0] whitespace-nowrap">
                        {leg.contracts} cts
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* Unified Net Strategy Profit Target & Hold-to-Expiry Policy Footer */}
          <div className="flex flex-wrap items-center justify-between gap-1.5 px-3 py-2 bg-[#141E30] border-t border-[#23324B] text-[10.5px] font-mono-numbers text-[#94A3B8]">
            <span className="font-semibold text-[#E2E8F0]">
              {isSingleLegStrategyActive ? (
                <>
                  Defined Max Loss = Premium Paid · Min <span className="text-[#10B981]">1:2 R:R</span> · Naked Shorts Blocked
                </>
              ) : (
                <>
                  Simultaneous Exit: <span className="text-[#10B981]">+{optionsProfitTargetPct}% Net PnL</span> · {OPTIONS_NO_SL_LABEL} · Hold to Expiry
                </>
              )}
            </span>
            <span className="text-[#64748B] whitespace-nowrap">
              {displayPosition.legs.length} {displayPosition.legs.length === 1 ? 'Leg' : 'Legs'} ·{' '}
              {isSingleLegStrategyActive && activeSingleLegSizing
                ? `${activeSingleLegSizing.lots} Lots (${activeSingleLegSizing.riskPercent}% Cap)`
                : `${basketLots} Lot Basket`}
            </span>
          </div>
        </div>

        {/* Single-Leg 1%-2% Defined-Risk Breakdown & Minimum 1:2 R:R (2R) Suggestion Card */}
        {isSingleLegStrategyActive && activeSingleLegSizing && (
          <div className="p-3 rounded-md bg-[#0E1626] border border-[#23324B] space-y-2.5 text-[10.5px] font-mono-numbers">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-1.5 border-b border-[#23324B]">
              <span className="font-bold uppercase tracking-wider text-[#38BDF8]">
                {selectedStrategyName} · Defined-Risk Sizing ({optionsLabMode})
              </span>
              <span className="text-[#94A3B8] tabular-nums">
                Bal ${activeSingleLegSizing.accountBalanceUsd.toFixed(2)} · Mult {activeSingleLegSizing.contractMultiplier}
              </span>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              <div className="p-2 rounded bg-[#141E30] border border-[#23324B]">
                <span className="text-[9.5px] text-[#94A3B8] uppercase block">Risk Budget ({activeSingleLegSizing.riskPercent}%)</span>
                <span className="text-xs font-bold text-[#38BDF8] tabular-nums">
                  ${activeSingleLegSizing.maxRiskUsd.toFixed(2)}
                </span>
              </div>
              <div className="p-2 rounded bg-[#141E30] border border-[#23324B]">
                <span className="text-[9.5px] text-[#94A3B8] uppercase block">1-Lot Risk (Prem × Mult)</span>
                <span className="text-xs font-bold text-[#E2E8F0] tabular-nums">
                  ${activeSingleLegSizing.oneLotMaxLossUsd.toFixed(2)}
                </span>
              </div>
              <div className="p-2 rounded bg-[#141E30] border border-[#23324B]">
                <span className="text-[9.5px] text-[#94A3B8] uppercase block">Auto Lots (Floor)</span>
                <span
                  className={`text-xs font-bold tabular-nums ${
                    activeSingleLegSizing.canExecute ? 'text-[#10B981]' : 'text-[#F87171]'
                  }`}
                >
                  {activeSingleLegSizing.lots} {activeSingleLegSizing.lots === 1 ? 'Lot' : 'Lots'}
                </span>
              </div>
              <div className="p-2 rounded bg-[#141E30] border border-[#23324B]">
                <span className="text-[9.5px] text-[#94A3B8] uppercase block">Max Loss Paid</span>
                <span className="text-xs font-bold text-[#F87171] tabular-nums">
                  -${activeSingleLegSizing.maxDefinedLossUsd.toFixed(2)} ({activeSingleLegSizing.actualRiskPctOfBalance.toFixed(2)}%)
                </span>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 px-2.5 py-2 rounded bg-[#141E30] border border-[#23324B] text-[10.5px]">
              <span className="font-bold text-[#10B981]">
                Min 1:2 R:R Target: Exit Prem ${activeSingleLegSizing.suggestedTwoRTargetPremium.toFixed(2)} (+${activeSingleLegSizing.suggestedTwoRTargetProfitUsd.toFixed(2)} vs -{activeSingleLegSizing.suggestedStopLossPct}% ref @ ${activeSingleLegSizing.suggestedStopPremium.toFixed(2)})
              </span>
              <span className="text-[#94A3B8] tabular-nums">
                Full 2R (+200% Prem): ${activeSingleLegSizing.fullDefinedTwoRTargetPremium.toFixed(2)} (+${activeSingleLegSizing.fullDefinedTwoRProfitUsd.toFixed(2)})
              </span>
            </div>

            {!activeSingleLegSizing.canExecute && (
              <div
                role="alert"
                className="flex items-center gap-2 px-2.5 py-2 rounded bg-[#2A0E14] border border-[#F87171] text-[#FCA5A5] text-[11px] font-semibold"
              >
                <AlertTriangle className="w-4 h-4 text-[#F87171] shrink-0" />
                <span>{activeSingleLegSizing.blockReason || 'Risk exceeds 2% cap for 1 lot'}</span>
              </div>
            )}
          </div>
        )}

        {liveChainError &&
          ((selectedStrategyName === 'Iron Condor' && !liveIronCondorSetup) ||
            ((selectedStrategyName === 'Bull Call Spread' || selectedStrategyName === 'Bear Put Spread') &&
              !liveDebitSpreadSetup) ||
            ((selectedStrategyName === 'Long Call' || selectedStrategyName === 'Long Put') &&
              !liveSingleLegSetup)) && (
            <div className="px-2.5 py-1.5 rounded-md bg-[#1B283E] border border-[#23324B] text-[10.5px] font-mono text-[#F59E0B]">
              Liquidity Guard note: {liveChainError}.
            </div>
          )}

        {/* Module 4: Strategy Target Basis & Unbounded Upside Pre-Flight Gate */}
        <div className="p-2.5 rounded-md bg-[#0E1626] border border-[#23324B] space-y-2 text-[10.5px] font-mono-numbers">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-bold uppercase tracking-wider text-[#94A3B8]">
              Profit Target Basis ·{' '}
              <span className={unifiedPayoffMetrics.pctOfMaxProfitApplicable ? 'text-[#10B981]' : 'text-[#F59E0B]'}>
                {unifiedPayoffMetrics.pctOfMaxProfitApplicable ? `+${optionsProfitTargetPct}% Max Profit Bounded` : 'Unbounded Max Profit'}
              </span>
            </span>
            <span className="text-[#E2E8F0] tabular-nums">
              {unifiedPayoffMetrics.configuredTargetUsd !== null
                ? `Net Target: +$${unifiedPayoffMetrics.configuredTargetUsd.toFixed(2)}`
                : 'Select Alternative Target'}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                { id: 'PCT_OF_MAX_PROFIT' as OptionProfitTargetBasis, label: '% of Max Profit' },
                { id: 'FIXED_NET_USD' as OptionProfitTargetBasis, label: 'Fixed $ Net' },
                { id: 'PREMIUM_ROI_PCT' as OptionProfitTargetBasis, label: 'Premium ROI %' },
                { id: 'MARGIN_ROI_PCT' as OptionProfitTargetBasis, label: 'Margin ROI %' },
              ] as const
            ).map((basisOpt) => {
              const isSelected = targetBasis === basisOpt.id;
              const isDisabledPct =
                basisOpt.id === 'PCT_OF_MAX_PROFIT' && !unifiedPayoffMetrics.pctOfMaxProfitApplicable;
              return (
                <button
                  key={basisOpt.id}
                  type="button"
                  onClick={() => setTargetBasis(basisOpt.id)}
                  className={`px-2 py-1 rounded border text-[10px] font-bold transition cursor-pointer ${
                    isSelected
                      ? 'bg-[#1B283E] border-[#38BDF8] text-[#38BDF8]'
                      : isDisabledPct
                      ? 'bg-[#060B14] border-[#23324B] text-[#64748B]'
                      : 'bg-[#141E30] border-[#23324B] text-[#94A3B8] hover:text-[#E2E8F0]'
                  }`}
                >
                  {basisOpt.label}
                  {isDisabledPct ? ' (N/A)' : ''}
                </button>
              );
            })}

            {targetBasis !== 'PCT_OF_MAX_PROFIT' && (
              <div className="inline-flex items-center gap-1.5 ml-auto bg-[#060B14] border border-[#23324B] rounded px-2 py-0.5">
                <span className="text-[9.5px] text-[#94A3B8]">
                  {targetBasis === 'FIXED_NET_USD' ? 'USD $' : 'ROI %'}
                </span>
                <input
                  type="number"
                  min={1}
                  step={targetBasis === 'FIXED_NET_USD' ? 5 : 10}
                  value={alternativeTargetValue ?? ''}
                  placeholder={targetBasis === 'FIXED_NET_USD' ? '25' : '50'}
                  onChange={(e) => {
                    const num = Number(e.target.value);
                    setAlternativeTargetValue(Number.isFinite(num) && num > 0 ? num : null);
                  }}
                  aria-label="Alternative Strategy Profit Target Value"
                  className="w-16 bg-transparent text-right text-xs font-bold text-[#10B981] focus:outline-none tabular-nums"
                />
              </div>
            )}
          </div>

          {unifiedPayoffMetrics.activationBlocked && unifiedPayoffMetrics.blockReasons.length > 0 && (
            <div className="px-2 py-1.5 rounded bg-[#1B283E] border border-[#F59E0B]/50 text-[#F59E0B] text-[10px]">
              Activation Gate: {unifiedPayoffMetrics.blockReasons.join(' · ')}
            </div>
          )}
        </div>

        {/* Full-Width Primary Deploy Action Button */}
        <button
          type="button"
          onClick={handleDeployPrimaryStrategy}
          disabled={
            isExecuting ||
            isLiveUnverified ||
            isLoadingLiveChain ||
            effectiveHardNoTradeBlocked ||
            isSingleStrategyLocked ||
            recoveryRequired ||
            unifiedPayoffMetrics.activationBlocked ||
            (isSingleLegStrategyActive && !(activeSingleLegSizing && activeSingleLegSizing.canExecute))
          }
          title={
            recoveryRequired
              ? 'RECOVERY_REQUIRED: Retry Coordinated Exit before opening new strategies'
              : isSingleLegStrategyActive && activeSingleLegSizing && !activeSingleLegSizing.canExecute
              ? activeSingleLegSizing.blockReason || 'Risk exceeds 2% cap for 1 lot'
              : unifiedPayoffMetrics.activationBlocked
              ? unifiedPayoffMetrics.blockReasons.join('; ')
              : isSingleStrategyLocked
              ? activePerSymbolLockMsg
              : isLiveUnverified
              ? 'Connect Delta Exchange API Keys in Settings to trade live'
              : effectiveHardNoTradeBlocked
              ? 'Execution locked by circuit breaker (click Override in header for manual staging)'
              : `Deploy ${selectedTemplate.name} (${resolvedExpiryPolicy.dteLabel} · ${OPTIONS_NO_SL_LABEL} · Simultaneous All-Leg Dispatch)`
          }
          className={`w-full py-3 px-4 rounded-lg disabled:bg-[#1B283E] disabled:text-[#64748B] disabled:cursor-not-allowed font-semibold text-xs tracking-wide border-0 shadow-none inline-flex items-center justify-center gap-2 transition cursor-pointer ${
            optionsLabMode === 'LIVE'
              ? 'bg-[#10B981] hover:bg-[#34D399] text-[#022C22]'
              : 'bg-[#10B981] hover:bg-[#34D399] text-[#022C22]'
          }`}
        >
          {isExecuting ? (
            <>
              <RefreshCw className="w-4 h-4 animate-spin" />
              <span>DEPLOYING {selectedTemplate.name.toUpperCase()} ({optionsLabMode})...</span>
            </>
          ) : isSingleStrategyLocked ? (
            <>
              <Lock className="w-3.5 h-3.5 text-[#F59E0B] shrink-0" />
              <span className="whitespace-normal text-center">{activePerSymbolLockMsg}</span>
            </>
          ) : isSingleLegStrategyActive && activeSingleLegSizing && !activeSingleLegSizing.canExecute ? (
            <>
              <AlertTriangle className="w-3.5 h-3.5 text-[#F87171] shrink-0" />
              <span className="whitespace-normal text-center">
                {activeSingleLegSizing.exceedsTwoPctForOneLot
                  ? 'RISK EXCEEDS 2% CAP FOR 1 LOT'
                  : `BLOCKED: 1 LOT EXCEEDS ${activeSingleLegSizing.riskPercent}% CAP`}
              </span>
            </>
          ) : unifiedPayoffMetrics.requiresAlternativeTargetBasis ? (
            <>
              <AlertTriangle className="w-3.5 h-3.5 text-[#F59E0B] shrink-0" />
              <span>SELECT ALTERNATIVE PROFIT TARGET (50% MAX PROFIT N/A)</span>
            </>
          ) : (
            <>
              <Play className="w-3.5 h-3.5 fill-current" />
              <span>
                {selectedStrategyName === 'Iron Condor'
                  ? `DEPLOY 4-LEG IRON CONDOR (${resolvedExpiryPolicy.dteLabel}) · ${optionsLabMode === 'LIVE' ? 'LIVE ALL LEGS' : 'PAPER'}`
                  : isSingleLegStrategyActive && activeSingleLegSizing
                  ? `DEPLOY ${selectedTemplate.name.toUpperCase()} (${activeSingleLegSizing.lots} LOTS · ${activeSingleLegSizing.riskPercent}% CAP) · ${optionsLabMode}`
                  : `DEPLOY ${selectedTemplate.name.toUpperCase()} (${resolvedExpiryPolicy.dteLabel}) · ${optionsLabMode === 'LIVE' ? 'LIVE ALL LEGS' : 'PAPER'}`}
              </span>
            </>
          )}
        </button>
      </div>

      {/* LIVE PRICE & TAKE PROFIT TRACKER (Right of Balanced 2-Column Workspace) */}
      <div className="min-w-0 max-w-full">
        <OptionsLivePriceTracker
          position={displayPosition}
          currentSpot={pos && viewMode === 'ACTIVE' ? (pos.underlyingPrice || curMarket.markPrice) : curMarket.markPrice}
          currencyPrefix={currencyPrefix}
          usdInrRate={liveUsdInrRate}
          isPositionActive={Boolean(pos && viewMode === 'ACTIVE')}
          onUpdateProfitTargetPct={(pct) => void setOptionsProfitTargetPct(pct)}
          payoffMetrics={unifiedPayoffMetrics}
        />
      </div>
      </div>

      {/* ═══════════════════════════════════════════════════════════════════════
          FULL-WIDTH: SECONDARY DIAGNOSTICS & PAYOFF CURVE DRAWER
          ═══════════════════════════════════════════════════════════════════════ */}
      <div id="options-diagnostics-drawer" className="w-full @container bg-[#0E1626] border border-[#23324B] shadow-none rounded-xl overflow-hidden min-w-0 max-w-full">
        {/* Clean Scrollable Diagnostic Tab Bar */}
        <div className="flex flex-wrap items-center gap-1.5 p-3.5 bg-[#0A101D] border-b border-[#23324B]">
          {(
            [
              { id: 'GREEKS' as const, label: 'Greeks & Matrix', icon: Layers },
              { id: 'LIQUIDITY' as const, label: `Vol & Liq (${currentLiquidityReport.score})`, icon: Activity },
              { id: 'DNA' as const, label: `Trade DNA (${optionsAnalytics?.totalTrades ?? optionsTradeDnaHistory.length})`, icon: BarChart2 },
              { id: 'AI_ANALYST' as const, label: 'AI Advisory', icon: Brain },
              { id: 'PREFLIGHT' as const, label: `Pre-Flight (${preFlightPassedCount}/5)`, icon: CheckCircle2 },
              { id: 'PRESETS' as const, label: '0-DTE Presets', icon: Zap },
              { id: 'AUDIT' as const, label: `Audit (${auditLogs.length})`, icon: Clock },
            ] as const
          ).map(({ id, label, icon: Icon }) => {
            const isOpen = activeDiagnosticTab === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => toggleDiagnosticTab(id)}
                className={`min-h-[38px] md:min-h-0 inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[11px] font-semibold border transition cursor-pointer whitespace-nowrap ${
                  isOpen
                    ? 'bg-[#38BDF8] border-[#38BDF8] text-[#082F49]'
                    : 'bg-[#141E30] border-[#23324B] text-[#94A3B8] hover:text-[#E2E8F0] hover:border-[#38BDF8]/40'
                }`}
              >
                <Icon className="w-3.5 h-3.5 shrink-0" />
                <span>{label}</span>
                {isOpen ? (
                  <ChevronUp className="w-3 h-3 shrink-0 opacity-75" />
                ) : (
                  <ChevronDown className="w-3 h-3 shrink-0 opacity-60" />
                )}
              </button>
            );
          })}
        </div>

        {/* Tab Panel Content (Collapsed when activeDiagnosticTab === null) */}

        {/* MODULE 2 & 7: OPTIONS GREEKS ENGINE + 2D SPOT × IV SCENARIO MATRIX */}
        {activeDiagnosticTab === 'GREEKS' && (
          <div className="p-5 space-y-4 font-mono-numbers text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-[#23324B]">
              <div>
                <h3 className="text-sm font-semibold text-[#F8FAFC] font-display">
                  Aggregate Portfolio Greeks &amp; 2D Scenario Matrix
                </h3>
                <p className="text-[11px] text-[#94A3B8] font-sans">
                  Scaled by verified contract multipliers &amp; leg directions. Data Confidence: {currentGreeksReport.dataConfidence}
                  {currentGreeksReport.hasMissingGreeks ? ' (Incomplete inputs flagged MISSING — never fabricated)' : ''}
                </p>
              </div>
              <span className="px-2 py-0.5 rounded bg-[#141E30] border border-[#23324B] text-[10px] text-[#F59E0B]">
                Theta: {currentGreeksReport.thetaStatus} · Vega: {currentGreeksReport.vegaStatus}
              </span>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
              {[
                { label: 'Net Delta', val: currentGreeksReport.netDelta !== null ? currentGreeksReport.netDelta.toFixed(4) : 'MISSING', color: 'text-[#38BDF8]' },
                { label: 'Net Gamma', val: currentGreeksReport.netGamma !== null ? currentGreeksReport.netGamma.toFixed(6) : 'MISSING', color: 'text-[#E2E8F0]' },
                { label: 'Net Theta (/d)', val: currentGreeksReport.netTheta !== null ? `$${currentGreeksReport.netTheta.toFixed(4)}` : 'MISSING', color: (currentGreeksReport.netTheta ?? 0) >= 0 ? 'text-[#10B981]' : 'text-[#F87171]' },
                { label: 'Net Vega (/1% IV)', val: currentGreeksReport.netVega !== null ? `$${currentGreeksReport.netVega.toFixed(4)}` : 'MISSING', color: 'text-[#F59E0B]' },
                { label: 'Mean IV %', val: currentGreeksReport.averageIvPct !== null ? `${currentGreeksReport.averageIvPct.toFixed(1)}%` : 'MISSING', color: 'text-[#E2E8F0]' },
              ].map((g) => (
                <div key={g.label} className="p-2.5 rounded-md bg-[#141E30] border border-[#23324B]">
                  <div className="text-[10px] text-[#94A3B8] uppercase">{g.label}</div>
                  <div className={`text-sm font-bold mt-0.5 tabular-nums ${g.val === 'MISSING' ? 'text-[#F59E0B]' : g.color}`}>
                    {g.val}
                  </div>
                </div>
              ))}
            </div>

            {/* Individual Leg Greeks Table */}
            <div className="overflow-x-auto rounded-md border border-[#23324B]">
              <table className="w-full text-left text-[11px]">
                <thead className="bg-[#141E30] text-[#94A3B8] uppercase text-[9.5px]">
                  <tr>
                    <th className="px-2.5 py-2">Leg</th>
                    <th className="px-2.5 py-2">Size × Mult</th>
                    <th className="px-2.5 py-2">IV %</th>
                    <th className="px-2.5 py-2">Delta</th>
                    <th className="px-2.5 py-2">Theta/d</th>
                    <th className="px-2.5 py-2">Vega</th>
                    <th className="px-2.5 py-2">Source</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#23324B] bg-[#0E1626]">
                  {currentGreeksReport.legs.map((lg) => (
                    <tr key={lg.legId}>
                      <td className="px-2.5 py-1.5 font-bold text-[#E2E8F0]">
                        {lg.action} {lg.type} ${lg.strike.toLocaleString()}
                      </td>
                      <td className="px-2.5 py-1.5 text-[#94A3B8]">
                        {lg.contracts} × {lg.contractValue}
                      </td>
                      <td className="px-2.5 py-1.5">
                        {lg.ivPct !== null ? `${lg.ivPct.toFixed(1)}%` : <span className="text-[#F59E0B]">MISSING</span>}
                      </td>
                      <td className="px-2.5 py-1.5">
                        {lg.positionDelta !== null ? lg.positionDelta.toFixed(4) : <span className="text-[#F59E0B]">MISSING</span>}
                      </td>
                      <td className="px-2.5 py-1.5">
                        {lg.positionTheta !== null ? `$${lg.positionTheta.toFixed(3)}` : <span className="text-[#F59E0B]">MISSING</span>}
                      </td>
                      <td className="px-2.5 py-1.5">
                        {lg.positionVega !== null ? `$${lg.positionVega.toFixed(3)}` : <span className="text-[#F59E0B]">MISSING</span>}
                      </td>
                      <td className="px-2.5 py-1.5">
                        <span className={`px-1.5 py-0.5 rounded text-[9px] font-bold border border-[#23324B] ${
                          lg.greeksSource === 'EXCHANGE_CONFIRMED'
                            ? 'text-[#10B981]'
                            : lg.greeksSource === 'ESTIMATED_MODEL'
                            ? 'text-[#38BDF8]'
                            : 'text-[#F59E0B]'
                        }`}>
                          {lg.greeksSource}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* 2D Spot × IV Scenario Stress Matrix */}
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2 text-[10.5px] text-[#94A3B8]">
                <span className="font-bold text-[#38BDF8]">
                  2D Spot × IV Stress Matrix [SIMULATED]
                </span>
              </div>
              <div className="overflow-x-auto rounded-md border border-[#23324B]">
                <table className="w-full text-center text-[10.5px] tabular-nums">
                  <thead className="bg-[#141E30] text-[#94A3B8]">
                    <tr>
                      <th className="px-2 py-1.5 text-left">IV \ Spot</th>
                      {currentScenarioMatrix.spotShocksPct.map((s) => (
                        <th key={s} className="px-2 py-1.5">
                          {s > 0 ? `+${s}%` : `${s}%`}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#23324B] bg-[#060B14]">
                    {currentScenarioMatrix.ivShocksPct.map((ivS) => (
                      <tr key={ivS}>
                        <td className="px-2 py-1.5 text-left font-bold text-[#94A3B8] bg-[#141E30]">
                          IV {ivS > 0 ? `+${ivS}%` : `${ivS}%`}
                        </td>
                        {currentScenarioMatrix.spotShocksPct.map((spS) => {
                          const cell = currentScenarioMatrix.cells.find(
                            (c) => c.spotShockPct === spS && c.ivShockPct === ivS
                          );
                          const val = cell?.estimatedNetPnlUsd ?? 0;
                          return (
                            <td
                              key={`${ivS}-${spS}`}
                              className={`px-2 py-1.5 font-bold ${
                                val > 0 ? 'text-[#10B981]' : val < 0 ? 'text-[#F87171]' : 'text-[#94A3B8]'
                              }`}
                            >
                              {val >= 0 ? `+$${val.toFixed(2)}` : `-$${Math.abs(val).toFixed(2)}`}
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {/* MODULE 6: VOLATILITY INTELLIGENCE & LIQUIDITY QUALITY MONITOR */}
        {activeDiagnosticTab === 'LIQUIDITY' && (
          <div className="p-5 space-y-4 font-mono-numbers text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-[#23324B]">
              <div>
                <h3 className="text-sm font-semibold text-[#F8FAFC] font-display">
                  Volatility Regime &amp; Orderbook Liquidity Quality
                </h3>
                <p className="text-[11px] text-[#94A3B8] font-sans">
                  Evaluates bid-ask spread, depth balance, quote freshness, IV-HV spread, and Call/Put skew.
                </p>
              </div>
              <span className={`px-2.5 py-1 rounded border text-[10.5px] font-bold ${
                currentLiquidityReport.passed ? 'bg-[#141E30] border-[#10B981]/50 text-[#10B981]' : 'bg-[#2A0E14] border-[#F87171] text-[#F87171]'
              }`}>
                {currentLiquidityReport.passed ? 'LIQUIDITY PASSED' : 'LIQUIDITY GUARD HOLD'} · Score {currentLiquidityReport.score}/100
              </span>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
              <div className="p-2.5 rounded-md bg-[#141E30] border border-[#23324B]">
                <span className="text-[10px] text-[#94A3B8] uppercase block">Vol Regime</span>
                <span className="text-sm font-bold text-[#38BDF8]">{currentLiquidityReport.regime}</span>
              </div>
              <div className="p-2.5 rounded-md bg-[#141E30] border border-[#23324B]">
                <span className="text-[10px] text-[#94A3B8] uppercase block">Mean IV / 15m HV</span>
                <span className="text-sm font-bold text-[#E2E8F0]">
                  {currentLiquidityReport.meanIvPct !== null ? `${currentLiquidityReport.meanIvPct.toFixed(1)}%` : 'MISSING'}
                  {' / '}
                  {currentLiquidityReport.historicalVolPct !== null ? `${currentLiquidityReport.historicalVolPct.toFixed(1)}%` : 'MISSING'}
                </span>
              </div>
              <div className="p-2.5 rounded-md bg-[#141E30] border border-[#23324B]">
                <span className="text-[10px] text-[#94A3B8] uppercase block">IV Rank</span>
                <span className="text-sm font-bold text-[#F59E0B]">
                  {currentLiquidityReport.ivRankStatus === 'COMPUTED' && currentLiquidityReport.ivRankPct !== null
                    ? `${currentLiquidityReport.ivRankPct.toFixed(1)}%`
                    : 'INSUFFICIENT_HISTORY'}
                </span>
              </div>
              <div className="p-2.5 rounded-md bg-[#141E30] border border-[#23324B]">
                <span className="text-[10px] text-[#94A3B8] uppercase block">Max Spread / Skew</span>
                <span className="text-sm font-bold text-[#E2E8F0]">
                  {currentLiquidityReport.maxSpreadPct.toFixed(2)}%
                  {currentLiquidityReport.callPutSkewPct !== null ? ` · Skew ${currentLiquidityReport.callPutSkewPct.toFixed(1)}%` : ''}
                </span>
              </div>
            </div>

            {currentLiquidityReport.warnings.length > 0 && (
              <div className="p-2.5 rounded-md bg-[#1B283E] border border-[#F59E0B]/40 text-[#F59E0B] text-[11px] space-y-1">
                {currentLiquidityReport.warnings.map((w, idx) => (
                  <div key={idx}>• {w}</div>
                ))}
              </div>
            )}
            {currentLiquidityReport.blockReasons.length > 0 && (
              <div className="p-2.5 rounded-md bg-[#2A0E14] border border-[#F87171]/60 text-[#FCA5A5] text-[11px] space-y-1">
                {currentLiquidityReport.blockReasons.map((b, idx) => (
                  <div key={idx}>• BLOCKED: {b}</div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* MODULE 9: ISOLATED OPTIONS TRADE DNA & PERFORMANCE ANALYTICS */}
        {activeDiagnosticTab === 'DNA' && (
          <div className="p-5 space-y-4 font-mono-numbers text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-[#23324B]">
              <div>
                <h3 className="text-sm font-semibold text-[#F8FAFC] font-display">
                  Options Trade DNA &amp; Realized Performance Analytics
                </h3>
                <p className="text-[11px] text-[#94A3B8] font-sans">
                  Isolated from Perpetuals Trade DNA. Tracks actual fees, partial fills, recovery flags, and regime breakdowns.
                </p>
              </div>
              <span className="text-[11px] text-[#38BDF8] font-bold">
                Trades: {optionsAnalytics?.totalTrades ?? 0} · Win Rate: {(optionsAnalytics?.winRatePct ?? 0).toFixed(1)}%
              </span>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
              {[
                { label: 'Realized Net PnL', val: `${(optionsAnalytics?.realizedNetPnlUsd ?? 0) >= 0 ? '+' : '-'}$${Math.abs(optionsAnalytics?.realizedNetPnlUsd ?? 0).toFixed(2)}`, cls: (optionsAnalytics?.realizedNetPnlUsd ?? 0) >= 0 ? 'text-[#10B981]' : 'text-[#F87171]' },
                { label: 'Total Fees + GST', val: `$${(optionsAnalytics?.totalFeesPaidUsd ?? 0).toFixed(2)}`, cls: 'text-[#F59E0B]' },
                { label: 'Profit Factor', val: (optionsAnalytics?.profitFactor ?? 0).toFixed(2), cls: 'text-[#38BDF8]' },
                { label: 'Expectancy / Trade', val: `$${(optionsAnalytics?.expectancyUsd ?? 0).toFixed(2)}`, cls: 'text-[#E2E8F0]' },
                { label: 'Max Drawdown', val: `-$${Math.abs(optionsAnalytics?.maxDrawdownUsd ?? 0).toFixed(2)}`, cls: 'text-[#F87171]' },
              ].map((m) => (
                <div key={m.label} className="p-2.5 rounded-md bg-[#141E30] border border-[#23324B]">
                  <span className="text-[9.5px] text-[#94A3B8] uppercase block">{m.label}</span>
                  <span className={`text-sm font-bold ${m.cls}`}>{m.val}</span>
                </div>
              ))}
            </div>

            {optionsTradeDnaHistory.length === 0 ? (
              <div className="p-3 rounded-md bg-[#060B14] border border-[#23324B] text-[#64748B] text-[11px]">
                No completed Options Trade DNA records yet. Completed coordinated exits are persisted automatically.
              </div>
            ) : (
              <div className="space-y-1.5 max-h-60 overflow-y-auto pr-1">
                {optionsTradeDnaHistory.slice(0, 10).map((rec) => (
                  <div
                    key={rec.dnaId}
                    className="p-2.5 rounded-md bg-[#060B14] border border-[#23324B] flex flex-wrap items-center justify-between gap-2 text-[11px]"
                  >
                    <div>
                      <span className="font-bold text-[#E2E8F0]">{rec.strategyName}</span>
                      <span className="text-[#94A3B8]"> · {rec.mode} · {rec.expiryMode} · {rec.legs.length}L</span>
                      <div className="text-[10px] text-[#64748B]">
                        Exit: {rec.triggerReason || 'CLOSED'} · Fees ${rec.totalFeesAndGstUsd.toFixed(3)} · Vol {rec.volatilityRegime}
                      </div>
                    </div>
                    <div className={`font-bold tabular-nums ${rec.realizedNetPnlUsd >= 0 ? 'text-[#10B981]' : 'text-[#F87171]'}`}>
                      {rec.realizedNetPnlUsd >= 0 ? '+' : '-'}${Math.abs(rec.realizedNetPnlUsd).toFixed(2)}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* MODULE 12: STRICTLY ADVISORY OPTIONS AI ANALYST */}
        {activeDiagnosticTab === 'AI_ANALYST' && (
          <div className="p-5 space-y-4 font-mono-numbers text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-[#23324B]">
              <div>
                <h3 className="text-sm font-semibold text-[#F8FAFC] font-display">
                  Advisory AI Options Risk Analyst
                </h3>
                <p className="text-[11px] text-[#94A3B8] font-sans">
                  ADVISORY ONLY — Cannot place trades, remove SL: NONE policy, override expiry rollover, or alter target math.
                </p>
              </div>
              <button
                type="button"
                disabled={isLoadingAiAnalyst}
                onClick={() => void runOptionsAiAnalysis()}
                className="px-3 py-1.5 rounded-md bg-[#38BDF8] hover:bg-[#7DD3FC] disabled:opacity-50 text-[#082F49] font-bold text-xs inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Brain className={`w-3.5 h-3.5 ${isLoadingAiAnalyst ? 'animate-pulse' : ''}`} />
                <span>{isLoadingAiAnalyst ? 'Analyzing...' : 'Run Advisory Analysis'}</span>
              </button>
            </div>

            {!aiAnalystReport ? (
              <div className="p-3 rounded-md bg-[#060B14] border border-[#23324B] text-[#94A3B8] text-[11px]">
                Click &quot;Run Advisory Analysis&quot; to inspect strategy Greeks, payoff skew, liquidity, and tail risk for {selectedStrategyName}.
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-[11px]">
                <div className="p-3 rounded-md bg-[#141E30] border border-[#23324B] space-y-1">
                  <div className="font-bold text-[#10B981] uppercase text-[10px]">[FACTS]</div>
                  {aiAnalystReport.facts.map((f, i) => (
                    <div key={i} className="text-[#E2E8F0]">• {f}</div>
                  ))}
                </div>
                <div className="p-3 rounded-md bg-[#141E30] border border-[#23324B] space-y-1">
                  <div className="font-bold text-[#38BDF8] uppercase text-[10px]">[ESTIMATES]</div>
                  {aiAnalystReport.estimates.map((e, i) => (
                    <div key={i} className="text-[#E2E8F0]">• {e}</div>
                  ))}
                </div>
                <div className="p-3 rounded-md bg-[#141E30] border border-[#23324B] space-y-1">
                  <div className="font-bold text-[#94A3B8] uppercase text-[10px]">[ASSUMPTIONS]</div>
                  {aiAnalystReport.assumptions.map((a, i) => (
                    <div key={i} className="text-[#CBD5E1]">• {a}</div>
                  ))}
                </div>
                <div className="p-3 rounded-md bg-[#141E30] border border-[#23324B] space-y-1">
                  <div className="font-bold text-[#F59E0B] uppercase text-[10px]">[RECOMMENDATIONS &amp; RISK WARNINGS]</div>
                  {aiAnalystReport.recommendations.map((r, i) => (
                    <div key={`r-${i}`} className="text-[#E2E8F0]">• {r}</div>
                  ))}
                  {aiAnalystReport.riskWarnings.map((w, i) => (
                    <div key={`w-${i}`} className="text-[#F87171]">• {w}</div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {activeDiagnosticTab === 'PREFLIGHT' && (
          <div className="p-5 space-y-3 font-mono-numbers text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-[#23324B]">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-bold text-[#38BDF8]">
                  Authoritative Gate Sync: Risk {autoPilotEvaluation.riskPassedCount}/2 + Pre-Flight {autoPilotEvaluation.preFlightPassedCount}/5 = {autoPilotEvaluation.totalPassedCount}/7
                </span>
                <span className="text-[#94A3B8]">
                  CPR {institutionalSniperResult?.dailyCpr?.widthRegime || 'NORMAL'} (
                  {(institutionalSniperResult?.dailyCpr?.widthPct || 0).toFixed(2)}%)
                  {adx15mValue > 0 ? ` · 15m ADX ${adx15mValue.toFixed(1)}` : ''}
                </span>
              </div>
              <span className="text-[#94A3B8]">
                Phase: <strong className="text-[#E2E8F0]">{autoPilotEvaluation.bannerText}</strong> · {effectiveResolvedStrategy}
              </span>
            </div>

            <div className="grid grid-cols-1 @[480px]:grid-cols-2 @[720px]:grid-cols-5 gap-2">
              {autoPilotEvaluation.preFlightGates.map((gate) => (
                <div
                  key={gate.id}
                  title={gate.detail}
                  className={`p-2.5 rounded-md border ${
                    gate.passed
                      ? 'bg-[#0E1626] border-[#10B981]/30 text-[#10B981]'
                      : 'bg-[#0E1626] border-[#F87171]/40 text-[#FCA5A5]'
                  }`}
                >
                  <span className="text-[9.5px] uppercase text-[#94A3B8] block truncate">
                    {gate.title}
                  </span>
                  <span className="font-bold flex items-center gap-1 mt-1 text-[11px] whitespace-nowrap">
                    {gate.passed ? (
                      <Check className="w-3.5 h-3.5 text-[#10B981] shrink-0" />
                    ) : (
                      <XCircle className="w-3.5 h-3.5 text-[#F87171] shrink-0" />
                    )}
                    <span className="truncate">{gate.passed ? gate.shortLabel : (gate.blockStage || gate.shortLabel)}</span>
                  </span>
                  <div className="text-[9.5px] text-[#94A3B8] mt-1 truncate" title={gate.detail}>
                    {gate.detail}
                  </div>
                </div>
              ))}
            </div>

            {(autoPilotEvaluation.blockReason || (!autoPilotEvaluation.all7Passed && autoPilotEvaluation.nearMissReason)) && (
              <div
                className={`px-3 py-2 rounded-md border text-[11px] ${
                  autoPilotEvaluation.phase === 'BLOCKED' || autoPilotEvaluation.phase === 'HALTED'
                    ? 'bg-[#2A0E14] border-[#F87171]/50 text-[#FCA5A5]'
                    : 'bg-[#1B283E] border-[#23324B] text-[#F59E0B]'
                }`}
              >
                {autoPilotEvaluation.blockStage ? `[${autoPilotEvaluation.blockStage}] ` : ''}
                {autoPilotEvaluation.blockReason || autoPilotEvaluation.nearMissReason}
              </div>
            )}
          </div>
        )}

        {activeDiagnosticTab === 'PRESETS' && (
          <div className="p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono-numbers pb-2 border-b border-[#23324B]">
              <div className="flex items-center gap-1.5 text-[#E2E8F0]">
                <Clock className="w-3.5 h-3.5 text-[#38BDF8]" />
                <span>12:00 UTC (17:30 IST) Cutoff:</span>
                <span className="font-bold text-[#38BDF8]">{optionsEngine.squareOffTime}</span>
              </div>
              {signalOptionsCorrelation && (
                <div className="flex items-center gap-1.5">
                  <span
                    className={`px-1.5 py-0.5 rounded text-[10px] font-extrabold uppercase inline-flex items-center gap-1 ${
                      getSideColorClasses(signalOptionsCorrelation.signalSide).badge
                    }`}
                  >
                    {signalOptionsCorrelation.signalSide === 'LONG' ? (
                      <TrendingUp className="w-3 h-3" />
                    ) : signalOptionsCorrelation.signalSide === 'SHORT' ? (
                      <TrendingDown className="w-3 h-3" />
                    ) : (
                      <Activity className="w-3 h-3" />
                    )}
                    <span>{signalOptionsCorrelation.signalSide}</span>
                  </span>
                  <span className="text-[#10B981] font-bold">{signalOptionsCorrelation.synergyScore}% Synergy</span>
                  {(signalOptionsCorrelation.isOverdue || optionsEngine.isSignalOverdue) && (
                    <button
                      type="button"
                      onClick={() => refreshLockedSignal()}
                      className="px-2 py-0.5 rounded bg-[#141E30] hover:bg-[#1B283E] border border-[#F87171]/50 text-[#F87171] text-[10px] font-bold inline-flex items-center gap-1 cursor-pointer"
                    >
                      <RefreshCw className="w-3 h-3" />
                      <span>Refresh</span>
                    </button>
                  )}
                </div>
              )}
            </div>

            <div className="grid grid-cols-1 @[480px]:grid-cols-3 gap-2">
              <button
                type="button"
                onClick={() => {
                  const isDirectional =
                    signalOptionsCorrelation?.signalSide === 'SHORT' || signalOptionsCorrelation?.signalSide === 'LONG';
                  const targetStrat = isDirectional ? correlatedStrategyName : 'Short Straddle';
                  handleAnnounceDirectionalStrategy(targetStrat);
                  void optionsEngine.executeStrategy(targetStrat, 'MANUAL');
                }}
                disabled={isExecuting || isLiveUnverified || effectiveHardNoTradeBlocked || isSingleStrategyLocked}
                className="px-3 py-2 rounded-md bg-[#0E1626] hover:bg-[#1B283E] border border-[#23324B] disabled:opacity-40 text-[#E2E8F0] text-[11px] font-bold uppercase inline-flex items-center justify-center gap-1.5 transition cursor-pointer"
              >
                <Zap className="w-3.5 h-3.5 text-[#F59E0B] shrink-0" />
                <span>{resolvedExpiryPolicy.dteLabel} Straddle</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  const targetStrat: OptionStrategyName =
                    signalOptionsCorrelation?.signalSide === 'SHORT' ? 'Bear Put Spread' : 'Bull Call Spread';
                  handleAnnounceDirectionalStrategy(targetStrat);
                  void optionsEngine.executeStrategy(targetStrat, 'MANUAL');
                }}
                disabled={isExecuting || isLiveUnverified || effectiveHardNoTradeBlocked || isSingleStrategyLocked}
                className="px-3 py-2 rounded-md bg-[#1B283E] hover:bg-[#23324B] border border-[#38BDF8]/40 disabled:opacity-40 text-[#38BDF8] text-[11px] font-bold uppercase inline-flex items-center justify-center gap-1.5 transition cursor-pointer"
              >
                <Compass className="w-3.5 h-3.5 text-[#38BDF8] shrink-0" />
                <span>Momentum Spread</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  const targetStrat: OptionStrategyName =
                    signalOptionsCorrelation?.signalSide === 'SHORT' ? 'Bear Call Spread' : 'Iron Condor';
                  setSelectedStrategyName(targetStrat);
                  applyCorrelatedIntradayStrategy();
                  handleAnnounceDirectionalStrategy(targetStrat);
                  void optionsEngine.executeStrategy(targetStrat, 'MANUAL');
                }}
                disabled={isExecuting || isLiveUnverified || effectiveHardNoTradeBlocked || isSingleStrategyLocked}
                className="px-3 py-2 rounded-md bg-[#0E1626] hover:bg-[#1B283E] border border-[#23324B] disabled:opacity-40 text-[#10B981] text-[11px] font-bold uppercase inline-flex items-center justify-center gap-1.5 transition cursor-pointer"
              >
                <ShieldCheck className="w-3.5 h-3.5 text-[#10B981] shrink-0" />
                <span>CPR Credit Spread</span>
              </button>
            </div>
          </div>
        )}

        {activeDiagnosticTab === 'AUDIT' && (
          <div className="p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-[#23324B] text-[10.5px] font-mono-numbers">
              <div className="flex flex-wrap items-center gap-2">
                <div className="text-[#E2E8F0]">
                  Live Audit:{' '}
                  <strong className="text-[#38BDF8]">
                    {portfolioTelemetry.positions.length} Pos ({liveOptionPositions?.length || 0} Opt)
                  </strong>
                  {' · '}Avail Margin:{' '}
                  <strong className="text-[#E2E8F0]">
                    {currencyPrefix}
                    {(portfolioTelemetry.availableMargin * exchangeRate).toFixed(2)}
                  </strong>
                  {' · '}Fees:{' '}
                  <span className={`${auditCashflowsFormatted.sentimentClass} font-semibold`}>
                    {auditCashflowsFormatted.usdText}
                  </span>
                </div>
                <div className="inline-flex items-center rounded border border-[#23324B] bg-[#060B14] p-0.5 text-[10px]">
                  <button
                    type="button"
                    onClick={() => setAuditViewMode('OPTIONS_LOG')}
                    className={`px-2 py-0.5 rounded font-bold cursor-pointer ${
                      auditViewMode === 'OPTIONS_LOG'
                        ? 'bg-[#1B283E] text-[#38BDF8]'
                        : 'text-[#94A3B8] hover:text-[#E2E8F0]'
                    }`}
                  >
                    Options Log ({auditLogs.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setAuditViewMode('UNIFIED')}
                    className={`px-2 py-0.5 rounded font-bold cursor-pointer ${
                      auditViewMode === 'UNIFIED'
                        ? 'bg-[#1B283E] text-[#38BDF8]'
                        : 'text-[#94A3B8] hover:text-[#E2E8F0]'
                    }`}
                  >
                    Unified Timeline (Fut + Opt)
                  </button>
                </div>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => void handleRunOptionsReconcile()}
                  disabled={isReconcilingOptions}
                  className="px-2 py-1 rounded bg-[#0E1626] hover:bg-[#1B283E] border border-[#23324B] text-[#10B981] text-[10px] font-bold inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                >
                  <RefreshCw className={`w-3 h-3 ${isReconcilingOptions ? 'animate-spin' : ''}`} />
                  <span>{isReconcilingOptions ? 'Reconciling...' : 'Reconcile Exchange'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => portfolioTelemetry.syncNow()}
                  disabled={portfolioTelemetry.isSyncingLive}
                  className="px-2 py-1 rounded bg-[#0E1626] hover:bg-[#1B283E] border border-[#23324B] text-[#38BDF8] text-[10px] font-bold inline-flex items-center gap-1 cursor-pointer"
                >
                  <RefreshCw className={`w-3 h-3 ${portfolioTelemetry.isSyncingLive ? 'animate-spin' : ''}`} />
                  <span>Sync</span>
                </button>
              </div>
            </div>

            {optionsReconcileFeedback && (
              <div className="px-2.5 py-1.5 rounded bg-[#0E1626] border border-[#23324B] text-[10.5px] font-mono text-[#38BDF8]">
                {optionsReconcileFeedback}
              </div>
            )}

            {auditViewMode === 'UNIFIED' ? (
              <TradeAuditTimelinePanel
                compact
                tradingMode={optionsLabMode}
                defaultDomainFilter="OPTIONS"
                optionsAuditLogs={auditLogs}
                onReconcileNow={handleRunOptionsReconcile}
              />
            ) : (
              <div className="space-y-1.5 max-h-52 overflow-y-auto pr-1">
                {auditLogs.length === 0 ? (
                  <div className="text-[11px] text-[#64748B] font-mono py-2">No audit events recorded yet.</div>
                ) : (
                  auditLogs.map((log) => (
                    <div
                      key={log.id}
                      className="rounded-md bg-[#0E1626] p-2 border border-[#23324B] flex items-start gap-2 text-[11px] font-mono-numbers"
                    >
                      <span
                        className={`px-1.5 py-0.5 rounded text-[9px] font-extrabold uppercase shrink-0 border ${
                          log.type === 'EXECUTION'
                            ? 'bg-[#1B283E] border-[#23324B] text-[#38BDF8]'
                            : log.type === 'PROFIT_LOCK'
                            ? 'bg-[#0E1626] border-[#23324B] text-[#10B981]'
                            : log.type === 'ROLL'
                            ? 'bg-[#0E1626] border-[#23324B] text-[#F59E0B]'
                            : log.type === 'RISK_TRIGGER'
                            ? 'bg-[#0E1626] border-[#23324B] text-[#F87171]'
                            : 'bg-[#141E30] border-[#23324B] text-[#94A3B8]'
                        }`}
                      >
                        {log.type}
                      </span>
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-bold text-[#E2E8F0] truncate">{log.title}</span>
                          <span className="text-[9.5px] text-[#64748B] shrink-0">
                            {new Date(log.timestamp).toLocaleTimeString()}
                          </span>
                        </div>
                        <p className="text-[10.5px] text-[#94A3B8] mt-0.5 break-words leading-snug">
                          {log.description}
                        </p>
                      </div>
                    </div>
                  ))
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {/* ═══════════════════════════════════════════════════════════
          EXACT DASHBOARD OUTPUT MODAL
          ═══════════════════════════════════════════════════════════ */}
      {showExactOutputModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#060B14]/85 p-4">
          <div className="w-full max-w-xl panel-delta overflow-hidden">
            <div className="panel-delta-header">
              <div className="panel-delta-title">
                <Cpu className="h-4 w-4 text-[#38BDF8]" />
                <span>Options Strategy Engine · Output Specification</span>
              </div>
              <button
                type="button"
                onClick={() => setShowExactOutputModal(false)}
                className="btn-delta-sm btn-secondary"
                title="Close modal"
              >
                <XCircle className="w-3.5 h-3.5" />
                <span>Close</span>
              </button>
            </div>

            <div className="panel-delta-body space-y-4">
              <div className="rounded-md bg-[#0E1626] p-4 font-mono text-xs text-[#10B981] space-y-3 leading-relaxed border border-[#23324B]">
                <div className="text-[#E2E8F0] font-bold pb-2 border-b border-[#23324B]">
                  Strategy: {displayPosition.strategyName} ({underlyingCode}) | Confidence: {displayPosition.confidence}% ({displayPosition.signalStrength})
                </div>
                <div className="text-[#E2E8F0]">
                  Simultaneous Profit Target: +{optionsProfitTargetPct}% | Stop Loss: {OPTIONS_NO_SL_LABEL}
                </div>
                <div className="text-[#E2E8F0]">
                  Theta Status: Positive | Vega Status: Healthy | Risk Status: Normal | Margin Status: Safe
                </div>
                <div className="text-[#E2E8F0]">
                  Expiry Policy: {resolvedExpiryPolicy.badgeText} | Single-Strategy Lock: Active
                </div>
                <div className="pt-2 text-[#38BDF8] italic border-t border-[#23324B]">
                  Execution Rule:<br />
                  &quot;NO STOP LOSS ON ANY LEG. CLOSE ALL LEGS SIMULTANEOUSLY AT +{optionsProfitTargetPct}% NET STRATEGY PNL OR HOLD UNTIL 12:00 UTC EXPIRY SETTLEMENT.&quot;
                </div>
              </div>

              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={() => setShowExactOutputModal(false)}
                  className="btn-delta btn-secondary"
                >
                  Close Output Spec
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Confirmation Modal */}
      {showConfirmExitModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#060B14]/80 p-4">
          <div className="panel-delta max-w-sm w-full overflow-hidden">
            <div className="panel-delta-header">
              <h3 className="panel-delta-title">Confirm Close Entire Strategy</h3>
            </div>
            <div className="panel-delta-body space-y-4">
              <p className="text-sm text-[#E2E8F0]">
                Close ALL {pos?.legs?.length || 0} legs of {pos?.strategyName} simultaneously at Market? (Est. Net Strategy PnL: {netPnlFormatted.inrText} / {netPnlFormatted.usdText})
              </p>
              <div className="flex gap-3 pt-1">
                <button
                  type="button"
                  onClick={() => setShowConfirmExitModal(false)}
                  className="flex-1 btn-delta btn-secondary"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleCloseActiveStrategy}
                  className="flex-1 btn-delta btn-danger"
                >
                  Close Entire Strategy
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Institutional BTC Strategy Report Modal */}
      {isReportModalOpen && (
        <BtcStrategyReportModal
          isOpen={isReportModalOpen}
          onClose={() => setIsReportModalOpen(false)}
          report={institutionalSniperResult?.report}
          currentSignal={sniperSignal || ({} as any)}
          currencyPrefix={currencyPrefix}
        />
      )}
    </div>
  );
});

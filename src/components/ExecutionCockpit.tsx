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
  ArrowRight,
  ShieldAlert,
  Sliders,
  DollarSign,
  Loader2,
  Lock,
  Unlock,
} from 'lucide-react';
import { SniperSignal, SniperActiveTrade, SniperLogEntry, SniperScalpTier, SniperExposureMode, SniperExecutionTriggerMode } from '../types';
import { useCapitalAllocation } from '../context/CapitalAllocationContext';
import { calculateSniperFriction } from '../utils/frictionUtils';
import { ProfitLadder } from './ProfitLadder';
import { computeStrategyTargetLadderLevels } from '../utils/profitLadder';
import { usePortfolio } from '../context/PortfolioContext';
import { useControlState } from '../context/ControlStateContext';
import { evaluateGate8DirectionalConfluence } from '../utils/gate8Confluence';
import {
  useGlobalTrading,
  normalizePairKey,
  getPairSpec,
  roundPriceToPairTick,
  formatPairPrice,
  computePairCoinQty,
  getSideColorClasses,
} from '../context/GlobalTradingContext';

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
  onResetCycleTarget,
  isEmaAlignmentPending = false,
  className = '',
}) => {
  const {
    capitalAllocationMode,
    allocationMode,
    lotSizeByPair,
    fixedLots,
    defaultLotSize,
    sizingMethod,
    fixedRiskUsd,
    equityPercent,
    calculateLotSize,
    getContractsCount,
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
  } = useGlobalTrading();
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
    toggleAuto,
    sniperStrategyMode,
    setSniperStrategyMode,
    autoRegimeEnabled,
    setAutoRegimeEnabled,
    autoRegimeLastRoutedReason,
  } = useControlState();
  const [internalBypass, setInternalBypass] = React.useState<boolean>(false);
  const [isClosingPosition, setIsClosingPosition] = React.useState<boolean>(false);
  const [closeSuccessMsg, setCloseSuccessMsg] = React.useState<string | null>(null);
  const [closeErrorMsg, setCloseErrorMsg] = React.useState<string | null>(null);

  const handleEmergencyCloseClick = async () => {
    setIsClosingPosition(true);
    setCloseSuccessMsg(null);
    setCloseErrorMsg(null);
    try {
      const res = await fetch('/api/delta/emergency-close', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ activateKillSwitch: false, symbol: selectedSymbol || 'BTCUSD' }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.ok) {
        setCloseSuccessMsg('Position closed successfully & orders cancelled.');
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
  const isShort = currentSignal.signal === 'SHORT';
  const effectiveSignal = currentSignal.signal;

  // Active Scalp Tier Resolution
  const activeStrategyMode = currentSignal.sniperStrategyMode || sniperStrategyMode;
  const activeScalpTier: SniperScalpTier =
    activeStrategyMode === 'EMA_9_21_MOMENTUM_5M'
      ? 'TIER_15'
      : activeStrategyMode === 'CAMARILLA_SNAPBACK_25'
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
  const isMicro25 = !isMicro15 && (activeScalpTier === 'TIER_25' || activeStrategyMode === 'CAMARILLA_SNAPBACK_25');
  const isMicro50 = !isMicro15 && !isMicro25;
  const isMicroScalp = isMicro15 || isMicro25 || isMicro50;
  const isMicro = isMicro15 || isMicro25;
  const maxRiskCap = isMicro15 ? 15 : isMicro25 ? 25 : 50;

  const pairSpec = getPairSpec(cleanPair);
  const isSignalForSelectedPair =
    !currentSignal.symbol || normalizePairKey(currentSignal.symbol) === cleanPair;
  const signalSide: 'LONG' | 'SHORT' = currentSignal.signal === 'SHORT' ? 'SHORT' : 'LONG';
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

  const tierTargets = React.useMemo(() => {
    const fmtClean = (amt: number, inrStr: string) => ({
      usd: `+$${amt.toFixed(2)}`,
      inr: `₹${inrStr}`,
      combined: `+$${amt.toFixed(2)} (+₹${inrStr})`,
      amount: amt,
    });

    if (isMicro15) {
      return {
        tp1: fmtClean(7.50, '637.50'),
        tp2: fmtClean(11.25, '956.25'),
        tp3: fmtClean(15.00, '1,275.00'),
        tp4: fmtClean(15.00, '1,275.00'),
        riskCap: 15,
        rrRatio: '1.0:1',
      };
    }
    if (isMicro25) {
      return {
        tp1: fmtClean(12.50, '1,062.50'),
        tp2: fmtClean(18.75, '1,593.75'),
        tp3: fmtClean(25.00, '2,125.00'),
        tp4: fmtClean(25.00, '2,125.00'),
        riskCap: 25,
        rrRatio: '1.0:1',
      };
    }
    return {
      tp1: fmtClean(25.00, '2,125.00'),
      tp2: fmtClean(37.50, '3,187.50'),
      tp3: fmtClean(50.00, '4,250.00'),
      tp4: fmtClean(50.00, '4,250.00'),
      riskCap: 50,
      rrRatio: '1.0:1',
    };
  }, [isMicro15, isMicro25]);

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
      strategyType: isMicro15 ? 'PERP_MICRO_15' : isMicro25 ? 'PERP_CAMARILLA_25' : 'PERP_STANDARD_50',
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
    const normSel = String(effectiveActiveTrade.symbol || selectedSymbol || '').toUpperCase().replace(/USDT$/, 'USD');
    const matchedLivePos = Array.isArray(positions)
      ? positions.find((p) => {
          const pSym = String(p.product_symbol || p.rawSymbol || p.symbol || '').toUpperCase();
          return !pSym.startsWith('C-') && !pSym.startsWith('P-') && pSym.replace(/USDT$/, 'USD') === normSel;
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
  const gate8Eval = React.useMemo(() => {
    const signalDir: 'LONG' | 'SHORT' = isShort ? 'SHORT' : 'LONG';
    const aiBias = rc.gate8AiBias || 'NEUTRAL';
    const sniperTier = isMicro15 ? 'MICRO_15' : 'STANDARD_50';
    return evaluateGate8DirectionalConfluence({
      signalDirection: signalDir,
      aiBias,
      sniperTier,
      allowCounterTrendScalps: Boolean(allowCounterTrendScalps),
    });
  }, [isShort, rc.gate8AiBias, isMicro15, allowCounterTrendScalps]);

  const isGate8Passed = rc.gate8Passed !== undefined ? Boolean(rc.gate8Passed) : gate8Eval.passed;
  const gate8StatusLabel = rc.gate8StatusLabel || gate8Eval.statusLabel;
  const gate8Reason = rc.gate8Reason || gate8Eval.reason;

  const isTradeApproved = (rc.tradeApproved || isBypassActive) && isGate8Passed;
  const isArmedConditional = isGate8Passed && (rc.executionStatus === 'ARMED_CONDITIONAL' || (currentSignal.confidence >= 75 && !rc.signalValidationPassed));
  const isStaleSetup = Boolean(currentSignal?.timestamp && Date.now() - currentSignal.timestamp > 15 * 60 * 1000);
  const autoPilotSubStatus: 'ARMED · MANAGING OPEN LEG' | 'ARMED · WAITING FOR GATE' | 'ARMED · SCANNING 8/8 READY' | null =
    !isAutoSniperEnabled
      ? null
      : isPositionOpen
      ? 'ARMED · MANAGING OPEN LEG'
      : !isGate8Passed || !isTradeApproved || isStaleSetup || currentSignal.regimeRouter?.isNoTrade
      ? 'ARMED · WAITING FOR GATE'
      : 'ARMED · SCANNING 8/8 READY';

  // Execution button enabled if approved OR bypass is active in Paper OR conditional under >=75% AI confidence (never bypasses Gate #8)
  const isButtonEnabled =
    !isExecuting &&
    !isLiveUnverified &&
    isGate8Passed &&
    (isTradeApproved || isBypassActive || isArmedConditional || isTargetsHydrated);

  return (
    <div className={`grid grid-cols-1 lg:grid-cols-12 gap-3 items-start ${className}`}>
      {/* ═══════════════════════════════════════════════════════════
          LEFT COLUMN: EXECUTION COCKPIT CARD (Dashdark X Surface)
          ═══════════════════════════════════════════════════════════ */}
      <div className="lg:col-span-5 bg-[#0D111D] border border-slate-800/80 rounded-2xl p-4 shadow-2xl relative overflow-hidden backdrop-blur-md flex flex-col justify-between space-y-3.5 font-mono">
        {/* Top hairline accent */}
        <div className="absolute top-0 left-0 right-0 h-[1px] bg-gradient-to-r from-transparent via-cyan-500/25 to-transparent pointer-events-none" />

        {/* Position Mismatch Warning Alert Banner */}
        {positionMismatchWarning && (
          <div className="p-3 bg-rose-950/90 border border-rose-500/80 rounded-xl text-rose-200 text-xs flex items-center justify-between gap-3 shadow-[0_0_15px_rgba(244,63,94,0.3)] animate-pulse">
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

        {/* Kill Switch Locked Banner */}
        {killSwitchActive && (
          <div className="p-3 bg-amber-950/90 border border-amber-500/80 rounded-xl text-amber-200 text-xs flex items-center justify-between gap-3 shadow-[0_0_15px_rgba(245,158,11,0.3)] animate-pulse">
            <div className="flex items-center gap-2">
              <ShieldAlert className="w-4 h-4 text-amber-400 shrink-0" />
              <span className="font-semibold text-amber-100">KILL SWITCH LOCKED — Click "Reset Kill Switch" to re-enable Auto-Pilot</span>
            </div>
            <button
              type="button"
              onClick={() => resetKillSwitch()}
              className="px-2.5 py-1 rounded bg-amber-500 hover:bg-amber-400 text-slate-950 text-[10px] font-extrabold uppercase tracking-wider shrink-0 cursor-pointer"
            >
              Reset Kill Switch
            </button>
          </div>
        )}

        {/* Cockpit Card Header with Paper Demo Bypass Switch & Active Tier Badge */}
        <div className="space-y-2.5 pb-2.5 border-b border-slate-800/60">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <div className={`w-6 h-6 rounded-md flex items-center justify-center ${getSideColorClasses(signalSide).badge}`}>
                <Zap className="w-3.5 h-3.5" />
              </div>
              <h3 className="text-xs font-bold text-white uppercase tracking-wider">
                Execution Cockpit
              </h3>

              {/* Active Tier Badge: [$50 Target · 15m MTF], [$25 Target · Camarilla], or [$15 Target · 5m EMA] */}
              <span
                className={`px-2 py-0.5 rounded text-[10px] font-bold border flex items-center gap-1.5 select-none ${
                  isMicro15
                    ? 'bg-amber-950/70 border-amber-500/60 text-amber-300 shadow-[0_0_10px_rgba(245,158,11,0.2)]'
                    : isMicro25
                    ? 'bg-violet-950/70 border-violet-500/60 text-violet-300 shadow-[0_0_10px_rgba(139,92,246,0.2)]'
                    : 'bg-cyan-950/70 border-cyan-500/60 text-cyan-300 shadow-[0_0_10px_rgba(6,182,212,0.2)]'
                }`}
              >
                <span className={`w-1.5 h-1.5 rounded-full ${isMicro15 ? 'bg-amber-400' : isMicro25 ? 'bg-violet-400' : 'bg-cyan-400'} animate-pulse`} />
                <span>
                  {isMicro15
                    ? '[$15 Target · 5m EMA 9/21 Cross]'
                    : isMicro25
                    ? '[$25 Target · Camarilla Snapback]'
                    : '[$50 Target · 15m MTF Pullback]'}
                </span>
              </span>
            </div>

            <div className="flex items-center gap-1.5">
              <span
                data-testid="server-only-execution-lock"
                className="px-2 py-0.5 rounded text-[9.5px] font-mono font-bold border bg-emerald-950/70 border-emerald-500/50 text-emerald-300 flex items-center gap-1 select-none"
                title="Automated signal evaluation & order dispatch runs strictly on the 24/7 Node.js backend worker. Browser mounts, refreshes, and mobile reconnects cannot place orders."
              >
                <Lock className="w-2.5 h-2.5 text-emerald-400 shrink-0" />
                <span>SERVER-ONLY ENGINE (Browser Refresh Safe)</span>
              </span>
              <span
                className={`px-2.5 py-0.5 rounded text-[10px] font-bold border flex items-center gap-1.5 ${
                  isTradeApproved
                    ? isBypassActive
                      ? 'bg-amber-950/80 border-amber-500/60 text-amber-300 shadow-[0_0_8px_rgba(245,158,11,0.25)]'
                      : 'bg-emerald-950/80 border-emerald-500/60 text-emerald-300 shadow-[0_0_8px_rgba(16,185,129,0.2)]'
                    : isArmedConditional
                    ? 'bg-cyan-950/80 border-cyan-500/60 text-cyan-300 shadow-[0_0_8px_rgba(6,182,212,0.2)]'
                    : 'bg-rose-950/80 border-rose-500/60 text-rose-300 shadow-[0_0_8px_rgba(244,63,94,0.2)]'
                }`}
              >
                <span className={`w-1.5 h-1.5 rounded-full ${
                  isTradeApproved
                    ? isBypassActive ? 'bg-amber-400' : 'bg-emerald-400'
                    : isArmedConditional ? 'bg-cyan-400' : 'bg-rose-400'
                } animate-pulse`} />
                {isTradeApproved
                  ? isBypassActive
                    ? 'TRADE APPROVED (OVERRIDE)'
                    : 'TRADE APPROVED'
                  : isArmedConditional
                  ? 'ARMED / CONDITIONAL'
                  : 'TRADE BLOCKED'}
              </span>
            </div>
          </div>

          {/* 3 Strategy Pills ($50 Target, $25 Target, $15 Target) + [Auto-Regime: ON / OFF] Router */}
          <div className="pt-0.5 flex flex-col gap-1.5 bg-[#131826] p-2 rounded-xl border border-slate-800/60">
            <div className="flex flex-wrap items-center justify-between gap-1.5">
              <div className="flex items-center gap-1 flex-wrap">
                <span className="text-[9.5px] text-slate-400 font-bold uppercase tracking-wider mr-0.5">
                  Mode:
                </span>
                <button
                  type="button"
                  onClick={() => {
                    void setSniperStrategyMode('UNIFIED_MTF_PULLBACK', { autoRegimeEnabled: false, autoRegimeReason: 'MANUAL_OVERRIDE ($50 Target)' });
                    if (setScalpTier) setScalpTier('TIER_50');
                    if (setExposureMode) setExposureMode('MICRO_50');
                  }}
                  className={`px-2 py-0.5 rounded text-[9.5px] font-bold border transition cursor-pointer select-none ${
                    isMicro50
                      ? 'bg-cyan-600 text-white border-cyan-400 shadow-[0_0_8px_rgba(6,182,212,0.4)]'
                      : 'bg-slate-900 border-slate-700 text-slate-400 hover:text-white'
                  }`}
                  title="15m MTF Pullback — +$50.00 / +₹4,250 session goal, 15m EMA50 + VWAP Maker pullback, 10x Isolated (Click for Manual Override)"
                >
                  $50 Target
                </button>
                <button
                  type="button"
                  onClick={() => {
                    void setSniperStrategyMode('CAMARILLA_SNAPBACK_25', { autoRegimeEnabled: false, autoRegimeReason: 'MANUAL_OVERRIDE ($25 Target)' });
                    if (setScalpTier) setScalpTier('TIER_25');
                    if (setExposureMode) setExposureMode('MICRO_25');
                  }}
                  className={`px-2 py-0.5 rounded text-[9.5px] font-bold border transition cursor-pointer select-none ${
                    isMicro25
                      ? 'bg-violet-600 text-white border-violet-400 shadow-[0_0_8px_rgba(139,92,246,0.4)]'
                      : 'bg-slate-900 border-slate-700 text-slate-400 hover:text-white'
                  }`}
                  title="Camarilla Snapback — +$25.00 / +₹2,125 session goal, L3/L4/PDL & H3/H4/PDH/Virgin CPR mean-reversion with 5m RSI <= 32 / >= 68, 0.5x ATR SL, TP1 VWAP/EMA21, TP2 Pivot P, 15x Isolated (Click for Manual Override)"
                >
                  $25 Target
                </button>
                <button
                  type="button"
                  onClick={() => {
                    void setSniperStrategyMode('EMA_9_21_MOMENTUM_5M', { autoRegimeEnabled: false, autoRegimeReason: 'MANUAL_OVERRIDE ($15 Target)' });
                    if (setScalpTier) setScalpTier('TIER_15');
                    if (setExposureMode) setExposureMode('MICRO_15');
                  }}
                  className={`px-2 py-0.5 rounded text-[9.5px] font-bold border transition cursor-pointer select-none ${
                    isMicro15
                      ? 'bg-amber-600 text-white border-amber-400 shadow-[0_0_8px_rgba(245,158,11,0.4)]'
                      : 'bg-slate-900 border-slate-700 text-slate-400 hover:text-white'
                  }`}
                  title="5m EMA 9/21 Cross — +$15.00 / +₹1,275 session goal, closed 5m EMA 9/21 cross + ADX >= 20 + 1.3x volume, 25x Isolated (Click for Manual Override)"
                >
                  $15 Target
                </button>
              </div>

              <button
                type="button"
                onClick={() => void setAutoRegimeEnabled(!autoRegimeEnabled)}
                className={`px-2 py-0.5 rounded text-[9.5px] font-bold border transition flex items-center gap-1 cursor-pointer select-none active:scale-95 ${
                  autoRegimeEnabled
                    ? 'bg-emerald-950/90 border-emerald-500/80 text-emerald-300 shadow-[0_0_8px_rgba(16,185,129,0.25)]'
                    : 'bg-slate-900 border-slate-700 text-slate-400 hover:text-white'
                }`}
                title="Automatic Market-Direction Router: Evaluates 15m ADX, 5m ADX, and 1D CPR width on every 5m close when no position is open to auto-select $50 Target (Strong Trend), $15 Target (Narrow CPR Breakout), or $25 Target (Range / Wide CPR)"
              >
                <Compass className={`w-2.5 h-2.5 ${autoRegimeEnabled ? 'text-emerald-400 animate-spin' : 'text-slate-400'}`} style={{ animationDuration: '6s' }} />
                <span>Auto-Regime: {autoRegimeEnabled ? 'ON' : 'OFF'}</span>
              </button>
            </div>

            {/* Live Auto-Routed Market Condition Badge */}
            <div className="flex items-center justify-between gap-2 px-2 py-1 rounded bg-slate-950/80 border border-slate-800/80 text-[9px] font-mono">
              <span
                className={`font-bold tracking-wide flex items-center gap-1.5 ${
                  autoRegimeEnabled
                    ? isMicro25
                      ? 'text-violet-300'
                      : isMicro15
                      ? 'text-amber-300'
                      : 'text-cyan-300'
                    : 'text-slate-400'
                }`}
              >
                <span className={`w-1.5 h-1.5 rounded-full ${autoRegimeEnabled ? 'bg-emerald-400 animate-pulse' : 'bg-slate-500'}`} />
                <span>
                  {autoRegimeEnabled
                    ? (currentSignal.autoRoutedBadge ||
                        (isMicro25
                          ? 'AUTO-ROUTED: $25 TARGET · RANGE/WIDE CPR'
                          : isMicro15
                          ? 'AUTO-ROUTED: $15 TARGET · NARROW CPR BREAKOUT'
                          : 'AUTO-ROUTED: $50 TARGET · STRONG TREND'))
                    : `MANUAL MODE: ${isMicro25 ? '$25 TARGET · CAMARILLA SNAPBACK' : isMicro15 ? '$15 TARGET · 5M EMA 9/21 CROSS' : '$50 TARGET · 15M MTF PULLBACK'}`}
                </span>
              </span>
              <span className="text-slate-500 truncate max-w-[180px]" title={currentSignal.autoRegimeReason || autoRegimeLastRoutedReason}>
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
                  className="px-2 py-1.5 rounded bg-slate-950/90 border border-slate-800/80 space-y-1.5 font-mono"
                >
                  <div className="flex items-center justify-between text-[9px]">
                    <span className="text-slate-400 font-bold uppercase tracking-wider">AI Suitability Matrix (≥10% Lead Switch):</span>
                    <span className="text-slate-200 font-bold tabular-nums">
                      $50 MTF: <strong className="text-cyan-300">{s50}%</strong> · $25 Cam: <strong className="text-violet-300">{s25}%</strong> · $15 EMA: <strong className="text-amber-300">{s15}%</strong>
                    </span>
                  </div>
                  <div className="grid grid-cols-3 gap-1.5">
                    <div className="space-y-0.5">
                      <div className="h-1.5 w-full rounded-full bg-slate-800 overflow-hidden">
                        <div className="h-full bg-cyan-400 transition-all duration-300" style={{ width: `${Math.min(100, Math.max(8, s50))}%` }} />
                      </div>
                    </div>
                    <div className="space-y-0.5">
                      <div className="h-1.5 w-full rounded-full bg-slate-800 overflow-hidden">
                        <div className="h-full bg-violet-400 transition-all duration-300" style={{ width: `${Math.min(100, Math.max(8, s25))}%` }} />
                      </div>
                    </div>
                    <div className="space-y-0.5">
                      <div className="h-1.5 w-full rounded-full bg-slate-800 overflow-hidden">
                        <div className="h-full bg-amber-400 transition-all duration-300" style={{ width: `${Math.min(100, Math.max(8, s15))}%` }} />
                      </div>
                    </div>
                  </div>
                </div>
              );
            })()}
          </div>

          {/* CPR Regime Conduit Status (Bypassed for $15 Micro & $25 Camarilla Range Swings) */}
          <div className="pt-0.5 flex items-center justify-between bg-[#131826] px-2.5 py-1.5 rounded-xl border border-slate-800/60 text-[10px]">
            <span className="text-slate-400 font-semibold flex items-center gap-1.5">
              <span className={`w-1.5 h-1.5 rounded-full ${isMicro15 ? 'bg-emerald-400' : isMicro25 ? 'bg-violet-400' : 'bg-cyan-400'} animate-pulse`} />
              <span>Conduit Status:</span>
            </span>
            <span className={`font-mono font-bold px-2 py-0.5 rounded text-[9.5px] border ${
              isMicro15
                ? 'bg-emerald-950/80 border-emerald-500/60 text-emerald-300 shadow-[0_0_8px_rgba(16,185,129,0.2)]'
                : isMicro25
                ? 'bg-violet-950/80 border-violet-500/60 text-violet-300 shadow-[0_0_8px_rgba(139,92,246,0.2)]'
                : 'bg-cyan-950/80 border-cyan-500/60 text-cyan-300'
            }`}>
              {isMicro15
                ? 'CPR REGIME: NARROW CPR BREAKOUT ($15 TARGET)'
                : isMicro25
                ? (currentSignal.camarillaSnapback?.statusLabel || 'CAMARILLA SNAPBACK: RANGE / WIDE CPR ($25 TARGET)')
                : (currentSignal.riskChecks?.cprStatus || 'AVERAGE CPR (BREAKOUT ARMED)')}
            </span>
          </div>

          {/* Gate #8 Directional Confluence Badge & Counter-Trend Override Control */}
          <div className="pt-0.5 flex flex-col gap-1.5 bg-[#131826] px-2.5 py-2 rounded-xl border border-slate-800/60 text-[10px]">
            <div className="flex flex-wrap items-center justify-between gap-1.5">
              <span
                className={`font-mono font-bold px-2 py-0.5 rounded text-[9.5px] border inline-flex items-center gap-1.5 ${
                  isGate8Passed
                    ? 'bg-emerald-950/80 border-emerald-500/60 text-emerald-300 shadow-[0_0_8px_rgba(16,185,129,0.2)]'
                    : 'bg-rose-950/80 border-rose-500/60 text-rose-300 shadow-[0_0_8px_rgba(244,63,94,0.2)]'
                }`}
                title={gate8Reason}
                data-testid="gate8-ai-bias-badge"
              >
                {isGate8Passed ? (
                  <ShieldCheck className="w-3 h-3 text-emerald-400 shrink-0" />
                ) : (
                  <ShieldAlert className="w-3 h-3 text-rose-400 shrink-0" />
                )}
                <span>{gate8StatusLabel}</span>
              </span>

              <label
                className="inline-flex items-center gap-1.5 text-[9.5px] font-semibold text-slate-300 select-none cursor-pointer shrink-0"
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
                <span className="text-slate-400">Override</span>
                <div
                  className={`w-6 h-3.5 rounded-full relative transition-colors ${
                    allowCounterTrendScalps ? 'bg-amber-500 shadow-[0_0_8px_rgba(245,158,11,0.5)]' : 'bg-slate-700'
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
            {!isGate8Passed && (
              <div className="text-[9.5px] text-rose-300/90 leading-snug">
                {gate8Reason}
              </div>
            )}
          </div>

          {/* Toggle Switch: [Bypass HTF / VWAP Guard (Paper)] */}
          <div className="pt-0.5 flex items-center justify-between bg-[#131826] p-2 rounded-xl border border-slate-800/60">
            <span className="text-[10px] text-slate-300 font-bold flex items-center gap-1.5">
              <Sliders className="w-3 h-3 text-cyan-400" />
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
                  isBypassActive ? 'bg-amber-500 shadow-[0_0_8px_rgba(245,158,11,0.5)]' : 'bg-slate-700'
                }`}
              >
                <div
                  className={`w-2.5 h-2.5 rounded-full bg-white absolute top-0.5 transition-transform ${
                    isBypassActive ? 'translate-x-3' : 'translate-x-0.5'
                  }`}
                />
              </div>
              <span className={`font-mono text-[9px] ${isBypassActive ? 'text-amber-300 font-bold' : 'text-slate-500'}`}>
                {isBypassActive ? 'ON' : 'OFF'}
              </span>
            </label>
          </div>

          {/* Execution Speed Toggle & Armed State Bar */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-0.5">
            <div className="flex items-center justify-between bg-[#131826] p-2 rounded-xl border border-slate-800/60">
              <span className="text-[10px] text-slate-400 font-medium flex items-center gap-1">
                <Clock className="w-3 h-3 text-cyan-400" />
                <span>Speed Mode:</span>
              </span>

              {setExecutionTriggerMode && (
                <button
                  type="button"
                  onClick={() => setExecutionTriggerMode(executionTriggerMode === 'IMMEDIATE_TOUCH' ? 'CANDLE_CLOSE' : 'IMMEDIATE_TOUCH')}
                  className={`px-2 py-0.5 rounded text-[9.5px] font-bold border transition flex items-center gap-1 cursor-pointer select-none active:scale-95 ${
                    executionTriggerMode === 'IMMEDIATE_TOUCH'
                      ? 'bg-amber-950/80 border-amber-500/70 text-amber-300 shadow-[0_0_8px_rgba(245,158,11,0.25)]'
                      : 'bg-cyan-950/80 border-cyan-500/70 text-cyan-300 shadow-[0_0_8px_rgba(6,182,212,0.25)]'
                  }`}
                  title="Toggle between Immediate Touch (disarms anti-wick lock) and 5m Close Guard"
                >
                  <Zap className="w-2.5 h-2.5" />
                  <span>{executionTriggerMode === 'IMMEDIATE_TOUCH' ? 'Immediate Touch' : '5m Close Guard'}</span>
                </button>
              )}
            </div>

            <div className="flex flex-col gap-1.5 bg-[#131826] p-2 rounded-xl border border-slate-800/60">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[10px] text-slate-400 font-medium flex items-center gap-1">
                  <Zap className="w-3 h-3 text-emerald-400" />
                  <span>Auto-Pilot:</span>
                </span>

                <div className="flex items-center gap-1.5">
                  {!isHydrated ? (
                    <div className="px-2 py-0.5 rounded text-[9.5px] font-bold border border-slate-700 bg-slate-900/60 text-slate-400 flex items-center gap-1.5 animate-pulse select-none">
                      <Loader2 className="w-2.5 h-2.5 animate-spin text-cyan-400" />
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
                      className={`px-2 py-0.5 rounded text-[9.5px] font-bold border transition flex items-center gap-1 cursor-pointer select-none active:scale-95 ${
                        killSwitchActive
                          ? 'bg-amber-950/90 border-amber-500/80 text-amber-300 animate-pulse'
                          : isAutoSniperEnabled
                          ? 'bg-emerald-950/90 border-emerald-500/80 text-emerald-300 shadow-[0_0_10px_rgba(16,185,129,0.3)]'
                          : 'bg-slate-900 border-slate-700 text-slate-400'
                      }`}
                      title={killSwitchActive ? 'Kill Switch Active — Click to Reset' : 'Auto-Pilot stays persistently ARMED until manually clicked OFF or Kill Switch / 3-SL Lock triggers'}
                    >
                      <span className={`w-1.5 h-1.5 rounded-full ${killSwitchActive ? 'bg-amber-400 animate-ping' : isAutoSniperEnabled ? 'bg-emerald-400 animate-pulse' : 'bg-slate-500'}`} />
                      <span>{killSwitchActive ? 'RESET KILL SWITCH' : isAutoSniperEnabled ? 'ARMED' : 'ARM AUTO-PILOT'}</span>
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => toggleAuto('autoHedgeShieldArmed', !autoHedgeShieldArmed)}
                    className={`px-2 py-0.5 rounded text-[9.5px] font-bold border transition flex items-center gap-1 cursor-pointer select-none active:scale-95 ${
                      autoHedgeShieldArmed
                        ? 'bg-cyan-950/90 border-cyan-500/80 text-cyan-300 shadow-[0_0_10px_rgba(6,182,212,0.3)]'
                        : 'bg-slate-900 border-slate-700 text-slate-400'
                    }`}
                    title={`Auto-Hedge Shield (Triggers at ${autoHedgeTriggerR.toFixed(2)}R adverse move; bypasses entry gates with zero-margin reduce-only fallback)`}
                  >
                    <Shield className="w-2.5 h-2.5 text-cyan-400" />
                    <span>Auto-Hedge: {autoHedgeShieldArmed ? 'ARMED' : 'OFF'}</span>
                  </button>
                </div>
              </div>
              {autoPilotSubStatus && (
                <div
                  className={`px-2 py-0.5 rounded text-[9px] font-mono font-bold border text-center tracking-wide ${
                    autoPilotSubStatus === 'ARMED · MANAGING OPEN LEG'
                      ? 'bg-cyan-950/70 border-cyan-500/50 text-cyan-300'
                      : autoPilotSubStatus === 'ARMED · WAITING FOR GATE'
                      ? 'bg-amber-950/60 border-amber-500/50 text-amber-300'
                      : 'bg-emerald-950/60 border-emerald-500/50 text-emerald-300'
                  }`}
                >
                  {autoPilotSubStatus}
                </div>
              )}
              {autoHedgeShieldArmed && (
                <div className="flex items-center justify-between px-2 py-1 rounded bg-slate-900/90 border border-slate-800 text-[9.5px] font-mono tabular-nums text-slate-300">
                  <div className="flex items-center gap-1 truncate">
                    <span className="text-slate-400">Hedge:</span>
                    <span className={hedgeTelemetry.isFiring || hedgeTelemetry.status.includes('HEDGED') ? 'text-amber-400 font-bold' : 'text-cyan-400 font-semibold'}>
                      Current: {hedgeTelemetry.currentR >= 0 ? '+' : ''}{hedgeTelemetry.currentR.toFixed(2)}R / Trigger: {autoHedgeTriggerR.toFixed(2)}R{hedgeTelemetry.isFiring ? ' → FIRING' : ''}
                    </span>
                  </div>
                  <div className="shrink-0 text-slate-400 ml-1.5">
                    @ <span className="text-slate-100 font-bold">{hedgeTelemetry.triggerPrice > 0 ? `$${hedgeTelemetry.triggerPrice.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : 'Standby'}</span>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Dashdark-style Session Profit Goal Widget */}
        <div className="p-3 bg-gradient-to-r from-[#131826] to-[#0F1422] border border-cyan-500/30 rounded-xl font-mono shadow-md space-y-2">
          <div className="flex items-center justify-between text-[11px]">
            <span className="font-bold text-white uppercase tracking-wider flex items-center gap-1.5">
              <DollarSign className="w-3.5 h-3.5 text-emerald-400" />
              {isMicro15
                ? '[$15 Target · 5m EMA 9/21 Cross] · +$15.00/30M'
                : isMicro25
                ? '[$25 Target · Camarilla Snapback] · +$25.00/30M'
                : '[$50 Target · 15m MTF Pullback] · +$50.00/30M'}
            </span>
            <span className="text-[10px] text-cyan-300 font-semibold flex items-center gap-1 bg-cyan-950/80 px-2 py-0.5 rounded border border-cyan-800/60">
              <Clock className="w-3 h-3 text-cyan-400" />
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
                  <span className="text-slate-300">
                    ${currentUsd.toFixed(2)} / ${goalUsd.toFixed(2)} (₹{currentInr.toLocaleString()} / ₹{goalInr.toLocaleString()})
                  </span>
                  <span className={harvestTargetHit ? 'text-emerald-400 font-extrabold' : 'text-cyan-400'}>
                    {pct}%
                  </span>
                </div>
                <div className="w-full h-2 bg-slate-800/90 rounded-full overflow-hidden border border-slate-700/50 p-0.5">
                  <div
                    className={`h-full rounded-full transition-all duration-500 ${
                      harvestTargetHit
                        ? 'bg-gradient-to-r from-emerald-500 to-teal-400 shadow-[0_0_12px_rgba(16,185,129,0.8)]'
                        : 'bg-gradient-to-r from-cyan-500 to-emerald-400'
                    }`}
                    style={{ width: `${pct}%` }}
                  />
                </div>
              </div>
            );
          })()}

          {/* Status Badges */}
          {harvestTargetHit ? (
            <div className="px-2.5 py-1 rounded bg-emerald-950/90 border border-emerald-500/80 text-emerald-300 text-[10px] font-bold uppercase tracking-wider flex items-center justify-between shadow-[0_0_10px_rgba(16,185,129,0.3)] animate-pulse">
              <span>★ SESSION TARGET SECURED</span>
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
            <div className="px-2.5 py-1 rounded bg-amber-950/90 border border-amber-500/80 text-amber-300 text-[10px] font-bold uppercase tracking-wider flex items-center gap-1.5 shadow-[0_0_8px_rgba(245,158,11,0.25)]">
              <span className="w-1.5 h-1.5 rounded-full bg-amber-400 animate-ping" />
              <span>PRE-OPENING ANALYSIS</span>
            </div>
          ) : isTransitionWindow ? (
            <div className="px-2.5 py-1 rounded bg-amber-950/90 border border-amber-500/80 text-amber-300 text-[10px] font-bold uppercase tracking-wider flex items-center gap-1.5 shadow-[0_0_8px_rgba(245,158,11,0.25)]">
              <span className="w-1.5 h-1.5 rounded-full bg-amber-400 animate-ping" />
              <span>ROLLING TO NEXT CANDLE</span>
            </div>
          ) : (
            <div 
              className="px-2.5 py-1 rounded bg-cyan-950/90 border border-cyan-500/80 text-cyan-300 text-[10px] font-bold uppercase tracking-wider flex items-center gap-1.5 shadow-[0_0_8px_rgba(6,182,212,0.2)] cursor-help"
              title={`Cycle resets in ${cycleWindowRemaining || '0m 00s'}`}
            >
              <span className="w-1.5 h-1.5 rounded-full bg-cyan-400 animate-pulse" />
              <span>ACTIVE 30M CANDLE</span>
            </div>
          )}
        </div>

        {/* Circuit Breaker Warning Banner */}
        {(circuitBreakerTripped || globalKillSwitchActive || globalCircuitBreakerTripped || killSwitchActive || (consecutiveStopsCount && consecutiveStopsCount >= 3) || (dailyLossPercent !== undefined && dailyLossPercent >= 1.5)) && (
          <div className="p-3 bg-gradient-to-r from-rose-950/95 via-red-950/90 to-rose-950/95 border-2 border-rose-500 rounded-xl text-xs font-mono text-rose-200 shadow-xl my-2 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 animate-in fade-in duration-200">
            <div className="flex items-center gap-2.5 min-w-0">
              <span className="p-1 rounded-md bg-rose-600/30 text-rose-400 border border-rose-500/50 shrink-0 animate-pulse">
                <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
              </span>
              <div>
                <strong className="text-white uppercase font-bold text-xs flex items-center gap-2">
                  <span>CIRCUIT BREAKER: AUTO-PILOT HALTED</span>
                  <span className="badge-delta badge-delta-danger font-mono-numbers">LOCKED</span>
                </strong>
                <span className="text-[11px] text-rose-300 block font-mono-numbers mt-0.5">
                  {circuitBreakerReason || globalCircuitBreakerReason ||
                    (consecutiveStopsCount >= 3
                      ? `Auto-pilot halted after 3 consecutive stops (${consecutiveStopsCount}/3) to preserve capital.`
                      : `Daily loss limit reached (${(dailyLossPercent || 0).toFixed(2)}% >= 1.5% max risk).`)}
                </span>
                <div className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded bg-black/40 border border-amber-500/40 text-[10px] font-mono-numbers text-amber-300 mt-1.5">
                  <Clock className="w-3 h-3 text-amber-400 shrink-0" />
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
                className="px-2.5 py-1 rounded bg-amber-900/60 hover:bg-amber-800 text-amber-200 hover:text-white border border-amber-500/60 text-[10px] font-bold uppercase transition-all active:scale-95 cursor-pointer"
              >
                Reset Now
              </button>
              <button
                type="button"
                onClick={async () => {
                  await deactivateAndResetKillSwitch();
                  onResetCircuitBreaker?.();
                }}
                className="px-3 py-1.5 rounded-md bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 active:scale-95 text-white font-extrabold text-[11px] uppercase tracking-wider border border-emerald-400 shadow-md flex items-center gap-1.5 transition-all cursor-pointer"
              >
                <Unlock className="w-3.5 h-3.5 text-emerald-100 shrink-0" />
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
            <div className="p-2.5 bg-amber-950/80 border border-amber-500/70 rounded-xl text-xs font-mono text-amber-200 shadow-lg my-1 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Clock className="w-4 h-4 text-amber-400 shrink-0 animate-spin" />
                <div>
                  <strong className="text-amber-100 uppercase font-bold text-[11px] block">
                    {isSlCooldown
                      ? `30M POST-SL COOLDOWN (${cleanPair}) · Cooldown: ${remMins}m remaining (24H SLs: ${sl24hCount}/3)`
                      : `15M POST-TP COOLDOWN · ${timeStr}`}
                  </strong>
                  <span className="text-[10px] text-amber-300/90 block">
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
                  className="px-2 py-0.5 rounded bg-amber-800 hover:bg-amber-700 text-white font-bold text-[10px] uppercase border border-amber-400 cursor-pointer shrink-0"
                >
                  Skip Cooldown
                </button>
              )}
            </div>
          );
        })()}

        {/* Dynamic Trend Cooldown / EMA Realignment Banner */}
        {isEmaAlignmentPending && (
          <div className="p-3 bg-slate-900/90 border border-amber-500/50 rounded-xl text-xs font-mono text-amber-100 shadow-lg my-1 space-y-2">
            <div className="flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
              <strong className="text-white uppercase font-bold text-[11px]">DYNAMIC TREND COOLDOWN · 9/20 EMA REALIGNMENT</strong>
            </div>
            <div className="text-[10px] text-amber-200/80 space-y-1">
              <div>EMA 9: ${fmt(currentSignal.ema9)} | EMA 21: ${fmt(currentSignal.ema21)} | Spread: ${fmt(Math.abs((currentSignal.ema9 || 0) - (currentSignal.ema21 || 0)))}</div>
              <div className="text-amber-100 font-semibold italic">Awaiting 5m 9/20 EMA Trend Alignment (Auto-Unlocks on Confirmation)</div>
            </div>
            {onResetCircuitBreaker && (
              <button
                type="button"
                onClick={onResetCircuitBreaker}
                className="w-full px-2.5 py-1.5 rounded bg-gradient-to-r from-amber-600 to-yellow-600 hover:from-amber-500 hover:to-yellow-500 active:scale-95 text-white font-extrabold text-[10px] uppercase tracking-wider border border-amber-400 shadow-md transition-all cursor-pointer"
              >
                [Clear Cooldown / Force Ready]
              </button>
            )}
          </div>
        )}

        {/* Signal Direction & AI Confidence HUD */}
        <div className="space-y-2.5">
          <div className="grid grid-cols-2 gap-2 text-xs">
            <div className="p-2.5 bg-[#131826] rounded-xl border border-slate-800/60 flex flex-col justify-between">
              <div className="flex items-center justify-between">
                <span className="text-slate-400 text-[10px] uppercase tracking-wider font-semibold">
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
              <span className="text-[9.5px] text-slate-400 font-mono mt-0.5 block truncate">
                {isMicro && currentSignal.ema9 && currentSignal.ema21
                  ? `EMA 9: $${currentSignal.ema9.toLocaleString()} | EMA 21: $${currentSignal.ema21.toLocaleString()}`
                  : currentSignal.commandCenterCatalyst || (isShort ? 'Bearish rejection / breakdown setup' : 'Bullish momentum / breakout setup')}
              </span>
            </div>

            {/* Dashdark X Circular Arc AI Confidence Gauge */}
            <div className="p-2.5 bg-[#131826] rounded-xl border border-slate-800/60 flex items-center justify-between gap-2">
              <div className="flex flex-col justify-between space-y-0.5 min-w-0">
                <div className="flex items-center gap-1">
                  <span className="text-slate-400 text-[10px] uppercase tracking-wider font-semibold truncate">
                    AI Confidence
                  </span>
                  <span className="text-[8.5px] text-emerald-400 font-bold px-1 py-0.2 rounded bg-emerald-950/60 border border-emerald-800/60 shrink-0">
                    PASS
                  </span>
                </div>
                <div className="flex items-baseline gap-1 mt-0.5">
                  <span className="text-emerald-400 font-extrabold text-sm tabular-nums">
                    {currentSignal.confidence}%
                  </span>
                  <span className="text-[9.5px] text-slate-300 font-medium truncate">
                    {currentSignal.confidenceStatus || 'High Conviction'}
                  </span>
                </div>
                <span className="text-[8.5px] text-slate-400 font-mono truncate block">
                  Consensus Validated
                </span>
              </div>

              {/* SVG Circular Arc Donut */}
              <div className="relative w-11 h-11 flex items-center justify-center shrink-0">
                <svg className="w-11 h-11 -rotate-90" viewBox="0 0 44 44">
                  <defs>
                    <linearGradient id="cockpitAiDonutGrad" x1="0%" y1="0%" x2="100%" y2="100%">
                      <stop offset="0%" stopColor="#06B6D4" />
                      <stop offset="100%" stopColor="#6366F1" />
                    </linearGradient>
                  </defs>
                  <circle
                    cx="22"
                    cy="22"
                    r="17"
                    stroke="#1E293B"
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
                <span className="absolute text-[9px] font-black font-mono text-cyan-300 tabular-nums">
                  {currentSignal.confidence}%
                </span>
              </div>
            </div>
          </div>

          {/* Sizing, Margin, Point Value & Leverage 4-Column Modular HUD */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
            <div className="p-2 bg-[#131826] rounded-xl border border-slate-800/60 flex flex-col justify-between">
              <div className="flex items-center justify-between">
                <span className="text-slate-400 text-[9px] uppercase tracking-wider font-semibold">Lot Size</span>
                <span className="text-[8.5px] text-cyan-300 font-bold px-1 py-0.2 rounded bg-cyan-950/60 border border-cyan-800/50">
                  Fixed Size
                </span>
              </div>
              <div className="mt-1 text-white font-extrabold text-xs tabular-nums tracking-tight">
                {`${activeContracts} cts (${effectiveLotSize} ${pairSpec.baseAsset})`}
              </div>
              <span className="text-[8.5px] text-slate-400 font-mono block mt-0.5">
                {`ΔP=$${formatPairPrice((isMicro15 ? 15 : isMicro25 ? 25 : 50) / Math.max(1e-9, effectiveLotSize), cleanPair)}`}
              </span>
            </div>

            <div className="p-2 bg-[#131826] rounded-xl border border-slate-800/60 flex flex-col justify-between">
              <div className="flex items-center justify-between">
                <span className="text-slate-400 text-[9px] uppercase tracking-wider font-semibold">Req. Margin</span>
                {isMicro15 && (
                  <span className="text-[8.5px] text-emerald-400 font-bold px-1 py-0.2 rounded bg-emerald-950/60 border border-emerald-800/50">
                    MINIMAL
                  </span>
                )}
              </div>
              <div className="mt-1 text-cyan-300 font-extrabold text-xs tabular-nums tracking-tight">
                ${calculatedMargin.toFixed(2)}
              </div>
              <span className="text-[8.5px] text-slate-400 font-mono block mt-0.5">
                {deltaLeverage}x {marginMode === 'CROSS' ? 'Cross' : 'Isolated'} · {leverageSyncLocked ? 'Synced' : `Cap ${maxLeverageCap}x`}
              </span>
            </div>

            <div className="p-2 bg-[#131826] rounded-xl border border-slate-800/60 flex flex-col justify-between">
              <div className="flex items-center justify-between">
                <span className="text-slate-400 text-[9px] uppercase tracking-wider font-semibold">Contract Spec</span>
                <span className="text-[8.5px] text-slate-400 font-mono">1ct={pairSpec.contractSize}</span>
              </div>
              <div className="mt-1 text-emerald-400 font-extrabold text-xs tabular-nums tracking-tight">
                ${effectiveLotSize.toFixed(pairSpec.contractSize < 0.01 ? 3 : 2)}/pt
              </div>
              <span className="text-[8.5px] text-slate-400 font-mono block mt-0.5">
                Tick: ${pairSpec.tickSize}
              </span>
            </div>

            <div className="p-2 bg-[#131826] rounded-xl border border-slate-800/60 flex flex-col justify-between">
              <div className="flex items-center justify-between">
                <span className="text-slate-400 text-[9px] uppercase tracking-wider font-semibold">R-Targets</span>
                <span className="text-[8.5px] text-emerald-300 font-bold px-1 py-0.2 rounded bg-emerald-950/60 border border-emerald-800/50">
                  1.5R / 2.5R / 3.5R
                </span>
              </div>
              <div className="mt-1 text-amber-300 font-extrabold text-xs tabular-nums tracking-tight">
                1 : 3.5 Max R
              </div>
              <span className="text-[8.5px] text-slate-400 font-mono block mt-0.5">
                SL ≥ 1.5x ATR / 0.45% · 1% Cap
              </span>
            </div>
          </div>

          {/* Entry Order Type Toggle (Maker Limit Pullback vs Market Immediate) */}
          <div className="px-2.5 py-2 bg-[#0D1322] rounded-xl border border-slate-800/80 flex items-center justify-between gap-2 text-[10.5px]">
            <div className="min-w-0">
              <div className="text-slate-200 font-bold uppercase tracking-wider text-[10px] leading-none">
                Entry Order Type
              </div>
              <div className="text-[9.5px] text-slate-400 font-mono mt-0.5 truncate">
                {entryOrderType === 'maker_limit'
                  ? 'post_only @ bid/ask or 9-EMA · 15m auto-cancel (-60% fees)'
                  : 'Immediate taker market fill on 5m signal close'}
              </div>
            </div>
            <div className="inline-flex rounded-lg bg-slate-950 border border-slate-800 p-0.5 shrink-0">
              <button
                type="button"
                onClick={() => void setEntryOrderType('maker_limit')}
                className={`px-2 py-1 rounded text-[10px] font-bold transition cursor-pointer ${
                  entryOrderType === 'maker_limit'
                    ? 'bg-emerald-600/90 text-white'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Maker Limit
              </button>
              <button
                type="button"
                onClick={() => void setEntryOrderType('market_immediate')}
                className={`px-2 py-1 rounded text-[10px] font-bold transition cursor-pointer ${
                  entryOrderType === 'market_immediate'
                    ? 'bg-cyan-600/90 text-white'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Market
              </button>
            </div>
          </div>

          {/* Symmetrically Aligned Dynamic Entry Price & Stop Loss */}
          <div className="grid grid-cols-2 gap-2 text-xs">
            <div className="p-2.5 bg-[#131826] rounded-xl border border-cyan-500/40 flex flex-col justify-between shadow-sm">
              <div className="flex items-center justify-between">
                <span className="text-slate-400 text-[10px] uppercase tracking-wider font-semibold">
                  [LIVE MARKET ENTRY]
                </span>
                <span className="text-[9px] text-cyan-300 font-bold flex items-center gap-1 bg-cyan-950/80 px-1.5 py-0.2 rounded border border-cyan-500/50">
                  <span className="w-1.5 h-1.5 rounded-full bg-cyan-400 animate-pulse" />
                  {isMicro15
                    ? (signalSide === 'LONG' ? '[EMA 9/21 PULLBACK LONG]' : '[EMA 9/21 REJECTION SHORT]')
                    : isMicro25
                    ? `[${currentSignal.camarillaSnapback?.activeZoneLabel || 'CAMARILLA'} ${currentSignal.camarillaSnapback?.patternTag || 'SNAPBACK'}]`
                    : (signalSide === 'LONG' ? '>= H4' : '<= L4')}
                </span>
              </div>
              <div className="text-lg font-bold font-mono text-cyan-400 mt-1 tabular-nums">
                {isMicro
                  ? `≈ $${fmt(currentPrice)}`
                  : (signalSide === 'LONG' ? `≥ $${fmt(h4)}` : `≤ $${fmt(l4)}`)}
              </div>
              <span className="text-[9px] text-slate-400 font-mono mt-0.5">
                {isMicro15
                  ? 'Live Dynamic Anchor · Instant Fill'
                  : isMicro25
                  ? `Camarilla Fade · 5m RSI ${currentSignal.camarillaSnapback?.rsi14_5m?.toFixed(1) || '48.0'}`
                  : 'Camarilla Breakout Level · 5m Close Guard'}
              </span>
            </div>

            {(() => {
              const effSide: 'LONG' | 'SHORT' = effectiveActiveTrade
                ? effectiveActiveTrade.side === 'SHORT' || effectiveActiveTrade.signal === 'SHORT'
                  ? 'SHORT'
                  : 'LONG'
                : isShort
                ? 'SHORT'
                : 'LONG';
              const effEntry = effectiveActiveTrade?.entryPrice || activeMarkPrice;
              const confirmedSl = effectiveActiveTrade
                ? getConfirmedStopLossForSymbol(cleanPair)
                : null;
              const matchedExPos = Array.isArray(positions)
                ? positions.find((p) => {
                    const pSym = String(p.product_symbol || p.rawSymbol || p.symbol || '').toUpperCase();
                    return !pSym.startsWith('C-') && !pSym.startsWith('P-') && normalizePairKey(pSym) === cleanPair;
                  })
                : undefined;
              const exchangeSl = Number(matchedExPos?.exchangeStopLoss || 0);
              const lockedSl = effectiveActiveTrade
                ? getLockedStopLossForSymbol(cleanPair, effSide, effEntry)
                : null;
              const slCandidates = [
                lockedSl,
                effectiveActiveTrade?.hybridRunnerTrailSl,
                effectiveActiveTrade?.currentStopLoss,
              ].filter((v): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0);
              const signalSl = isSignalForSelectedPair && currentSignal.initialStopLoss > 0 ? currentSignal.initialStopLoss : 0;
              const fallbackSlDist = Math.max(effEntry * 0.0085, pairSpec.tickSize);
              const fallbackSl =
                signalSl > 0 && effEntry > 0 && signalSl / effEntry >= 0.4 && signalSl / effEntry <= 2.5
                  ? roundPriceToPairTick(signalSl, cleanPair)
                  : roundPriceToPairTick(
                      Math.max(pairSpec.tickSize, isShort ? effEntry + fallbackSlDist : effEntry - fallbackSlDist),
                      cleanPair
                    );
              const syncedDisplaySl =
                effectiveActiveTrade && confirmedSl && confirmedSl > 0
                  ? confirmedSl
                  : effectiveActiveTrade && exchangeSl > 0
                  ? exchangeSl
                  : effectiveActiveTrade && slCandidates.length > 0
                  ? effSide === 'SHORT'
                    ? Math.min(...slCandidates)
                    : Math.max(...slCandidates)
                  : fallbackSl;
              const hasRatchetSl = Boolean(effectiveActiveTrade && (confirmedSl || exchangeSl > 0 || lockedSl));
              return (
                <div className="p-2.5 bg-[#131826] rounded-xl border border-rose-500/40 flex flex-col justify-between shadow-sm">
                  <div className="flex items-center justify-between">
                    <span className="text-slate-400 text-[10px] uppercase tracking-wider font-semibold">
                      Stop Loss (Hard Cap)
                    </span>
                    <span className="text-[9px] text-rose-300 font-bold px-1.5 py-0.2 rounded bg-rose-950/80 border border-rose-500/50">
                      {hasRatchetSl
                        ? `SYNCED WITH EXCHANGE · ${ratchetStage}`
                        : isMicro25
                        ? '0.5x ATR5m'
                        : `0.85% ATR · ${pairSpec.baseAsset}`}
                    </span>
                  </div>
                  <div className="font-extrabold text-base tracking-tight text-rose-400 mt-1 tabular-nums">
                    ${fmt(syncedDisplaySl)}
                  </div>
                  <span className="text-[9px] text-rose-400/80 font-mono mt-0.5">
                    {hasRatchetSl
                      ? `Monotonic Ratchet Active · ${ratchetStage}`
                      : `Strict Capped Risk: -${maxRiskCap.toFixed(2)} (1% Equity)`}
                  </span>
                </div>
              );
            })()}
          </div>

          {/* Friction Drag TCA Telemetry Chip */}
          <div className="p-2.5 bg-[#131826] rounded-xl border border-cyan-500/30 flex flex-wrap items-center justify-between gap-1.5 text-xs font-mono shadow-sm">
            <div className="flex items-center gap-1.5 text-cyan-300">
              <ShieldAlert className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
              <span className="text-[10px] font-medium text-slate-300">
                Friction Drag: <strong className="text-white font-bold tabular-nums">${friction.totalFrictionUsd.toFixed(2)}</strong> <span className="text-slate-400 tabular-nums">(₹{friction.totalFrictionInr.toFixed(2)})</span> · Roundtrip Taker (0.05%) + 18% GST + 3 bps Slip
              </span>
            </div>
            <span className="text-[9px] text-amber-300 font-bold bg-amber-950/70 px-1.5 py-0.5 rounded border border-amber-500/40 shrink-0 tabular-nums">
              Point Drag: ±${friction.pointDrag.toFixed(2)}/pt
            </span>
          </div>

          {/* Slippage Alert for $15 Micro if friction exceeds 12% ($1.80) */}
          {(isFrictionAlert || currentSignal.frictionWarning) && (
            <div className="p-2 bg-amber-950/40 border border-amber-500/40 rounded-xl text-[10px] text-amber-300 flex items-center justify-between gap-1.5 font-mono animate-fadeIn">
              <div className="flex items-center gap-1.5">
                <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                <span>
                  <strong>Tight-Spread Slippage Alert:</strong> Roundtrip friction (${friction.totalFrictionUsd.toFixed(2)}) exceeds 12% ($1.80) of $15 micro risk envelope.
                </span>
              </div>
              <span className="px-1.5 py-0.5 rounded bg-amber-950 text-amber-300 text-[8.5px] font-bold border border-amber-500/50 uppercase shrink-0">
                BUFFER ALERT
              </span>
            </div>
          )}

          {/* 5m Candle Wick Confirmation row */}
          <div className="p-2.5 bg-[#131826] rounded-xl border border-slate-800/60 flex items-center justify-between text-xs font-mono">
            <span className="text-slate-400 text-[10px] uppercase font-semibold">5M Candle Wick Lock</span>
            {isMicro ? (
              <span className="text-[10px] font-bold text-emerald-400 border border-emerald-500/40 bg-emerald-500/10 px-2 py-0.5 rounded flex items-center gap-1">
                <CheckCircle className="w-3 h-3 text-emerald-400" />
                <span>5M Bar Closed: Internal PA Valid (PASS)</span>
              </span>
            ) : (
              <span className="text-[10px] font-bold text-amber-300 flex items-center gap-1 tabular-nums">
                <Clock className="w-3 h-3 text-amber-400" />
                <span>Countdown: {fiveMinBarCountdown}</span>
              </span>
            )}
          </div>
        </div>

        {/* Action Execution Button: 3-Part Institutional Dispatch Bar */}
        <div className="pt-2">
          {!isPositionOpen ? (
            <button
              type="button"
              onClick={onExecuteSniperTrade}
              disabled={!isButtonEnabled}
              className={`w-full min-h-[48px] px-3.5 py-2 rounded-lg font-bold text-xs uppercase tracking-wider transition-all duration-200 flex items-center justify-between gap-2 cursor-pointer disabled:cursor-not-allowed select-none active:scale-[0.99] shadow-lg ${
                !isButtonEnabled
                  ? 'bg-slate-900 border border-slate-800 text-slate-500 shadow-none'
                  : getSideColorClasses(signalSide).solidButton
              }`}
            >
              {/* Left Segment: Order Icon + Lot Size */}
              <div className="flex items-center gap-1.5 shrink-0 bg-black/25 px-2 py-1 rounded border border-white/10">
                <Zap className="w-3.5 h-3.5 fill-current" />
                <span className="font-mono text-[11px] font-extrabold tracking-tight">
                  {activeContracts} cts ({effectiveLotSize} {pairSpec.baseAsset})
                </span>
              </div>

              {/* Center Segment: Direction & Active Target Price */}
              <div className="flex flex-col items-center justify-center text-center">
                <span className="font-extrabold text-xs tracking-wider uppercase text-white drop-shadow-sm">
                  {isExecuting
                    ? 'ROUTING ORDER...'
                    : isShort
                    ? `EXECUTE SHORT (${activeContracts} cts ${cleanPair})`
                    : `EXECUTE LONG (${activeContracts} cts ${cleanPair})`}
                </span>
                <span className="text-[9px] text-white/80 font-mono">
                  Target: {tierTargets.tp4.combined} · Tick: ${pairSpec.tickSize}
                </span>
              </div>

              {/* Right Segment: Armed State Pill */}
              <div className="shrink-0">
                <span className={`text-[9px] font-mono font-bold px-2 py-1 rounded border flex items-center gap-1 ${
                  isAutoSniperEnabled 
                    ? 'bg-emerald-950/90 text-emerald-300 border-emerald-400/60 shadow-[0_0_8px_rgba(16,185,129,0.4)]' 
                    : 'bg-slate-900/90 text-slate-300 border-slate-600'
                }`}>
                  <span className={`w-1.5 h-1.5 rounded-full ${isAutoSniperEnabled ? 'bg-emerald-400 animate-pulse' : 'bg-slate-400'}`} />
                  {autoPilotSubStatus || 'MANUAL CONFIRM'}
                </span>
              </div>
            </button>
          ) : (
            <div className="flex flex-col gap-2 w-full">
              <button
                type="button"
                disabled={isClosingPosition}
                onClick={handleEmergencyCloseClick}
                className="w-full min-h-[44px] px-4 py-2 bg-gradient-to-r from-rose-600 via-rose-500 to-rose-700 hover:from-rose-500 hover:to-rose-600 border border-rose-400/60 text-white font-bold text-xs uppercase tracking-wider transition-all duration-200 flex items-center justify-center gap-2 cursor-pointer active:scale-[0.99] select-none shadow-[0_0_16px_rgba(244,63,94,0.4)] disabled:opacity-60"
              >
                {isClosingPosition ? (
                  <>
                    <div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin" />
                    <span>Closing Live Position...</span>
                  </>
                ) : (
                  <>
                    <X className="w-4 h-4 text-white" />
                    <span className="text-white font-bold tracking-wider">
                      Close Active Sniper Position
                    </span>
                  </>
                )}
              </button>
              {closeSuccessMsg && (
                <div className="text-[10px] text-emerald-300 font-mono font-semibold bg-emerald-950/80 p-1.5 rounded border border-emerald-500/40 text-center">
                  {closeSuccessMsg}
                </div>
              )}
              {closeErrorMsg && (
                <div className="text-[10px] text-rose-300 font-mono font-semibold bg-rose-950/80 p-1.5 rounded border border-rose-500/40 text-center">
                  {closeErrorMsg}
                </div>
              )}
            </div>
          )}

          {isBypassActive && (
            <div className="mt-2 text-center text-[10px] text-amber-300 font-mono font-semibold">
              ⚡ Paper Demo Bypass Active · Execution Unlocked
            </div>
          )}
        </div>
      </div>

      {/* ═══════════════════════════════════════════════════════════
          RIGHT COLUMN: 4-STAGE PROFIT LADDER (Dashdark X Style)
          ═══════════════════════════════════════════════════════════ */}
      <div className="lg:col-span-7 flex flex-col items-start gap-3">
        <ProfitLadder
          side={effectiveActiveTrade ? (effectiveActiveTrade.side === 'SHORT' || effectiveActiveTrade.signal === 'SHORT' ? 'SHORT' : 'LONG') : (isShort ? 'SHORT' : 'LONG')}
          entryPrice={effectiveActiveTrade?.entryPrice || activeMarkPrice}
          markPrice={activeMarkPrice}
          stopLoss={effectiveActiveTrade?.initialStopLoss || effectiveActiveTrade?.currentStopLoss || (isSignalForSelectedPair ? currentSignal.initialStopLoss : 0)}
          activeStopLoss={(() => {
            const effSide: 'LONG' | 'SHORT' = effectiveActiveTrade
              ? effectiveActiveTrade.side === 'SHORT' || effectiveActiveTrade.signal === 'SHORT'
                ? 'SHORT'
                : 'LONG'
              : isShort
              ? 'SHORT'
              : 'LONG';
            const effEntry = effectiveActiveTrade?.entryPrice || activeMarkPrice;
            const confirmedSl = effectiveActiveTrade
              ? getConfirmedStopLossForSymbol(cleanPair)
              : null;
            if (confirmedSl && confirmedSl > 0) return confirmedSl;
            const lockedSl = effectiveActiveTrade
              ? getLockedStopLossForSymbol(cleanPair, effSide, effEntry)
              : null;
            const cands = [
              lockedSl,
              effectiveActiveTrade?.hybridRunnerTrailSl,
              effectiveActiveTrade?.currentStopLoss,
            ].filter((v): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0);
            if (effectiveActiveTrade && cands.length > 0) {
              return effSide === 'SHORT' ? Math.min(...cands) : Math.max(...cands);
            }
            return effectiveActiveTrade?.initialStopLoss || (isSignalForSelectedPair ? currentSignal.initialStopLoss : 0);
          })()}
          size={effectiveLotSize}
          contracts={activeContracts}
          strategyType={
            isMicro15
              ? 'PERP_MICRO_15'
              : isMicro25
              ? 'PERP_CAMARILLA_25'
              : 'PERP_STANDARD_50'
          }
          symbol={cleanPair}
          activePositionSymbol={effectiveActiveTrade?.symbol}
          isTradeActive={isPositionOpen}
          unrealizedPnlUsd={liveOpenUnrealisedUsd}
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

        {/* Real-time Trajectory Guidance (Dashdark X Style) */}
        <div className="p-3.5 bg-[#0D111D] rounded-2xl border border-slate-800/80 relative overflow-hidden shadow-xl space-y-1.5 font-mono">
          <div className="absolute top-0 left-0 right-0 h-[1px] bg-gradient-to-r from-transparent via-cyan-500/20 to-transparent pointer-events-none" />
          <div className="flex items-center justify-between text-xs">
            <span className="text-slate-300 font-bold">Camarilla Trajectory Execution:</span>
            <span className="text-[11px] text-cyan-400 font-bold">
              Base {isMicroScalp ? '1 : 1.0 (1:1)' : (currentSignal.riskRewardRatio || '1 : 1.0')} R:R
            </span>
          </div>
          <p className="text-[11px] text-slate-400 leading-relaxed font-sans">
            {currentSignal.aiVerdict}
          </p>
        </div>
      </div>
    </div>
  );
};

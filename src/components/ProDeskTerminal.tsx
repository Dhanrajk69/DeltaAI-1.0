import React, { useState, useMemo, useEffect, useCallback, useRef } from 'react';
import {
  MarketTicker,
  TradingMode,
  PortfolioData,
  Position,
  ClosedTrade,
  AiAnalysisResult,
  BacktestTradeOverlay,
  NewsSentimentRadarData,
  PerpetualRescueRecommendation,
} from '../types';
import { InteractiveChart } from './InteractiveChart';
import { WsConnectionStatus } from '../hooks/useDeltaWebSocket';
import { ProfitLadder } from './ProfitLadder';
import { computeStrategyTargetLadderLevels } from '../utils/profitLadder';
import { OptionsStrategyEngine } from './OptionsStrategyEngine';
import { OrderForm } from './OrderForm';
import { useAiMatrixCorrelation } from '../context/AiMatrixCorrelationContext';
import { useControlState } from '../context/ControlStateContext';
import { useCapitalAllocation } from '../context/CapitalAllocationContext';
import {
  useGlobalTrading,
  normalizePairKey,
  getPairSpec,
  roundPriceToPairTick,
  formatPairPrice,
  computePairCoinQty,
  getSideColorClasses,
} from '../context/GlobalTradingContext';
import { getMarketTicker, resolveLiveUsdInrRate } from '../utils/marketUtils';
import {
  formatIstDateTime,
  getValueSentimentClass,
  getPnlSentiment,
  getPnlColorClass,
  deriveDualCurrencyPnl,
  resolveTradeOutcomeStatusBadge,
} from '../utils/formatters.ts';
import { fetchDeltaTradeHistory, getStoredDeltaCredentials } from '../services/deltaExchangeService';
import {
  Crosshair,
  Layers,
  Sliders,
  Zap,
  Shield,
  ShieldCheck,
  ShieldAlert,
  Activity,
  Columns,
  ChevronDown,
  ChevronUp,
  Terminal,
  History,
  CheckCircle2,
  XCircle,
  AlertTriangle,
  Radio,
  Trash2,
  Lock,
  RefreshCw,
  Compass,
} from 'lucide-react';

export type RightExecutionRailTab = 'SNIPER_MICRO' | 'OPTIONS_LAB' | 'MANUAL_ORDER';
export type BottomDrawerTab = 'LIVE_POSITIONS' | 'SNIPER_AUDIT_LOG' | 'TRADE_HISTORY';
export type MobileWorkspaceTab = 'CHARTS' | 'SNIPER_MICRO' | 'OPTIONS_LAB' | 'MANUAL_ORDER' | 'POSITIONS_DRAWER';

interface ProDeskTerminalProps {
  selectedSymbol: string;
  setSelectedSymbol: (sym: string) => void;
  markets: Record<string, MarketTicker>;
  tradingMode: TradingMode;
  portfolio: PortfolioData;
  positions: Position[];
  history: ClosedTrade[];
  sniperEngine: any;
  currencyPrefix: string;
  exchangeRate: number;
  wsStatus: WsConnectionStatus;
  activeSymbolGap: number;
  volatility24h?: number;
  newsRadarData: NewsSentimentRadarData | null;
  activeBacktestTrade: BacktestTradeOverlay | null;
  onClearBacktestTrade: () => void;
  showShortTermTrendOverlay: boolean;
  trendSmoothingFactor: number;
  onTrendSmoothingFactorChange: (factor: number) => void;
  onTrendVarianceChange: (telemetry: any) => void;
  trendResetNonce: number;
  isLiveApiAuthenticated: boolean;
  isCheckingAuth: boolean;
  serverHasCredentials: boolean;
  isLiveUnverified: boolean;
  onOpenSettings: () => void;
  onExecuteOrder: (orderData: any) => Promise<any>;
  onClosePosition: (symbol: string) => Promise<void> | void;
  onAutoHedge: (symbol: string) => Promise<void> | void;
  onCloseAllPositions: () => void;
  prefillAiSetup: any;
  onClearPrefill: () => void;
  aiAnalysis: AiAnalysisResult | null;
  isAiLoading: boolean;
  onRefreshAiAnalysis: (symbol: string, timeframe: string) => Promise<void>;
  onSendNotification: (title: string, message: string, type: 'INFO' | 'TRADE' | 'RISK' | 'AI') => void;
  onPlaySound?: () => void;
  globalLeverage: number;
  marginMode: 'ISOLATED' | 'CROSS';
}

export const ProDeskTerminal: React.FC<ProDeskTerminalProps> = ({
  selectedSymbol,
  setSelectedSymbol,
  markets,
  tradingMode,
  portfolio,
  positions,
  history,
  sniperEngine,
  currencyPrefix,
  exchangeRate,
  wsStatus,
  activeSymbolGap,
  volatility24h,
  newsRadarData,
  activeBacktestTrade,
  onClearBacktestTrade,
  showShortTermTrendOverlay,
  trendSmoothingFactor,
  onTrendSmoothingFactorChange,
  onTrendVarianceChange,
  trendResetNonce,
  isLiveApiAuthenticated,
  isCheckingAuth,
  serverHasCredentials,
  isLiveUnverified,
  onOpenSettings,
  onExecuteOrder,
  onClosePosition,
  onAutoHedge,
  onCloseAllPositions,
  prefillAiSetup,
  onClearPrefill,
  aiAnalysis,
  isAiLoading,
  onRefreshAiAnalysis,
  onSendNotification,
  onPlaySound,
  globalLeverage,
  marginMode,
}) => {
  const { correlatedSignal } = useAiMatrixCorrelation();
  const {
    capitalAllocationMode,
    allocationMode: globalAllocationMode,
    lotSizeByPair,
    resolveEffectiveContractsForPair,
  } = useCapitalAllocation();
  const isFixedLotsActive =
    capitalAllocationMode === 'fixed_lots' || globalAllocationMode === 'fixed_lots';
  const {
    getConfirmedStopLossForSymbol,
    getLockedStopLossForSymbol,
    activeStopLoss: globalActiveStopLoss,
    ratchetStage: globalRatchetStage,
    autoPilotByPair,
    toggleAutoPilotForPair,
    autoHedgeTriggerR,
  } = useGlobalTrading();
  const {
    isHydrated,
    autoHedgeShieldArmed,
    toggleAuto,
    sniperStrategyMode: ctrlSniperStrategyMode,
    setSniperStrategyMode: setCtrlSniperStrategyMode,
    autoRegimeEnabled: ctrlAutoRegimeEnabled,
    setAutoRegimeEnabled: setCtrlAutoRegimeEnabled,
    autoRegimeLastRoutedReason,
    auditLog: serverControlAuditLog,
  } = useControlState();

  // Chart split state: 'SINGLE' (1 full-width chart by default) or 'SPLIT' (2 side-by-side charts)
  const [chartSplitMode, setChartSplitMode] = useState<'SINGLE' | 'SPLIT'>('SINGLE');
  const [execTimeframe, setExecTimeframe] = useState<string>('5m');
  const [macroTimeframe, setMacroTimeframe] = useState<string>('4h');

  // Right Tabbed Execution Rail state
  const [rightRailTab, setRightRailTab] = useState<RightExecutionRailTab>('SNIPER_MICRO');

  // Docked Bottom Drawer state (Live Positions & Legs expanded by default)
  const [bottomDrawerTab, setBottomDrawerTab] = useState<BottomDrawerTab>('LIVE_POSITIONS');
  const [isDrawerCollapsed, setIsDrawerCollapsed] = useState<boolean>(false);

  // Direct Delta Exchange India Trade History sync (/api/delta/trade-history)
  const [syncedTradeHistory, setSyncedTradeHistory] = useState<ClosedTrade[]>([]);
  const [isLoadingTradeHistory, setIsLoadingTradeHistory] = useState<boolean>(false);
  const tradeHistoryInFlightRef = useRef<boolean>(false);

  const loadDeltaTradeHistory = useCallback(async () => {
    if (tradingMode !== 'LIVE' || tradeHistoryInFlightRef.current) return;
    tradeHistoryInFlightRef.current = true;
    setIsLoadingTradeHistory(true);
    try {
      const creds = getStoredDeltaCredentials();
      const res = await fetchDeltaTradeHistory(creds);
      if (res.success && Array.isArray(res.tradeHistory)) {
        setSyncedTradeHistory(res.tradeHistory as ClosedTrade[]);
      }
    } catch {
      // Preserve last fetched trade history on transient network hiccup
    } finally {
      tradeHistoryInFlightRef.current = false;
      setIsLoadingTradeHistory(false);
    }
  }, [tradingMode]);

  useEffect(() => {
    if (tradingMode === 'LIVE' && (isLiveApiAuthenticated || serverHasCredentials)) {
      void loadDeltaTradeHistory();
    }
  }, [tradingMode, isLiveApiAuthenticated, serverHasCredentials, loadDeltaTradeHistory]);

  useEffect(() => {
    if (bottomDrawerTab === 'TRADE_HISTORY' && !isDrawerCollapsed && tradingMode === 'LIVE') {
      void loadDeltaTradeHistory();
    }
  }, [bottomDrawerTab, isDrawerCollapsed, tradingMode, loadDeltaTradeHistory]);

  const mergedTradeHistory = useMemo<ClosedTrade[]>(() => {
    const primary = tradingMode === 'LIVE' ? syncedTradeHistory : [];
    const byKey = new Map<string, ClosedTrade>();
    for (const item of [...primary, ...(Array.isArray(history) ? history : [])]) {
      if (!item) continue;
      const key = item.fillId
        ? `fill:${item.fillId}`
        : item.orderId
        ? `order:${item.orderId}`
        : item.id;
      if (!key) continue;
      if (!byKey.has(key)) {
        byKey.set(key, item);
      }
    }
    return Array.from(byKey.values()).sort(
      (a, b) => Number(b.closedAt || b.openedAt || 0) - Number(a.closedAt || a.openedAt || 0)
    );
  }, [tradingMode, syncedTradeHistory, history]);

  // Mobile (< 1024px) stacked workspace tab
  const [mobileWorkspaceTab, setMobileWorkspaceTab] = useState<MobileWorkspaceTab>('CHARTS');

  const canonicalSelectedPair = normalizePairKey(selectedSymbol);
  const rawCurrentSignal = sniperEngine?.currentSignal;
  const rawActiveTrade = sniperEngine?.activeTrade;
  const currentSignal =
    rawCurrentSignal && (!rawCurrentSignal.symbol || normalizePairKey(rawCurrentSignal.symbol) === canonicalSelectedPair)
      ? rawCurrentSignal
      : null;
  const activeTrade =
    rawActiveTrade && normalizePairKey(rawActiveTrade.symbol) === canonicalSelectedPair
      ? rawActiveTrade
      : null;
  const rawSniperLogs = sniperEngine?.tradeLogs || [];
  const tradeLogs = useMemo(() => {
    const serverEntries = Array.isArray(serverControlAuditLog)
      ? serverControlAuditLog
          .filter((entry: any) => {
            const ev = String(entry?.event || '').toUpperCase();
            return (
              ev.includes('HEDGE') ||
              ev.includes('AUTO_PILOT_PAIR') ||
              ev.includes('KILL_SWITCH') ||
              ev.includes('PROFIT_LADDER')
            );
          })
          .map((entry: any, i: number) => {
            const ev = String(entry?.event || 'INFO').toUpperCase();
            const ts = Date.parse(entry?.timestamp || '') || Date.now() - i * 1000;
            const msg =
              entry?.details?.message ||
              (ev.includes('HEDGE')
                ? `${ev.replace(/_/g, ' ')}: ${JSON.stringify(entry?.details || {})}`
                : `${ev.replace(/_/g, ' ')}`);
            return {
              id: `srv-ctrl-${ts}-${ev}-${i}`,
              timestamp: ts,
              type: ev.includes('FIRED') || ev.includes('EXECUTED')
                ? 'EXECUTION'
                : ev.includes('KILL') || ev.includes('STOP')
                ? 'RISK_BLOCK'
                : 'INFO',
              symbol: entry?.details?.symbol || undefined,
              message: msg,
            };
          })
      : [];
    const merged = [...serverEntries, ...rawSniperLogs];
    merged.sort((a: any, b: any) => Number(b?.timestamp || 0) - Number(a?.timestamp || 0));
    return merged.slice(0, 60);
  }, [rawSniperLogs, serverControlAuditLog]);
  const isAutoPilotArmed = Boolean(autoPilotByPair[canonicalSelectedPair]);
  const rescueRec: PerpetualRescueRecommendation | null = sniperEngine?.rescueRecommendation ?? null;
  const isExecutingRescue = Boolean(sniperEngine?.isExecutingRescue);
  const isAutoRescueEnabled = Boolean(sniperEngine?.isAutoRescueEnabled);
  const activeStrategyMode =
    sniperEngine?.sniperStrategyMode ||
    currentSignal?.sniperStrategyMode ||
    ctrlSniperStrategyMode ||
    'UNIFIED_MTF_PULLBACK';
  const isEma921Mode = activeStrategyMode === 'EMA_9_21_MOMENTUM_5M';
  const isCamarilla25Mode = activeStrategyMode === 'CAMARILLA_SNAPBACK_25';
  const isMtf50Mode = !isEma921Mode && !isCamarilla25Mode;
  const autoRegimeEnabled =
    sniperEngine?.autoRegimeEnabled !== undefined
      ? Boolean(sniperEngine.autoRegimeEnabled)
      : Boolean(ctrlAutoRegimeEnabled);

  const handleSelectStrategyMode = (mode: 'UNIFIED_MTF_PULLBACK' | 'CAMARILLA_SNAPBACK_25' | 'EMA_9_21_MOMENTUM_5M') => {
    if (sniperEngine?.setSniperStrategyMode) {
      sniperEngine.setSniperStrategyMode(mode, { isAutoRouted: false });
    } else {
      void setCtrlSniperStrategyMode(mode, {
        autoRegimeEnabled: false,
        autoRegimeReason: `MANUAL_OVERRIDE (${mode})`,
      });
    }
  };

  const handleToggleAutoRegime = () => {
    const next = !autoRegimeEnabled;
    if (sniperEngine?.setAutoRegimeEnabled) {
      void sniperEngine.setAutoRegimeEnabled(next);
    } else {
      void setCtrlAutoRegimeEnabled(next);
    }
  };

  const liveMarkPrice = getMarketTicker(markets, selectedSymbol).markPrice || 0;
  const selectedPairSpec = getPairSpec(canonicalSelectedPair);
  const isBtcSelected = selectedPairSpec.baseAsset === 'BTC';

  const liveUsdInrRate = useMemo(
    () => resolveLiveUsdInrRate(markets, exchangeRate > 1 ? exchangeRate : 85.04).rate,
    [markets, exchangeRate]
  );

  // Derive AI Matrix & Dual-CPR Regime Strip telemetry
  const matrixScore = useMemo(() => {
    const rawScoreObj = correlatedSignal?.matrixScore;
    if (rawScoreObj && typeof rawScoreObj === 'object' && typeof rawScoreObj.total === 'number') {
      return {
        total: rawScoreObj.total,
        convictionPct: rawScoreObj.convictionPct ?? Math.min(99, Math.round((rawScoreObj.total / 180) * 100)),
      };
    }
    const fallbackConfidence = Number(currentSignal?.aiConfidence) || 88;
    const normalizedScore = Math.min(180, Math.round((fallbackConfidence / 100) * 180));
    const convictionPct = Math.min(99, Math.max(55, Math.round((normalizedScore / 180) * 100)));
    return { total: normalizedScore, convictionPct };
  }, [correlatedSignal?.matrixScore, currentSignal?.aiConfidence]);

  const cpr5mWidthPct = currentSignal?.cpr?.widthPct ?? 0.14;
  const cpr5mRegime = cpr5mWidthPct < 0.25 ? 'NARROW CPR' : 'WIDE CPR';
  const cpr4hWidthPct = Number(((cpr5mWidthPct || 0.14) * 2.15).toFixed(2));
  const cpr4hRegime = cpr4hWidthPct >= 0.25 ? 'WIDE CPR' : 'TREND CPR';

  // Monotonic Locked SL synchronized from 4-Stage Profit Ladder & GlobalTradingContext
  const matchedOpenPerpForSelected = useMemo(() => {
    return positions.find((p) => {
      const pSym = String(p.product_symbol || p.rawSymbol || p.symbol || '').toUpperCase();
      if (pSym.startsWith('C-') || pSym.startsWith('P-')) return false;
      const rawSize = Math.abs(Number(p.size ?? 0));
      const rawContracts = Math.abs(Number(p.contracts ?? 0));
      if (rawSize <= 0 && rawContracts <= 0) return false;
      return normalizePairKey(pSym) === canonicalSelectedPair;
    });
  }, [positions, canonicalSelectedPair]);

  const activeTradeSide: 'LONG' | 'SHORT' | null =
    activeTrade?.side === 'SHORT' ||
    activeTrade?.direction === 'SHORT' ||
    activeTrade?.signal === 'SHORT'
      ? 'SHORT'
      : activeTrade?.side === 'LONG' ||
        activeTrade?.direction === 'LONG' ||
        activeTrade?.signal === 'LONG'
      ? 'LONG'
      : matchedOpenPerpForSelected?.side === 'SHORT'
      ? 'SHORT'
      : matchedOpenPerpForSelected?.side === 'LONG'
      ? 'LONG'
      : null;

  const signalDirection: 'LONG' | 'SHORT' =
    activeTradeSide === 'SHORT' || (!activeTradeSide && currentSignal?.signal === 'SHORT')
      ? 'SHORT'
      : 'LONG';

  const isPriceInPairScale = (px: number): boolean => {
    if (!Number.isFinite(px) || px <= 0) return false;
    if (liveMarkPrice <= 0) return true;
    const ratio = px / liveMarkPrice;
    return ratio >= 0.4 && ratio <= 2.5;
  };

  const rawEntryCandidate =
    (activeTrade?.entryPrice && activeTrade.entryPrice > 0 ? activeTrade.entryPrice : 0) ||
    (matchedOpenPerpForSelected?.entryPrice && matchedOpenPerpForSelected.entryPrice > 0
      ? matchedOpenPerpForSelected.entryPrice
      : 0) ||
    (currentSignal?.entryPrice && isPriceInPairScale(currentSignal.entryPrice)
      ? currentSignal.entryPrice
      : 0) ||
    liveMarkPrice;
  const effectiveEntry =
    rawEntryCandidate > 0 ? roundPriceToPairTick(rawEntryCandidate, canonicalSelectedPair) : 0;

  const btcWickBufferUsd = isBtcSelected ? 50 : 0;
  const rawAtr5m = Number(currentSignal?.camarilla?.atr5m || 0);
  const atr5mVal =
    rawAtr5m > 0 && (effectiveEntry <= 0 || rawAtr5m < effectiveEntry * 0.25) ? rawAtr5m : 0;
  const minSlBufferDist =
    effectiveEntry > 0
      ? isCamarilla25Mode
        ? Math.max(
            isBtcSelected ? 35 : effectiveEntry * 0.0025,
            atr5mVal > 0 ? atr5mVal * 0.5 : effectiveEntry * 0.0025
          )
        : Math.max(
            atr5mVal > 0 ? atr5mVal * 2.2 : 0,
            effectiveEntry * 0.0085 + btcWickBufferUsd
          )
      : 0;
  const rawStopLossCandidate =
    (activeTrade?.currentStopLoss && isPriceInPairScale(activeTrade.currentStopLoss) ? activeTrade.currentStopLoss : 0) ||
    (activeTrade?.initialStopLoss && isPriceInPairScale(activeTrade.initialStopLoss) ? activeTrade.initialStopLoss : 0) ||
    (activeTrade?.stopLoss && isPriceInPairScale(activeTrade.stopLoss) ? activeTrade.stopLoss : 0) ||
    (currentSignal?.initialStopLoss && isPriceInPairScale(currentSignal.initialStopLoss) ? currentSignal.initialStopLoss : 0) ||
    (currentSignal?.stopLoss && isPriceInPairScale(currentSignal.stopLoss) ? currentSignal.stopLoss : 0) ||
    (effectiveEntry > 0
      ? signalDirection === 'SHORT'
        ? effectiveEntry + minSlBufferDist
        : effectiveEntry - minSlBufferDist
      : 0);
  const effectiveStopLoss =
    effectiveEntry > 0
      ? Math.abs(rawStopLossCandidate - effectiveEntry) < minSlBufferDist
        ? roundPriceToPairTick(
            signalDirection === 'SHORT' ? effectiveEntry + minSlBufferDist : effectiveEntry - minSlBufferDist,
            canonicalSelectedPair
          )
        : roundPriceToPairTick(rawStopLossCandidate, canonicalSelectedPair)
      : 0;

  const hasOpenSelectedLeg = Boolean(
    (activeTrade && !['STOPPED_OUT', 'COMPLETED', 'REVERSED', 'TIME_EXIT'].includes(activeTrade.tradeStatus)) ||
      matchedOpenPerpForSelected
  );

  const confirmedSlForSelected = useMemo(() => {
    if (!hasOpenSelectedLeg) return null;
    const confirmed = getConfirmedStopLossForSymbol(canonicalSelectedPair);
    if (confirmed && confirmed > 0 && isPriceInPairScale(confirmed)) return confirmed;
    const exSl = Number(matchedOpenPerpForSelected?.exchangeStopLoss || 0);
    return Number.isFinite(exSl) && exSl > 0 && isPriceInPairScale(exSl) ? exSl : null;
  }, [hasOpenSelectedLeg, getConfirmedStopLossForSymbol, canonicalSelectedPair, matchedOpenPerpForSelected?.exchangeStopLoss, liveMarkPrice]);

  const lockedLadderSlForSelected = useMemo(() => {
    if (!hasOpenSelectedLeg) return null;
    if (confirmedSlForSelected && confirmedSlForSelected > 0) return confirmedSlForSelected;
    const refEntry = matchedOpenPerpForSelected?.entryPrice || effectiveEntry;
    const refSide = matchedOpenPerpForSelected?.side || signalDirection;
    const locked = getLockedStopLossForSymbol(canonicalSelectedPair, refSide, refEntry);
    return locked && isPriceInPairScale(locked) ? locked : null;
  }, [hasOpenSelectedLeg, confirmedSlForSelected, matchedOpenPerpForSelected, effectiveEntry, signalDirection, getLockedStopLossForSymbol, canonicalSelectedPair, liveMarkPrice]);

  const syncedDisplayStopLoss = useMemo(() => {
    if (!hasOpenSelectedLeg) return effectiveStopLoss;
    // Always display the exact single exchange-confirmed stop-loss when available!
    if (confirmedSlForSelected && confirmedSlForSelected > 0) {
      return roundPriceToPairTick(confirmedSlForSelected, canonicalSelectedPair);
    }
    const refSide = matchedOpenPerpForSelected?.side || signalDirection;
    const candidates = [
      lockedLadderSlForSelected,
      activeTrade?.hybridRunnerTrailSl,
      activeTrade?.currentStopLoss,
      matchedOpenPerpForSelected?.stopLoss,
    ].filter((v): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0 && isPriceInPairScale(v));
    if (candidates.length === 0) return effectiveStopLoss;
    const picked = refSide === 'SHORT' ? Math.min(...candidates) : Math.max(...candidates);
    return roundPriceToPairTick(picked, canonicalSelectedPair);
  }, [hasOpenSelectedLeg, confirmedSlForSelected, matchedOpenPerpForSelected, signalDirection, lockedLadderSlForSelected, activeTrade, effectiveStopLoss, canonicalSelectedPair, liveMarkPrice]);

  const activeLadderStrategyType = isEma921Mode
    ? 'PERP_MICRO_15'
    : isCamarilla25Mode
    ? 'PERP_CAMARILLA_25'
    : 'PERP_STANDARD_50';
  const terminalAvailMarginUsd =
    Number((portfolio as any)?.availableMargin || portfolio?.availableBalance || 0) ||
    (tradingMode === 'LIVE' ? 135.95 : 1000);
  const terminalTotalEquityUsd = Math.max(
    terminalAvailMarginUsd,
    Number(portfolio?.totalEquity || portfolio?.availableBalance || terminalAvailMarginUsd)
  );
  const terminalSlDist =
    effectiveEntry > 0 && effectiveStopLoss > 0 && Math.abs(effectiveEntry - effectiveStopLoss) > 0
      ? Math.abs(effectiveEntry - effectiveStopLoss)
      : liveMarkPrice * 0.005;
  const terminalSizedPlan = useMemo(
    () =>
      resolveEffectiveContractsForPair({
        pair: canonicalSelectedPair,
        availableMarginUsd: terminalAvailMarginUsd,
        availableEquityUsd: terminalTotalEquityUsd,
        markPrice: liveMarkPrice,
        slDistanceUsd: terminalSlDist,
        leverage: globalLeverage,
      }),
    [
      resolveEffectiveContractsForPair,
      canonicalSelectedPair,
      terminalAvailMarginUsd,
      terminalTotalEquityUsd,
      liveMarkPrice,
      terminalSlDist,
      globalLeverage,
    ]
  );
  const syncedFixedContracts = terminalSizedPlan.effectiveContracts;
  const activeLadderContracts = Math.max(
    1,
    Math.round(
      Number(
        (hasOpenSelectedLeg
          ? activeTrade?.contractsCount || matchedOpenPerpForSelected?.contracts
          : undefined) ||
          terminalSizedPlan.effectiveContracts ||
          1
      )
    )
  );
  const strategyLadderLevels = useMemo(
    () =>
      computeStrategyTargetLadderLevels({
        side: signalDirection,
        entryPrice: effectiveEntry,
        contracts: activeLadderContracts,
        symbol: canonicalSelectedPair,
        strategyType: activeLadderStrategyType,
        usdInrRate: liveUsdInrRate,
      }),
    [signalDirection, effectiveEntry, activeLadderContracts, canonicalSelectedPair, activeLadderStrategyType, liveUsdInrRate]
  );
  const effectiveTp1 = strategyLadderLevels.tp1;
  const effectiveTp2 = strategyLadderLevels.tp2;
  const effectiveTp3 = strategyLadderLevels.tp3;
  const effectiveTp4 = strategyLadderLevels.tp4;

  const activeSniperUpnl = useMemo(() => {
    if (!activeTrade) return 0;
    const tradeSymBase = String(activeTrade.symbol || selectedSymbol).replace('USDT', 'USD');
    const matchedPos = positions.find((p) => {
      const pSym = String((p as any).product_symbol || p.symbol || '').toUpperCase().replace('USDT', 'USD');
      return pSym === tradeSymBase && !pSym.startsWith('C-') && !pSym.startsWith('P-');
    });
    if (matchedPos && Number.isFinite(Number(matchedPos.unrealisedPnl))) {
      return Number(matchedPos.unrealisedPnl);
    }
    const rawTradeUpnl = activeTrade.unrealizedPnlUsd ?? activeTrade.unrealisedProfitUsd;
    if (typeof rawTradeUpnl === 'number' && Number.isFinite(rawTradeUpnl)) {
      return rawTradeUpnl;
    }
    return undefined;
  }, [activeTrade, positions, selectedSymbol]);

  // Synced Total UPNL from Delta Exchange India / PortfolioContext
  // Always derive BOTH USD and INR from ONE single signed rawPnlUsd float so signs NEVER disagree.
  const totalUpnlUsd = useMemo(() => {
    if (positions.length > 0) {
      return positions.reduce((acc, p) => acc + (Number(p.unrealisedPnl) || 0), 0);
    }
    return Number(portfolio.unrealisedPnlTotal) || 0;
  }, [positions, portfolio.unrealisedPnlTotal]);

  const totalUpnlDual = useMemo(
    () => deriveDualCurrencyPnl(totalUpnlUsd, liveUsdInrRate || 85),
    [totalUpnlUsd, liveUsdInrRate]
  );

  // Institutional Risk Checklist for Sniper $15 Micro Rail
  const riskGates = useMemo(() => {
    const rc = currentSignal?.riskChecks;
    const slPct = effectiveEntry > 0 ? (Math.abs(effectiveEntry - effectiveStopLoss) / effectiveEntry) * 100 : 0.85;
    const isSlBufferValid = slPct >= 0.80;
    const isAntiExhaustionClear =
      !rc?.vwapStretchBlocked &&
      !rc?.barExhaustionBlocked &&
      !currentSignal?.antiChaseBlocked &&
      !currentSignal?.l3h3ChopBlocked;
    const is15mTrendValid = rc?.ema15mAligned ?? true;
    const adxVal = rc?.adx15m ?? 0;
    const isAdxValid = (rc?.adxPassed ?? true) && !rc?.cprWideChopBlocked;
    const postSlRem = rc?.postSlCooldownRemainingSec ?? 0;
    const postTpRem = rc?.postTpCooldownRemainingSec ?? 0;
    const sl24h = rc?.sl24hCount ?? 0;
    const isCooldownClear = !rc?.daily3SlHalted && postSlRem <= 0 && postTpRem <= 0;
    const isFeedHealthy = activeSymbolGap <= 2500;
    const isAuthReady = tradingMode === 'PAPER' || !isLiveUnverified;

    return [
      {
        id: 'sl-buffer',
        label: 'Dynamic SL (>=0.85% / 2.2x ATR + $50)',
        detail: `${slPct.toFixed(2)}% ($${Math.abs(effectiveEntry - effectiveStopLoss).toFixed(0)})`,
        passed: isSlBufferValid,
      },
      {
        id: 'anti-exhaustion',
        label: 'Anti-Exhaustion & VWAP Stretch Guard',
        detail: isAntiExhaustionClear
          ? `Clear (${rc?.consecutiveSameDirBars ?? 0}/8 bars)`
          : rc?.vwapStretchBlocked
          ? 'Blocked: >1.5x ATR VWAP Stretch'
          : rc?.barExhaustionBlocked
          ? `Blocked: ${rc?.consecutiveSameDirBars ?? 8}+ Same-Dir Bars`
          : currentSignal?.l3h3ChopBlocked
          ? 'Blocked: L3–H3 Chop Zone'
          : 'Blocked: Candle Chase',
        passed: isAntiExhaustionClear,
      },
      {
        id: '15m-alignment',
        label: '15m EMA 9/21 Trend Confluence',
        detail: is15mTrendValid
          ? `Aligned (${rc?.ema15mDirection || signalDirection})`
          : `Vetoed vs 15m ${rc?.ema15mDirection || 'TREND'}`,
        passed: is15mTrendValid,
      },
      {
        id: 'adx-cpr',
        label: 'ADX(14) >= 22 & CPR <= 0.75%',
        detail: rc?.cprWideChopBlocked
          ? `Wide CPR Chop (${cpr5mWidthPct.toFixed(2)}%)`
          : `ADX ${adxVal > 0 ? adxVal.toFixed(1) : '--'} · ${cpr5mRegime} (${cpr5mWidthPct.toFixed(2)}%)`,
        passed: isAdxValid,
      },
      {
        id: 'cooldown-guard',
        label: '20m SL / 15m TP & 24h 3-SL Gate',
        detail: rc?.daily3SlHalted
          ? `Halted (${sl24h}/3 SLs in 24h)`
          : postSlRem > 0
          ? `Post-SL Cooldown (${Math.ceil(postSlRem / 60)}m)`
          : postTpRem > 0
          ? `Post-TP Cooldown (${Math.ceil(postTpRem / 60)}m)`
          : `Ready (${sl24h}/3 SLs 24h)`,
        passed: isCooldownClear,
      },
      {
        id: 'ws-conduit',
        label: 'Delta India Feed Latency',
        detail: `${activeSymbolGap}ms (${wsStatus})`,
        passed: isFeedHealthy,
      },
      {
        id: 'exchange-gate',
        label: tradingMode === 'LIVE' ? 'Delta India Live API Gate' : 'Paper Simulation Engine',
        detail: isAuthReady ? 'Verified & Ready' : 'API Key Required',
        passed: isAuthReady,
      },
    ];
  }, [
    effectiveEntry,
    effectiveStopLoss,
    currentSignal,
    activeSymbolGap,
    wsStatus,
    tradingMode,
    isLiveUnverified,
    cpr5mRegime,
    cpr5mWidthPct,
    signalDirection,
  ]);

  const handleQuickChartTrade = (side: 'LONG' | 'SHORT') => {
    if (isLiveUnverified) {
      onSendNotification(
        'API Keys Required · Balances Inactive',
        'Connect Delta Exchange API Keys in Settings to trade live',
        'RISK'
      );
      return;
    }
    onExecuteOrder({
      symbol: selectedSymbol,
      side,
      size: selectedSymbol.startsWith('BTC') ? 0.015 : 0.2,
      orderType: 'MARKET',
      leverage: globalLeverage,
      marginMode,
      strategy: 'Pro-Desk Quick Chart Click',
      mode: tradingMode,
    }).catch(() => {});
  };

  return (
    <div className="flex flex-col w-full min-w-0 max-w-full lg:h-full lg:min-h-0 lg:overflow-hidden gap-2 select-none">
      {/* =====================================================================
          MOBILE WORKSPACE SWITCHER (< 1024px) — Clean Stacked Tabs on Mobile
          ===================================================================== */}
      <div className="flex lg:hidden items-center gap-1 p-1 rounded-xl bg-[#060B14]/95 border border-cyan-500/25 overflow-x-auto no-scrollbar shrink-0 max-w-full">
        {[
          { id: 'CHARTS' as const, label: 'Dual Charts (5m|4h)', icon: Columns },
          { id: 'SNIPER_MICRO' as const, label: 'Sniper $15 Micro', icon: Crosshair },
          { id: 'OPTIONS_LAB' as const, label: 'Options Lab', icon: Layers },
          { id: 'MANUAL_ORDER' as const, label: 'Manual Order', icon: Sliders },
          {
            id: 'POSITIONS_DRAWER' as const,
            label: `Positions (${positions.length})`,
            icon: Activity,
          },
        ].map((tab) => {
          const Icon = tab.icon;
          const active = mobileWorkspaceTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setMobileWorkspaceTab(tab.id)}
              className={`shrink-0 px-2.5 py-1.5 rounded-lg text-[11px] font-bold inline-flex items-center gap-1.5 transition cursor-pointer ${
                active
                  ? 'bg-cyan-500/20 border border-cyan-400/60 text-cyan-200 shadow-[0_0_12px_rgba(34,211,238,0.25)]'
                  : 'text-slate-400 hover:text-slate-200 border border-transparent'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {/* =====================================================================
          UPPER PRO-DESK WORKSPACE: LEFT/CENTER MAIN STAGE (~68%) + RIGHT RAIL (~32%)
          ===================================================================== */}
      <div className="flex-1 min-h-0 min-w-0 max-w-full grid grid-cols-12 gap-2 lg:overflow-hidden">
        {/* -------------------------------------------------------------------
            ZONE 1: LEFT / CENTER MAIN STAGE (~68% width -> col-span-12 lg:col-span-8)
            ------------------------------------------------------------------- */}
        <div
          className={`col-span-12 lg:col-span-8 flex flex-col min-h-0 min-w-0 max-w-full gap-2 ${
            mobileWorkspaceTab === 'CHARTS' ? 'flex' : 'hidden lg:flex'
          }`}
        >
          {/* Compact AI Matrix & Dual-CPR Regime Strip */}
          <div className="prodesk-strip rounded-xl px-2.5 py-1.5 flex flex-wrap items-center justify-between gap-1.5 shrink-0 min-w-0 max-w-full">
            <div className="flex flex-wrap items-center gap-1.5 min-w-0 max-w-full text-[11px] font-mono-numbers">
              {/* AI Matrix Score Pill */}
              <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md bg-cyan-500/15 border border-cyan-400/50 text-cyan-200 font-bold tracking-tight shrink-0 max-w-full">
                <span className="w-1.5 h-1.5 rounded-full bg-[#22D3EE] animate-pulse shrink-0" />
                <span className="truncate">
                  AI MATRIX {matrixScore.total}/180 ({matrixScore.convictionPct}%)
                </span>
              </span>

              <span className="text-slate-600 hidden sm:inline shrink-0">·</span>

              {/* 5M Narrow CPR -> $15 Micro */}
              <button
                type="button"
                onClick={() => setRightRailTab('SNIPER_MICRO')}
                title="Click to focus Sniper $15 Micro Cockpit"
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-500/12 hover:bg-emerald-500/20 border border-emerald-500/40 text-emerald-300 font-bold transition cursor-pointer shrink-0"
              >
                <span>5M {cpr5mRegime}</span>
                <span className="text-emerald-400/80">({cpr5mWidthPct.toFixed(2)}%)</span>
                <span className="text-cyan-300">-&gt; $15 MICRO</span>
              </button>

              <span className="text-slate-600 hidden md:inline shrink-0">·</span>

              {/* 4H Wide CPR -> Options */}
              <button
                type="button"
                onClick={() => setRightRailTab('OPTIONS_LAB')}
                title="Click to focus Options Strategy Lab"
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-violet-500/15 hover:bg-violet-500/25 border border-violet-400/40 text-violet-200 font-bold transition cursor-pointer shrink-0"
              >
                <span>4H {cpr4hRegime}</span>
                <span className="text-violet-300/80">({cpr4hWidthPct.toFixed(2)}%)</span>
                <span className="text-[#A78BFA]">-&gt; OPTIONS</span>
              </button>
            </div>

            {/* Right Strip Controls: 3 Strategy Pills + Auto-Regime + Auto-Pilot Toggle + Split View Toggle */}
            <div className="flex flex-wrap items-center gap-1.5 shrink-0 max-w-full">
              {/* 3 Strategy Pills ($50 Target | $25 Target | $15 Target) + [Auto-Regime: ON / OFF] */}
              <div className="inline-flex flex-wrap items-center gap-1 bg-[#060B14] border border-slate-800 rounded-lg p-0.5 text-[10px] font-mono-numbers">
                <span className="text-slate-400 px-1.5 font-bold uppercase">Mode:</span>
                <button
                  type="button"
                  onClick={() => handleSelectStrategyMode('UNIFIED_MTF_PULLBACK')}
                  className={`px-2 py-0.5 rounded-md font-bold transition cursor-pointer whitespace-nowrap ${
                    isMtf50Mode
                      ? 'bg-cyan-500/25 text-cyan-200 border border-cyan-400/60 shadow-[0_0_8px_rgba(34,211,238,0.25)]'
                      : 'text-slate-400 hover:text-white'
                  }`}
                  title="$50 Target — 15m MTF Pullback (+$50.00 / +₹4,250 session goal, 15m EMA50 + VWAP Maker pullback, 10x Isolated)"
                >
                  $50 Target
                </button>
                <button
                  type="button"
                  onClick={() => handleSelectStrategyMode('CAMARILLA_SNAPBACK_25')}
                  className={`px-2 py-0.5 rounded-md font-bold transition cursor-pointer whitespace-nowrap ${
                    isCamarilla25Mode
                      ? 'bg-violet-500/25 text-violet-200 border border-violet-400/60 shadow-[0_0_8px_rgba(167,139,250,0.25)]'
                      : 'text-slate-400 hover:text-white'
                  }`}
                  title="$25 Target — Camarilla Snapback (+$25.00 / +₹2,125 session goal, L3/L4/PDL & H3/H4/PDH/Virgin CPR mean-reversion with 5m RSI <= 32 / >= 68, 0.5x ATR SL, TP1 VWAP/EMA21, TP2 Pivot P, 15x Isolated)"
                >
                  $25 Target
                </button>
                <button
                  type="button"
                  onClick={() => handleSelectStrategyMode('EMA_9_21_MOMENTUM_5M')}
                  className={`px-2 py-0.5 rounded-md font-bold transition cursor-pointer whitespace-nowrap ${
                    isEma921Mode
                      ? 'bg-amber-500/25 text-amber-200 border border-amber-400/60 shadow-[0_0_8px_rgba(245,158,11,0.25)]'
                      : 'text-slate-400 hover:text-white'
                  }`}
                  title="$15 Target — 5m EMA 9/21 Cross (+$15.00 / +₹1,275 session goal, closed 5m EMA 9/21 cross + ADX >= 20 + 1.3x volume, 25x Isolated)"
                >
                  $15 Target
                </button>
                <button
                  type="button"
                  onClick={handleToggleAutoRegime}
                  className={`px-2 py-0.5 rounded-md font-bold inline-flex items-center gap-1 transition cursor-pointer whitespace-nowrap border ${
                    autoRegimeEnabled
                      ? 'bg-emerald-500/20 text-emerald-200 border-emerald-400/60 shadow-[0_0_8px_rgba(16,185,129,0.25)]'
                      : 'bg-slate-900/80 text-slate-400 border-slate-700 hover:text-white'
                  }`}
                  title="Automatic Market-Direction Router: Evaluates 15m ADX, 5m ADX, and 1D CPR width on every 5m candle close when no position is open"
                >
                  <Compass className={`w-3 h-3 ${autoRegimeEnabled ? 'text-emerald-400' : 'text-slate-400'}`} />
                  <span>Auto-Regime: {autoRegimeEnabled ? 'ON' : 'OFF'}</span>
                </button>
              </div>

              {!isHydrated ? (
                <div className="px-2.5 py-1 rounded-lg text-[10px] font-extrabold uppercase tracking-wider inline-flex items-center gap-1.5 border border-slate-800 bg-slate-900/60 text-slate-400 animate-pulse whitespace-nowrap select-none">
                  <RefreshCw className="w-3 h-3 animate-spin text-cyan-400" />
                  <span>AUTO-PILOT: SYNCING...</span>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    void toggleAutoPilotForPair(selectedSymbol, !isAutoPilotArmed);
                  }}
                  className={`px-2.5 py-1 rounded-lg text-[10px] font-extrabold uppercase tracking-wider inline-flex items-center gap-1.5 border transition cursor-pointer whitespace-nowrap ${
                    isAutoPilotArmed
                      ? 'bg-emerald-500/20 border-emerald-400 text-emerald-200 shadow-[0_0_12px_rgba(16,185,129,0.3)]'
                      : 'bg-slate-900/90 border-slate-700 text-slate-300 hover:border-cyan-400/50'
                  }`}
                  title={`Independent per-pair Auto-Pilot for ${canonicalSelectedPair} (does not affect other pairs)`}
                >
                  <Radio className={`w-3 h-3 ${isAutoPilotArmed ? 'text-emerald-400 animate-ping' : 'text-slate-400'}`} />
                  <span>AUTO-PILOT ({canonicalSelectedPair}): {isAutoPilotArmed ? 'ARMED' : 'STANDBY'}</span>
                </button>
              )}

              <button
                type="button"
                onClick={() => toggleAuto('autoHedgeShieldArmed', !autoHedgeShieldArmed)}
                className={`px-2.5 py-1 rounded-lg text-[10px] font-extrabold uppercase tracking-wider inline-flex items-center gap-1.5 border transition cursor-pointer whitespace-nowrap ${
                  autoHedgeShieldArmed
                    ? 'bg-cyan-500/20 border-cyan-400 text-cyan-200 shadow-[0_0_12px_rgba(6,182,212,0.3)]'
                    : 'bg-slate-900/90 border-slate-700 text-slate-400 hover:border-slate-600'
                }`}
                title={`Auto-Hedge Shield (Triggers at ${autoHedgeTriggerR.toFixed(2)}R adverse move; bypasses entry gates with reduce-only fallback)`}
              >
                <Shield className={`w-3 h-3 ${autoHedgeShieldArmed ? 'text-cyan-400' : 'text-slate-500'}`} />
                <span>AUTO-HEDGE ({autoHedgeTriggerR.toFixed(2)}R): {autoHedgeShieldArmed ? 'ARMED' : 'OFF'}</span>
              </button>
            </div>
          </div>

          {/* Side-by-Side Dual-Timeframe Chart Split (Single vs. 2-Split) */}
          <div
            className={`flex-1 min-h-[380px] lg:min-h-0 min-w-0 max-w-full grid gap-2 ${
              chartSplitMode === 'SPLIT' ? 'grid-cols-1 xl:grid-cols-2' : 'grid-cols-1'
            }`}
          >
            {/* Primary Chart Pane (2-Row Institutional Header + Camarilla H3/H4/L3/L4 + Virgin CPR + Anti-Collision Labels) */}
            <div className="min-h-[320px] lg:min-h-0 h-full flex flex-col min-w-0">
              <InteractiveChart
                symbol={selectedSymbol}
                markPrice={liveMarkPrice}
                timeframe={execTimeframe}
                setTimeframe={setExecTimeframe}
                currencyPrefix={currencyPrefix}
                exchangeRate={exchangeRate}
                packetGap={activeSymbolGap}
                wsStatus={wsStatus}
                volatility24h={volatility24h}
                newsRadarData={newsRadarData}
                backtestTrade={activeBacktestTrade}
                onClearBacktestTrade={onClearBacktestTrade}
                showShortTermTrend={showShortTermTrendOverlay}
                trendSmoothingFactor={trendSmoothingFactor}
                onTrendSmoothingFactorChange={onTrendSmoothingFactorChange}
                onTrendVarianceChange={onTrendVarianceChange}
                trendResetNonce={trendResetNonce}
                onQuickTrade={handleQuickChartTrade}
                chartRole="EXECUTION_5M"
                chartTitleLabel="EXECUTION · CAMARILLA H4/L4 + V-CPR"
                defaultShowCamarilla={true}
                defaultShowCpr={true}
                defaultShowVirginCpr={true}
                defaultShowFib={false}
                camarillaLevels={currentSignal?.camarilla}
                liveSignalLevels={{
                  direction: signalDirection,
                  entryPrice: effectiveEntry,
                  stopLoss: syncedDisplayStopLoss,
                  tp1: effectiveTp1,
                  tp2: effectiveTp2,
                  tp3: effectiveTp3,
                }}
                positions={positions}
                onClosePosition={onClosePosition}
                isExpandedPane={chartSplitMode === 'SINGLE'}
                onToggleExpandPane={() =>
                  setChartSplitMode((prev) => (prev === 'SINGLE' ? 'SPLIT' : 'SINGLE'))
                }
                compactProDesk={true}
              />
            </div>

            {/* Secondary Chart Pane (Shown in 2-Split Mode, independent timeframe switcher) */}
            {chartSplitMode === 'SPLIT' && (
              <div className="min-h-[320px] lg:min-h-0 h-full flex flex-col min-w-0">
                <InteractiveChart
                  symbol={selectedSymbol}
                  markPrice={liveMarkPrice}
                  timeframe={macroTimeframe}
                  setTimeframe={setMacroTimeframe}
                  currencyPrefix={currencyPrefix}
                  exchangeRate={exchangeRate}
                  packetGap={activeSymbolGap}
                  wsStatus={wsStatus}
                  volatility24h={volatility24h}
                  newsRadarData={newsRadarData}
                  showShortTermTrend={false}
                  onQuickTrade={handleQuickChartTrade}
                  chartRole="MACRO_4H"
                  chartTitleLabel="MACRO CPR & FIBONACCI SWING"
                  defaultShowFib={true}
                  defaultShowCpr={true}
                  defaultShowVirginCpr={true}
                  defaultShowCamarilla={false}
                  camarillaLevels={currentSignal?.camarilla}
                  liveSignalLevels={{
                    direction: signalDirection,
                    entryPrice: effectiveEntry,
                    stopLoss: syncedDisplayStopLoss,
                    tp1: effectiveTp1,
                    tp2: effectiveTp2,
                    tp3: effectiveTp3,
                  }}
                  positions={positions}
                  onClosePosition={onClosePosition}
                  isExpandedPane={false}
                  onToggleExpandPane={() => {
                    setExecTimeframe(macroTimeframe);
                    setChartSplitMode('SINGLE');
                  }}
                  compactProDesk={true}
                />
              </div>
            )}
          </div>
        </div>

        {/* -------------------------------------------------------------------
            ZONE 2: RIGHT TABBED EXECUTION RAIL (~32% width -> col-span-12 lg:col-span-4)
            ------------------------------------------------------------------- */}
        <div
          className={`col-span-12 lg:col-span-4 prodesk-rail rounded-xl flex flex-col min-h-0 min-w-0 max-w-full overflow-hidden ${
            mobileWorkspaceTab === 'SNIPER_MICRO' ||
            mobileWorkspaceTab === 'OPTIONS_LAB' ||
            mobileWorkspaceTab === 'MANUAL_ORDER'
              ? 'flex'
              : 'hidden lg:flex'
          }`}
        >
          {/* Top Segmented Switcher: [Sniper Cockpit] | [Options Lab] | [Manual Order] */}
          <div className="p-1.5 bg-[#060B14]/95 border-b border-cyan-500/20 grid grid-cols-3 gap-1 shrink-0 min-w-0">
            <button
              type="button"
              onClick={() => {
                setRightRailTab('SNIPER_MICRO');
                setMobileWorkspaceTab('SNIPER_MICRO');
              }}
              className={`py-1.5 px-2 rounded-lg text-[11px] font-extrabold tracking-wide inline-flex items-center justify-center gap-1.5 transition cursor-pointer ${
                rightRailTab === 'SNIPER_MICRO'
                  ? 'bg-gradient-to-r from-cyan-500/25 to-emerald-500/25 border border-cyan-400/60 text-cyan-200 shadow-[0_0_14px_rgba(34,211,238,0.25)]'
                  : 'text-slate-400 hover:text-white hover:bg-slate-800/50 border border-transparent'
              }`}
            >
              <Crosshair className="w-3.5 h-3.5 text-[#22D3EE] shrink-0" />
              <span className="truncate">
                {isEma921Mode ? 'Sniper $15 Target' : isCamarilla25Mode ? 'Sniper $25 Target' : 'Sniper $50 Target'}
              </span>
            </button>

            <button
              type="button"
              onClick={() => {
                setRightRailTab('OPTIONS_LAB');
                setMobileWorkspaceTab('OPTIONS_LAB');
              }}
              className={`py-1.5 px-2 rounded-lg text-[11px] font-extrabold tracking-wide inline-flex items-center justify-center gap-1.5 transition cursor-pointer ${
                rightRailTab === 'OPTIONS_LAB'
                  ? 'bg-violet-500/25 border border-violet-400/60 text-violet-200 shadow-[0_0_14px_rgba(167,139,250,0.25)]'
                  : 'text-slate-400 hover:text-white hover:bg-slate-800/50 border border-transparent'
              }`}
            >
              <Layers className="w-3.5 h-3.5 text-[#A78BFA] shrink-0" />
              <span className="truncate">Options Lab</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setRightRailTab('MANUAL_ORDER');
                setMobileWorkspaceTab('MANUAL_ORDER');
              }}
              className={`py-1.5 px-2 rounded-lg text-[11px] font-extrabold tracking-wide inline-flex items-center justify-center gap-1.5 transition cursor-pointer ${
                rightRailTab === 'MANUAL_ORDER'
                  ? 'bg-emerald-500/25 border border-emerald-400/60 text-emerald-200 shadow-[0_0_14px_rgba(16,185,129,0.25)]'
                  : 'text-slate-400 hover:text-white hover:bg-slate-800/50 border border-transparent'
              }`}
            >
              <Sliders className="w-3.5 h-3.5 text-[#10B981] shrink-0" />
              <span className="truncate">Manual Order</span>
            </button>
          </div>

          {/* Scrollable Right Rail Cockpit Container */}
          <div className="flex-1 min-h-0 min-w-0 max-w-full overflow-y-auto overflow-x-hidden p-2.5 space-y-2.5">
            {/* TAB 1: SNIPER COCKPIT (Execution Cockpit + 4-Stage Profit Ladder + Risk Gates) */}
            {(rightRailTab === 'SNIPER_MICRO' || mobileWorkspaceTab === 'SNIPER_MICRO') &&
              rightRailTab === 'SNIPER_MICRO' && (
                <div className="space-y-2.5 min-w-0 max-w-full">
                  {/* Execution Cockpit Card */}
                  <div className="rounded-xl bg-[#060B14]/90 border border-cyan-500/25 p-3 space-y-2.5 min-w-0 max-w-full">
                    <div className="flex flex-wrap items-center justify-between gap-1.5 min-w-0">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="w-2 h-2 rounded-full bg-[#22D3EE] animate-pulse shrink-0" />
                        <span
                          className="text-xs font-extrabold uppercase tracking-wider text-white truncate"
                          title="Perpetuals Execution Control"
                        >
                          Perpetuals Execution Control
                        </span>
                      </div>
                      <span
                        className={`px-2 py-0.5 rounded text-[10px] font-bold font-mono-numbers max-w-full truncate ${
                          activeTrade
                            ? getSideColorClasses(activeTradeSide || signalDirection).badge
                            : currentSignal?.signal === 'LONG' || currentSignal?.signal === 'SHORT'
                            ? getSideColorClasses(currentSignal.signal).badge
                            : getSideColorClasses('NEUTRAL').badge
                        }`}
                      >
                        {activeTrade
                          ? `${tradingMode === 'LIVE' ? 'LIVE' : 'PAPER'} · ${
                              activeTradeSide || signalDirection
                            } ACTIVE`
                          : tradingMode === 'LIVE'
                          ? `${signalDirection} · ARMED`
                          : currentSignal?.signal && currentSignal.signal !== 'WAIT'
                          ? `${currentSignal.signal} READY`
                          : 'STANDBY SCAN'}
                      </span>
                    </div>

                    {/* 3 Strategy Pills ($50 Target | $25 Target | $15 Target) + [Auto-Regime: ON / OFF] */}
                    <div className="rounded-lg bg-slate-950/90 border border-slate-800/90 p-2 space-y-1.5">
                      <div className="flex flex-wrap items-center justify-between gap-1">
                        <div className="flex items-center gap-1 flex-wrap">
                          <button
                            type="button"
                            onClick={() => handleSelectStrategyMode('UNIFIED_MTF_PULLBACK')}
                            className={`px-2 py-0.5 rounded text-[10px] font-bold border transition cursor-pointer ${
                              isMtf50Mode
                                ? 'bg-cyan-600 text-white border-cyan-400 shadow-[0_0_8px_rgba(6,182,212,0.35)]'
                                : 'bg-slate-900 border-slate-700 text-slate-400 hover:text-white'
                            }`}
                            title="15m MTF Pullback — +$50.00 / +₹4,250 session goal, 15m EMA50 + VWAP Maker pullback, 10x Isolated"
                          >
                            $50 Target
                          </button>
                          <button
                            type="button"
                            onClick={() => handleSelectStrategyMode('CAMARILLA_SNAPBACK_25')}
                            className={`px-2 py-0.5 rounded text-[10px] font-bold border transition cursor-pointer ${
                              isCamarilla25Mode
                                ? 'bg-violet-600 text-white border-violet-400 shadow-[0_0_8px_rgba(139,92,246,0.35)]'
                                : 'bg-slate-900 border-slate-700 text-slate-400 hover:text-white'
                            }`}
                            title="Camarilla Snapback — +$25.00 / +₹2,125 session goal, L3/L4/PDL & H3/H4/PDH/Virgin CPR fade with 5m RSI <= 32 / >= 68, 0.5x ATR SL, TP1 VWAP/EMA21, TP2 Pivot P, 15x Isolated"
                          >
                            $25 Target
                          </button>
                          <button
                            type="button"
                            onClick={() => handleSelectStrategyMode('EMA_9_21_MOMENTUM_5M')}
                            className={`px-2 py-0.5 rounded text-[10px] font-bold border transition cursor-pointer ${
                              isEma921Mode
                                ? 'bg-amber-600 text-white border-amber-400 shadow-[0_0_8px_rgba(245,158,11,0.35)]'
                                : 'bg-slate-900 border-slate-700 text-slate-400 hover:text-white'
                            }`}
                            title="5m EMA 9/21 Cross — +$15.00 / +₹1,275 session goal, closed 5m EMA 9/21 cross + ADX >= 20 + 1.3x volume, 25x Isolated"
                          >
                            $15 Target
                          </button>
                        </div>

                        <button
                          type="button"
                          onClick={handleToggleAutoRegime}
                          className={`px-2 py-0.5 rounded text-[10px] font-bold border inline-flex items-center gap-1 transition cursor-pointer ${
                            autoRegimeEnabled
                              ? 'bg-emerald-950/90 border-emerald-500/80 text-emerald-300 shadow-[0_0_8px_rgba(16,185,129,0.25)]'
                              : 'bg-slate-900 border-slate-700 text-slate-400 hover:text-white'
                          }`}
                          title="Automatic Market-Direction Router (Auto-selects $50 Target, $25 Target, or $15 Target on 5m close when no position is open)"
                        >
                          <Compass className={`w-2.5 h-2.5 ${autoRegimeEnabled ? 'text-emerald-400' : 'text-slate-400'}`} />
                          <span>Auto-Regime: {autoRegimeEnabled ? 'ON' : 'OFF'}</span>
                        </button>
                      </div>

                      <div className="flex items-center justify-between gap-1.5 text-[9.5px] font-mono-numbers pt-0.5">
                        <span
                          className={`font-bold truncate ${
                            autoRegimeEnabled
                              ? isCamarilla25Mode
                                ? 'text-violet-300'
                                : isEma921Mode
                                ? 'text-amber-300'
                                : 'text-cyan-300'
                              : 'text-slate-300'
                          }`}
                        >
                          {autoRegimeEnabled
                            ? (currentSignal?.autoRoutedBadge ||
                                (isCamarilla25Mode
                                  ? 'AUTO-ROUTED: $25 TARGET · RANGE/WIDE CPR'
                                  : isEma921Mode
                                  ? 'AUTO-ROUTED: $15 TARGET · NARROW CPR BREAKOUT'
                                  : 'AUTO-ROUTED: $50 TARGET · STRONG TREND'))
                            : `MANUAL: ${
                                isCamarilla25Mode
                                  ? '$25 Target · Camarilla Snapback'
                                  : isEma921Mode
                                  ? '$15 Target · 5m EMA 9/21 Cross'
                                  : '$50 Target · 15m MTF Pullback'
                              }`}
                        </span>
                        <span className={`shrink-0 tabular-nums ${isFixedLotsActive && !hasOpenSelectedLeg ? 'text-amber-300 font-bold' : 'text-emerald-300 font-semibold'}`}>
                          {hasOpenSelectedLeg
                            ? 'LOCKED MID-TRADE'
                            : isFixedLotsActive
                            ? `FIXED: ${syncedFixedContracts} cts (${computePairCoinQty(syncedFixedContracts, canonicalSelectedPair).toFixed(4).replace(/\.?0+$/, '')} ${selectedPairSpec.baseAsset})`
                            : `AUTO RISK-MARGIN: ${terminalSizedPlan.effectiveContracts} cts (${terminalSizedPlan.coinQty} ${selectedPairSpec.baseAsset} · ${terminalSizedPlan.marginUtilPct.toFixed(0)}% Margin)`}
                        </span>
                      </div>

                      {/* Compact 3-Bar AI Strategy Suitability Strip */}
                      {(() => {
                        const s50 = currentSignal?.strategySuitabilityScores?.mtf50Score ?? (!isEma921Mode && !isCamarilla25Mode ? 84 : 46);
                        const s25 = currentSignal?.strategySuitabilityScores?.camarilla25Score ?? (isCamarilla25Mode ? 81 : 42);
                        const s15 = currentSignal?.strategySuitabilityScores?.ema15Score ?? (isEma921Mode ? 82 : 61);
                        return (
                          <div className="pt-1 border-t border-slate-800/70 space-y-1 font-mono-numbers">
                            <div className="flex items-center justify-between text-[9px]">
                              <span className="text-slate-400 font-bold uppercase">AI Suitability:</span>
                              <span className="text-slate-200 font-bold tabular-nums">
                                $50 MTF: <strong className="text-cyan-300">{s50}%</strong> · $25 Cam: <strong className="text-violet-300">{s25}%</strong> · $15 EMA: <strong className="text-amber-300">{s15}%</strong>
                              </span>
                            </div>
                            <div className="grid grid-cols-3 gap-1">
                              <div className="h-1 w-full rounded-full bg-slate-800 overflow-hidden">
                                <div className="h-full bg-cyan-400" style={{ width: `${Math.min(100, Math.max(8, s50))}%` }} />
                              </div>
                              <div className="h-1 w-full rounded-full bg-slate-800 overflow-hidden">
                                <div className="h-full bg-violet-400" style={{ width: `${Math.min(100, Math.max(8, s25))}%` }} />
                              </div>
                              <div className="h-1 w-full rounded-full bg-slate-800 overflow-hidden">
                                <div className="h-full bg-amber-400" style={{ width: `${Math.min(100, Math.max(8, s15))}%` }} />
                              </div>
                            </div>
                          </div>
                        );
                      })()}
                    </div>

                    {/* Asset & Direction Controls */}
                    <div className="grid grid-cols-2 gap-1.5 text-[11px] font-mono-numbers">
                      <div className="bg-slate-900/90 border border-slate-800 rounded-lg px-2.5 py-1.5 flex items-center justify-between">
                        <span className="text-slate-400">Pair</span>
                        <select
                          aria-label="Select Sniper Pair"
                          value={selectedSymbol}
                          onChange={(e) => setSelectedSymbol(e.target.value)}
                          className="bg-transparent text-cyan-300 font-bold focus:outline-none cursor-pointer"
                        >
                          {['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'XRPUSDT', 'DOGEUSDT', 'AVAXUSDT', 'PAXGUSDT'].map((sym) => {
                            const pairKey = normalizePairKey(sym);
                            const armed = Boolean(autoPilotByPair[pairKey]);
                            return (
                              <option key={sym} value={sym} className="bg-[#060B14] text-white">
                                {armed ? `● ${pairKey} [AUTO]` : pairKey}
                              </option>
                            );
                          })}
                        </select>
                      </div>

                      <div className="bg-slate-900/90 border border-slate-800 rounded-lg px-2.5 py-1.5 flex items-center justify-between">
                        <span className="text-slate-400">Goal / Lev</span>
                        <span className="text-emerald-300 font-bold">
                          {isEma921Mode ? '+$15 · 25x' : isCamarilla25Mode ? '+$25 · 15x' : '+$50 · 10x'}
                        </span>
                      </div>
                    </div>

                    {/* Entry / Stop-Loss / TP1 Strip */}
                    <div className="grid grid-cols-3 gap-1.5 text-[11px] font-mono-numbers">
                      <div className="bg-slate-950/90 border border-slate-800/90 rounded-lg p-2">
                        <div className="text-[9px] uppercase text-slate-400">Entry Price</div>
                        <div className="text-xs font-bold text-white mt-0.5">
                          {effectiveEntry > 0 ? `$${formatPairPrice(effectiveEntry, canonicalSelectedPair)}` : '---'}
                        </div>
                      </div>
                      <div className="bg-rose-950/30 border border-rose-500/40 rounded-lg p-2">
                        <div className="text-[9px] uppercase text-rose-300 truncate">
                          {lockedLadderSlForSelected
                            ? `LOCKED SL · ${globalRatchetStage}`
                            : isCamarilla25Mode
                            ? 'SL (0.5x ATR5m)'
                            : isBtcSelected
                            ? 'SL (>=0.85% + $50)'
                            : 'SL (>=0.85%)'}
                        </div>
                        <div className="text-xs font-bold text-rose-300 mt-0.5">
                          {syncedDisplayStopLoss > 0 ? `$${formatPairPrice(syncedDisplayStopLoss, canonicalSelectedPair)}` : '---'}
                        </div>
                      </div>
                      <div className="bg-emerald-950/30 border border-emerald-500/40 rounded-lg p-2">
                        <div className="text-[9px] uppercase text-emerald-300">
                          TP1 (50% Target)
                        </div>
                        <div className="text-xs font-bold text-emerald-300 mt-0.5">
                          {effectiveTp1 > 0 ? `$${formatPairPrice(effectiveTp1, canonicalSelectedPair)}` : '---'}
                        </div>
                      </div>
                    </div>

                    {/* Primary Execution & Auto-Pilot Buttons */}
                    <div className="grid grid-cols-2 gap-2 pt-0.5">
                      {!isHydrated ? (
                        <div className="h-9 px-3 rounded-lg text-[11px] font-extrabold uppercase tracking-wider inline-flex items-center justify-center gap-1.5 border border-slate-800 bg-slate-900/60 text-slate-400 animate-pulse select-none">
                          <RefreshCw className="w-3.5 h-3.5 animate-spin text-cyan-400" />
                          <span>SYNCING...</span>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => {
                            void toggleAutoPilotForPair(selectedSymbol, !isAutoPilotArmed);
                          }}
                          className={`h-9 px-3 rounded-lg text-[11px] font-extrabold uppercase tracking-wider inline-flex items-center justify-center gap-1.5 border transition cursor-pointer ${
                            isAutoPilotArmed
                              ? 'bg-emerald-500/20 border-emerald-400 text-emerald-200 shadow-[0_0_14px_rgba(16,185,129,0.3)]'
                              : 'bg-slate-900 hover:bg-slate-800 border-slate-700 text-slate-200'
                          }`}
                          title={`Toggle independent 24/7 Auto-Pilot for ${canonicalSelectedPair} only`}
                        >
                          <Zap className="w-3.5 h-3.5 text-[#22D3EE]" />
                          <span>{isAutoPilotArmed ? `ARMED · ${canonicalSelectedPair}` : `ARM AUTO (${canonicalSelectedPair})`}</span>
                        </button>
                      )}

                      {activeTrade ? (
                        <button
                          type="button"
                          onClick={() => sniperEngine?.closeActiveTrade?.('Manual Pro-Desk Close')}
                          className="h-9 px-3 rounded-lg text-[11px] font-extrabold uppercase tracking-wider inline-flex items-center justify-center gap-1.5 bg-rose-500/25 hover:bg-rose-500/35 border border-rose-400 text-rose-200 transition cursor-pointer"
                        >
                          <XCircle className="w-3.5 h-3.5" />
                          <span>Close Sniper</span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled={Boolean(sniperEngine?.isExecuting)}
                          onClick={() => sniperEngine?.executeSniperTrade?.()}
                          className={`h-9 px-3 rounded-lg text-[11px] font-extrabold uppercase tracking-wider inline-flex items-center justify-center gap-1.5 transition cursor-pointer ${getSideColorClasses(signalDirection).solidButton}`}
                        >
                          <Crosshair className="w-3.5 h-3.5" />
                          <span>
                            {sniperEngine?.isExecuting
                              ? 'Routing...'
                              : `Fire ${isEma921Mode ? '$15' : isCamarilla25Mode ? '$25' : '$50'} ${signalDirection}`}
                          </span>
                        </button>
                      )}
                    </div>
                    {isAutoPilotArmed && sniperEngine?.autoPilotSubStatus && (
                      <div
                        className={`px-2.5 py-1 rounded-lg text-[10px] font-mono font-bold border text-center tracking-wide ${
                          sniperEngine.autoPilotSubStatus === 'ARMED · MANAGING OPEN LEG'
                            ? 'bg-cyan-950/70 border-cyan-500/50 text-cyan-300'
                            : sniperEngine.autoPilotSubStatus === 'ARMED · WAITING FOR GATE 7/7'
                            ? 'bg-amber-950/60 border-amber-500/50 text-amber-300'
                            : 'bg-emerald-950/60 border-emerald-500/50 text-emerald-300'
                        }`}
                      >
                        {sniperEngine.autoPilotSubStatus}
                      </div>
                    )}
                  </div>

                  {/* PERPETUAL DRAWDOWN RESCUE CARD (-0.50R Trigger · Single-Adjustment Lock) */}
                  {rescueRec && rescueRec.shouldSurface && (
                    <div
                      data-testid="perpetual-drawdown-rescue-card"
                      className={`rounded-xl p-3 space-y-2.5 border shadow-[0_0_24px_rgba(245,158,11,0.14)] min-w-0 max-w-full ${
                        rescueRec.isLocked
                          ? 'bg-[#09111E] border-cyan-500/50'
                          : 'bg-gradient-to-b from-amber-950/55 via-[#09101D] to-[#060B14] border-amber-400/70'
                      }`}
                    >
                      {/* Card Header */}
                      <div className="flex flex-wrap items-center justify-between gap-1.5 min-w-0">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <ShieldAlert
                            className={`w-4 h-4 shrink-0 ${
                              rescueRec.isLocked ? 'text-cyan-400' : 'text-amber-400 animate-pulse'
                            }`}
                          />
                          <span
                            className="text-[11px] font-extrabold uppercase tracking-wider text-white truncate"
                            title="Perpetual Drawdown Rescue"
                          >
                            Perpetual Drawdown Rescue
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5 shrink-0 font-mono-numbers">
                          <button
                            type="button"
                            onClick={() => sniperEngine?.setIsAutoRescueEnabled?.(!isAutoRescueEnabled)}
                            className={`px-1.5 py-0.5 rounded text-[9.5px] font-bold border transition cursor-pointer ${
                              isAutoRescueEnabled
                                ? 'bg-amber-500/25 border-amber-400 text-amber-200'
                                : 'bg-slate-900 border-slate-700 text-slate-400 hover:text-white'
                            }`}
                            title="Toggle automated rescue execution on trigger"
                          >
                            {isAutoRescueEnabled ? 'AUTO ON' : 'AUTO OFF'}
                          </button>
                          <span
                            className={`px-1.5 py-0.5 rounded text-[10px] font-extrabold border ${
                              rescueRec.isLocked
                                ? 'bg-cyan-500/20 border-cyan-400/60 text-cyan-200'
                                : 'bg-rose-500/25 border-rose-400/70 text-rose-200'
                            }`}
                          >
                            {rescueRec.rMultiple.toFixed(2)}R
                          </span>
                        </div>
                      </div>

                      {/* Adjusted Break-Even & Safety Guard Strip */}
                      <div className="grid grid-cols-3 gap-1.5 text-[10.5px] font-mono-numbers">
                        <div className="rounded-lg bg-slate-950/90 border border-slate-800 px-2 py-1.5">
                          <div className="text-[9px] uppercase text-slate-400">Entry · {rescueRec.deltaSymbol}</div>
                          <div className="font-bold text-slate-200 mt-0.5">
                            ${rescueRec.entryPrice.toLocaleString(undefined, { maximumFractionDigits: 2 })}
                          </div>
                        </div>
                        <div className="rounded-lg bg-amber-950/40 border border-amber-400/50 px-2 py-1.5">
                          <div className="text-[9px] uppercase text-amber-300">Adjusted Break-Even</div>
                          <div className="font-extrabold text-amber-200 mt-0.5">
                            ${rescueRec.adjustedBreakEvenPrice.toLocaleString(undefined, { maximumFractionDigits: 2 })}
                          </div>
                        </div>
                        <div className="rounded-lg bg-slate-950/90 border border-slate-800 px-2 py-1.5">
                          <div className="text-[9px] uppercase text-slate-400">Adjustment Lock</div>
                          <div
                            className={`font-extrabold mt-0.5 inline-flex items-center gap-1 ${
                              rescueRec.isLocked ? 'text-cyan-300' : 'text-emerald-300'
                            }`}
                          >
                            <Lock className="w-3 h-3 shrink-0" />
                            <span>{rescueRec.adjustmentCount}/1 USED</span>
                          </div>
                        </div>
                      </div>

                      {/* Anti-Martingale & Risk Envelope Telemetry Line */}
                      {(() => {
                        const rescuePnlDual = deriveDualCurrencyPnl(
                          Number(rescueRec.unrealizedPnlUsd) || 0,
                          liveUsdInrRate || 85
                        );
                        return (
                          <div className="flex flex-wrap items-center justify-between gap-1.5 px-2 py-1 rounded-md bg-slate-950/80 border border-slate-800/90 text-[10px] font-mono-numbers text-slate-300 min-w-0">
                            <span>
                              uPnL:{' '}
                              <strong className={getPnlColorClass(rescuePnlDual.rawPnlUsd)}>
                                {rescuePnlDual.usdText}
                              </strong>{' '}
                              <span className={getPnlColorClass(rescuePnlDual.rawPnlUsd)}>
                                ({rescuePnlDual.inrText})
                              </span>
                            </span>
                            <span className="text-cyan-300 font-semibold">
                              &lt;=2% Eq Risk · 1:1 ({rescueRec.contracts}x)
                            </span>
                          </div>
                        );
                      })()}

                      {rescueRec.isLocked && rescueRec.executedRecord ? (
                        <div className="rounded-lg bg-cyan-950/35 border border-cyan-500/40 p-2.5 text-[11px] space-y-1 min-w-0 max-w-full">
                          <div className="flex flex-wrap items-center justify-between gap-1.5 font-bold text-cyan-200">
                            <span>Single-Adjustment Lock Active (1/1)</span>
                            <span className="font-mono-numbers text-[10px] text-cyan-300">
                              {rescueRec.executedRecord.action.replace(/_/g, ' ')}
                            </span>
                          </div>
                          <p className="text-[10.5px] text-slate-300 leading-snug break-words">
                            Adjusted BE locked at{' '}
                            <span className="font-mono-numbers font-bold text-amber-200">
                              ${rescueRec.executedRecord.adjustedBreakEvenPrice.toLocaleString()}
                            </span>
                            {rescueRec.executedRecord.details?.reAnchorPrice
                              ? ` · 50% Re-Anchor Limit @ $${Number(rescueRec.executedRecord.details.reAnchorPrice).toLocaleString()} (${rescueRec.executedRecord.details.reAnchorZoneLabel})`
                              : rescueRec.executedRecord.details?.optionSymbol
                              ? ` · 1:1 Short ${rescueRec.executedRecord.details.optionSymbol} (+$${Number(rescueRec.executedRecord.details.optionCreditUsd || 0).toFixed(2)})`
                              : rescueRec.executedRecord.details?.flipDirection
                              ? ` · Reversed ${rescueRec.executedRecord.details.flipDirection} @ $${Number(rescueRec.executedRecord.details.flipEntryPrice || 0).toLocaleString()}`
                              : ''}
                            . Blind averaging down disabled.
                          </p>
                        </div>
                      ) : (
                        <div className="space-y-1.5 min-w-0">
                          {/* Action 1: [50% De-Risk & Re-Anchor] */}
                          <button
                            type="button"
                            disabled={isExecutingRescue || !rescueRec.projectedDeRiskReAnchor.enabled}
                            onClick={() => sniperEngine?.executePerpetualRescueAction?.('DE_RISK_REANCHOR')}
                            className={`w-full min-w-0 text-left rounded-lg p-2 border transition ${
                              rescueRec.projectedDeRiskReAnchor.enabled && !isExecutingRescue
                                ? 'bg-amber-500/15 hover:bg-amber-500/25 border-amber-400/60 text-white cursor-pointer'
                                : 'bg-slate-900/70 border-slate-800 text-slate-400 cursor-not-allowed opacity-75'
                            }`}
                          >
                            <div className="flex flex-wrap items-center justify-between gap-1.5 min-w-0">
                              <span className="text-[11px] font-extrabold text-amber-200">
                                1. [50% De-Risk &amp; Re-Anchor]
                              </span>
                              <span
                                className={`text-[9.5px] font-mono-numbers font-bold px-1.5 py-0.5 rounded shrink-0 ${
                                  rescueRec.projectedDeRiskReAnchor.trend4hValid
                                    ? 'bg-emerald-500/20 text-emerald-300'
                                    : 'bg-rose-500/20 text-rose-300'
                                }`}
                              >
                                {rescueRec.projectedDeRiskReAnchor.trend4hValid ? '4h VALID' : '4h INVALID'}
                              </span>
                            </div>
                            <div className="mt-1 flex flex-wrap items-center justify-between gap-1 text-[10px] font-mono-numbers text-slate-300 min-w-0">
                              <span className="break-words min-w-0">
                                Close {rescueRec.projectedDeRiskReAnchor.closeContracts}x (RO) · Limit{' '}
                                {rescueRec.projectedDeRiskReAnchor.reAnchorZoneLabel} @ $
                                {rescueRec.projectedDeRiskReAnchor.reAnchorPrice.toLocaleString()}
                              </span>
                              <span className="text-amber-200 font-bold shrink-0">
                                BE ${rescueRec.projectedDeRiskReAnchor.projectedAdjustedBe.toLocaleString()}
                              </span>
                            </div>
                          </button>

                          {/* Action 2: [Options Hedge Overlay (1:1)] */}
                          <button
                            type="button"
                            disabled={isExecutingRescue || !rescueRec.projectedOptionsHedge.enabled}
                            onClick={() => sniperEngine?.executePerpetualRescueAction?.('OPTIONS_HEDGE_OVERLAY')}
                            className={`w-full min-w-0 text-left rounded-lg p-2 border transition ${
                              rescueRec.projectedOptionsHedge.enabled && !isExecutingRescue
                                ? 'bg-violet-500/15 hover:bg-violet-500/25 border-violet-400/60 text-white cursor-pointer'
                                : 'bg-slate-900/70 border-slate-800 text-slate-400 cursor-not-allowed opacity-75'
                            }`}
                          >
                            <div className="flex flex-wrap items-center justify-between gap-1.5 min-w-0">
                              <span className="text-[11px] font-extrabold text-violet-200">
                                2. [Options Hedge Overlay (1:1)]
                              </span>
                              <span className="text-[9.5px] font-mono-numbers font-bold px-1.5 py-0.5 rounded bg-violet-500/25 text-violet-200 shrink-0">
                                1:1 · {rescueRec.projectedOptionsHedge.matchedContracts}x SHORT{' '}
                                {rescueRec.projectedOptionsHedge.optionType}
                              </span>
                            </div>
                            <div className="mt-1 flex items-center justify-between gap-2 text-[10px] font-mono-numbers text-slate-300 min-w-0">
                              <span
                                className="truncate min-w-0"
                                title={
                                  rescueRec.projectedOptionsHedge.optionQuote?.symbol ||
                                  `Same-Day ${rescueRec.projectedOptionsHedge.optionType}`
                                }
                              >
                                {rescueRec.projectedOptionsHedge.optionQuote?.symbol ||
                                  `Same-Day ${rescueRec.projectedOptionsHedge.optionType}`}{' '}
                                (Credit +$
                                {(
                                  rescueRec.projectedOptionsHedge.optionQuote?.estimatedPremiumCreditUsd ??
                                  rescueRec.projectedOptionsHedge.beImprovementUsdPerCoin *
                                    rescueRec.projectedOptionsHedge.matchedCoinSize
                                ).toFixed(2)}
                                )
                              </span>
                              <span className="text-emerald-300 font-bold shrink-0">
                                BE ${rescueRec.projectedOptionsHedge.projectedAdjustedBe.toLocaleString()}
                              </span>
                            </div>
                          </button>

                          {/* Action 3: [Trend-Flip Reverse] */}
                          <button
                            type="button"
                            disabled={isExecutingRescue || !rescueRec.projectedTrendFlip.enabled}
                            onClick={() => sniperEngine?.executePerpetualRescueAction?.('TREND_FLIP_REVERSE')}
                            className={`w-full min-w-0 text-left rounded-lg p-2 border transition ${
                              rescueRec.projectedTrendFlip.enabled && !isExecutingRescue
                                ? 'bg-rose-500/20 hover:bg-rose-500/30 border-rose-400/70 text-white cursor-pointer'
                                : 'bg-slate-900/70 border-slate-800 text-slate-400 cursor-not-allowed opacity-75'
                            }`}
                          >
                            <div className="flex flex-wrap items-center justify-between gap-1.5 min-w-0">
                              <span className="text-[11px] font-extrabold text-rose-200 inline-flex items-center gap-1">
                                <RefreshCw className="w-3 h-3 shrink-0" />
                                <span>3. [Trend-Flip Reverse]</span>
                              </span>
                              <span
                                className={`text-[9.5px] font-mono-numbers font-bold px-1.5 py-0.5 rounded shrink-0 ${
                                  rescueRec.projectedTrendFlip.enabled
                                    ? 'bg-emerald-500/20 text-emerald-300'
                                    : 'bg-slate-800 text-slate-300'
                                }`}
                              >
                                AI {rescueRec.projectedTrendFlip.aiMatrixPct}% ·{' '}
                                {rescueRec.projectedTrendFlip.candleClosedBeyondOpposite
                                  ? `5m ${rescueRec.projectedTrendFlip.oppositeLevelLabel} OK`
                                  : `WAIT ${rescueRec.projectedTrendFlip.oppositeLevelLabel}`}
                              </span>
                            </div>
                            <div className="mt-1 flex items-center justify-between gap-2 text-[10px] font-mono-numbers text-slate-300 min-w-0">
                              <span className="truncate min-w-0" title={rescueRec.projectedTrendFlip.reason}>
                                {rescueRec.projectedTrendFlip.reason}
                              </span>
                              <span className="text-rose-200 font-bold shrink-0">
                                -&gt; {rescueRec.projectedTrendFlip.newDirection}
                              </span>
                            </div>
                          </button>

                          <div className="text-[9.5px] text-slate-400 flex flex-wrap items-center justify-between gap-1 pt-0.5 px-0.5">
                            <span>Anti-Martingale: Blind mid-candle adds blocked</span>
                            <span className="font-mono-numbers shrink-0">
                              {tradingMode === 'LIVE' ? 'TG Alert: Armed' : 'TG: LIVE-Only'}
                            </span>
                          </div>
                        </div>
                      )}
                    </div>
                  )}

                  {/* 4-Stage Profit Ladder */}
                  <ProfitLadder
                    side={
                      activeTrade
                        ? activeTrade.signal === 'SHORT'
                          ? 'SHORT'
                          : 'LONG'
                        : matchedOpenPerpForSelected?.side === 'SHORT'
                        ? 'SHORT'
                        : signalDirection === 'SHORT'
                        ? 'SHORT'
                        : 'LONG'
                    }
                    entryPrice={effectiveEntry}
                    markPrice={liveMarkPrice}
                    stopLoss={activeTrade?.initialStopLoss || effectiveStopLoss}
                    activeStopLoss={syncedDisplayStopLoss}
                    size={
                      activeTrade?.lotSize ||
                      computePairCoinQty(activeLadderContracts, canonicalSelectedPair)
                    }
                    contracts={activeLadderContracts}
                    strategyType={
                      isEma921Mode
                        ? 'PERP_MICRO_15'
                        : isCamarilla25Mode
                        ? 'PERP_CAMARILLA_25'
                        : 'PERP_STANDARD_50'
                    }
                    symbol={canonicalSelectedPair}
                    activePositionSymbol={activeTrade?.symbol || matchedOpenPerpForSelected?.symbol}
                    isTradeActive={hasOpenSelectedLeg}
                    unrealizedPnlUsd={hasOpenSelectedLeg ? activeSniperUpnl : undefined}
                    hitFlags={[
                      Boolean(activeTrade?.tp1Hit),
                      Boolean(activeTrade?.tp2Hit),
                      Boolean(activeTrade?.tp3Hit),
                      Boolean(activeTrade?.tp4Hit),
                    ]}
                    usdInrRate={liveUsdInrRate}
                    currencyPrefix={currencyPrefix}
                    ema9_5m={currentSignal?.ema921Cross?.ema9_5m || currentSignal?.ema9}
                    ema21_5m={currentSignal?.ema921Cross?.ema21_5m || currentSignal?.ema21}
                    atr5m={currentSignal?.camarilla?.atr5m}
                    earlyBeArmed={Boolean(activeTrade?.earlyBeArmed || activeTrade?.beArmed)}
                    compact
                  />

                  {/* Institutional 7-Gate Risk & Anti-Chase Verification Matrix */}
                  <div className="rounded-xl bg-[#060B14]/90 border border-slate-800/90 p-3 space-y-2 min-w-0 max-w-full">
                    <div className="flex flex-wrap items-center justify-between gap-1.5 min-w-0">
                      <span className="text-[11px] font-extrabold uppercase tracking-wider text-slate-200 inline-flex items-center gap-1.5 min-w-0 truncate">
                        <ShieldCheck className="w-3.5 h-3.5 text-[#22D3EE] shrink-0" />
                        <span className="truncate" title="Risk Gates & Anti-Chase Guard">
                          Risk Gates &amp; Anti-Chase Guard
                        </span>
                      </span>
                      <span className="text-[10px] font-mono-numbers text-cyan-300 font-bold shrink-0">
                        {riskGates.filter((g) => g.passed).length}/{riskGates.length} PASSED
                      </span>
                    </div>

                    <div className="space-y-1.5 min-w-0">
                      {riskGates.map((gate) => (
                        <div
                          key={gate.id}
                          className={`px-2.5 py-1.5 rounded-lg border flex items-center justify-between gap-2 text-[11px] font-mono-numbers min-w-0 ${
                            gate.passed
                              ? 'bg-emerald-950/25 border-emerald-500/30 text-emerald-200'
                              : 'bg-rose-950/30 border-rose-500/40 text-rose-200'
                          }`}
                        >
                          <div className="flex items-center gap-1.5 min-w-0">
                            {gate.passed ? (
                              <CheckCircle2 className="w-3.5 h-3.5 text-[#10B981] shrink-0" />
                            ) : (
                              <AlertTriangle className="w-3.5 h-3.5 text-[#F43F5E] shrink-0" />
                            )}
                            <span
                              className="truncate font-sans font-semibold text-slate-200"
                              title={gate.label}
                            >
                              {gate.label}
                            </span>
                          </div>
                          <span
                            className="text-[10px] shrink-0 max-w-[46%] truncate font-bold"
                            title={gate.detail}
                          >
                            {gate.detail}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              )}

            {/* TAB 2: OPTIONS LAB (Multi-Leg Matrix + Payoff) */}
            {rightRailTab === 'OPTIONS_LAB' && (
              <div className="min-w-0">
                <OptionsStrategyEngine
                  markets={markets}
                  tradingMode={tradingMode}
                  selectedSymbol={selectedSymbol}
                  onSelectSymbol={setSelectedSymbol}
                  onSendNotification={onSendNotification}
                  currencyPrefix={currencyPrefix}
                  exchangeRate={exchangeRate}
                  aiAnalysis={aiAnalysis}
                  onRefreshAiAnalysis={onRefreshAiAnalysis}
                  isAiLoading={isAiLoading}
                  isLiveApiAuthenticated={isLiveApiAuthenticated}
                  onOpenSettings={onOpenSettings}
                  sniperSignal={currentSignal}
                  correlatedSignal={correlatedSignal}
                  onPlaySound={onPlaySound}
                />
              </div>
            )}

            {/* TAB 3: MANUAL ORDER PAD */}
            {rightRailTab === 'MANUAL_ORDER' && (
              <div className="min-w-0">
                <OrderForm
                  selectedSymbol={selectedSymbol}
                  setSelectedSymbol={setSelectedSymbol}
                  markets={markets}
                  availableBalance={portfolio.availableBalance}
                  availableMargin={portfolio.availableMargin ?? portfolio.availableBalance}
                  portfolio={portfolio}
                  tradingMode={tradingMode}
                  onExecuteOrder={onExecuteOrder}
                  prefillAiSetup={prefillAiSetup}
                  onClearPrefill={onClearPrefill}
                  currencyPrefix={currencyPrefix}
                  exchangeRate={exchangeRate}
                  isLiveApiAuthenticated={isLiveApiAuthenticated}
                  isCheckingAuth={isCheckingAuth}
                  hasServerCredentials={serverHasCredentials}
                  onOpenSettings={onOpenSettings}
                />
              </div>
            )}
          </div>
        </div>
      </div>

      {/* =====================================================================
          ZONE 3: DOCKED BOTTOM LIVE POSITIONS & TELEMETRY DRAWER
          (h-[240px] collapsible on Desktop, accessible on Mobile)
          ===================================================================== */}
      <div
        className={`prodesk-drawer rounded-xl flex flex-col shrink-0 transition-all duration-200 overflow-hidden min-w-0 max-w-full ${
          isDrawerCollapsed ? 'h-auto min-h-10' : 'h-[260px] lg:h-[240px]'
        } ${mobileWorkspaceTab === 'POSITIONS_DRAWER' ? 'flex h-[420px]' : 'flex'}`}
      >
        {/* Docked Bottom Drawer Header Bar */}
        <div className="min-h-10 h-auto py-1.5 px-3 border-b border-cyan-500/20 flex flex-wrap items-center justify-between gap-1.5 shrink-0 min-w-0 max-w-full bg-[#060B14]/95">
          {/* Left: 4 Telemetry Drawer Tabs */}
          <div className="flex flex-wrap items-center gap-1 min-w-0">
            <button
              type="button"
              onClick={() => {
                setBottomDrawerTab('LIVE_POSITIONS');
                setIsDrawerCollapsed(false);
              }}
              className={`px-2.5 py-1 rounded-lg text-[11px] font-bold inline-flex items-center gap-1.5 transition cursor-pointer whitespace-nowrap ${
                bottomDrawerTab === 'LIVE_POSITIONS' && !isDrawerCollapsed
                  ? 'bg-cyan-500/20 border border-cyan-400/60 text-cyan-200'
                  : 'text-slate-400 hover:text-white border border-transparent'
              }`}
            >
              <Activity className="w-3.5 h-3.5 text-[#22D3EE]" />
              <span>Live Positions &amp; Legs</span>
              <span className="px-1.5 py-0.2 rounded-full bg-slate-900 border border-slate-700 text-[10px] font-mono-numbers text-cyan-300">
                {positions.length}
              </span>
            </button>

            <button
              type="button"
              onClick={() => {
                setBottomDrawerTab('SNIPER_AUDIT_LOG');
                setIsDrawerCollapsed(false);
              }}
              className={`px-2.5 py-1 rounded-lg text-[11px] font-bold inline-flex items-center gap-1.5 transition cursor-pointer whitespace-nowrap ${
                bottomDrawerTab === 'SNIPER_AUDIT_LOG' && !isDrawerCollapsed
                  ? 'bg-cyan-500/20 border border-cyan-400/60 text-cyan-200'
                  : 'text-slate-400 hover:text-white border border-transparent'
              }`}
            >
              <Terminal className="w-3.5 h-3.5 text-[#10B981]" />
              <span>Sniper Audit Log</span>
              <span className="px-1.5 py-0.2 rounded-full bg-slate-900 border border-slate-700 text-[10px] font-mono-numbers text-slate-300">
                {tradeLogs.length}
              </span>
            </button>

            <button
              type="button"
              onClick={() => {
                setBottomDrawerTab('TRADE_HISTORY');
                setIsDrawerCollapsed(false);
                void loadDeltaTradeHistory();
              }}
              className={`px-2.5 py-1 rounded-lg text-[11px] font-bold inline-flex items-center gap-1.5 transition cursor-pointer whitespace-nowrap ${
                bottomDrawerTab === 'TRADE_HISTORY' && !isDrawerCollapsed
                  ? 'bg-cyan-500/20 border border-cyan-400/60 text-cyan-200'
                  : 'text-slate-400 hover:text-white border border-transparent'
              }`}
            >
              <History className="w-3.5 h-3.5 text-cyan-400" />
              <span>Trade History</span>
              <span className="px-1.5 py-0.2 rounded-full bg-slate-900 border border-slate-700 text-[10px] font-mono-numbers text-slate-300">
                {mergedTradeHistory.length}
              </span>
            </button>
          </div>

          {/* Right: Delta Exchange India Synced Total UPNL + [Close All Positions] + Collapse Toggle */}
          <div className="flex flex-wrap items-center gap-1.5 shrink-0 max-w-full font-mono-numbers">
            <div
              className={`px-2.5 py-1 rounded-lg border text-[11px] font-extrabold inline-flex items-center gap-1.5 tabular-nums whitespace-nowrap ${totalUpnlDual.surfaceClass}`}
            >
              <span className="text-slate-400 font-semibold uppercase text-[10px]">Total UPNL:</span>
              <span className={totalUpnlDual.colorClass}>{totalUpnlDual.inrText}</span>
              <span className={`text-[10px] opacity-85 ${totalUpnlDual.colorClass}`}>
                ({totalUpnlDual.usdText})
              </span>
            </div>

            <button
              type="button"
              disabled={positions.length === 0}
              onClick={onCloseAllPositions}
              className="btn-delta-sm btn-danger uppercase tracking-wider font-extrabold"
              title="Market Close All Open Positions on Delta Exchange India"
            >
              <ShieldAlert className="w-3 h-3" />
              <span>Close All Positions</span>
            </button>

            <button
              type="button"
              onClick={() => setIsDrawerCollapsed((prev) => !prev)}
              className="p-1 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-300 cursor-pointer"
              title={isDrawerCollapsed ? 'Expand Telemetry Drawer' : 'Collapse Telemetry Drawer'}
            >
              {isDrawerCollapsed ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
            </button>
          </div>
        </div>

        {/* Docked Bottom Drawer Body */}
        {!isDrawerCollapsed && (
          <div className="flex-1 min-h-0 overflow-y-auto p-2.5">
            {/* 1. LIVE POSITIONS & LEGS TAB */}
            {bottomDrawerTab === 'LIVE_POSITIONS' && (
              <div className="h-full">
                {positions.length === 0 ? (
                  <div className="h-full flex flex-col items-center justify-center text-center py-6 text-xs text-slate-400 font-mono-numbers">
                    <div className="text-slate-300 font-semibold">
                      Zero Open Positions on Delta Exchange India ({tradingMode} Mode)
                    </div>
                    <div className="text-[11px] text-slate-500 mt-0.5">
                      Use the right execution rail ([Sniper $15 Micro], [Options Lab], or [Manual Order]) to deploy capital.
                    </div>
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse text-[11px] font-mono-numbers">
                      <thead>
                        <tr className="border-b border-slate-800 text-[10px] uppercase text-slate-400">
                          <th className="py-1.5 px-2">Contract</th>
                          <th className="py-1.5 px-2">Side / Lev</th>
                          <th className="py-1.5 px-2">Size</th>
                          <th className="py-1.5 px-2">Entry</th>
                          <th className="py-1.5 px-2">Live Mark</th>
                          <th className="py-1.5 px-2">SL / TP</th>
                          <th className="py-1.5 px-2">Synced UPNL (INR / USD)</th>
                          <th className="py-1.5 px-2 text-right">Actions</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800/60">
                        {positions.map((pos) => {
                          const pnlUsd = Number(pos.unrealisedPnl ?? pos.unrealized_pnl ?? 0) || 0;
                          const rowPnlDual = deriveDualCurrencyPnl(pnlUsd, liveUsdInrRate || 85);
                          const confirmedRowSl = getConfirmedStopLossForSymbol(pos.rawSymbol || pos.symbol);
                          const exchangeRowSl = Number(pos.exchangeStopLoss || 0);
                          const displayRowSl =
                            confirmedRowSl && confirmedRowSl > 0
                              ? confirmedRowSl
                              : Number.isFinite(exchangeRowSl) && exchangeRowSl > 0
                              ? exchangeRowSl
                              : Number(pos.stopLoss || 0) > 0
                              ? Number(pos.stopLoss)
                              : null;
                          const rowSymUp = String(pos.rawSymbol || pos.symbol || '').toUpperCase();
                          const isRowOption = rowSymUp.startsWith('C-') || rowSymUp.startsWith('P-');
                          const rowContracts =
                            Number(pos.contracts) > 0
                              ? Math.round(Number(pos.contracts))
                              : Math.max(1, Math.round(Math.abs(Number(pos.size || 0)) / 0.001));
                          const rowStrategyLevels = !isRowOption
                            ? computeStrategyTargetLadderLevels({
                                side: pos.side === 'SHORT' ? 'SHORT' : 'LONG',
                                entryPrice: Number(pos.entryPrice || 0),
                                contracts: rowContracts,
                                strategyType: activeLadderStrategyType,
                                usdInrRate: liveUsdInrRate,
                              })
                            : null;
                          const displayRowTp = !isRowOption && rowStrategyLevels
                            ? rowStrategyLevels.tp3
                            : Number(pos.takeProfit || 0) > 0
                            ? Number(pos.takeProfit)
                            : null;
                          return (
                            <tr key={pos.id} className="hover:bg-slate-900/50 transition">
                              <td
                                className="py-1.5 px-2 font-bold text-white max-w-[180px] truncate"
                                title={pos.rawSymbol || pos.symbol}
                              >
                                {pos.rawSymbol || pos.symbol}
                              </td>
                              <td className="py-1.5 px-2">
                                <span
                                  className={`px-1.5 py-0.5 rounded text-[10px] font-extrabold ${getSideColorClasses(pos.side).badge}`}
                                >
                                  {pos.side} · {pos.leverage}x
                                </span>
                              </td>
                              <td className="py-1.5 px-2 text-slate-200">
                                {pos.contracts ? `${pos.contracts} cts` : pos.size}
                              </td>
                              <td className="py-1.5 px-2 text-slate-300">
                                ${Number(pos.entryPrice).toLocaleString(undefined, { maximumFractionDigits: 2 })}
                              </td>
                              <td className="py-1.5 px-2 text-cyan-300 font-semibold">
                                ${Number(pos.markPrice).toLocaleString(undefined, { maximumFractionDigits: 2 })}
                              </td>
                              <td className="py-1.5 px-2 text-[10px]">
                                <span className="text-rose-300">
                                  {displayRowSl ? `$${Number(displayRowSl).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : '—'}
                                </span>
                                <span className="text-slate-600 mx-1">/</span>
                                <span className="text-emerald-300">
                                  {displayRowTp ? `$${Number(displayRowTp).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : '—'}
                                </span>
                              </td>
                              <td
                                className={`py-1.5 px-2 font-extrabold tabular-nums whitespace-nowrap ${getPnlColorClass(pnlUsd)}`}
                              >
                                {rowPnlDual.inrText}{' '}
                                <span className="text-[10px] opacity-80">
                                  ({rowPnlDual.usdText})
                                </span>
                              </td>
                              <td className="py-1.5 px-2 text-right space-x-1.5">
                                <button
                                  type="button"
                                  onClick={() => onAutoHedge(pos.symbol)}
                                  className="px-2 py-0.5 rounded bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-500/40 text-cyan-200 text-[10px] font-bold cursor-pointer"
                                >
                                  Hedge
                                </button>
                                <button
                                  type="button"
                                  onClick={() => onClosePosition(pos.id || pos.symbol)}
                                  className="px-2 py-0.5 rounded bg-rose-500/20 hover:bg-rose-500/30 border border-rose-500/40 text-rose-200 text-[10px] font-bold cursor-pointer"
                                >
                                  Close
                                </button>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}

            {/* 2. SNIPER AUDIT LOG TAB */}
            {bottomDrawerTab === 'SNIPER_AUDIT_LOG' && (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between pb-1 border-b border-slate-800/80">
                  <span className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold">
                    Real-Time Camarilla Sniper &amp; Auto-Pilot Execution Stream
                  </span>
                  {sniperEngine?.clearTradeLogs && tradeLogs.length > 0 && (
                    <button
                      type="button"
                      onClick={() => sniperEngine.clearTradeLogs()}
                      className="text-[10px] text-slate-400 hover:text-rose-300 inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Trash2 className="w-3 h-3" />
                      <span>Clear Logs</span>
                    </button>
                  )}
                </div>

                {tradeLogs.length === 0 ? (
                  <div className="py-6 text-center text-xs text-slate-500 font-mono-numbers">
                    No Sniper telemetry logs recorded in this session yet.
                  </div>
                ) : (
                  <div className="space-y-1 font-mono-numbers text-[11px]">
                    {tradeLogs.slice(0, 40).map((log: any, idx: number) => (
                      <div
                        key={log.id || `${log.timestamp}-${idx}`}
                        className="px-2.5 py-1 rounded-lg bg-slate-900/70 border border-slate-800/80 flex items-center justify-between gap-2"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="text-[10px] text-slate-500 shrink-0">
                            {new Date(log.timestamp || Date.now()).toLocaleTimeString()}
                          </span>
                          <span
                            className={`px-1.5 py-0.2 rounded text-[9.5px] font-bold uppercase shrink-0 ${
                              log.type === 'EXECUTION' || log.type === 'PROFIT'
                                ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                                : log.type === 'STOP_LOSS' || log.type === 'RISK_BLOCK'
                                ? 'bg-rose-500/20 text-rose-300 border border-rose-500/40'
                                : 'bg-cyan-500/15 text-cyan-300 border border-cyan-500/30'
                            }`}
                          >
                            {log.type || 'INFO'}
                          </span>
                          <span
                            className="text-slate-200 truncate"
                            title={
                              log.message ||
                              (log.title ? `${log.title}${log.description ? ` — ${log.description}` : ''}` : log.description)
                            }
                          >
                            {log.message || (log.title ? `${log.title}${log.description ? ` — ${log.description}` : ''}` : log.description)}
                          </span>
                        </div>
                        {log.symbol && (
                          <span className="text-[10px] text-cyan-300 font-bold shrink-0">{log.symbol}</span>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* 3. TRADE HISTORY TAB */}
            {bottomDrawerTab === 'TRADE_HISTORY' && (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between pb-1 border-b border-slate-800/80">
                  <span className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold">
                    {tradingMode === 'LIVE'
                      ? 'Delta Exchange India Executed Fills & Closed Orders (/v2/fills + /v2/orders/history)'
                      : 'Paper Simulation Closed Trades'}
                  </span>
                  {tradingMode === 'LIVE' && (
                    <button
                      type="button"
                      onClick={() => void loadDeltaTradeHistory()}
                      disabled={isLoadingTradeHistory}
                      className="text-[10px] text-cyan-300 hover:text-cyan-200 inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                    >
                      <RefreshCw className={`w-3 h-3 ${isLoadingTradeHistory ? 'animate-spin' : ''}`} />
                      <span>{isLoadingTradeHistory ? 'Syncing...' : 'Refresh Fills'}</span>
                    </button>
                  )}
                </div>

                {mergedTradeHistory.length === 0 ? (
                  <div className="py-6 text-center text-xs text-slate-500 font-mono-numbers">
                    {isLoadingTradeHistory
                      ? 'Syncing executed fills from Delta Exchange India...'
                      : 'No closed trades or executed fills found.'}
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse text-[11px] font-mono-numbers">
                      <thead>
                        <tr className="border-b border-slate-800 text-[10px] uppercase text-slate-400">
                          <th className="py-1.5 px-2">Time (IST)</th>
                          <th className="py-1.5 px-2">Contract</th>
                          <th className="py-1.5 px-2">Side</th>
                          <th className="py-1.5 px-2">Size</th>
                          <th className="py-1.5 px-2">Fill / Exit Price</th>
                          <th className="py-1.5 px-2">Fees</th>
                          <th className="py-1.5 px-2">Realized PnL</th>
                          <th className="py-1.5 px-2">Status</th>
                          <th className="py-1.5 px-2">Order ID / Reason</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800/60">
                        {mergedTradeHistory.slice(0, 50).map((t) => {
                          const pnlUsd = Number(t.realisedPnl) || 0;
                          const feeUsd = Math.abs(Number(t.commission) || 0);
                          const fillPx = Number(t.exitPrice || t.entryPrice || 0);
                          const entryPx = Number(t.entryPrice || fillPx);
                          const hasExitTransition = entryPx > 0 && fillPx > 0 && Math.abs(entryPx - fillPx) > 1e-8;
                          const statusBadge = resolveTradeOutcomeStatusBadge({
                            ...t,
                            isClosingFill: t.isClosingFill ?? (hasExitTransition || Math.abs(pnlUsd) > 1e-8),
                          });
                          const displayPnlUsd =
                            statusBadge.isOpeningFill
                              ? 0
                              : t.source === 'DELTA_FILL' && feeUsd > 0
                              ? pnlUsd - feeUsd
                              : pnlUsd;
                          const inrPnl = displayPnlUsd * liveUsdInrRate;
                          return (
                            <tr key={t.id} className="hover:bg-slate-900/50">
                              <td className="py-1.5 px-2 text-slate-400 whitespace-nowrap tabular-nums">
                                {formatIstDateTime(t.closedAt || t.openedAt)}
                              </td>
                              <td className="py-1.5 px-2 font-bold text-white whitespace-nowrap">{t.symbol}</td>
                              <td className="py-1.5 px-2">
                                <span
                                  className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${getSideColorClasses(t.side).badge}`}
                                >
                                  {t.side}
                                </span>
                              </td>
                              <td className="py-1.5 px-2 text-slate-200 tabular-nums">
                                {Number(t.size || 0)}
                              </td>
                              <td className="py-1.5 px-2 text-slate-300 tabular-nums whitespace-nowrap">
                                {hasExitTransition
                                  ? `$${entryPx.toFixed(2)} -> $${fillPx.toFixed(2)}`
                                  : `$${fillPx.toFixed(2)}`}
                              </td>
                              <td className="py-1.5 px-2 text-amber-300/90 tabular-nums whitespace-nowrap">
                                ${feeUsd.toFixed(4)}
                              </td>
                              <td
                                className={`py-1.5 px-2 font-extrabold whitespace-nowrap tabular-nums ${
                                  statusBadge.isOpeningFill
                                    ? 'text-slate-500'
                                    : getValueSentimentClass(displayPnlUsd)
                                }`}
                              >
                                {statusBadge.isOpeningFill ? (
                                  '—'
                                ) : (
                                  <>
                                    {inrPnl > 0 ? '+₹' : inrPnl < 0 ? '-₹' : '₹'}
                                    {Math.abs(inrPnl).toFixed(2)} ({displayPnlUsd > 0 ? '+$' : displayPnlUsd < 0 ? '-$' : '$'}
                                    {Math.abs(displayPnlUsd).toFixed(2)})
                                  </>
                                )}
                              </td>
                              <td className="py-1.5 px-2 whitespace-nowrap">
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
                              <td
                                className="py-1.5 px-2 text-slate-400 truncate max-w-[220px]"
                                title={t.orderId ? `Order #${t.orderId} · ${t.reason}` : t.reason}
                              >
                                {t.orderId ? `#${t.orderId} · ` : ''}
                                {t.reason}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};

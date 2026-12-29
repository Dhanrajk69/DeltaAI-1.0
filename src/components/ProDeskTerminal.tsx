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
  SniperStrategyMode,
} from '../types';
import { InteractiveChart } from './InteractiveChart';
import { WsConnectionStatus } from '../hooks/useDeltaWebSocket';
import { ProfitLadder } from './ProfitLadder';
import { SniperModeBar } from './SniperInstitutionalPanels';
import { TrendStrengthMeter } from './TrendStrengthMeter';
import { ConvictionTrendSparkline } from './ConvictionTrendSparkline';
import { PositionDurationCounter } from './PositionDurationCounter';
import { GradeAAlertMenu } from './GradeAAlertMenu';
import { useVoiceAlerts } from '../hooks/useVoiceAlerts';
import { announceVoiceActivated } from '../utils/voiceAlert';
import {
  computeStrategyTargetLadderLevels,
  resolveStrategyTargetUsd,
} from '../utils/profitLadder';
import {
  computeAllStrategiesAdaptiveSizing,
} from '../utils/smartTargetValidator';
import { evaluateMarketRegime } from '../utils/regimeGates';
import {
  getStrategyContextProfile,
  normalizeStrategyContextId,
  MICRO_15_RISK_RULES,
  evaluateStrictMicro15EmaCross,
  resolveEffectiveDailyRiskCap,
} from '../utils/strategyContext';
import {
  formatUnifiedRiskCapLabels,
  evaluateUnifiedGates,
  resolveUnifiedMicroGate01Direction,
} from '../utils/unifiedConfluence';
import { buildGateEngineVerdict, parseAuditLogDisplayParts } from '../utils/executionPipeline';
import { evaluateDailyRiskLockout } from '../utils/dailyRiskLockout';
import { DailyLockoutGuardBar } from './DailyLockoutGuardBar';
import { detectFairValueGaps } from '../utils/fvgDetector';
import { OptionsStrategyEngine } from './OptionsStrategyEngine';
import { ExecutionStatusDashboard } from './ExecutionStatusDashboard';
import { PerPairStatusMatrix } from './PerPairStatusMatrix';
import { TradeAuditTimelinePanel } from './TradeAuditTimelinePanel';
import { useMarketDataReliability } from '../hooks/useMarketDataReliability';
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
import { buildLiveSetupState, resolveCprRouteTier } from '../utils/liveSetupState';
import { getMarketTicker, resolveLiveUsdInrRate } from '../utils/marketUtils';
import { resolvePerpSymbolFromPosition, toAppCanonicalSymbol } from '../utils/pairSpecs';
import { resolvePositionCloseKey } from '../utils/positionMatcher';
import {
  reconcileTradeHistoryWithPositions,
  normalizeSymbolForReconciliation,
} from '../utils/tradeHistoryReconciler';
import {
  formatIstDateTime,
  getValueSentimentClass,
  getPnlSentiment,
  getPnlColorClass,
  deriveDualCurrencyPnl,
  resolveTradeOutcomeStatusBadge,
} from '../utils/formatters.ts';
import { fetchDeltaTradeHistory, fetchModeTrades, getStoredDeltaCredentials, closeDeltaOptionsBasket } from '../services/deltaExchangeService';
import { filterTradesByMode, filterAuditLogsByMode } from '../utils/modeIsolation';
import {
  readClearedAtWatermark,
  writeClearedAtWatermark,
  resetPaperDailyGuardLocalStorage,
} from '../utils/modeStorage';
import { computeRangeThetaOptionsRecommendation } from '../utils/optionsExpiryUtils';
import {
  groupLiveOpenPositions,
  DisplayPositionItem,
  OpenOptionStrategyGroup,
} from '../utils/optionsStrategyGrouper';
import {
  deriveLiveExecutionReadiness,
  summarizeSkipReasons,
} from '../utils/skipReasonDiagnostics';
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
  RefreshCw,
  Compass,
  Cpu,
  Sparkles,
  Gauge,
  Clock,
  TrendingUp,
  TrendingDown,
  Minus,
  Plus,
  Volume2,
  VolumeX,
  Filter,
  X,
  ChevronRight,
} from 'lucide-react';
import { authFetch } from '../services/firebaseClient';

export type RightExecutionRailTab = 'SNIPER_MICRO' | 'OPTIONS_LAB' | 'MANUAL_ORDER';
export type BottomDrawerTab = 'LIVE_POSITIONS' | 'PAIR_MATRIX' | 'EXECUTION_INTEGRITY' | 'SNIPER_AUDIT_LOG' | 'TRADE_HISTORY';
export type MobileWorkspaceTab =
  | 'CHARTS'
  | 'SNIPER_MICRO'
  | 'LADDER'
  | 'GATES'
  | 'OPTIONS_LAB'
  | 'MANUAL_ORDER'
  | 'POSITIONS_DRAWER';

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
  wsLatency?: number;
  lastTickTimestamp?: number;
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
  onClosePosition: (symbol: string, reason?: string, overrides?: { symbol?: string }) => Promise<void> | void;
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
  onOpenBacktest?: () => void;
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
  wsLatency = 0,
  lastTickTimestamp = 0,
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
  onOpenBacktest,
}) => {
  const {
    correlatedSignal,
    directionalBias,
    directionalSide,
    signedDirectionalScore,
    maSlopeData,
    syncLevelToExecutionPad,
  } = useAiMatrixCorrelation();
  const { voiceEnabled, setVoiceEnabled } = useVoiceAlerts();
  const {
    capitalAllocationMode,
    allocationMode: globalAllocationMode,
    lotSizeByPair,
    maxRiskPerTradePct,
    setCapitalAllocationMode,
    setPairFixedContracts,
    getPairFixedContracts,
    setMaxRiskPerTradePct,
    setGlobalLeverage,
    resolveEffectiveContractsForPair,
    riskSettings,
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
    autoPilotArmBlockReason,
    clearAutoPilotArmBlockReason,
    engineRearmState,
    autoHedgeTriggerR,
    entryOrderType,
    setEntryOrderType,
    postSlCooldownByPair,
    serverGateEvaluation,
    serverAutoDiagnostic,
    serverPairDiagnostics,
    serverAutoAuditLogs,
    serverTradingMode,
    routeToOptionsLab,
  } = useGlobalTrading();
  const [cooldownClockMs, setCooldownClockMs] = useState<number>(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setCooldownClockMs(Date.now()), 15_000);
    return () => clearInterval(timer);
  }, []);
  const {
    isHydrated,
    autoHedgeShieldArmed,
    toggleAuto,
    sniperStrategyMode: ctrlSniperStrategyMode,
    setSniperStrategyMode: setCtrlSniperStrategyMode,
    strategyTargets,
    setStrategyTargets,
    autoRegimeEnabled: ctrlAutoRegimeEnabled,
    setAutoRegimeEnabled: setCtrlAutoRegimeEnabled,
    autoRegimeLastRoutedReason,
    auditLog: serverControlAuditLog,
    consecutiveSlCount,
    dailyLosses: serverDailyLosses,
    threeSlLocked,
    killSwitchActive_paper,
    killSwitchActive_live,
    reconcileWithExchange,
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
  const [auditLogFilter, setAuditLogFilter] = useState<'ALL' | 'EXECUTIONS_FILLS' | 'BLOCKS_ALERTS'>('ALL');
  const [auditPairScope, setAuditPairScope] = useState<'ACTIVE_PAIR' | 'ALL'>('ACTIVE_PAIR');
  const [auditSourceView, setAuditSourceView] = useState<'LIVE_STREAM' | 'UNIFIED_TIMELINE' | 'SIGNAL_LEDGER'>('LIVE_STREAM');

  useEffect(() => {
    const onOpenIntegrity = () => {
      setBottomDrawerTab('EXECUTION_INTEGRITY');
      setIsDrawerCollapsed(false);
    };
    const onOpenUnifiedAudit = () => {
      setBottomDrawerTab('SNIPER_AUDIT_LOG');
      setAuditSourceView('UNIFIED_TIMELINE');
      setIsDrawerCollapsed(false);
    };
    window.addEventListener('delta-open-execution-integrity', onOpenIntegrity);
    window.addEventListener('delta-open-unified-audit', onOpenUnifiedAudit);
    return () => {
      window.removeEventListener('delta-open-execution-integrity', onOpenIntegrity);
      window.removeEventListener('delta-open-unified-audit', onOpenUnifiedAudit);
    };
  }, []);
  const [signalLedgerEntries, setSignalLedgerEntries] = useState<any[]>([]);
  const [signalLedgerLoading, setSignalLedgerLoading] = useState<boolean>(false);
  const [riskGatesViewMode, setRiskGatesViewMode] = useState<'COMPACT' | 'DETAILED'>('COMPACT');
  const [lockoutOverrideActive, setLockoutOverrideActive] = useState<boolean>(false);
  const [isManualOrderSubmitting, setIsManualOrderSubmitting] = useState<'LONG' | 'SHORT' | null>(null);
  const [stagedPreviewSide, setStagedPreviewSide] = useState<'LONG' | 'SHORT' | null>(null);
  const [expandedStrategyGroups, setExpandedStrategyGroups] = useState<Record<string, boolean>>({});
  const [closingStrategyGroupKey, setClosingStrategyGroupKey] = useState<string | null>(null);

  const toggleStrategyGroup = useCallback((groupKey: string) => {
    setExpandedStrategyGroups((prev) => ({
      ...prev,
      [groupKey]: !prev[groupKey],
    }));
  }, []);

  const displayPositionItems = useMemo(() => {
    return groupLiveOpenPositions(positions);
  }, [positions]);

  const handleCloseEntireStrategy = useCallback(
    async (groupKey: string, strategyName: string, legs: Position[]) => {
      setClosingStrategyGroupKey(groupKey);
      try {
        if (tradingMode === 'LIVE') {
          const creds = getStoredDeltaCredentials();
          const res = await closeDeltaOptionsBasket(
            {
              strategyName,
              strategyGroupId: groupKey,
              reason: `Manual Close All Legs (${strategyName})`,
              mode: 'LIVE',
              forceManual: true,
              legs: legs.map((l) => ({
                symbol: l.rawSymbol || l.symbol,
                action: l.side === 'LONG' ? 'SELL' : 'BUY',
                contracts: Math.max(1, Math.round(Number(l.contracts || 1))),
              })),
            },
            creds
          );
          if (!res.ok) {
            await Promise.allSettled(legs.map((l) => onClosePosition(resolvePositionCloseKey(l))));
          }
        } else {
          await Promise.allSettled(legs.map((l) => onClosePosition(resolvePositionCloseKey(l))));
        }
      } catch (err) {
        console.warn('Failed to close option strategy legs:', err);
        await Promise.allSettled(legs.map((l) => onClosePosition(resolvePositionCloseKey(l))));
      } finally {
        setClosingStrategyGroupKey(null);
      }
    },
    [tradingMode, onClosePosition]
  );

  const [closingRowKeys, setClosingRowKeys] = useState<Record<string, boolean>>({});
  const handleCloseSingleRow = useCallback(
    async (posObj: any) => {
      const closeKey = resolvePositionCloseKey(posObj);
      if (!closeKey || closingRowKeys[closeKey]) return;
      setClosingRowKeys((prev) => ({ ...prev, [closeKey]: true }));
      try {
        await onClosePosition(closeKey, undefined, { symbol: posObj?.rawSymbol || posObj?.symbol });
      } catch (err: any) {
        const msg = `[${tradingMode}] Failed to close ${posObj?.rawSymbol || posObj?.symbol || closeKey}: ${err?.message || 'Unexpected error'}`;
        if (typeof window !== 'undefined') {
          window.dispatchEvent(
            new CustomEvent('delta:audit-log', {
              detail: {
                type: 'ERROR',
                category: 'CLOSE_FAILED',
                title: 'CLOSE POSITION FAILED',
                message: msg,
              },
            })
          );
        }
      } finally {
        setClosingRowKeys((prev) => {
          const next = { ...prev };
          delete next[closeKey];
          return next;
        });
      }
    },
    [closingRowKeys, onClosePosition, tradingMode]
  );

  // Direct mode-partitioned Trade History sync (PAPER -> /api/trades?mode=PAPER, LIVE -> /api/delta/trade-history?mode=LIVE)
  const [syncedTradeHistory, setSyncedTradeHistory] = useState<ClosedTrade[]>([]);
  const [isLoadingTradeHistory, setIsLoadingTradeHistory] = useState<boolean>(false);
  const tradeHistoryInFlightRef = useRef<boolean>(false);
  const tradeHistoryReqIdRef = useRef<number>(0);

  const loadDeltaTradeHistory = useCallback(async () => {
    const reqMode = tradingMode;
    const reqId = ++tradeHistoryReqIdRef.current;
    tradeHistoryInFlightRef.current = true;
    setIsLoadingTradeHistory(true);
    try {
      if (reqMode === 'PAPER') {
        const res = await fetchModeTrades('PAPER');
        if (reqId !== tradeHistoryReqIdRef.current) return;
        if (res.success && Array.isArray(res.tradeHistory)) {
          setSyncedTradeHistory(filterTradesByMode(res.tradeHistory as ClosedTrade[], 'PAPER'));
        }
      } else {
        const creds = getStoredDeltaCredentials();
        const res = await fetchDeltaTradeHistory(creds, 'LIVE');
        if (reqId !== tradeHistoryReqIdRef.current) return;
        if (res.success && Array.isArray(res.tradeHistory)) {
          setSyncedTradeHistory(filterTradesByMode(res.tradeHistory as ClosedTrade[], 'LIVE'));
        }
      }
    } catch {
      // Preserve last fetched trade history for same mode on transient network hiccup
    } finally {
      if (reqId === tradeHistoryReqIdRef.current) {
        tradeHistoryInFlightRef.current = false;
        setIsLoadingTradeHistory(false);
      }
    }
  }, [tradingMode]);

  // Immediately clear previous mode's cached history and invalidate in-flight requests whenever [Paper] <-> [Live] toggles
  useEffect(() => {
    tradeHistoryReqIdRef.current += 1;
    setSyncedTradeHistory([]);
    tradeHistoryInFlightRef.current = false;
    setIsLoadingTradeHistory(false);
    if (tradingMode === 'PAPER' || isLiveApiAuthenticated || serverHasCredentials) {
      void loadDeltaTradeHistory();
    }
  }, [tradingMode, isLiveApiAuthenticated, serverHasCredentials, loadDeltaTradeHistory]);

  useEffect(() => {
    if (bottomDrawerTab === 'TRADE_HISTORY' && !isDrawerCollapsed) {
      void loadDeltaTradeHistory();
    }
  }, [bottomDrawerTab, isDrawerCollapsed, tradingMode, loadDeltaTradeHistory]);

  const [tradeHistorySymbolFilter, setTradeHistorySymbolFilter] = useState<string>('ALL');
  const [tradeHistoryClearedAt, setTradeHistoryClearedAt] = useState<number>(() =>
    readClearedAtWatermark('tradeHistoryClearedAt', tradingMode)
  );
  const [confirmClearHistory, setConfirmClearHistory] = useState<boolean>(false);
  const [confirmClearAudit, setConfirmClearAudit] = useState<boolean>(false);

  useEffect(() => {
    setTradeHistorySymbolFilter('ALL');
    setTradeHistoryClearedAt(readClearedAtWatermark('tradeHistoryClearedAt', tradingMode));
    setConfirmClearHistory(false);
    setConfirmClearAudit(false);
  }, [tradingMode]);

  const fullMergedTradeHistory = useMemo<ClosedTrade[]>(() => {
    const primary = filterTradesByMode(syncedTradeHistory, tradingMode);
    const localModeHistory = filterTradesByMode(Array.isArray(history) ? history : [], tradingMode);
    const combined = [...primary, ...localModeHistory];
    const modePositions = Array.isArray(positions)
      ? positions.filter((p) => (tradingMode === 'PAPER' ? p.mode !== 'LIVE' : p.mode === 'LIVE'))
      : [];
    return filterTradesByMode(
      reconcileTradeHistoryWithPositions(combined, modePositions, {
        positionsAuthoritative: true,
      }),
      tradingMode
    );
  }, [tradingMode, syncedTradeHistory, history, positions]);

  const mergedTradeHistory = useMemo<ClosedTrade[]>(() => {
    if (!tradeHistoryClearedAt || tradeHistoryClearedAt <= 0) return fullMergedTradeHistory;
    return fullMergedTradeHistory.filter((row) => {
      const closedMs = Number(row.closedAt ?? (row.created_at ? Date.parse(row.created_at) : 0) ?? 0);
      return closedMs > tradeHistoryClearedAt;
    });
  }, [fullMergedTradeHistory, tradeHistoryClearedAt]);

  const hiddenTradeHistoryCount = Math.max(0, fullMergedTradeHistory.length - mergedTradeHistory.length);

  const handleConfirmClearTradeHistory = useCallback(() => {
    const nowMs = Date.now();
    writeClearedAtWatermark('tradeHistoryClearedAt', tradingMode, nowMs);
    setTradeHistoryClearedAt(nowMs);
    setTradeHistorySymbolFilter('ALL');
    setConfirmClearHistory(false);
    // PAPER mode only: reset authoritative server & local Paper Daily Guard via persistent watermark (Live untouched)
    if (tradingMode === 'PAPER') {
      resetPaperDailyGuardLocalStorage(undefined, { dailyGuardResetAt: nowMs });
      void authFetch('/api/paper/daily-guard/reset', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
        body: JSON.stringify({ mode: 'PAPER', resetAt: nowMs }),
      })
        .then((r) => (r.ok ? r.json() : null))
        .then((data) => {
          if (data?.success && data?.dailyGuard) {
            resetPaperDailyGuardLocalStorage(undefined, {
              dailyGuardResetAt: data.dailyGuardResetAt,
              dailyGuard: data.dailyGuard,
            });
            void sniperEngine?.refreshPaperDailyGuard?.(data.dailyGuard);
          } else {
            void sniperEngine?.refreshPaperDailyGuard?.();
          }
        })
        .catch(() => {});
    }
  }, [tradingMode, sniperEngine]);

  const handleRestoreTradeHistory = useCallback(() => {
    writeClearedAtWatermark('tradeHistoryClearedAt', tradingMode, null);
    setTradeHistoryClearedAt(0);
    setConfirmClearHistory(false);
    void loadDeltaTradeHistory();
  }, [tradingMode, loadDeltaTradeHistory]);

  const tradeHistorySymbolOptions = useMemo(() => {
    const counts = new Map<string, number>();
    for (const row of mergedTradeHistory) {
      const norm = normalizeSymbolForReconciliation(row.symbol);
      if (!norm) continue;
      counts.set(norm, (counts.get(norm) || 0) + 1);
    }
    const activeChartNorm = normalizeSymbolForReconciliation(selectedSymbol);
    if (activeChartNorm && !counts.has(activeChartNorm)) {
      counts.set(activeChartNorm, 0);
    }
    return Array.from(counts.entries())
      .sort(([aSym, aCount], [bSym, bCount]) => {
        if ((aCount > 0) !== (bCount > 0)) return aCount > 0 ? -1 : 1;
        return aSym.localeCompare(bSym);
      })
      .map(([symbol, count]) => ({
        symbol,
        count,
        isActiveChart: symbol === activeChartNorm,
      }));
  }, [mergedTradeHistory, selectedSymbol]);

  const filteredTradeHistory = useMemo<ClosedTrade[]>(() => {
    if (tradeHistorySymbolFilter === 'ALL') return mergedTradeHistory;
    return mergedTradeHistory.filter(
      (row) => normalizeSymbolForReconciliation(row.symbol) === tradeHistorySymbolFilter
    );
  }, [mergedTradeHistory, tradeHistorySymbolFilter]);

  useEffect(() => {
    setLockoutOverrideActive(false);
  }, [tradingMode]);

  // PAPER mode uses the single authoritative Paper Daily Guard snapshot shared with Auto-Pilot;
  // LIVE mode always stays bound strictly to FULL unfiltered history and Live server counters.
  const paperAuthGuard = sniperEngine?.paperDailyGuard;
  const dailyRiskLockout = useMemo(() => {
    if (tradingMode === 'PAPER' && paperAuthGuard && paperAuthGuard.mode === 'PAPER') {
      return {
        utcDateKey: paperAuthGuard.utcDateKey || paperAuthGuard.utcDate,
        tradesToday: paperAuthGuard.tradesToday,
        maxDailyTrades: paperAuthGuard.maxDailyTrades,
        remainingTrades: paperAuthGuard.remainingTrades,
        lossesToday: paperAuthGuard.lossesToday ?? paperAuthGuard.dailyLosses ?? 0,
        dailyLosses: paperAuthGuard.dailyLosses ?? paperAuthGuard.lossesToday ?? 0,
        maxDailyLosses: paperAuthGuard.maxDailyLosses ?? paperAuthGuard.maxConsecutiveLosses,
        consecutiveLosses: paperAuthGuard.consecutiveLosses,
        maxConsecutiveLosses: paperAuthGuard.maxConsecutiveLosses,
        isDailyCapReached: paperAuthGuard.isDailyCapReached,
        isLossStreakLocked: paperAuthGuard.isLossStreakLocked,
        isLocked: paperAuthGuard.isLocked,
        lockType: paperAuthGuard.lockType,
        lockReason: paperAuthGuard.lockReason,
        todayRealisedPnl: paperAuthGuard.todayRealisedPnl,
        resetsInLabel: paperAuthGuard.resetsInLabel,
      };
    }
    return evaluateDailyRiskLockout({
      trades: tradingMode === 'PAPER' ? mergedTradeHistory : fullMergedTradeHistory,
      maxDailyTrades: Number((riskSettings as any)?.maxDailyPerpTrades ?? (riskSettings as any)?.maxTradesPerDay ?? 3),
      maxConsecutiveLosses: Number((riskSettings as any)?.maxConsecutiveLosses ?? 2),
      serverConsecutiveSlCount: tradingMode === 'LIVE' ? Number(consecutiveSlCount || 0) : 0,
      serverDailyLosses: tradingMode === 'LIVE' ? Number(serverDailyLosses ?? consecutiveSlCount ?? 0) : 0,
      serverThreeSlLocked: tradingMode === 'LIVE' ? Boolean(threeSlLocked) : false,
    });
  }, [tradingMode, paperAuthGuard, mergedTradeHistory, fullMergedTradeHistory, riskSettings, consecutiveSlCount, serverDailyLosses, threeSlLocked]);

  const isOrderEntryLocked = dailyRiskLockout.isLocked && !lockoutOverrideActive;

  // Mobile (< 1024px) stacked workspace tab + mobile Trading Intelligence accordion
  const [mobileWorkspaceTab, setMobileWorkspaceTab] = useState<MobileWorkspaceTab>('CHARTS');
  const [isMobileIntelExpanded, setIsMobileIntelExpanded] = useState<boolean>(false);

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
              ev.includes('AUTO_PILOT') ||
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
              mode: entry?.details?.mode || entry?.mode,
            };
          })
      : [];

    const autoEngineAuditEntries = Array.isArray(serverAutoAuditLogs)
      ? serverAutoAuditLogs.map((entry: any, i: number) => {
          const rawType = String(entry?.type || 'AUTO_PILOT').toUpperCase();
          const status = String(entry?.status || '').toUpperCase();
          const ts = Number(entry?.timestamp) || Date.parse(entry?.timestamp || '') || Date.now() - i * 1000;
          const mappedType =
            rawType.includes('TRADE_ENTRY') || status === 'PASSED'
              ? 'EXECUTION'
              : status === 'SKIPPED' ||
                status === 'REJECTED' ||
                rawType.includes('SKIPPED') ||
                rawType.includes('REJECT') ||
                rawType.includes('ROLLBACK') ||
                rawType.includes('BLOCK')
              ? 'RISK_BLOCK'
              : rawType;
          return {
            id: `srv-auto-${ts}-${rawType}-${i}`,
            timestamp: ts,
            type: mappedType,
            title: entry?.title || rawType.replace(/_/g, ' '),
            symbol: entry?.symbol || undefined,
            message: entry?.message || entry?.title || rawType,
            mode: entry?.mode,
          };
        })
      : [];

    const modeScopedSniper: any[] = filterAuditLogsByMode<any>(rawSniperLogs, tradingMode);
    const modeScopedServer: any[] = filterAuditLogsByMode<any>(serverEntries, tradingMode);
    const modeScopedAuto: any[] = filterAuditLogsByMode<any>(autoEngineAuditEntries, tradingMode);

    const auditClearedAt = Number(sniperEngine?.auditClearedAt || readClearedAtWatermark('sniperAuditClearedAt', tradingMode) || 0);
    const dedup = new Map<string, any>();
    for (const item of [...modeScopedAuto, ...modeScopedServer, ...modeScopedSniper] as any[]) {
      const ts = Number(item?.timestamp || 0);
      if (auditClearedAt > 0 && ts > 0 && ts <= auditClearedAt) continue;
      const k = `${item?.type || ''}:${ts}:${String(item?.message || item?.title || '').slice(0, 48)}`;
      if (!dedup.has(k)) dedup.set(k, item);
    }
    const merged = Array.from(dedup.values());
    merged.sort((a: any, b: any) => Number(b?.timestamp || 0) - Number(a?.timestamp || 0));
    return merged.slice(0, 60);
  }, [rawSniperLogs, serverControlAuditLog, serverAutoAuditLogs, tradingMode, sniperEngine?.auditClearedAt]);

  const { scopedTradeLogsCount, filteredTradeLogs, executionLogsCount, blockAlertLogsCount } = useMemo(() => {
    const isRoutineHeartbeatOrGreeks = (log: any): boolean => {
      const t = String(log?.type || '').toUpperCase();
      const text = `${log?.title || ''} ${log?.message || ''} ${log?.description || ''}`.toUpperCase();
      return (
        t === 'SCANNER_HEARTBEAT' ||
        t === 'GREEKS_ADAPT' ||
        text.includes('SCANNER_HEARTBEAT') ||
        text.includes('GREEKS_ADAPT') ||
        text.includes('24/7 AUTO-PILOT SCANNER ACTIVE')
      );
    };

    const isExecutionOrFill = (log: any): boolean => {
      if (isRoutineHeartbeatOrGreeks(log)) return false;
      const t = String(log?.type || '').toUpperCase();
      const text = `${log?.title || ''} ${log?.message || ''} ${log?.description || ''}`.toUpperCase();
      return (
        t.includes('EXECUTION') ||
        t.includes('ENTRY') ||
        t.includes('FILL') ||
        t.includes('EXIT') ||
        t.includes('PROFIT') ||
        t.includes('STOP_LOSS') ||
        t.includes('SL_RATCHET') ||
        t.includes('ROLL') ||
        t.includes('HEDGE') ||
        t.includes('IRON_CONDOR') ||
        t.includes('REVERSAL') ||
        t.includes('HOURLY_GOAL') ||
        t.includes('ORDER_AUTO_CANCELLED') ||
        text.includes('FILLED') ||
        text.includes('EXECUTED') ||
        text.includes('PASSED — FIRING') ||
        text.includes('DEPLOYED') ||
        text.includes('TAKE PROFIT') ||
        text.includes('STOP LOSS') ||
        text.includes('HEDGE FIRED')
      );
    };

    const isBlockOrAlert = (log: any): boolean => {
      if (isRoutineHeartbeatOrGreeks(log)) return false;
      const t = String(log?.type || '').toUpperCase();
      const text = `${log?.title || ''} ${log?.message || ''} ${log?.description || ''}`.toUpperCase();
      return (
        t.includes('BLOCK') ||
        t.includes('RISK') ||
        t.includes('ALERT') ||
        t.includes('WARN') ||
        t.includes('ERROR') ||
        t.includes('REJECT') ||
        t.includes('KILL') ||
        t.includes('COOLDOWN') ||
        t.includes('STOP_LOSS') ||
        t.includes('CIRCUIT') ||
        text.includes('SKIPPED') ||
        text.includes('BLOCKED') ||
        text.includes('REJECTED') ||
        text.includes('LOCKED') ||
        text.includes('KILL SWITCH') ||
        text.includes('CIRCUIT BREAKER') ||
        text.includes('COOLDOWN') ||
        text.includes('INSUFFICIENT') ||
        text.includes('VETO') ||
        text.includes('SUPPRESSED')
      );
    };

    const scopedLogs =
      auditPairScope === 'ACTIVE_PAIR'
        ? tradeLogs.filter((log: any) => {
            const rawSym = String(log?.symbol || '').trim();
            if (rawSym) return normalizePairKey(rawSym) === canonicalSelectedPair;
            const fullText = `${log?.title || ''} ${log?.message || ''} ${log?.description || ''}`;
            const bracketMatch = fullText.match(/\[([A-Z0-9_-]+)\]/);
            if (bracketMatch && bracketMatch[1]) {
              return normalizePairKey(bracketMatch[1]) === canonicalSelectedPair;
            }
            return true;
          })
        : tradeLogs;

    let execCount = 0;
    let blockCount = 0;
    for (const log of scopedLogs) {
      if (isExecutionOrFill(log)) execCount += 1;
      if (isBlockOrAlert(log)) blockCount += 1;
    }

    const filtered =
      auditLogFilter === 'EXECUTIONS_FILLS'
        ? scopedLogs.filter(isExecutionOrFill)
        : auditLogFilter === 'BLOCKS_ALERTS'
        ? scopedLogs.filter(isBlockOrAlert)
        : scopedLogs;

    return {
      scopedTradeLogsCount: scopedLogs.length,
      filteredTradeLogs: filtered,
      executionLogsCount: execCount,
      blockAlertLogsCount: blockCount,
    };
  }, [tradeLogs, auditLogFilter, auditPairScope, canonicalSelectedPair]);

  const signalLedgerReqIdRef = useRef<number>(0);

  const loadPersistedSignalLedger = useCallback(async () => {
    const reqMode = tradingMode;
    const reqId = ++signalLedgerReqIdRef.current;
    setSignalLedgerLoading(true);
    try {
      const res = await authFetch(`/api/analytics/signals?mode=${reqMode}&limit=120&_t=${Date.now()}`, {
        cache: 'no-store',
      });
      if (reqId !== signalLedgerReqIdRef.current) return;
      if (res.ok) {
        const json = await res.json();
        if (reqId !== signalLedgerReqIdRef.current) return;
        if (json?.success && Array.isArray(json.signals)) {
          setSignalLedgerEntries(
            json.signals.filter((s: any) => String(s?.mode || '').toUpperCase() === reqMode)
          );
        }
      }
    } catch {
      // Non-fatal read-only fetch
    } finally {
      if (reqId === signalLedgerReqIdRef.current) {
        setSignalLedgerLoading(false);
      }
    }
  }, [tradingMode]);

  useEffect(() => {
    signalLedgerReqIdRef.current += 1;
    setSignalLedgerEntries([]);
    setSignalLedgerLoading(false);
  }, [tradingMode]);

  useEffect(() => {
    if (bottomDrawerTab === 'SNIPER_AUDIT_LOG' && auditSourceView === 'SIGNAL_LEDGER' && !isDrawerCollapsed) {
      void loadPersistedSignalLedger();
    }
  }, [bottomDrawerTab, auditSourceView, isDrawerCollapsed, loadPersistedSignalLedger]);

  const skipReasonSummaryBuckets = useMemo(() => {
    const source = auditSourceView === 'SIGNAL_LEDGER' ? signalLedgerEntries : filteredTradeLogs;
    return summarizeSkipReasons(source).slice(0, 5);
  }, [auditSourceView, signalLedgerEntries, filteredTradeLogs]);
  const activePairDiagnostic = useMemo(() => {
    const byPair = serverPairDiagnostics?.[canonicalSelectedPair];
    if (byPair) return byPair;
    if (
      serverAutoDiagnostic &&
      (!serverAutoDiagnostic.symbol || normalizePairKey(serverAutoDiagnostic.symbol) === canonicalSelectedPair)
    ) {
      return serverAutoDiagnostic;
    }
    return null;
  }, [serverPairDiagnostics, serverAutoDiagnostic, canonicalSelectedPair]);
  const isAutoPilotArmed = Boolean(autoPilotByPair[canonicalSelectedPair]);
  const activeStrategyMode =
    sniperEngine?.sniperStrategyMode ||
    currentSignal?.sniperStrategyMode ||
    ctrlSniperStrategyMode ||
    'UNIFIED_MTF_PULLBACK';
  const isEma921Mode = activeStrategyMode === 'EMA_9_21_MOMENTUM_5M';
  const isPaSniper25Mode = activeStrategyMode === 'PA_SNIPER_25';
  const isCamarilla25Mode = !isPaSniper25Mode && activeStrategyMode === 'CAMARILLA_SNAPBACK_25';
  const isSmcFvgMode = activeStrategyMode === 'SMC_FVG_SWEEP';
  const isMtf50Mode = !isEma921Mode && !isPaSniper25Mode && !isCamarilla25Mode && !isSmcFvgMode;
  const activeStrategyTargetUsd = useMemo(
    () => resolveStrategyTargetUsd(activeStrategyMode, undefined, strategyTargets),
    [activeStrategyMode, strategyTargets]
  );
  const autoRegimeEnabled =
    sniperEngine?.autoRegimeEnabled !== undefined
      ? Boolean(sniperEngine.autoRegimeEnabled)
      : Boolean(ctrlAutoRegimeEnabled);

  const handleSelectStrategyMode = (mode: SniperStrategyMode) => {
    if (sniperEngine?.setSniperStrategyMode) {
      sniperEngine.setSniperStrategyMode(mode, { isAutoRouted: false });
    } else {
      void setCtrlSniperStrategyMode(mode, {
        autoRegimeEnabled: false,
        autoRegimeReason: `MANUAL_OVERRIDE (${mode})`,
      });
    }
  };

  const handleEnableAutoRegime = () => {
    if (sniperEngine?.setAutoRegimeEnabled) {
      void sniperEngine.setAutoRegimeEnabled(true);
    } else {
      void setCtrlAutoRegimeEnabled(true);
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

  const [watchdogTelemetry, setWatchdogTelemetry] = useState<{
    consecutiveApiErrors: number;
    avgApiLatencyMs: number;
    p95ApiLatencyMs: number;
    marketDataConnected: boolean;
    marketDataAgeMs: number;
    health: 'HEALTHY' | 'DEGRADED' | 'CRITICAL';
    engineStatus?: string;
    entriesAuthorized?: boolean;
    engineBlockReason?: string | null;
  }>({
    consecutiveApiErrors: 0,
    avgApiLatencyMs: 0,
    p95ApiLatencyMs: 0,
    marketDataConnected: true,
    marketDataAgeMs: 0,
    health: 'HEALTHY',
    entriesAuthorized: true,
    engineBlockReason: null,
  });

  useEffect(() => {
    let cancelled = false;
    const pollWatchdog = async () => {
      try {
        const res = await authFetch(`/api/reliability/status?mode=${tradingMode}&_t=${Date.now()}`, {
          cache: 'no-store',
          headers: { 'Cache-Control': 'no-store' },
        });
        if (!res.ok) return;
        const data = await res.json().catch(() => null);
        const modeWd = data?.status?.watchdogsByMode?.[tradingMode] ?? data?.status?.watchdog ?? data?.watchdog;
        const endpointSnap = data?.engineHeartbeat?.endpointHealth?.[tradingMode];
        const modeHb = data?.engineHeartbeat?.modes?.[tradingMode];
        const effectiveRestErrs =
          endpointSnap && typeof endpointSnap.maxConsecutiveFailures === 'number'
            ? endpointSnap.maxConsecutiveFailures
            : Number(modeWd?.consecutiveApiErrors || 0);
        if (!cancelled && modeWd) {
          setWatchdogTelemetry({
            consecutiveApiErrors: effectiveRestErrs,
            avgApiLatencyMs: Number(modeWd.avgApiLatencyMs || 0),
            p95ApiLatencyMs: Number(modeWd.p95ApiLatencyMs || 0),
            marketDataConnected: Boolean(modeWd.marketDataConnected ?? true),
            marketDataAgeMs: Number(modeWd.marketDataAgeMs || 0),
            health: modeWd.health || 'HEALTHY',
            engineStatus: modeHb?.engineStatus,
            entriesAuthorized:
              typeof modeHb?.entriesAuthorized === 'boolean' ? modeHb.entriesAuthorized : undefined,
            engineBlockReason:
              modeHb?.blockReason || modeHb?.lastError || data?.status?.reconciliation?.pauseReason || null,
          });
        }
      } catch {
        // Non-fatal telemetry polling
      }
    };
    void pollWatchdog();
    const timer = setInterval(pollWatchdog, 5000);
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        void pollWatchdog();
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      cancelled = true;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [tradingMode]);

  const effectiveLastTickTimestamp =
    lastTickTimestamp && lastTickTimestamp > 0
      ? lastTickTimestamp
      : Date.now() - (activeSymbolGap || 0);

  const marketDataReport = useMarketDataReliability({
    wsStatus,
    latency: Math.round(wsLatency > 0 ? wsLatency : 0),
    restLatencyMs: watchdogTelemetry.p95ApiLatencyMs || watchdogTelemetry.avgApiLatencyMs,
    consecutiveRestFailures: watchdogTelemetry.consecutiveApiErrors,
    packetGap: activeSymbolGap,
    lastTickTimestamp: effectiveLastTickTimestamp,
    markPrice: liveMarkPrice,
    candlesCount: Array.isArray(currentSignal?.candles5m) ? currentSignal.candles5m.length : 0,
    symbol: selectedSymbol,
  });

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

  const cpr5mRouteTier = useMemo(() => {
    const adx14 = Number(
      currentSignal?.adx14 ??
        currentSignal?.riskChecks?.adx15m ??
        sniperEngine?.regimeRouter?.adx ??
        0
    );
    const is15mMtfAligned = Boolean(
      currentSignal?.riskChecks?.mtf15mUptrend ||
        currentSignal?.riskChecks?.mtf15mDowntrend ||
        currentSignal?.riskChecks?.ema15mAligned
    );
    return resolveCprRouteTier(
      currentSignal?.cpr5mWidthPct ?? currentSignal?.cpr?.widthPct,
      { adx14: adx14 > 0 ? adx14 : undefined, is15mMtfAligned }
    );
  }, [
    currentSignal?.cpr5mWidthPct,
    currentSignal?.cpr?.widthPct,
    currentSignal?.adx14,
    currentSignal?.riskChecks?.adx15m,
    currentSignal?.riskChecks?.mtf15mUptrend,
    currentSignal?.riskChecks?.mtf15mDowntrend,
    currentSignal?.riskChecks?.ema15mAligned,
    sniperEngine?.regimeRouter?.adx,
  ]);
  const cpr5mWidthPct = cpr5mRouteTier.cpr5mWidthPct;
  const cpr5mRegime = `${cpr5mRouteTier.cprRegime.toUpperCase()} CPR`;
  const cpr4hWidthPct = Number(((cpr5mWidthPct || 0.14) * 2.15).toFixed(2));
  const cpr4hRegime = cpr4hWidthPct >= 0.25 ? 'WIDE CPR' : 'TREND CPR';

  // Monotonic Locked SL synchronized from Profit Ladder & GlobalTradingContext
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

  const microGate01TerminalEval = useMemo(() => {
    if (!isEma921Mode) return null;
    return resolveUnifiedMicroGate01Direction(sniperEngine?.candles5m);
  }, [isEma921Mode, sniperEngine?.candles5m]);

  const signalDirection: 'LONG' | 'SHORT' =
    activeTradeSide === 'SHORT'
      ? 'SHORT'
      : activeTradeSide === 'LONG'
      ? 'LONG'
      : isEma921Mode &&
        microGate01TerminalEval?.gate01Passed &&
        microGate01TerminalEval.direction !== 'NEUTRAL'
      ? microGate01TerminalEval.direction
      : directionalSide === 'SHORT'
      ? 'SHORT'
      : directionalSide === 'LONG'
      ? 'LONG'
      : currentSignal?.signal === 'SHORT'
      ? 'SHORT'
      : 'LONG';

  const isPriceInPairScale = (px: number): boolean => {
    if (!Number.isFinite(px) || px <= 0) return false;
    if (liveMarkPrice <= 0) return true;
    const ratio = px / liveMarkPrice;
    return ratio >= 0.4 && ratio <= 2.5;
  };

  const hasActiveExecutedPosition = Boolean(
    (activeTrade?.entryPrice && activeTrade.entryPrice > 0) ||
    (matchedOpenPerpForSelected?.entryPrice && matchedOpenPerpForSelected.entryPrice > 0)
  );
  const executedPositionEntry =
    (activeTrade?.entryPrice && activeTrade.entryPrice > 0 ? activeTrade.entryPrice : 0) ||
    (matchedOpenPerpForSelected?.entryPrice && matchedOpenPerpForSelected.entryPrice > 0
      ? matchedOpenPerpForSelected.entryPrice
      : 0);

  // Active unmitigated 5M FVG 50% CE
  const activeMatchingFvg = useMemo(() => {
    const rawCandles = sniperEngine?.candles5m || [];
    if (!Array.isArray(rawCandles) || rawCandles.length === 0) return null;
    const fvgs = detectFairValueGaps(rawCandles);
    const targetType = signalDirection === 'SHORT' ? 'BEARISH' : 'BULLISH';
    return fvgs.find((f) => f.type === targetType && f.status !== 'FULLY_MITIGATED') || null;
  }, [sniperEngine?.candles5m, signalDirection]);

  const fvgCe = Number(activeMatchingFvg?.ceMidpoint || 0);

  const terminalAvailMarginUsd =
    Number((portfolio as any)?.availableMargin || portfolio?.availableBalance || 0) ||
    (tradingMode === 'LIVE' ? 135.95 : 1000);
  const terminalTotalEquityUsd = Math.max(
    terminalAvailMarginUsd,
    Number(portfolio?.totalEquity || portfolio?.availableBalance || terminalAvailMarginUsd)
  );

  const liveSetupSideParam: 'LONG' | 'SHORT' | 'NEUTRAL' =
    activeTradeSide === 'SHORT'
      ? 'SHORT'
      : activeTradeSide === 'LONG'
      ? 'LONG'
      : isEma921Mode && microGate01TerminalEval?.gate01Passed
      ? microGate01TerminalEval.direction
      : directionalSide === 'SHORT'
      ? 'SHORT'
      : directionalSide === 'LONG'
      ? 'LONG'
      : currentSignal?.signal === 'SHORT'
      ? 'SHORT'
      : currentSignal?.signal === 'LONG'
      ? 'LONG'
      : 'NEUTRAL';

  const terminalDailyNetPnlUsd = Number(
    (portfolio as any)?.totalPortfolioRealizedPnlUsd ?? (portfolio as any)?.dailyPnl ?? 0
  );
  const dailyRiskCap = useMemo(
    () =>
      resolveEffectiveDailyRiskCap({
        dailyNetPnlUsd: terminalDailyNetPnlUsd,
        walletEquityUsd: terminalTotalEquityUsd,
        configuredMaxRiskPct: maxRiskPerTradePct,
      }),
    [terminalDailyNetPnlUsd, terminalTotalEquityUsd, maxRiskPerTradePct]
  );
  const effectiveMaxRiskPct = dailyRiskCap.effectiveMaxRiskPct;
  const riskCapLabels = useMemo(
    () => formatUnifiedRiskCapLabels(dailyRiskCap, maxRiskPerTradePct),
    [dailyRiskCap, maxRiskPerTradePct]
  );

  const terminalLiveSetup = useMemo(() => {
    return buildLiveSetupState({
      symbol: canonicalSelectedPair,
      side: liveSetupSideParam,
      directionalBias,
      markPrice: liveMarkPrice,
      activeTrade,
      currentSignal,
      candles5m: sniperEngine?.candles5m,
      fvgCe,
      atr5m: Number(currentSignal?.camarilla?.atr5m || 0),
      walletEquityUsd: terminalTotalEquityUsd,
      dailyNetPnlUsd: terminalDailyNetPnlUsd,
      configuredMaxRiskPct: maxRiskPerTradePct,
      strategyMode: activeStrategyMode,
      autoHedgeTriggerR,
      allGatesPassed: currentSignal?.allGatesPassed,
    });
  }, [
    canonicalSelectedPair,
    liveSetupSideParam,
    directionalBias,
    liveMarkPrice,
    activeTrade,
    currentSignal,
    sniperEngine?.candles5m,
    fvgCe,
    terminalTotalEquityUsd,
    terminalDailyNetPnlUsd,
    maxRiskPerTradePct,
    activeStrategyMode,
    autoHedgeTriggerR,
  ]);

  const effectiveEntry = hasActiveExecutedPosition
    ? executedPositionEntry
    : terminalLiveSetup.entryPrice;

  const effectiveStopLoss = terminalLiveSetup.stopLossPrice;

  const hasOpenSelectedLeg = Boolean(
    (activeTrade && !['STOPPED_OUT', 'COMPLETED', 'REVERSED', 'TIME_EXIT'].includes(activeTrade.tradeStatus)) ||
      matchedOpenPerpForSelected
  );

  // Auto-Regime synchronization fallback: when sniperEngine is mounted,
  // useSniperScalpingEngine is the single authoritative Auto-Regime router.
  // Only synchronize from ProDeskTerminal if sniperEngine is not attached to prevent competing effect loops.
  const lastFallbackAutoRegimeRef = useRef<string>('');
  useEffect(() => {
    if (!autoRegimeEnabled || hasOpenSelectedLeg || sniperEngine?.setSniperStrategyMode) {
      if (!autoRegimeEnabled) lastFallbackAutoRegimeRef.current = '';
      return;
    }
    const targetMode = terminalLiveSetup.recommendedStrategyMode;
    const routeSig = `${canonicalSelectedPair}:${targetMode}`;
    if (activeStrategyMode !== targetMode && lastFallbackAutoRegimeRef.current !== routeSig) {
      lastFallbackAutoRegimeRef.current = routeSig;
      const autoReason = `AUTO-REGIME: 5M ${terminalLiveSetup.cprRegime.toUpperCase()} CPR (${terminalLiveSetup.cpr5mWidthPct.toFixed(2)}%) → ${terminalLiveSetup.cprTargetRoute}`;
      void setCtrlSniperStrategyMode(targetMode, {
        autoRegimeEnabled: true,
        autoRegimeReason: autoReason,
      });
    }
  }, [
    autoRegimeEnabled,
    hasOpenSelectedLeg,
    canonicalSelectedPair,
    terminalLiveSetup.recommendedStrategyMode,
    terminalLiveSetup.cprRegime,
    terminalLiveSetup.cpr5mWidthPct,
    terminalLiveSetup.cprTargetRoute,
    activeStrategyMode,
    sniperEngine?.setSniperStrategyMode,
    setCtrlSniperStrategyMode,
  ]);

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
    : isPaSniper25Mode
    ? 'PERP_PA_SNIPER_25'
    : isCamarilla25Mode
    ? 'PERP_CAMARILLA_25'
    : activeStrategyMode === 'SMC_FVG_SWEEP'
    ? 'PERP_SMC_FVG_SWEEP'
    : 'PERP_STANDARD_50';
  const terminalSlDist =
    effectiveEntry > 0 && effectiveStopLoss > 0 && Math.abs(effectiveEntry - effectiveStopLoss) > 0
      ? Math.max(
          Math.abs(effectiveEntry - effectiveStopLoss),
          isEma921Mode ? MICRO_15_RISK_RULES.minSlAtrMult * Number(currentSignal?.camarilla?.atr5m || 0) : 0
        )
      : liveMarkPrice * 0.005;
  const terminalSizedPlan = useMemo(() => {
    const basePlan = resolveEffectiveContractsForPair({
      pair: canonicalSelectedPair,
      availableMarginUsd: terminalAvailMarginUsd,
      availableEquityUsd: terminalTotalEquityUsd,
      markPrice: liveMarkPrice,
      slDistanceUsd: terminalSlDist,
      leverage: globalLeverage,
      strategyMode: activeStrategyMode,
    });
    if (capitalAllocationMode === 'fixed_lots' || !dailyRiskCap.isRecoveryRiskLocked) {
      return basePlan;
    }
    const recoveryRiskBudgetUsd = (terminalTotalEquityUsd * effectiveMaxRiskPct) / 100;
    const riskPerContract = terminalSlDist * selectedPairSpec.contractSize;
    const recoveryContracts =
      riskPerContract > 0 ? Math.max(1, Math.floor(recoveryRiskBudgetUsd / riskPerContract)) : basePlan.effectiveContracts;
    return {
      ...basePlan,
      effectiveContracts: Math.max(1, Math.min(basePlan.effectiveContracts, recoveryContracts)),
    };
  }, [
    resolveEffectiveContractsForPair,
    canonicalSelectedPair,
    terminalAvailMarginUsd,
    terminalTotalEquityUsd,
    liveMarkPrice,
    terminalSlDist,
    globalLeverage,
    activeStrategyMode,
    capitalAllocationMode,
    dailyRiskCap.isRecoveryRiskLocked,
    effectiveMaxRiskPct,
    selectedPairSpec.contractSize,
  ]);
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
  const cockpitLimitEntryPrice = effectiveEntry;
  const cockpitStopLossPrice = syncedDisplayStopLoss;
  const cockpitInitialStopLossPrice =
    hasOpenSelectedLeg &&
    activeTrade?.initialStopLoss &&
    activeTrade.initialStopLoss > 0 &&
    cockpitLimitEntryPrice > 0 &&
    (activeTrade.signal === 'SHORT'
      ? activeTrade.initialStopLoss > cockpitLimitEntryPrice
      : activeTrade.initialStopLoss < cockpitLimitEntryPrice)
      ? roundPriceToPairTick(activeTrade.initialStopLoss, canonicalSelectedPair)
      : cockpitStopLossPrice;
  const rawExactCockpitOneR =
    cockpitLimitEntryPrice > 0 && cockpitInitialStopLossPrice > 0
      ? Math.abs(cockpitLimitEntryPrice - cockpitInitialStopLossPrice)
      : 0;
  const exactCockpitOneR = roundPriceToPairTick(
    rawExactCockpitOneR >= selectedPairSpec.tickSize
      ? rawExactCockpitOneR
      : Math.max(
          1.5 * Number(currentSignal?.camarilla?.atr5m || 0),
          cockpitLimitEntryPrice * 0.0045,
          selectedPairSpec.tickSize
        ),
    canonicalSelectedPair
  );
  const strategyLadderLevels = useMemo(
    () =>
      computeStrategyTargetLadderLevels({
        side: signalDirection,
        entryPrice: cockpitLimitEntryPrice,
        contracts: activeLadderContracts,
        symbol: canonicalSelectedPair,
        stopLoss: cockpitInitialStopLossPrice,
        slDistance: exactCockpitOneR,
        atr5m: currentSignal?.camarilla?.atr5m,
        strategyType: activeLadderStrategyType,
        usdInrRate: liveUsdInrRate,
      }),
    [
      signalDirection,
      cockpitLimitEntryPrice,
      cockpitInitialStopLossPrice,
      exactCockpitOneR,
      activeLadderContracts,
      canonicalSelectedPair,
      currentSignal?.camarilla?.atr5m,
      activeLadderStrategyType,
      liveUsdInrRate,
    ]
  );
  const effectiveTp1 = isEma921Mode ? strategyLadderLevels.tp1 : terminalLiveSetup.tp1Price;
  const effectiveTp2 = isEma921Mode ? strategyLadderLevels.tp2 : terminalLiveSetup.tp2Price;
  const effectiveTp3 = isEma921Mode ? strategyLadderLevels.tp3 : terminalLiveSetup.tp3Price;
  const effectiveTp4 = isEma921Mode ? strategyLadderLevels.tp4 : terminalLiveSetup.tp4Price;

  const modeExistingExposureUsd = useMemo(() => {
    const modePerps = (positions || []).filter(
      (p) =>
        p &&
        (tradingMode === 'PAPER' ? p.mode !== 'LIVE' : p.mode === 'LIVE') &&
        !String((p as any).rawSymbol || p.symbol || '').startsWith('C-') &&
        !String((p as any).rawSymbol || p.symbol || '').startsWith('P-') &&
        Math.abs(Number(p.size || 0)) > 0
    );
    return +modePerps
      .reduce((sum, p) => {
        const px = Number(p.markPrice || p.entryPrice || 0);
        const qty = Math.abs(Number(p.size || 0));
        return sum + (Number.isFinite(px) && Number.isFinite(qty) ? px * qty : 0);
      }, 0)
      .toFixed(2);
  }, [positions, tradingMode]);

  const modeCurrentMarginUsedUsd = useMemo(
    () => Math.max(0, Number((portfolio as any)?.marginUsed || 0)),
    [portfolio]
  );

  const adaptiveSizingAllResults = useMemo(
    () =>
      computeAllStrategiesAdaptiveSizing({
        symbol: canonicalSelectedPair,
        side: signalDirection,
        mode: tradingMode,
        entryPrice: cockpitLimitEntryPrice,
        slDistanceUsd: exactCockpitOneR,
        atr: Number(currentSignal?.camarilla?.atr5m || 0),
        leverage: globalLeverage,
        availableMarginUsd: terminalAvailMarginUsd,
        availableEquityUsd: terminalTotalEquityUsd,
        currentMarginUsedUsd: modeCurrentMarginUsedUsd,
        existingExposureUsd: modeExistingExposureUsd,
        maxRiskPerTradePct: effectiveMaxRiskPct,
        strategyTargetsConfig: strategyTargets,
        stopLoss: cockpitStopLossPrice,
        initialStopLoss: cockpitInitialStopLossPrice,
        meanReversionAnchorPrice: Number(currentSignal?.camarilla?.pivot || 0) || undefined,
        trendStrengthAdx: Number(currentSignal?.adx14 || 0) || undefined,
        fvgTargetPrice: fvgCe > 0 ? fvgCe : undefined,
        usdInrRate: liveUsdInrRate,
      }),
    [
      canonicalSelectedPair,
      signalDirection,
      tradingMode,
      cockpitLimitEntryPrice,
      exactCockpitOneR,
      currentSignal?.camarilla?.atr5m,
      currentSignal?.camarilla?.pivot,
      currentSignal?.adx14,
      globalLeverage,
      terminalAvailMarginUsd,
      terminalTotalEquityUsd,
      modeCurrentMarginUsedUsd,
      modeExistingExposureUsd,
      effectiveMaxRiskPct,
      strategyTargets,
      cockpitStopLossPrice,
      cockpitInitialStopLossPrice,
      fvgCe,
      liveUsdInrRate,
    ]
  );

  const smartTargetAllResults = useMemo(
    () => ({
      MICRO_15: adaptiveSizingAllResults.MICRO_15.targetValidation,
      SNAP_25: adaptiveSizingAllResults.SNAP_25.targetValidation,
      SWING_50: adaptiveSizingAllResults.SWING_50.targetValidation,
      SMC_FVG: adaptiveSizingAllResults.SMC_FVG.targetValidation,
    }),
    [adaptiveSizingAllResults]
  );

  const modeBarFeasibility = useMemo(
    () => ({
      EMA_9_21_MOMENTUM_5M: {
        status: smartTargetAllResults.MICRO_15.status,
        summary:
          smartTargetAllResults.MICRO_15.targetAtrRatio !== null
            ? `${smartTargetAllResults.MICRO_15.targetAtrRatio.toFixed(1)}× ATR`
            : `${smartTargetAllResults.MICRO_15.targetDistancePct.toFixed(1)}%`,
      },
      PA_SNIPER_25: {
        status: smartTargetAllResults.SNAP_25.status,
        summary:
          smartTargetAllResults.SNAP_25.targetAtrRatio !== null
            ? `${smartTargetAllResults.SNAP_25.targetAtrRatio.toFixed(1)}× ATR`
            : `${smartTargetAllResults.SNAP_25.targetDistancePct.toFixed(1)}%`,
      },
      CAMARILLA_SNAPBACK_25: {
        status: smartTargetAllResults.SNAP_25.status,
        summary:
          smartTargetAllResults.SNAP_25.targetAtrRatio !== null
            ? `${smartTargetAllResults.SNAP_25.targetAtrRatio.toFixed(1)}× ATR`
            : `${smartTargetAllResults.SNAP_25.targetDistancePct.toFixed(1)}%`,
      },
      UNIFIED_MTF_PULLBACK: {
        status: smartTargetAllResults.SWING_50.status,
        summary:
          smartTargetAllResults.SWING_50.targetAtrRatio !== null
            ? `${smartTargetAllResults.SWING_50.targetAtrRatio.toFixed(1)}× ATR`
            : `${smartTargetAllResults.SWING_50.targetDistancePct.toFixed(1)}%`,
      },
      SMC_FVG_SWEEP: {
        status: smartTargetAllResults.SMC_FVG.status,
        summary:
          smartTargetAllResults.SMC_FVG.targetAtrRatio !== null
            ? `${smartTargetAllResults.SMC_FVG.targetAtrRatio.toFixed(1)}× ATR`
            : `${smartTargetAllResults.SMC_FVG.targetDistancePct.toFixed(1)}%`,
      },
    }),
    [smartTargetAllResults]
  );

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

  const activeStrategyContextId = normalizeStrategyContextId(activeStrategyMode);
  const isMicro15Mode = activeStrategyContextId === 'EMA_9_21_MOMENTUM_5M';
  const activeStrategyContext = getStrategyContextProfile(activeStrategyContextId);

  const unifiedGatesRes = useMemo(() => {
    const rc = currentSignal?.riskChecks;
    const camSnap = currentSignal?.camarillaSnapback;
    const srvGate =
      serverGateEvaluation &&
      (!serverGateEvaluation.symbol ||
        normalizePairKey(serverGateEvaluation.symbol) === canonicalSelectedPair)
        ? serverGateEvaluation
        : null;

    const atr5mLive = Number(currentSignal?.camarilla?.atr5m || 0);
    const live5mCprWidthPct = Number(
      currentSignal?.dualCpr?.cpr5mWidthPct ??
        currentSignal?.cpr5mWidthPct ??
        (currentSignal?.camarilla?.cprWidthRatio ? currentSignal.camarilla.cprWidthRatio * 100 : 0)
    );
    const unifiedAdx = Number(
      (currentSignal as any)?.adx14 ??
        (sniperEngine?.currentSignal as any)?.adx14 ??
        sniperEngine?.regimeRouter?.adx ??
        (rc?.adx15m && rc.adx15m > 0 ? rc.adx15m : currentSignal?.regimeRouter?.adx14_15m ?? 0)
    );

    const htfClose1h = Number(
      srvGate?.close1h ?? rc?.close1h ?? currentSignal?.regimeRouter?.mtfBias?.close1h ?? 0
    );
    const htfEma50_1h = Number(
      srvGate?.ema50_1h ?? rc?.ema50_1h ?? currentSignal?.regimeRouter?.mtfBias?.ema50_1h ?? 0
    );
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

    const pairSlTs = Number(postSlCooldownByPair?.[canonicalSelectedPair] || 0);
    const srvSlRemSec =
      srvGate?.postSlCooldownPair === canonicalSelectedPair
        ? Number(srvGate?.postSlCooldownRemainingSec || 0)
        : 0;

    return evaluateUnifiedGates(activeStrategyContextId, {
      symbol: canonicalSelectedPair,
      strategyMode: activeStrategyContextId,
      candles5m: sniperEngine?.candles5m,
      candles15m: sniperEngine?.candles15m,
      candles1h: sniperEngine?.candles1h,
      candles4h: sniperEngine?.candles4h,
      cpr5mWidthPct: live5mCprWidthPct > 0 ? live5mCprWidthPct : null,
      adx14: isPaSniper25Mode ? null : (unifiedAdx > 0 ? unifiedAdx : null),
      atr5m: isPaSniper25Mode ? null : (atr5mLive > 0 ? atr5mLive : null),
      markPrice: liveMarkPrice,
      side: signalDirection,
      entryPrice: effectiveEntry,
      stopLossPrice: effectiveStopLoss,
      walletBalance: terminalAvailMarginUsd,
      contracts: activeLadderContracts,
      lotSize: computePairCoinQty(activeLadderContracts, canonicalSelectedPair),
      leverage: globalLeverage,
      dailyRiskCap: {
        ...dailyRiskCap,
        breakerReason: dailyRiskCap.breakerReason ?? undefined,
      },
      configuredMaxRiskPct: maxRiskPerTradePct,
      isAuthReady: tradingMode === 'PAPER' || !isLiveUnverified,
      isFeedHealthy:
        marketDataReport.status !== 'DISCONNECTED' &&
        marketDataReport.status !== 'RECOVERING' &&
        marketDataReport.status !== 'STALE' &&
        marketDataReport.allowNewEntries &&
        marketDataReport.tickAgeMs < 15_000 &&
        watchdogTelemetry.consecutiveApiErrors < 3 &&
        !marketDataReport.isPriceJumpAnomalous &&
        !marketDataReport.isSpreadElevated,
      marketDataHealth: marketDataReport.status,
      marketDataRestrictionReason: marketDataReport.restrictionReason,
      activeSymbolGap,
      camarilla: !isPaSniper25Mode && currentSignal?.camarilla
        ? {
            l3: Number(currentSignal.camarilla.l3 || 0),
            l4: Number(currentSignal.camarilla.l4 || 0),
            h3: Number(currentSignal.camarilla.h3 || 0),
            h4: Number(currentSignal.camarilla.h4 || 0),
            pdl: Number(currentSignal.camarilla.pdl || 0),
            pdh: Number(currentSignal.camarilla.pdh || 0),
            pivot: Number(currentSignal.camarilla.pivot || 0),
            isWideCpr: Boolean(currentSignal.camarilla.isWideCpr),
            cprWidthPct: Number(currentSignal.camarilla.cprWidthPct || 0),
          }
        : null,
      camSnapbackEval: isPaSniper25Mode ? null : camSnap,
      precomputedPaEval: currentSignal?.paSniper ?? null,
      htfBelow1hEma50: isBelow1hEma50,
      hasBearish1hCrt,
      crt1hBias: (srvGate?.crt1hBias || rc?.crt1hBias || null) as any,
      cooldown: {
        pairCooldownUntilMs: Number(
          sniperEngine?.pairCooldowns?.[canonicalSelectedPair] ||
            sniperEngine?.pairCooldowns?.[selectedSymbol] ||
            0
        ),
        postSlHitAtMs: pairSlTs,
        postSlCooldownRemainingSec: Math.max(srvSlRemSec, Number(rc?.postSlCooldownRemainingSec ?? 0)),
        postTpCooldownRemainingSec: Number(rc?.postTpCooldownRemainingSec ?? 0),
        daily3SlHalted: Boolean(rc?.daily3SlHalted),
        sl24hCount: Number(srvGate?.sl24hCount ?? rc?.sl24hCount ?? 0),
        nowMs: cooldownClockMs,
      },
      serverGateEvaluation: srvGate,
      deadChopAdxThreshold: srvGate?.deadChopAdxThreshold ?? 15.0,
      marketRegime: srvGate?.marketRegime ?? null,
    });
  }, [
    activeStrategyContextId,
    canonicalSelectedPair,
    selectedSymbol,
    sniperEngine?.candles5m,
    sniperEngine?.candles15m,
    sniperEngine?.candles1h,
    sniperEngine?.candles4h,
    sniperEngine?.currentSignal,
    sniperEngine?.regimeRouter?.adx,
    sniperEngine?.pairCooldowns,
    currentSignal,
    liveMarkPrice,
    signalDirection,
    effectiveEntry,
    effectiveStopLoss,
    terminalAvailMarginUsd,
    activeLadderContracts,
    globalLeverage,
    dailyRiskCap,
    maxRiskPerTradePct,
    tradingMode,
    isLiveUnverified,
    activeSymbolGap,
    marketDataReport.status,
    marketDataReport.allowNewEntries,
    marketDataReport.tickAgeMs,
    marketDataReport.isPriceJumpAnomalous,
    marketDataReport.isSpreadElevated,
    marketDataReport.restrictionReason,
    watchdogTelemetry.consecutiveApiErrors,
    postSlCooldownByPair,
    cooldownClockMs,
    serverGateEvaluation,
  ]);

  const riskGates = useMemo(
    () =>
      unifiedGatesRes.gates.map((g) => ({
        ...g,
        bypassed: false,
      })),
    [unifiedGatesRes.gates]
  );

  const activeRiskGates = riskGates;
  const riskGatesPassedCount = unifiedGatesRes.passedCount;
  const requiredRiskGatesCount = unifiedGatesRes.totalCount;

  // Stage 3 & 4 — Single Authoritative Gate Engine Verdict shared across toolbar pill, bottom engine bar, and preview
  const isModeKillSwitchActive =
    tradingMode === 'LIVE' ? Boolean(killSwitchActive_live) : Boolean(killSwitchActive_paper);
  const openModePerpsForSeq = useMemo(
    () =>
      (Array.isArray(positions) ? positions : []).filter(
        (pos: any) =>
          Math.abs(Number(pos?.size || 0)) > 0 &&
          !String(pos?.symbol || '').includes('-C-') &&
          !String(pos?.symbol || '').includes('-P-') &&
          (pos?.mode || tradingMode) === tradingMode
      ),
    [positions, tradingMode]
  );
  const gateEngineVerdict = useMemo(() => {
    const anyPositionOpenInMode = hasOpenSelectedLeg || openModePerpsForSeq.length > 0;
    const openPosSymbol = hasOpenSelectedLeg
      ? canonicalSelectedPair
      : openModePerpsForSeq.length > 0
      ? normalizePairKey(openModePerpsForSeq[0]?.symbol || '')
      : null;
    const dirUpper = String(signalDirection || '').toUpperCase();
    const candidateDir: 'LONG' | 'SHORT' | 'NEUTRAL' =
      dirUpper === 'LONG' || dirUpper === 'SHORT' ? dirUpper : 'NEUTRAL';
    const candleCloseTs = Math.floor(cooldownClockMs / 300_000) * 300_000;
    const confidenceVal = Number(currentSignal?.confidence ?? currentSignal?.confluenceScore ?? 0);
    const reasoningVal = String(unifiedGatesRes.statusBannerLabel || '');
    return buildGateEngineVerdict({
      control: {
        mode: tradingMode === 'LIVE' ? 'LIVE' : 'PAPER',
        symbol: canonicalSelectedPair,
        autoPilotEnabled: isAutoPilotArmed,
        anyPositionOpenInMode,
        openPositionSymbol: openPosSymbol,
        isModeKillSwitchActive,
        isThreeSlLocked: Boolean(threeSlLocked || consecutiveSlCount >= 3),
      },
      aiSignal: {
        signalId: `SIG_${canonicalSelectedPair}_${candleCloseTs}`,
        symbol: canonicalSelectedPair,
        direction: candidateDir,
        suggestedStrategy: unifiedGatesRes.strategyId,
        aiMarketCondition: reasoningVal || 'RANGE',
        timeframe: '5m',
        indicatorObservations: {
          adx14: Number(unifiedGatesRes.sharedMetrics?.adx14 || 0),
          rsi14: Number(unifiedGatesRes.sharedMetrics?.rsi14 || 0),
          atr5m: Number(unifiedGatesRes.sharedMetrics?.atr5m || 0),
        },
        entryZone: {
          low: Number(currentSignal?.entryPrice || liveMarkPrice || 0) * 0.998,
          high: Number(currentSignal?.entryPrice || liveMarkPrice || 0) * 1.002,
          target: Number(currentSignal?.tp1 || currentSignal?.entryPrice || liveMarkPrice || 0),
        },
        invalidationLevel: Number(currentSignal?.stopLoss || 0),
        supportingStructure: reasoningVal,
        timestamp: candleCloseTs,
        expiresAt: candleCloseTs + 300_000,
        confidence: confidenceVal,
        explanation: reasoningVal,
      },
      adx14: Number(unifiedGatesRes.sharedMetrics?.adx14 || 0) || 15,
      gatesResult: unifiedGatesRes,
      openPositionsInMode: openModePerpsForSeq,
    });
  }, [
    hasOpenSelectedLeg,
    openModePerpsForSeq,
    canonicalSelectedPair,
    signalDirection,
    tradingMode,
    isAutoPilotArmed,
    isModeKillSwitchActive,
    threeSlLocked,
    consecutiveSlCount,
    cooldownClockMs,
    currentSignal,
    unifiedGatesRes,
  ]);

  const liveExecutionReadiness = useMemo(
    () =>
      deriveLiveExecutionReadiness({
        symbol: canonicalSelectedPair,
        isAutoPilotArmed,
        killSwitchActive: isModeKillSwitchActive,
        threeSlLocked: Boolean(threeSlLocked || consecutiveSlCount >= 3),
        hasOpenPosition: hasOpenSelectedLeg,
        marketDataStatus: marketDataReport.status,
        marketDataReason: marketDataReport.restrictionReason,
        engineStatus: watchdogTelemetry.engineStatus,
        entriesAuthorized: watchdogTelemetry.entriesAuthorized,
        engineBlockReason: watchdogTelemetry.engineBlockReason,
        activePairDiagnostic,
        allGatesPassed: unifiedGatesRes.allPassed,
        gateBlockReason: unifiedGatesRes.blockReason || unifiedGatesRes.statusBannerLabel,
      }),
    [
      canonicalSelectedPair,
      isAutoPilotArmed,
      isModeKillSwitchActive,
      threeSlLocked,
      consecutiveSlCount,
      hasOpenSelectedLeg,
      marketDataReport.status,
      marketDataReport.restrictionReason,
      watchdogTelemetry.engineStatus,
      watchdogTelemetry.entriesAuthorized,
      watchdogTelemetry.engineBlockReason,
      activePairDiagnostic,
      unifiedGatesRes.allPassed,
      unifiedGatesRes.blockReason,
      unifiedGatesRes.statusBannerLabel,
    ]
  );

  // Single source of truth for Auto-Pilot badge (mobile/desktop) AND bottom Engine status bar.
  const unifiedAutoPilotStatus = useMemo(() => {
    const nextCandleCloseUtc = activePairDiagnostic?.nextCandleCloseUtc || null;
    if (!isHydrated) {
      return {
        tone: 'slate' as const,
        mobileLabel: 'SYNC',
        desktopLabel: 'SYNC',
        engineLabel: 'SYNCING...',
        engineReason: 'Loading mode-scoped Auto-Pilot state…',
        nextCandleCloseUtc: null,
      };
    }

    const reasonText =
      gateEngineVerdict.status === 'WAITING' &&
      !isAutoPilotArmed &&
      engineRearmState?.isWaitingFor1HClose &&
      engineRearmState?.badgeLabel
        ? engineRearmState.badgeLabel
        : gateEngineVerdict.engineReason;

    return {
      tone: gateEngineVerdict.tone,
      mobileLabel: gateEngineVerdict.mobileLabel,
      desktopLabel: gateEngineVerdict.toolbarLabel,
      engineLabel: gateEngineVerdict.engineLabel,
      engineReason: reasonText,
      nextCandleCloseUtc,
    };
  }, [
    isHydrated,
    isAutoPilotArmed,
    gateEngineVerdict,
    engineRearmState,
    activePairDiagnostic?.nextCandleCloseUtc,
  ]);

  const handleManualDirectionalOrder = async (side: 'LONG' | 'SHORT') => {
    if (isLiveUnverified) {
      onSendNotification(
        'API Keys Required · Balances Inactive',
        'Connect Delta Exchange API Keys in Settings to trade live',
        'RISK'
      );
      return;
    }
    if (isOrderEntryLocked) {
      onSendNotification(
        'Daily Risk Lockout Active',
        `${dailyRiskLockout.lockReason || 'Daily limit reached'}. Resets in ${dailyRiskLockout.resetsInLabel}.`,
        'RISK'
      );
      return;
    }
    setIsManualOrderSubmitting(side);
    try {
      const coinQty = computePairCoinQty(activeLadderContracts, canonicalSelectedPair);
      const refEntry = effectiveEntry > 0 ? effectiveEntry : liveMarkPrice;
      const slDist = Math.max(
        Math.abs(effectiveEntry - effectiveStopLoss),
        1.5 * Number(currentSignal?.camarilla?.atr5m || 0),
        refEntry * 0.0045
      );
      const computedSl = roundPriceToPairTick(
        side === 'LONG' ? Math.max(selectedPairSpec.tickSize, refEntry - slDist) : refEntry + slDist,
        canonicalSelectedPair
      );
      const computedTp = roundPriceToPairTick(
        side === 'LONG' ? refEntry + slDist * 1.5 : Math.max(selectedPairSpec.tickSize, refEntry - slDist * 1.5),
        canonicalSelectedPair
      );
      await onExecuteOrder({
        symbol: selectedSymbol,
        side,
        size: coinQty,
        orderType: entryOrderType === 'maker_limit' ? 'LIMIT' : 'MARKET',
        price: entryOrderType === 'maker_limit' ? refEntry : undefined,
        stopLoss: computedSl,
        takeProfit: computedTp,
        leverage: globalLeverage,
        marginMode,
        strategy: `Manual ${isEma921Mode ? '$15 Micro' : isPaSniper25Mode ? '$25 PA SNIPER' : isCamarilla25Mode ? '$25 S/R Pivot' : '$50 MTF'} Override`,
        mode: tradingMode,
      });
    } finally {
      setIsManualOrderSubmitting(null);
    }
  };

  // Dynamically stage Risk-Reward ratio outcome zones on InteractiveChart before order placement
  const stagedChartTradePreview = useMemo(() => {
    if (activeTrade || !(effectiveEntry > 0)) return null;
    const side: 'LONG' | 'SHORT' = stagedPreviewSide || signalDirection;
    const baseSlDist = Math.max(
      Math.abs(effectiveEntry - syncedDisplayStopLoss),
      1.5 * Number(currentSignal?.camarilla?.atr5m || 0),
      effectiveEntry * 0.0045,
      selectedPairSpec.tickSize
    );
    const previewSl =
      side === signalDirection && syncedDisplayStopLoss > 0
        ? syncedDisplayStopLoss
        : roundPriceToPairTick(
            side === 'LONG' ? Math.max(selectedPairSpec.tickSize, effectiveEntry - baseSlDist) : effectiveEntry + baseSlDist,
            canonicalSelectedPair
          );
    const slDist = Math.max(Math.abs(effectiveEntry - previewSl), selectedPairSpec.tickSize);
    const previewTp1 =
      side === signalDirection && effectiveTp1 > 0
        ? effectiveTp1
        : roundPriceToPairTick(
            side === 'LONG' ? effectiveEntry + slDist * 1.5 : Math.max(selectedPairSpec.tickSize, effectiveEntry - slDist * 1.5),
            canonicalSelectedPair
          );
    const previewTp2 =
      side === signalDirection && effectiveTp2 > 0
        ? effectiveTp2
        : roundPriceToPairTick(
            side === 'LONG' ? effectiveEntry + slDist * 2.5 : Math.max(selectedPairSpec.tickSize, effectiveEntry - slDist * 2.5),
            canonicalSelectedPair
          );
    const previewTp3 =
      side === signalDirection && effectiveTp3 > 0
        ? effectiveTp3
        : roundPriceToPairTick(
            side === 'LONG' ? effectiveEntry + slDist * 3.5 : Math.max(selectedPairSpec.tickSize, effectiveEntry - slDist * 3.5),
            canonicalSelectedPair
          );
    const coinQty = computePairCoinQty(activeLadderContracts, canonicalSelectedPair);
    const riskUsd = +(slDist * coinQty).toFixed(2);
    const rewardTp1Usd = +(Math.abs(previewTp1 - effectiveEntry) * coinQty).toFixed(2);
    const rewardTp3Usd = +(Math.abs(previewTp3 - effectiveEntry) * coinQty).toFixed(2);
    return {
      active: true,
      symbol: canonicalSelectedPair,
      side,
      entryPrice: effectiveEntry,
      stopLoss: previewSl,
      tp1: previewTp1,
      tp2: previewTp2,
      tp3: previewTp3,
      contracts: activeLadderContracts,
      coinQty,
      riskUsd,
      rewardTp1Usd,
      rewardTp3Usd,
      label: stagedPreviewSide
        ? `MANUAL ${side} PREVIEW`
        : gateEngineVerdict.status === 'READY_MANUAL'
        ? 'READY (MANUAL)'
        : unifiedGatesRes.sharedMetrics?.isRangeThetaAdxPause
        ? 'BLOCKED · RANGE_THETA'
        : unifiedGatesRes.overallStatus === 'BLOCKED'
        ? `BLOCKED · ${unifiedGatesRes.blockCode || 'GATE'}`
        : unifiedGatesRes.allPassed
        ? 'READY · ARMED'
        : 'STAGED · WAITING GATES',
      status: stagedPreviewSide ? 'WAITING' : unifiedGatesRes.overallStatus,
    };
  }, [
    activeTrade,
    effectiveEntry,
    stagedPreviewSide,
    signalDirection,
    syncedDisplayStopLoss,
    currentSignal?.camarilla?.atr5m,
    selectedPairSpec.tickSize,
    canonicalSelectedPair,
    effectiveTp1,
    effectiveTp2,
    effectiveTp3,
    activeLadderContracts,
    gateEngineVerdict.status,
    unifiedGatesRes.sharedMetrics?.isRangeThetaAdxPause,
    unifiedGatesRes.overallStatus,
    unifiedGatesRes.blockCode,
    unifiedGatesRes.allPassed,
  ]);

  const handleQuickChartTrade = (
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
  ) => {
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
      size: opts?.size ?? (selectedSymbol.startsWith('BTC') ? 0.015 : 0.2),
      orderType: opts?.orderType ?? 'MARKET',
      price: opts?.limitPrice,
      stopLoss: opts?.stopLoss,
      takeProfit: opts?.tp1,
      leverage: globalLeverage,
      marginMode,
      strategy: opts?.strategy || 'Pro-Desk Quick Chart Click',
      mode: tradingMode,
    }).catch(() => {});
  };

  return (
    <div className="flex flex-col w-full min-w-0 max-w-full lg:h-full lg:min-h-0 lg:overflow-y-auto gap-2 select-none">
      {/* =====================================================================
          MOBILE WORKSPACE SEGMENTED CONTROL (< 1024px)
          Full-width 4-segment control on < 768px (Chart | Trade | Ladder | Gates);
          Clean snap-x scrollable pills with edge fade on tablet (md..lg)
          ===================================================================== */}
      <div className="grid grid-cols-4 md:hidden gap-1 p-1 rounded-xl bg-[#0E1626] border border-[#23324B] shrink-0 w-full max-w-full">
        {[
          { id: 'CHARTS' as const, label: 'Chart', icon: Columns },
          { id: 'SNIPER_MICRO' as const, label: 'Trade', icon: Crosshair },
          { id: 'LADDER' as const, label: 'Ladder', icon: TrendingUp },
          { id: 'GATES' as const, label: 'Gates', icon: ShieldCheck },
        ].map((tab) => {
          const Icon = tab.icon;
          const active =
            mobileWorkspaceTab === tab.id ||
            (tab.id === 'SNIPER_MICRO' &&
              (mobileWorkspaceTab === 'OPTIONS_LAB' || mobileWorkspaceTab === 'MANUAL_ORDER'));
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => {
                setMobileWorkspaceTab(tab.id);
                if (tab.id === 'SNIPER_MICRO' || tab.id === 'LADDER' || tab.id === 'GATES') {
                  setRightRailTab('SNIPER_MICRO');
                }
              }}
              className={`min-h-[44px] px-1.5 py-1.5 rounded-lg text-[11px] font-bold inline-flex items-center justify-center gap-1 transition-colors cursor-pointer whitespace-nowrap ${
                active
                  ? 'bg-[#38BDF8] text-[#082F49] font-semibold border border-[#38BDF8] shadow-none'
                  : 'text-slate-400 hover:text-slate-200 border border-transparent'
              }`}
            >
              <Icon className="w-3.5 h-3.5 shrink-0" />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      <div className="hidden md:flex lg:hidden items-center gap-1 p-1 rounded-xl bg-[#0E1626] border border-[#23324B] overflow-x-auto no-scrollbar snap-x snap-mandatory scroll-fade-x shrink-0 max-w-full">
        {[
          { id: 'CHARTS' as const, label: 'Chart', icon: Columns },
          { id: 'SNIPER_MICRO' as const, label: 'Trade', icon: Crosshair },
          { id: 'LADDER' as const, label: 'Ladder', icon: TrendingUp },
          { id: 'GATES' as const, label: 'Gates', icon: ShieldCheck },
          { id: 'OPTIONS_LAB' as const, label: 'Options Lab', icon: Layers },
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
              onClick={() => {
                setMobileWorkspaceTab(tab.id);
                if (tab.id === 'OPTIONS_LAB') setRightRailTab('OPTIONS_LAB');
                if (tab.id === 'SNIPER_MICRO' || tab.id === 'LADDER' || tab.id === 'GATES') {
                  setRightRailTab('SNIPER_MICRO');
                }
              }}
              className={`snap-start shrink-0 min-h-[40px] px-3 py-1.5 rounded-lg text-xs font-bold inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap ${
                active
                  ? 'bg-[#38BDF8] text-[#082F49] font-semibold border border-[#38BDF8] shadow-none'
                  : 'text-slate-400 hover:text-slate-200 border border-transparent'
              }`}
            >
              <Icon className="w-3.5 h-3.5 shrink-0" />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {/* =====================================================================
          UPPER PRO-DESK WORKSPACE: LEFT/CENTER MAIN STAGE (~68%) + RIGHT RAIL (~32%)
          ===================================================================== */}
      <div className="flex-1 min-h-0 min-w-0 max-w-full grid grid-cols-12 items-stretch gap-2 lg:overflow-hidden">
        {/* -------------------------------------------------------------------
            ZONE 1: LEFT / CENTER MAIN STAGE (~68% width -> col-span-12 lg:col-span-8)
            ------------------------------------------------------------------- */}
        <div
          className={`col-span-12 lg:col-span-8 flex flex-col min-h-0 min-w-0 max-w-full gap-2 lg:overflow-y-auto lg:overscroll-contain lg:pr-0.5 ${
            mobileWorkspaceTab === 'CHARTS' ? 'flex' : 'hidden lg:flex'
          }`}
        >
          {/* MOBILE (< 768px) COMPACT STATUS BAR */}
          <div className="md:hidden bg-[#141E30] border border-[#23324B] rounded-lg px-2 py-1.5 shadow-none shrink-0 min-w-0 max-w-full">
            {(() => {
              const activeStrategyLabel = isEma921Mode
                ? '$15 Micro'
                : isPaSniper25Mode
                ? '$25 PA SNIPER'
                : isCamarilla25Mode
                ? '$25 S/R Pivot'
                : '$50 Swing';
              const isBlockedRangeTheta = Boolean(
                !hasOpenSelectedLeg && unifiedGatesRes.sharedMetrics?.isRangeThetaAdxPause
              );
              const isGateBlocked = Boolean(
                !hasOpenSelectedLeg && unifiedGatesRes.overallStatus === 'BLOCKED'
              );
              const signalStateText = hasOpenSelectedLeg
                ? `OPEN ${activeTradeSide || signalDirection} @ $${formatPairPrice(effectiveEntry, canonicalSelectedPair)}`
                : isBlockedRangeTheta
                ? 'BLOCKED · RANGE_THETA (ADX < 15)'
                : isGateBlocked
                ? `BLOCKED · ${unifiedGatesRes.blockCode || 'GATE'}`
                : unifiedGatesRes.allPassed ||
                  terminalLiveSetup.direction === 'LONG' ||
                  terminalLiveSetup.direction === 'SHORT'
                ? `${unifiedGatesRes.allPassed ? signalDirection : terminalLiveSetup.direction} @ $${formatPairPrice(effectiveEntry, canonicalSelectedPair)}${
                    unifiedGatesRes.allPassed
                      ? ` · ${unifiedGatesRes.passedCount}/${unifiedGatesRes.totalCount} READY`
                      : ''
                  }`
                : isEma921Mode
                ? unifiedGatesRes.gates[0]?.passed
                  ? `WAIT — ${unifiedGatesRes.gates[1]?.passed ? 'Margin/Risk' : '5M CPR'}`
                  : 'STANDBY — Waiting Cross/Pullback'
                : 'STANDBY — Awaiting Setup';
              const waitingFor1HRearm = Boolean(
                !isAutoPilotArmed &&
                  engineRearmState?.isWaitingFor1HClose &&
                  engineRearmState?.badgeLabel
              );

              return (
                <div className="space-y-1.5 min-w-0">
                  <div className="flex items-center justify-between gap-2 min-w-0">
                    <button
                      type="button"
                      onClick={() => setIsMobileIntelExpanded((prev) => !prev)}
                      className="flex-1 min-w-0 min-h-[44px] text-left flex flex-col justify-center gap-0.5 cursor-pointer"
                      aria-expanded={isMobileIntelExpanded}
                    >
                      <div className="flex items-center gap-1.5 min-w-0 font-mono tabular-nums text-[11px] text-slate-300 leading-tight">
                        <span className="font-bold text-slate-100 shrink-0">{activeStrategyLabel}</span>
                        <span className="text-slate-600 shrink-0">·</span>
                        <span className="truncate">
                          {isPaSniper25Mode
                            ? `PA ${currentSignal?.paSniper?.score?.total ?? 0}/100`
                            : `5M CPR ${terminalLiveSetup.cpr5mWidthPct.toFixed(2)}%`}
                        </span>
                      </div>
                      <div
                        className={`font-mono tabular-nums text-[10.5px] font-bold truncate leading-tight ${
                          hasOpenSelectedLeg
                            ? 'text-[#38BDF8]'
                            : isBlockedRangeTheta || isGateBlocked
                            ? 'text-[#F87171]'
                            : (unifiedGatesRes.allPassed ? signalDirection : terminalLiveSetup.direction) === 'LONG'
                            ? 'text-[#10B981]'
                            : (unifiedGatesRes.allPassed ? signalDirection : terminalLiveSetup.direction) === 'SHORT'
                            ? 'text-[#F87171]'
                            : 'text-slate-400'
                        }`}
                      >
                        {hasOpenSelectedLeg
                          ? `OPEN ${activeTradeSide || signalDirection}`
                          : isBlockedRangeTheta
                          ? 'BLOCKED · ADX < 15'
                          : isGateBlocked
                          ? `BLOCKED · ${unifiedGatesRes.blockCode || 'GATE'}`
                          : unifiedGatesRes.allPassed
                          ? `READY · ${signalDirection}`
                          : terminalLiveSetup.direction === 'LONG' || terminalLiveSetup.direction === 'SHORT'
                          ? `${terminalLiveSetup.direction}`
                          : 'STANDBY'}
                      </div>
                    </button>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        disabled={!isHydrated}
                        onClick={() => {
                          if (isHydrated) void toggleAutoPilotForPair(selectedSymbol, !isAutoPilotArmed);
                        }}
                        className={`min-h-[44px] px-2.5 rounded-lg text-[10px] font-bold font-mono uppercase inline-flex items-center gap-1 border transition-colors cursor-pointer whitespace-nowrap shadow-none ${
                          !isHydrated
                            ? 'bg-[#0E1626] border-[#23324B] text-slate-400'
                            : isAutoPilotArmed && !isLiveUnverified
                            ? 'bg-[#064E3B]/55 border-[#10B981]/70 text-[#10B981] hover:bg-[#064E3B]/75'
                            : 'bg-[#0E1626] border-[#23324B] text-slate-400 hover:text-slate-200 hover:bg-[#1B283E]'
                        }`}
                      >
                        <Zap
                          className={`w-3 h-3 shrink-0 ${
                            isHydrated && isAutoPilotArmed && !isLiveUnverified
                              ? 'text-[#10B981]'
                              : 'text-slate-400'
                          }`}
                        />
                        <span>{isAutoPilotArmed && !isLiveUnverified ? 'AUTO-PILOT: ON' : 'AUTO-PILOT: OFF'}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setIsMobileIntelExpanded((prev) => !prev)}
                        aria-label="Switch strategy tier"
                        className="min-h-[44px] min-w-[44px] rounded-lg bg-[#0E1626] hover:bg-[#1B283E] border border-[#23324B] text-slate-300 inline-flex items-center justify-center cursor-pointer shrink-0"
                      >
                        {isMobileIntelExpanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                      </button>
                    </div>
                  </div>

                  {waitingFor1HRearm && (
                    <div className="px-2 py-1 rounded-lg border border-[#23324B] bg-[#1B283E] text-[10px] font-mono tabular-nums text-[#F59E0B] truncate">
                      {String(engineRearmState?.badgeLabel)}
                    </div>
                  )}

                  {autoPilotArmBlockReason && (
                    <div className="px-2 py-1 rounded-lg border border-[#23324B] bg-[#1B283E] text-[10px] font-mono text-[#F87171] flex items-center justify-between gap-2">
                      <span className="truncate font-semibold">{autoPilotArmBlockReason}</span>
                      <button
                        type="button"
                        onClick={clearAutoPilotArmBlockReason}
                        className="text-[#F87171] hover:text-white text-xs font-bold px-1 shrink-0 cursor-pointer"
                      >
                        ×
                      </button>
                    </div>
                  )}

                  {isMobileIntelExpanded && (
                    <div className="pt-2 border-t border-[#23324B]">
                      <SniperModeBar
                        activeStrategyMode={activeStrategyMode as SniperStrategyMode}
                        autoRegimeEnabled={autoRegimeEnabled}
                        onSelectAutoRegime={handleEnableAutoRegime}
                        onSelectStrategy={handleSelectStrategyMode}
                        feasibilityByStrategy={modeBarFeasibility}
                      />
                    </div>
                  )}
                </div>
              );
            })()}
          </div>

          {/* DESKTOP (>= 768px) COMPACT SINGLE-ROW INSTITUTIONAL HEADER */}
          <div className="hidden md:flex flex-nowrap overflow-x-auto bg-[#0E1626] border border-[#23324B] rounded-lg px-2 py-1 shadow-none items-center justify-between gap-2 shrink-0 min-w-0 max-w-full trading-card">
            {(() => {
              const activeStrategyLabel = isSmcFvgMode
                ? 'SMC FVG Sweep'
                : isEma921Mode
                ? '$15 Micro'
                : isPaSniper25Mode
                ? '$25 PA SNIPER'
                : isCamarilla25Mode
                ? '$25 S/R Pivot'
                : '$50 Swing';
              const isBlockedRangeTheta = Boolean(
                !hasOpenSelectedLeg && unifiedGatesRes.sharedMetrics?.isRangeThetaAdxPause
              );
              const isGateBlocked = Boolean(
                !hasOpenSelectedLeg && unifiedGatesRes.overallStatus === 'BLOCKED'
              );
              const signalStateText = hasOpenSelectedLeg
                ? `OPEN ${activeTradeSide || signalDirection} @ $${formatPairPrice(effectiveEntry, canonicalSelectedPair)}`
                : isBlockedRangeTheta
                ? 'BLOCKED · RANGE_THETA (ADX < 15)'
                : isGateBlocked
                ? `BLOCKED · ${unifiedGatesRes.blockCode || 'GATE'}`
                : unifiedGatesRes.allPassed ||
                  terminalLiveSetup.direction === 'LONG' ||
                  terminalLiveSetup.direction === 'SHORT'
                ? `${unifiedGatesRes.allPassed ? signalDirection : terminalLiveSetup.direction} @ $${formatPairPrice(effectiveEntry, canonicalSelectedPair)}${
                    unifiedGatesRes.allPassed
                      ? ` · ${unifiedGatesRes.passedCount}/${unifiedGatesRes.totalCount} READY`
                      : ''
                  }`
                : isEma921Mode
                ? unifiedGatesRes.gates[0]?.passed
                  ? `WAIT — ${unifiedGatesRes.gates[1]?.passed ? 'Margin/Risk' : '5M CPR'}`
                  : 'STANDBY — Waiting Cross/Pullback'
                : 'STANDBY — Awaiting Setup';
              const waitingFor1HRearm = Boolean(
                !isAutoPilotArmed &&
                  engineRearmState?.isWaitingFor1HClose &&
                  engineRearmState?.badgeLabel
              );

              return (
                <>
                  {/* Zone 1: Compact Strategy Mode Bar + Combined Status Line */}
                  <div className="flex flex-nowrap items-center gap-2 min-w-0 shrink-0 font-mono tabular-nums text-[10.5px]">
                    <SniperModeBar
                      compact
                      activeStrategyMode={activeStrategyMode as SniperStrategyMode}
                      autoRegimeEnabled={autoRegimeEnabled}
                      onSelectAutoRegime={handleEnableAutoRegime}
                      onSelectStrategy={handleSelectStrategyMode}
                      feasibilityByStrategy={modeBarFeasibility}
                    />

                    <div className="flex items-center gap-1.5 text-[#94A3B8] whitespace-nowrap font-sans">
                      {!isPaSniper25Mode && (
                        <span className="text-[#94A3B8]">
                          5M CPR <strong className="text-[#E2E8F0] font-mono">{terminalLiveSetup.cpr5mWidthPct.toFixed(2)}%</strong>
                        </span>
                      )}
                      <span
                        className={`font-semibold font-mono px-1.5 py-0.5 rounded border text-[10px] ${
                          hasOpenSelectedLeg
                            ? 'bg-[#0E1626] border-[#38BDF8]/40 text-[#38BDF8]'
                            : isBlockedRangeTheta || isGateBlocked
                            ? 'bg-[#0E1626] border-[#F87171]/40 text-[#F87171]'
                            : unifiedGatesRes.allPassed && signalDirection === 'LONG'
                            ? 'bg-[#0E1626] border-[#10B981]/40 text-[#10B981]'
                            : unifiedGatesRes.allPassed && signalDirection === 'SHORT'
                            ? 'bg-[#0E1626] border-[#F87171]/40 text-[#F87171]'
                            : 'bg-[#0E1626] border-[#23324B] text-[#94A3B8]'
                        }`}
                        title={unifiedGatesRes.blockReason || signalStateText}
                      >
                        {hasOpenSelectedLeg
                          ? `OPEN · ${activeTradeSide || signalDirection}`
                          : isBlockedRangeTheta || isGateBlocked
                          ? `BLOCKED · ${unifiedGatesRes.blockCode || 'ADX'}`
                          : unifiedGatesRes.allPassed
                          ? `READY · ${signalDirection}`
                          : 'STANDBY'}
                      </span>
                    </div>
                  </div>

                  {/* Zone 2 Right Cluster: Rearm / Block / AUTO-PILOT + Critical Feed Warning Only (>15s silence or disconnected) */}
                  <div className="flex flex-nowrap items-center justify-end gap-1.5 shrink-0 font-mono tabular-nums text-[10px]">
                    {waitingFor1HRearm && (
                      <span
                        className="px-1.5 py-0.5 rounded border border-[#23324B] bg-[#1B283E] text-[9.5px] font-semibold text-[#F59E0B] whitespace-nowrap shrink-0"
                        title="Will automatically re-arm on next 1H candle close with 0.5% recovery risk cap"
                      >
                        {String(engineRearmState?.badgeLabel)}
                      </span>
                    )}
                    {autoPilotArmBlockReason && (
                      <span
                        className="px-1.5 py-0.5 rounded border border-[#23324B] bg-[#1B283E] text-[9.5px] font-semibold text-[#F87171] inline-flex items-center gap-1 max-w-[220px]"
                        title={autoPilotArmBlockReason}
                      >
                        <span className="truncate">{autoPilotArmBlockReason}</span>
                        <button
                          type="button"
                          onClick={clearAutoPilotArmBlockReason}
                          className="text-[#F87171] hover:text-white font-bold leading-none cursor-pointer shrink-0"
                        >
                          ×
                        </button>
                      </span>
                    )}
                    {!isHydrated ? (
                      <div className="px-2 py-0.5 rounded text-[10px] font-semibold font-mono inline-flex items-center gap-1 border border-[#23324B] bg-[#0E1626] text-slate-400 whitespace-nowrap select-none">
                        <RefreshCw className="w-3 h-3 animate-spin text-[#38BDF8] shrink-0" />
                        <span>AUTO: SYNC</span>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => {
                          void toggleAutoPilotForPair(selectedSymbol, !isAutoPilotArmed);
                        }}
                        className={`px-2 py-0.5 rounded text-[10px] font-semibold font-mono uppercase tracking-wide inline-flex items-center gap-1 border transition cursor-pointer whitespace-nowrap shadow-none shrink-0 ${
                          isAutoPilotArmed && !isLiveUnverified
                            ? 'bg-[#064E3B]/55 border-[#10B981]/70 text-[#10B981] hover:bg-[#064E3B]/75'
                            : 'bg-[#0E1626] border-[#23324B] text-slate-400 hover:text-slate-200 hover:bg-[#1B283E]'
                        }`}
                        title={`Toggle Auto-Pilot for ${canonicalSelectedPair} (${tradingMode})`}
                      >
                        <Zap
                          className={`w-3 h-3 shrink-0 ${
                            isAutoPilotArmed && !isLiveUnverified ? 'text-[#10B981]' : 'text-slate-400'
                          }`}
                        />
                        <span>{isAutoPilotArmed && !isLiveUnverified ? 'AUTO-PILOT: ON' : 'AUTO-PILOT: OFF'}</span>
                      </button>
                    )}

                    {/* Show feed warning ONLY on actual disconnect or silence > 15s (REST latency spikes stay in top bar / Execution Integrity drawer) */}
                    {(marketDataReport.status === 'DISCONNECTED' || marketDataReport.tickAgeMs > 15_000) && (
                      <button
                        type="button"
                        onClick={() => {
                          setBottomDrawerTab('EXECUTION_INTEGRITY');
                          setIsDrawerCollapsed(false);
                        }}
                        className="px-1.5 py-0.5 rounded text-[9.5px] font-semibold font-mono uppercase tracking-wide inline-flex items-center gap-1 border border-[#F87171]/50 bg-[#0E1626] text-[#F87171] hover:bg-[#1B283E] transition cursor-pointer whitespace-nowrap shadow-none shrink-0"
                        title={`Feed ${marketDataReport.status === 'DISCONNECTED' ? 'disconnected' : `silent for ${marketDataReport.tickAgeFormatted}`} · Click to open Execution Integrity`}
                      >
                        <span className="w-1.5 h-1.5 rounded-full bg-[#F87171] animate-pulse shrink-0" />
                        <span>
                          {marketDataReport.status === 'DISCONNECTED'
                            ? 'FEED LOST'
                            : `SILENT ${Math.floor(marketDataReport.tickAgeMs / 1000)}S`}
                        </span>
                      </button>
                    )}
                  </div>
                </>
              );
            })()}
          </div>

          {/* Side-by-Side Dual-Timeframe Chart Split (min-h-[300px] Above-the-Fold Mobile + Spacious Desktop Canvas) */}
          <div
            className={`flex-1 min-h-[360px] sm:min-h-[460px] lg:min-h-[500px] min-w-0 max-w-full grid auto-rows-[minmax(100%,auto)] gap-2 pb-1 ${
              chartSplitMode === 'SPLIT' ? 'grid-cols-1 xl:grid-cols-2' : 'grid-cols-1'
            }`}
          >
            {/* Primary Chart Pane (2-Row Institutional Header + Trend & S/R Pivot Levels + Virgin CPR + Anti-Collision Labels) */}
            <div className="min-h-[360px] sm:min-h-[440px] lg:min-h-[480px] flex-1 min-h-full flex flex-col min-w-0">
              <InteractiveChart
                symbol={selectedSymbol}
                onSelectSymbol={setSelectedSymbol}
                markets={markets}
                tradingMode={tradingMode}
                sniperAdx={currentSignal?.adx14}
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
                chartTitleLabel={
                  normalizeStrategyContextId(activeStrategyMode) === 'PA_SNIPER_25'
                    ? 'EXECUTION · $25 PA SNIPER (PURE PA)'
                    : 'EXECUTION · PURE PA · S/R + V-CPR'
                }
                defaultShowCamarilla={normalizeStrategyContextId(activeStrategyMode) !== 'PA_SNIPER_25'}
                defaultShowCpr={normalizeStrategyContextId(activeStrategyMode) !== 'PA_SNIPER_25'}
                defaultShowVirginCpr={normalizeStrategyContextId(activeStrategyMode) !== 'PA_SNIPER_25'}
                defaultShowFib={false}
                camarillaLevels={
                  normalizeStrategyContextId(activeStrategyMode) === 'PA_SNIPER_25'
                    ? undefined
                    : currentSignal?.camarilla
                }
                liveSignalLevels={{
                  direction: signalDirection,
                  entryPrice: effectiveEntry,
                  stopLoss: syncedDisplayStopLoss,
                  tp1: effectiveTp1,
                  tp2: effectiveTp2,
                  tp3: effectiveTp3,
                }}
                stagedTradePreview={stagedChartTradePreview}
                positions={positions}
                onClosePosition={onClosePosition}
                isExpandedPane={chartSplitMode === 'SINGLE'}
                onToggleExpandPane={() =>
                  setChartSplitMode((prev) => (prev === 'SINGLE' ? 'SPLIT' : 'SINGLE'))
                }
                compactProDesk={true}
                onOpenBacktest={onOpenBacktest}
                sniperStrategyMode={activeStrategyMode}
                paSniperOverlay={currentSignal?.paSniper ?? null}
              />
            </div>

            {/* Secondary Chart Pane (Shown in 2-Split Mode, independent timeframe switcher) */}
            {chartSplitMode === 'SPLIT' && (
              <div className="min-h-[360px] sm:min-h-[440px] lg:min-h-[480px] flex-1 min-h-full flex flex-col min-w-0">
                <InteractiveChart
                  symbol={selectedSymbol}
                  onSelectSymbol={setSelectedSymbol}
                  markets={markets}
                  tradingMode={tradingMode}
                  sniperAdx={currentSignal?.adx14}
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
                  stagedTradePreview={stagedChartTradePreview}
                  positions={positions}
                  onClosePosition={onClosePosition}
                  isExpandedPane={false}
                  onToggleExpandPane={() => {
                    setExecTimeframe(macroTimeframe);
                    setChartSplitMode('SINGLE');
                  }}
                  compactProDesk={true}
                  sniperStrategyMode={activeStrategyMode}
                  paSniperOverlay={currentSignal?.paSniper ?? null}
                />
              </div>
            )}
          </div>
        </div>

        {/* -------------------------------------------------------------------
            ZONE 2: RIGHT TABBED EXECUTION RAIL (~32% width -> col-span-12 lg:col-span-4)
            ------------------------------------------------------------------- */}
        <div
          className={`col-span-12 lg:col-span-4 prodesk-rail bg-[#0E1626] border border-[#23324B] rounded-xl flex flex-col min-h-0 min-w-0 max-w-full overflow-hidden shadow-none ${
            mobileWorkspaceTab === 'SNIPER_MICRO' ||
            mobileWorkspaceTab === 'LADDER' ||
            mobileWorkspaceTab === 'GATES' ||
            mobileWorkspaceTab === 'OPTIONS_LAB' ||
            mobileWorkspaceTab === 'MANUAL_ORDER'
              ? 'flex'
              : 'hidden lg:flex'
          }`}
        >
          {/* Top Segmented Switcher: [Sniper] | [Options] | [Manual] */}
          <div
            className={`p-2 bg-[#0E1626] shrink-0 min-w-0 ${
              mobileWorkspaceTab === 'LADDER' || mobileWorkspaceTab === 'GATES' ? 'hidden lg:block' : 'block'
            }`}
          >
            <div className="bg-[#0A101D] border border-[#23324B] rounded-lg p-1 grid grid-cols-3 gap-1">
              <button
                type="button"
                onClick={() => {
                  setRightRailTab('SNIPER_MICRO');
                  setMobileWorkspaceTab('SNIPER_MICRO');
                }}
                className={`min-h-[44px] lg:min-h-[34px] py-1.5 px-2 rounded-md text-xs inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap shadow-none ${
                  rightRailTab === 'SNIPER_MICRO'
                    ? 'bg-[#1B283E] text-[#38BDF8] font-semibold border border-[#23324B]'
                    : 'text-[#94A3B8] hover:text-[#E2E8F0] border border-transparent font-medium'
                }`}
                title={isEma921Mode ? 'Sniper ($15 Micro)' : isPaSniper25Mode ? 'Sniper ($25 PA SNIPER)' : isCamarilla25Mode ? 'Sniper ($25 S/R Pivot)' : 'Sniper ($50 Swing)'}
              >
                <span className="whitespace-nowrap">Sniper</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setRightRailTab('OPTIONS_LAB');
                  setMobileWorkspaceTab('OPTIONS_LAB');
                }}
                className={`min-h-[44px] lg:min-h-[34px] py-1.5 px-2 rounded-md text-xs inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap shadow-none ${
                  rightRailTab === 'OPTIONS_LAB'
                    ? 'bg-[#1B283E] text-[#38BDF8] font-semibold border border-[#23324B]'
                    : 'text-[#94A3B8] hover:text-[#E2E8F0] border border-transparent font-medium'
                }`}
              >
                <span className="whitespace-nowrap">Options</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setRightRailTab('MANUAL_ORDER');
                  setMobileWorkspaceTab('MANUAL_ORDER');
                }}
                className={`min-h-[44px] lg:min-h-[34px] py-1.5 px-2 rounded-md text-xs inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap shadow-none ${
                  rightRailTab === 'MANUAL_ORDER'
                    ? 'bg-[#1B283E] text-[#38BDF8] font-semibold border border-[#23324B]'
                    : 'text-[#94A3B8] hover:text-[#E2E8F0] border border-transparent font-medium'
                }`}
              >
                <span className="whitespace-nowrap">Manual</span>
              </button>
            </div>
          </div>

          {/* Scrollable Right Rail Cockpit Container (Aligned to Chart Bottom Height) */}
          <div className="flex-1 min-h-0 min-w-0 max-w-full overflow-y-auto overflow-x-hidden px-3 pb-3 space-y-2.5">
            {/* TAB 1: SNIPER COCKPIT */}
            {(rightRailTab === 'SNIPER_MICRO' ||
              mobileWorkspaceTab === 'SNIPER_MICRO' ||
              mobileWorkspaceTab === 'LADDER' ||
              mobileWorkspaceTab === 'GATES') &&
              rightRailTab === 'SNIPER_MICRO' && (
                <div className="space-y-2.5 min-w-0 max-w-full">
                  <div className={mobileWorkspaceTab === 'LADDER' || mobileWorkspaceTab === 'GATES' ? 'hidden lg:block' : 'block'}>
                  {(() => {
                    const pairFixedCts = getPairFixedContracts(canonicalSelectedPair);
                    const displayedContracts = isFixedLotsActive ? pairFixedCts : activeLadderContracts;
                    const coinQty = computePairCoinQty(displayedContracts, canonicalSelectedPair);
                    const refPx = cockpitLimitEntryPrice > 0 ? cockpitLimitEntryPrice : liveMarkPrice;
                    const notionalUsd = refPx * coinQty;
                    const estMarginUsd = globalLeverage > 0 ? notionalUsd / globalLeverage : notionalUsd;
                    const slDistUsd = exactCockpitOneR;
                    const oneRRiskUsd = slDistUsd * coinQty;
                    const feeRate = entryOrderType === 'maker_limit' ? 0.0002 : 0.0005;
                    const estFeeUsd = notionalUsd * feeRate * 2 * 1.18;
                    const targetDistance =
                      effectiveEntry > 0 && effectiveTp3 > 0
                        ? Math.abs(effectiveTp3 - effectiveEntry)
                        : slDistUsd * 1.6;
                    const rewardRiskRatio = slDistUsd > 0 ? Math.max(1.0, +(targetDistance / slDistUsd).toFixed(2)) : 1.6;

                    return (
                      <div className="space-y-2.5 min-w-0 max-w-full">
                        {/* 1. Order Type Toggle (Pair Selector lives once in Top Header) */}
                        <div className="flex items-center justify-between gap-2 min-w-0">
                          <div className="flex items-center gap-2 min-w-0 truncate">
                            <span className="text-[11px] font-medium text-[#94A3B8] whitespace-nowrap">
                              Smart Size
                            </span>
                            <span
                              className="font-mono text-[11px] font-semibold text-[#38BDF8] tabular-nums truncate"
                              title={`${displayedContracts} Contracts (${coinQty} ${selectedPairSpec.baseAsset}) · ${isFixedLotsActive ? 'Fixed Lots' : riskCapLabels.titlePrefix}`}
                            >
                              {coinQty} {selectedPairSpec.baseAsset}
                            </span>
                            {!isFixedLotsActive && (
                              <span
                                className={`text-[10px] font-mono tabular-nums whitespace-nowrap ${
                                  riskCapLabels.isRecoveryRiskLocked
                                    ? 'text-[#F59E0B]'
                                    : 'text-[#94A3B8]'
                                }`}
                                title={dailyRiskCap.statusLabel}
                              >
                                ({riskCapLabels.shortBadge})
                              </span>
                            )}
                          </div>

                          <div className="inline-flex items-center bg-[#0A101D] border border-[#23324B] rounded-md p-0.5 font-mono text-[10.5px] shrink-0">
                            <button
                              type="button"
                              onClick={() => void setEntryOrderType('market_immediate')}
                              className={`min-h-[40px] sm:min-h-0 px-2.5 sm:px-2 py-1 rounded transition cursor-pointer ${
                                entryOrderType !== 'maker_limit'
                                  ? 'bg-[#1B283E] text-[#E2E8F0] font-semibold'
                                  : 'text-[#94A3B8] hover:text-[#E2E8F0]'
                              }`}
                              title="Immediate Market Order"
                            >
                              MKT
                            </button>
                            <button
                              type="button"
                              onClick={() => void setEntryOrderType('maker_limit')}
                              className={`min-h-[40px] sm:min-h-0 px-2.5 sm:px-2 py-1 rounded transition cursor-pointer ${
                                entryOrderType === 'maker_limit'
                                  ? 'bg-[#1B283E] text-[#E2E8F0] font-semibold'
                                  : 'text-[#94A3B8] hover:text-[#E2E8F0]'
                              }`}
                              title="Maker Post-Only Limit Order"
                            >
                              LMT
                            </button>
                          </div>
                        </div>

                        {/* 2. Quick Risk (1%R / 1.5%R) & Leverage Bar */}
                        <div className="bg-[#141E30] border border-[#23324B] rounded-lg px-3 py-1.5 flex items-center justify-between gap-2 min-w-0">
                          <span className="text-[10.5px] font-medium text-[#94A3B8] whitespace-nowrap">
                            Risk &amp; Leverage
                          </span>
                          <div className="inline-flex items-center gap-1 font-mono text-[10.5px] shrink-0">
                            <button
                              type="button"
                              disabled={dailyRiskCap.isRecoveryRiskLocked}
                              onClick={() => {
                                setCapitalAllocationMode('risk_margin');
                                setMaxRiskPerTradePct(1);
                              }}
                              className={`min-h-[40px] sm:min-h-0 px-2.5 sm:px-2 py-1 sm:py-0.5 rounded border transition cursor-pointer disabled:opacity-50 ${
                                !isFixedLotsActive && Math.abs(effectiveMaxRiskPct - 1) < 0.05
                                  ? 'bg-[#1B283E] border-[#38BDF8]/50 text-[#38BDF8] font-semibold'
                                  : 'bg-[#0E1626] border-[#23324B] text-[#94A3B8] hover:text-[#E2E8F0]'
                              }`}
                              title="Risk 1.0% of Account Equity per Trade"
                            >
                              1%R
                            </button>
                            <button
                              type="button"
                              disabled={dailyRiskCap.isRecoveryRiskLocked}
                              onClick={() => {
                                setCapitalAllocationMode('risk_margin');
                                setMaxRiskPerTradePct(1.5);
                              }}
                              className={`min-h-[40px] sm:min-h-0 px-2.5 sm:px-2 py-1 sm:py-0.5 rounded border transition cursor-pointer disabled:opacity-50 ${
                                !isFixedLotsActive && Math.abs(effectiveMaxRiskPct - 1.5) < 0.05
                                  ? 'bg-[#1B283E] border-[#38BDF8]/50 text-[#38BDF8] font-semibold'
                                  : 'bg-[#0E1626] border-[#23324B] text-[#94A3B8] hover:text-[#E2E8F0]'
                              }`}
                              title="Risk 1.5% of Account Equity per Trade"
                            >
                              1.5%R
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                const levPresets = [5, 10, 15, 20];
                                const idx = levPresets.indexOf(globalLeverage);
                                const next = levPresets[(idx + 1) % levPresets.length];
                                setGlobalLeverage(next);
                              }}
                              className="min-h-[40px] sm:min-h-0 px-2.5 sm:px-2 py-1 sm:py-0.5 rounded border border-[#23324B] bg-[#0E1626] hover:bg-[#1B283E] text-[#E2E8F0] font-semibold transition cursor-pointer"
                              title="Cycle Global Leverage (5x / 10x / 15x / 20x)"
                            >
                              {globalLeverage}x
                            </button>
                          </div>
                        </div>

                        {/* 3. Est. Margin / 1R SL Risk / Fee Est. Summary Card */}
                        <div className="bg-[#141E30] border border-[#23324B] rounded-lg px-3 py-2 grid grid-cols-3 gap-2 font-mono tabular-nums">
                          <div className="min-w-0">
                            <div className="text-[10px] font-sans text-[#94A3B8] whitespace-nowrap">
                              Est. Margin
                            </div>
                            <div className="text-[12px] font-semibold text-[#E2E8F0] mt-0.5 truncate">
                              ${estMarginUsd.toFixed(2)}
                            </div>
                          </div>
                          <div className="min-w-0">
                            <div className="text-[10px] font-sans text-[#94A3B8] whitespace-nowrap">
                              1R SL Risk
                            </div>
                            <div className="text-[12px] font-semibold text-[#F87171] mt-0.5 truncate">
                              -${oneRRiskUsd.toFixed(2)}
                            </div>
                          </div>
                          <div className="min-w-0 text-right">
                            <div className="text-[10px] font-sans text-[#94A3B8] whitespace-nowrap">
                              Fee Est.
                            </div>
                            <div className="text-[12px] font-semibold text-[#E2E8F0] mt-0.5 truncate">
                              ${estFeeUsd.toFixed(2)}
                            </div>
                          </div>
                        </div>

                        {/* 4. Entry & Initial Stop-Loss Cards */}
                        <div className="grid grid-cols-2 gap-2 font-mono tabular-nums min-w-0">
                          <div className="bg-[#141E30] border border-[#23324B] rounded-lg px-3 py-2.5 min-w-0">
                            <div
                              className="text-[10.5px] font-sans text-[#94A3B8] leading-tight whitespace-nowrap"
                              title={`Entry (${entryOrderType === 'maker_limit' ? 'post_only' : 'market'})`}
                            >
                              Entry · {entryOrderType === 'maker_limit' ? 'Lmt' : 'Mkt'}
                            </div>
                            <div className="text-[15px] font-bold text-[#E2E8F0] mt-1 truncate">
                              {effectiveEntry > 0 ? `$${formatPairPrice(effectiveEntry, canonicalSelectedPair)}` : '---'}
                            </div>
                          </div>

                          <div className="bg-[#141E30] border border-[#23324B] rounded-lg px-3 py-2.5 min-w-0">
                            <div className="flex items-center justify-between gap-1 text-[10.5px] leading-tight">
                              <span className="font-sans text-[#94A3B8] whitespace-nowrap">SL · 1.5x ATR</span>
                              <span className="shrink-0 font-semibold text-[#F87171]">
                                {rewardRiskRatio.toFixed(2)}R+
                              </span>
                            </div>
                            <div className="text-[15px] font-bold text-[#E2E8F0] mt-1 truncate">
                              {syncedDisplayStopLoss > 0
                                ? `$${formatPairPrice(syncedDisplayStopLoss, canonicalSelectedPair)}`
                                : '---'}
                            </div>
                          </div>
                        </div>

                        {/* 4b. Net Profit Objective ($15/$25/$50) + Independent FVG Target + Extended Runner */}
                        <div className="bg-[#141E30] border border-[#23324B] rounded-lg px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-[11px]">
                          <div className="flex items-center gap-2 min-w-0">
                            <span className="text-[#94A3B8] whitespace-nowrap">
                              {isSmcFvgMode ? 'FVG Net Target' : 'Net Profit Target'}
                            </span>
                            <span className="font-mono font-bold text-[#10B981]">
                              ${activeStrategyTargetUsd}
                            </span>
                          </div>

                          <div className="flex items-center gap-1.5">
                            {isSmcFvgMode &&
                              ([15, 25, 50] as const).map((preset) => (
                                <button
                                  key={preset}
                                  type="button"
                                  onClick={() => void setStrategyTargets({ fvgSweepUsd: preset })}
                                  className={`px-2 py-0.5 rounded font-mono text-[10.5px] border transition cursor-pointer ${
                                    Math.round(strategyTargets.fvgSweepUsd) === preset
                                      ? 'bg-[#10B981]/15 border-[#10B981]/60 text-[#10B981] font-semibold'
                                      : 'bg-[#0E1626] border-[#23324B] text-[#94A3B8] hover:text-[#E2E8F0]'
                                  }`}
                                >
                                  ${preset}
                                </button>
                              ))}
                            <button
                              type="button"
                              onClick={() =>
                                void setStrategyTargets({
                                  extendedRunnerEnabled: !strategyTargets.extendedRunnerEnabled,
                                })
                              }
                              title="When OFF (default), STEP 04 exits 100% at your exact Net Profit Target. When ON, holds 100% past target with locked floor."
                              className={`px-2 py-0.5 rounded font-mono text-[10px] border transition cursor-pointer ${
                                strategyTargets.extendedRunnerEnabled
                                  ? 'bg-[#38BDF8]/15 border-[#38BDF8]/60 text-[#38BDF8] font-semibold'
                                  : 'bg-[#0E1626] border-[#23324B] text-[#94A3B8] hover:text-[#E2E8F0]'
                              }`}
                            >
                              RUNNER: {strategyTargets.extendedRunnerEnabled ? 'ON' : 'OFF'}
                            </button>
                            {typeof sniperEngine?.setHarvestWindowPauseEnabled === 'function' && (
                              <button
                                type="button"
                                onClick={() =>
                                  sniperEngine.setHarvestWindowPauseEnabled(
                                    !Boolean(sniperEngine?.harvestWindowPauseEnabled)
                                  )
                                }
                                title="Optional 30m Harvest Transition Pause (:23–:29 / :53–:59 UTC). Default OFF so valid 3/3 setups execute continuously."
                                className={`px-2 py-0.5 rounded font-mono text-[10px] border transition cursor-pointer ${
                                  sniperEngine?.harvestWindowPauseEnabled
                                    ? 'bg-[#F59E0B]/15 border-[#F59E0B]/60 text-[#F59E0B] font-semibold'
                                    : 'bg-[#0E1626] border-[#23324B] text-[#94A3B8] hover:text-[#E2E8F0]'
                                }`}
                              >
                                30M PAUSE: {sniperEngine?.harvestWindowPauseEnabled ? 'ON' : 'OFF'}
                              </button>
                            )}
                          </div>
                        </div>

                        {/* 4c. Active Block / Warning Only (Healthy readiness lives once in Risk Gates badge) */}
                        {(liveExecutionReadiness.severity === 'BLOCK' || liveExecutionReadiness.severity === 'WARN') && (
                          <div
                            className={`rounded-lg border px-3 py-2 text-[11px] min-w-0 ${
                              liveExecutionReadiness.severity === 'BLOCK'
                                ? 'bg-[#0E1626] border-[#F87171]/40 text-[#FCA5A5]'
                                : 'bg-[#0E1626] border-[#F59E0B]/40 text-[#FCD34D]'
                            }`}
                          >
                            <div className="font-semibold leading-tight">
                              {liveExecutionReadiness.headline}
                            </div>
                            <div
                              className="text-[10.5px] text-[#94A3B8] mt-0.5 leading-snug line-clamp-2"
                              title={liveExecutionReadiness.detail}
                            >
                              {liveExecutionReadiness.detail}
                            </div>
                          </div>
                        )}

                        {/* 5. Daily Risk Lockout Guard + High-Contrast Buy / Long & Sell / Short Action Buttons */}
                        <div className="space-y-2 pt-0.5">
                          <DailyLockoutGuardBar
                            lockout={dailyRiskLockout}
                            overrideActive={lockoutOverrideActive}
                            onToggleOverride={() => setLockoutOverrideActive((prev) => !prev)}
                            paperDiagnostics={tradingMode === 'PAPER' ? sniperEngine?.paperDailyGuard : null}
                          />

                          <div className="grid grid-cols-2 gap-2">
                            <button
                              type="button"
                              disabled={Boolean(isManualOrderSubmitting || sniperEngine?.isExecuting || isOrderEntryLocked)}
                              onMouseEnter={() => setStagedPreviewSide('LONG')}
                              onMouseLeave={() => setStagedPreviewSide(null)}
                              onFocus={() => setStagedPreviewSide('LONG')}
                              onBlur={() => setStagedPreviewSide(null)}
                              onClick={() => void handleManualDirectionalOrder('LONG')}
                              className="h-11 md:h-10 px-3 rounded-lg bg-[#10B981] hover:bg-[#34D399] disabled:opacity-50 disabled:cursor-not-allowed text-[#022C22] font-semibold border-0 shadow-none text-xs inline-flex items-center justify-center gap-1.5 transition cursor-pointer active:scale-[0.99]"
                            >
                              <TrendingUp className="w-4 h-4 shrink-0" />
                              <span className="whitespace-nowrap">
                                {isOrderEntryLocked
                                  ? 'Locked'
                                  : isManualOrderSubmitting === 'LONG'
                                  ? 'Routing...'
                                  : 'Buy / Long'}
                              </span>
                            </button>

                            <button
                              type="button"
                              disabled={Boolean(isManualOrderSubmitting || sniperEngine?.isExecuting || isOrderEntryLocked)}
                              onMouseEnter={() => setStagedPreviewSide('SHORT')}
                              onMouseLeave={() => setStagedPreviewSide(null)}
                              onFocus={() => setStagedPreviewSide('SHORT')}
                              onBlur={() => setStagedPreviewSide(null)}
                              onClick={() => void handleManualDirectionalOrder('SHORT')}
                              className="h-11 md:h-10 px-3 rounded-lg bg-[#F87171] hover:bg-[#FCA5A5] disabled:opacity-50 disabled:cursor-not-allowed text-[#1C1C1C] font-semibold border-0 shadow-none text-xs inline-flex items-center justify-center gap-1.5 transition cursor-pointer active:scale-[0.99]"
                            >
                              <TrendingDown className="w-4 h-4 shrink-0" />
                              <span className="whitespace-nowrap">
                                {isOrderEntryLocked
                                  ? 'Locked'
                                  : isManualOrderSubmitting === 'SHORT'
                                  ? 'Routing...'
                                  : 'Sell / Short'}
                              </span>
                            </button>
                          </div>

                          {activeTrade && (
                            <button
                              type="button"
                              onClick={() => {
                                const closeKey =
                                  matchedOpenPerpForSelected
                                    ? resolvePositionCloseKey(matchedOpenPerpForSelected)
                                    : activeTrade.positionId || activeTrade.symbol || canonicalSelectedPair;
                                void onClosePosition(closeKey, 'Manual Pro-Desk Close', {
                                  symbol: canonicalSelectedPair,
                                });
                              }}
                              className="w-full h-11 md:h-8 px-3 rounded-lg text-[11px] font-semibold uppercase tracking-wider inline-flex items-center justify-center gap-1.5 bg-[#141E30] hover:bg-[#1B283E] border border-[#F87171]/50 text-[#F87171] shadow-none transition cursor-pointer"
                            >
                              <XCircle className="w-3.5 h-3.5" />
                              <span>Close Active Position ({canonicalSelectedPair})</span>
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })()}
                  </div>

                  {/* Profit Ladder */}
                  <div className={mobileWorkspaceTab === 'GATES' ? 'hidden lg:block' : 'block'}>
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
                    limitEntryPrice={cockpitLimitEntryPrice}
                    initialStopLoss={cockpitInitialStopLossPrice}
                    stopLossPrice={cockpitStopLossPrice}
                    entryPrice={cockpitLimitEntryPrice}
                    markPrice={liveMarkPrice}
                    stopLoss={cockpitInitialStopLossPrice}
                    activeStopLoss={activeTrade?.currentStopLoss || cockpitStopLossPrice}
                    size={
                      activeTrade?.lotSize ||
                      computePairCoinQty(activeLadderContracts, canonicalSelectedPair)
                    }
                    contracts={activeLadderContracts}
                    strategyType={activeLadderStrategyType}
                    strategyTargetUsd={activeStrategyTargetUsd}
                    extendedRunnerEnabled={Boolean(strategyTargets?.extendedRunnerEnabled)}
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
                    collapsibleSteps={mobileWorkspaceTab !== 'LADDER'}
                    defaultStepsExpanded={false}
                  />
                  </div>

                  {/* RISK GATES & ANTI-CHASE GUARD (Dark-Glass Institutional Panel) */}
                  <div className={`bg-[#141E30] border border-[#23324B] rounded-xl shadow-none p-3 space-y-2 min-w-0 max-w-full trading-card ${mobileWorkspaceTab === 'LADDER' ? 'hidden lg:block' : 'block'}`}>
                    {/* 1. Header & Active Strategy Badge + Live Status Pill + Compact/Detailed Toggle */}
                    <div className="flex flex-wrap items-center justify-between gap-2 min-w-0">
                      <div className="flex items-center gap-2 min-w-0">
                        <ShieldCheck className="w-4 h-4 text-[#38BDF8] shrink-0" />
                        <span
                          className="text-[11px] font-bold uppercase tracking-wider text-slate-100 truncate"
                          title="Risk Gates & Anti-Chase Guard"
                        >
                          Risk Gates &amp; Anti-Chase Guard
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                        <span
                          className="px-2 py-0.5 rounded-md border border-[#23324B] bg-[#0E1626] text-[10px] font-mono font-bold text-[#38BDF8] whitespace-nowrap"
                          title={activeStrategyContext.contextTitle}
                        >
                          {unifiedGatesRes.strategyBadge}
                        </span>
                        <span
                          className={`px-2 py-0.5 rounded-md border text-[10px] font-mono font-semibold tabular-nums whitespace-nowrap ${
                            unifiedGatesRes.overallStatus === 'PASSED'
                              ? 'bg-[#0E1626] border-[#23324B] text-[#10B981]'
                              : unifiedGatesRes.overallStatus === 'BLOCKED'
                              ? 'bg-[#0E1626] border-[#23324B] text-[#F87171]'
                              : 'bg-[#0E1626] border-[#23324B] text-[#F59E0B]'
                          }`}
                          title={unifiedGatesRes.statusBannerLabel}
                        >
                          {unifiedGatesRes.overallStatus === 'BLOCKED'
                            ? `${riskGatesPassedCount}/${requiredRiskGatesCount} BLOCKED${unifiedGatesRes.blockCode ? ` · ${unifiedGatesRes.blockCode}` : ''}`
                            : `${riskGatesPassedCount}/${requiredRiskGatesCount} ${signalDirection}`}
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            setRiskGatesViewMode((prev) => (prev === 'COMPACT' ? 'DETAILED' : 'COMPACT'))
                          }
                          className="px-2 py-0.5 rounded-md bg-[#0E1626] hover:bg-[#1B283E] border border-[#23324B] text-[10px] font-mono text-slate-300 transition cursor-pointer whitespace-nowrap"
                          title="Switch between single-row Compact view and Detailed gate breakdown"
                        >
                          {riskGatesViewMode === 'COMPACT' ? 'Compact' : 'Detailed'}
                        </button>
                      </div>
                    </div>

                    {/* Horizontal Gate Progress Bar */}
                    {(() => {
                      const visibleRiskGates = riskGates;
                      return (
                        <>
                          <div
                            className={`grid gap-1 h-1.5 ${
                              visibleRiskGates.length === 3
                                ? 'grid-cols-3'
                                : visibleRiskGates.length === 4
                                ? 'grid-cols-4'
                                : visibleRiskGates.length === 12
                                ? 'grid-cols-12'
                                : 'grid-cols-7'
                            }`}
                            aria-label={`${visibleRiskGates.length}-gate readiness progress`}
                          >
                            {visibleRiskGates.map((gate) => (
                              <div
                                key={`seg-${gate.id}`}
                                title={`${gate.index} ${gate.label}: ${gate.readout}`}
                                className={`h-full rounded-full transition-colors duration-300 ${
                                  gate.status === 'PASSED'
                                    ? 'bg-[#10B981]'
                                    : gate.status === 'BLOCKED'
                                    ? 'bg-[#F87171]'
                                    : 'bg-[#F59E0B]/60'
                                }`}
                              />
                            ))}
                          </div>

                          {/* $25 PA SNIPER — Pure Price Action Telemetry Strip (Zero Indicators) */}
                          {isPaSniper25Mode && currentSignal?.paSniper && (() => {
                            const pa = currentSignal.paSniper;
                            const regTone =
                              pa.regime === 'TRENDING_BULLISH' || pa.regime === 'TRENDING_BEARISH'
                                ? 'text-[#F87171] border-[#F87171]/40 bg-[#F87171]/10'
                                : pa.pathway === 'RANGE_REVERSAL'
                                ? 'text-[#10B981] border-[#10B981]/40 bg-[#10B981]/10'
                                : pa.pathway === 'TREND_EXHAUSTION'
                                ? 'text-[#38BDF8] border-[#38BDF8]/40 bg-[#38BDF8]/10'
                                : 'text-[#F59E0B] border-[#F59E0B]/40 bg-[#F59E0B]/10';
                            const scoreTotal = Number(pa.score?.total ?? 0);
                            const pdZone = pa.structure15m?.dealingRange?.zone || pa.structure4h?.dealingRange?.zone || '—';
                            return (
                              <div className="mb-2 rounded border border-[#23324B] bg-[#0B1220] p-2 text-[10px] font-mono space-y-1.5">
                                <div className="flex items-center justify-between gap-2">
                                  <span className="font-semibold text-slate-200">$25 PA SNIPER · PURE PA</span>
                                  <span className={`px-1.5 py-0.5 rounded border text-[9px] font-semibold tracking-wide ${regTone}`}>
                                    {pa.regime} · {scoreTotal}/100 ({pa.score?.tier || 'REJECT'})
                                  </span>
                                </div>
                                <div className="grid grid-cols-3 gap-x-2 gap-y-1 text-[9.5px] tabular-nums">
                                  <div className="text-slate-400">
                                    4H/1H: <span className="text-slate-100">{pa.structure4h?.bias || '—'}/{pa.structure1h?.bias || '—'}</span>
                                  </div>
                                  <div className="text-slate-400">
                                    PD Zone: <span className="text-slate-100">{pdZone}</span>
                                  </div>
                                  <div className="text-slate-400">
                                    Sweep: <span className={pa.sweep?.detected ? 'text-[#10B981]' : 'text-slate-500'}>{pa.sweep?.detected ? `${pa.sweep.direction} ✓` : 'NO'}</span>
                                  </div>
                                  <div className="text-slate-400">
                                    BOS/CHoCH: <span className={pa.bosChochValid ? 'text-[#10B981]' : 'text-slate-500'}>{pa.bosChochValid ? 'CONFIRMED ✓' : 'NO'}</span>
                                  </div>
                                  <div className="text-slate-400">
                                    Disp: <span className={pa.displacement?.detected ? 'text-[#10B981]' : 'text-slate-500'}>{pa.displacement?.detected ? `${pa.displacement.direction} ✓` : 'NO'}</span>
                                  </div>
                                  <div className="text-slate-400 truncate">
                                    FVG: <span className={pa.fvgRetestValid ? 'text-[#10B981]' : 'text-slate-500'}>{pa.activeFvg ? `${pa.activeFvg.mitigationPct?.toFixed(0) ?? 0}%` : 'NONE'}</span>
                                  </div>
                                </div>
                                <div className="flex items-center justify-between gap-2 pt-1 border-t border-[#1E293B] text-[9.5px]">
                                  <span className="text-slate-400 truncate">
                                    5M Close: <span className="text-slate-200">{pa.lastClosed5mTimeMs ? new Date(pa.lastClosed5mTimeMs).toISOString().slice(11, 16) + 'Z' : '—'}</span>
                                  </span>
                                  <span className={pa.direction === 'LONG' ? 'text-[#10B981]' : pa.direction === 'SHORT' ? 'text-[#F87171]' : 'text-[#F59E0B]'}>
                                    {pa.direction !== 'NEUTRAL' && pa.verdict === 'QUALIFIED' ? `${pa.direction} READY` : pa.hardNoTradeReasons?.[0] || 'WAITING'}
                                  </span>
                                </div>
                              </div>
                            );
                          })()}

                          {/* Legacy $25 SNAPBACK V2 Dual-Regime Telemetry Strip */}
                          {isCamarilla25Mode && currentSignal?.camarillaSnapback?.snapbackV2 && (() => {
                            const v2 = currentSignal.camarillaSnapback.snapbackV2;
                            const regTone =
                              v2.operatingRegime === 'HIGH_VOLATILITY_NO_TRADE'
                                ? 'text-[#F87171] border-[#F87171]/40 bg-[#F87171]/10'
                                : v2.operatingRegime === 'RANGE_REVERSAL'
                                ? 'text-[#10B981] border-[#10B981]/40 bg-[#10B981]/10'
                                : v2.operatingRegime === 'TREND_EXHAUSTION'
                                ? 'text-[#38BDF8] border-[#38BDF8]/40 bg-[#38BDF8]/10'
                                : 'text-[#F59E0B] border-[#F59E0B]/40 bg-[#F59E0B]/10';
                            return (
                              <div className="mb-2 rounded border border-[#23324B] bg-[#0B1220] p-2 text-[10px] font-mono space-y-1.5">
                                <div className="flex items-center justify-between gap-2">
                                  <span className="font-semibold text-slate-200">$25 S/R PIVOT</span>
                                  <span className={`px-1.5 py-0.5 rounded border text-[9px] font-semibold tracking-wide ${regTone}`}>
                                    {v2.operatingRegimeLabel}
                                  </span>
                                </div>
                                <div className="grid grid-cols-3 gap-x-2 gap-y-1 text-[9.5px] tabular-nums">
                                  <div className="text-slate-400">
                                    ADX(14): <span className="text-slate-100">{Number(v2.adx14 || 0).toFixed(1)}</span>
                                  </div>
                                  <div className="text-slate-400">
                                    RSI(14): <span className="text-slate-100">{Number(v2.rsi14 || 0).toFixed(1)}</span>
                                  </div>
                                  <div className="text-slate-400 truncate">
                                    L3/H3:{' '}
                                    <span className="text-slate-100">
                                      {v2.l3 > 0 ? v2.l3.toFixed(0) : '—'}/{v2.h3 > 0 ? v2.h3.toFixed(0) : '—'}
                                    </span>
                                  </div>
                                  <div className="text-slate-400">
                                    Sweep:{' '}
                                    <span className={v2.liquiditySweep?.detected ? 'text-[#10B981]' : 'text-slate-500'}>
                                      {v2.liquiditySweep?.detected ? `${v2.liquiditySweep.direction}${v2.liquiditySweep.rejectedBackInside ? ' ✓' : ''}` : 'NO'}
                                    </span>
                                  </div>
                                  <div className="text-slate-400">
                                    Disp:{' '}
                                    <span className={v2.displacement?.confirmed ? 'text-[#10B981]' : 'text-slate-500'}>
                                      {v2.displacement?.confirmed ? `${v2.displacement.direction} ✓` : 'NO'}
                                    </span>
                                  </div>
                                  <div className="text-slate-400">
                                    CHoCH:{' '}
                                    <span className={v2.choch?.confirmed ? 'text-[#10B981]' : 'text-slate-500'}>
                                      {v2.choch?.confirmed ? `${v2.choch.direction} ✓` : 'NO'}
                                    </span>
                                  </div>
                                </div>
                                <div className="flex items-center justify-between gap-2 pt-1 border-t border-[#1E293B] text-[9.5px]">
                                  <span className="text-slate-400 truncate">
                                    Entry: <span className={v2.entryApproved ? 'text-[#10B981]' : 'text-[#F59E0B]'}>{v2.entryValidationLabel}</span>
                                  </span>
                                  <span className="text-slate-400 shrink-0">
                                    Risk: <span className={v2.riskValidationPassed ? 'text-[#10B981]' : 'text-[#F87171]'}>{v2.riskValidationLabel}</span>
                                  </span>
                                </div>
                                {v2.blockReason && (
                                  <div className="text-[9.5px] text-[#F87171]/90 truncate" title={v2.blockReason}>
                                    Block: {v2.blockReason}
                                  </div>
                                )}
                              </div>
                            );
                          })()}

                          {/* Structured Active Gate Checklist Rows */}
                          <div className="divide-y divide-[#23324B] min-w-0">
                            {visibleRiskGates.map((gate) => (
                              <div key={gate.id} className="py-1.5 first:pt-0.5 last:pb-0.5 min-w-0">
                                <div className="flex items-center justify-between gap-2 min-w-0">
                                  <div className="flex items-center gap-1.5 min-w-0">
                                    <span className="font-mono text-[10px] text-slate-500 tabular-nums shrink-0">
                                      {gate.index} ·
                                    </span>
                                    {gate.status === 'PASSED' ? (
                                      <CheckCircle2 className="w-3.5 h-3.5 text-[#10B981] shrink-0" />
                                    ) : gate.status === 'BLOCKED' ? (
                                      <XCircle className="w-3.5 h-3.5 text-[#F87171] shrink-0" />
                                    ) : (
                                      <Clock className="w-3.5 h-3.5 text-[#F59E0B] shrink-0" />
                                    )}
                                    <span
                                      className="text-[11px] font-medium text-slate-200 truncate"
                                      title={`${gate.index} · ${gate.label}`}
                                    >
                                      {gate.label}
                                    </span>
                                  </div>

                                  <span
                                    className={`font-mono text-[10px] tabular-nums px-1.5 py-0.5 rounded border shrink-0 max-w-[58%] sm:max-w-[64%] truncate ${
                                      gate.status === 'PASSED'
                                        ? 'bg-[#0E1626] border-[#23324B] text-[#10B981]'
                                        : gate.status === 'BLOCKED'
                                        ? 'bg-[#0E1626] border-[#23324B] text-[#F87171]'
                                        : 'bg-[#0E1626] border-[#23324B] text-[#F59E0B]'
                                    }`}
                                    title={gate.detail}
                                  >
                                    {gate.readout}
                                  </span>
                                </div>

                                {(gate as any).pullbackTargetText && (
                                  <div className="pl-7 pt-0.5 pb-0.5 text-[10px] font-mono tabular-nums">
                                    <span className={gate.status === 'PASSED' ? 'text-[#10B981] font-semibold' : 'text-[#F59E0B] font-semibold'}>
                                      {(gate as any).pullbackTargetText}
                                    </span>
                                  </div>
                                )}

                                {riskGatesViewMode === 'DETAILED' && (
                                  <div className="pl-7 pt-1 text-[10px] font-mono text-slate-400 leading-snug">
                                    {gate.detail}
                                  </div>
                                )}
                              </div>
                            ))}
                          </div>

                          {unifiedGatesRes.overallStatus === 'BLOCKED' && unifiedGatesRes.blockReason && (
                            <div
                              className="pt-1.5 border-t border-[#23324B] text-[10px] font-mono text-[#F87171] truncate"
                              title={unifiedGatesRes.blockReason}
                            >
                              {unifiedGatesRes.blockReason}
                            </div>
                          )}
                        </>
                      );
                    })()}
                  </div>
                </div>
              )}

            {/* TAB 2: OPTIONS (Compact 3-panel right rail view) */}
            {rightRailTab === 'OPTIONS_LAB' && (
              <div className="min-w-0 max-w-full overflow-x-hidden">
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
                  sidebarCompact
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
        className={`prodesk-drawer bg-[#060B14] border border-[#23324B] rounded-xl flex flex-col shrink-0 transition-all duration-200 overflow-hidden min-w-0 max-w-full trading-card shadow-none ${
          isDrawerCollapsed
            ? 'h-auto min-h-10'
            : 'h-auto max-h-[540px] md:h-[225px] md:max-h-none lg:h-[196px]'
        } ${mobileWorkspaceTab === 'POSITIONS_DRAWER' ? 'flex max-h-[600px]' : 'flex'}`}
      >
        {/* Docked Bottom Drawer Header Bar */}
        <div className="min-h-10 h-auto py-1.5 px-3 border-b border-[#23324B] flex flex-wrap items-center justify-between gap-1.5 shrink-0 min-w-0 max-w-full bg-[#0E1626]">
          {/* Left: 4 Telemetry Drawer Tabs */}
          <div className="flex flex-wrap items-center gap-1 min-w-0">
            <button
              type="button"
              onClick={() => {
                setBottomDrawerTab('LIVE_POSITIONS');
                setIsDrawerCollapsed(false);
              }}
              className={`px-2.5 py-1 rounded-lg text-[11px] font-bold inline-flex items-center gap-1.5 transition cursor-pointer whitespace-nowrap shadow-none ${
                bottomDrawerTab === 'LIVE_POSITIONS' && !isDrawerCollapsed
                  ? 'bg-[#1B283E] text-[#38BDF8] border border-[#23324B]'
                  : 'text-slate-400 hover:text-white border border-transparent'
              }`}
            >
              <Activity className="w-3.5 h-3.5 text-[#38BDF8]" />
              <span>Live Positions &amp; Legs</span>
              <span className="px-1.5 py-0.2 rounded-full bg-[#141E30] border border-[#23324B] text-[10px] font-mono-numbers text-[#38BDF8]">
                {positions.length}
              </span>
            </button>

            <button
              type="button"
              onClick={() => {
                setBottomDrawerTab('PAIR_MATRIX');
                setIsDrawerCollapsed(false);
              }}
              className={`px-2.5 py-1 rounded-lg text-[11px] font-bold inline-flex items-center gap-1.5 transition cursor-pointer whitespace-nowrap shadow-none ${
                bottomDrawerTab === 'PAIR_MATRIX' && !isDrawerCollapsed
                  ? 'bg-[#1B283E] text-[#38BDF8] border border-[#23324B]'
                  : 'text-slate-400 hover:text-white border border-transparent'
              }`}
              data-testid="tab-pair-matrix"
            >
              <Activity className="w-3.5 h-3.5 text-[#10B981]" />
              <span>Pair Matrix</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setBottomDrawerTab('EXECUTION_INTEGRITY');
                setIsDrawerCollapsed(false);
              }}
              className={`px-2.5 py-1 rounded-lg text-[11px] font-bold inline-flex items-center gap-1.5 transition cursor-pointer whitespace-nowrap shadow-none ${
                bottomDrawerTab === 'EXECUTION_INTEGRITY' && !isDrawerCollapsed
                  ? 'bg-[#1B283E] text-[#38BDF8] border border-[#23324B]'
                  : 'text-slate-400 hover:text-white border border-transparent'
              }`}
            >
              <Cpu className="w-3.5 h-3.5 text-[#38BDF8]" />
              <span>Execution Integrity</span>
              <span className={`px-1.5 py-0.2 rounded-full text-[9.5px] font-mono-numbers font-bold uppercase ${marketDataReport.badgeClass}`}>
                {marketDataReport.status}
              </span>
            </button>

            <button
              type="button"
              onClick={() => {
                setBottomDrawerTab('SNIPER_AUDIT_LOG');
                setIsDrawerCollapsed(false);
              }}
              className={`px-2.5 py-1 rounded-lg text-[11px] font-bold inline-flex items-center gap-1.5 transition cursor-pointer whitespace-nowrap shadow-none ${
                bottomDrawerTab === 'SNIPER_AUDIT_LOG' && !isDrawerCollapsed
                  ? 'bg-[#1B283E] text-[#38BDF8] border border-[#23324B]'
                  : 'text-slate-400 hover:text-white border border-transparent'
              }`}
            >
              <Terminal className="w-3.5 h-3.5 text-[#10B981]" />
              <span>Sniper Audit Log</span>
              <span className="px-1.5 py-0.2 rounded-full bg-[#141E30] border border-[#23324B] text-[10px] font-mono-numbers text-slate-300">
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
              className={`px-2.5 py-1 rounded-lg text-[11px] font-bold inline-flex items-center gap-1.5 transition cursor-pointer whitespace-nowrap shadow-none ${
                bottomDrawerTab === 'TRADE_HISTORY' && !isDrawerCollapsed
                  ? 'bg-[#1B283E] text-[#38BDF8] border border-[#23324B]'
                  : 'text-slate-400 hover:text-white border border-transparent'
              }`}
            >
              <History className="w-3.5 h-3.5 text-[#38BDF8]" />
              <span>Trade History</span>
              <span className="px-1.5 py-0.2 rounded-full bg-[#141E30] border border-[#23324B] text-[10px] font-mono-numbers text-slate-300">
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
              className="px-2.5 py-1 rounded-lg bg-[#141E30] hover:bg-[#1B283E] disabled:opacity-50 border border-[#F87171]/50 text-[#F87171] text-[10.5px] inline-flex items-center gap-1.5 uppercase tracking-wider font-extrabold cursor-pointer shadow-none transition"
              title="Market Close All Open Positions on Delta Exchange India"
            >
              <ShieldAlert className="w-3 h-3" />
              <span>Close All Positions</span>
            </button>

            <button
              type="button"
              onClick={() => setIsDrawerCollapsed((prev) => !prev)}
              className="p-1 rounded-lg bg-[#141E30] hover:bg-[#1B283E] border border-[#23324B] text-slate-300 cursor-pointer shadow-none"
              title={isDrawerCollapsed ? 'Expand Telemetry Drawer' : 'Collapse Telemetry Drawer'}
            >
              {isDrawerCollapsed ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
            </button>
          </div>
        </div>

        {/* Docked Bottom Drawer Body */}
        {!isDrawerCollapsed && (
          <div className="flex-1 min-h-0 overflow-y-auto p-2.5 bg-[#060B14]">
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
                  <>
                    {/* MOBILE (< 768px) STACKED POSITION CARDS — Grouped Options Strategies + Perpetuals */}
                    <div className="md:hidden space-y-2 min-w-0 max-w-full">
                      {displayPositionItems.map((item) => {
                        if (item.kind === 'OPTION_GROUP') {
                          const isExpanded = Boolean(expandedStrategyGroups[`mob-open-${item.groupKey}`]);
                          const groupPnlDual = deriveDualCurrencyPnl(item.totalUpnlUsd, liveUsdInrRate || 85);
                          return (
                            <div
                              key={`mob-opt-grp-${item.groupKey}`}
                              className="rounded-xl border border-[#23324B] bg-[#141E30] p-3 space-y-2.5 min-w-0 max-w-full cursor-pointer shadow-none"
                              onClick={(e) => {
                                if ((e.target as HTMLElement).closest('button')) return;
                                toggleStrategyGroup(`mob-open-${item.groupKey}`);
                              }}
                            >
                              <div className="flex items-start justify-between gap-2 min-w-0">
                                <div className="min-w-0">
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    <span className="text-xs font-extrabold text-white">
                                      {item.strategyName.toUpperCase()} · {item.underlying} {item.expiryFormatted} ({item.legs.length} LEGS)
                                    </span>
                                  </div>
                                  <div className="text-[10px] text-slate-400 mt-0.5 break-all">
                                    {item.netEntryLabel} · <PositionDurationCounter openedAt={item.earliestOpenedAt} compact />
                                  </div>
                                </div>
                                <div className={`text-right font-mono tabular-nums shrink-0 ${getPnlColorClass(item.totalUpnlUsd)}`}>
                                  <div className="text-xs font-extrabold leading-tight">{groupPnlDual.inrText}</div>
                                  <div className="text-[10px] opacity-85 leading-tight">{groupPnlDual.usdText}</div>
                                </div>
                              </div>

                              <div className="flex flex-wrap items-center justify-between gap-1.5 pt-1.5 border-t border-[#23324B] text-[10px]">
                                <span className="px-1.5 py-0.5 rounded bg-[#1B283E] border border-[#23324B] text-[#10B981] font-bold">
                                  SL: NONE (DEFINED RISK)
                                </span>
                                <button
                                  type="button"
                                  onClick={() => toggleStrategyGroup(`mob-open-${item.groupKey}`)}
                                  className="inline-flex items-center gap-1 text-[#38BDF8] font-bold cursor-pointer"
                                >
                                  {isExpanded ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                                  <span>{isExpanded ? 'Hide Legs' : `Show Legs (${item.legs.length}) ▼`}</span>
                                </button>
                              </div>

                              {isExpanded && (
                                <div className="space-y-1.5 pt-1 border-t border-[#23324B]">
                                  {item.legs.map((leg) => {
                                    const legPnl = Number(leg.unrealisedPnl ?? leg.unrealized_pnl ?? 0);
                                    const legDual = deriveDualCurrencyPnl(legPnl, liveUsdInrRate || 85);
                                    return (
                                      <div
                                        key={`mob-opt-leg-${leg.id}`}
                                        className="flex items-center justify-between gap-2 px-2 py-1.5 rounded-lg bg-[#0E1626] border border-[#23324B] text-[10px]"
                                      >
                                        <div className="min-w-0">
                                          <div className="font-bold text-white truncate">└─ {leg.symbol}</div>
                                          <div className="text-slate-400">
                                            {leg.side} {leg.leverage}x · {leg.contracts ?? leg.size} cts · ${Number(leg.entryPrice).toFixed(2)} → ${Number(leg.markPrice).toFixed(2)}
                                          </div>
                                        </div>
                                        <div className={`font-bold tabular-nums shrink-0 ${getPnlColorClass(legPnl)}`}>
                                          {legDual.inrText}
                                        </div>
                                      </div>
                                    );
                                  })}
                                </div>
                              )}

                              <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[#23324B]">
                                <span className="text-[10px] text-slate-400">
                                  Margin: ${item.totalMargin.toFixed(2)}
                                </span>
                                <button
                                  type="button"
                                  onClick={() => void handleCloseEntireStrategy(item.strategyGroupId, item.strategyName, item.legs)}
                                  disabled={closingStrategyGroupKey === item.strategyGroupId}
                                  className="rounded-lg bg-[#141E30] hover:bg-[#1B283E] border border-[#F87171]/50 text-[#F87171] text-[11px] font-semibold min-h-[44px] px-4 w-full sm:w-auto cursor-pointer shadow-none"
                                >
                                  {closingStrategyGroupKey === item.strategyGroupId ? 'Closing All Legs...' : 'Close All Legs'}
                                </button>
                              </div>
                            </div>
                          );
                        }

                        const pos = item.pos;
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
                              symbol: normalizePairKey(rowSymUp),
                              stopLoss: displayRowSl ?? undefined,
                              strategyType: activeLadderStrategyType,
                              usdInrRate: liveUsdInrRate,
                            })
                          : null;
                        const displayRowTp = !isRowOption && rowStrategyLevels
                          ? rowStrategyLevels.tp3
                          : Number(pos.takeProfit || 0) > 0
                          ? Number(pos.takeProfit)
                          : null;
                        const targetPerpSym = resolvePerpSymbolFromPosition(pos);
                        const isRowActiveOnChart =
                          toAppCanonicalSymbol(selectedSymbol) === targetPerpSym;

                        return (
                          <div
                            key={`mob-pos-${pos.id}`}
                            onClick={() => setSelectedSymbol(targetPerpSym)}
                            className={`rounded-xl border p-3 space-y-2 min-w-0 max-w-full cursor-pointer transition shadow-none ${
                              isRowActiveOnChart
                                ? 'bg-[#1B283E] border-[#38BDF8]/50'
                                : 'bg-[#141E30] border-[#23324B]'
                            }`}
                          >
                            {/* Top Row: Symbol + Side/Lev + Synced UPNL */}
                            <div className="flex items-start justify-between gap-2 min-w-0">
                              <div className="flex items-center gap-1.5 min-w-0">
                                {isRowActiveOnChart && (
                                  <span className="w-1.5 h-1.5 rounded-full bg-[#38BDF8] shrink-0" />
                                )}
                                <span className="text-xs font-extrabold text-white truncate">
                                  {pos.rawSymbol || pos.symbol}
                                </span>
                                <span
                                  className={`px-1.5 py-0.5 rounded text-[9.5px] font-extrabold shrink-0 ${getSideColorClasses(pos.side).badge}`}
                                >
                                  {pos.side} {pos.leverage}x
                                </span>
                              </div>
                              <div className={`text-right font-mono tabular-nums shrink-0 ${getPnlColorClass(pnlUsd)}`}>
                                <div className="text-xs font-extrabold leading-tight">{rowPnlDual.inrText}</div>
                                <div className="text-[10px] opacity-85 leading-tight">{rowPnlDual.usdText}</div>
                              </div>
                            </div>

                            {/* Middle 2-Col Grid: Entry -> Mark + Size / SL-TP + Duration */}
                            <div className="grid grid-cols-2 gap-2 pt-1.5 border-t border-[#23324B] text-[11px] font-mono tabular-nums">
                              <div className="min-w-0">
                                <div className="text-[9.5px] uppercase text-slate-500 font-sans">Entry → Mark</div>
                                <div className="text-slate-200 font-semibold truncate">
                                  ${Number(pos.entryPrice).toLocaleString(undefined, { maximumFractionDigits: 4 })}{' '}
                                  <span className="text-slate-500">→</span>{' '}
                                  <span className="text-[#38BDF8]">
                                    ${Number(pos.markPrice).toLocaleString(undefined, { maximumFractionDigits: 4 })}
                                  </span>
                                </div>
                              </div>
                              <div className="min-w-0 text-right">
                                <div className="text-[9.5px] uppercase text-slate-500 font-sans">Size · Age</div>
                                <div className="text-slate-200 font-semibold inline-flex items-center justify-end gap-1.5">
                                  <span>{pos.contracts ? `${pos.contracts} cts` : pos.size}</span>
                                  <span className="text-slate-600">·</span>
                                  <PositionDurationCounter openedAt={pos.openedAt} compact />
                                </div>
                              </div>
                            </div>

                            {/* Bottom Row: SL/TP + Action Buttons */}
                            <div
                              className="flex items-center justify-between gap-2 pt-1.5 border-t border-[#23324B]"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <div className="text-[10px] font-mono tabular-nums truncate min-w-0">
                                {isRowOption ? (
                                  <span className="text-[#10B981] font-bold">
                                    SL: NONE (DEFINED RISK / EXPIRY)
                                  </span>
                                ) : (
                                  <>
                                    <span className="text-slate-500 mr-1">SL/TP:</span>
                                    <span className="text-[#F87171]">
                                      {displayRowSl ? `$${Number(displayRowSl).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 4 })}` : '—'}
                                    </span>
                                    <span className="text-slate-600 mx-1">/</span>
                                    <span className="text-[#10B981]">
                                      {displayRowTp ? `$${Number(displayRowTp).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 4 })}` : '—'}
                                    </span>
                                  </>
                                )}
                              </div>
                              <div className="flex items-center gap-1.5 shrink-0">
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    onAutoHedge(pos.symbol);
                                  }}
                                  className="min-h-[44px] px-3.5 rounded-lg bg-[#1B283E] hover:bg-[#23324B] border border-[#23324B] text-[#38BDF8] text-[11px] font-bold cursor-pointer shadow-none"
                                >
                                  Hedge
                                </button>
                                <button
                                  type="button"
                                  disabled={Boolean(closingRowKeys[resolvePositionCloseKey(pos)])}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    void handleCloseSingleRow(pos);
                                  }}
                                  className="min-h-[44px] px-3.5 rounded-lg bg-[#141E30] hover:bg-[#1B283E] border border-[#F87171]/50 text-[#F87171] text-[11px] font-bold cursor-pointer shadow-none disabled:opacity-60 disabled:cursor-wait"
                                >
                                  {closingRowKeys[resolvePositionCloseKey(pos)] ? 'Closing…' : 'Close'}
                                </button>
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>

                    {/* DESKTOP (>= 768px) FULL ALIGNED POSITIONS TABLE */}
                    <div className="hidden md:block overflow-x-auto">
                      <table className="w-full text-left border-collapse text-[11px] font-mono-numbers">
                        <thead>
                          <tr className="border-b border-[#23324B] text-[10px] uppercase text-slate-400">
                            <th className="py-1.5 px-2">Contract</th>
                            <th className="py-1.5 px-2">Side / Lev</th>
                            <th className="py-1.5 px-2">Size</th>
                            <th className="py-1.5 px-2">Entry</th>
                            <th className="py-1.5 px-2">Live Mark</th>
                            <th className="py-1.5 px-2">SL / TP</th>
                            <th className="py-1.5 px-2">Duration</th>
                            <th className="py-1.5 px-2">Synced UPNL (INR / USD)</th>
                            <th className="py-1.5 px-2 text-right">Actions</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[#23324B]">
                          {displayPositionItems.map((item) => {
                            if (item.kind === 'OPTION_GROUP') {
                              const isExpanded = Boolean(expandedStrategyGroups[`desk-open-${item.groupKey}`]);
                              const groupDual = deriveDualCurrencyPnl(item.totalUpnlUsd, liveUsdInrRate || 85);
                              return (
                                <React.Fragment key={`desk-opt-grp-${item.groupKey}`}>
                                  <tr
                                    onClick={(e) => {
                                      if ((e.target as HTMLElement).closest('button')) return;
                                      toggleStrategyGroup(`desk-open-${item.groupKey}`);
                                    }}
                                    className="bg-[#141E30] cursor-pointer"
                                  >
                                    <td className="py-2 px-2 font-extrabold text-white max-w-[220px] truncate">
                                      <div className="inline-flex items-center gap-1.5">
                                        <span className="w-4 h-4 rounded-full bg-[#1B283E] border border-[#23324B] text-[#38BDF8] inline-flex items-center justify-center text-[10px] shrink-0">
                                          {isExpanded ? '▼' : '▶'}
                                        </span>
                                        <span className="truncate">{item.strategyName.toUpperCase()} · {item.underlying} {item.expiryFormatted} ({item.legs.length} LEGS)</span>
                                      </div>
                                    </td>
                                    <td className="py-2 px-2">
                                      <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-[#1B283E] border border-[#23324B] text-[#10B981] whitespace-nowrap">
                                        {item.netEntryLabel}
                                      </span>
                                    </td>
                                    <td className="py-2 px-2 text-slate-200">{item.totalContracts} cts</td>
                                    <td className="py-2 px-2 text-slate-300">—</td>
                                    <td className="py-2 px-2 text-[#38BDF8] font-semibold">—</td>
                                    <td className="py-2 px-2 text-[#10B981] text-[10px] font-bold whitespace-nowrap">SL: NONE (DEFINED RISK)</td>
                                    <td className="py-2 px-2 text-slate-400 whitespace-nowrap">
                                      <PositionDurationCounter openedAt={item.earliestOpenedAt} compact />
                                    </td>
                                    <td className={`py-2 px-2 font-extrabold tabular-nums whitespace-nowrap ${getPnlColorClass(item.totalUpnlUsd)}`}>
                                      {groupDual.inrText} <span className="text-[10px] opacity-80">({groupDual.usdText})</span>
                                    </td>
                                    <td className="py-2 px-2 text-right" onClick={(e) => e.stopPropagation()}>
                                      <button
                                        type="button"
                                        onClick={() => void handleCloseEntireStrategy(item.strategyGroupId, item.strategyName, item.legs)}
                                        disabled={closingStrategyGroupKey === item.strategyGroupId}
                                        className="rounded-md bg-[#141E30] hover:bg-[#1B283E] border border-[#F87171]/50 text-[#F87171] text-[10.5px] font-semibold px-2.5 py-1 cursor-pointer shadow-none"
                                      >
                                        {closingStrategyGroupKey === item.strategyGroupId ? 'Closing...' : 'Close All Legs'}
                                      </button>
                                    </td>
                                  </tr>
                                  {isExpanded && item.legs.map((leg) => {
                                    const legPnl = Number(leg.unrealisedPnl ?? leg.unrealized_pnl ?? 0);
                                    const legDual = deriveDualCurrencyPnl(legPnl, liveUsdInrRate || 85);
                                    return (
                                      <tr key={`desk-opt-leg-${leg.id}`} className="bg-[#0E1626] text-[10.5px]">
                                        <td className="py-1.5 px-3 pl-8 text-slate-300 font-mono">
                                          └─ {leg.rawSymbol || leg.symbol}
                                        </td>
                                        <td className="py-1.5 px-2">
                                          <span className={`px-1.5 py-0.5 rounded text-[9.5px] font-bold ${getSideColorClasses(leg.side).badge}`}>
                                            {leg.side} {leg.leverage}x
                                          </span>
                                        </td>
                                        <td className="py-1.5 px-2 text-slate-200">{leg.contracts ?? leg.size} cts</td>
                                        <td className="py-1.5 px-2 text-slate-300">${Number(leg.entryPrice).toFixed(2)}</td>
                                        <td className="py-1.5 px-2 text-[#38BDF8] font-semibold">${Number(leg.markPrice).toFixed(2)}</td>
                                        <td className="py-1.5 px-2 text-[#10B981] text-[10px]">SL: NONE</td>
                                        <td className="py-1.5 px-2 text-slate-400"><PositionDurationCounter openedAt={leg.openedAt} compact /></td>
                                        <td className={`py-1.5 px-2 font-bold tabular-nums ${getPnlColorClass(legPnl)}`}>
                                          {legDual.inrText} ({legDual.usdText})
                                        </td>
                                        <td className="py-1.5 px-2 text-right space-x-1" onClick={(e) => e.stopPropagation()}>
                                          <button
                                            type="button"
                                            onClick={() => onAutoHedge(leg.symbol)}
                                            className="px-2 py-0.5 rounded bg-[#1B283E] border border-[#23324B] text-[#38BDF8] text-[10px] font-bold cursor-pointer shadow-none"
                                          >
                                            Hedge
                                          </button>
                                          <button
                                            type="button"
                                            disabled={Boolean(closingRowKeys[resolvePositionCloseKey(leg)])}
                                            onClick={() => void handleCloseSingleRow(leg)}
                                            className="px-2 py-0.5 rounded bg-[#141E30] hover:bg-[#1B283E] border border-[#F87171]/50 text-[#F87171] text-[10px] font-bold cursor-pointer shadow-none disabled:opacity-60 disabled:cursor-wait"
                                          >
                                            {closingRowKeys[resolvePositionCloseKey(leg)] ? 'Closing…' : 'Close'}
                                          </button>
                                        </td>
                                      </tr>
                                    );
                                  })}
                                </React.Fragment>
                              );
                            }

                            const pos = item.pos;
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
                                  symbol: normalizePairKey(rowSymUp),
                                  stopLoss: displayRowSl ?? undefined,
                                  strategyType: activeLadderStrategyType,
                                  usdInrRate: liveUsdInrRate,
                                })
                              : null;
                            const displayRowTp = !isRowOption && rowStrategyLevels
                              ? rowStrategyLevels.tp3
                              : Number(pos.takeProfit || 0) > 0
                              ? Number(pos.takeProfit)
                              : null;
                            const targetPerpSym = resolvePerpSymbolFromPosition(pos);
                            const isRowActiveOnChart =
                              toAppCanonicalSymbol(selectedSymbol) === targetPerpSym;
                            return (
                              <tr
                                key={pos.id}
                                onClick={() => setSelectedSymbol(targetPerpSym)}
                                title={`Click to switch chart & execution cockpit to ${targetPerpSym}`}
                                className={`cursor-pointer ${
                                  isRowActiveOnChart
                                    ? 'bg-[#141E30]'
                                    : ''
                                }`}
                              >
                                <td
                                  className="py-1.5 px-2 font-bold text-white max-w-[200px] truncate"
                                  title={`${pos.rawSymbol || pos.symbol} · Click to view ${targetPerpSym} on chart`}
                                >
                                  <div className="inline-flex items-center gap-1.5">
                                    {isRowActiveOnChart && (
                                      <span className="w-1.5 h-1.5 rounded-full bg-[#38BDF8] shrink-0" />
                                    )}
                                    <span className="truncate">{pos.rawSymbol || pos.symbol}</span>
                                  </div>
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
                                  ${Number(pos.entryPrice).toLocaleString(undefined, { maximumFractionDigits: 4 })}
                                </td>
                                <td className="py-1.5 px-2 text-[#38BDF8] font-semibold">
                                  ${Number(pos.markPrice).toLocaleString(undefined, { maximumFractionDigits: 4 })}
                                </td>
                                <td className="py-1.5 px-2 text-[10px]">
                                  {isRowOption ? (
                                    <span className="text-[#10B981] font-bold whitespace-nowrap">
                                      SL: NONE (DEFINED RISK / EXPIRY)
                                    </span>
                                  ) : (
                                    <>
                                      <span className="text-[#F87171]">
                                        {displayRowSl ? `$${Number(displayRowSl).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 4 })}` : '—'}
                                      </span>
                                      <span className="text-slate-600 mx-1">/</span>
                                      <span className="text-[#10B981]">
                                        {displayRowTp ? `$${Number(displayRowTp).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 4 })}` : '—'}
                                      </span>
                                    </>
                                  )}
                                </td>
                                <td className="py-1.5 px-2 whitespace-nowrap">
                                  <PositionDurationCounter openedAt={pos.openedAt} compact />
                                </td>
                                <td
                                  className={`py-1.5 px-2 font-extrabold tabular-nums whitespace-nowrap ${getPnlColorClass(pnlUsd)}`}
                                >
                                  {rowPnlDual.inrText}{' '}
                                  <span className="text-[10px] opacity-80">
                                    ({rowPnlDual.usdText})
                                  </span>
                                </td>
                                <td
                                  className="py-1.5 px-2 text-right space-x-1.5"
                                  onClick={(e) => e.stopPropagation()}
                                >
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      onAutoHedge(pos.symbol);
                                    }}
                                    className="px-2 py-0.5 rounded bg-[#1B283E] hover:bg-[#23324B] border border-[#23324B] text-[#38BDF8] text-[10px] font-bold cursor-pointer shadow-none"
                                  >
                                    Hedge
                                  </button>
                                  <button
                                    type="button"
                                    disabled={Boolean(closingRowKeys[resolvePositionCloseKey(pos)])}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      void handleCloseSingleRow(pos);
                                    }}
                                    className="px-2 py-0.5 rounded bg-[#141E30] hover:bg-[#1B283E] border border-[#F87171]/50 text-[#F87171] text-[10px] font-bold cursor-pointer shadow-none disabled:opacity-60 disabled:cursor-wait"
                                  >
                                    {closingRowKeys[resolvePositionCloseKey(pos)] ? 'Closing…' : 'Close'}
                                  </button>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </>
                )}
              </div>
            )}

            {/* 1b. LIVE PER-PAIR STRATEGY & BLOCKER MATRIX TAB */}
            {bottomDrawerTab === 'PAIR_MATRIX' && (
              <PerPairStatusMatrix
                tradingMode={tradingMode}
                selectedSymbol={selectedSymbol}
                onSelectSymbol={setSelectedSymbol}
              />
            )}

            {/* 2. EXECUTION INTEGRITY & DATA RELIABILITY TAB */}
            {bottomDrawerTab === 'EXECUTION_INTEGRITY' && (
              <ExecutionStatusDashboard
                tradingMode={tradingMode}
                selectedSymbol={selectedSymbol}
                wsStatus={wsStatus}
                marketDataReport={marketDataReport}
                positions={positions}
                isLiveApiAuthenticated={isLiveApiAuthenticated}
                onReconcileNow={async () => {
                  if (reconcileWithExchange) await reconcileWithExchange();
                }}
              />
            )}

            {/* 3. SNIPER AUDIT LOG & SIGNAL LEDGER TAB */}
            {bottomDrawerTab === 'SNIPER_AUDIT_LOG' && (
              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2 pb-1.5 border-b border-[#23324B]">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold">
                      Execution &amp; Skip Diagnostics
                    </span>
                    <div
                      className="inline-flex items-center gap-1 p-0.5 rounded-md bg-[#141E30] border border-[#23324B]"
                      role="group"
                      aria-label="Audit source view"
                    >
                      <button
                        type="button"
                        onClick={() => setAuditSourceView('LIVE_STREAM')}
                        className={`px-2 py-0.5 rounded text-[9.5px] font-bold uppercase tracking-wide transition cursor-pointer ${
                          auditSourceView === 'LIVE_STREAM'
                            ? 'bg-[#1B283E] text-[#38BDF8] border border-[#23324B]'
                            : 'text-slate-400 hover:text-slate-200 border border-transparent'
                        }`}
                      >
                        Live Stream
                      </button>
                      <button
                        type="button"
                        onClick={() => setAuditSourceView('UNIFIED_TIMELINE')}
                        className={`px-2 py-0.5 rounded text-[9.5px] font-bold uppercase tracking-wide transition cursor-pointer ${
                          auditSourceView === 'UNIFIED_TIMELINE'
                            ? 'bg-[#1B283E] text-[#10B981] border border-[#10B981]/40'
                            : 'text-slate-400 hover:text-slate-200 border border-transparent'
                        }`}
                      >
                        Unified Audit (Fut + Opt)
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setAuditSourceView('SIGNAL_LEDGER');
                          void loadPersistedSignalLedger();
                        }}
                        className={`px-2 py-0.5 rounded text-[9.5px] font-bold uppercase tracking-wide transition cursor-pointer ${
                          auditSourceView === 'SIGNAL_LEDGER'
                            ? 'bg-[#1B283E] text-[#38BDF8] border border-[#23324B]'
                            : 'text-slate-400 hover:text-slate-200 border border-transparent'
                        }`}
                      >
                        Signal Ledger
                      </button>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {auditSourceView === 'LIVE_STREAM' && (
                      <>
                        <div
                          className="inline-flex items-center gap-1 p-0.5 rounded-md bg-[#141E30] border border-[#23324B]"
                          role="group"
                          aria-label="Pair audit scope"
                        >
                          <button
                            type="button"
                            onClick={() => setAuditPairScope('ACTIVE_PAIR')}
                            className={`px-2 py-0.5 rounded text-[9.5px] font-bold uppercase tracking-wide transition cursor-pointer shadow-none ${
                              auditPairScope === 'ACTIVE_PAIR'
                                ? 'bg-[#1B283E] text-[#38BDF8] border border-[#23324B]'
                                : 'text-slate-400 hover:text-slate-200 border border-transparent'
                            }`}
                          >
                            {canonicalSelectedPair}
                          </button>
                          <button
                            type="button"
                            onClick={() => setAuditPairScope('ALL')}
                            className={`px-2 py-0.5 rounded text-[9.5px] font-bold uppercase tracking-wide transition cursor-pointer shadow-none ${
                              auditPairScope === 'ALL'
                                ? 'bg-[#1B283E] text-[#38BDF8] border border-[#23324B]'
                                : 'text-slate-400 hover:text-slate-200 border border-transparent'
                            }`}
                          >
                            All Pairs
                          </button>
                        </div>

                        <div
                          className="inline-flex items-center gap-1 p-0.5 rounded-md bg-[#141E30] border border-[#23324B]"
                          role="group"
                          aria-label="Filter execution stream logs"
                        >
                          <button
                            type="button"
                            onClick={() => setAuditLogFilter('ALL')}
                            className={`px-2 py-0.5 rounded text-[9.5px] font-bold uppercase tracking-wide transition cursor-pointer shadow-none ${
                              auditLogFilter === 'ALL'
                                ? 'bg-[#38BDF8] text-[#082F49] border border-[#38BDF8]'
                                : 'text-slate-400 hover:text-slate-200 border border-transparent'
                            }`}
                          >
                            ALL ({scopedTradeLogsCount})
                          </button>
                          <button
                            type="button"
                            onClick={() => setAuditLogFilter('EXECUTIONS_FILLS')}
                            title="Show actual entries, fills, exits, profit ladder steps & rolls (hides SCANNER_HEARTBEAT and GREEKS_ADAPT)"
                            className={`px-2 py-0.5 rounded text-[9.5px] font-bold uppercase tracking-wide transition cursor-pointer shadow-none ${
                              auditLogFilter === 'EXECUTIONS_FILLS'
                                ? 'bg-[#0E1626] text-[#10B981] border border-[#23324B]'
                                : 'text-slate-400 hover:text-[#10B981] border border-transparent'
                            }`}
                          >
                            EXECUTIONS &amp; FILLS ({executionLogsCount})
                          </button>
                          <button
                            type="button"
                            onClick={() => setAuditLogFilter('BLOCKS_ALERTS')}
                            title="Show risk blocks, circuit breakers, stop-losses & alerts (hides SCANNER_HEARTBEAT and GREEKS_ADAPT)"
                            className={`px-2 py-0.5 rounded text-[9.5px] font-bold uppercase tracking-wide transition cursor-pointer shadow-none ${
                              auditLogFilter === 'BLOCKS_ALERTS'
                                ? 'bg-[#0E1626] text-[#F87171] border border-[#23324B]'
                                : 'text-slate-400 hover:text-[#F87171] border border-transparent'
                            }`}
                          >
                            BLOCKS &amp; ALERTS ({blockAlertLogsCount})
                          </button>
                        </div>

                        {sniperEngine?.clearTradeLogs && tradeLogs.length > 0 && (
                          confirmClearAudit ? (
                            <div className="inline-flex items-center gap-1 bg-[#141E30] border border-[#F87171]/50 rounded px-1.5 py-0.5 text-[10px]">
                              <button
                                type="button"
                                onClick={() => {
                                  sniperEngine.clearTradeLogs();
                                  setConfirmClearAudit(false);
                                }}
                                className="font-bold text-[#F87171] hover:text-red-300 cursor-pointer"
                                title={`Hide all ${tradingMode} audit logs up to now (${tradingMode} only)`}
                              >
                                Confirm ({tradingMode})
                              </button>
                              <span className="text-slate-600">·</span>
                              <button
                                type="button"
                                onClick={() => setConfirmClearAudit(false)}
                                className="text-slate-400 hover:text-slate-200 cursor-pointer"
                              >
                                Cancel
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setConfirmClearAudit(true)}
                              className="px-2 py-0.5 rounded text-[10px] text-slate-400 hover:text-[#F87171] hover:bg-[#141E30] inline-flex items-center gap-1 transition cursor-pointer"
                              title={`Clear Sniper Audit Log for ${tradingMode} mode only`}
                            >
                              <Trash2 className="w-3 h-3" />
                              <span>Clear Logs</span>
                            </button>
                          )
                        )}
                        {sniperEngine?.restoreTradeLogs && Number(sniperEngine?.auditClearedAt || 0) > 0 && (
                          <button
                            type="button"
                            onClick={() => {
                              sniperEngine.restoreTradeLogs();
                              setConfirmClearAudit(false);
                            }}
                            className="px-2 py-0.5 rounded text-[10px] text-[#38BDF8] hover:bg-[#141E30] inline-flex items-center gap-1 transition cursor-pointer"
                            title={`Restore ${tradingMode} audit logs hidden before ${new Date(Number(sniperEngine.auditClearedAt)).toLocaleTimeString()}`}
                          >
                            <RefreshCw className="w-3 h-3" />
                            <span>Show All</span>
                          </button>
                        )}
                      </>
                    )}
                    {auditSourceView === 'SIGNAL_LEDGER' && (
                      <button
                        type="button"
                        onClick={() => void loadPersistedSignalLedger()}
                        className="px-2 py-0.5 rounded text-[10px] text-[#38BDF8] hover:bg-[#141E30] inline-flex items-center gap-1 transition cursor-pointer"
                      >
                        <RefreshCw className={`w-3 h-3 ${signalLedgerLoading ? 'animate-spin' : ''}`} />
                        <span>Refresh Ledger</span>
                      </button>
                    )}
                  </div>
                </div>

                {/* Top Skip / Block Reason Breakdown Strip */}
                {skipReasonSummaryBuckets.length > 0 && (
                  <div className="flex flex-wrap items-center gap-2 text-[10.5px] font-mono text-slate-300 bg-[#0E1626] border border-[#23324B] rounded-md px-2.5 py-1.5">
                    <span className="text-slate-400 font-sans">Top Skip Reasons:</span>
                    {skipReasonSummaryBuckets.map((bucket, idx) => (
                      <React.Fragment key={bucket.category}>
                        {idx > 0 && <span aria-hidden="true" className="text-slate-600">·</span>}
                        <span
                          title={bucket.latestMessage}
                          className="text-[#F59E0B] cursor-help"
                        >
                          {bucket.category} ({bucket.count})
                        </span>
                      </React.Fragment>
                    ))}
                  </div>
                )}

                {auditSourceView === 'UNIFIED_TIMELINE' ? (
                  <TradeAuditTimelinePanel
                    compact
                    tradingMode={tradingMode}
                    positions={positions}
                    closedTrades={fullMergedTradeHistory}
                    analyticsEvents={tradeLogs}
                    portfolio={portfolio}
                    onReconcileNow={async () => {
                      if (reconcileWithExchange) await reconcileWithExchange();
                    }}
                  />
                ) : auditSourceView === 'SIGNAL_LEDGER' ? (
                  signalLedgerLoading && signalLedgerEntries.length === 0 ? (
                    <div className="py-5 text-center text-xs text-slate-400 font-mono-numbers">
                      Loading persisted signal ledger for {tradingMode}...
                    </div>
                  ) : signalLedgerEntries.length === 0 ? (
                    <div className="py-5 text-center text-xs text-slate-500 font-mono-numbers">
                      No persisted signal ledger decisions recorded in {tradingMode} mode yet.
                    </div>
                  ) : (
                    <div className="space-y-1 font-mono-numbers text-[11px]">
                      {signalLedgerEntries.slice(0, 40).map((sig: any, idx: number) => {
                        const isBlocked = sig.status === 'BLOCKED_GATE';
                        return (
                          <div
                            key={sig.id || idx}
                            className="px-2.5 py-1 rounded-lg bg-[#141E30] border border-[#23324B] flex items-center justify-between gap-2"
                          >
                            <div className="flex items-center gap-2 min-w-0">
                              <span className="text-[10px] text-slate-500 shrink-0">
                                {new Date(sig.timestamp || sig.isoTime || Date.now()).toLocaleTimeString()}
                              </span>
                              <span
                                className={`text-[10px] font-bold shrink-0 ${
                                  isBlocked ? 'text-[#F87171]' : 'text-[#10B981]'
                                }`}
                              >
                                {isBlocked ? 'BLOCKED' : 'EXECUTED'}
                              </span>
                              <span className="text-slate-300 shrink-0">
                                {sig.strategy} ({sig.direction})
                              </span>
                              <span
                                className="text-slate-400 truncate"
                                title={sig.blockedReason || `Entry $${sig.entryPrice} · SL $${sig.stopLoss}`}
                              >
                                {sig.blockedReason || `Entry $${Number(sig.entryPrice || 0).toLocaleString()} · Order ${sig.linkedOrderId || 'OK'}`}
                              </span>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )
                ) : tradeLogs.length === 0 ? (
                  <div className="py-6 text-center text-xs text-slate-500 font-mono-numbers flex flex-wrap items-center justify-center gap-2">
                    <span>
                      {Number(sniperEngine?.auditClearedAt || 0) > 0
                        ? `${tradingMode} audit log cleared at ${new Date(Number(sniperEngine.auditClearedAt)).toLocaleTimeString()}. New events will appear here.`
                        : 'No Sniper telemetry logs recorded in this session yet.'}
                    </span>
                    {sniperEngine?.restoreTradeLogs && Number(sniperEngine?.auditClearedAt || 0) > 0 && (
                      <button
                        type="button"
                        onClick={() => sniperEngine.restoreTradeLogs()}
                        className="text-[#38BDF8] hover:text-[#7DD3FC] underline cursor-pointer"
                      >
                        Show All
                      </button>
                    )}
                  </div>
                ) : filteredTradeLogs.length === 0 ? (
                  <div className="py-5 text-center text-xs text-slate-400 font-mono-numbers flex items-center justify-center gap-2">
                    <span>
                      No {auditLogFilter === 'EXECUTIONS_FILLS' ? 'executions or fills' : auditLogFilter === 'BLOCKS_ALERTS' ? 'risk blocks or alerts' : 'events'} recorded for {auditPairScope === 'ACTIVE_PAIR' ? canonicalSelectedPair : 'all pairs'} yet.
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setAuditLogFilter('ALL');
                        setAuditPairScope('ALL');
                      }}
                      className="text-[#38BDF8] hover:text-[#7DD3FC] underline cursor-pointer"
                    >
                      Show All
                    </button>
                  </div>
                ) : (
                  <div className="space-y-1 font-mono-numbers text-[11px]">
                    {filteredTradeLogs.slice(0, 40).map((log: any, idx: number) => {
                      const parsed = parseAuditLogDisplayParts(log);
                      const logSymbol = parsed.symbol ? normalizePairKey(parsed.symbol) : null;
                      const badgeClasses =
                        parsed.badgeTone === 'ERROR'
                          ? 'bg-[#2A1015] text-[#FCA5A5] border border-[#F87171]/40'
                          : parsed.badgeTone === 'EXECUTED'
                          ? 'bg-[#0C221A] text-[#34D399] border border-[#10B981]/35'
                          : parsed.badgeTone === 'BLOCKED'
                          ? 'bg-[#0E1626] text-[#F87171] border border-[#23324B]'
                          : parsed.badgeTone === 'PASSED'
                          ? 'bg-[#0C2130] text-[#38BDF8] border border-[#38BDF8]/35'
                          : parsed.badgeTone === 'ROUTINE'
                          ? 'bg-[#0E1626] text-slate-400 border border-[#23324B]'
                          : 'bg-[#1B283E] text-[#38BDF8] border border-[#23324B]';

                      return (
                        <div
                          key={log.id || `${log.timestamp}-${idx}`}
                          className="px-2.5 py-1.5 rounded-lg bg-[#141E30] border border-[#23324B] flex items-center justify-between gap-2"
                        >
                          <div className="flex items-center gap-2 min-w-0 flex-1">
                            <span className="text-[10px] text-slate-500 shrink-0 font-mono-numbers">
                              {new Date(log.timestamp || Date.now()).toLocaleTimeString()}
                            </span>
                            {logSymbol && (
                              <span className="px-1.5 py-0.2 rounded text-[9.5px] font-mono font-bold uppercase shrink-0 bg-[#1E293B] text-[#38BDF8] border border-[#38BDF8]/40 shadow-none">
                                {logSymbol}
                              </span>
                            )}
                            <span className={`px-1.5 py-0.2 rounded text-[9.5px] font-bold uppercase shrink-0 ${badgeClasses}`}>
                              {parsed.badgeLabel}
                            </span>
                            <span
                              className="text-slate-200 truncate"
                              title={parsed.fullText}
                            >
                              {parsed.summary}
                            </span>
                          </div>
                          {parsed.traceId && (
                            <span
                              className="hidden sm:inline-flex items-center px-1.5 py-0.2 rounded bg-[#0E1626] border border-[#23324B] text-[9.5px] font-mono text-slate-400 shrink-0"
                              title={`Dispatch Trace ID: ${parsed.traceId}`}
                            >
                              {parsed.traceId}
                            </span>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {/* 3. TRADE HISTORY TAB */}
            {bottomDrawerTab === 'TRADE_HISTORY' && (
              <div className="space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2 pb-1.5 border-b border-[#23324B]">
                  <span className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold">
                    {tradingMode === 'LIVE'
                      ? 'Executed Fills & Closed Orders'
                      : 'Closed Trades History'}
                  </span>
                  <div className="flex flex-wrap items-center gap-2">
                    <label className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md bg-[#141E30] border border-[#23324B] text-[10px] text-slate-300">
                      <Filter className="w-3 h-3 text-[#38BDF8] shrink-0" />
                      <select
                        aria-label="Filter closed orders and fills by contract"
                        value={tradeHistorySymbolFilter}
                        onChange={(e) => setTradeHistorySymbolFilter(e.target.value)}
                        className="bg-transparent text-[10px] font-semibold text-slate-100 focus:outline-none cursor-pointer pr-1 font-mono-numbers"
                      >
                        <option value="ALL" className="bg-[#0E1626] text-slate-100">
                          All Contracts ({mergedTradeHistory.length})
                        </option>
                        {tradeHistorySymbolOptions.map((opt) => (
                          <option
                            key={opt.symbol}
                            value={opt.symbol}
                            className="bg-[#0E1626] text-slate-100"
                          >
                            {opt.symbol} ({opt.count}
                            {opt.isActiveChart && opt.count === 0 ? ' · Chart' : ''})
                          </option>
                        ))}
                      </select>
                    </label>
                    {tradeHistorySymbolFilter !== 'ALL' && (
                      <button
                        type="button"
                        onClick={() => setTradeHistorySymbolFilter('ALL')}
                        className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-[#141E30] hover:bg-[#1B283E] border border-[#23324B] text-[10px] text-slate-300 hover:text-white cursor-pointer"
                        title="Clear symbol filter"
                      >
                        <X className="w-2.5 h-2.5" />
                        <span>Clear</span>
                      </button>
                    )}
                    {tradingMode === 'LIVE' && (
                      <button
                        type="button"
                        onClick={() => void loadDeltaTradeHistory()}
                        disabled={isLoadingTradeHistory}
                        className="text-[10px] text-[#38BDF8] hover:text-[#7DD3FC] inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                      >
                        <RefreshCw className={`w-3 h-3 ${isLoadingTradeHistory ? 'animate-spin' : ''}`} />
                        <span>{isLoadingTradeHistory ? 'Syncing...' : 'Refresh Fills'}</span>
                      </button>
                    )}
                    {mergedTradeHistory.length > 0 && (
                      confirmClearHistory ? (
                        <div className="inline-flex items-center gap-1 bg-[#141E30] border border-[#F87171]/50 rounded px-1.5 py-0.5 text-[10px]">
                          <button
                            type="button"
                            onClick={handleConfirmClearTradeHistory}
                            className="font-bold text-[#F87171] hover:text-red-300 cursor-pointer"
                            title={
                              tradingMode === 'PAPER'
                                ? 'Hide Paper trade history and reset Paper Daily Guard counters (tradesToday & consecutiveLosses) to 0. Live untouched.'
                                : 'Hide Live trade history view up to now without affecting Live Daily Guard, risk caps, or server records'
                            }
                          >
                            Confirm ({tradingMode})
                          </button>
                          <span className="text-slate-600">·</span>
                          <button
                            type="button"
                            onClick={() => setConfirmClearHistory(false)}
                            className="text-slate-400 hover:text-slate-200 cursor-pointer"
                          >
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmClearHistory(true)}
                          className="px-2 py-0.5 rounded text-[10px] text-slate-400 hover:text-[#F87171] hover:bg-[#141E30] inline-flex items-center gap-1 transition cursor-pointer"
                          title={
                            tradingMode === 'PAPER'
                              ? 'Clear Paper Trade History & reset Paper Daily Guard (tradesToday & consecutiveLosses) to 0'
                              : 'Clear Live Trade History view only (Live Daily Guard & risk caps unchanged)'
                          }
                        >
                          <Trash2 className="w-3 h-3" />
                          <span>Clear History</span>
                        </button>
                      )
                    )}
                    {tradeHistoryClearedAt > 0 && (
                      <button
                        type="button"
                        onClick={handleRestoreTradeHistory}
                        className="px-2 py-0.5 rounded text-[10px] text-[#38BDF8] hover:bg-[#141E30] inline-flex items-center gap-1 transition cursor-pointer"
                        title={`Restore ${tradingMode} history entries hidden before ${new Date(tradeHistoryClearedAt).toLocaleTimeString()}`}
                      >
                        <RefreshCw className="w-3 h-3" />
                        <span>Show All{hiddenTradeHistoryCount > 0 ? ` (${hiddenTradeHistoryCount})` : ''}</span>
                      </button>
                    )}
                  </div>
                </div>

                {filteredTradeHistory.length === 0 ? (
                  <div className="py-6 text-center text-xs text-slate-500 font-mono-numbers space-y-2">
                    <div>
                      {isLoadingTradeHistory
                        ? 'Syncing executed fills from Delta Exchange India...'
                        : tradeHistorySymbolFilter !== 'ALL'
                        ? `No closed trades or executed fills found for ${tradeHistorySymbolFilter}.`
                        : tradeHistoryClearedAt > 0
                        ? `${tradingMode} trade history cleared at ${new Date(tradeHistoryClearedAt).toLocaleTimeString()}. New closes will appear here.`
                        : 'No closed trades or executed fills found.'}
                    </div>
                    <div className="flex flex-wrap items-center justify-center gap-2">
                      {tradeHistorySymbolFilter !== 'ALL' && !isLoadingTradeHistory && (
                        <button
                          type="button"
                          onClick={() => setTradeHistorySymbolFilter('ALL')}
                          className="px-2.5 py-1 rounded bg-[#141E30] hover:bg-[#1B283E] border border-[#23324B] text-[10px] text-[#38BDF8] font-semibold cursor-pointer"
                        >
                          Show All Contracts ({mergedTradeHistory.length})
                        </button>
                      )}
                      {tradeHistoryClearedAt > 0 && !isLoadingTradeHistory && (
                        <button
                          type="button"
                          onClick={handleRestoreTradeHistory}
                          className="px-2.5 py-1 rounded bg-[#141E30] hover:bg-[#1B283E] border border-[#23324B] text-[10px] text-[#38BDF8] font-semibold cursor-pointer"
                        >
                          Restore Hidden{hiddenTradeHistoryCount > 0 ? ` (${hiddenTradeHistoryCount})` : ''}
                        </button>
                      )}
                    </div>
                  </div>
                ) : (
                  <>
                    {/* MOBILE (< 768px) STACKED TRADE HISTORY CARDS — Zero Horizontal Overflow */}
                    <div className="md:hidden space-y-2 min-w-0 max-w-full">
                      {filteredTradeHistory.slice(0, 50).map((t) => {
                        const pnlUsd = Number(t.realisedPnl) || 0;
                        const feeUsd = Math.abs(Number(t.commission) || 0);
                        const fillPx = Number(t.exitPrice || t.entryPrice || 0);
                        const entryPx = Number(t.entryPrice || fillPx);
                        const hasExitTransition = entryPx > 0 && fillPx > 0 && Math.abs(entryPx - fillPx) > 1e-8;
                        const statusBadge = resolveTradeOutcomeStatusBadge({
                          ...t,
                          isClosingFill: t.isClosingFill ?? (hasExitTransition || Math.abs(pnlUsd) > 1e-8),
                        });
                        const isReconciledClosedEntry = statusBadge.tone === 'CLOSED_ENTRY';
                        const hasLinkedExitPx =
                          isReconciledClosedEntry &&
                          typeof t.linkedExitPrice === 'number' &&
                          Number.isFinite(t.linkedExitPrice) &&
                          t.linkedExitPrice > 0;
                        const hasLinkedPnl =
                          isReconciledClosedEntry &&
                          typeof t.linkedRealizedPnl === 'number' &&
                          Number.isFinite(t.linkedRealizedPnl);
                        const displayPnlUsd =
                          statusBadge.isOpeningFill
                            ? 0
                            : t.source === 'DELTA_FILL' && feeUsd > 0
                            ? pnlUsd - feeUsd
                            : pnlUsd;
                        const inrPnl = displayPnlUsd * liveUsdInrRate;
                        const linkedPnlUsd = hasLinkedPnl ? Number(t.linkedRealizedPnl) : 0;
                        const linkedInrPnl = linkedPnlUsd * liveUsdInrRate;
                        const partialCount = Number(t.partialFillCount || 1);

                        return (
                          <div
                            key={`mob-hist-${t.id}`}
                            className="rounded-xl bg-[#141E30] border border-[#23324B] p-3 space-y-2 min-w-0 max-w-full shadow-none"
                          >
                            {/* Top Row: Symbol + Side + Status Badge */}
                            <div className="flex items-start justify-between gap-2 min-w-0">
                              <div className="flex items-center gap-1.5 min-w-0">
                                <span className="text-xs font-extrabold text-white truncate">{t.symbol}</span>
                                <span
                                  className={`px-1.5 py-0.5 rounded text-[9.5px] font-bold shrink-0 ${getSideColorClasses(t.side).badge}`}
                                >
                                  {t.side}
                                </span>
                                {partialCount > 1 && (
                                  <span className="px-1 py-0.5 rounded bg-[#0E1626] border border-[#23324B] text-[9px] font-mono text-slate-400 shrink-0">
                                    ×{partialCount}
                                  </span>
                                )}
                              </div>
                              <div className="flex flex-wrap items-center justify-end gap-1 shrink-0">
                                <span
                                  className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-[9.5px] font-bold ${statusBadge.badgeClass}`}
                                >
                                  <span className={`w-1.5 h-1.5 rounded-full ${statusBadge.dotClass}`} />
                                  <span>{statusBadge.label}</span>
                                </span>
                                {statusBadge.secondaryLabel && (
                                  <span
                                    className={`inline-flex items-center px-1.5 py-0.5 rounded border text-[9px] font-semibold ${statusBadge.secondaryBadgeClass}`}
                                  >
                                    {statusBadge.secondaryLabel}
                                  </span>
                                )}
                              </div>
                            </div>

                            {/* Middle Row: Entry -> Exit & Realized PnL */}
                            <div className="grid grid-cols-2 gap-2 pt-1.5 border-t border-[#23324B] text-[11px] font-mono tabular-nums">
                              <div className="min-w-0">
                                <div className="text-[9.5px] uppercase text-slate-500 font-sans">Entry → Exit</div>
                                <div className="text-slate-200 font-semibold truncate">
                                  {hasExitTransition
                                    ? `$${entryPx.toFixed(2)} → $${fillPx.toFixed(2)}`
                                    : hasLinkedExitPx
                                    ? `$${entryPx.toFixed(2)} → $${Number(t.linkedExitPrice).toFixed(2)}`
                                    : `$${fillPx.toFixed(2)}`}
                                </div>
                              </div>
                              <div className="min-w-0 text-right">
                                <div className="text-[9.5px] uppercase text-slate-500 font-sans">Realized PnL</div>
                                <div
                                  className={`font-extrabold truncate ${
                                    statusBadge.isOpeningFill
                                      ? 'text-slate-400'
                                      : getValueSentimentClass(displayPnlUsd)
                                  }`}
                                >
                                  {statusBadge.isOpeningFill ? (
                                    hasLinkedPnl ? (
                                      <span className={linkedPnlUsd > 0.05 ? 'text-[#10B981]' : linkedPnlUsd < -0.05 ? 'text-[#F87171]' : 'text-slate-300'}>
                                        {linkedInrPnl > 0 ? '+₹' : linkedInrPnl < 0 ? '-₹' : '₹'}
                                        {Math.abs(linkedInrPnl).toFixed(2)} ({linkedPnlUsd > 0 ? '+$' : linkedPnlUsd < 0 ? '-$' : '$'}
                                        {Math.abs(linkedPnlUsd).toFixed(2)})
                                      </span>
                                    ) : (
                                      '—'
                                    )
                                  ) : (
                                    <>
                                      {inrPnl > 0 ? '+₹' : inrPnl < 0 ? '-₹' : '₹'}
                                      {Math.abs(inrPnl).toFixed(2)} ({displayPnlUsd > 0 ? '+$' : displayPnlUsd < 0 ? '-$' : '$'}
                                      {Math.abs(displayPnlUsd).toFixed(2)})
                                    </>
                                  )}
                                </div>
                              </div>
                            </div>

                            {/* Footer Row: Time IST + Size/Fees + Order ID */}
                            <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 pt-1.5 border-t border-[#23324B] text-[10px] font-mono tabular-nums text-slate-400">
                              <span>{formatIstDateTime(t.closedAt || t.openedAt)}</span>
                              <span className="truncate">
                                Qty {Number(t.size || 0)} · Fee <span className="text-[#F59E0B]">${feeUsd.toFixed(4)}</span>
                                {t.orderId ? ` · #${t.orderId}` : ''}
                              </span>
                            </div>
                          </div>
                        );
                      })}
                    </div>

                    {/* DESKTOP (>= 768px) FULL ALIGNED TRADE HISTORY TABLE */}
                    <div className="hidden md:block overflow-x-auto">
                      <table className="w-full text-left border-collapse text-[11px] font-mono-numbers">
                        <thead>
                          <tr className="border-b border-[#23324B] text-[10px] uppercase text-slate-400">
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
                        <tbody className="divide-y divide-[#23324B]">
                          {filteredTradeHistory.slice(0, 50).map((t) => {
                            const pnlUsd = Number(t.realisedPnl) || 0;
                            const feeUsd = Math.abs(Number(t.commission) || 0);
                            const fillPx = Number(t.exitPrice || t.entryPrice || 0);
                            const entryPx = Number(t.entryPrice || fillPx);
                            const hasExitTransition = entryPx > 0 && fillPx > 0 && Math.abs(entryPx - fillPx) > 1e-8;
                            const statusBadge = resolveTradeOutcomeStatusBadge({
                              ...t,
                              isClosingFill: t.isClosingFill ?? (hasExitTransition || Math.abs(pnlUsd) > 1e-8),
                            });
                            const isReconciledClosedEntry = statusBadge.tone === 'CLOSED_ENTRY';
                            const hasLinkedExitPx =
                              isReconciledClosedEntry &&
                              typeof t.linkedExitPrice === 'number' &&
                              Number.isFinite(t.linkedExitPrice) &&
                              t.linkedExitPrice > 0;
                            const hasLinkedPnl =
                              isReconciledClosedEntry &&
                              typeof t.linkedRealizedPnl === 'number' &&
                              Number.isFinite(t.linkedRealizedPnl);
                            const displayPnlUsd =
                              statusBadge.isOpeningFill
                                ? 0
                                : t.source === 'DELTA_FILL' && feeUsd > 0
                                ? pnlUsd - feeUsd
                                : pnlUsd;
                            const inrPnl = displayPnlUsd * liveUsdInrRate;
                            const linkedPnlUsd = hasLinkedPnl ? Number(t.linkedRealizedPnl) : 0;
                            const linkedInrPnl = linkedPnlUsd * liveUsdInrRate;
                            const partialCount = Number(t.partialFillCount || 1);
                            return (
                              <tr key={t.id}>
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
                                <td className="py-1.5 px-2 text-slate-200 tabular-nums whitespace-nowrap">
                                  <span>{Number(t.size || 0)}</span>
                                  {partialCount > 1 && (
                                    <span
                                      className="ml-1 px-1 py-0.5 rounded bg-[#141E30] border border-[#23324B] text-[9px] text-slate-400 font-semibold"
                                      title={`Aggregated ${partialCount} split partial fills for order #${t.orderId || ''}`}
                                    >
                                      ×{partialCount}
                                    </span>
                                  )}
                                </td>
                                <td className="py-1.5 px-2 text-slate-300 tabular-nums whitespace-nowrap">
                                  {hasExitTransition
                                    ? `$${entryPx.toFixed(2)} -> $${fillPx.toFixed(2)}`
                                    : hasLinkedExitPx
                                    ? (
                                      <span title={`Entry $${entryPx.toFixed(2)} · Linked Close Exit $${Number(t.linkedExitPrice).toFixed(2)}`}>
                                        ${entryPx.toFixed(2)}{' '}
                                        <span className="text-slate-500">-&gt;</span>{' '}
                                        <span className="text-slate-400">${Number(t.linkedExitPrice).toFixed(2)}</span>
                                      </span>
                                    )
                                    : `$${fillPx.toFixed(2)}`}
                                </td>
                                <td className="py-1.5 px-2 text-[#F59E0B] tabular-nums whitespace-nowrap">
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
                                    hasLinkedPnl ? (
                                      <span
                                        className="text-[10px] font-semibold text-slate-400"
                                        title={`Linked exit realized PnL (${t.linkedCloseLabel || 'Closed'}${t.linkedCloseOrderId ? ` · Order #${t.linkedCloseOrderId}` : ''})`}
                                      >
                                        Exit:{' '}
                                        <span className={linkedPnlUsd > 0.05 ? 'text-[#10B981]' : linkedPnlUsd < -0.05 ? 'text-[#F87171]' : 'text-slate-300'}>
                                          {linkedInrPnl > 0 ? '+₹' : linkedInrPnl < 0 ? '-₹' : '₹'}
                                          {Math.abs(linkedInrPnl).toFixed(2)} ({linkedPnlUsd > 0 ? '+$' : linkedPnlUsd < 0 ? '-$' : '$'}
                                          {Math.abs(linkedPnlUsd).toFixed(2)})
                                        </span>
                                      </span>
                                    ) : (
                                      '—'
                                    )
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
                                      title={
                                        isReconciledClosedEntry && t.linkedCloseLabel
                                          ? `Entry reconciled as Closed (${t.linkedCloseLabel}${t.linkedCloseOrderId ? ` · #${t.linkedCloseOrderId}` : ''})`
                                          : statusBadge.label
                                      }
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
                                  className="py-1.5 px-2 text-slate-400 truncate max-w-[240px]"
                                  title={
                                    t.orderId
                                      ? `Order #${t.orderId}${partialCount > 1 ? ` (${partialCount} merged fills)` : ''} · ${t.reason}${t.linkedCloseOrderId ? ` · Closed by #${t.linkedCloseOrderId}` : ''}`
                                      : t.reason
                                  }
                                >
                                  {t.orderId ? `#${t.orderId} · ` : ''}
                                  {isReconciledClosedEntry && t.linkedCloseOrderId
                                    ? `${t.reason} (Closed #${t.linkedCloseOrderId})`
                                    : t.reason}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};

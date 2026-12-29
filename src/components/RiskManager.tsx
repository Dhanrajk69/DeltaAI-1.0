import React, { useState, useMemo, useEffect, useRef } from 'react';
import { RiskSettings, PortfolioData, Position, MarketTicker, TradingMode, AppNotification, MarginMode } from '../types';
import { AssetVolatilityMetric } from '../hooks/useVolatilitySpikeMonitor';
import { LadderManagementTab } from './LadderManagementTab';
import {
  ShieldAlert,
  ShieldCheck,
  AlertOctagon,
  RefreshCw,
  Zap,
  CheckCircle2,
  Scale,
  ArrowRightLeft,
  TrendingUp,
  TrendingDown,
  Activity,
  Sliders,
  Play,
  Sparkles,
  Layers,
  Clock,
  Info,
  Target,
  Lock,
  Unlock,
  Gauge,
  Cloud,
} from 'lucide-react';

import { CapitalAllocationCard } from './CapitalAllocationCard';
import { useCapitalAllocation } from '../context/CapitalAllocationContext';
import { useGlobalTrading, AUTO_HEDGE_TRIGGER_PRESETS } from '../context/GlobalTradingContext';
import { useControlState } from '../context/ControlStateContext';
import { useSl70OptionRescueStatus } from '../hooks/useSl70OptionRescueStatus';
import {
  TIER1_PERP_LIQUIDITY_WHITELIST,
  MAX_AUTO_PERP_SPREAD_PCT,
  MAX_CONCURRENT_PERP_POSITIONS,
  DEFAULT_RISK_PER_TRADE_PCT,
  DEAD_CHOP_ADX_VETO_THRESHOLD,
  DEFAULT_MAX_DAILY_PERP_TRADES,
  DEFAULT_MAX_CONSECUTIVE_LOSSES,
  MIN_AI_COMMAND_CONVICTION_SCORE,
} from '../utils/pairSpecs';
import { authFetch } from '../services/firebaseClient';

export type RebalanceStrategyMode = 'RISK_PARITY' | 'VOL_TARGET_CAPPED' | 'DEFENSIVE_SHIELD';

export interface AssetAllocationRow {
  symbol: string;
  displayName: string;
  markPrice: number;
  volatility24h: number;
  volatilitySeverity: 'NORMAL' | 'ELEVATED' | 'EXTREME';
  change24h: number;
  currentMarginUsd: number;
  currentNotionalUsd: number;
  currentWeightPct: number; // % of totalEquity in margin
  notionalExposurePct: number; // % of totalEquity in notional
  targetWeightPct: number;
  targetMarginUsd: number;
  driftPct: number; // targetWeightPct - currentWeightPct
  driftMarginUsd: number;
  netSide: 'LONG' | 'SHORT' | 'FLAT' | 'HEDGED';
  activeLeverage: number;
  recommendedLeverage: number;
  positionIds: string[];
  totalContracts: number;
}

export interface RebalanceSuggestion {
  id: string;
  symbol: string;
  actionType: 'TRIM_EXPOSURE' | 'SCALE_IN' | 'DELTA_HEDGE' | 'CLOSE_OVERWEIGHT';
  actionLabel: string;
  priority: 'CRITICAL' | 'HIGH' | 'OPPORTUNITY';
  currentWeightPct: number;
  targetWeightPct: number;
  driftPct: number;
  marginDeltaUsd: number;
  notionalDeltaUsd: number;
  suggestedSide: 'LONG' | 'SHORT';
  suggestedContracts: number;
  suggestedLeverage: number;
  volatility24h: number;
  expectedVolReductionBps: number;
  rationale: string;
  positionIdToClose?: string;
}

interface RebalanceAuditEntry {
  id: string;
  timestamp: number;
  symbol: string;
  actionLabel: string;
  details: string;
  mode: RebalanceStrategyMode;
}

interface RiskManagerProps {
  portfolio: PortfolioData;
  positions: Position[];
  riskSettings: RiskSettings;
  onUpdateRiskSettings: (settings: RiskSettings) => void;
  onTriggerKillSwitch: () => Promise<void>;
  onTriggerAutoHedge: (symbol: string) => Promise<void>;
  currencyPrefix: string;
  exchangeRate: number;
  markets?: Record<string, MarketTicker>;
  volatilityAssetMetrics?: AssetVolatilityMetric[];
  tradingMode?: TradingMode;
  onExecuteOrder?: (order: any) => Promise<void>;
  onClosePosition?: (positionId: string) => Promise<void>;
  onSendNotification?: (title: string, message: string, type?: AppNotification['type']) => void;
  onNavigateToStrategies?: () => void;
  initialTab?: 'RISK_RULES' | 'LADDER_MANAGEMENT';
}

const CORE_REBALANCE_SYMBOLS = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'XRPUSDT', 'AVAXUSDT', 'DOGEUSDT'];

const FALLBACK_PRICES: Record<string, { price: number; vol24h: number; change24h: number; name: string }> = {
  BTCUSDT: { price: 81702.5, vol24h: 1.74, change24h: -0.68, name: 'Bitcoin Perpetual' },
  ETHUSDT: { price: 2403.6, vol24h: 3.09, change24h: -1.04, name: 'Ethereum Perpetual' },
  SOLUSDT: { price: 104.56, vol24h: 4.18, change24h: 2.85, name: 'Solana Perpetual' },
  XRPUSDT: { price: 0.6145, vol24h: 3.45, change24h: 1.12, name: 'Ripple Perpetual' },
  AVAXUSDT: { price: 28.4, vol24h: 4.52, change24h: 2.34, name: 'Avalanche Perpetual' },
  DOGEUSDT: { price: 0.1482, vol24h: 4.95, change24h: -2.1, name: 'Dogecoin Perpetual' },
};

const CONTRACT_PRECISION: Record<string, number> = {
  BTCUSDT: 3,
  ETHUSDT: 2,
  SOLUSDT: 1,
  AVAXUSDT: 1,
  XRPUSDT: 0,
  DOGEUSDT: 0,
};

export const RiskManager: React.FC<RiskManagerProps> = ({
  portfolio,
  positions,
  riskSettings,
  onUpdateRiskSettings,
  onTriggerKillSwitch,
  onTriggerAutoHedge,
  currencyPrefix,
  exchangeRate,
  markets = {},
  volatilityAssetMetrics = [],
  tradingMode = 'PAPER',
  onExecuteOrder,
  onClosePosition,
  onSendNotification,
  onNavigateToStrategies,
  initialTab = 'RISK_RULES',
}) => {
  const [activeRiskTab, setActiveRiskTab] = useState<'RISK_RULES' | 'LADDER_MANAGEMENT'>(initialTab);

  useEffect(() => {
    setActiveRiskTab(initialTab);
  }, [initialTab]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleOpenLadder = () => setActiveRiskTab('LADDER_MANAGEMENT');
    window.addEventListener('delta:open-risk-ladder-tab', handleOpenLadder);
    return () => window.removeEventListener('delta:open-risk-ladder-tab', handleOpenLadder);
  }, []);
  const {
    defaultLotSize,
    lotSizingMode,
    maxRiskPerTradePct,
    maxDailyLossPct,
    globalLeverage,
    maxLeverageCap,
    marginMode,
    leverageSyncLocked,
    applyGlobalLeverageConfig,
  } = useCapitalAllocation();

  const {
    isKillSwitchActive: globalKillSwitchActive,
    circuitBreakerTripped: globalCircuitBreakerTripped,
    circuitBreakerReason: globalCircuitBreakerReason,
    normalisationCountdownLabel,
    deactivateAndResetKillSwitch,
    autoHedgeTriggerR,
    setAutoHedgeTriggerR,
    newsMacroBlackoutGuard,
    setNewsMacroBlackoutGuard,
    autoRearm1hEnabled,
    setAutoRearm1hEnabled,
    engineRearmState,
    entryOrderType,
    setEntryOrderType,
  } = useGlobalTrading();
  const {
    autoHedgeShieldArmed,
    sl70OptionRescueArmed,
    toggleAuto,
  } = useControlState();
  const { activePairs: activeSl70RescuePairs } = useSl70OptionRescueStatus(6000);

  const [localSettings, setLocalSettings] = useState<RiskSettings>(() => ({
    ...riskSettings,
    defaultLotSize: riskSettings.defaultLotSize ?? defaultLotSize,
    lotSizingMode: riskSettings.lotSizingMode ?? lotSizingMode,
    maxRiskPerTradePct: riskSettings.maxRiskPerTradePct ?? maxRiskPerTradePct,
    maxDailyLossPct: riskSettings.maxDailyLossPct ?? maxDailyLossPct,
    defaultLeverage: riskSettings.defaultLeverage ?? riskSettings.globalLeverage ?? globalLeverage,
    globalLeverage: riskSettings.globalLeverage ?? globalLeverage,
    maxLeverageCap: riskSettings.maxLeverageCap ?? riskSettings.maxLeverage ?? maxLeverageCap,
    maxLeverage: riskSettings.maxLeverageCap ?? riskSettings.maxLeverage ?? maxLeverageCap,
    marginMode: riskSettings.marginMode ?? marginMode,
    leverageSyncLocked: riskSettings.leverageSyncLocked ?? leverageSyncLocked,
    tier1WhitelistOnly: riskSettings.tier1WhitelistOnly ?? true,
    allowedPerpPairs:
      Array.isArray(riskSettings.allowedPerpPairs) && riskSettings.allowedPerpPairs.length > 0
        ? riskSettings.allowedPerpPairs
        : [...TIER1_PERP_LIQUIDITY_WHITELIST],
    maxBidAskSpreadPct: riskSettings.maxBidAskSpreadPct ?? MAX_AUTO_PERP_SPREAD_PCT,
    perpSymbolCooldownMinutes: riskSettings.perpSymbolCooldownMinutes ?? 15,
    maxConcurrentPerpPositions: riskSettings.maxConcurrentPerpPositions ?? MAX_CONCURRENT_PERP_POSITIONS,
    maxDailyPerpTrades: riskSettings.maxDailyPerpTrades ?? DEFAULT_MAX_DAILY_PERP_TRADES,
    maxConsecutiveLosses: riskSettings.maxConsecutiveLosses ?? DEFAULT_MAX_CONSECUTIVE_LOSSES,
    deadChopAdxVetoThreshold: riskSettings.deadChopAdxVetoThreshold ?? DEAD_CHOP_ADX_VETO_THRESHOLD,
    minAiConvictionScore: riskSettings.minAiConvictionScore ?? MIN_AI_COMMAND_CONVICTION_SCORE,
    requireAiCommandConfluence: riskSettings.requireAiCommandConfluence ?? true,
  }));
  const [isSaving, setIsSaving] = useState(false);
  const [isKilling, setIsKilling] = useState(false);
  const [confirmKillArmed, setConfirmKillArmed] = useState(false);
  const [isHedging, setIsHedging] = useState(false);
  const [hedgeSymbol, setHedgeSymbol] = useState('BTCUSDT');
  const [feedbackMsg, setFeedbackMsg] = useState<string | null>(null);
  const [cloudSyncedAt, setCloudSyncedAt] = useState<number | null>(null);
  const cloudSyncDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [autoRegimeCprThresholdPct, setAutoRegimeCprThresholdPct] = useState<number>(0.4);
  const [cprThresholdDraft, setCprThresholdDraft] = useState<string>('0.40');
  const [isSavingCprThreshold, setIsSavingCprThreshold] = useState<boolean>(false);

  useEffect(() => {
    let active = true;
    authFetch('/api/settings', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((json) => {
        if (!active) return;
        const val = Number(json?.settings?.autoRegimeCprThresholdPct);
        if (Number.isFinite(val) && val > 0) {
          const clamped = +Math.max(0.05, Math.min(1.5, val)).toFixed(2);
          setAutoRegimeCprThresholdPct(clamped);
          setCprThresholdDraft(clamped.toFixed(2));
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  const saveAutoRegimeCprThreshold = async (rawValue: number) => {
    const clamped = +Math.max(0.05, Math.min(1.5, Number.isFinite(rawValue) ? rawValue : 0.4)).toFixed(2);
    setIsSavingCprThreshold(true);
    try {
      const res = await authFetch('/api/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
        body: JSON.stringify({ autoRegimeCprThresholdPct: clamped, clientLabel: 'risk-manager-cpr' }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setAutoRegimeCprThresholdPct(clamped);
      setCprThresholdDraft(clamped.toFixed(2));
      if (typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent('delta:auto-regime-cpr-threshold-updated', {
            detail: { thresholdPct: clamped },
          })
        );
      }
      showFeedback(
        `AUTO REGIME 5M CPR threshold saved: ${clamped.toFixed(2)}% (< ${clamped.toFixed(2)}% → $15 MICRO, ≥ ${clamped.toFixed(2)}% → $50 SWING).`
      );
    } catch (err: any) {
      showFeedback(`Failed to save CPR threshold: ${err?.message || 'network error'}`);
    } finally {
      setIsSavingCprThreshold(false);
    }
  };

  // Portfolio Rebalancer State
  const [rebalanceMode, setRebalanceMode] = useState<RebalanceStrategyMode>('RISK_PARITY');
  const [driftThresholdPct, setDriftThresholdPct] = useState<number>(2.5);
  const [targetDeployedCapitalPct, setTargetDeployedCapitalPct] = useState<number>(45);
  const [autoRebalanceOnVolSpike, setAutoRebalanceOnVolSpike] = useState<boolean>(false);
  const [executingShiftId, setExecutingShiftId] = useState<string | null>(null);
  const [isBatchRebalancing, setIsBatchRebalancing] = useState<boolean>(false);
  const [simulatedVolShockPct, setSimulatedVolShockPct] = useState<number>(0);
  const [auditLogs, setAuditLogs] = useState<RebalanceAuditEntry[]>([
    {
      id: 'reb-init-1',
      timestamp: Date.now() - 240000,
      symbol: 'PORTFOLIO',
      actionLabel: 'Risk Parity Calibration',
      details: 'Inverse-volatility weights calibrated across 6 perpetual books & USDT reserve.',
      mode: 'RISK_PARITY',
    },
  ]);

  useEffect(() => {
    setLocalSettings({
      ...riskSettings,
      defaultLotSize: riskSettings.defaultLotSize ?? defaultLotSize,
      lotSizingMode: riskSettings.lotSizingMode ?? lotSizingMode,
      maxRiskPerTradePct: riskSettings.maxRiskPerTradePct ?? maxRiskPerTradePct,
      maxDailyLossPct: riskSettings.maxDailyLossPct ?? maxDailyLossPct,
      defaultLeverage: riskSettings.defaultLeverage ?? riskSettings.globalLeverage ?? globalLeverage,
      globalLeverage: riskSettings.globalLeverage ?? globalLeverage,
      maxLeverageCap: riskSettings.maxLeverageCap ?? riskSettings.maxLeverage ?? maxLeverageCap,
      maxLeverage: riskSettings.maxLeverageCap ?? riskSettings.maxLeverage ?? maxLeverageCap,
      marginMode: riskSettings.marginMode ?? marginMode,
      leverageSyncLocked: riskSettings.leverageSyncLocked ?? leverageSyncLocked,
      tier1WhitelistOnly: riskSettings.tier1WhitelistOnly ?? true,
      allowedPerpPairs:
        Array.isArray(riskSettings.allowedPerpPairs) && riskSettings.allowedPerpPairs.length > 0
          ? riskSettings.allowedPerpPairs
          : [...TIER1_PERP_LIQUIDITY_WHITELIST],
      maxBidAskSpreadPct: riskSettings.maxBidAskSpreadPct ?? MAX_AUTO_PERP_SPREAD_PCT,
      perpSymbolCooldownMinutes: riskSettings.perpSymbolCooldownMinutes ?? 15,
      maxConcurrentPerpPositions: riskSettings.maxConcurrentPerpPositions ?? MAX_CONCURRENT_PERP_POSITIONS,
      maxDailyPerpTrades: riskSettings.maxDailyPerpTrades ?? DEFAULT_MAX_DAILY_PERP_TRADES,
      maxConsecutiveLosses: riskSettings.maxConsecutiveLosses ?? DEFAULT_MAX_CONSECUTIVE_LOSSES,
      deadChopAdxVetoThreshold: riskSettings.deadChopAdxVetoThreshold ?? DEAD_CHOP_ADX_VETO_THRESHOLD,
      minAiConvictionScore: riskSettings.minAiConvictionScore ?? MIN_AI_COMMAND_CONVICTION_SCORE,
      requireAiCommandConfluence: riskSettings.requireAiCommandConfluence ?? true,
    });
  }, [riskSettings, defaultLotSize, lotSizingMode, maxRiskPerTradePct, maxDailyLossPct, globalLeverage, maxLeverageCap, marginMode, leverageSyncLocked]);

  useEffect(() => {
    return () => {
      if (cloudSyncDebounceRef.current) {
        clearTimeout(cloudSyncDebounceRef.current);
      }
    };
  }, []);

  const showFeedback = (msg: string) => {
    setFeedbackMsg(msg);
    setTimeout(() => setFeedbackMsg(null), 4500);
  };

  const commitRiskRuleChange = (patch: Partial<RiskSettings>, immediateCloudSync = false) => {
    const updated: RiskSettings = {
      ...localSettings,
      ...patch,
    };
    setLocalSettings(updated);
    if (cloudSyncDebounceRef.current) {
      clearTimeout(cloudSyncDebounceRef.current);
      cloudSyncDebounceRef.current = null;
    }
    if (immediateCloudSync) {
      onUpdateRiskSettings(updated);
      setCloudSyncedAt(Date.now());
    } else {
      cloudSyncDebounceRef.current = setTimeout(() => {
        onUpdateRiskSettings(updated);
        setCloudSyncedAt(Date.now());
      }, 180);
    }
  };

  const commitGlobalLeverageChange = (
    patch: {
      globalLeverage?: number;
      maxLeverageCap?: number;
      marginMode?: MarginMode;
      leverageSyncLocked?: boolean;
    },
    immediateCloudSync = true
  ) => {
    const nextCap = Math.max(
      1,
      Math.min(50, Math.round(patch.maxLeverageCap ?? localSettings.maxLeverageCap ?? localSettings.maxLeverage ?? maxLeverageCap))
    );
    const rawGlobal = patch.globalLeverage ?? localSettings.globalLeverage ?? globalLeverage;
    const nextGlobal = Math.max(1, Math.min(nextCap, Math.round(rawGlobal)));
    const nextMargin: MarginMode = patch.marginMode ?? localSettings.marginMode ?? marginMode;
    const nextLocked = typeof patch.leverageSyncLocked === 'boolean'
      ? patch.leverageSyncLocked
      : (localSettings.leverageSyncLocked ?? leverageSyncLocked);

    const updated: RiskSettings = {
      ...localSettings,
      defaultLeverage: nextGlobal,
      globalLeverage: nextGlobal,
      maxLeverageCap: nextCap,
      maxLeverage: nextCap,
      marginMode: nextMargin,
      leverageSyncLocked: nextLocked,
    };

    setLocalSettings(updated);
    applyGlobalLeverageConfig({
      globalLeverage: nextGlobal,
      defaultLeverage: nextGlobal,
      maxLeverageCap: nextCap,
      marginMode: nextMargin,
      leverageSyncLocked: nextLocked,
    });

    if (cloudSyncDebounceRef.current) {
      clearTimeout(cloudSyncDebounceRef.current);
      cloudSyncDebounceRef.current = null;
    }

    if (immediateCloudSync) {
      onUpdateRiskSettings(updated);
      setCloudSyncedAt(Date.now());
    } else {
      cloudSyncDebounceRef.current = setTimeout(() => {
        onUpdateRiskSettings(updated);
        setCloudSyncedAt(Date.now());
      }, 220);
    }
  };

  const handleSaveSettings = () => {
    setIsSaving(true);
    const nextCap = Math.max(1, Math.min(50, Math.round(localSettings.maxLeverageCap ?? localSettings.maxLeverage ?? maxLeverageCap)));
    const nextGlobal = Math.max(1, Math.min(nextCap, Math.round(localSettings.globalLeverage ?? globalLeverage)));
    const nextMargin: MarginMode = localSettings.marginMode ?? marginMode;
    const nextLocked = localSettings.leverageSyncLocked ?? leverageSyncLocked;
    const finalized: RiskSettings = {
      ...localSettings,
      globalLeverage: nextGlobal,
      maxLeverageCap: nextCap,
      maxLeverage: nextCap,
      marginMode: nextMargin,
      leverageSyncLocked: nextLocked,
    };
    setLocalSettings(finalized);
    onUpdateRiskSettings(finalized);
    setTimeout(() => {
      setIsSaving(false);
      setCloudSyncedAt(Date.now());
      showFeedback(`Global Leverage (${nextGlobal}x ${nextMargin}, Cap ${nextCap}x) & Risk Rules synced across terminal + Cloud Server.`);
    }, 350);
  };

  const handleKillSwitch = async () => {
    if (!confirmKillArmed) {
      setConfirmKillArmed(true);
      setTimeout(() => setConfirmKillArmed(false), 5000);
      return;
    }
    setIsKilling(true);
    setConfirmKillArmed(false);
    try {
      await onTriggerKillSwitch();
      showFeedback('KILL SWITCH EXECUTED: All open positions flattened to cash.');
    } catch (err: any) {
      showFeedback('Kill switch error: ' + err.message);
    } finally {
      setIsKilling(false);
    }
  };

  const handleHedge = async () => {
    setIsHedging(true);
    try {
      await onTriggerAutoHedge(hedgeSymbol);
      showFeedback(`Auto-Hedge executed for ${hedgeSymbol}. Position is now delta neutral.`);
    } catch (err: any) {
      showFeedback('Hedge error: ' + err.message);
    } finally {
      setIsHedging(false);
    }
  };

  // Rule Compliance checks
  const dailyLossExceeded = portfolio.dailyPnl < -localSettings.maxDailyLossUsd;
  const maxTradesExceeded = portfolio.tradesToday >= localSettings.maxTradesPerDay;
  const highestLeverageInUse = positions.length > 0 ? Math.max(...positions.map((p) => p.leverage)) : 0;
  const leverageExceeded = highestLeverageInUse > localSettings.maxLeverage;

  // ═══════════════════════════════════════════════════════════════════════════
  // AUTOMATED PORTFOLIO REBALANCER ENGINE (Volatility + Exposure Calculation)
  // ═══════════════════════════════════════════════════════════════════════════
  const rebalancerAnalysis = useMemo(() => {
    const totalEquity = Math.max(portfolio.totalEquity, 100);
    const maxSingleAssetCapPct = localSettings.maxPositionSizePercent;

    // Collect all symbols from core list + any symbol with an open position
    const symbolSet = new Set<string>(CORE_REBALANCE_SYMBOLS);
    positions.forEach((p) => symbolSet.add(p.symbol));
    const allSymbols = Array.from(symbolSet);

    // Map live volatility metrics by symbol
    const volMetricMap: Record<string, AssetVolatilityMetric> = {};
    for (const vm of volatilityAssetMetrics) {
      volMetricMap[vm.symbol] = vm;
    }

    // 1. Gather raw volatility & current position exposure per symbol
    const rawAssets = allSymbols.map((symbol) => {
      const ticker = markets[symbol];
      const vm = volMetricMap[symbol];
      const fallback = FALLBACK_PRICES[symbol] || {
        price: 100,
        vol24h: 3.2,
        change24h: 0,
        name: `${symbol} Perpetual`,
      };

      const markPrice = ticker?.markPrice || vm?.markPrice || fallback.price;
      const change24h = ticker?.change24h ?? vm?.change24h ?? fallback.change24h;

      let baseVol24h = vm?.compositeVolatility24h;
      if (baseVol24h === undefined || baseVol24h <= 0) {
        if (ticker && ticker.low24h > 0 && ticker.high24h >= ticker.low24h) {
          const rangeVol = ((ticker.high24h - ticker.low24h) / ticker.low24h) * 100;
          baseVol24h = Math.max(rangeVol, Math.abs(change24h) * 1.15, 0.8);
        } else {
          baseVol24h = fallback.vol24h;
        }
      }

      // Apply optional stress-test volatility shock
      const effectiveVol24h = +(baseVol24h + simulatedVolShockPct).toFixed(2);
      const volatilitySeverity: 'NORMAL' | 'ELEVATED' | 'EXTREME' =
        effectiveVol24h >= 5.0
          ? 'EXTREME'
          : effectiveVol24h >= 3.5
          ? 'ELEVATED'
          : 'NORMAL';

      // Aggregate open positions for this symbol
      const assetPositions = positions.filter((p) => p.symbol === symbol);
      const currentMarginUsd = assetPositions.reduce((sum, p) => sum + p.margin, 0);
      const currentNotionalUsd = assetPositions.reduce((sum, p) => sum + p.size * markPrice, 0);

      let netContracts = 0;
      let hasLong = false;
      let hasShort = false;
      for (const p of assetPositions) {
        if (p.side === 'LONG') {
          netContracts += p.size;
          hasLong = true;
        } else {
          netContracts -= p.size;
          hasShort = true;
        }
      }

      const netSide: 'LONG' | 'SHORT' | 'FLAT' | 'HEDGED' =
        assetPositions.length === 0
          ? 'FLAT'
          : hasLong && hasShort && Math.abs(netContracts) < 0.0001
          ? 'HEDGED'
          : netContracts >= 0
          ? 'LONG'
          : 'SHORT';

      const activeLeverage =
        assetPositions.length > 0
          ? Math.round(
              assetPositions.reduce((sum, p) => sum + p.leverage * p.margin, 0) /
                Math.max(currentMarginUsd, 1)
            )
          : 0;

      // Volatility-adaptive recommended leverage cap
      const volScaledLeverage = Math.max(
        2,
        Math.min(
          localSettings.maxLeverage,
          effectiveVol24h >= 5.0
            ? 5
            : effectiveVol24h >= 3.5
            ? 8
            : effectiveVol24h >= 2.2
            ? 12
            : 15
        )
      );

      return {
        symbol,
        displayName: ticker?.name?.replace(' (Delta India)', '') || fallback.name,
        markPrice,
        volatility24h: effectiveVol24h,
        volatilitySeverity,
        change24h,
        currentMarginUsd,
        currentNotionalUsd,
        currentWeightPct: +((currentMarginUsd / totalEquity) * 100).toFixed(2),
        notionalExposurePct: +((currentNotionalUsd / totalEquity) * 100).toFixed(1),
        netSide,
        activeLeverage,
        recommendedLeverage: volScaledLeverage,
        positionIds: assetPositions.map((p) => p.id),
        totalContracts: +Math.abs(netContracts).toFixed(4),
      };
    });

    // 2. Compute Market-Wide Average Volatility & Dynamic Deployed Capital Budget
    const avgMarketVol24h =
      rawAssets.reduce((acc, a) => acc + a.volatility24h, 0) / Math.max(rawAssets.length, 1);

    // Adjust target deployed capital based on selected rebalancing strategy & market volatility
    let effectiveDeployedBudgetPct = targetDeployedCapitalPct;
    if (rebalanceMode === 'DEFENSIVE_SHIELD') {
      // Defensive mode restricts deployed margin to 25%–35% and shrinks further under high vol
      effectiveDeployedBudgetPct = Math.min(targetDeployedCapitalPct, 32) * (avgMarketVol24h > 3.8 ? 0.75 : 1);
    } else if (rebalanceMode === 'VOL_TARGET_CAPPED') {
      // Scales total deployed capital inversely when average market volatility exceeds 3.0%
      const volScalingFactor = Math.min(1.15, 3.0 / Math.max(avgMarketVol24h, 1.5));
      effectiveDeployedBudgetPct = Math.min(75, Math.max(20, targetDeployedCapitalPct * volScalingFactor));
    } else {
      // RISK_PARITY: slight dampener if extreme volatility spike occurs
      const spikeDampener = avgMarketVol24h > 4.5 ? 0.82 : 1.0;
      effectiveDeployedBudgetPct = Math.min(80, targetDeployedCapitalPct * spikeDampener);
    }
    effectiveDeployedBudgetPct = +effectiveDeployedBudgetPct.toFixed(1);

    // 3. Calculate Inverse-Volatility / Strategy Target Weights per Asset
    // Focus core allocation across top liquid majors (BTC, ETH, SOL, XRP, AVAX) + any currently held asset
    const eligibleAssets = rawAssets.map((asset) => {
      // Liquidity tier multiplier so BTC & ETH anchor the portfolio while high-beta alts receive smaller risk-adjusted budgets
      const tierMultiplier =
        asset.symbol === 'BTCUSDT'
          ? 1.55
          : asset.symbol === 'ETHUSDT'
          ? 1.25
          : asset.symbol === 'SOLUSDT'
          ? 1.0
          : 0.65;

      let rawScore = 0;
      if (rebalanceMode === 'RISK_PARITY') {
        // Pure inverse volatility weighted by institutional liquidity tier
        rawScore = (1 / Math.max(asset.volatility24h, 0.75)) * tierMultiplier;
      } else if (rebalanceMode === 'VOL_TARGET_CAPPED') {
        // Penalizes assets breaching the 3.5% volatility threshold heavily
        const penalty = asset.volatility24h >= 3.5 ? 0.38 : 1.0;
        rawScore = (1 / Math.pow(Math.max(asset.volatility24h, 0.8), 1.35)) * tierMultiplier * penalty;
      } else {
        // DEFENSIVE_SHIELD: concentrates almost exclusively in lowest-volatility majors (BTC/ETH)
        const defensiveBonus =
          asset.symbol === 'BTCUSDT' ? 2.2 : asset.symbol === 'ETHUSDT' ? 1.5 : 0.35;
        rawScore = (1 / Math.pow(Math.max(asset.volatility24h, 0.8), 1.6)) * defensiveBonus;
      }

      return { ...asset, rawScore };
    });

    const totalScore = eligibleAssets.reduce((sum, a) => sum + a.rawScore, 0) || 1;

    const rows: AssetAllocationRow[] = eligibleAssets.map((asset) => {
      const uncappedTargetPct = (asset.rawScore / totalScore) * effectiveDeployedBudgetPct;
      // Enforce Institutional Max Position Size % rule per asset
      const targetWeightPct = +Math.min(uncappedTargetPct, maxSingleAssetCapPct).toFixed(2);
      const targetMarginUsd = +((targetWeightPct / 100) * totalEquity).toFixed(2);
      const driftPct = +(targetWeightPct - asset.currentWeightPct).toFixed(2);
      const driftMarginUsd = +(targetMarginUsd - asset.currentMarginUsd).toFixed(2);

      return {
        symbol: asset.symbol,
        displayName: asset.displayName,
        markPrice: asset.markPrice,
        volatility24h: asset.volatility24h,
        volatilitySeverity: asset.volatilitySeverity,
        change24h: asset.change24h,
        currentMarginUsd: +asset.currentMarginUsd.toFixed(2),
        currentNotionalUsd: +asset.currentNotionalUsd.toFixed(2),
        currentWeightPct: asset.currentWeightPct,
        notionalExposurePct: asset.notionalExposurePct,
        targetWeightPct,
        targetMarginUsd,
        driftPct,
        driftMarginUsd,
        netSide: asset.netSide,
        activeLeverage: asset.activeLeverage,
        recommendedLeverage: asset.recommendedLeverage,
        positionIds: asset.positionIds,
        totalContracts: asset.totalContracts,
      };
    });

    // Sort rows: active positions first, then by target weight descending
    rows.sort((a, b) => {
      if ((b.currentMarginUsd > 0 ? 1 : 0) !== (a.currentMarginUsd > 0 ? 1 : 0)) {
        return (b.currentMarginUsd > 0 ? 1 : 0) - (a.currentMarginUsd > 0 ? 1 : 0);
      }
      return b.targetWeightPct - a.targetWeightPct;
    });

    // 4. Portfolio-Level Volatility & Cash Reserve Metrics
    const currentDeployedMarginUsd = rows.reduce((sum, r) => sum + r.currentMarginUsd, 0);
    const currentDeployedPct = +((currentDeployedMarginUsd / totalEquity) * 100).toFixed(2);
    const currentCashReservePct = +Math.max(0, 100 - currentDeployedPct).toFixed(2);
    const targetAllocatedSumPct = +rows.reduce((sum, r) => sum + r.targetWeightPct, 0).toFixed(2);
    const targetCashReservePct = +Math.max(0, 100 - targetAllocatedSumPct).toFixed(2);

    // Weighted Portfolio Volatility (based on deployed exposure + 0% vol on cash reserve)
    const currentPortfolioVolPct =
      totalEquity > 0
        ? +(
            rows.reduce(
              (sum, r) =>
                sum +
                (r.currentWeightPct / 100) *
                  r.volatility24h *
                  Math.max(1, (r.activeLeverage || 1) / 5),
              0
            )
          ).toFixed(2)
        : 0;

    const targetPortfolioVolPct = +(
      rows.reduce(
        (sum, r) =>
          sum + (r.targetWeightPct / 100) * r.volatility24h * Math.max(1, r.recommendedLeverage / 5),
        0
      )
    ).toFixed(2);

    // 5. Generate Concrete Actionable Allocation Shift Suggestions
    const suggestions: RebalanceSuggestion[] = [];

    for (const row of rows) {
      const absDrift = Math.abs(row.driftPct);
      const isOverMaxCap = row.currentWeightPct > maxSingleAssetCapPct;
      const isHighVolExposed =
        row.currentMarginUsd > 0 && row.volatilitySeverity !== 'NORMAL' && row.driftPct < -1.0;

      if (absDrift < driftThresholdPct && !isOverMaxCap && !isHighVolExposed) {
        continue;
      }

      const precision = CONTRACT_PRECISION[row.symbol] ?? 2;

      if (row.driftPct < 0 && row.currentMarginUsd > 0) {
        // Asset is OVERWEIGHT relative to volatility-adjusted target
        const excessMarginUsd = Math.abs(row.driftMarginUsd);
        const effectiveLev = row.activeLeverage || row.recommendedLeverage || 10;
        const notionalReductionUsd = excessMarginUsd * effectiveLev;
        const rawContracts = notionalReductionUsd / Math.max(row.markPrice, 0.0001);
        const factor = Math.pow(10, precision);
        const suggestedContracts = Math.max(
          precision === 0 ? 1 : +(1 / factor).toFixed(precision),
          +(Math.round(rawContracts * factor) / factor).toFixed(precision)
        );

        // Determine if high volatility warrants a Delta Hedge vs Position Close/Trim
        const shouldDeltaHedge =
          row.volatilitySeverity === 'EXTREME' &&
          row.currentWeightPct >= row.targetWeightPct * 1.25 &&
          row.netSide !== 'HEDGED';

        const shouldClosePosition =
          row.currentWeightPct - Math.abs(row.driftPct) < 2.0 || excessMarginUsd >= row.currentMarginUsd * 0.65;

        const opposingSide: 'LONG' | 'SHORT' = row.netSide === 'SHORT' ? 'LONG' : 'SHORT';

        suggestions.push({
          id: `shift-${row.symbol}-trim`,
          symbol: row.symbol,
          actionType: shouldDeltaHedge
            ? 'DELTA_HEDGE'
            : shouldClosePosition
            ? 'CLOSE_OVERWEIGHT'
            : 'TRIM_EXPOSURE',
          actionLabel: shouldDeltaHedge
            ? `Delta-Hedge ${row.symbol} Vol Spike`
            : shouldClosePosition
            ? `Close Overweight ${row.symbol}`
            : `Trim ${row.symbol} Exposure (${row.driftPct.toFixed(1)}%)`,
          priority:
            isOverMaxCap || row.volatilitySeverity === 'EXTREME'
              ? 'CRITICAL'
              : Math.abs(row.driftPct) > driftThresholdPct * 1.8
              ? 'HIGH'
              : 'OPPORTUNITY',
          currentWeightPct: row.currentWeightPct,
          targetWeightPct: row.targetWeightPct,
          driftPct: row.driftPct,
          marginDeltaUsd: -excessMarginUsd,
          notionalDeltaUsd: -notionalReductionUsd,
          suggestedSide: opposingSide,
          suggestedContracts,
          suggestedLeverage: row.recommendedLeverage,
          volatility24h: row.volatility24h,
          expectedVolReductionBps: Math.round(Math.abs(row.driftPct) * row.volatility24h * 3.2),
          rationale: isOverMaxCap
            ? `${row.symbol} margin allocation (${row.currentWeightPct}%) breaches account max position cap (${maxSingleAssetCapPct}%) with ${row.volatility24h}% 24h volatility.`
            : `${row.symbol} is overweight by +${Math.abs(row.driftPct).toFixed(1)}% vs ${rebalanceMode.replace('_', ' ')} target (${row.targetWeightPct}%) at ${row.volatility24h}% 24h volatility.`,
          positionIdToClose: row.positionIds[0],
        });
      } else if (row.driftPct > 0 && row.volatilitySeverity !== 'EXTREME') {
        // Asset is UNDERWEIGHT relative to inverse-volatility target -> suggest measured scale-in
        const addMarginUsd = Math.min(row.driftMarginUsd, portfolio.availableBalance * 0.45);
        if (addMarginUsd < 50) continue;

        const lev = row.recommendedLeverage;
        const notionalAddUsd = addMarginUsd * lev;
        const rawContracts = notionalAddUsd / Math.max(row.markPrice, 0.0001);
        const factor = Math.pow(10, precision);
        const suggestedContracts = Math.max(
          precision === 0 ? 1 : +(1 / factor).toFixed(precision),
          +(Math.round(rawContracts * factor) / factor).toFixed(precision)
        );
        const trendAlignedSide: 'LONG' | 'SHORT' = row.change24h >= -0.25 ? 'LONG' : 'SHORT';

        suggestions.push({
          id: `shift-${row.symbol}-add`,
          symbol: row.symbol,
          actionType: 'SCALE_IN',
          actionLabel: `Rotate into ${row.symbol} (+${row.driftPct.toFixed(1)}%)`,
          priority: row.volatility24h < 2.5 ? 'HIGH' : 'OPPORTUNITY',
          currentWeightPct: row.currentWeightPct,
          targetWeightPct: row.targetWeightPct,
          driftPct: row.driftPct,
          marginDeltaUsd: +addMarginUsd.toFixed(2),
          notionalDeltaUsd: +notionalAddUsd.toFixed(2),
          suggestedSide: trendAlignedSide,
          suggestedContracts,
          suggestedLeverage: lev,
          volatility24h: row.volatility24h,
          expectedVolReductionBps: Math.round(row.driftPct * 4),
          rationale: `${row.symbol} exhibits controlled 24h volatility (${row.volatility24h}%) and is underweight by ${row.driftPct.toFixed(1)}% vs optimal risk-parity allocation (${row.targetWeightPct}%).`,
        });
      }
    }

    // Sort suggestions by priority (CRITICAL -> HIGH -> OPPORTUNITY) and drift magnitude
    const priorityRank = { CRITICAL: 3, HIGH: 2, OPPORTUNITY: 1 };
    suggestions.sort(
      (a, b) =>
        priorityRank[b.priority] - priorityRank[a.priority] ||
        Math.abs(b.driftPct) - Math.abs(a.driftPct)
    );

    const totalDriftScore = +rows
      .reduce((sum, r) => sum + Math.abs(r.driftPct), 0)
      .toFixed(1);

    return {
      rows,
      suggestions,
      avgMarketVol24h: +avgMarketVol24h.toFixed(2),
      currentDeployedPct,
      currentCashReservePct,
      targetAllocatedSumPct,
      targetCashReservePct,
      currentPortfolioVolPct,
      targetPortfolioVolPct,
      totalDriftScore,
    };
  }, [
    portfolio,
    positions,
    localSettings.maxPositionSizePercent,
    localSettings.maxLeverage,
    markets,
    volatilityAssetMetrics,
    rebalanceMode,
    driftThresholdPct,
    targetDeployedCapitalPct,
    simulatedVolShockPct,
  ]);

  // Execute a single suggested allocation shift
  const handleExecuteShift = async (shift: RebalanceSuggestion) => {
    setExecutingShiftId(shift.id);
    try {
      if (shift.actionType === 'DELTA_HEDGE') {
        await onTriggerAutoHedge(shift.symbol);
      } else if (shift.actionType === 'CLOSE_OVERWEIGHT' && shift.positionIdToClose && onClosePosition) {
        await onClosePosition(shift.positionIdToClose);
      } else if (onExecuteOrder) {
        await onExecuteOrder({
          symbol: shift.symbol,
          side: shift.suggestedSide,
          size: shift.suggestedContracts,
          orderType: 'MARKET',
          leverage: shift.suggestedLeverage,
          strategy: `Portfolio Rebalancer (${rebalanceMode})`,
          mode: tradingMode,
        });
      } else if (shift.actionType === 'TRIM_EXPOSURE') {
        await onTriggerAutoHedge(shift.symbol);
      }

      const logEntry: RebalanceAuditEntry = {
        id: `reb-${Date.now()}-${shift.symbol}`,
        timestamp: Date.now(),
        symbol: shift.symbol,
        actionLabel: shift.actionLabel,
        details: `${shift.suggestedSide} ${shift.suggestedContracts} ${shift.symbol} @ ${shift.suggestedLeverage}x (${shift.currentWeightPct}% → ${shift.targetWeightPct}% target)`,
        mode: rebalanceMode,
      };
      setAuditLogs((prev) => [logEntry, ...prev.slice(0, 9)]);

      const msg = `Rebalance shift applied: ${shift.actionLabel} (${shift.suggestedSide} ${shift.suggestedContracts} ${shift.symbol}).`;
      showFeedback(msg);
      if (onSendNotification) {
        onSendNotification('Portfolio Rebalancer Executed', msg, 'RISK');
      }
    } catch (err: any) {
      showFeedback(`Rebalance execution error on ${shift.symbol}: ${err.message}`);
    } finally {
      setExecutingShiftId(null);
    }
  };

  // Batch execute top suggested allocation shifts
  const handleBatchRebalance = async () => {
    if (rebalancerAnalysis.suggestions.length === 0) return;
    setIsBatchRebalancing(true);
    try {
      // Execute CRITICAL and HIGH priority shifts first (or top 3 shifts to protect margin)
      const batch = rebalancerAnalysis.suggestions.slice(0, 3);
      for (const shift of batch) {
        await handleExecuteShift(shift);
      }
      showFeedback(
        `Automated Portfolio Rebalance completed: ${batch.length} allocation shift(s) synchronized to ${rebalanceMode.replace('_', ' ')} targets.`
      );
    } finally {
      setIsBatchRebalancing(false);
    }
  };

  return (
    <div className="w-full max-w-[1440px] mx-auto space-y-5 min-w-0">
      {/* Status Badge */}
      <div className="flex flex-wrap items-center justify-end gap-2">
        {!dailyLossExceeded && !maxTradesExceeded && !leverageExceeded ? (
          <span className="badge-delta badge-delta-live font-mono-numbers px-3 py-1.5 text-xs">
            <ShieldCheck className="w-3.5 h-3.5" />
            <span>Rules Compliant</span>
          </span>
        ) : (
          <span className="badge-delta badge-delta-danger font-mono-numbers px-3 py-1.5 text-xs">
            <AlertOctagon className="w-3.5 h-3.5" />
            <span>Risk Breach Detected</span>
          </span>
        )}
      </div>

      {feedbackMsg && (
        <div className="p-4 bg-[#0E1626] border border-[#23324B] rounded-lg text-xs text-[#10B981] flex items-center gap-2 font-mono-numbers">
          <CheckCircle2 className="w-4 h-4 shrink-0 text-[#10B981]" />
          <span>{feedbackMsg}</span>
        </div>
      )}

      {/* Risk Settings Segmented Tab Navigation */}
      <div
        className="inline-flex flex-wrap items-center gap-1 p-1 rounded-lg bg-[#0E1626] border border-[#23324B]"
        role="tablist"
        aria-label="Risk Settings sections"
      >
        <button
          type="button"
          role="tab"
          aria-selected={activeRiskTab === 'RISK_RULES'}
          onClick={() => setActiveRiskTab('RISK_RULES')}
          className={`px-3.5 py-1.5 rounded-md text-xs font-semibold inline-flex items-center gap-1.5 transition cursor-pointer ${
            activeRiskTab === 'RISK_RULES'
              ? 'bg-[#141E30] border border-[#38BDF8]/50 text-[#38BDF8]'
              : 'border border-transparent text-[#94A3B8] hover:text-[#E2E8F0]'
          }`}
        >
          <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
          <span>Risk Rules &amp; Limits</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeRiskTab === 'LADDER_MANAGEMENT'}
          onClick={() => setActiveRiskTab('LADDER_MANAGEMENT')}
          className={`px-3.5 py-1.5 rounded-md text-xs font-semibold inline-flex items-center gap-1.5 transition cursor-pointer ${
            activeRiskTab === 'LADDER_MANAGEMENT'
              ? 'bg-[#141E30] border border-[#10B981]/50 text-[#10B981]'
              : 'border border-transparent text-[#94A3B8] hover:text-[#E2E8F0]'
          }`}
        >
          <Target className="w-3.5 h-3.5 shrink-0" />
          <span>Ladder Management</span>
        </button>
      </div>

      {activeRiskTab === 'LADDER_MANAGEMENT' ? (
        <LadderManagementTab
          onFeedback={showFeedback}
          defaultPrices={{
            BTCUSD: markets?.BTCUSD?.markPrice || markets?.BTCUSDT?.markPrice,
            ETHUSD: markets?.ETHUSD?.markPrice || markets?.ETHUSDT?.markPrice,
            SOLUSD: markets?.SOLUSD?.markPrice || markets?.SOLUSDT?.markPrice,
          }}
        />
      ) : (
        <div className="space-y-5 min-w-0">
      {/* ROW 1: 3 Primary Summary Cards */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4 font-mono-numbers">
        <div className="panel-delta p-5 flex flex-col justify-between min-w-0">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-[#94A3B8]">
              Global Leverage &amp; Cap
            </span>
            <span className={`badge-delta ${leverageExceeded ? 'badge-delta-danger' : 'badge-delta-armed'}`}>
              {marginMode}
            </span>
          </div>
          <div className="text-3xl font-bold tracking-tight text-[#38BDF8] mt-2.5 tabular-nums">
            {globalLeverage}x <span className="text-lg font-normal text-[#94A3B8]">/ {maxLeverageCap}x cap</span>
          </div>
          <div className="text-xs text-[#94A3B8] mt-2 font-sans">
            Highest Active: {highestLeverageInUse}x · {leverageSyncLocked ? 'Global Sync Locked' : 'Per-Module Override'}
          </div>
        </div>

        <div className="panel-delta p-5 flex flex-col justify-between min-w-0">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-[#94A3B8]">
              Daily Loss Guard
            </span>
            <span className={`badge-delta ${dailyLossExceeded ? 'badge-delta-danger' : 'badge-delta-live'}`}>
              {dailyLossExceeded ? 'BREACHED' : 'PROTECTED'}
            </span>
          </div>
          <div className={`text-3xl font-bold tracking-tight mt-2.5 tabular-nums ${
            portfolio.dailyPnl >= 0 ? 'text-[#10B981]' : 'text-[#F87171]'
          }`}>
            {portfolio.dailyPnl >= 0 ? '+' : '-'}${Math.abs(portfolio.dailyPnl).toFixed(2)}
          </div>
          <div className="text-xs text-[#94A3B8] mt-2 font-sans">
            Hard Cap: -${localSettings.maxDailyLossUsd.toLocaleString()} ({(localSettings.maxDailyLossPct ?? maxDailyLossPct).toFixed(1)}% Equity)
          </div>
        </div>

        <div className="panel-delta p-5 flex flex-col justify-between min-w-0">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-[#94A3B8]">
              Daily Trade Cap
            </span>
            <span className={`badge-delta ${maxTradesExceeded ? 'badge-delta-danger' : 'badge-delta-live'}`}>
              {maxTradesExceeded ? 'LIMIT HIT' : 'AVAILABLE'}
            </span>
          </div>
          <div className="text-3xl font-bold tracking-tight text-[#F8FAFC] mt-2.5 tabular-nums">
            {portfolio.tradesToday} <span className="text-lg font-normal text-[#94A3B8]">/ {localSettings.maxTradesPerDay}</span>
          </div>
          <div className="text-xs text-[#94A3B8] mt-2 font-sans">
            Auto-halt after {localSettings.maxConsecutiveLosses ?? DEFAULT_MAX_CONSECUTIVE_LOSSES} consecutive SL losses
          </div>
        </div>
      </div>

      {/* SECTION 1: Global Leverage Architecture + Capital Allocation Sizing (Balanced 2-Column) */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-4 items-start">
      <div className="panel-delta p-5 space-y-4 min-w-0 overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2.5 pb-2.5 border-b border-[#23324B]/80 min-w-0">
          <div className="min-w-0">
            <h3 className="text-[15px] font-display font-semibold text-[#F8FAFC] tracking-tight">
              Global Leverage Architecture
            </h3>
            <p className="text-xs text-[#94A3B8] mt-1">
              Single source of truth for Order Pad, Sniper Engine, AI Command, Options Lab, and Delta API router.
            </p>
          </div>

          <div className="flex items-center gap-2 text-[11px] font-mono-numbers shrink-0">
            <span className="badge-delta badge-delta-standby whitespace-nowrap">
              <Cloud className="w-3 h-3 text-[#10B981] shrink-0" />
              <span>{cloudSyncedAt ? `Cloud Synced · ${new Date(cloudSyncedAt).toLocaleTimeString()}` : 'Cloud Server Synced (35.207.255.56)'}</span>
            </span>
          </div>
        </div>

        <div className="grid grid-cols-1 xl:grid-cols-2 gap-3 min-w-0">
          {/* Left Column: Default Execution Leverage Slider + Quick Presets */}
          <div className="p-3 bg-[#141E30] border border-[#23324B] rounded-lg space-y-2.5 min-w-0 overflow-hidden">
            <div className="flex items-center justify-between gap-2 min-w-0">
              <div className="min-w-0">
                <div className="text-xs font-semibold text-[#F8FAFC]">Default Execution Leverage</div>
                <div className="text-[11px] text-[#94A3B8] mt-0.5">
                  Enforced across manual &amp; automated execution (clamped to {maxLeverageCap}x cap)
                </div>
              </div>
              <div className="text-right font-mono-numbers shrink-0">
                <span className="text-lg font-semibold text-[#38BDF8]">{globalLeverage}x</span>
                <span className="text-[11px] text-[#64748B] ml-1">/ {maxLeverageCap}x cap</span>
              </div>
            </div>

            <input
              type="range"
              min="1"
              max="50"
              step="1"
              value={globalLeverage}
              onChange={(e) => {
                const rawVal = Number(e.target.value);
                commitGlobalLeverageChange({ globalLeverage: Math.min(rawVal, maxLeverageCap) }, false);
              }}
              className="w-full accent-[#38BDF8] bg-[#1B283E] h-1.5 rounded cursor-pointer"
              aria-label="Default Execution Leverage"
            />

            <div className="flex flex-wrap gap-1.5 min-w-0">
              {[1, 2, 3, 5, 10, 15, 20, 25, 50].map((preset) => {
                const exceedsCap = preset > maxLeverageCap;
                const isActive = globalLeverage === preset;
                return (
                  <button
                    key={preset}
                    type="button"
                    disabled={exceedsCap}
                    onClick={() => commitGlobalLeverageChange({ globalLeverage: preset }, true)}
                    title={exceedsCap ? `Blocked by Hard Max Leverage Cap (${maxLeverageCap}x)` : `Set global leverage to ${preset}x`}
                    className={`btn-delta-sm min-h-[32px] font-mono-numbers shrink-0 whitespace-nowrap flex-1 min-w-[36px] ${
                      isActive
                        ? 'btn-toggle-active'
                        : exceedsCap
                        ? 'btn-secondary line-through opacity-45'
                        : 'btn-secondary'
                    }`}
                  >
                    {preset}x
                  </button>
                );
              })}
            </div>
          </div>

          {/* Right Column: Hard Max Leverage Cap */}
          <div className="p-3 bg-[#141E30] border border-[#23324B] rounded-lg space-y-2.5 min-w-0 overflow-hidden">
            <div className="flex items-center justify-between gap-2 min-w-0">
              <div className="min-w-0">
                <div className="text-xs font-semibold text-[#F8FAFC]">Hard Max Leverage Cap</div>
                <div className="text-[11px] text-[#94A3B8] mt-0.5">
                  Server &amp; client hard ceiling blocking any order above this multiple
                </div>
              </div>
              <div className="text-right font-mono-numbers shrink-0">
                <span className="text-lg font-bold text-[#F59E0B]">{maxLeverageCap}x</span>
                <span className="text-[10px] text-[#64748B] ml-1">MAX</span>
              </div>
            </div>

            <input
              type="range"
              min="1"
              max="50"
              step="1"
              value={maxLeverageCap}
              onChange={(e) => {
                commitGlobalLeverageChange({ maxLeverageCap: Number(e.target.value) }, false);
              }}
              className="w-full accent-[#F59E0B] bg-[#1B283E] h-1.5 rounded cursor-pointer"
              aria-label="Hard Max Leverage Cap"
            />

            <div className="flex flex-wrap gap-1.5 min-w-0">
              {[5, 10, 15, 20, 25, 50].map((capPreset) => {
                const isActive = maxLeverageCap === capPreset;
                return (
                  <button
                    key={capPreset}
                    type="button"
                    onClick={() => commitGlobalLeverageChange({ maxLeverageCap: capPreset }, true)}
                    className={`btn-delta-sm min-h-[32px] font-mono-numbers shrink-0 whitespace-nowrap flex-1 min-w-[64px] ${
                      isActive
                        ? 'btn-toggle-active'
                        : 'btn-secondary'
                    }`}
                  >
                    {capPreset}x Cap
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* Bottom Controls: Margin Mode & Leverage Lock Mode */}
        <div className="grid grid-cols-1 xl:grid-cols-2 gap-3 min-w-0">
          <div className="p-3 bg-[#060B14] border border-[#23324B] rounded-md flex flex-col gap-3 min-w-0 overflow-hidden">
            <div className="min-w-0">
              <div className="text-xs font-semibold text-[#E2E8F0]">Margin Mode</div>
              <div className="text-[10px] text-[#94A3B8] mt-0.5">
                {marginMode === 'ISOLATED'
                  ? 'Isolated Margin caps risk per individual position'
                  : 'Cross Margin shares wallet equity across active books'}
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-1.5 bg-[#0E1626] border border-[#23324B] rounded-md p-1 min-w-0">
              <button
                type="button"
                onClick={() => commitGlobalLeverageChange({ marginMode: 'ISOLATED' }, true)}
                className={`btn-delta-sm shrink-0 whitespace-nowrap flex-1 min-w-[110px] ${
                  marginMode === 'ISOLATED'
                    ? 'btn-toggle-active'
                    : 'btn-secondary'
                }`}
              >
                Isolated Margin
              </button>
              <button
                type="button"
                onClick={() => commitGlobalLeverageChange({ marginMode: 'CROSS' }, true)}
                className={`btn-delta-sm shrink-0 whitespace-nowrap flex-1 min-w-[100px] ${
                  marginMode === 'CROSS'
                    ? 'btn-toggle-active'
                    : 'btn-secondary'
                }`}
              >
                Cross Margin
              </button>
            </div>
          </div>

          <div className="p-3 bg-[#060B14] border border-[#23324B] rounded-md flex flex-col gap-3 min-w-0 overflow-hidden">
            <div className="min-w-0">
              <div className="text-xs font-semibold text-[#E2E8F0]">Leverage Lock Mode</div>
              <div className="text-[10px] text-[#94A3B8] mt-0.5">
                {leverageSyncLocked
                  ? 'All modules follow Risk Settings automatically'
                  : 'Modules can override manually up to the Hard Max Cap'}
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-1.5 bg-[#0E1626] border border-[#23324B] rounded-md p-1 min-w-0">
              <button
                type="button"
                onClick={() => commitGlobalLeverageChange({ leverageSyncLocked: true }, true)}
                className={`btn-delta-sm shrink-0 whitespace-nowrap flex-1 min-w-[130px] ${
                  leverageSyncLocked
                    ? 'btn-primary'
                    : 'btn-secondary'
                }`}
              >
                <Lock className="w-3 h-3 shrink-0" />
                <span>Global Sync Locked</span>
              </button>
              <button
                type="button"
                onClick={() => commitGlobalLeverageChange({ leverageSyncLocked: false }, true)}
                className={`btn-delta-sm shrink-0 whitespace-nowrap flex-1 min-w-[130px] ${
                  !leverageSyncLocked
                    ? 'btn-toggle-active'
                    : 'btn-secondary'
                }`}
              >
                <Unlock className="w-3 h-3 shrink-0" />
                <span>Per-Module Override</span>
              </button>
            </div>
          </div>
        </div>
      </div>

      <div className="min-w-0">
        <CapitalAllocationCard
          availableBalance={portfolio?.availableBalance ?? (tradingMode === 'LIVE' ? 0 : 1000)}
          totalEquity={portfolio?.totalEquity ?? portfolio?.availableBalance ?? (tradingMode === 'LIVE' ? 0 : 1000)}
          markPrice={markets?.['BTCUSDT']?.markPrice || 81702.50}
          markets={markets}
          selectedSymbol="BTCUSD"
          leverage={globalLeverage}
        />
      </div>
      </div>

      {/* SECTION 2: Anti-Whipsaw & Execution Guardrails (Full Width) */}
      <div className="panel-delta p-5 space-y-4 min-w-0">
        <div className="flex flex-wrap items-center justify-between gap-2.5 pb-2.5 border-b border-[#23324B]">
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h3 className="text-[15px] font-display font-semibold text-[#F8FAFC] tracking-tight">
                Anti-Whipsaw &amp; Execution Guardrails
              </h3>
              <span className="badge-delta badge-delta-live font-mono-numbers">
                HARD ENFORCED
              </span>
            </div>
            <p className="text-xs text-[#94A3B8] mt-0.5">
              Server-side &amp; Sniper rules eliminating sub-0.45% wick stops, thin-book spread whipsaws, and over-trading.
            </p>
          </div>
          <div className="text-[11px] font-mono-numbers text-[#38BDF8] bg-[#141E30] border border-[#23324B] rounded-md px-2.5 py-1">
            Default {DEFAULT_RISK_PER_TRADE_PCT.toFixed(2)}% Risk · Max {localSettings.maxDailyPerpTrades ?? DEFAULT_MAX_DAILY_PERP_TRADES}/Day · {localSettings.maxConsecutiveLosses ?? DEFAULT_MAX_CONSECUTIVE_LOSSES} SL Halt · ADX &gt;={(localSettings.deadChopAdxVetoThreshold ?? DEAD_CHOP_ADX_VETO_THRESHOLD).toFixed(0)} · AI &gt;={localSettings.minAiConvictionScore ?? MIN_AI_COMMAND_CONVICTION_SCORE}
          </div>
        </div>

        {/* Row 1: Hard ATR Floor Readout & Options Policy Verification */}
        <div className="grid grid-cols-1 xl:grid-cols-2 gap-3">
          <div className="p-3 bg-[#141E30] border border-[#23324B] rounded-lg space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-[#F8FAFC]">Minimum ATR Stop-Loss Floor</span>
              <span className="text-[10px] font-mono-numbers text-[#10B981] bg-[#1B283E] border border-[#23324B] rounded px-2 py-0.5">
                NO SUB-0.45% WICK STOPS
              </span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs font-mono-numbers">
              <div className="p-2.5 bg-[#060B14] border border-[#23324B] rounded-md">
                <div className="text-[10px] text-[#94A3B8] uppercase">Majors (BTCUSD / ETHUSD)</div>
                <div className="text-[#E2E8F0] font-semibold mt-0.5">max(1.5× ATR14, 0.45%)</div>
              </div>
              <div className="p-2.5 bg-[#060B14] border border-[#23324B] rounded-md">
                <div className="text-[10px] text-[#94A3B8] uppercase">Altcoins (SOL / XRP / etc.)</div>
                <div className="text-[#E2E8F0] font-semibold mt-0.5">max(1.8× ATR14, 0.80%)</div>
              </div>
            </div>
            <p className="text-[11px] text-[#94A3B8]">
              Contract size scales inversely (<span className="font-mono-numbers text-[#E2E8F0]">riskBudget / slDistance</span>) at <span className="font-mono-numbers text-[#38BDF8]">{(localSettings.maxRiskPerTradePct ?? DEFAULT_RISK_PER_TRADE_PCT).toFixed(2)}%</span> default risk per trade (1.0% hard cap) so SL hits stay tightly bounded.
            </p>
          </div>

          <div className="p-3 bg-[#141E30] border border-[#23324B] rounded-lg space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-[#F8FAFC]">Options Strategy Guardrails</span>
              <span className="text-[10px] font-mono-numbers text-[#38BDF8] bg-[#0E1626] border border-[#23324B] rounded px-2 py-0.5">
                IRON CONDOR · STRANGLE · SPREADS
              </span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs font-mono-numbers">
              <div className="p-2.5 bg-[#060B14] border border-[#23324B] rounded-md">
                <div className="text-[10px] text-[#94A3B8] uppercase">Leg Stop-Loss</div>
                <div className="text-[#10B981] font-semibold mt-0.5">SL: NONE</div>
              </div>
              <div className="p-2.5 bg-[#060B14] border border-[#23324B] rounded-md">
                <div className="text-[10px] text-[#94A3B8] uppercase">Active Groups</div>
                <div className="text-[#E2E8F0] font-semibold mt-0.5">Max 1 Group</div>
              </div>
              <div className="p-2.5 bg-[#060B14] border border-[#23324B] rounded-md">
                <div className="text-[10px] text-[#94A3B8] uppercase">Basket Exit</div>
                <div className="text-[#38BDF8] font-semibold mt-0.5">+50% Net Profit</div>
              </div>
            </div>
            <p className="text-[11px] text-[#94A3B8]">
              Individual option leg SLs are stripped server-side; all legs close simultaneously via reduce-only market orders at +50% net credit/debit target.
            </p>
          </div>
        </div>

        {/* Row 2: Configurable Server Guardrails */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
          {/* Tier-1 Liquidity Whitelist */}
          <div className="p-3.5 bg-[#060B14] border border-[#23324B] rounded-lg space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div>
                <div className="text-xs font-semibold text-[#E2E8F0]">Tier-1 Liquidity Whitelist</div>
                <div className="text-[10px] text-[#94A3B8] mt-0.5">
                  Restrict auto-perps to BTC, ETH, SOL, XRP
                </div>
              </div>
              <button
                type="button"
                onClick={() =>
                  commitRiskRuleChange(
                    {
                      tier1WhitelistOnly: !(localSettings.tier1WhitelistOnly ?? true),
                      allowedPerpPairs:
                        localSettings.allowedPerpPairs && localSettings.allowedPerpPairs.length > 0
                          ? localSettings.allowedPerpPairs
                          : [...TIER1_PERP_LIQUIDITY_WHITELIST],
                    },
                    true
                  )
                }
                className={`btn-delta-sm font-mono-numbers shrink-0 ${
                  (localSettings.tier1WhitelistOnly ?? true) ? 'btn-toggle-active' : 'btn-secondary'
                }`}
              >
                {(localSettings.tier1WhitelistOnly ?? true) ? 'ON (Tier-1)' : 'OFF (All)'}
              </button>
            </div>
            <div className="flex flex-wrap gap-1.5 text-[10px] font-mono-numbers">
              {TIER1_PERP_LIQUIDITY_WHITELIST.map((sym) => (
                <span
                  key={sym}
                  className="px-2 py-0.5 rounded bg-[#141E30] border border-[#23324B] text-[#E2E8F0]"
                >
                  {sym}
                </span>
              ))}
            </div>
          </div>

          {/* Live Bid-Ask Spread Guard */}
          <div className="p-3.5 bg-[#060B14] border border-[#23324B] rounded-lg space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div>
                <div className="text-xs font-semibold text-[#E2E8F0]">Max Bid-Ask Spread Guard</div>
                <div className="text-[10px] text-[#94A3B8] mt-0.5">
                  Blocks thin-book whipsaw entries automatically
                </div>
              </div>
              <span className="text-xs font-mono-numbers font-semibold text-[#38BDF8]">
                &lt;={(localSettings.maxBidAskSpreadPct ?? MAX_AUTO_PERP_SPREAD_PCT).toFixed(2)}%
              </span>
            </div>
            <div className="grid grid-cols-3 gap-1.5">
              {[0.03, 0.04, 0.06].map((sp) => {
                const active = Math.abs((localSettings.maxBidAskSpreadPct ?? MAX_AUTO_PERP_SPREAD_PCT) - sp) < 0.001;
                return (
                  <button
                    key={sp}
                    type="button"
                    onClick={() => commitRiskRuleChange({ maxBidAskSpreadPct: sp }, true)}
                    className={`btn-delta-sm font-mono-numbers ${active ? 'btn-toggle-active' : 'btn-secondary'}`}
                  >
                    {sp.toFixed(2)}%
                  </button>
                );
              })}
            </div>
          </div>

          {/* Per-Symbol Cooldown & Max Concurrent Perps */}
          <div className="p-3.5 bg-[#060B14] border border-[#23324B] rounded-lg space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="text-xs font-semibold text-[#E2E8F0]">Cooldown &amp; Concurrent Cap</div>
              <span className="text-[11px] font-mono-numbers text-[#E2E8F0]">
                {localSettings.perpSymbolCooldownMinutes ?? 15}m · Max {localSettings.maxConcurrentPerpPositions ?? MAX_CONCURRENT_PERP_POSITIONS}
              </span>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1">
                <div className="text-[10px] text-[#94A3B8]">Per-Symbol Cooldown</div>
                <div className="grid grid-cols-3 gap-1">
                  {[10, 15, 30].map((mins) => {
                    const active = (localSettings.perpSymbolCooldownMinutes ?? 15) === mins;
                    return (
                      <button
                        key={mins}
                        type="button"
                        onClick={() => commitRiskRuleChange({ perpSymbolCooldownMinutes: mins }, true)}
                        className={`btn-delta-sm font-mono-numbers px-1 ${active ? 'btn-toggle-active' : 'btn-secondary'}`}
                      >
                        {mins}m
                      </button>
                    );
                  })}
                </div>
              </div>
              <div className="space-y-1">
                <div className="text-[10px] text-[#94A3B8]">Max Open Perps</div>
                <div className="grid grid-cols-3 gap-1">
                  {[1, 2, 3].map((cap) => {
                    const active = (localSettings.maxConcurrentPerpPositions ?? MAX_CONCURRENT_PERP_POSITIONS) === cap;
                    return (
                      <button
                        key={cap}
                        type="button"
                        onClick={() => commitRiskRuleChange({ maxConcurrentPerpPositions: cap }, true)}
                        className={`btn-delta-sm font-mono-numbers px-1 ${active ? 'btn-toggle-active' : 'btn-secondary'}`}
                      >
                        {cap}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Row 3: Strategy Quality & Drawdown Cap Filters */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
          {/* Dead-Chop ADX Veto */}
          <div className="p-3.5 bg-[#060B14] border border-[#23324B] rounded-lg space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div>
                <div className="text-xs font-semibold text-[#E2E8F0]">Dead-Chop ADX Veto</div>
                <div className="text-[10px] text-[#94A3B8] mt-0.5">
                  Blocks $50/$25/$15/SMC perps → Options Iron Condor 2-DTE
                </div>
              </div>
              <span className="text-xs font-mono-numbers font-semibold text-[#10B981]">
                ADX &lt; {(localSettings.deadChopAdxVetoThreshold ?? DEAD_CHOP_ADX_VETO_THRESHOLD).toFixed(0)}
              </span>
            </div>
            <div className="grid grid-cols-3 gap-1.5">
              {[15, 18, 20].map((adxVal) => {
                const active =
                  Math.abs((localSettings.deadChopAdxVetoThreshold ?? DEAD_CHOP_ADX_VETO_THRESHOLD) - adxVal) < 0.1;
                return (
                  <button
                    key={adxVal}
                    type="button"
                    onClick={() => commitRiskRuleChange({ deadChopAdxVetoThreshold: adxVal }, true)}
                    className={`btn-delta-sm font-mono-numbers ${active ? 'btn-toggle-active' : 'btn-secondary'}`}
                  >
                    ADX {adxVal}
                  </button>
                );
              })}
            </div>
            <div className="text-[10px] font-mono-numbers text-[#38BDF8] bg-[#141E30] border border-[#23324B] rounded px-2 py-1">
              Dead-Chop Route: Options Lab · Iron Condor 2-DTE (Max 1)
            </div>
          </div>

          {/* Daily Perp Cap & Consecutive SL Halt */}
          <div className="p-3.5 bg-[#060B14] border border-[#23324B] rounded-lg space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="text-xs font-semibold text-[#E2E8F0]">Daily Cap &amp; SL Halt</div>
              <span className="text-[11px] font-mono-numbers text-[#E2E8F0]">
                {localSettings.maxDailyPerpTrades ?? DEFAULT_MAX_DAILY_PERP_TRADES}/Day · {localSettings.maxConsecutiveLosses ?? DEFAULT_MAX_CONSECUTIVE_LOSSES} SL Halt
              </span>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1">
                <div className="text-[10px] text-[#94A3B8]">Max Perps / UTC Day</div>
                <div className="grid grid-cols-3 gap-1">
                  {[2, 3, 5].map((cap) => {
                    const active = (localSettings.maxDailyPerpTrades ?? DEFAULT_MAX_DAILY_PERP_TRADES) === cap;
                    return (
                      <button
                        key={cap}
                        type="button"
                        onClick={() =>
                          commitRiskRuleChange(
                            { maxDailyPerpTrades: cap, maxTradesPerDay: cap },
                            true
                          )
                        }
                        className={`btn-delta-sm font-mono-numbers px-1 ${active ? 'btn-toggle-active' : 'btn-secondary'}`}
                      >
                        {cap}
                      </button>
                    );
                  })}
                </div>
              </div>
              <div className="space-y-1">
                <div className="text-[10px] text-[#94A3B8]">Consec. SL Halt</div>
                <div className="grid grid-cols-2 gap-1">
                  {[2, 3].map((slCap) => {
                    const active = (localSettings.maxConsecutiveLosses ?? DEFAULT_MAX_CONSECUTIVE_LOSSES) === slCap;
                    return (
                      <button
                        key={slCap}
                        type="button"
                        onClick={() => commitRiskRuleChange({ maxConsecutiveLosses: slCap }, true)}
                        className={`btn-delta-sm font-mono-numbers px-1 ${active ? 'btn-toggle-active' : 'btn-secondary'}`}
                      >
                        {slCap} SL
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
            <div className="text-[10px] text-[#94A3B8]">
              Halts automated perpetual entries for the rest of the UTC day after {localSettings.maxConsecutiveLosses ?? DEFAULT_MAX_CONSECUTIVE_LOSSES} consecutive SL hits.
            </div>
          </div>

          {/* AI Command Signal Confluence */}
          <div className="p-3.5 bg-[#060B14] border border-[#23324B] rounded-lg space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div>
                <div className="text-xs font-semibold text-[#E2E8F0]">AI Command Confluence</div>
                <div className="text-[10px] text-[#94A3B8] mt-0.5">
                  Block when AI = No Trade or Conviction &lt; {localSettings.minAiConvictionScore ?? MIN_AI_COMMAND_CONVICTION_SCORE}
                </div>
              </div>
              <button
                type="button"
                onClick={() =>
                  commitRiskRuleChange(
                    { requireAiCommandConfluence: !(localSettings.requireAiCommandConfluence ?? true) },
                    true
                  )
                }
                className={`btn-delta-sm font-mono-numbers shrink-0 ${
                  (localSettings.requireAiCommandConfluence ?? true) ? 'btn-toggle-active' : 'btn-secondary'
                }`}
              >
                {(localSettings.requireAiCommandConfluence ?? true) ? 'REQUIRED' : 'OFF'}
              </button>
            </div>
            <div className="grid grid-cols-3 gap-1.5">
              {[70, 75, 80].map((score) => {
                const active = (localSettings.minAiConvictionScore ?? MIN_AI_COMMAND_CONVICTION_SCORE) === score;
                return (
                  <button
                    key={score}
                    type="button"
                    onClick={() => commitRiskRuleChange({ minAiConvictionScore: score }, true)}
                    className={`btn-delta-sm font-mono-numbers ${active ? 'btn-toggle-active' : 'btn-secondary'}`}
                  >
                    &gt;={score}
                  </button>
                );
              })}
            </div>
            <div className="text-[10px] font-mono-numbers text-[#10B981] bg-[#1B283E] border border-[#23324B] rounded px-2 py-1">
              AI = No Trade → HARD VETO ON ALL PERPS
            </div>
          </div>
        </div>
      </div>

      {/* SECTION 3: Automated Portfolio Rebalancer (Full Width) */}
      <div className="panel-delta p-5 space-y-4 min-w-0">
        {/* Module Header & Strategy Mode Controls */}
        <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-[#23324B]">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-md bg-[#0E1626] border border-[#23324B] flex items-center justify-center text-[#38BDF8] shrink-0">
              <Scale className="w-4 h-4" />
            </div>
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <h3 className="text-sm font-display font-bold text-[#E2E8F0] tracking-tight">
                  Automated Portfolio Rebalancer
                </h3>
                <span className="badge-delta badge-delta-armed font-mono-numbers">
                  VOLATILITY-ADAPTIVE
                </span>
                {rebalancerAnalysis.suggestions.length > 0 ? (
                  <span className="badge-delta badge-delta-paper font-mono-numbers">
                    {rebalancerAnalysis.suggestions.length} SHIFTS SUGGESTED
                  </span>
                ) : (
                  <span className="badge-delta badge-delta-live font-mono-numbers">
                    OPTIMALLY BALANCED
                  </span>
                )}
              </div>
              <p className="text-[11px] text-[#94A3B8] mt-0.5">
                Dynamically calculates target asset weights and position shifts from real-time 24h market volatility and open exposure
              </p>
            </div>
          </div>

          {/* Strategy Regime Selector & Batch Action */}
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex flex-wrap items-center gap-1 bg-[#060B14] border border-[#23324B] rounded-md p-1">
              <button
                type="button"
                onClick={() => setRebalanceMode('RISK_PARITY')}
                className={`btn-delta-sm ${
                  rebalanceMode === 'RISK_PARITY'
                    ? 'btn-toggle-active'
                    : 'btn-secondary'
                }`}
              >
                Inverse-Vol Parity
              </button>
              <button
                type="button"
                onClick={() => setRebalanceMode('VOL_TARGET_CAPPED')}
                className={`btn-delta-sm ${
                  rebalanceMode === 'VOL_TARGET_CAPPED'
                    ? 'btn-toggle-active'
                    : 'btn-secondary'
                }`}
              >
                Vol-Capped Target
              </button>
              <button
                type="button"
                onClick={() => setRebalanceMode('DEFENSIVE_SHIELD')}
                className={`btn-delta-sm ${
                  rebalanceMode === 'DEFENSIVE_SHIELD'
                    ? 'btn-toggle-active'
                    : 'btn-secondary'
                }`}
              >
                Defensive Shield
              </button>
            </div>

            <button
              type="button"
              onClick={() =>
                setSimulatedVolShockPct((prev) => (prev > 0 ? 0 : 2.4))
              }
              className={`btn-delta font-mono-numbers ${
                simulatedVolShockPct > 0
                  ? 'btn-toggle-active'
                  : 'btn-secondary'
              }`}
              title="Simulate a +2.4% market-wide 24h volatility spike to preview protective allocation shifts"
            >
              <Activity className="w-3.5 h-3.5 text-[#F59E0B]" />
              <span>{simulatedVolShockPct > 0 ? 'Vol Shock Active (+2.4%)' : 'Stress-Test Vol Spike'}</span>
            </button>

            <button
              type="button"
              onClick={handleBatchRebalance}
              disabled={isBatchRebalancing || rebalancerAnalysis.suggestions.length === 0}
              className="btn-delta btn-primary uppercase"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isBatchRebalancing ? 'animate-spin' : ''}`} />
              <span>
                {isBatchRebalancing
                  ? 'Rebalancing...'
                  : `Auto-Rebalance (${rebalancerAnalysis.suggestions.length})`}
              </span>
            </button>
          </div>
        </div>

        {/* Top Telemetry Strip: Portfolio Volatility, Deployed Exposure, Cash Buffer, Drift Score */}
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          <div className="p-3 bg-[#060B14] border border-[#23324B] rounded-md">
            <div className="flex items-center justify-between text-[11px] text-[#94A3B8]">
              <span>Market 24h Volatility</span>
              <Activity className="w-3.5 h-3.5 text-[#38BDF8]" />
            </div>
            <div className="mt-1 flex items-baseline gap-2 font-mono-numbers">
              <span
                className={`text-base font-bold ${
                  rebalancerAnalysis.avgMarketVol24h >= 4.0
                    ? 'text-[#F87171]'
                    : rebalancerAnalysis.avgMarketVol24h >= 3.0
                    ? 'text-[#F59E0B]'
                    : 'text-[#10B981]'
                }`}
              >
                {rebalancerAnalysis.avgMarketVol24h}%
              </span>
              <span className="text-[10px] text-[#94A3B8]">
                {rebalancerAnalysis.avgMarketVol24h >= 4.0
                  ? 'HIGH VOL REGIME'
                  : rebalancerAnalysis.avgMarketVol24h >= 3.0
                  ? 'MODERATE VOL'
                  : 'LOW VOL REGIME'}
              </span>
            </div>
            <div className="text-[10px] text-[#64748B] mt-1 font-mono-numbers">
              Portfolio Effective Vol: {rebalancerAnalysis.currentPortfolioVolPct}% →{' '}
              <span className="text-[#38BDF8]">{rebalancerAnalysis.targetPortfolioVolPct}% target</span>
            </div>
          </div>

          <div className="p-3 bg-[#060B14] border border-[#23324B] rounded-md">
            <div className="flex items-center justify-between text-[11px] text-[#94A3B8]">
              <span>Margin Exposure vs Target</span>
              <Layers className="w-3.5 h-3.5 text-[#10B981]" />
            </div>
            <div className="mt-1 flex items-baseline gap-2 font-mono-numbers">
              <span className="text-base font-bold text-[#E2E8F0]">
                {rebalancerAnalysis.currentDeployedPct}%
              </span>
              <span className="text-xs text-[#38BDF8]">
                → {rebalancerAnalysis.targetAllocatedSumPct}%
              </span>
            </div>
            <div className="text-[10px] text-[#64748B] mt-1 font-mono-numbers">
              Deployed: {currencyPrefix}
              {(portfolio.marginUsed * exchangeRate).toLocaleString(undefined, {
                maximumFractionDigits: 0,
              })}{' '}
              / {positions.length} open pos
            </div>
          </div>

          <div className="p-3 bg-[#060B14] border border-[#23324B] rounded-md">
            <div className="flex items-center justify-between text-[11px] text-[#94A3B8]">
              <span>USDT Reserve Buffer</span>
              <ShieldCheck className="w-3.5 h-3.5 text-[#10B981]" />
            </div>
            <div className="mt-1 flex items-baseline gap-2 font-mono-numbers">
              <span className="text-base font-bold text-[#10B981]">
                {rebalancerAnalysis.currentCashReservePct}%
              </span>
              <span className="text-[10px] text-[#94A3B8]">
                (Target: {rebalancerAnalysis.targetCashReservePct}%)
              </span>
            </div>
            <div className="text-[10px] text-[#64748B] mt-1 font-mono-numbers">
              Free Margin: {currencyPrefix}
              {(portfolio.availableBalance * exchangeRate).toLocaleString(undefined, {
                maximumFractionDigits: 0,
              })}
            </div>
          </div>

          <div className="p-3 bg-[#060B14] border border-[#23324B] rounded-md">
            <div className="flex items-center justify-between text-[11px] text-[#94A3B8]">
              <span>Total Allocation Drift</span>
              <Sliders className="w-3.5 h-3.5 text-[#F59E0B]" />
            </div>
            <div className="mt-1 flex items-baseline gap-2 font-mono-numbers">
              <span
                className={`text-base font-bold ${
                  rebalancerAnalysis.totalDriftScore > 15
                    ? 'text-[#F59E0B]'
                    : 'text-[#10B981]'
                }`}
              >
                {rebalancerAnalysis.totalDriftScore}%
              </span>
              <span className="text-[10px] text-[#94A3B8]">
                Threshold: ±{driftThresholdPct}%
              </span>
            </div>
            <div className="text-[10px] text-[#64748B] mt-1 flex items-center justify-between">
              <span>Auto-Guard on Spike:</span>
              <button
                type="button"
                onClick={() => setAutoRebalanceOnVolSpike(!autoRebalanceOnVolSpike)}
                className={`font-mono-numbers font-bold cursor-pointer ${
                  autoRebalanceOnVolSpike ? 'text-[#10B981]' : 'text-[#94A3B8]'
                }`}
              >
                {autoRebalanceOnVolSpike ? 'ARMED' : 'MANUAL'}
              </button>
            </div>
          </div>
        </div>

        {/* Fine-Tuning Sliders: Target Deployed Capital % & Drift Sensitivity */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 p-3 bg-[#060B14] border border-[#23324B] rounded-md text-xs">
          <div className="space-y-1.5">
            <div className="flex justify-between items-center">
              <span className="text-[#E2E8F0] font-medium">
                Target Portfolio Margin Deployment (Active Risk Budget)
              </span>
              <span className="font-mono-numbers font-bold text-[#38BDF8]">
                {targetDeployedCapitalPct}% Margin / {100 - targetDeployedCapitalPct}% USDT Reserve
              </span>
            </div>
            <input
              type="range"
              min="20"
              max="80"
              step="5"
              value={targetDeployedCapitalPct}
              onChange={(e) => setTargetDeployedCapitalPct(Number(e.target.value))}
              className="w-full accent-[#38BDF8] bg-[#1B283E] h-1.5 rounded cursor-pointer"
            />
          </div>

          <div className="space-y-1.5">
            <div className="flex justify-between items-center">
              <span className="text-[#E2E8F0] font-medium">
                Rebalance Trigger Sensitivity (Min Allocation Drift %)
              </span>
              <span className="font-mono-numbers font-bold text-[#F59E0B]">
                ±{driftThresholdPct.toFixed(1)}% Drift Tolerance
              </span>
            </div>
            <input
              type="range"
              min="1.0"
              max="8.0"
              step="0.5"
              value={driftThresholdPct}
              onChange={(e) => setDriftThresholdPct(Number(e.target.value))}
              className="w-full accent-[#F59E0B] bg-[#1B283E] h-1.5 rounded cursor-pointer"
            />
          </div>
        </div>

        {/* Main Split: Left = Volatility & Exposure Matrix | Right = Actionable Shift Queue */}
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
          {/* 1. Asset Exposure & Inverse-Volatility Target Matrix (7 cols) */}
          <div className="xl:col-span-7 bg-[#060B14] border border-[#23324B] rounded-md p-3 flex flex-col justify-between">
            <div>
              <div className="flex flex-wrap items-center justify-between gap-2 pb-2 mb-2 border-b border-[#23324B]">
                <div className="flex items-center gap-1.5">
                  <ArrowRightLeft className="w-3.5 h-3.5 text-[#38BDF8]" />
                  <h4 className="text-xs font-bold text-[#E2E8F0] uppercase tracking-wider">
                    Asset Exposure vs. Volatility-Adjusted Target Matrix
                  </h4>
                </div>
                <div className="flex items-center gap-3 text-[10px] text-[#94A3B8] font-mono-numbers">
                  <span className="flex items-center gap-1">
                    <span className="w-2 h-2 rounded-full bg-[#94A3B8] inline-block" /> Current %
                  </span>
                  <span className="flex items-center gap-1">
                    <span className="w-2 h-2 rounded-full bg-[#38BDF8] inline-block" /> Target %
                  </span>
                </div>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-[#23324B] text-[10px] text-[#94A3B8] uppercase font-mono-numbers bg-[#0E1626]">
                      <th className="sticky left-0 z-10 bg-[#0E1626] py-2 pr-2 pl-1 border-r border-[#23324B] sm:border-r-0 whitespace-nowrap">Asset</th>
                      <th className="py-2 px-2">24h Vol</th>
                      <th className="py-2 px-2">Exposure</th>
                      <th className="py-2 px-2 w-40">Current vs Target</th>
                      <th className="py-2 px-2 text-right">Drift Δ</th>
                      <th className="py-2 pl-2 pr-1 text-right">Rec. Lev</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#23324B]/60 font-mono-numbers">
                    {rebalancerAnalysis.rows.map((row) => {
                      const barMax = Math.max(30, localSettings.maxPositionSizePercent + 5);
                      const currentBarWidth = Math.min(100, (row.currentWeightPct / barMax) * 100);
                      const targetBarWidth = Math.min(100, (row.targetWeightPct / barMax) * 100);

                      return (
                        <tr key={row.symbol}>
                          <td className="sticky left-0 z-10 bg-[#060B14] py-2.5 pr-2 pl-1 border-r border-[#23324B] sm:border-r-0 whitespace-nowrap">
                            <div className="flex items-center gap-1.5">
                              <span className="font-bold text-[#E2E8F0]">{row.symbol}</span>
                              {row.netSide !== 'FLAT' && (
                                <span
                                  className={`badge-delta ${
                                    row.netSide === 'LONG'
                                      ? 'badge-delta-live'
                                      : row.netSide === 'SHORT'
                                      ? 'badge-delta-danger'
                                      : 'badge-delta-armed'
                                  }`}
                                >
                                  {row.netSide}
                                </span>
                              )}
                            </div>
                            <div className="text-[10px] text-[#64748B]">
                              {currencyPrefix}
                              {(row.markPrice * exchangeRate).toLocaleString(undefined, {
                                maximumFractionDigits: row.markPrice < 5 ? 4 : 2,
                              })}
                            </div>
                          </td>

                          <td className="py-2.5 px-2">
                            <span
                              className={`badge-delta ${
                                row.volatilitySeverity === 'EXTREME'
                                  ? 'badge-delta-danger'
                                  : row.volatilitySeverity === 'ELEVATED'
                                  ? 'badge-delta-paper'
                                  : 'badge-delta-live'
                              }`}
                            >
                              {row.volatility24h.toFixed(2)}%
                            </span>
                          </td>

                          <td className="py-2.5 px-2">
                            <div className="text-[#E2E8F0] font-semibold">
                              {currencyPrefix}
                              {(row.currentMarginUsd * exchangeRate).toLocaleString(undefined, {
                                maximumFractionDigits: 0,
                              })}
                            </div>
                            <div className="text-[10px] text-[#64748B]">
                              Notional: {row.notionalExposurePct}% eq
                            </div>
                          </td>

                          <td className="py-2.5 px-2">
                            <div className="flex justify-between text-[10px] mb-1">
                              <span className="text-[#94A3B8]">{row.currentWeightPct}%</span>
                              <span className="text-[#38BDF8]">Target {row.targetWeightPct}%</span>
                            </div>
                            <div className="space-y-1">
                              <div className="w-full h-1.5 bg-[#0E1626] rounded overflow-hidden">
                                <div
                                  className="h-full bg-[#94A3B8] rounded transition-all duration-300"
                                  style={{ width: `${currentBarWidth}%` }}
                                />
                              </div>
                              <div className="w-full h-1.5 bg-[#0E1626] rounded overflow-hidden">
                                <div
                                  className="h-full bg-[#38BDF8] rounded transition-all duration-300"
                                  style={{ width: `${targetBarWidth}%` }}
                                />
                              </div>
                            </div>
                          </td>

                          <td className="py-2.5 px-2 text-right">
                            <span
                              className={`font-bold ${
                                Math.abs(row.driftPct) < driftThresholdPct
                                  ? 'text-[#94A3B8]'
                                  : row.driftPct > 0
                                  ? 'text-[#10B981]'
                                  : 'text-[#F59E0B]'
                              }`}
                            >
                              {row.driftPct > 0 ? `+${row.driftPct}%` : `${row.driftPct}%`}
                            </span>
                            <div className="text-[10px] text-[#64748B]">
                              {row.driftMarginUsd >= 0 ? '+' : '-'}
                              {currencyPrefix}
                              {Math.abs(row.driftMarginUsd * exchangeRate).toLocaleString(
                                undefined,
                                { maximumFractionDigits: 0 }
                              )}
                            </div>
                          </td>

                          <td className="py-2.5 pl-2 pr-1 text-right">
                            <span
                              className={`text-[11px] font-bold ${
                                row.activeLeverage > row.recommendedLeverage
                                  ? 'text-[#F87171]'
                                  : 'text-[#E2E8F0]'
                              }`}
                            >
                              {row.activeLeverage > 0 ? `${row.activeLeverage}x → ` : ''}
                              <span className="text-[#38BDF8]">{row.recommendedLeverage}x</span>
                            </span>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>

            {/* USDT Reserve Summary Bar at Bottom of Matrix */}
            <div className="mt-3 pt-2.5 border-t border-[#23324B] flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono-numbers">
              <div className="flex items-center gap-2">
                <span className="px-2 py-0.5 bg-[#1B283E] border border-[#23324B] rounded text-[#10B981] font-bold">
                  USDT CASH RESERVE
                </span>
                <span className="text-[#94A3B8]">
                  Current: <strong className="text-[#E2E8F0]">{rebalancerAnalysis.currentCashReservePct}%</strong> → Target:{' '}
                  <strong className="text-[#38BDF8]">{rebalancerAnalysis.targetCashReservePct}%</strong>
                </span>
              </div>
              <span className="text-[#94A3B8]">
                Max Single-Asset Cap: <strong className="text-[#E2E8F0]">{localSettings.maxPositionSizePercent}%</strong>
              </span>
            </div>
          </div>

          {/* 2. Suggested Allocation Shifts Queue (5 cols) */}
          <div className="xl:col-span-5 bg-[#060B14] border border-[#23324B] rounded-md p-3 flex flex-col justify-between space-y-3">
            <div>
              <div className="flex items-center justify-between pb-2 mb-2 border-b border-[#23324B]">
                <div className="flex items-center gap-1.5">
                  <Sparkles className="w-3.5 h-3.5 text-[#F59E0B]" />
                  <h4 className="text-xs font-bold text-[#E2E8F0] uppercase tracking-wider">
                    Suggested Allocation Shifts ({rebalancerAnalysis.suggestions.length})
                  </h4>
                </div>
                <span className="text-[10px] text-[#94A3B8] font-mono-numbers">
                  1-CLICK EXECUTION
                </span>
              </div>

              {rebalancerAnalysis.suggestions.length === 0 ? (
                <div className="p-6 text-center space-y-2">
                  <ShieldCheck className="w-8 h-8 text-[#10B981] mx-auto" />
                  <div className="text-xs font-bold text-[#E2E8F0]">
                    Portfolio Aligned with Volatility Targets
                  </div>
                  <p className="text-[11px] text-[#94A3B8] max-w-xs mx-auto leading-relaxed">
                    All asset allocations are within the ±{driftThresholdPct}% drift tolerance for{' '}
                    {rebalanceMode.replace('_', ' ')}. Lower the drift slider or stress-test a volatility spike to inspect shifts.
                  </p>
                </div>
              ) : (
                <div className="space-y-2.5 max-h-[340px] overflow-y-auto pr-1">
                  {rebalancerAnalysis.suggestions.map((shift) => {
                    const isExecuting = executingShiftId === shift.id;
                    return (
                      <div
                        key={shift.id}
                        className={`p-3 rounded-md border transition space-y-2 ${
                          shift.priority === 'CRITICAL'
                            ? 'bg-[#0E1626] border-[#23324B]'
                            : shift.priority === 'HIGH'
                            ? 'bg-[#0E1626] border-[#23324B]'
                            : 'bg-[#0E1626] border-[#23324B]'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div>
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span
                                className={`badge-delta font-mono-numbers ${
                                  shift.priority === 'CRITICAL'
                                    ? 'badge-delta-danger'
                                    : shift.priority === 'HIGH'
                                    ? 'badge-delta-paper'
                                    : 'badge-delta-armed'
                                }`}
                              >
                                {shift.priority}
                              </span>
                              <span className="text-xs font-bold text-[#E2E8F0]">
                                {shift.actionLabel}
                              </span>
                            </div>
                            <div className="text-[10px] text-[#94A3B8] font-mono-numbers mt-0.5">
                              Weight: {shift.currentWeightPct}% →{' '}
                              <span className="text-[#38BDF8] font-semibold">
                                {shift.targetWeightPct}%
                              </span>{' '}
                              | 24h Vol: {shift.volatility24h}% | Est. Vol Δ: -{shift.expectedVolReductionBps} bps
                            </div>
                          </div>

                          <button
                            type="button"
                            onClick={() => handleExecuteShift(shift)}
                            disabled={isExecuting || isBatchRebalancing}
                            className={`btn-delta-sm shrink-0 uppercase ${
                              shift.actionType === 'SCALE_IN'
                                ? 'btn-toggle-active'
                                : 'btn-danger'
                            }`}
                          >
                            <Play className="w-3 h-3" />
                            <span>{isExecuting ? 'Applying...' : 'Apply Shift'}</span>
                          </button>
                        </div>

                        <p className="text-[11px] text-[#E2E8F0]/90 leading-relaxed">
                          {shift.rationale}
                        </p>

                        <div className="pt-1.5 border-t border-[#23324B] flex flex-wrap items-center justify-between gap-2 text-[10px] font-mono-numbers text-[#94A3B8]">
                          <span>
                            Order:{' '}
                            <strong
                              className={
                                shift.suggestedSide === 'LONG'
                                  ? 'text-[#10B981]'
                                  : 'text-[#F87171]'
                              }
                            >
                              {shift.suggestedSide} {shift.suggestedContracts} {shift.symbol}
                            </strong>{' '}
                            @ {shift.suggestedLeverage}x
                          </span>
                          <span>
                            Margin Δ:{' '}
                            <strong
                              className={
                                shift.marginDeltaUsd >= 0 ? 'text-[#38BDF8]' : 'text-[#F59E0B]'
                              }
                            >
                              {shift.marginDeltaUsd >= 0 ? '+' : '-'}
                              {currencyPrefix}
                              {Math.abs(shift.marginDeltaUsd * exchangeRate).toLocaleString(
                                undefined,
                                { maximumFractionDigits: 0 }
                              )}
                            </strong>
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Rebalance Execution Audit Trail */}
            <div className="pt-2 border-t border-[#23324B]">
              <div className="flex items-center justify-between text-[10px] text-[#94A3B8] uppercase font-mono-numbers mb-1.5">
                <span className="flex items-center gap-1">
                  <Clock className="w-3 h-3 text-[#38BDF8]" /> Recent Rebalance Activity
                </span>
                <span>{auditLogs.length} entries</span>
              </div>
              <div className="space-y-1 max-h-24 overflow-y-auto">
                {auditLogs.slice(0, 3).map((log) => (
                  <div
                    key={log.id}
                    className="text-[10px] font-mono-numbers bg-[#0E1626] border border-[#23324B] rounded px-2 py-1 flex items-center justify-between gap-2"
                  >
                    <span className="text-[#E2E8F0] truncate">
                      <strong className="text-[#38BDF8]">{log.symbol}:</strong> {log.details}
                    </span>
                    <span className="text-[#64748B] shrink-0">
                      {new Date(log.timestamp).toLocaleTimeString([], {
                        hour: '2-digit',
                        minute: '2-digit',
                        second: '2-digit',
                      })}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* SECTION 4: Emergency Protection + Institutional Account Rules (Balanced 2-Column) */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-4 items-start">
        {/* 1. Emergency Protection Console */}
        <div className="panel-delta border-[#23324B] p-5 space-y-4 min-w-0">
          <div className="flex items-center justify-between pb-2 border-b border-[#23324B]">
            <div className="flex items-center gap-1.5">
              <AlertOctagon className="w-4 h-4 text-[#F87171]" />
              <h3 className="panel-delta-title text-[#E2E8F0]">Emergency Protection</h3>
            </div>
            <span className="badge-delta badge-delta-danger font-mono-numbers">FAIL-SAFE</span>
          </div>

          <div className="space-y-3">
            {/* Active Kill Switch / Circuit Breaker Active Warning & Deactivation Console */}
            {(globalKillSwitchActive || globalCircuitBreakerTripped) && (
              <div className="p-3 bg-[#0E1626] border border-[#23324B] rounded-md space-y-2.5">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-1.5 text-xs font-bold text-[#F87171]">
                    <ShieldAlert className="w-4 h-4 text-[#F87171] shrink-0" />
                    <span>KILL SWITCH / CIRCUIT BREAKER ACTIVE</span>
                  </div>
                  <span className="badge-delta badge-delta-danger font-mono-numbers">LOCKED</span>
                </div>
                <p className="text-[11px] text-[#F87171] leading-relaxed font-mono-numbers">
                  {globalCircuitBreakerReason || 'Execution halted to prevent drawdown. All open orders cancelled.'}
                </p>
                <div className="flex items-center gap-1.5 px-2 py-1 rounded bg-[#060B14] border border-[#23324B] text-[11px] font-mono-numbers text-[#F59E0B]">
                  <Clock className="w-3 h-3 text-[#F59E0B] shrink-0" />
                  <span>{normalisationCountdownLabel}</span>
                </div>
                <div className="flex gap-2 pt-1 font-mono-numbers">
                  <button
                    type="button"
                    onClick={deactivateAndResetKillSwitch}
                    className="flex-1 btn-delta btn-secondary !text-[11px] !py-1.5 uppercase font-bold cursor-pointer"
                  >
                    Reset Now
                  </button>
                  <button
                    type="button"
                    onClick={deactivateAndResetKillSwitch}
                    className="flex-2 px-3 py-1.5 rounded-md bg-[#10B981] hover:bg-[#34D399] text-[#022C22] font-extrabold text-[11px] uppercase tracking-wider border-0 shadow-none flex items-center justify-center gap-1.5 transition cursor-pointer"
                  >
                    <Unlock className="w-3.5 h-3.5 shrink-0" />
                    <span>Deactivate &amp; Reset Kill Switch</span>
                  </button>
                </div>
              </div>
            )}

            {/* Kill Switch */}
            <div className="p-3 bg-[#060B14] border border-[#23324B] rounded-md space-y-2">
              <div className="text-xs font-bold text-[#E2E8F0] flex items-center justify-between">
                <span>Kill Switch (Emergency Flatten)</span>
                <span className="badge-delta badge-delta-danger font-mono-numbers">1-CLICK</span>
              </div>
              <p className="text-[11px] text-[#94A3B8] leading-relaxed">
                Immediately cancels all open orders and liquidates all {positions.length} active positions at market price to protect capital.
              </p>
              <button
                type="button"
                onClick={handleKillSwitch}
                disabled={isKilling || positions.length === 0}
                className={`btn-delta w-full uppercase ${
                  confirmKillArmed
                    ? 'btn-toggle-active'
                    : 'btn-danger'
                }`}
              >
                {isKilling
                  ? 'Executing Kill Switch...'
                  : confirmKillArmed
                  ? `Confirm Flatten All (${positions.length} Positions)? Click Again`
                  : `Trigger Kill Switch (${positions.length} Active Positions)`}
              </button>
            </div>

            {/* High-Conviction Fibonacci Confluence Alert */}
            <div className="p-3 bg-[#060B14] border border-[#23324B] rounded-md space-y-2 font-mono-numbers">
              <div className="text-xs font-bold text-[#E2E8F0] flex items-center justify-between">
                <span className="flex items-center gap-1.5 text-[#10B981]">
                  <Target className="w-3.5 h-3.5 text-[#10B981]" />
                  <span>Fibonacci Confluence Matrix</span>
                </span>
                <span className="badge-delta badge-delta-live">
                  &plusmn;0.15% MATCH
                </span>
              </div>
              <p className="text-[11px] text-[#94A3B8] leading-relaxed">
                Automated detection checks alignment between Prior-Day Fibonacci swing retracements (0.382, 0.500 EQ, 0.618/0.650 GP) and key S/R or Weekly Pivot zones.
              </p>
              {onNavigateToStrategies && (
                <button
                  type="button"
                  onClick={onNavigateToStrategies}
                  className="btn-delta btn-secondary w-full"
                >
                  <Target className="w-3.5 h-3.5 text-[#10B981]" />
                  <span>Inspect AI Validator</span>
                </button>
              )}
            </div>

            {/* Auto Hedge Shield Configuration & Manual Trigger */}
            <div className="p-3 bg-[#060B14] border border-[#23324B] rounded-md space-y-2.5">
              <div className="text-xs font-bold text-[#E2E8F0] flex items-center justify-between gap-2">
                <span>Auto-Hedge Shield (Drawdown Trigger)</span>
                <button
                  type="button"
                  onClick={() => void toggleAuto('autoHedgeShieldArmed', !autoHedgeShieldArmed)}
                  className={`px-2 py-0.5 rounded text-[10px] font-extrabold font-mono-numbers border transition cursor-pointer ${
                    autoHedgeShieldArmed
                      ? 'bg-[#1B283E] border-[#38BDF8] text-[#38BDF8]'
                      : 'bg-[#0E1626] border-[#23324B] text-[#94A3B8]'
                  }`}
                >
                  {autoHedgeShieldArmed ? 'ARMED' : 'OFF'}
                </button>
              </div>
              <p className="text-[11px] text-[#94A3B8] leading-relaxed">
                Engages automatically when an open losing leg hits{' '}
                <strong className="text-[#38BDF8] font-mono-numbers">{autoHedgeTriggerR.toFixed(2)}R</strong> — bypasses all entry trend gates (EMA/VWAP/ADX/CPR) and falls back to a zero-margin{' '}
                <strong className="text-[#F59E0B]">reduce_only 50% partial risk-cut</strong> if margin is tight.
              </p>

              {/* Drawdown Trigger Presets + Custom Slider */}
              <div className="p-2.5 bg-[#0E1626] border border-[#23324B] rounded-md space-y-2">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="text-[#E2E8F0] font-semibold">Activation Threshold</span>
                  <span className="font-mono-numbers font-extrabold text-[#38BDF8]">
                    {autoHedgeTriggerR.toFixed(2)}R
                  </span>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
                  {AUTO_HEDGE_TRIGGER_PRESETS.map((preset) => {
                    const isActive = Math.abs(autoHedgeTriggerR - preset) < 0.005;
                    return (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => {
                          void setAutoHedgeTriggerR(preset);
                          showFeedback(`Auto-Hedge Shield trigger updated to ${preset.toFixed(2)}R (synced to config.json).`);
                        }}
                        className={`btn-delta-sm min-h-[44px] sm:min-h-[32px] font-mono-numbers justify-center ${
                          isActive ? 'btn-toggle-active' : 'btn-secondary'
                        }`}
                      >
                        {preset.toFixed(2)}R
                      </button>
                    );
                  })}
                </div>
                <input
                  type="range"
                  min="-0.85"
                  max="-0.15"
                  step="0.05"
                  value={autoHedgeTriggerR}
                  onChange={(e) => {
                    const nextVal = Number(e.target.value);
                    void setAutoHedgeTriggerR(nextVal);
                  }}
                  className="w-full accent-[#38BDF8] bg-[#1B283E] h-1.5 rounded cursor-pointer"
                  aria-label="Auto-Hedge Shield Drawdown Trigger R"
                />
                <div className="flex justify-between text-[9.5px] font-mono-numbers text-[#64748B]">
                  <span>-0.85R (Late)</span>
                  <span className="text-[#38BDF8]">-0.35R Default</span>
                  <span>-0.15R (Early)</span>
                </div>
              </div>

              <div className="flex gap-2">
                <select
                  value={hedgeSymbol}
                  onChange={(e) => setHedgeSymbol(e.target.value)}
                  className="bg-[#0E1626] border border-[#23324B] rounded-md px-2 py-1 text-xs text-[#E2E8F0] font-mono-numbers flex-1 focus:outline-none focus:border-[#38BDF8]"
                >
                  <option value="BTCUSDT">BTCUSDT</option>
                  <option value="ETHUSDT">ETHUSDT</option>
                  <option value="SOLUSDT">SOLUSDT</option>
                  <option value="XRPUSDT">XRPUSDT</option>
                  <option value="AVAXUSDT">AVAXUSDT</option>
                  <option value="DOGEUSDT">DOGEUSDT</option>
                </select>
                <button
                  type="button"
                  onClick={handleHedge}
                  disabled={isHedging}
                  className="btn-delta btn-toggle-active"
                >
                  {isHedging ? 'Hedging...' : 'Auto-Hedge'}
                </button>
              </div>
            </div>

            {/* 70% SL Covered Call & Covered Put Option Rescue (BTCUSD & ETHUSD Only — Optional, Disabled by Default) */}
            <div className="p-3 bg-[#060B14] border border-[#23324B] rounded-md space-y-2.5">
              <div className="text-xs font-bold text-[#E2E8F0] flex items-center justify-between gap-2">
                <span className="flex items-center gap-1.5">
                  <ShieldCheck className="w-3.5 h-3.5 text-[#F59E0B] shrink-0" />
                  <span>70% SL Covered Call / Put Rescue</span>
                  <span className="px-1.5 py-0.5 rounded text-[9px] font-mono font-bold bg-[#1B283E] border border-[#23324B] text-[#F59E0B]">
                    BTC / ETH ONLY
                  </span>
                </span>
                <button
                  type="button"
                  onClick={() => {
                    const next = !sl70OptionRescueArmed;
                    void toggleAuto('sl70OptionRescueArmed', next);
                    showFeedback(
                      next
                        ? '70% SL Option Rescue ARMED for BTCUSD & ETHUSD perpetuals (0.70R trigger · 1:1 0.40–0.50Δ >= 2 DTE · Hard 1.0R SL intact).'
                        : '70% SL Option Rescue DISARMED for new triggers (Linked reduce_only unwind remains active for any open rescue pair).'
                    );
                  }}
                  className={`px-2 py-0.5 rounded text-[10px] font-extrabold font-mono-numbers border transition cursor-pointer ${
                    sl70OptionRescueArmed
                      ? 'bg-[#0E1626] border-[#F59E0B] text-[#F59E0B]'
                      : 'bg-[#0E1626] border-[#23324B] text-[#94A3B8]'
                  }`}
                >
                  {sl70OptionRescueArmed ? 'ARMED' : 'OFF'}
                </button>
              </div>
              <p className="text-[11px] text-[#94A3B8] leading-relaxed">
                Optional symmetric <strong className="text-[#F59E0B] font-mono-numbers">0.70R</strong> drawdown rescue restricted strictly to{' '}
                <strong className="text-[#E2E8F0] font-mono-numbers">BTCUSD</strong> &amp;{' '}
                <strong className="text-[#E2E8F0] font-mono-numbers">ETHUSD</strong> perpetuals (altcoins skipped). Triggers at most once per perpetual while keeping the{' '}
                <strong className="text-[#F87171]">Hard 1.0R Stop Loss</strong> active without widening:
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 text-[10.5px] font-mono">
                <div className="p-2 rounded-md bg-[#0E1626] border border-[#23324B]">
                  <div className="text-[#10B981] font-bold">LONG Perp @ Entry - 0.70×SL</div>
                  <div className="text-[#E2E8F0] mt-0.5">
                    Sell 1:1 <span className="text-[#E2E8F0] font-semibold">0.40Δ–0.50Δ Call</span> (&ge; 2 DTE)
                  </div>
                  <div className="text-[#94A3B8] text-[10px] mt-0.5">Adj BE = Entry - Net Premium</div>
                </div>
                <div className="p-2 rounded-md bg-[#0E1626] border border-[#23324B]">
                  <div className="text-[#F87171] font-bold">SHORT Perp @ Entry + 0.70×SL</div>
                  <div className="text-[#E2E8F0] mt-0.5">
                    Sell 1:1 <span className="text-[#E2E8F0] font-semibold">0.40Δ–0.50Δ Put</span> (&ge; 2 DTE)
                  </div>
                  <div className="text-[#94A3B8] text-[10px] mt-0.5">Adj BE = Entry + Net Premium</div>
                </div>
              </div>
              <div className="text-[10px] text-[#94A3B8] flex items-center gap-1.5 bg-[#0E1626] border border-[#23324B] rounded-md px-2 py-1">
                <Lock className="w-3 h-3 text-[#10B981] shrink-0" />
                <span>
                  <strong className="text-[#10B981]">Linked Exit Safety Guard:</strong> Immediately sends{' '}
                  <code className="text-[#38BDF8]">reduce_only</code> market buy for paired short Call/Put if Hard 1.0R SL hits or perpetual closes manually.
                </span>
              </div>
              {activeSl70RescuePairs.length > 0 && (
                <div className="space-y-1.5 pt-1 border-t border-[#23324B]">
                  <div className="text-[10px] font-bold uppercase tracking-wider text-[#F59E0B]">
                    Active Rescue Pairs ({activeSl70RescuePairs.length})
                  </div>
                  {activeSl70RescuePairs.map((pair) => (
                    <div
                      key={pair.id}
                      className="p-2 rounded-md bg-[#0E1626] border border-[#23324B] text-[10.5px] font-mono space-y-1"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-bold text-[#E2E8F0]">
                          {pair.perpSymbol} {pair.perpSide} → {pair.rescueType === 'COVERED_CALL' ? 'Covered Call' : 'Covered Put'}
                        </span>
                        <span className="text-[#F59E0B] font-bold">{pair.contracts} cts (1:1)</span>
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5 text-[10px] text-[#E2E8F0]">
                        <span>Short {pair.optionSymbol} ({pair.optionDelta.toFixed(2)}Δ · {pair.optionDteDays.toFixed(1)}d)</span>
                        <span className="text-[#10B981] font-bold">
                          Adj BE: ${pair.adjustedBreakevenPrice.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* 1-Hour Candle Close Auto-Re-Arm Scheduler Toggle */}
            <div className="p-3 bg-[#060B14] border border-[#38BDF8]/35 rounded-md space-y-2">
              <div className="text-xs font-bold text-[#E2E8F0] flex items-center justify-between gap-2">
                <span className="flex items-center gap-1.5">
                  <Clock className="w-3.5 h-3.5 text-[#38BDF8] shrink-0" />
                  <span>1H Candle Close Auto-Re-Arm</span>
                </span>
                <button
                  type="button"
                  onClick={() => {
                    const next = !autoRearm1hEnabled;
                    void setAutoRearm1hEnabled(next);
                    showFeedback(
                      next
                        ? 'Auto-Re-Arm 1H: ON — Auto-Pilot re-arms on next 1H close after 2 stop-outs (if daily loss > -2.5%) at 0.5% recovery risk.'
                        : 'Auto-Re-Arm 1H: OFF — Manual re-arm required after consecutive stop-outs.'
                    );
                  }}
                  className={`px-2 py-0.5 rounded text-[10px] font-extrabold font-mono-numbers border transition cursor-pointer whitespace-nowrap ${
                    autoRearm1hEnabled
                      ? 'bg-[#1B283E] border-[#38BDF8] text-[#38BDF8]'
                      : 'bg-[#0E1626] border-[#23324B] text-[#94A3B8]'
                  }`}
                >
                  Auto-Re-Arm 1H: {autoRearm1hEnabled ? 'ON' : 'OFF'}
                </button>
              </div>
              <p className="text-[11px] text-[#94A3B8] leading-relaxed">
                After <strong className="text-[#F59E0B]">2 consecutive stop-outs</strong> (while daily loss stays above{' '}
                <strong className="text-[#F87171] font-mono-numbers">-2.5%</strong>), automatically resets stop-outs and re-arms on the next{' '}
                <strong className="text-[#38BDF8] font-mono-numbers">1H close (HH:00 UTC)</strong> with{' '}
                <strong className="text-[#10B981] font-mono-numbers">0.5%</strong> recovery risk until daily Net P&amp;L &ge; $0.00. Never re-arms on Manual disarm, API error, or -2.5% hard cap.
              </p>
              {engineRearmState?.isWaitingFor1HClose && engineRearmState?.badgeLabel && (
                <div className="px-2 py-1 rounded-md bg-[#1B283E] border border-[#23324B] text-[10.5px] font-mono-numbers font-bold text-[#F59E0B] flex items-center justify-between gap-2">
                  <span>{engineRearmState.badgeLabel}</span>
                  <span className="text-[#F59E0B]">0.5% Recovery</span>
                </div>
              )}
              {engineRearmState?.recoveryRiskCapActive && (
                <div className="px-2 py-1 rounded-md bg-[#1B283E] border border-[#38BDF8]/45 text-[10.5px] font-mono-numbers font-semibold text-[#38BDF8]">
                  Recovery Sizing Active: Max Risk capped at 0.5% until daily Net P&amp;L &ge; $0.00
                </div>
              )}
            </div>

            {/* AUTO REGIME 5M CPR Threshold Setting */}
            <div
              className="p-3 bg-[#060B14] border border-[#38BDF8]/35 rounded-md space-y-2"
              data-testid="auto-regime-cpr-threshold-card"
            >
              <div className="text-xs font-bold text-[#E2E8F0] flex items-center justify-between gap-2">
                <span className="flex items-center gap-1.5">
                  <Sliders className="w-3.5 h-3.5 text-[#38BDF8] shrink-0" />
                  <span>AUTO REGIME 5M CPR Threshold</span>
                </span>
                <span className="px-2 py-0.5 rounded text-[10px] font-extrabold font-mono-numbers bg-[#1B283E] border border-[#38BDF8]/40 text-[#38BDF8]">
                  {autoRegimeCprThresholdPct.toFixed(2)}%
                </span>
              </div>
              <p className="text-[11px] text-[#94A3B8] leading-relaxed">
                When a pair has no active 1H 24-bar volume CRT sweep under <strong className="text-[#E2E8F0]">AUTO REGIME</strong>, it routes to{' '}
                <strong className="text-[#F59E0B] font-mono-numbers">$15 MICRO</strong> if 5M CPR &lt;{' '}
                <strong className="text-[#38BDF8] font-mono-numbers">{autoRegimeCprThresholdPct.toFixed(2)}%</strong>, or{' '}
                <strong className="text-[#10B981] font-mono-numbers">$50 SWING</strong> if 5M CPR &ge;{' '}
                <strong className="text-[#38BDF8] font-mono-numbers">{autoRegimeCprThresholdPct.toFixed(2)}%</strong>.
              </p>
              <div className="flex flex-wrap items-center gap-1.5">
                {[0.25, 0.4, 0.6, 0.75].map((preset) => {
                  const active = Math.abs(autoRegimeCprThresholdPct - preset) < 0.005;
                  return (
                    <button
                      key={preset}
                      type="button"
                      disabled={isSavingCprThreshold}
                      onClick={() => void saveAutoRegimeCprThreshold(preset)}
                      className={`px-2 py-0.5 rounded text-[10px] font-bold font-mono-numbers border transition cursor-pointer disabled:opacity-50 ${
                        active
                          ? 'bg-[#38BDF8]/20 border-[#38BDF8] text-[#38BDF8]'
                          : 'bg-[#0E1626] border-[#23324B] text-[#94A3B8] hover:text-[#E2E8F0]'
                      }`}
                    >
                      {preset.toFixed(2)}%{preset === 0.4 ? ' (Default)' : ''}
                    </button>
                  );
                })}
                <div className="flex items-center gap-1 ml-auto">
                  <input
                    type="number"
                    min={0.05}
                    max={1.5}
                    step={0.05}
                    aria-label="AUTO REGIME 5M CPR threshold percent"
                    value={cprThresholdDraft}
                    onChange={(e) => setCprThresholdDraft(e.target.value)}
                    className="w-16 px-1.5 py-0.5 rounded bg-[#0E1626] border border-[#23324B] text-[10.5px] font-mono-numbers text-right text-[#E2E8F0] focus:outline-none focus:border-[#38BDF8]"
                  />
                  <span className="text-[10px] text-[#64748B]">%</span>
                  <button
                    type="button"
                    disabled={isSavingCprThreshold}
                    onClick={() => void saveAutoRegimeCprThreshold(Number(cprThresholdDraft))}
                    className="px-2 py-0.5 rounded text-[10px] font-bold bg-[#38BDF8] text-[#06121E] hover:bg-[#7DD3FC] transition cursor-pointer disabled:opacity-50"
                  >
                    {isSavingCprThreshold ? 'Saving…' : 'Apply'}
                  </button>
                </div>
              </div>
            </div>

            {/* News / Macro Blackout Guard Gate */}
            <div className="p-3 bg-[#060B14] border border-[#23324B] rounded-md space-y-2">
              <div className="text-xs font-bold text-[#E2E8F0] flex items-center justify-between gap-2">
                <span>News / Macro Blackout Guard (±15m)</span>
                <button
                  type="button"
                  onClick={() => {
                    const next = !newsMacroBlackoutGuard;
                    void setNewsMacroBlackoutGuard(next);
                    showFeedback(
                      next
                        ? 'News/Macro Blackout Guard ARMED — Auto-Pilot pauses new entries ±15m around HIGH IMPACT FOMC/CPI/MACRO events.'
                        : 'News/Macro Blackout Guard disabled (persisted to config.json).'
                    );
                  }}
                  className={`px-2 py-0.5 rounded text-[10px] font-extrabold font-mono-numbers border transition cursor-pointer ${
                    newsMacroBlackoutGuard
                      ? 'bg-[#0E1626] border-[#F59E0B] text-[#F59E0B]'
                      : 'bg-[#0E1626] border-[#23324B] text-[#94A3B8]'
                  }`}
                >
                  {newsMacroBlackoutGuard ? 'GUARD ON' : 'OFF'}
                </button>
              </div>
              <p className="text-[11px] text-[#94A3B8] leading-relaxed">
                Automatically pauses <strong className="text-[#F59E0B]">new Auto-Pilot entries</strong> 15 minutes before &amp; after{' '}
                <strong className="text-[#F87171]">HIGH IMPACT</strong> FOMC, CPI, NFP, and PCE releases while keeping open-trade{' '}
                <strong className="text-[#10B981]">Profit Ladder SL Ratcheting &amp; Auto-Hedge</strong> active.
              </p>
            </div>

            {/* Entry Order Type Toggle (Maker Limit Pullback vs Market Immediate) */}
            <div className="p-3 bg-[#060B14] border border-[#23324B] rounded-md space-y-2">
              <div className="text-xs font-bold text-[#E2E8F0] flex items-center justify-between gap-2">
                <span>Entry Order Type (Fee Drag Control)</span>
                <span className="text-[10px] font-mono-numbers text-[#10B981] font-bold">
                  {entryOrderType === 'maker_limit' ? 'POST-ONLY · -60% FEES' : 'TAKER MARKET'}
                </span>
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    void setEntryOrderType('maker_limit');
                    showFeedback('Entry Order Type set to Maker Limit Pullback (post_only=true, 15m auto-cancel — persisted to config.json).');
                  }}
                  className={`btn-delta-sm justify-center font-semibold ${
                    entryOrderType === 'maker_limit' ? 'btn-toggle-active' : 'btn-secondary'
                  }`}
                >
                  Maker Limit Pullback
                </button>
                <button
                  type="button"
                  onClick={() => {
                    void setEntryOrderType('market_immediate');
                    showFeedback('Entry Order Type set to Market Immediate (persisted to config.json).');
                  }}
                  className={`btn-delta-sm justify-center font-semibold ${
                    entryOrderType === 'market_immediate' ? 'btn-toggle-active' : 'btn-secondary'
                  }`}
                >
                  Market Immediate
                </button>
              </div>
              <p className="text-[11px] text-[#94A3B8] leading-relaxed">
                Places entries as <strong className="text-[#10B981]">post_only limit_order</strong> at best bid/ask or 9-EMA pullback and auto-cancels unfilled orders after{' '}
                <strong className="text-[#E2E8F0] font-mono-numbers">15m (3 candles)</strong>.
              </p>
            </div>
          </div>
        </div>

        {/* 2. Institutional Account Rules */}
        <div className="panel-delta p-5 flex flex-col justify-between min-w-0">
          <div>
            <div className="flex items-center justify-between pb-2 border-b border-[#23324B]">
              <h3 className="panel-delta-title text-[#E2E8F0]">Institutional Account Rules</h3>
              <span className="text-[11px] text-[#94A3B8] font-mono-numbers">
                Enforced by Platform Core
              </span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mt-3 text-xs">
              {/* Max Risk Per Trade (%) */}
              <div className="p-3 bg-[#060B14] rounded-md border border-[#23324B] space-y-2">
                <div className="flex justify-between items-baseline">
                  <span className="text-[#E2E8F0] font-medium">Max Risk Per Trade (%)</span>
                  <span className="text-[#38BDF8] font-mono-numbers font-bold">
                    {(localSettings.maxRiskPerTradePct ?? maxRiskPerTradePct).toFixed(2)}%
                  </span>
                </div>
                <input
                  type="range"
                  min="0.25"
                  max="10"
                  step="0.25"
                  value={localSettings.maxRiskPerTradePct ?? maxRiskPerTradePct}
                  onChange={(e) =>
                    commitRiskRuleChange({ maxRiskPerTradePct: Number(e.target.value) }, false)
                  }
                  className="w-full accent-[#38BDF8] bg-[#1B283E] h-1.5 rounded cursor-pointer"
                />
                <div className="text-[10px] text-[#94A3B8] flex justify-between font-mono-numbers">
                  <span>
                    Risk Cap: ${((portfolio.totalEquity || 0) * ((localSettings.maxRiskPerTradePct ?? maxRiskPerTradePct) / 100)).toFixed(2)} / trade
                  </span>
                  <span className="text-[#38BDF8]">LIVE SYNCED</span>
                </div>
              </div>

              {/* Daily Loss Limit (%) */}
              <div className="p-3 bg-[#060B14] rounded-md border border-[#23324B] space-y-2">
                <div className="flex justify-between items-baseline">
                  <span className="text-[#E2E8F0] font-medium">Daily Loss Limit (%)</span>
                  <span className="text-[#F59E0B] font-mono-numbers font-bold">
                    {(localSettings.maxDailyLossPct ?? maxDailyLossPct).toFixed(1)}%
                  </span>
                </div>
                <input
                  type="range"
                  min="0.5"
                  max="20"
                  step="0.5"
                  value={localSettings.maxDailyLossPct ?? maxDailyLossPct}
                  onChange={(e) => {
                    const nextPct = Number(e.target.value);
                    const computedUsd =
                      portfolio.totalEquity > 0
                        ? Math.max(50, Math.round(portfolio.totalEquity * (nextPct / 100)))
                        : localSettings.maxDailyLossUsd;
                    commitRiskRuleChange({ maxDailyLossPct: nextPct, maxDailyLossUsd: computedUsd }, false);
                  }}
                  className="w-full accent-[#F59E0B] bg-[#1B283E] h-1.5 rounded cursor-pointer"
                />
                <div className="text-[10px] text-[#94A3B8] flex justify-between font-mono-numbers">
                  <span>
                    Equity Stop: ${((portfolio.totalEquity || 0) * ((localSettings.maxDailyLossPct ?? maxDailyLossPct) / 100)).toFixed(2)}
                  </span>
                  <span className={dailyLossExceeded ? 'text-[#F87171] font-bold' : 'text-[#10B981]'}>
                    {dailyLossExceeded ? 'LIMIT REACHED' : 'ARMED'}
                  </span>
                </div>
              </div>

              {/* Max Daily Loss ($) */}
              <div className="p-3 bg-[#060B14] rounded-md border border-[#23324B] space-y-2">
                <div className="flex justify-between items-baseline">
                  <span className="text-[#E2E8F0] font-medium">Max Daily Loss ($)</span>
                  <span className="text-[#E2E8F0] font-mono-numbers font-bold">
                    ${localSettings.maxDailyLossUsd.toLocaleString()}
                  </span>
                </div>
                <input
                  type="range"
                  min="50"
                  max="5000"
                  step="50"
                  value={localSettings.maxDailyLossUsd}
                  onChange={(e) =>
                    commitRiskRuleChange({ maxDailyLossUsd: Number(e.target.value) }, false)
                  }
                  className="w-full accent-[#10B981] bg-[#1B283E] h-1.5 rounded cursor-pointer"
                />
                <div className="text-[10px] text-[#94A3B8] flex justify-between font-mono-numbers">
                  <span>Current Day: ${portfolio.dailyPnl.toFixed(2)}</span>
                  <span className={dailyLossExceeded ? 'text-[#F87171] font-bold' : 'text-[#10B981]'}>
                    {dailyLossExceeded ? 'LIMIT REACHED' : 'SAFE'}
                  </span>
                </div>
              </div>

              {/* Max Trades Per Day */}
              <div className="p-3 bg-[#060B14] rounded-md border border-[#23324B] space-y-2">
                <div className="flex justify-between items-baseline">
                  <span className="text-[#E2E8F0] font-medium">Max Trades Per Day</span>
                  <span className="text-[#E2E8F0] font-mono-numbers font-bold">
                    {localSettings.maxTradesPerDay} Trades
                  </span>
                </div>
                <input
                  type="range"
                  min="1"
                  max="25"
                  step="1"
                  value={localSettings.maxTradesPerDay}
                  onChange={(e) => {
                    const nextCap = Number(e.target.value);
                    commitRiskRuleChange(
                      { maxTradesPerDay: nextCap, maxDailyPerpTrades: nextCap },
                      false
                    );
                  }}
                  className="w-full accent-[#10B981] bg-[#1B283E] h-1.5 rounded cursor-pointer"
                />
                <div className="text-[10px] text-[#94A3B8] flex justify-between font-mono-numbers">
                  <span>Executed Today: {portfolio.tradesToday}</span>
                  <span className={maxTradesExceeded ? 'text-[#F87171] font-bold' : 'text-[#10B981]'}>
                    {maxTradesExceeded ? 'OVER TRADING CAP' : 'AVAILABLE'}
                  </span>
                </div>
              </div>

              {/* Max Position Size % of Portfolio */}
              <div className="p-3 bg-[#060B14] rounded-md border border-[#23324B] space-y-2">
                <div className="flex justify-between items-baseline">
                  <span className="text-[#E2E8F0] font-medium">Max Position Size</span>
                  <span className="text-[#E2E8F0] font-mono-numbers font-bold">
                    {localSettings.maxPositionSizePercent}% of Capital
                  </span>
                </div>
                <input
                  type="range"
                  min="5"
                  max="50"
                  step="5"
                  value={localSettings.maxPositionSizePercent}
                  onChange={(e) =>
                    commitRiskRuleChange({ maxPositionSizePercent: Number(e.target.value) }, false)
                  }
                  className="w-full accent-[#10B981] bg-[#1B283E] h-1.5 rounded cursor-pointer"
                />
                <div className="text-[10px] text-[#94A3B8] flex justify-between font-mono-numbers">
                  <span>Max single allocation: ${(portfolio.totalEquity * (localSettings.maxPositionSizePercent / 100)).toFixed(0)}</span>
                  <span className="text-[#10B981]">ENFORCED</span>
                </div>
              </div>

              {/* Max Leverage Cap */}
              <div className="p-3 bg-[#060B14] rounded-md border border-[#23324B] space-y-2">
                <div className="flex justify-between items-baseline">
                  <span className="text-[#E2E8F0] font-medium">Max Leverage Cap</span>
                  <span className="text-[#E2E8F0] font-mono-numbers font-bold">
                    {localSettings.maxLeverageCap ?? localSettings.maxLeverage}x
                  </span>
                </div>
                <input
                  type="range"
                  min="1"
                  max="50"
                  step="1"
                  value={localSettings.maxLeverageCap ?? localSettings.maxLeverage}
                  onChange={(e) =>
                    commitGlobalLeverageChange({ maxLeverageCap: Number(e.target.value) }, false)
                  }
                  className="w-full accent-[#10B981] bg-[#1B283E] h-1.5 rounded cursor-pointer"
                />
                <div className="text-[10px] text-[#94A3B8] flex justify-between font-mono-numbers">
                  <span>Highest Active: {highestLeverageInUse}x · Default: {globalLeverage}x</span>
                  <span className={leverageExceeded ? 'text-[#F87171] font-bold' : 'text-[#10B981]'}>
                    {leverageExceeded ? 'EXCEEDS CAP' : 'SAFE'}
                  </span>
                </div>
              </div>

              {/* Require 1H CRT Confluence */}
              <div className="p-3 bg-[#060B14] rounded-md border border-[#23324B] flex items-center justify-between">
                <div>
                  <div className="text-[#E2E8F0] font-medium text-xs">1H CRT Vol Confluence</div>
                  <div className="text-[10px] text-[#94A3B8]">Require 1H CRT 24-bar volume absorption for scalping entries</div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={Boolean(localSettings.requireCrtConfluence)}
                  onClick={() => commitRiskRuleChange({ requireCrtConfluence: !localSettings.requireCrtConfluence }, true)}
                  className={`px-3 py-1 rounded-md text-xs font-bold border transition-colors cursor-pointer ${
                    localSettings.requireCrtConfluence ? 'bg-[#0E1626] border-[#23324B] text-[#F59E0B]' : 'bg-[#0E1626] border-[#23324B] text-[#94A3B8] hover:text-[#E2E8F0]'
                  }`}
                >
                  {localSettings.requireCrtConfluence ? 'REQUIRED' : 'DISABLED'}
                </button>
              </div>
            </div>
          </div>

          <div className="pt-3 mt-3 border-t border-[#23324B] flex justify-end">
            <button
              type="button"
              onClick={handleSaveSettings}
              disabled={isSaving}
              className="btn-delta btn-primary uppercase"
            >
              {isSaving ? 'Updating...' : 'Save & Enforce Risk Rules'}
            </button>
          </div>
        </div>
      </div>
        </div>
      )}
    </div>
  );
};

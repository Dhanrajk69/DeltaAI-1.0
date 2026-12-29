import React, { createContext, useContext, useState, useMemo, useCallback, useRef, useEffect } from 'react';
import { getStoredDeltaCredentials } from '../services/deltaExchangeService';
import { normalizeContractSymbol } from '../utils/positionMatcher';
import {
  PAIR_SPECS,
  SUPPORTED_PERP_PAIRS,
  DEFAULT_LOT_SIZE_BY_PAIR,
  getPairSpec,
  roundPriceToPairTick,
  formatPairPrice,
  computePairCoinQty,
  getTickDecimals,
  normalizeContractsInput,
  normalizeLotSizeByPair,
  computeAutoRiskMarginContracts,
  type PairSpec,
} from '../utils/pairSpecs';

import {
  getSideColorClasses,
  getPnlColorClasses,
  resolveDirectionalTone,
  type DirectionalTone,
  type SideColorClasses,
} from '../utils/themeColors';
import {
  DEFAULT_SNIPER_AUTO_PAIRS,
  PAPER_DATA_RESET_EVENT,
  readSniperAutoPairs,
  writeSniperAutoPairs,
} from '../utils/modeStorage';
import { filterAuditLogsByMode } from '../utils/modeIsolation';
import {
  seedAnnouncedVoiceEvents,
  hasAnnouncedVoiceEvent,
  buildVoiceAlertDedupeKey,
  announceOrderExecuted,
  announceStopLossHit,
  announceProfitBooked,
  announcePartialProfitBooked,
  announceLadderStageUpdate,
  announceOptionsDeltaRoll,
  announceTestVoice,
} from '../utils/voiceAlert';
import {
  loadLadderManagementConfig,
  saveLadderManagementConfig,
} from '../utils/ladderManagementConfig';
import type {
  MarketRegimeState,
  RangeThetaOptionsRecommendation,
} from '../utils/optionsExpiryUtils';
import { authFetch } from '../services/firebaseClient';

export {
  PAIR_SPECS,
  SUPPORTED_PERP_PAIRS,
  DEFAULT_LOT_SIZE_BY_PAIR,
  getPairSpec,
  roundPriceToPairTick,
  formatPairPrice,
  computePairCoinQty,
  getTickDecimals,
  normalizeContractsInput,
  normalizeLotSizeByPair,
  computeAutoRiskMarginContracts,
  getSideColorClasses,
  getPnlColorClasses,
  resolveDirectionalTone,
};
export type { PairSpec, DirectionalTone, SideColorClasses };

export type TradingStrategyMode = 'SNIPER_50' | 'SNIPER_25' | 'SNIPER_15' | 'OPTIONS_LAB';
export type ExecutionMode = 'PAPER' | 'LIVE';
export type MasterSignalDirection = 'LONG' | 'SHORT' | 'NEUTRAL';
export type RatchetStage = 'INITIAL' | 'TP1_BE' | 'TP2_LOCK' | 'RUNNER_9EMA';
export type LadderStepLevel = 0 | 1 | 2 | 3 | 4;

export interface ExchangeSlSyncRecord {
  oldPrice: number;
  newPrice: number;
  updatedAt: number;
  stage: RatchetStage;
  symbol?: string;
  action?: string;
  orderId?: number | string;
}

export interface LockedLadderState {
  positionKey: string;
  symbol: string;
  side: 'LONG' | 'SHORT';
  entryPrice: number;
  /** Immutable Initial Stop Loss captured at entry (NEVER overwritten when lockedStopLoss trails) */
  initialStopLoss?: number;
  /** Immutable Initial 1R risk distance = |entryPrice - initialStopLoss| */
  initialRiskDistance?: number;
  highestStepReached: LadderStepLevel;
  lockedStopLoss: number;
  confirmedStopLoss?: number;
  updatedAt: number;
}

export interface UpdateLockedLadderParams {
  symbol: string;
  side: 'LONG' | 'SHORT';
  entryPrice: number;
  initialStopLoss?: number;
  initialRiskDistance?: number;
  newlyReachedStep: LadderStepLevel;
  candidateStopLoss: number;
}

export interface ModifySlOptions {
  symbol?: string;
  contracts?: number;
  productId?: number;
  positionKey?: string;
  forceSync?: boolean;
}

const LOCKED_LADDER_STORAGE_KEY = 'deltaai_locked_ladder_state_v1';

export function normalizeLadderSymbol(symbol: string): string {
  return normalizeContractSymbol(symbol || 'BTCUSD') || 'BTCUSD';
}

export function getDeltaTickSize(symbol?: string, referencePrice?: number): number {
  if (symbol) {
    return getPairSpec(symbol).tickSize;
  }
  const px = Number(referencePrice || 0);
  if (px >= 1000) return 0.5;
  if (px >= 10) return 0.05;
  if (px >= 1) return 0.001;
  return 0.0001;
}

export function roundToDeltaTickSize(price: number, symbol?: string): number {
  if (!Number.isFinite(price) || price <= 0) return 0;
  if (symbol) {
    return roundPriceToPairTick(price, symbol);
  }
  const tick = getDeltaTickSize(symbol, price);
  const decimals = getTickDecimals(tick);
  return Number((Math.round(price / tick) * tick).toFixed(decimals));
}

export function buildLadderPositionKey(
  symbol: string,
  side: 'LONG' | 'SHORT',
  entryPrice: number
): string {
  const cleanSym = normalizeLadderSymbol(symbol);
  const cleanSide = side === 'SHORT' ? 'SHORT' : 'LONG';
  const cleanEntry = Number.isFinite(entryPrice) && entryPrice > 0 ? Number(entryPrice).toFixed(2) : '0.00';
  return `${cleanSym}_${cleanSide}_${cleanEntry}`;
}

function loadLockedLadderMap(): Record<string, LockedLadderState> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(LOCKED_LADDER_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return {};
    const valid: Record<string, LockedLadderState> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (!v || typeof v !== 'object') continue;
      const item = v as any;
      const step = Math.max(0, Math.min(4, Math.floor(Number(item.highestStepReached) || 0))) as LadderStepLevel;
      const sym = normalizeLadderSymbol(String(item.symbol || ''));
      const sl = roundToDeltaTickSize(Number(item.lockedStopLoss), sym);
      const confirmed =
        Number.isFinite(Number(item.confirmedStopLoss)) && Number(item.confirmedStopLoss) > 0
          ? roundToDeltaTickSize(Number(item.confirmedStopLoss), sym)
          : undefined;
      const entry = Number(item.entryPrice);
      const parsedInitialSl =
        Number.isFinite(Number(item.initialStopLoss)) && Number(item.initialStopLoss) > 0
          ? roundToDeltaTickSize(Number(item.initialStopLoss), sym)
          : undefined;
      const parsedInitialRisk =
        Number.isFinite(Number(item.initialRiskDistance)) && Number(item.initialRiskDistance) > 0
          ? Number(item.initialRiskDistance)
          : parsedInitialSl && Number.isFinite(entry) && entry > 0
          ? Math.abs(entry - parsedInitialSl)
          : undefined;
      if (Number.isFinite(sl) && sl > 0 && Number.isFinite(entry) && entry > 0) {
        valid[k] = {
          positionKey: String(item.positionKey || k),
          symbol: sym,
          side: item.side === 'SHORT' ? 'SHORT' : 'LONG',
          entryPrice: entry,
          initialStopLoss: parsedInitialSl,
          initialRiskDistance: parsedInitialRisk,
          highestStepReached: step,
          lockedStopLoss: sl,
          confirmedStopLoss: confirmed,
          updatedAt: Number(item.updatedAt) || Date.now(),
        };
      }
    }
    return valid;
  } catch {
    return {};
  }
}

function persistLockedLadderMap(map: Record<string, LockedLadderState>): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(LOCKED_LADDER_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage quota errors
  }
}

export function getCurrentSessionDate(): string {
  // Rolls over at 00:00:00 UTC (which is exactly 05:30:00 AM IST)
  return new Date().toISOString().slice(0, 10);
}

export function computeNormalisationCountdown(): { label: string; nextTs: number } {
  const now = new Date();
  const nextUtcMidnight = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 0, 0, 0, 0);
  const diffMs = Math.max(0, nextUtcMidnight - Date.now());
  const hours = Math.floor(diffMs / 3600000);
  const mins = Math.floor((diffMs % 3600000) / 60000);
  return {
    label: `Auto-Normalises at 05:30 AM IST (in ${hours}h ${mins}m)`,
    nextTs: nextUtcMidnight,
  };
}

export interface GlobalTradingContextType {
  activeSymbol: string;
  setActiveSymbol: (sym: string) => void;
  activeStrategy: TradingStrategyMode;
  setActiveStrategy: (strat: TradingStrategyMode) => void;
  executionMode: ExecutionMode;
  setExecutionMode: (mode: ExecutionMode | ((prev: ExecutionMode) => ExecutionMode)) => void;
  masterSignal: MasterSignalDirection;
  setMasterSignal: (sig: MasterSignalDirection) => void;
  isAutoRegime: boolean;
  setIsAutoRegime: (val: boolean | ((prev: boolean) => boolean)) => void;
  globalLeverage: number;
  setGlobalLeverage: (lev: number) => void;
  strategyBannerLabel: string;

  // Deterministic Kill Switch & 24h Circuit Breaker Normalisation
  isKillSwitchActive: boolean;
  circuitBreakerTripped: boolean;
  circuitBreakerReason: string | null;
  consecutiveLosses: number;
  manualHardLock: boolean;
  killSwitchSessionDate: string;
  normalisationCountdownLabel: string;
  nextNormalisationTimestamp: number;
  deactivateAndResetKillSwitch: () => Promise<boolean>;
  triggerKillSwitch: (reason: string, opts?: { manualHardLock?: boolean; isPaperMode?: boolean }) => Promise<boolean>;
  evaluateKillSwitchThresholds: (params: {
    intradayLossPct: number;
    maxDailyLossPct: number;
    consecutiveSlCount: number;
    isPaperMode?: boolean;
    source?: string;
  }) => boolean;

  // Exchange-confirmed Stop-Loss single source of truth (0.5-rounded for BTCUSD)
  confirmedStopLoss: number | null;
  confirmedStopLossBySymbol: Record<string, number>;
  getConfirmedStopLossForSymbol: (symbol: string) => number | null;
  syncExchangeConfirmedStopLoss: (symbol: string, exchangeStopLoss: number) => void;

  activeStopLoss: number | null;
  setActiveStopLoss: (sl: number | null) => void;
  ratchetStage: RatchetStage;
  setRatchetStage: (stage: RatchetStage) => void;
  lastExchangeSlSync: ExchangeSlSyncRecord | null;
  modifyLiveStopLoss: (
    newSl: number,
    stage?: RatchetStage,
    positionSide?: 'LONG' | 'SHORT',
    options?: ModifySlOptions
  ) => Promise<boolean>;

  // Monotonic forward-only 4-Stage Profit Ladder & Locked SL persistence
  lockedLadderStates: Record<string, LockedLadderState>;
  getLockedLadderState: (symbol: string, side: 'LONG' | 'SHORT', entryPrice: number) => LockedLadderState | null;
  getLockedStopLossForSymbol: (symbol: string, side?: 'LONG' | 'SHORT', entryPrice?: number) => number | null;
  updateLockedLadderState: (params: UpdateLockedLadderParams) => LockedLadderState;
  clearLockedLadderState: (symbol?: string, positionKey?: string) => void;

  // Per-pair Auto-Pilot state map (strictly partitioned by mode: sniperAutoPairs_paper vs sniperAutoPairs_live)
  autoPilotByPair: Record<string, boolean>;
  autoPilotBySymbol: Record<'PAPER' | 'LIVE', Record<string, boolean>>;
  toggleAutoPilotForPair: (pair: string, armed: boolean) => Promise<boolean>;
  autoPilotArmBlockReason: string | null;
  clearAutoPilotArmBlockReason: () => void;

  // 1-Hour Candle Close Auto-Re-Arm Scheduler state & Risk Settings toggle
  autoRearm1hEnabled: boolean;
  setAutoRearm1hEnabled: (enabled: boolean) => Promise<boolean>;
  engineRearmState: {
    autoPilotArmed: boolean;
    disarmReason: 'CONSECUTIVE_STOPOUTS' | 'DAILY_DRAWDOWN_LIMIT' | 'API_ERROR' | 'MANUAL' | null;
    consecutiveStopouts: number;
    autoRearm1hEnabled: boolean;
    nextRearmUtcMs: number | null;
    nextRearmUtcLabel: string | null;
    nextRearmIstLabel: string | null;
    badgeLabel: string | null;
    isWaitingFor1HClose: boolean;
    recoveryRiskCapActive: boolean;
    recoveryMaxRiskPct: number;
    dailyLossPct: number;
  } | null;

  // Configurable Auto-Hedge Shield drawdown trigger threshold (default -0.35R)
  autoHedgeTriggerR: number;
  setAutoHedgeTriggerR: (triggerR: number) => Promise<boolean>;

  // Configurable Trailing Stop Offset % synchronized with the Profit Ladder (0 = Off, 0.10–5.00%)
  trailingStopOffsetPct: number;
  setTrailingStopOffsetPct: (offsetPct: number) => Promise<boolean>;

  // News/Macro Blackout Guard (pause new Auto-Pilot entries ±15m around HIGH IMPACT FOMC/CPI/MACRO events)
  newsMacroBlackoutGuard: boolean;
  setNewsMacroBlackoutGuard: (enabled: boolean) => Promise<boolean>;

  // Entry Order Type ('market_immediate' default for 7/7 Grade A/A+ setups vs 'maker_limit') persisted in config.json
  entryOrderType: 'maker_limit' | 'market_immediate';
  setEntryOrderType: (mode: 'maker_limit' | 'market_immediate') => Promise<boolean>;

  // Per-pair 30-minute Post-SL Cooldown timestamps (canonicalPair -> last SL hit timestamp ms)
  postSlCooldownByPair: Record<string, number>;

  // Latest headless server engine gate telemetry & live diagnostic status
  serverGateEvaluation: any | null;
  serverAutoDiagnostic: {
    state: 'READY' | 'EXECUTING' | 'SKIPPED' | 'MANAGING' | 'STANDBY';
    label: string;
    reason: string;
    primaryBlocker?: string;
    passedCount?: number;
    requiredCount?: number;
    strategyMode?: string;
    nextCandleCloseUtc?: string;
    nextCandleCloseTs?: number;
    symbol?: string;
    updatedAt: number;
  } | null;
  serverPairDiagnostics: Record<string, {
    symbol: string;
    state: 'READY' | 'EXECUTING' | 'SKIPPED' | 'MANAGING' | 'STANDBY';
    label: string;
    reason: string;
    primaryBlocker: string;
    passedCount?: number;
    requiredCount?: number;
    strategyMode?: string;
    nextCandleCloseUtc?: string;
    nextCandleCloseTs?: number;
    updatedAt: number;
  }>;
  serverLastExecution: any | null;
  serverAutoAuditLogs: any[];
  serverTradingMode: 'LIVE' | 'PAPER';
  serverProfitLadderState: any | null;
  cprWidth5m: number;
  cprWidth4h: number;

  // Auto-Regime Range/Theta Detection & One-Click Options Lab Pre-Fill Routing
  marketRegime: MarketRegimeState;
  pendingOptionsLabRoute: RangeThetaOptionsRecommendation | null;
  routeToOptionsLab: (recommendation: RangeThetaOptionsRecommendation) => void;
  clearPendingOptionsLabRoute: () => void;

  // Options Lab 0.50 Delta Automated Rolling & Optional Auto-Theta (ADX < 18) Controls
  optionsAutoRollArmed: boolean;
  setOptionsAutoRollArmed: (armed: boolean) => Promise<boolean>;
  autoThetaOptionsEnabled: boolean;
  setAutoThetaOptionsEnabled: (enabled: boolean) => Promise<boolean>;
  optionsDeltaRollThreshold: number;
  setOptionsDeltaRollThreshold: (threshold: number) => Promise<boolean>;
  optionsProfitTargetPct: number;
  setOptionsProfitTargetPct: (pct: number) => Promise<boolean>;
  optionsRollCountByGroup: Record<string, number>;

  // Risk- & Margin-Governed Capital Allocation Mode ('risk_margin' default) + Per-Pair Fixed Lots Map
  capitalAllocationMode: 'risk_margin' | 'fixed_lots';
  lotSizeByPair: Record<string, number>;

  // 24/7 Headless Server Engine Live Heartbeat
  lastEngineTickAt: number | null;
  headlessEngineActive: boolean;
  serverEngineArmedPairs: string[];
  testVoiceAlert: () => boolean;
}

export const DEFAULT_AUTO_PILOT_BY_PAIR: Record<string, boolean> = {
  BTCUSD: false,
  ETHUSD: false,
  SOLUSD: false,
  XRPUSD: false,
  DOGEUSD: false,
  AVAXUSD: false,
  PAXGUSD: false,
};

export const AUTO_HEDGE_TRIGGER_PRESETS: readonly number[] = [-0.25, -0.35, -0.50, -0.65, -0.80];

export function clampAutoHedgeTriggerR(raw: unknown): number {
  const num = Number(raw);
  if (!Number.isFinite(num)) return -0.35;
  const neg = num > 0 ? -num : num;
  return +Math.max(-0.95, Math.min(-0.1, neg)).toFixed(2);
}

export const TRAILING_STOP_OFFSET_PRESETS: readonly number[] = [0, 0.25, 0.5, 1.0, 1.5];

export function clampTrailingStopOffsetPct(raw: unknown): number {
  if (raw === null || raw === undefined || raw === '') return 0;
  const num = Number(raw);
  if (!Number.isFinite(num) || num <= 0) return 0;
  return +Math.max(0.1, Math.min(5.0, num)).toFixed(2);
}

/**
 * Canonical Pair Key Normalizer ("BTC/USDT" -> "BTCUSD", "BTCUSDT" -> "BTCUSD", "BTCUSD" -> "BTCUSD").
 */
export function normalizePairKey(symbol?: string): string {
  const clean = String(symbol || 'BTCUSD')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
  if (!clean) return 'BTCUSD';
  if (clean.endsWith('USDT')) return clean.slice(0, -1);
  if (clean.endsWith('USD')) return clean;
  return `${clean}USD`;
}

export function normalizeCanonicalPair(sym: string): string {
  return normalizePairKey(sym);
}

export function normalizeAutoPilotMap(raw: unknown): Record<string, boolean> {
  const normalized: Record<string, boolean> = { ...DEFAULT_AUTO_PILOT_BY_PAIR };
  if (raw && typeof raw === 'object') {
    for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
      const canonical = normalizePairKey(key);
      if (typeof val === 'boolean') {
        normalized[canonical] = val;
      }
    }
  }
  return normalized;
}

const GlobalTradingContext = createContext<GlobalTradingContextType | undefined>(undefined);

export const GlobalTradingProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [activeSymbol, setActiveSymbolState] = useState<string>('BTCUSD');
  const [activeStrategy, setActiveStrategyState] = useState<TradingStrategyMode>('SNIPER_50');
  const [executionMode, setExecutionMode] = useState<ExecutionMode>(() => {
    if (typeof window === 'undefined') return 'PAPER';
    return window.localStorage.getItem('deltaai_trading_mode') === 'LIVE' ? 'LIVE' : 'PAPER';
  });
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleModeChange = (e: Event) => {
      const next = (e as CustomEvent)?.detail?.mode;
      if (next === 'LIVE' || next === 'PAPER') {
        setExecutionMode(next);
      }
    };
    window.addEventListener('delta:trading-mode-changed', handleModeChange);
    return () => window.removeEventListener('delta:trading-mode-changed', handleModeChange);
  }, []);
  const [masterSignal, setMasterSignal] = useState<MasterSignalDirection>('NEUTRAL');
  const [isAutoRegime, setIsAutoRegime] = useState<boolean>(true);
  const [globalLeverage, setGlobalLeverage] = useState<number>(25);

  const executionModeRef = useRef<ExecutionMode>(executionMode);
  executionModeRef.current = executionMode;
  const lastAutoPilotToggleTsRef = useRef<Record<'PAPER' | 'LIVE', number>>({ PAPER: 0, LIVE: 0 });
  const lastHedgeTriggerUpdateTsRef = useRef<number>(0);
  const lastTrailingOffsetUpdateTsRef = useRef<number>(0);
  const lastBlackoutGuardUpdateTsRef = useRef<number>(0);
  const lastAutoRearm1hUpdateTsRef = useRef<number>(0);
  const lastEntryOrderTypeUpdateTsRef = useRef<number>(0);
  const lastOptionsAutoRollUpdateTsRef = useRef<number>(0);

  const [autoPilotBySymbol, setAutoPilotBySymbol] = useState<
    Record<'PAPER' | 'LIVE', Record<string, boolean>>
  >(() => {
    if (typeof window === 'undefined') {
      return {
        PAPER: { ...DEFAULT_SNIPER_AUTO_PAIRS },
        LIVE: { ...DEFAULT_SNIPER_AUTO_PAIRS },
      };
    }
    try {
      // Remove legacy global auto-pilot keys so no global boolean can ever override per-pair state
      localStorage.removeItem('deltaai_perp_auto_mode');
      localStorage.removeItem('deltaai_sniper_autopilot_armed');
      localStorage.removeItem('deltaai_auto_command_enabled');
      localStorage.removeItem('deltaai_autopilot_armed');
    } catch {}
    return {
      PAPER: readSniperAutoPairs('PAPER'),
      LIVE: readSniperAutoPairs('LIVE'),
    };
  });

  const autoPilotByPair = useMemo(
    () => autoPilotBySymbol[executionMode] || { ...DEFAULT_SNIPER_AUTO_PAIRS },
    [autoPilotBySymbol, executionMode]
  );

  // Immediately reload active mode's Sniper AUTO watchlist on mode switch (zero stale badges)
  useEffect(() => {
    const mode = executionMode;
    const loaded = readSniperAutoPairs(mode);
    setAutoPilotBySymbol((prev) => ({
      ...prev,
      [mode]: loaded,
    }));
    setServerEngineArmedPairs(
      Object.entries(loaded)
        .filter(([, armed]) => armed === true)
        .map(([p]) => normalizePairKey(p))
    );
    setAutoPilotArmBlockReason(null);
  }, [executionMode]);

  const [capitalAllocationMode, setCapitalAllocationModeState] = useState<'risk_margin' | 'fixed_lots'>('risk_margin');
  const [lotSizeByPair, setLotSizeByPairState] = useState<Record<string, number>>(() => ({
    ...DEFAULT_LOT_SIZE_BY_PAIR,
  }));

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleAllocChange = (evt: Event) => {
      const detail = (evt as CustomEvent)?.detail;
      if (!detail || typeof detail !== 'object') return;
      if (detail.capitalAllocationMode === 'fixed_lots' || detail.allocationMode === 'fixed_lots') {
        setCapitalAllocationModeState('fixed_lots');
      } else if (detail.capitalAllocationMode === 'risk_margin' || detail.allocationMode) {
        setCapitalAllocationModeState('risk_margin');
      }
      if (detail.lotSizeByPair && typeof detail.lotSizeByPair === 'object') {
        setLotSizeByPairState(normalizeLotSizeByPair(detail.lotSizeByPair));
      }
    };
    window.addEventListener('delta_capital_allocation_change', handleAllocChange as EventListener);
    return () => {
      window.removeEventListener('delta_capital_allocation_change', handleAllocChange as EventListener);
    };
  }, []);

  const [autoHedgeTriggerR, setAutoHedgeTriggerRState] = useState<number>(() => {
    if (typeof window === 'undefined') return -0.35;
    try {
      const raw = localStorage.getItem('deltaai_auto_hedge_trigger_r');
      if (raw !== null && raw !== '') {
        return clampAutoHedgeTriggerR(raw);
      }
    } catch {}
    return -0.35;
  });

  const [trailingStopOffsetPct, setTrailingStopOffsetPctState] = useState<number>(() => {
    if (typeof window === 'undefined') return 0;
    try {
      const raw = localStorage.getItem('deltaai_trailing_stop_offset_pct');
      if (raw !== null && raw !== '') {
        return clampTrailingStopOffsetPct(raw);
      }
      return clampTrailingStopOffsetPct(loadLadderManagementConfig().trailingStopOffsetPct);
    } catch {}
    return 0;
  });

  const [newsMacroBlackoutGuard, setNewsMacroBlackoutGuardState] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    try {
      return localStorage.getItem('deltaai_news_macro_blackout_guard') === 'true';
    } catch {
      return false;
    }
  });

  const [autoRearm1hEnabled, setAutoRearm1hEnabledState] = useState<boolean>(() => {
    if (typeof window === 'undefined') return true;
    try {
      const raw = localStorage.getItem('deltaai_auto_rearm_1h_enabled');
      return raw === null ? true : raw !== 'false';
    } catch {
      return true;
    }
  });

  const [autoPilotArmBlockReason, setAutoPilotArmBlockReason] = useState<string | null>(null);
  const clearAutoPilotArmBlockReason = useCallback(() => {
    setAutoPilotArmBlockReason(null);
  }, []);

  const [engineRearmState, setEngineRearmState] = useState<{
    autoPilotArmed: boolean;
    disarmReason: 'CONSECUTIVE_STOPOUTS' | 'DAILY_DRAWDOWN_LIMIT' | 'API_ERROR' | 'MANUAL' | null;
    consecutiveStopouts: number;
    autoRearm1hEnabled: boolean;
    nextRearmUtcMs: number | null;
    nextRearmUtcLabel: string | null;
    nextRearmIstLabel: string | null;
    badgeLabel: string | null;
    isWaitingFor1HClose: boolean;
    recoveryRiskCapActive: boolean;
    recoveryMaxRiskPct: number;
    dailyLossPct: number;
  } | null>(null);

  const [entryOrderType, setEntryOrderTypeState] = useState<'maker_limit' | 'market_immediate'>(() => {
    if (typeof window === 'undefined') return 'market_immediate';
    try {
      return localStorage.getItem('deltaai_entry_order_type') === 'maker_limit'
        ? 'maker_limit'
        : 'market_immediate';
    } catch {
      return 'market_immediate';
    }
  });

  const [postSlCooldownByPair, setPostSlCooldownByPair] = useState<Record<string, number>>({});
  const [rawServerGateEvaluation, setRawServerGateEvaluation] = useState<any | null>(null);
  const [serverGateEvaluationByPair, setServerGateEvaluationByPair] = useState<Record<string, any>>({});
  const [serverAutoDiagnostic, setServerAutoDiagnostic] = useState<{
    state: 'READY' | 'EXECUTING' | 'SKIPPED' | 'MANAGING' | 'STANDBY';
    label: string;
    reason: string;
    primaryBlocker?: string;
    passedCount?: number;
    requiredCount?: number;
    strategyMode?: string;
    nextCandleCloseUtc?: string;
    nextCandleCloseTs?: number;
    symbol?: string;
    updatedAt: number;
  } | null>(null);
  const [serverPairDiagnostics, setServerPairDiagnostics] = useState<Record<string, {
    symbol: string;
    state: 'READY' | 'EXECUTING' | 'SKIPPED' | 'MANAGING' | 'STANDBY';
    label: string;
    reason: string;
    primaryBlocker: string;
    passedCount?: number;
    requiredCount?: number;
    strategyMode?: string;
    nextCandleCloseUtc?: string;
    nextCandleCloseTs?: number;
    updatedAt: number;
  }>>({});
  const [serverLastExecution, setServerLastExecution] = useState<any | null>(null);
  const [serverAutoAuditLogs, setServerAutoAuditLogs] = useState<any[]>([]);
  const [serverTradingMode, setServerTradingMode] = useState<'LIVE' | 'PAPER'>('LIVE');
  const [serverProfitLadderState, setServerProfitLadderState] = useState<any | null>(null);

  // Immediately clear previous-mode server diagnostics & audit logs on every Paper <-> Live switch
  useEffect(() => {
    setServerAutoAuditLogs([]);
    setServerPairDiagnostics({});
    setServerGateEvaluationByPair({});
    setRawServerGateEvaluation(null);
    setServerAutoDiagnostic(null);
    setServerLastExecution(null);
    setServerProfitLadderState(null);
    const pollMode = executionMode;
    let active = true;
    authFetch(`/api/server-auto-engine/status?mode=${pollMode}&_t=${Date.now()}`, { cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!active || !data || executionModeRef.current !== pollMode) return;
        const statusObj = data?.status || data;
        if (Array.isArray(statusObj?.recentAuditLogs)) {
          setServerAutoAuditLogs(filterAuditLogsByMode(statusObj.recentAuditLogs, pollMode));
        }
        const diag = statusObj?.diagnosticStatus || data?.diagnosticStatus;
        if (diag && typeof diag === 'object' && diag.label) {
          setServerAutoDiagnostic(diag);
        }
        const rawPairDiags = statusObj?.pairDiagnostics || data?.pairDiagnostics;
        if (rawPairDiags && typeof rawPairDiags === 'object') {
          const cleaned: Record<string, any> = {};
          for (const [k, v] of Object.entries(rawPairDiags)) {
            if (v && typeof v === 'object') cleaned[normalizePairKey(k)] = v;
          }
          setServerPairDiagnostics(cleaned);
        }
        const gateEvalByPair = statusObj?.lastGateEvaluationByPair || data?.lastGateEvaluationByPair;
        if (gateEvalByPair && typeof gateEvalByPair === 'object') {
          const cleanedGates: Record<string, any> = {};
          for (const [k, v] of Object.entries(gateEvalByPair)) {
            if (v && typeof v === 'object') cleanedGates[normalizePairKey(k)] = v;
          }
          setServerGateEvaluationByPair(cleanedGates);
        }
        if (statusObj?.tradingMode === 'LIVE' || statusObj?.tradingMode === 'PAPER') {
          setServerTradingMode(statusObj.tradingMode);
        }
        if (statusObj && 'profitLadderState' in statusObj) {
          setServerProfitLadderState(statusObj.profitLadderState ?? null);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [executionMode]);
  const [pendingOptionsLabRoute, setPendingOptionsLabRoute] =
    useState<RangeThetaOptionsRecommendation | null>(null);

  const [optionsAutoRollArmed, setOptionsAutoRollArmedState] = useState<boolean>(() => {
    if (typeof window === 'undefined') return true;
    try {
      const raw = localStorage.getItem('deltaai_options_auto_roll_armed');
      return raw === null ? true : raw !== 'false';
    } catch {
      return true;
    }
  });

  const [autoThetaOptionsEnabled, setAutoThetaOptionsEnabledState] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    try {
      return localStorage.getItem('deltaai_auto_theta_options_enabled') === 'true';
    } catch {
      return false;
    }
  });

  const [optionsDeltaRollThreshold, setOptionsDeltaRollThresholdState] = useState<number>(() => {
    if (typeof window === 'undefined') return 0.5;
    try {
      const raw = Number(localStorage.getItem('deltaai_options_delta_roll_threshold'));
      if (Number.isFinite(raw) && raw >= 0.25 && raw <= 0.85) return +raw.toFixed(2);
    } catch {}
    return 0.5;
  });

  const [optionsProfitTargetPct, setOptionsProfitTargetPctState] = useState<number>(() => {
    if (typeof window === 'undefined') return 50;
    try {
      const raw = Number(localStorage.getItem('deltaai_options_profit_target_pct'));
      if (Number.isFinite(raw) && raw >= 10 && raw <= 100) return Math.round(raw);
    } catch {}
    return 50;
  });

  const [optionsRollCountByGroup, setOptionsRollCountByGroup] = useState<Record<string, number>>({});

  const serverGateEvaluation = useMemo(() => {
    const canonicalActive = normalizePairKey(activeSymbol);
    const byPairMatch = serverGateEvaluationByPair[canonicalActive] ?? serverGateEvaluationByPair[activeSymbol];
    if (byPairMatch && typeof byPairMatch === 'object') {
      return byPairMatch;
    }
    if (
      rawServerGateEvaluation &&
      typeof rawServerGateEvaluation === 'object' &&
      (!rawServerGateEvaluation.symbol || normalizePairKey(rawServerGateEvaluation.symbol) === canonicalActive)
    ) {
      return rawServerGateEvaluation;
    }
    return null;
  }, [activeSymbol, serverGateEvaluationByPair, rawServerGateEvaluation]);

  const marketRegime: MarketRegimeState = useMemo(() => {
    if (!isAutoRegime) return 'TREND';
    const srvRegime = String(serverGateEvaluation?.marketRegime || '').toUpperCase();
    if (srvRegime === 'RANGE_THETA') return 'RANGE_THETA';
    const srvAdx = Number(serverGateEvaluation?.adx15m || 0);
    if (srvAdx > 0 && srvAdx < 20) return 'RANGE_THETA';
    return 'TREND';
  }, [isAutoRegime, serverGateEvaluation]);

  const cprWidth5m = useMemo(() => {
    return Number(serverGateEvaluation?.cprWidth5m ?? serverGateEvaluation?.cprWidthPct ?? 0.24);
  }, [serverGateEvaluation]);

  const cprWidth4h = useMemo(() => {
    return Number(serverGateEvaluation?.cprWidth4h ?? serverGateEvaluation?.cprWidthPct ?? 0.55);
  }, [serverGateEvaluation]);

  const routeToOptionsLab = useCallback((recommendation: RangeThetaOptionsRecommendation) => {
    setPendingOptionsLabRoute(recommendation);
    if (typeof window !== 'undefined') {
      try {
        window.dispatchEvent(
          new CustomEvent('delta:route-to-options-lab', {
            detail: recommendation,
          })
        );
      } catch {}
    }
  }, []);

  const clearPendingOptionsLabRoute = useCallback(() => {
    setPendingOptionsLabRoute(null);
  }, []);

  const [lastEngineTickAt, setLastEngineTickAt] = useState<number | null>(null);
  const [headlessEngineActive, setHeadlessEngineActive] = useState<boolean>(true);
  const [serverEngineArmedPairs, setServerEngineArmedPairs] = useState<string[]>([]);

  useEffect(() => {
    const buildRearmSnapshot = (es: any, rs?: any) => {
      if (!es || typeof es !== 'object') return null;
      const nextMs = typeof es.nextRearmUtcMs === 'number' && es.nextRearmUtcMs > 0 ? es.nextRearmUtcMs : null;
      const badgeLabel =
        rs?.badgeLabel ||
        (es.nextRearmUtcLabel && es.nextRearmIstLabel
          ? `AUTO-RE-ARM AT ${es.nextRearmUtcLabel} (${es.nextRearmIstLabel})`
          : null);
      const isWaiting =
        typeof rs?.isWaitingFor1HClose === 'boolean'
          ? rs.isWaitingFor1HClose
          : Boolean(
              es.autoRearm1hEnabled &&
                !es.autoPilotArmed &&
                es.disarmReason === 'CONSECUTIVE_STOPOUTS' &&
                nextMs &&
                nextMs > Date.now()
            );
      return {
        autoPilotArmed: Boolean(es.autoPilotArmed),
        disarmReason: es.disarmReason || null,
        consecutiveStopouts: Number(es.consecutiveStopouts || 0),
        autoRearm1hEnabled: typeof es.autoRearm1hEnabled === 'boolean' ? es.autoRearm1hEnabled : true,
        nextRearmUtcMs: nextMs,
        nextRearmUtcLabel: es.nextRearmUtcLabel || null,
        nextRearmIstLabel: es.nextRearmIstLabel || null,
        badgeLabel: isWaiting ? badgeLabel : null,
        isWaitingFor1HClose: isWaiting,
        recoveryRiskCapActive: Boolean(es.recoveryRiskCapActive),
        recoveryMaxRiskPct: Number(es.recoveryMaxRiskPct || 0.5),
        dailyLossPct: Number(es.dailyLossPct || 0),
      };
    };

    const requestMode: 'PAPER' | 'LIVE' = executionMode;
    authFetch(`/api/auto-engine/state?mode=${requestMode}`, { cache: 'no-store' })
      .then((res) => res.json())
      .then((data) => {
        if (!mounted || executionModeRef.current !== requestMode) return;
        const modeMapRaw =
          requestMode === 'PAPER'
            ? data?.sniperAutoPairs_paper ?? data?.autoPilotBySymbol?.PAPER ?? data?.autoPilotByPair
            : data?.sniperAutoPairs_live ?? data?.autoPilotBySymbol?.LIVE ?? data?.autoPilotByPair;
        if (data?.success && modeMapRaw && typeof modeMapRaw === 'object') {
          if (Date.now() - lastAutoPilotToggleTsRef.current[requestMode] < 3000) return;
          const normalized = writeSniperAutoPairs(requestMode, modeMapRaw);
          setAutoPilotBySymbol((prev) => ({ ...prev, [requestMode]: normalized }));
          setServerEngineArmedPairs(
            Object.entries(normalized)
              .filter(([, armed]) => armed === true)
              .map(([p]) => normalizePairKey(p))
          );
        }
        if (data?.engineState && Date.now() - lastAutoPilotToggleTsRef.current[requestMode] >= 3000) {
          const snap = buildRearmSnapshot(data.engineState, data.rearmSchedule);
          if (snap) setEngineRearmState(snap);
        }
        if (
          typeof data?.autoRearm1hEnabled === 'boolean' &&
          Date.now() - lastAutoRearm1hUpdateTsRef.current >= 3000
        ) {
          setAutoRearm1hEnabledState(data.autoRearm1hEnabled);
          try {
            localStorage.setItem('deltaai_auto_rearm_1h_enabled', String(data.autoRearm1hEnabled));
          } catch {}
        }
      })
      .catch(() => {});

    let mounted = true;
    const pollServerHeartbeat = async () => {
      try {
        const pollMode: 'PAPER' | 'LIVE' = executionModeRef.current;
        const res = await authFetch(`/api/server-auto-engine/status?mode=${pollMode}&_t=${Date.now()}`, { cache: 'no-store' });
        if (!res.ok || !mounted || executionModeRef.current !== pollMode) return;
        const data = await res.json();
        if (!mounted || executionModeRef.current !== pollMode) return;
        const statusObj = data?.status || data;
        const tick = Number(statusObj?.lastEngineTickAt || statusObj?.lastCheckMs || 0);
        if (tick > 0) setLastEngineTickAt(tick);
        if (typeof statusObj?.headlessActive === 'boolean') setHeadlessEngineActive(statusObj.headlessActive);
        const withinTogglePause = Date.now() - lastAutoPilotToggleTsRef.current[pollMode] < 3000;
        if (!withinTogglePause && executionModeRef.current === pollMode) {
          const modeMapRaw =
            pollMode === 'PAPER'
              ? statusObj?.sniperAutoPairs_paper ?? statusObj?.autoPilotBySymbol?.PAPER ?? statusObj?.autoPilotByPair
              : statusObj?.sniperAutoPairs_live ?? statusObj?.autoPilotBySymbol?.LIVE ?? statusObj?.autoPilotByPair;
          if (modeMapRaw && typeof modeMapRaw === 'object') {
            const normalized = writeSniperAutoPairs(pollMode, modeMapRaw);
            setAutoPilotBySymbol((prev) => ({ ...prev, [pollMode]: normalized }));
            setServerEngineArmedPairs(
              Object.entries(normalized)
                .filter(([, armed]) => armed === true)
                .map(([p]) => normalizePairKey(p))
            );
          } else if (Array.isArray(statusObj?.armedPairs)) {
            setServerEngineArmedPairs(statusObj.armedPairs);
          }
          const diag = statusObj?.diagnosticStatus || data?.diagnosticStatus;
          if (diag && typeof diag === 'object' && diag.label) {
            setServerAutoDiagnostic(diag);
          }
          const rawPairDiags = statusObj?.pairDiagnostics || data?.pairDiagnostics;
          if (rawPairDiags && typeof rawPairDiags === 'object') {
            const cleaned: Record<string, any> = {};
            for (const [k, v] of Object.entries(rawPairDiags)) {
              if (v && typeof v === 'object') {
                cleaned[normalizePairKey(k)] = v;
              }
            }
            setServerPairDiagnostics(cleaned);
          }
          if (statusObj?.engineState) {
            const snap = buildRearmSnapshot(statusObj.engineState, statusObj.rearmSchedule);
            if (snap) setEngineRearmState(snap);
            if (
              typeof statusObj.engineState.autoRearm1hEnabled === 'boolean' &&
              Date.now() - lastAutoRearm1hUpdateTsRef.current >= 3000
            ) {
              setAutoRearm1hEnabledState(statusObj.engineState.autoRearm1hEnabled);
            }
          }
        }
        const gateEvalByPair = statusObj?.lastGateEvaluationByPair || data?.lastGateEvaluationByPair;
        if (gateEvalByPair && typeof gateEvalByPair === 'object') {
          const cleanedGates: Record<string, any> = {};
          for (const [k, v] of Object.entries(gateEvalByPair)) {
            if (v && typeof v === 'object') {
              cleanedGates[normalizePairKey(k)] = v;
            }
          }
          setServerGateEvaluationByPair(cleanedGates);
        }
        const gateEval = statusObj?.lastGateEvaluation || data?.lastGateEvaluation;
        if (gateEval && typeof gateEval === 'object') {
          setRawServerGateEvaluation(gateEval);
          if (gateEval.symbol) {
            const symKey = normalizePairKey(gateEval.symbol);
            setServerGateEvaluationByPair((prev) => ({
              ...prev,
              [symKey]: gateEval,
            }));
          }
        }
        if (statusObj?.lastExecution && typeof statusObj.lastExecution === 'object') {
          setServerLastExecution(statusObj.lastExecution);
        }
        if (Array.isArray(statusObj?.recentAuditLogs)) {
          setServerAutoAuditLogs(filterAuditLogsByMode(statusObj.recentAuditLogs, pollMode));
        }
        if (statusObj?.tradingMode === 'LIVE' || statusObj?.tradingMode === 'PAPER') {
          setServerTradingMode(statusObj.tradingMode);
        }
        if (statusObj && 'profitLadderState' in statusObj) {
          setServerProfitLadderState(statusObj.profitLadderState ?? null);
        }
      } catch {}
    };

    void pollServerHeartbeat();
    const hbTimer = setInterval(() => {
      void pollServerHeartbeat();
    }, 10_000);
    const onVisibilityRefresh = () => {
      if (typeof document === 'undefined' || document.visibilityState === 'visible') {
        void pollServerHeartbeat();
      }
    };
    document.addEventListener('visibilitychange', onVisibilityRefresh);
    window.addEventListener('focus', onVisibilityRefresh);

    const handleSyncHeartbeat = (evt: Event) => {
      const detail = (evt as CustomEvent)?.detail;
      if (!detail || typeof detail !== 'object') return;
      const tick = Number(detail.lastEngineTickAt || 0);
      if (tick > 0) setLastEngineTickAt(tick);
      if (typeof detail.headlessEngineActive === 'boolean') {
        setHeadlessEngineActive(detail.headlessEngineActive);
      }
      if (Array.isArray(detail.armedPairs)) {
        if (!detail.tradingMode || String(detail.tradingMode).toUpperCase() === executionModeRef.current) {
          setServerEngineArmedPairs(detail.armedPairs);
        }
      }
    };
    window.addEventListener('delta:server-engine-heartbeat', handleSyncHeartbeat as EventListener);

    // Real-time deduplicated English Voice Notification engine listening to /api/delta/sync snapshots & audit logs
    const baselineSeededByMode: Record<'PAPER' | 'LIVE', boolean> = { PAPER: false, LIVE: false };
    const seenOpenPosKeysByMode: Record<'PAPER' | 'LIVE', Set<string>> = {
      PAPER: new Set<string>(),
      LIVE: new Set<string>(),
    };

    const handleVoiceSyncSnapshot = (evt: Event) => {
      const detail = (evt as CustomEvent)?.detail;
      if (!detail || typeof detail !== 'object') return;
      const modeForSnapshot: 'PAPER' | 'LIVE' = executionModeRef.current === 'LIVE' ? 'LIVE' : 'PAPER';
      const incomingPositions: any[] = Array.isArray(detail.positions) ? detail.positions : [];
      const incomingFills: any[] = Array.isArray(detail.tradeHistory) ? detail.tradeHistory : [];
      const incomingLogs: any[] = Array.isArray(detail.logs) ? detail.logs : [];
      const seenOpenPosKeys = seenOpenPosKeysByMode[modeForSnapshot];

      const activeOpenSymbols = new Set<string>();
      const currentPosEntries: Array<{ key: string; sym: string; side: 'LONG' | 'SHORT'; qty: number; entryPrice: number }> = [];
      for (const p of incomingPositions) {
        const rawSym = String(p?.rawSymbol || p?.product_symbol || p?.symbol || '').toUpperCase();
        if (!rawSym || rawSym.startsWith('C-') || rawSym.startsWith('P-')) continue;
        const sym = normalizePairKey(rawSym);
        const side: 'LONG' | 'SHORT' = String(p?.side || '').toUpperCase() === 'SHORT' ? 'SHORT' : 'LONG';
        const entryPrice = Number(p?.entryPrice || p?.entry_price || 0);
        const qty = Math.max(1, Math.round(Math.abs(Number(p?.contracts || p?.size || 1))));
        const stablePosId = String(p?.positionId || p?.id || p?.orderId || `${Math.round(entryPrice)}`);
        const key = buildVoiceAlertDedupeKey({
          mode: modeForSnapshot,
          symbol: sym,
          alertType: 'POS_OPEN',
          direction: side,
          orderId: stablePosId,
        });
        activeOpenSymbols.add(sym);
        currentPosEntries.push({ key, sym, side, qty, entryPrice });
      }

      // First snapshot on mount: seed all existing historical IDs so page refreshes NEVER replay old trades
      if (!baselineSeededByMode[modeForSnapshot]) {
        baselineSeededByMode[modeForSnapshot] = true;
        const seedIds: string[] = [];
        for (const pe of currentPosEntries) {
          seenOpenPosKeys.add(pe.key);
          seedIds.push(pe.key);
        }
        for (const f of incomingFills) {
          const fid = String(f?.fillId || f?.orderId || f?.id || '').trim();
          if (fid) {
            const sym = normalizePairKey(String(f?.symbol || 'BTCUSD'));
            seedIds.push(
              buildVoiceAlertDedupeKey({
                mode: modeForSnapshot,
                symbol: sym,
                alertType: 'FILL',
                orderId: fid,
              })
            );
          }
        }
        for (const l of incomingLogs) {
          const lid = String(l?.id || '').trim();
          if (lid) {
            const sym = normalizePairKey(String(l?.symbol || 'BTCUSD'));
            seedIds.push(
              buildVoiceAlertDedupeKey({
                mode: modeForSnapshot,
                symbol: sym,
                alertType: 'LOG',
                eventId: lid,
              })
            );
          }
        }
        seedAnnouncedVoiceEvents(seedIds, modeForSnapshot);
        return;
      }

      // 1. Detect newly opened positions (manual or 24/7 headless Auto-Pilot)
      for (const pe of currentPosEntries) {
        if (!seenOpenPosKeys.has(pe.key)) {
          seenOpenPosKeys.add(pe.key);
          if (!hasAnnouncedVoiceEvent(pe.key, modeForSnapshot)) {
            announceOrderExecuted({
              eventId: pe.key,
              pair: pe.sym,
              side: pe.side,
              qty: pe.qty,
              price: pe.entryPrice,
              mode: modeForSnapshot,
            });
          }
        }
      }

      // 2. Detect newly arriving headless server audit events (Order Entry, 4-Stage Profit Ladder, Auto-Hedge Shield)
      const recentWindowMs = Date.now() - 10 * 60_000;
      for (const log of incomingLogs.slice(0, 15)) {
        const lid = String(log?.id || '').trim();
        if (!lid) continue;
        const pair = normalizePairKey(String(log?.symbol || 'BTCUSD'));
        const eventId = buildVoiceAlertDedupeKey({
          mode: modeForSnapshot,
          symbol: pair,
          alertType: 'LOG',
          eventId: lid,
        });
        if (hasAnnouncedVoiceEvent(eventId, modeForSnapshot)) continue;
        const ts = Number(log?.timestamp || 0);
        if (ts > 0 && ts < recentWindowMs) {
          seedAnnouncedVoiceEvents([eventId], modeForSnapshot);
          continue;
        }
        const logType = String(log?.type || '').toUpperCase();
        const logCat = String(log?.category || '').toUpperCase();
        const titleUpper = String(log?.title || '').toUpperCase();

        if (logType === 'TRADE_ENTRY' || titleUpper.includes('AUTO-PILOT ENTRY')) {
          const entryPrice = Number(log?.price || log?.entryPrice || 0);
          const qty = Math.max(1, Math.round(Math.abs(Number(log?.contracts || log?.size || 1))));
          const side = String(log?.side || 'LONG').toUpperCase() === 'SHORT' ? 'SHORT' : 'LONG';
          const stableOrderId = String(log?.positionId || log?.orderId || `${Math.round(entryPrice)}`);
          const posKey = buildVoiceAlertDedupeKey({
            mode: modeForSnapshot,
            symbol: pair,
            alertType: 'POS_OPEN',
            direction: side,
            orderId: stableOrderId,
          });
          if (!hasAnnouncedVoiceEvent(posKey, modeForSnapshot)) {
            seenOpenPosKeys.add(posKey);
            seedAnnouncedVoiceEvents([posKey], modeForSnapshot);
            announceOrderExecuted({ eventId, pair, side, qty, price: entryPrice, mode: modeForSnapshot });
          } else {
            seedAnnouncedVoiceEvents([eventId], modeForSnapshot);
          }
        } else if (
          logType === 'OPTIONS_DELTA_ROLL' ||
          titleUpper.includes('0.50 DELTA ROLL') ||
          titleUpper.includes('DELTA ROLL EXECUTED')
        ) {
          announceOptionsDeltaRoll({ eventId, pair, mode: modeForSnapshot });
        } else if (
          logType === 'SL_RATCHET' ||
          logCat === 'PROFIT_LADDER' ||
          logType === 'AUTO_HEDGE' ||
          titleUpper.includes('LADDER') ||
          titleUpper.includes('AUTO-HEDGE')
        ) {
          const newSl = Number(log?.newStopLoss || log?.stopLoss || 0);
          const stageNum = Number(log?.stage || 0);
          const stepLabel = titleUpper.includes('AUTO-HEDGE') || logType === 'AUTO_HEDGE'
            ? 'Auto-Hedge 50% Shield'
            : stageNum >= 4 || titleUpper.includes('RUNNER')
            ? 'RUNNER'
            : stageNum >= 0 && stageNum <= 3 && log?.stage !== undefined
            ? `STEP 0${stageNum + 1}`
            : titleUpper.includes('STEP 04') || titleUpper.includes('STEP 4')
            ? 'STEP 04'
            : titleUpper.includes('STEP 03') || titleUpper.includes('STEP 3')
            ? 'STEP 03'
            : titleUpper.includes('STEP 02') || titleUpper.includes('STEP 2')
            ? 'STEP 02'
            : 'STEP 01';
          if (newSl > 0) {
            announceLadderStageUpdate({ eventId, pair, stepLabel, newStopLoss: newSl, mode: modeForSnapshot });
          } else {
            seedAnnouncedVoiceEvents([eventId], modeForSnapshot);
          }
        } else {
          seedAnnouncedVoiceEvents([eventId], modeForSnapshot);
        }
      }

      // 3. Detect newly arriving closing fills (Stop-Loss Hit, Partial Profit Booked, Full Profit Booked)
      for (const fill of incomingFills.slice(0, 15)) {
        const fid = String(fill?.fillId || fill?.orderId || fill?.id || '').trim();
        if (!fid) continue;
        const pair = normalizePairKey(String(fill?.symbol || 'BTCUSD'));
        const eventId = buildVoiceAlertDedupeKey({
          mode: modeForSnapshot,
          symbol: pair,
          alertType: 'FILL',
          orderId: fid,
        });
        if (hasAnnouncedVoiceEvent(eventId, modeForSnapshot)) continue;
        const closedMs = Number(fill?.closedAt || 0);
        if (closedMs > 0 && closedMs < recentWindowMs) {
          seedAnnouncedVoiceEvents([eventId], modeForSnapshot);
          continue;
        }
        const entryPx = Number(fill?.entryPrice || 0);
        const exitPx = Number(fill?.exitPrice || 0);
        const rawPnl = Number(fill?.realisedPnl || 0);
        const feeUsd = Math.abs(Number(fill?.commission || 0));
        const netPnl = fill?.source === 'DELTA_FILL' && feeUsd > 0 ? rawPnl - feeUsd : rawPnl;
        const isOpeningFill =
          Math.abs(rawPnl) < 1e-6 &&
          (entryPx <= 0 || exitPx <= 0 || Math.abs(entryPx - exitPx) < 1e-6);

        if (isOpeningFill) {
          seedAnnouncedVoiceEvents([eventId], modeForSnapshot);
          continue;
        }

        const reasonUpper = String(fill?.reason || '').toUpperCase();
        if (netPnl < -0.05) {
          announceStopLossHit({ eventId, pair, lossUsd: Math.abs(netPnl), mode: modeForSnapshot });
        } else if (netPnl > 0.05) {
          const isPartial =
            activeOpenSymbols.has(pair) ||
            reasonUpper.includes('PARTIAL') ||
            reasonUpper.includes('TP1') ||
            reasonUpper.includes('TP2') ||
            reasonUpper.includes('STEP 01') ||
            reasonUpper.includes('STEP 02');
          if (isPartial) {
            const stage = reasonUpper.includes('TP3') || reasonUpper.includes('STEP 03')
              ? 'TP3'
              : reasonUpper.includes('TP2') || reasonUpper.includes('STEP 02')
              ? 'TP2'
              : reasonUpper.includes('TP1') || reasonUpper.includes('STEP 01')
              ? 'TP1'
              : 'partial target';
            announcePartialProfitBooked({ eventId, pair, stage, profitUsd: netPnl, mode: modeForSnapshot });
          } else {
            announceProfitBooked({ eventId, pair, profitUsd: netPnl, mode: modeForSnapshot });
          }
        } else {
          seedAnnouncedVoiceEvents([eventId], modeForSnapshot);
        }
      }
    };

    window.addEventListener('delta:sync-voice-snapshot', handleVoiceSyncSnapshot as EventListener);

    return () => {
      mounted = false;
      clearInterval(hbTimer);
      document.removeEventListener('visibilitychange', onVisibilityRefresh);
      window.removeEventListener('focus', onVisibilityRefresh);
      window.removeEventListener('delta:server-engine-heartbeat', handleSyncHeartbeat as EventListener);
      window.removeEventListener('delta:sync-voice-snapshot', handleVoiceSyncSnapshot as EventListener);
    };
  }, [executionMode]);

  const toggleAutoPilotForPair = useCallback(async (pair: string, armed: boolean): Promise<boolean> => {
    const targetMode: 'PAPER' | 'LIVE' = executionMode;
    const cleanPair = normalizePairKey(pair);
    const nextArmed = Boolean(armed);
    // Pause background state-poll overwrites for this mode ONLY for 3 seconds while POST settles
    lastAutoPilotToggleTsRef.current[targetMode] = Date.now();
    setAutoPilotArmBlockReason(null);

    setAutoPilotBySymbol((prev) => {
      const currentModeMap = prev[targetMode] || { ...DEFAULT_SNIPER_AUTO_PAIRS };
      const nextMap: Record<string, boolean> = { ...DEFAULT_SNIPER_AUTO_PAIRS, ...currentModeMap };
      nextMap[cleanPair] = nextArmed;
      const saved = writeSniperAutoPairs(targetMode, nextMap);
      if (executionModeRef.current === targetMode) {
        setServerEngineArmedPairs(
          Object.entries(saved)
            .filter(([, isOn]) => isOn === true)
            .map(([p]) => normalizePairKey(p))
        );
      }
      return {
        ...prev,
        [targetMode]: saved,
      };
    });

    try {
      const res = await authFetch('/api/auto-engine/state', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
        body: JSON.stringify({
          pair: cleanPair,
          armed: nextArmed,
          autoPilotArmed: nextArmed,
          preserveOtherPairs: true,
          tradingMode: targetMode,
        }),
      });
      const data = await res.json().catch(() => ({}));
      lastAutoPilotToggleTsRef.current[targetMode] = Date.now();

      const serverModeMapRaw =
        targetMode === 'PAPER'
          ? data?.sniperAutoPairs_paper ?? data?.autoPilotBySymbol?.PAPER ?? data?.autoPilotByPair
          : data?.sniperAutoPairs_live ?? data?.autoPilotBySymbol?.LIVE ?? data?.autoPilotByPair;

      if (res.ok && data?.success && serverModeMapRaw && typeof serverModeMapRaw === 'object') {
        const serverMap = writeSniperAutoPairs(targetMode, serverModeMapRaw);
        setAutoPilotBySymbol((prev) => ({ ...prev, [targetMode]: serverMap }));
        if (executionModeRef.current === targetMode) {
          setServerEngineArmedPairs(
            Object.entries(serverMap)
              .filter(([, isOn]) => isOn === true)
              .map(([p]) => normalizePairKey(p))
          );
        }
        if (nextArmed && targetMode === 'LIVE' && executionModeRef.current === 'LIVE') {
          // Immediately clear any residual Live killSwitch / stopout latch so UI never reverts
          setIsKillSwitchActiveState(false);
          setCircuitBreakerTrippedState(false);
          setCircuitBreakerReasonState(null);
          setConsecutiveLossesState(0);
          setManualHardLockState(false);
        }
        if (nextArmed && executionModeRef.current === targetMode) {
          const next5mTs = Math.ceil((Date.now() + 1000) / 300_000) * 300_000;
          const dIst = new Date(next5mTs + 19_800_000);
          const nextIst = `${String(dIst.getUTCHours()).padStart(2, '0')}:${String(dIst.getUTCMinutes()).padStart(2, '0')} IST`;
          setServerAutoDiagnostic({
            state: 'READY',
            label: `READY: Fires on ${nextIst} close`,
            reason: `[${targetMode}] Auto-Pilot armed for ${cleanPair}.`,
            symbol: cleanPair,
            updatedAt: Date.now(),
          });
        }
        if (targetMode === 'LIVE' && data.engineState && typeof data.engineState === 'object') {
          const es = data.engineState;
          setEngineRearmState({
            autoPilotArmed: Boolean(es.autoPilotArmed),
            disarmReason: es.disarmReason || null,
            consecutiveStopouts: Number(es.consecutiveStopouts || 0),
            autoRearm1hEnabled: typeof es.autoRearm1hEnabled === 'boolean' ? es.autoRearm1hEnabled : true,
            nextRearmUtcMs: es.nextRearmUtcMs || null,
            nextRearmUtcLabel: es.nextRearmUtcLabel || null,
            nextRearmIstLabel: es.nextRearmIstLabel || null,
            badgeLabel: null,
            isWaitingFor1HClose: false,
            recoveryRiskCapActive: Boolean(es.recoveryRiskCapActive),
            recoveryMaxRiskPct: Number(es.recoveryMaxRiskPct || 0.5),
            dailyLossPct: Number(es.dailyLossPct || 0),
          });
        }
        return true;
      }

      // Hard rule blocked arming — display exact reason next to the button & revert ONLY targetMode cleanly
      const blockReason = String(
        data?.blockReason || data?.error || 'Auto-Pilot arming blocked by a hard risk rule.'
      );
      if (executionModeRef.current === targetMode) {
        setAutoPilotArmBlockReason(blockReason);
      }

      if (serverModeMapRaw && typeof serverModeMapRaw === 'object') {
        const reverted = writeSniperAutoPairs(targetMode, serverModeMapRaw);
        setAutoPilotBySymbol((prev) => ({ ...prev, [targetMode]: reverted }));
      } else {
        const fallbackRes = await authFetch(`/api/auto-engine/state?mode=${targetMode}`, { cache: 'no-store' }).catch(() => null);
        const fallbackJson = fallbackRes ? await fallbackRes.json().catch(() => null) : null;
        const fbRaw =
          targetMode === 'PAPER'
            ? fallbackJson?.sniperAutoPairs_paper ?? fallbackJson?.autoPilotByPair
            : fallbackJson?.sniperAutoPairs_live ?? fallbackJson?.autoPilotByPair;
        if (fallbackJson?.success && fbRaw && typeof fbRaw === 'object') {
          const reverted = writeSniperAutoPairs(targetMode, fbRaw);
          setAutoPilotBySymbol((prev) => ({ ...prev, [targetMode]: reverted }));
        }
      }
      return false;
    } catch (err: any) {
      console.warn('[GlobalTradingContext] Failed to sync autopilot toggle to server:', err);
      if (executionModeRef.current === targetMode) {
        setAutoPilotArmBlockReason(`Network error arming Auto-Pilot: ${err?.message || 'retry shortly'}`);
      }
      return false;
    }
  }, [executionMode]);

  const setAutoRearm1hEnabled = useCallback(async (enabled: boolean): Promise<boolean> => {
    const nextVal = Boolean(enabled);
    lastAutoRearm1hUpdateTsRef.current = Date.now();
    setAutoRearm1hEnabledState(nextVal);
    if (typeof window !== 'undefined') {
      try {
        localStorage.setItem('deltaai_auto_rearm_1h_enabled', String(nextVal));
      } catch {}
    }
    try {
      const [resEngine] = await Promise.all([
        authFetch('/api/auto-engine/state', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
          body: JSON.stringify({ autoRearm1hEnabled: nextVal }),
        }),
        authFetch('/api/settings', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
          body: JSON.stringify({ autoRearm1hEnabled: nextVal, clientLabel: 'auto-rearm-1h-toggle' }),
        }).catch(() => null),
      ]);
      const data = await resEngine.json().catch(() => ({}));
      lastAutoRearm1hUpdateTsRef.current = Date.now();
      if (resEngine.ok && data?.success) {
        if (typeof data.autoRearm1hEnabled === 'boolean') {
          setAutoRearm1hEnabledState(data.autoRearm1hEnabled);
        }
        if (data.engineState) {
          setEngineRearmState((prev) => ({
            autoPilotArmed: Boolean(data.engineState.autoPilotArmed),
            disarmReason: data.engineState.disarmReason || null,
            consecutiveStopouts: Number(data.engineState.consecutiveStopouts || 0),
            autoRearm1hEnabled: nextVal,
            nextRearmUtcMs: nextVal ? data.engineState.nextRearmUtcMs || null : null,
            nextRearmUtcLabel: nextVal ? data.engineState.nextRearmUtcLabel || null : null,
            nextRearmIstLabel: nextVal ? data.engineState.nextRearmIstLabel || null : null,
            badgeLabel: nextVal ? prev?.badgeLabel || null : null,
            isWaitingFor1HClose: nextVal ? Boolean(prev?.isWaitingFor1HClose) : false,
            recoveryRiskCapActive: Boolean(data.engineState.recoveryRiskCapActive),
            recoveryMaxRiskPct: Number(data.engineState.recoveryMaxRiskPct || 0.5),
            dailyLossPct: Number(data.engineState.dailyLossPct || 0),
          }));
        }
        return true;
      }
      return false;
    } catch (err) {
      console.warn('[GlobalTradingContext] Failed to sync autoRearm1hEnabled to server:', err);
      return false;
    }
  }, []);

  const setAutoHedgeTriggerR = useCallback(async (triggerR: number): Promise<boolean> => {
    const clamped = clampAutoHedgeTriggerR(triggerR);
    lastHedgeTriggerUpdateTsRef.current = Date.now();
    setAutoHedgeTriggerRState(clamped);
    if (typeof window !== 'undefined') {
      try {
        localStorage.setItem('deltaai_auto_hedge_trigger_r', String(clamped));
      } catch {}
    }
    try {
      const res = await authFetch('/api/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
        body: JSON.stringify({ autoHedgeTriggerR: clamped, clientLabel: 'auto-hedge-threshold' }),
      });
      const data = await res.json();
      if (res.ok && data?.success && data?.settings?.autoHedgeTriggerR !== undefined) {
        const confirmed = clampAutoHedgeTriggerR(data.settings.autoHedgeTriggerR);
        setAutoHedgeTriggerRState(confirmed);
        try {
          localStorage.setItem('deltaai_auto_hedge_trigger_r', String(confirmed));
        } catch {}
      }
      return res.ok;
    } catch (err) {
      console.warn('[GlobalTradingContext] Failed to sync autoHedgeTriggerR to server:', err);
      return false;
    }
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleEnforcedHedgeTrigger = (ev: Event) => {
      const detail = (ev as CustomEvent<{ triggerR?: number }>)?.detail;
      if (typeof detail?.triggerR === 'number' && Number.isFinite(detail.triggerR)) {
        const confirmed = clampAutoHedgeTriggerR(detail.triggerR);
        setAutoHedgeTriggerRState(confirmed);
        try {
          localStorage.setItem('deltaai_auto_hedge_trigger_r', String(confirmed));
        } catch {}
      }
    };
    window.addEventListener('delta:auto-hedge-trigger-enforced', handleEnforcedHedgeTrigger);
    return () => window.removeEventListener('delta:auto-hedge-trigger-enforced', handleEnforcedHedgeTrigger);
  }, []);

  const setTrailingStopOffsetPct = useCallback(async (offsetPct: number): Promise<boolean> => {
    const clamped = clampTrailingStopOffsetPct(offsetPct);
    lastTrailingOffsetUpdateTsRef.current = Date.now();
    setTrailingStopOffsetPctState(clamped);
    if (typeof window !== 'undefined') {
      try {
        localStorage.setItem('deltaai_trailing_stop_offset_pct', String(clamped));
        const curLadder = loadLadderManagementConfig();
        if (Math.abs((curLadder.trailingStopOffsetPct || 0) - clamped) > 1e-4) {
          saveLadderManagementConfig({ ...curLadder, trailingStopOffsetPct: clamped });
        }
      } catch {}
    }
    try {
      const res = await authFetch('/api/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
        body: JSON.stringify({ trailingStopOffsetPct: clamped, clientLabel: 'trailing-stop-offset-pct' }),
      });
      const data = await res.json();
      if (res.ok && data?.success && data?.settings?.trailingStopOffsetPct !== undefined) {
        const confirmed = clampTrailingStopOffsetPct(data.settings.trailingStopOffsetPct);
        setTrailingStopOffsetPctState(confirmed);
        try {
          localStorage.setItem('deltaai_trailing_stop_offset_pct', String(confirmed));
        } catch {}
      }
      return res.ok;
    } catch (err) {
      console.warn('[GlobalTradingContext] Failed to sync trailingStopOffsetPct to server:', err);
      return false;
    }
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleLadderConfigUpdate = (ev: Event) => {
      const detail = (ev as CustomEvent<{ trailingStopOffsetPct?: number }>)?.detail;
      if (detail && typeof detail.trailingStopOffsetPct === 'number') {
        const clamped = clampTrailingStopOffsetPct(detail.trailingStopOffsetPct);
        setTrailingStopOffsetPctState((prev) => {
          if (Math.abs(prev - clamped) < 1e-4) return prev;
          lastTrailingOffsetUpdateTsRef.current = Date.now();
          try {
            localStorage.setItem('deltaai_trailing_stop_offset_pct', String(clamped));
          } catch {}
          void authFetch('/api/settings', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
            body: JSON.stringify({ trailingStopOffsetPct: clamped, clientLabel: 'ladder-config-sync' }),
          }).catch(() => {});
          return clamped;
        });
      }
    };
    window.addEventListener('delta:ladder-config-updated', handleLadderConfigUpdate);
    return () => window.removeEventListener('delta:ladder-config-updated', handleLadderConfigUpdate);
  }, []);

  const setNewsMacroBlackoutGuard = useCallback(async (enabled: boolean): Promise<boolean> => {
    const nextVal = Boolean(enabled);
    lastBlackoutGuardUpdateTsRef.current = Date.now();
    setNewsMacroBlackoutGuardState(nextVal);
    if (typeof window !== 'undefined') {
      try {
        localStorage.setItem('deltaai_news_macro_blackout_guard', String(nextVal));
      } catch {}
    }
    try {
      const res = await authFetch('/api/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
        body: JSON.stringify({ newsMacroBlackoutGuard: nextVal, clientLabel: 'macro-blackout-guard' }),
      });
      const data = await res.json();
      if (res.ok && data?.success && data?.settings?.newsMacroBlackoutGuard !== undefined) {
        const confirmed = Boolean(data.settings.newsMacroBlackoutGuard);
        setNewsMacroBlackoutGuardState(confirmed);
        try {
          localStorage.setItem('deltaai_news_macro_blackout_guard', String(confirmed));
        } catch {}
      }
      return res.ok;
    } catch (err) {
      console.warn('[GlobalTradingContext] Failed to sync newsMacroBlackoutGuard to server:', err);
      return false;
    }
  }, []);

  const setEntryOrderType = useCallback(async (mode: 'maker_limit' | 'market_immediate'): Promise<boolean> => {
    const normalized: 'maker_limit' | 'market_immediate' =
      mode === 'market_immediate' ? 'market_immediate' : 'maker_limit';
    lastEntryOrderTypeUpdateTsRef.current = Date.now();
    setEntryOrderTypeState(normalized);
    if (typeof window !== 'undefined') {
      try {
        localStorage.setItem('deltaai_entry_order_type', normalized);
      } catch {}
    }
    try {
      const res = await authFetch('/api/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
        body: JSON.stringify({ entryOrderType: normalized, clientLabel: 'entry-order-type-toggle' }),
      });
      const data = await res.json();
      if (res.ok && data?.success && data?.settings?.entryOrderType) {
        const confirmed: 'maker_limit' | 'market_immediate' =
          data.settings.entryOrderType === 'market_immediate' ? 'market_immediate' : 'maker_limit';
        setEntryOrderTypeState(confirmed);
        try {
          localStorage.setItem('deltaai_entry_order_type', confirmed);
        } catch {}
      }
      return res.ok;
    } catch (err) {
      console.warn('[GlobalTradingContext] Failed to sync entryOrderType to server:', err);
      return false;
    }
  }, []);

  const setOptionsAutoRollArmed = useCallback(async (armed: boolean): Promise<boolean> => {
    const nextVal = Boolean(armed);
    lastOptionsAutoRollUpdateTsRef.current = Date.now();
    setOptionsAutoRollArmedState(nextVal);
    if (typeof window !== 'undefined') {
      try {
        localStorage.setItem('deltaai_options_auto_roll_armed', String(nextVal));
      } catch {}
    }
    try {
      const res = await authFetch('/api/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
        body: JSON.stringify({
          optionsAutoRollArmed: nextVal,
          clientLabel: 'options-auto-roll-toggle',
        }),
      });
      const data = await res.json();
      if (res.ok && data?.success && typeof data?.settings?.optionsAutoRollArmed === 'boolean') {
        setOptionsAutoRollArmedState(data.settings.optionsAutoRollArmed);
      }
      return res.ok;
    } catch (err) {
      console.warn('[GlobalTradingContext] Failed to sync optionsAutoRollArmed:', err);
      return false;
    }
  }, []);

  const setAutoThetaOptionsEnabled = useCallback(async (enabled: boolean): Promise<boolean> => {
    const nextVal = Boolean(enabled);
    lastOptionsAutoRollUpdateTsRef.current = Date.now();
    setAutoThetaOptionsEnabledState(nextVal);
    if (typeof window !== 'undefined') {
      try {
        localStorage.setItem('deltaai_auto_theta_options_enabled', String(nextVal));
      } catch {}
    }
    try {
      const res = await authFetch('/api/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
        body: JSON.stringify({
          autoThetaOptionsEnabled: nextVal,
          clientLabel: 'options-auto-theta-toggle',
        }),
      });
      const data = await res.json();
      if (res.ok && data?.success && typeof data?.settings?.autoThetaOptionsEnabled === 'boolean') {
        setAutoThetaOptionsEnabledState(data.settings.autoThetaOptionsEnabled);
      }
      return res.ok;
    } catch (err) {
      console.warn('[GlobalTradingContext] Failed to sync autoThetaOptionsEnabled:', err);
      return false;
    }
  }, []);

  const setOptionsDeltaRollThreshold = useCallback(async (threshold: number): Promise<boolean> => {
    const clamped = +Math.max(0.25, Math.min(0.85, Number(threshold) || 0.5)).toFixed(2);
    lastOptionsAutoRollUpdateTsRef.current = Date.now();
    setOptionsDeltaRollThresholdState(clamped);
    if (typeof window !== 'undefined') {
      try {
        localStorage.setItem('deltaai_options_delta_roll_threshold', String(clamped));
      } catch {}
    }
    try {
      const res = await authFetch('/api/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
        body: JSON.stringify({
          optionsDeltaRollThreshold: clamped,
          clientLabel: 'options-delta-roll-threshold',
        }),
      });
      return res.ok;
    } catch (err) {
      console.warn('[GlobalTradingContext] Failed to sync optionsDeltaRollThreshold:', err);
      return false;
    }
  }, []);

  const setOptionsProfitTargetPct = useCallback(async (pct: number): Promise<boolean> => {
    const clamped = Math.round(Math.max(10, Math.min(100, Number(pct) || 50)));
    lastOptionsAutoRollUpdateTsRef.current = Date.now();
    setOptionsProfitTargetPctState(clamped);
    if (typeof window !== 'undefined') {
      try {
        localStorage.setItem('deltaai_options_profit_target_pct', String(clamped));
      } catch {}
    }
    try {
      const res = await authFetch('/api/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
        body: JSON.stringify({
          optionsProfitTargetPct: clamped,
          clientLabel: 'options-profit-target-pct',
        }),
      });
      return res.ok;
    } catch (err) {
      console.warn('[GlobalTradingContext] Failed to sync optionsProfitTargetPct:', err);
      return false;
    }
  }, []);

  const getStoredKillMode = (): 'PAPER' | 'LIVE' => {
    if (typeof window === 'undefined') return 'PAPER';
    return window.localStorage.getItem('deltaai_trading_mode') === 'LIVE' ? 'LIVE' : 'PAPER';
  };

  const [isKillSwitchActive, setIsKillSwitchActiveState] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    try {
      const m = getStoredKillMode();
      const curSession = getCurrentSessionDate();
      const savedSession = localStorage.getItem(`killSwitchSessionDate_${m.toLowerCase()}`);
      const isManual = localStorage.getItem(`manualHardLock_${m.toLowerCase()}`) === 'true';
      if (savedSession && savedSession !== curSession && !isManual) {
        localStorage.setItem(`killSwitch_${m.toLowerCase()}`, 'false');
        localStorage.setItem(`circuitBreaker_${m.toLowerCase()}`, 'false');
        localStorage.setItem(`consecutiveLosses_${m.toLowerCase()}`, '0');
        localStorage.setItem(`killSwitchSessionDate_${m.toLowerCase()}`, curSession);
        return false;
      }
      return localStorage.getItem(`killSwitch_${m.toLowerCase()}`) === 'true';
    } catch {
      return false;
    }
  });

  const [circuitBreakerTripped, setCircuitBreakerTrippedState] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    try {
      const m = getStoredKillMode();
      const curSession = getCurrentSessionDate();
      const savedSession = localStorage.getItem(`killSwitchSessionDate_${m.toLowerCase()}`);
      const isManual = localStorage.getItem(`manualHardLock_${m.toLowerCase()}`) === 'true';
      if (savedSession && savedSession !== curSession && !isManual) return false;
      return localStorage.getItem(`circuitBreaker_${m.toLowerCase()}`) === 'true';
    } catch {
      return false;
    }
  });

  const [circuitBreakerReason, setCircuitBreakerReasonState] = useState<string | null>(() => {
    if (typeof window === 'undefined') return null;
    try {
      const m = getStoredKillMode();
      return localStorage.getItem(`circuitBreakerReason_${m.toLowerCase()}`);
    } catch {
      return null;
    }
  });

  const [consecutiveLosses, setConsecutiveLossesState] = useState<number>(() => {
    if (typeof window === 'undefined') return 0;
    try {
      const m = getStoredKillMode();
      const curSession = getCurrentSessionDate();
      const savedSession = localStorage.getItem(`killSwitchSessionDate_${m.toLowerCase()}`);
      const isManual = localStorage.getItem(`manualHardLock_${m.toLowerCase()}`) === 'true';
      if (savedSession && savedSession !== curSession && !isManual) return 0;
      return Number(localStorage.getItem(`consecutiveLosses_${m.toLowerCase()}`) || 0);
    } catch {
      return 0;
    }
  });

  const [manualHardLock, setManualHardLockState] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    try {
      const m = getStoredKillMode();
      return localStorage.getItem(`manualHardLock_${m.toLowerCase()}`) === 'true';
    } catch {
      return false;
    }
  });

  const [killSwitchSessionDate, setKillSwitchSessionDateState] = useState<string>(() => {
    if (typeof window === 'undefined') return getCurrentSessionDate();
    try {
      const m = getStoredKillMode();
      return localStorage.getItem(`killSwitchSessionDate_${m.toLowerCase()}`) || getCurrentSessionDate();
    } catch {
      return getCurrentSessionDate();
    }
  });

  // Immediately swap Kill Switch & Circuit Breaker state when executionMode switches (Paper <-> Live)
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const suf = executionMode === 'LIVE' ? 'live' : 'paper';
    const curSession = getCurrentSessionDate();
    const readForMode = () => {
      try {
        const savedSession = localStorage.getItem(`killSwitchSessionDate_${suf}`);
        const isManual = localStorage.getItem(`manualHardLock_${suf}`) === 'true';
        if (savedSession && savedSession !== curSession && !isManual) {
          localStorage.setItem(`killSwitch_${suf}`, 'false');
          localStorage.setItem(`circuitBreaker_${suf}`, 'false');
          localStorage.removeItem(`circuitBreakerReason_${suf}`);
          localStorage.setItem(`consecutiveLosses_${suf}`, '0');
          localStorage.setItem(`manualHardLock_${suf}`, 'false');
          localStorage.setItem(`killSwitchSessionDate_${suf}`, curSession);
          setIsKillSwitchActiveState(false);
          setCircuitBreakerTrippedState(false);
          setCircuitBreakerReasonState(null);
          setConsecutiveLossesState(0);
          setManualHardLockState(false);
          setKillSwitchSessionDateState(curSession);
          return;
        }
        setIsKillSwitchActiveState(localStorage.getItem(`killSwitch_${suf}`) === 'true');
        setCircuitBreakerTrippedState(localStorage.getItem(`circuitBreaker_${suf}`) === 'true');
        setCircuitBreakerReasonState(localStorage.getItem(`circuitBreakerReason_${suf}`));
        setConsecutiveLossesState(Number(localStorage.getItem(`consecutiveLosses_${suf}`) || 0));
        setManualHardLockState(isManual);
        setKillSwitchSessionDateState(savedSession || curSession);
      } catch {}
    };
    readForMode();
    const handlePaperReset = () => {
      if (executionMode === 'PAPER') {
        setIsKillSwitchActiveState(false);
        setCircuitBreakerTrippedState(false);
        setCircuitBreakerReasonState(null);
        setConsecutiveLossesState(0);
        setManualHardLockState(false);
        setKillSwitchSessionDateState(curSession);
        const clearedPaper = writeSniperAutoPairs('PAPER', { ...DEFAULT_SNIPER_AUTO_PAIRS });
        setAutoPilotBySymbol((prev) => ({ ...prev, PAPER: clearedPaper }));
        setServerEngineArmedPairs([]);
      }
    };
    window.addEventListener(PAPER_DATA_RESET_EVENT, handlePaperReset);
    return () => window.removeEventListener(PAPER_DATA_RESET_EVENT, handlePaperReset);
  }, [executionMode]);

  const [normalisationInfo, setNormalisationInfo] = useState<{ label: string; nextTs: number }>(() =>
    computeNormalisationCountdown()
  );

  const [confirmedStopLoss, setConfirmedStopLoss] = useState<number | null>(null);
  const [confirmedStopLossBySymbol, setConfirmedStopLossBySymbol] = useState<Record<string, number>>({});
  const [activeStopLoss, setActiveStopLoss] = useState<number | null>(null);
  const [ratchetStage, setRatchetStage] = useState<RatchetStage>('INITIAL');
  const [lastExchangeSlSync, setLastExchangeSlSync] = useState<ExchangeSlSyncRecord | null>(null);
  const [lockedLadderStates, setLockedLadderStates] = useState<Record<string, LockedLadderState>>(() =>
    loadLockedLadderMap()
  );

  const lockedLadderRef = useRef<Record<string, LockedLadderState>>(lockedLadderStates);
  lockedLadderRef.current = lockedLadderStates;

  const confirmedBySymRef = useRef<Record<string, number>>(confirmedStopLossBySymbol);
  confirmedBySymRef.current = confirmedStopLossBySymbol;

  const isModifyingSlRef = useRef(false);
  const lastSyncedByKeyRef = useRef<Record<string, { price: number; time: number }>>({});
  const lastRejectedByKeyRef = useRef<Record<string, { signature: string; time: number }>>({});

  const setActiveSymbol = useCallback((sym: string) => {
    const clean = String(sym || 'BTCUSD').trim().toUpperCase();
    const resolved = clean.endsWith('USD') || clean.endsWith('USDT') ? clean : `${clean}USD`;
    const normNew = normalizeLadderSymbol(resolved);
    setActiveSymbolState(resolved);

    // Immediately re-bind or clear single-symbol SL / ratchet state so previous pair's BTC SL never leaks
    const nextConfirmed = confirmedBySymRef.current[normNew] ?? null;
    setConfirmedStopLoss(nextConfirmed);
    setActiveStopLoss(nextConfirmed);

    const matchingLocked = Object.values(lockedLadderRef.current).find((st) => st.symbol === normNew);
    if (matchingLocked) {
      const nextStage: RatchetStage =
        matchingLocked.highestStepReached >= 3
          ? 'RUNNER_9EMA'
          : matchingLocked.highestStepReached === 2
          ? 'TP2_LOCK'
          : matchingLocked.highestStepReached === 1
          ? 'TP1_BE'
          : 'INITIAL';
      setRatchetStage(nextStage);
    } else {
      setRatchetStage('INITIAL');
    }
  }, []);

  const setActiveStrategy = useCallback((strat: TradingStrategyMode) => {
    setActiveStrategyState(strat);
  }, []);

  const syncExchangeConfirmedStopLoss = useCallback((symbol: string, exchangeStopLoss: number) => {
    if (!symbol || !Number.isFinite(exchangeStopLoss) || exchangeStopLoss <= 0) return;
    const normSym = normalizeLadderSymbol(symbol);
    const rounded = roundToDeltaTickSize(exchangeStopLoss, normSym);
    if (rounded <= 0) return;

    const prevConfirmed = confirmedBySymRef.current[normSym];
    if (prevConfirmed !== undefined && Math.abs(prevConfirmed - rounded) < 1e-6) {
      return;
    }

    const nextConfirmedMap = { ...confirmedBySymRef.current, [normSym]: rounded };
    confirmedBySymRef.current = nextConfirmedMap;
    setConfirmedStopLossBySymbol(nextConfirmedMap);
    // Only bind top-level active/confirmed SL if the synced symbol matches the currently selected pair
    if (normalizeLadderSymbol(activeSymbol) === normSym) {
      setConfirmedStopLoss(rounded);
      setActiveStopLoss(rounded);
    }

    // Keep any locked ladder entry for this symbol reconciled with the exchange-confirmed stop
    // If live exchange SL is NOT strictly beyond entry (LONG: > entry, SHORT: < entry), reset stale step progression to 0
    const currentMap = lockedLadderRef.current;
    let mutatedMap = false;
    const nextMap: Record<string, LockedLadderState> = { ...currentMap };
    for (const [k, st] of Object.entries(currentMap)) {
      if (st.symbol === normSym) {
        const strictlyBeyondEntry =
          st.entryPrice > 0 &&
          (st.side === 'LONG' ? rounded > st.entryPrice : rounded < st.entryPrice);
        const reconciledStep = strictlyBeyondEntry ? st.highestStepReached : 0;
        const reconciledLockedSl = strictlyBeyondEntry ? st.lockedStopLoss : rounded;
        if (
          st.confirmedStopLoss !== rounded ||
          st.highestStepReached !== reconciledStep ||
          st.lockedStopLoss !== reconciledLockedSl
        ) {
          nextMap[k] = {
            ...st,
            confirmedStopLoss: rounded,
            highestStepReached: reconciledStep,
            lockedStopLoss: reconciledLockedSl,
            updatedAt: Date.now(),
          };
          mutatedMap = true;
        }
      }
    }
    if (mutatedMap) {
      lockedLadderRef.current = nextMap;
      persistLockedLadderMap(nextMap);
      setLockedLadderStates(nextMap);
    }
  }, [activeSymbol, confirmedStopLoss]);

  const getConfirmedStopLossForSymbol = useCallback(
    (symbol: string): number | null => {
      if (!symbol) return null;
      const normSym = normalizeLadderSymbol(symbol);
      const direct = confirmedStopLossBySymbol[normSym] ?? confirmedBySymRef.current[normSym];
      if (typeof direct === 'number' && Number.isFinite(direct) && direct > 0) {
        return direct;
      }
      const matches = Object.values(lockedLadderStates).filter(
        (st) => st.symbol === normSym && typeof st.confirmedStopLoss === 'number' && st.confirmedStopLoss > 0
      );
      if (matches.length > 0) {
        matches.sort((a, b) => b.updatedAt - a.updatedAt);
        return matches[0].confirmedStopLoss ?? null;
      }
      return null;
    },
    [confirmedStopLossBySymbol, lockedLadderStates]
  );

  const getLockedLadderState = useCallback(
    (symbol: string, side: 'LONG' | 'SHORT', entryPrice: number): LockedLadderState | null => {
      if (!symbol || !Number.isFinite(entryPrice) || entryPrice <= 0) return null;
      const key = buildLadderPositionKey(symbol, side, entryPrice);
      return lockedLadderStates[key] || lockedLadderRef.current[key] || null;
    },
    [lockedLadderStates]
  );

  const getLockedStopLossForSymbol = useCallback(
    (symbol: string, side?: 'LONG' | 'SHORT', entryPrice?: number): number | null => {
      if (!symbol) return null;
      // Always prioritize the exact exchange-confirmed stop-loss when available!
      const confirmed = getConfirmedStopLossForSymbol(symbol);
      if (confirmed && confirmed > 0) {
        return confirmed;
      }
      if (side && typeof entryPrice === 'number' && Number.isFinite(entryPrice) && entryPrice > 0) {
        const exact = lockedLadderStates[buildLadderPositionKey(symbol, side, entryPrice)];
        if (exact && exact.lockedStopLoss > 0) return exact.lockedStopLoss;
      }
      const normSym = normalizeLadderSymbol(symbol);
      const matches = Object.values(lockedLadderStates).filter(
        (st) => st.symbol === normSym && (!side || st.side === side)
      );
      if (matches.length === 0) return null;
      matches.sort((a, b) => b.updatedAt - a.updatedAt);
      return matches[0].lockedStopLoss > 0 ? matches[0].lockedStopLoss : null;
    },
    [getConfirmedStopLossForSymbol, lockedLadderStates]
  );

  const updateLockedLadderState = useCallback((params: UpdateLockedLadderParams): LockedLadderState => {
    const cleanSym = normalizeLadderSymbol(params.symbol);
    const cleanSide: 'LONG' | 'SHORT' = params.side === 'SHORT' ? 'SHORT' : 'LONG';
    const cleanEntry = Number(params.entryPrice);
    const positionKey = buildLadderPositionKey(cleanSym, cleanSide, cleanEntry);
    const prev = lockedLadderRef.current[positionKey];

    // Strictly monotonic step locking: NEVER unlock or step backward while position is open
    const nextHighestStep = Math.max(
      prev ? prev.highestStepReached : 0,
      Math.max(0, Math.min(4, Math.floor(Number(params.newlyReachedStep) || 0)))
    ) as LadderStepLevel;

    // Strictly monotonic SL ratcheting rounded to Delta tick_size (0.5 for BTCUSD)
    const rawCandidate = Number(params.candidateStopLoss);
    const roundedCandidate =
      Number.isFinite(rawCandidate) && rawCandidate > 0
        ? roundToDeltaTickSize(rawCandidate, cleanSym)
        : prev?.lockedStopLoss || 0;
    let nextLockedSl = roundedCandidate;
    if (prev && prev.lockedStopLoss > 0 && roundedCandidate > 0) {
      nextLockedSl =
        cleanSide === 'LONG'
          ? Math.max(prev.lockedStopLoss, roundedCandidate)
          : Math.min(prev.lockedStopLoss, roundedCandidate);
    }

    // Freeze immutable initialStopLoss & initialRiskDistance once captured on the risk side of entry
    const rawIncomingInitSl = Number(params.initialStopLoss);
    const incomingInitSlValid =
      Number.isFinite(rawIncomingInitSl) &&
      rawIncomingInitSl > 0 &&
      Number.isFinite(cleanEntry) &&
      cleanEntry > 0 &&
      (cleanSide === 'SHORT' ? rawIncomingInitSl > cleanEntry : rawIncomingInitSl < cleanEntry);
    const frozenInitialStopLoss =
      prev?.initialStopLoss && prev.initialStopLoss > 0
        ? prev.initialStopLoss
        : incomingInitSlValid
        ? roundToDeltaTickSize(rawIncomingInitSl, cleanSym)
        : undefined;
    const frozenInitialRiskDistance =
      prev?.initialRiskDistance && prev.initialRiskDistance > 0
        ? prev.initialRiskDistance
        : typeof params.initialRiskDistance === 'number' &&
          Number.isFinite(params.initialRiskDistance) &&
          params.initialRiskDistance > 0
        ? params.initialRiskDistance
        : frozenInitialStopLoss && cleanEntry > 0
        ? Math.abs(cleanEntry - frozenInitialStopLoss)
        : undefined;

    const initialRiskCaptured =
      Boolean(prev) &&
      !prev?.initialStopLoss &&
      Boolean(frozenInitialStopLoss);

    const stepChanged = !prev || nextHighestStep > prev.highestStepReached;
    const slTightened =
      !prev ||
      (nextLockedSl > 0 &&
        (cleanSide === 'LONG'
          ? nextLockedSl > prev.lockedStopLoss + 1e-4
          : nextLockedSl < prev.lockedStopLoss - 1e-4));

    if (!stepChanged && !slTightened && !initialRiskCaptured && prev) {
      return prev;
    }

    const updatedRecord: LockedLadderState = {
      positionKey,
      symbol: cleanSym,
      side: cleanSide,
      entryPrice: cleanEntry,
      initialStopLoss: frozenInitialStopLoss,
      initialRiskDistance: frozenInitialRiskDistance,
      highestStepReached: nextHighestStep,
      lockedStopLoss: nextLockedSl,
      confirmedStopLoss: prev?.confirmedStopLoss ?? confirmedBySymRef.current[cleanSym],
      updatedAt: Date.now(),
    };

    const nextMap = { ...lockedLadderRef.current, [positionKey]: updatedRecord };
    lockedLadderRef.current = nextMap;
    persistLockedLadderMap(nextMap);
    setLockedLadderStates(nextMap);

    const nextStage: RatchetStage =
      nextHighestStep >= 3
        ? 'RUNNER_9EMA'
        : nextHighestStep === 2
        ? 'TP2_LOCK'
        : nextHighestStep === 1
        ? 'TP1_BE'
        : 'INITIAL';
    setRatchetStage(nextStage);

    // Only set activeStopLoss optimistically in PAPER mode; in LIVE mode wait for Delta confirmation!
    if (executionMode === 'PAPER' && nextLockedSl > 0) {
      setActiveStopLoss(nextLockedSl);
    }

    return updatedRecord;
  }, [executionMode]);

  const clearLockedLadderState = useCallback((symbol?: string, positionKey?: string) => {
    const current = lockedLadderRef.current;
    if (!symbol && !positionKey) {
      lockedLadderRef.current = {};
      persistLockedLadderMap({});
      setLockedLadderStates({});
      confirmedBySymRef.current = {};
      setConfirmedStopLossBySymbol({});
      setConfirmedStopLoss(null);
      setActiveStopLoss(null);
      setRatchetStage('INITIAL');
      lastSyncedByKeyRef.current = {};
      lastRejectedByKeyRef.current = {};
      return;
    }

    const next: Record<string, LockedLadderState> = {};
    const normSym = symbol ? normalizeLadderSymbol(symbol) : null;
    let removedAny = false;
    for (const [k, v] of Object.entries(current)) {
      const matchesKey = positionKey && k === positionKey;
      const matchesSym = normSym && v.symbol === normSym;
      if (matchesKey || matchesSym) {
        removedAny = true;
        delete lastSyncedByKeyRef.current[k];
        delete lastRejectedByKeyRef.current[k];
      } else {
        next[k] = v;
      }
    }

    if (normSym && confirmedBySymRef.current[normSym] !== undefined) {
      const nextConf = { ...confirmedBySymRef.current };
      delete nextConf[normSym];
      confirmedBySymRef.current = nextConf;
      setConfirmedStopLossBySymbol(nextConf);
      if (normalizeLadderSymbol(activeSymbol) === normSym || Object.keys(nextConf).length === 0) {
        const remainingVals = Object.values(nextConf);
        setConfirmedStopLoss(remainingVals.length > 0 ? remainingVals[0] : null);
      }
    }

    if (!removedAny) return;
    lockedLadderRef.current = next;
    persistLockedLadderMap(next);
    setLockedLadderStates(next);
    if (Object.keys(next).length === 0) {
      setActiveStopLoss(null);
      setRatchetStage('INITIAL');
    }
  }, [activeSymbol]);

  // Automatically reconcile confirmedStopLoss from exchange sync & clear locked entries when size === 0
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleReconciled = (e: any) => {
      const detail = e?.detail;
      const activePositions: any[] = Array.isArray(detail?.activePositions) ? detail.activePositions : [];
      const closedPositions: any[] = Array.isArray(detail?.closedPositions) ? detail.closedPositions : [];

      for (const closed of closedPositions) {
        const sym = closed?.product_symbol || closed?.rawSymbol || closed?.symbol;
        if (sym) clearLockedLadderState(sym);
      }

      if (Array.isArray(detail?.activePositions)) {
        const openSyms = new Set<string>();
        for (const p of activePositions) {
          if (Math.abs(Number(p?.size ?? p?.contracts ?? 0)) <= 0) continue;
          const pSym = normalizeLadderSymbol(p?.product_symbol || p?.rawSymbol || p?.symbol || '');
          if (!pSym) continue;
          openSyms.add(pSym);
          const exSl = Number(p?.exchangeStopLoss ?? p?.stop_loss_price ?? 0);
          if (Number.isFinite(exSl) && exSl > 0) {
            syncExchangeConfirmedStopLoss(pSym, exSl);
          }
        }
        const current = lockedLadderRef.current;
        for (const st of Object.values(current)) {
          if (!openSyms.has(st.symbol)) {
            clearLockedLadderState(st.symbol, st.positionKey);
          }
        }
        for (const sym of Object.keys(confirmedBySymRef.current)) {
          if (!openSyms.has(sym)) {
            clearLockedLadderState(sym);
          }
        }
      }
    };

    window.addEventListener('delta:positions-reconciled', handleReconciled);
    return () => {
      window.removeEventListener('delta:positions-reconciled', handleReconciled);
    };
  }, [clearLockedLadderState, syncExchangeConfirmedStopLoss]);

  const modifyLiveStopLoss = useCallback(
    async (
      newSl: number,
      stage: RatchetStage = 'INITIAL',
      positionSide: 'LONG' | 'SHORT' = 'LONG',
      options?: ModifySlOptions
    ): Promise<boolean> => {
      const rawSl = Number(newSl);
      if (!Number.isFinite(rawSl) || rawSl <= 0) return false;

      const targetSymbol = normalizeLadderSymbol(options?.symbol || activeSymbol);
      const roundedSl = roundToDeltaTickSize(rawSl, targetSymbol);
      if (roundedSl <= 0) return false;

      const syncKey = options?.positionKey || `${targetSymbol}_${positionSide}`;
      const prevSync = lastSyncedByKeyRef.current[syncKey];
      const existingConfirmed = confirmedBySymRef.current[targetSymbol];

      // Strictly enforce monotonic forward-only SL sync per open position
      const monotonicBaseline = prevSync?.price || existingConfirmed || 0;
      if (monotonicBaseline > 0 && !options?.forceSync) {
        const isLooser =
          positionSide === 'LONG'
            ? roundedSl < monotonicBaseline - 1e-4
            : roundedSl > monotonicBaseline + 1e-4;
        if (isLooser) {
          return false;
        }
      }

      // Minimum price step threshold ($2 for BTC, $0.5 for ETH) to prevent redundant API spam
      const minStep = targetSymbol.includes('BTC') ? 2 : targetSymbol.includes('ETH') ? 0.5 : 0.05;
      const now = Date.now();
      if (
        isModifyingSlRef.current ||
        (!options?.forceSync &&
          prevSync &&
          Math.abs(roundedSl - prevSync.price) < minStep &&
          now - prevSync.time < 5000)
      ) {
        return false;
      }

      isModifyingSlRef.current = true;
      const oldSl = prevSync?.price || existingConfirmed || activeStopLoss || roundedSl;

      try {
        let syncAction = 'PAPER_SYNCED';
        let confirmedSl = roundedSl;
        let confirmedOrderId: number | string | undefined;

        if (executionMode === 'LIVE') {
          const creds = getStoredDeltaCredentials();
          const headers: Record<string, string> = { 'Content-Type': 'application/json' };
          if (creds?.apiKey && creds?.apiSecret) {
            headers['x-delta-api-key'] = creds.apiKey;
            headers['x-delta-api-secret'] = creds.apiSecret;
          }

          const res = await authFetch('/api/delta/modify-sl', {
            method: 'POST',
            headers,
            body: JSON.stringify({
              symbol: targetSymbol,
              newStopPrice: roundedSl,
              side: positionSide,
              ...(options?.contracts && options.contracts > 0 ? { contracts: Math.round(options.contracts) } : {}),
              ...(options?.productId && options.productId > 0 ? { productId: options.productId } : {}),
            }),
          });
          const json = await res.json().catch(() => null);

          if (!res.ok || json?.success !== true) {
            const reason = String(
              json?.error || res.statusText || 'Delta Exchange India rejected stop-loss modification'
            );
            console.warn('[ModifySL] Delta Exchange India rejected SL update:', reason);

            // Rate-limit identical rejection notifications (15s cooldown per key + price + reason)
            const rejectSig = `${roundedSl}:${reason}`;
            const prevRej = lastRejectedByKeyRef.current[syncKey];
            if (!prevRej || prevRej.signature !== rejectSig || now - prevRej.time > 15000) {
              lastRejectedByKeyRef.current[syncKey] = { signature: rejectSig, time: now };
              if (typeof window !== 'undefined') {
                window.dispatchEvent(
                  new CustomEvent('delta:sl-exchange-rejected', {
                    detail: {
                      symbol: targetSymbol,
                      side: positionSide,
                      attemptedStopLoss: roundedSl,
                      error: reason,
                      stage,
                      timestamp: now,
                    },
                  })
                );
                window.dispatchEvent(
                  new CustomEvent('delta:audit-log', {
                    detail: {
                      timestamp: now,
                      category: 'SL_REJECTED',
                      type: 'WARNING',
                      title: 'SL UPDATE REJECTED',
                      message: `SL UPDATE REJECTED (${targetSymbol} @ $${roundedSl.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}): ${reason}`,
                      oldPrice: oldSl,
                      newPrice: roundedSl,
                      stage,
                      symbol: targetSymbol,
                    },
                  })
                );
              }
            }
            return false;
          }

          syncAction = String(json?.action || 'CONFIRMED');
          confirmedOrderId = json?.orderId;
          const serverConfirmed = Number(json?.confirmedStopPrice ?? json?.newStopPrice ?? roundedSl);
          confirmedSl =
            Number.isFinite(serverConfirmed) && serverConfirmed > 0
              ? roundToDeltaTickSize(serverConfirmed, targetSymbol)
              : roundedSl;
        }

        // ONLY reached after Delta Exchange India confirmed response.success === true (or Paper mode)
        const wasSamePrice =
          prevSync && Math.abs(prevSync.price - confirmedSl) < 1e-4 && syncAction === 'ALREADY_SYNCED';

        lastSyncedByKeyRef.current[syncKey] = { price: confirmedSl, time: now };
        delete lastRejectedByKeyRef.current[syncKey];

        const nextConfirmedMap = { ...confirmedBySymRef.current, [targetSymbol]: confirmedSl };
        confirmedBySymRef.current = nextConfirmedMap;
        setConfirmedStopLossBySymbol(nextConfirmedMap);
        setConfirmedStopLoss(confirmedSl);
        setActiveStopLoss(confirmedSl);
        setRatchetStage(stage);
        setLastExchangeSlSync({
          oldPrice: oldSl,
          newPrice: confirmedSl,
          updatedAt: now,
          stage,
          symbol: targetSymbol,
          action: syncAction,
          orderId: confirmedOrderId,
        });

        // Persist confirmedStopLoss onto matching lockedLadderState record
        const curLadderMap = lockedLadderRef.current;
        const targetKey = options?.positionKey;
        let updatedLadder = false;
        const nextLadderMap: Record<string, LockedLadderState> = { ...curLadderMap };
        for (const [k, st] of Object.entries(curLadderMap)) {
          if ((targetKey && k === targetKey) || (!targetKey && st.symbol === targetSymbol && st.side === positionSide)) {
            nextLadderMap[k] = {
              ...st,
              lockedStopLoss: confirmedSl,
              confirmedStopLoss: confirmedSl,
              updatedAt: now,
            };
            updatedLadder = true;
          }
        }
        if (updatedLadder) {
          lockedLadderRef.current = nextLadderMap;
          persistLockedLadderMap(nextLadderMap);
          setLockedLadderStates(nextLadderMap);
        }

        if (typeof window !== 'undefined') {
          const formattedConfirmed = confirmedSl.toLocaleString(undefined, {
            minimumFractionDigits: 2,
            maximumFractionDigits: 2,
          });
          const formattedOld = oldSl.toLocaleString(undefined, {
            minimumFractionDigits: 2,
            maximumFractionDigits: 2,
          });

          // Broadcast unified confirmed SL to PortfolioContext, App, PositionsTable, and ProDeskTerminal
          window.dispatchEvent(
            new CustomEvent('delta:sl-ratchet-synced', {
              detail: {
                symbol: targetSymbol,
                side: positionSide,
                newStopLoss: confirmedSl,
                confirmedStopLoss: confirmedSl,
                lockedStopLoss: confirmedSl,
                stage,
                action: syncAction,
                orderId: confirmedOrderId,
                updatedAt: now,
              },
            })
          );

          // Fire green confirmation toast & Sniper Audit Log entry ONLY on confirmed exchange change
          if (!wasSamePrice) {
            const auditTitle =
              executionMode === 'LIVE'
                ? `EXCHANGE SL CONFIRMED: $${formattedConfirmed}`
                : `PAPER SL CONFIRMED: $${formattedConfirmed}`;
            const auditMsg = `[${executionMode === 'LIVE' ? 'EXCHANGE SL CONFIRMED' : 'PAPER SL CONFIRMED'} · ${syncAction}] ${targetSymbol} $${formattedOld} -> $${formattedConfirmed} (${stage})`;

            window.dispatchEvent(
              new CustomEvent('delta:sl-exchange-confirmed', {
                detail: {
                  symbol: targetSymbol,
                  side: positionSide,
                  oldStopLoss: oldSl,
                  confirmedStopLoss: confirmedSl,
                  stage,
                  action: syncAction,
                  orderId: confirmedOrderId,
                  mode: executionMode,
                  timestamp: now,
                },
              })
            );

            window.dispatchEvent(
              new CustomEvent('delta:audit-log', {
                detail: {
                  timestamp: now,
                  category: 'RATCHET_SL',
                  type: 'RATCHET_SL',
                  title: auditTitle,
                  message: auditMsg,
                  oldPrice: oldSl,
                  newPrice: confirmedSl,
                  stage,
                  symbol: targetSymbol,
                },
              })
            );
          }
        }
        return true;
      } catch (err: any) {
        const reason = err?.message || 'Network error reaching Delta Exchange India /api/delta/modify-sl';
        console.warn('[ModifySL] Failed to update SL:', reason);
        if (typeof window !== 'undefined') {
          window.dispatchEvent(
            new CustomEvent('delta:sl-exchange-rejected', {
              detail: {
                symbol: targetSymbol,
                side: positionSide,
                attemptedStopLoss: roundedSl,
                error: reason,
                stage,
                timestamp: now,
              },
            })
          );
        }
        return false;
      } finally {
        isModifyingSlRef.current = false;
      }
    },
    [activeSymbol, executionMode, activeStopLoss]
  );

  // ═══════════════════════════════════════════════════════════
  // KILL SWITCH & CIRCUIT BREAKER NORMALISATION & RESET CONTROLS
  // ═══════════════════════════════════════════════════════════

  // Update live countdown every 10 seconds and perform session rollover check
  useEffect(() => {
    const updateCountdownAndCheckSession = () => {
      const info = computeNormalisationCountdown();
      setNormalisationInfo(info);

      const curSession = getCurrentSessionDate();
      if (typeof window !== 'undefined') {
        const suf = executionMode === 'LIVE' ? 'live' : 'paper';
        const savedSession = localStorage.getItem(`killSwitchSessionDate_${suf}`);
        const isManual = localStorage.getItem(`manualHardLock_${suf}`) === 'true';
        if (savedSession && savedSession !== curSession && !isManual) {
          setIsKillSwitchActiveState(false);
          setCircuitBreakerTrippedState(false);
          setCircuitBreakerReasonState(null);
          setConsecutiveLossesState(0);
          setManualHardLockState(false);
          setKillSwitchSessionDateState(curSession);
          try {
            localStorage.setItem(`killSwitch_${suf}`, 'false');
            localStorage.setItem(`circuitBreaker_${suf}`, 'false');
            localStorage.removeItem(`circuitBreakerReason_${suf}`);
            localStorage.setItem(`consecutiveLosses_${suf}`, '0');
            localStorage.setItem(`manualHardLock_${suf}`, 'false');
            localStorage.setItem(`killSwitchSessionDate_${suf}`, curSession);
          } catch {}
        }
      }
    };

    updateCountdownAndCheckSession();
    const interval = setInterval(updateCountdownAndCheckSession, 10000);
    return () => clearInterval(interval);
  }, [executionMode]);

  // Sync settings periodically from GET /api/settings
  const syncSettingsFromServer = useCallback(async () => {
    try {
      const reqMode: 'PAPER' | 'LIVE' = executionModeRef.current;
      const res = await authFetch('/api/settings', { cache: 'no-store' });
      if (res.ok) {
        const data = await res.json();
        if (data?.success && data?.settings) {
          const s = data.settings;
          const curSession = getCurrentSessionDate();
          if (Date.now() - lastAutoPilotToggleTsRef.current[reqMode] >= 3000) {
            if (reqMode === 'LIVE') {
              if (s.killSwitchSessionDate && s.killSwitchSessionDate !== curSession && !s.manualHardLock) {
                setIsKillSwitchActiveState(false);
                setCircuitBreakerTrippedState(false);
                setCircuitBreakerReasonState(null);
                setConsecutiveLossesState(0);
                setManualHardLockState(false);
                setKillSwitchSessionDateState(curSession);
              } else {
                setIsKillSwitchActiveState(Boolean(s.isKillSwitchActive));
                setCircuitBreakerTrippedState(Boolean(s.circuitBreakerTripped));
                if (s.circuitBreakerReason) setCircuitBreakerReasonState(s.circuitBreakerReason);
                if (typeof s.consecutiveLosses === 'number') setConsecutiveLossesState(s.consecutiveLosses);
                setManualHardLockState(Boolean(s.manualHardLock));
                if (s.killSwitchSessionDate) setKillSwitchSessionDateState(s.killSwitchSessionDate);
              }
            }
            const paperRaw = s.sniperAutoPairs_paper;
            const liveRaw = s.sniperAutoPairs_live ?? s.autoPilotByPair;
            setAutoPilotBySymbol((prev) => {
              const nextPaper =
                paperRaw && typeof paperRaw === 'object' && Date.now() - lastAutoPilotToggleTsRef.current.PAPER >= 3000
                  ? writeSniperAutoPairs('PAPER', paperRaw)
                  : prev.PAPER;
              const nextLive =
                liveRaw && typeof liveRaw === 'object' && Date.now() - lastAutoPilotToggleTsRef.current.LIVE >= 3000
                  ? writeSniperAutoPairs('LIVE', liveRaw)
                  : prev.LIVE;
              return { PAPER: nextPaper, LIVE: nextLive };
            });
          }
          if (typeof s.autoHedgeTriggerR === 'number' && Number.isFinite(s.autoHedgeTriggerR)) {
            if (Date.now() - lastHedgeTriggerUpdateTsRef.current >= 3000) {
              const clamped = clampAutoHedgeTriggerR(s.autoHedgeTriggerR);
              setAutoHedgeTriggerRState(clamped);
              try {
                localStorage.setItem('deltaai_auto_hedge_trigger_r', String(clamped));
              } catch {}
            }
          }
          if (typeof s.trailingStopOffsetPct === 'number' && Number.isFinite(s.trailingStopOffsetPct)) {
            if (Date.now() - lastTrailingOffsetUpdateTsRef.current >= 3000) {
              const clampedOffset = clampTrailingStopOffsetPct(s.trailingStopOffsetPct);
              setTrailingStopOffsetPctState(clampedOffset);
              try {
                localStorage.setItem('deltaai_trailing_stop_offset_pct', String(clampedOffset));
                const curLadder = loadLadderManagementConfig();
                if (Math.abs((curLadder.trailingStopOffsetPct || 0) - clampedOffset) > 1e-4) {
                  saveLadderManagementConfig({ ...curLadder, trailingStopOffsetPct: clampedOffset });
                }
              } catch {}
            }
          }
          if (typeof s.newsMacroBlackoutGuard === 'boolean') {
            if (Date.now() - lastBlackoutGuardUpdateTsRef.current >= 3000) {
              setNewsMacroBlackoutGuardState(s.newsMacroBlackoutGuard);
              try {
                localStorage.setItem('deltaai_news_macro_blackout_guard', String(s.newsMacroBlackoutGuard));
              } catch {}
            }
          }
          if (typeof s.autoRearm1hEnabled === 'boolean') {
            if (Date.now() - lastAutoRearm1hUpdateTsRef.current >= 3000) {
              setAutoRearm1hEnabledState(s.autoRearm1hEnabled);
              try {
                localStorage.setItem('deltaai_auto_rearm_1h_enabled', String(s.autoRearm1hEnabled));
              } catch {}
            }
          }
          if (s.entryOrderType === 'maker_limit' || s.entryOrderType === 'market_immediate') {
            if (Date.now() - lastEntryOrderTypeUpdateTsRef.current >= 2500) {
              setEntryOrderTypeState(s.entryOrderType);
              try {
                localStorage.setItem('deltaai_entry_order_type', s.entryOrderType);
              } catch {}
            }
          }
          if (s.postSlCooldownByPair && typeof s.postSlCooldownByPair === 'object') {
            const normalizedCooldowns: Record<string, number> = {};
            for (const [k, v] of Object.entries(s.postSlCooldownByPair)) {
              const ts = Number(v);
              if (Number.isFinite(ts) && ts > 0) {
                normalizedCooldowns[normalizePairKey(k)] = ts;
              }
            }
            setPostSlCooldownByPair(normalizedCooldowns);
          }
          if (typeof s.optionsAutoRollArmed === 'boolean') {
            if (Date.now() - lastOptionsAutoRollUpdateTsRef.current >= 2500) {
              setOptionsAutoRollArmedState(s.optionsAutoRollArmed);
              try {
                localStorage.setItem('deltaai_options_auto_roll_armed', String(s.optionsAutoRollArmed));
              } catch {}
            }
          }
          if (typeof s.autoThetaOptionsEnabled === 'boolean') {
            if (Date.now() - lastOptionsAutoRollUpdateTsRef.current >= 2500) {
              setAutoThetaOptionsEnabledState(s.autoThetaOptionsEnabled);
              try {
                localStorage.setItem('deltaai_auto_theta_options_enabled', String(s.autoThetaOptionsEnabled));
              } catch {}
            }
          }
          if (typeof s.optionsDeltaRollThreshold === 'number' && Number.isFinite(s.optionsDeltaRollThreshold)) {
            if (Date.now() - lastOptionsAutoRollUpdateTsRef.current >= 2500) {
              const clamped = +Math.max(0.25, Math.min(0.85, s.optionsDeltaRollThreshold)).toFixed(2);
              setOptionsDeltaRollThresholdState(clamped);
              try {
                localStorage.setItem('deltaai_options_delta_roll_threshold', String(clamped));
              } catch {}
            }
          }
          if (typeof s.optionsProfitTargetPct === 'number' && Number.isFinite(s.optionsProfitTargetPct)) {
            if (Date.now() - lastOptionsAutoRollUpdateTsRef.current >= 2500) {
              const clamped = Math.round(Math.max(10, Math.min(100, s.optionsProfitTargetPct)));
              setOptionsProfitTargetPctState(clamped);
              try {
                localStorage.setItem('deltaai_options_profit_target_pct', String(clamped));
              } catch {}
            }
          }
          if (s.optionsRollCountByGroup && typeof s.optionsRollCountByGroup === 'object') {
            const cleaned: Record<string, number> = {};
            for (const [k, v] of Object.entries(s.optionsRollCountByGroup)) {
              const cnt = Number(v);
              if (Number.isFinite(cnt) && cnt >= 0) cleaned[String(k)] = Math.round(cnt);
            }
            setOptionsRollCountByGroup(cleaned);
          }
          if (s.capitalAllocationMode === 'fixed_lots' || s.capitalAllocationMode === 'risk_margin') {
            setCapitalAllocationModeState(s.capitalAllocationMode);
          }
          if (s.lotSizeByPair && typeof s.lotSizeByPair === 'object') {
            setLotSizeByPairState(normalizeLotSizeByPair(s.lotSizeByPair));
          }
        }
      }
    } catch {}
  }, []);

  useEffect(() => {
    syncSettingsFromServer();
    const timer = setInterval(syncSettingsFromServer, 10000);
    return () => clearInterval(timer);
  }, [syncSettingsFromServer]);

  // Listen for reset or active events across window (STRICTLY mode-scoped!)
  useEffect(() => {
    if (typeof window !== 'undefined') {
      const handleReset = (e: any) => {
        const eventMode = String(e?.detail?.mode || '').toUpperCase();
        if (eventMode && eventMode !== executionModeRef.current) return;
        if (!eventMode && executionModeRef.current !== 'PAPER') return;
        setIsKillSwitchActiveState(false);
        setCircuitBreakerTrippedState(false);
        setCircuitBreakerReasonState(null);
        setConsecutiveLossesState(0);
        setManualHardLockState(false);
      };
      const handleActive = (e: any) => {
        const eventMode = String(e?.detail?.mode || '').toUpperCase();
        if (eventMode && eventMode !== executionModeRef.current) return;
        if (!eventMode && executionModeRef.current !== 'LIVE') return;
        setIsKillSwitchActiveState(true);
        setCircuitBreakerTrippedState(true);
        if (e?.detail?.reason) setCircuitBreakerReasonState(e.detail.reason);
        if (e?.detail?.manualHardLock !== undefined) setManualHardLockState(Boolean(e.detail.manualHardLock));
      };

      window.addEventListener('delta:kill-switch-reset', handleReset);
      window.addEventListener('delta:kill-switch-active', handleActive);
      return () => {
        window.removeEventListener('delta:kill-switch-reset', handleReset);
        window.removeEventListener('delta:kill-switch-active', handleActive);
      };
    }
  }, []);

  const deactivateAndResetKillSwitch = useCallback(async (): Promise<boolean> => {
    const curSession = getCurrentSessionDate();
    setIsKillSwitchActiveState(false);
    setCircuitBreakerTrippedState(false);
    setCircuitBreakerReasonState(null);
    setConsecutiveLossesState(0);
    setManualHardLockState(false);
    setKillSwitchSessionDateState(curSession);

    try {
      const suf = executionMode === 'LIVE' ? 'live' : 'paper';
      localStorage.setItem(`killSwitch_${suf}`, 'false');
      localStorage.setItem(`circuitBreaker_${suf}`, 'false');
      localStorage.removeItem(`circuitBreakerReason_${suf}`);
      localStorage.setItem(`consecutiveLosses_${suf}`, '0');
      localStorage.setItem(`manualHardLock_${suf}`, 'false');
      localStorage.setItem(`killSwitchSessionDate_${suf}`, curSession);
    } catch {}

    // 1. Sync to ~/.deltaai-data/config.json via POST /api/settings (LIVE only for global breaker fields!)
    if (executionMode === 'LIVE') {
      try {
        await authFetch('/api/settings', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
          body: JSON.stringify({
            resetKillSwitch: true,
            isKillSwitchActive: false,
            circuitBreakerTripped: false,
            circuitBreakerReason: null,
            manualHardLock: false,
            consecutiveLosses: 0,
            killSwitchSessionDate: curSession,
            mode: 'LIVE',
            tradingMode: 'LIVE',
            clientLabel: 'deactivate-reset-button',
          }),
        });
      } catch (err) {
        console.warn('[GlobalTradingContext] POST /api/settings error:', err);
      }
    }

    // 2. Clear backend control-state.json (mode-scoped)
    try {
      await authFetch('/api/control-state/reset-kill-switch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
        body: JSON.stringify({
          mode: executionMode,
          tradingMode: executionMode,
          clientLabel: 'deactivate-reset-button',
        }),
      });
    } catch {}

    if (executionMode === 'LIVE') {
      try {
        await authFetch('/api/control-state/reset-3sl', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
          body: JSON.stringify({ acknowledge: true, clientLabel: 'deactivate-reset-button' }),
        });
      } catch {}
    }

    // 3. Show 10-second confirmation notification across applet
    if (typeof window !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent('delta:notification', {
          detail: {
            id: `kill-reset-${Date.now()}`,
            title: executionMode === 'PAPER' ? 'PAPER KILL SWITCH RESET' : 'KILL SWITCH & CIRCUIT BREAKER RESET',
            message:
              executionMode === 'PAPER'
                ? 'Paper Kill Switch deactivated. Live safety state untouched.'
                : 'Kill Switch deactivated. Circuit Breaker cleared and consecutive losses reset to 0.',
            type: 'SUCCESS',
            duration: 10000,
          },
        })
      );
      window.dispatchEvent(
        new CustomEvent('delta:kill-switch-reset', {
          detail: {
            mode: executionMode,
            timestamp: Date.now(),
            sessionDate: curSession,
          },
        })
      );
      window.dispatchEvent(
        new CustomEvent('delta:audit-log', {
          detail: {
            timestamp: Date.now(),
            category: 'CIRCUIT_BREAKER',
            type: 'KILL_SWITCH_RESET',
            title: 'KILL SWITCH & CIRCUIT BREAKER RESET',
            message: 'Kill Switch deactivated and reset by user. Consecutive loss counter cleared to 0.',
          },
        })
      );
    }

    return true;
  }, [executionMode]);

  const triggerKillSwitch = useCallback(
    async (
      reason: string,
      opts?: { manualHardLock?: boolean; isPaperMode?: boolean }
    ): Promise<boolean> => {
      // NEVER trigger the Kill Switch from paper-mode simulation ticks!
      if (opts?.isPaperMode || executionMode === 'PAPER') {
        console.warn('[GlobalTradingContext] Blocked Kill Switch trigger: paper mode simulation tick.');
        return false;
      }

      // NEVER trigger the Kill Switch from transient API timeouts or network errors
      const isTransientError =
        /timeout|abort|network|failed to fetch|econnrefused|econnreset|socket|504|502|429|stale cache/i.test(
          reason
        );
      if (isTransientError && !opts?.manualHardLock) {
        console.warn('[GlobalTradingContext] Blocked Kill Switch trigger: transient network/timeout error.');
        return false;
      }

      const curSession = getCurrentSessionDate();
      const isManual = Boolean(opts?.manualHardLock);

      setIsKillSwitchActiveState(true);
      setCircuitBreakerTrippedState(true);
      setCircuitBreakerReasonState(reason);
      setManualHardLockState(isManual);

      try {
        localStorage.setItem('killSwitch_live', 'true');
        localStorage.setItem('circuitBreaker_live', 'true');
        localStorage.setItem('circuitBreakerReason_live', reason);
        localStorage.setItem('manualHardLock_live', String(isManual));
        localStorage.setItem('killSwitchSessionDate_live', curSession);
      } catch {}

      try {
        await authFetch('/api/settings', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
          body: JSON.stringify({
            isKillSwitchActive: true,
            circuitBreakerTripped: true,
            circuitBreakerReason: reason,
            manualHardLock: isManual,
            killSwitchSessionDate: curSession,
            mode: 'LIVE',
            tradingMode: 'LIVE',
            clientLabel: 'deterministic-trigger',
          }),
        });
      } catch {}

      try {
        await authFetch('/api/control-state/kill-switch', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
          body: JSON.stringify({
            active: true,
            manualHardLock: isManual,
            mode: 'LIVE',
            tradingMode: 'LIVE',
            clientLabel: 'deterministic-trigger',
          }),
        });
      } catch {}

      if (typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent('delta:notification', {
            detail: {
              id: `kill-active-${Date.now()}`,
              title: isManual ? 'EMERGENCY KILL SWITCH ACTIVATED' : 'CIRCUIT BREAKER TRIGGERED',
              message: reason,
              type: 'DANGER',
              duration: 10000,
            },
          })
        );
        window.dispatchEvent(
          new CustomEvent('delta:kill-switch-active', {
            detail: {
              mode: 'LIVE',
              reason,
              manualHardLock: isManual,
              sessionDate: curSession,
              timestamp: Date.now(),
            },
          })
        );
      }

      return true;
    },
    [executionMode]
  );

  const evaluateKillSwitchThresholds = useCallback(
    (params: {
      intradayLossPct: number;
      maxDailyLossPct: number;
      consecutiveSlCount: number;
      isPaperMode?: boolean;
      source?: string;
    }): boolean => {
      // NEVER trigger from paper mode simulation
      if (params.isPaperMode || executionMode === 'PAPER') return false;

      const lossPct = Math.abs(Number(params.intradayLossPct || 0));
      const maxLoss = Number(params.maxDailyLossPct || 0);
      const slCount = Number(params.consecutiveSlCount || 0);

      // Rule 1: Intraday loss exceeds max daily drawdown %
      if (maxLoss > 0 && lossPct >= maxLoss) {
        triggerKillSwitch(
          `Daily Max Drawdown Breached (${lossPct.toFixed(2)}% >= ${maxLoss.toFixed(2)}% limit)`,
          { manualHardLock: false, isPaperMode: false }
        );
        return true;
      }

      // Rule 2: Consecutive SL count reaches 3 within same trading session
      if (slCount >= 3) {
        triggerKillSwitch(
          '3 Consecutive Stop-Loss Hits in Current Session (3-SL Lock Active)',
          { manualHardLock: false, isPaperMode: false }
        );
        return true;
      }

      return false;
    },
    [executionMode, triggerKillSwitch]
  );

  const strategyBannerLabel = useMemo(() => {
    switch (activeStrategy) {
      case 'SNIPER_50':
        return '$50 Target (MTF Trend Scalp)';
      case 'SNIPER_25':
        return '$25 Target ($25 PA SNIPER)';
      case 'SNIPER_15':
        return '$15 Target (Narrow CPR Micro)';
      case 'OPTIONS_LAB':
        return 'Options Lab (Covered Straddle & Spread)';
      default:
        return 'Active Execution Engine';
    }
  }, [activeStrategy]);

  const value = useMemo(
    () => ({
      activeSymbol,
      setActiveSymbol,
      activeStrategy,
      setActiveStrategy,
      executionMode,
      setExecutionMode,
      masterSignal,
      setMasterSignal,
      isAutoRegime,
      setIsAutoRegime,
      globalLeverage,
      setGlobalLeverage,
      strategyBannerLabel,

      // Deterministic Kill Switch & 24h Circuit Breaker Normalisation
      isKillSwitchActive,
      circuitBreakerTripped,
      circuitBreakerReason,
      consecutiveLosses,
      manualHardLock,
      killSwitchSessionDate,
      normalisationCountdownLabel: normalisationInfo.label,
      nextNormalisationTimestamp: normalisationInfo.nextTs,
      deactivateAndResetKillSwitch,
      triggerKillSwitch,
      evaluateKillSwitchThresholds,

      confirmedStopLoss,
      confirmedStopLossBySymbol,
      getConfirmedStopLossForSymbol,
      syncExchangeConfirmedStopLoss,
      activeStopLoss,
      setActiveStopLoss,
      ratchetStage,
      setRatchetStage,
      lastExchangeSlSync,
      modifyLiveStopLoss,
      lockedLadderStates,
      getLockedLadderState,
      getLockedStopLossForSymbol,
      updateLockedLadderState,
      clearLockedLadderState,
      autoPilotByPair,
      autoPilotBySymbol,
      toggleAutoPilotForPair,
      autoPilotArmBlockReason,
      clearAutoPilotArmBlockReason,
      autoRearm1hEnabled,
      setAutoRearm1hEnabled,
      engineRearmState,
      autoHedgeTriggerR,
      setAutoHedgeTriggerR,
      trailingStopOffsetPct,
      setTrailingStopOffsetPct,
      newsMacroBlackoutGuard,
      setNewsMacroBlackoutGuard,
      entryOrderType,
      setEntryOrderType,
      postSlCooldownByPair,
      serverGateEvaluation,
      serverAutoDiagnostic,
      serverPairDiagnostics,
      serverLastExecution,
      serverAutoAuditLogs,
      serverTradingMode,
      serverProfitLadderState,
      cprWidth5m,
      cprWidth4h,
      marketRegime,
      pendingOptionsLabRoute,
      routeToOptionsLab,
      clearPendingOptionsLabRoute,
      optionsAutoRollArmed,
      setOptionsAutoRollArmed,
      autoThetaOptionsEnabled,
      setAutoThetaOptionsEnabled,
      optionsDeltaRollThreshold,
      setOptionsDeltaRollThreshold,
      optionsProfitTargetPct,
      setOptionsProfitTargetPct,
      optionsRollCountByGroup,
      capitalAllocationMode,
      lotSizeByPair,
      lastEngineTickAt,
      headlessEngineActive,
      serverEngineArmedPairs,
      testVoiceAlert: announceTestVoice,
    }),
    [
      activeSymbol,
      setActiveSymbol,
      activeStrategy,
      setActiveStrategy,
      executionMode,
      masterSignal,
      isAutoRegime,
      globalLeverage,
      strategyBannerLabel,
      isKillSwitchActive,
      circuitBreakerTripped,
      circuitBreakerReason,
      consecutiveLosses,
      manualHardLock,
      killSwitchSessionDate,
      normalisationInfo,
      deactivateAndResetKillSwitch,
      triggerKillSwitch,
      evaluateKillSwitchThresholds,
      confirmedStopLoss,
      confirmedStopLossBySymbol,
      getConfirmedStopLossForSymbol,
      syncExchangeConfirmedStopLoss,
      activeStopLoss,
      ratchetStage,
      lastExchangeSlSync,
      modifyLiveStopLoss,
      lockedLadderStates,
      getLockedLadderState,
      getLockedStopLossForSymbol,
      updateLockedLadderState,
      clearLockedLadderState,
      autoPilotByPair,
      autoPilotBySymbol,
      toggleAutoPilotForPair,
      autoPilotArmBlockReason,
      clearAutoPilotArmBlockReason,
      autoRearm1hEnabled,
      setAutoRearm1hEnabled,
      engineRearmState,
      autoHedgeTriggerR,
      setAutoHedgeTriggerR,
      trailingStopOffsetPct,
      setTrailingStopOffsetPct,
      newsMacroBlackoutGuard,
      setNewsMacroBlackoutGuard,
      entryOrderType,
      setEntryOrderType,
      postSlCooldownByPair,
      serverGateEvaluation,
      serverAutoDiagnostic,
      serverPairDiagnostics,
      serverLastExecution,
      serverAutoAuditLogs,
      serverTradingMode,
      serverProfitLadderState,
      cprWidth5m,
      cprWidth4h,
      marketRegime,
      pendingOptionsLabRoute,
      routeToOptionsLab,
      clearPendingOptionsLabRoute,
      optionsAutoRollArmed,
      setOptionsAutoRollArmed,
      autoThetaOptionsEnabled,
      setAutoThetaOptionsEnabled,
      optionsDeltaRollThreshold,
      setOptionsDeltaRollThreshold,
      optionsProfitTargetPct,
      setOptionsProfitTargetPct,
      optionsRollCountByGroup,
      capitalAllocationMode,
      lotSizeByPair,
      lastEngineTickAt,
      headlessEngineActive,
      serverEngineArmedPairs,
    ]
  );

  return <GlobalTradingContext.Provider value={value}>{children}</GlobalTradingContext.Provider>;
};

export const useGlobalTrading = (): GlobalTradingContextType => {
  const context = useContext(GlobalTradingContext);
  if (!context) {
    throw new Error('useGlobalTrading must be used within a GlobalTradingProvider');
  }
  return context;
};

import React, { createContext, useContext, useState, useEffect, useCallback, useRef } from 'react';
import type { SniperStrategyMode, StrategyTargetsConfig } from '../types';
import {
  normalizeRegimeTimeframe,
  type AutoRegimeState,
  type RegimeTimeframe,
} from '../utils/regimeGates';
import { authFetch, openAuthEventStream } from '../services/firebaseClient';

export interface AuthoritativeOpenPositionSync {
  key: string;
  symbol: string;
  side: 'LONG' | 'SHORT';
  contracts: number;
  entryPrice: number;
  initialStopLoss: number;
  activeStopLoss: number;
  liveExchangeStopLoss: number | null;
  profitLadderStage: 0 | 1 | 2 | 3 | 4;
  protectedFloor: number;
  ownerStrategyId: string;
  signalId: string;
  activeStopOrderId: string | null;
  exchangeSyncStatus: string;
  exchangeSyncError: string | null;
  updatedAt: number;
}

export interface AuthoritativeCloudSyncSnapshot {
  version: number;
  updatedAt: string;
  updatedBy: string;
  autoTradeState: {
    perpAutoMode: boolean;
    sniperAutoPilotArmed: boolean;
    optionsAutoPilotArmed: boolean;
    killSwitchActive: boolean;
    threeSlLocked: boolean;
    tradingMode: 'PAPER' | 'LIVE';
  };
  selectedStrategy: SniperStrategyMode;
  autoRegimeSetting: {
    enabled: boolean;
    regimeTimeframe: RegimeTimeframe;
    lastRoutedReason: string;
    state: AutoRegimeState | null;
  };
  openPositions: AuthoritativeOpenPositionSync[];
  profitLadderStage: 0 | 1 | 2 | 3 | 4;
  initialSl: number | null;
  activeSl: number | null;
  exchangeSyncState: {
    status: string;
    lastEngineTickAt: number;
    running: boolean;
    error: string | null;
  };
  strategyTargets?: StrategyTargetsConfig;
  optionsStrategyLock?: {
    status: 'UNLOCKED' | 'LOCKED';
    lifecycleState: string;
    mode: 'PAPER' | 'LIVE' | null;
    activeStrategyName: string | null;
    strategyGroupId: string | null;
    targetBasis?: 'PCT_OF_MAX_PROFIT' | 'FIXED_NET_USD' | 'PREMIUM_ROI_PCT' | 'MARGIN_ROI_PCT';
    targetPct?: number;
    targetUsd?: number | null;
    recoveryAttempts?: number;
    lastError?: string | null;
  };
}

export interface ControlStateData {
  version: number;
  perpAutoMode: boolean;
  sniperAutoPilotArmed: boolean;
  optionsAutoPilotArmed: boolean;
  sniperStrategyMode: SniperStrategyMode;
  allowCounterTrendScalps: boolean;
  killSwitchActive: boolean;
  killSwitchActive_paper?: boolean;
  killSwitchActive_live?: boolean;
  killSwitchActivatedAt: string | null;
  killSwitchActivatedAt_paper?: string | null;
  killSwitchActivatedAt_live?: string | null;
  consecutiveSlCount: number;
  dailyLosses?: number;
  dailyLossesUtcDate?: string | null;
  threeSlLocked: boolean;
  processedSlIds: string[];
  lastEntryCandleTs?: number;
  lastEntryCandleTsByPair?: Record<string, number>;
  lastStopLossTs?: number;
  lastTakeProfitTs?: number;
  slTimestamps24h?: number[];
  initialBaselineCandleTs?: number;
  initialBaselineCandleTsByPair?: Record<string, number>;
  lastProcessedClosedCandleTs?: number;
  lastProcessedClosedCandleTsByPair?: Record<string, number>;
  executedSignalFingerprints?: string[];
  tradingMode?: 'PAPER' | 'LIVE';
  autoHedgeShieldArmed: boolean;
  sl70OptionRescueArmed: boolean;
  autoRegimeEnabled: boolean;
  regimeTimeframe: RegimeTimeframe;
  autoRegimeState?: AutoRegimeState | null;
  autoRegimeStateByPair?: Record<string, AutoRegimeState | null>;
  autoRegimeLastRoutedReason?: string;
  sniperStrategyModeByPair?: Record<string, SniperStrategyMode>;
  strategyTargets: StrategyTargetsConfig;
  updatedAt: string;
  updatedBy: string;
  auditLog: Array<{ timestamp: string; event: string; details?: any }>;
}

export interface ControlStateContextType extends ControlStateData {
  isLoading: boolean;
  isControlStateHydrated: boolean;
  isHydrated: boolean;
  cloudSyncSnapshot: AuthoritativeCloudSyncSnapshot | null;
  isReconcilingExchange: boolean;
  lastReconciledAt: string | null;
  toggleAuto: (
    mode:
      | 'perpAutoMode'
      | 'sniperAutoPilotArmed'
      | 'optionsAutoPilotArmed'
      | 'autoHedgeShieldArmed'
      | 'sl70OptionRescueArmed'
      | 'autoRegimeEnabled',
    enabled: boolean
  ) => Promise<boolean>;
  setSniperStrategyMode: (
    mode: SniperStrategyMode,
    opts?: { autoRegimeEnabled?: boolean; autoRegimeReason?: string }
  ) => Promise<boolean>;
  setStrategyTargets: (patch: Partial<StrategyTargetsConfig>) => Promise<boolean>;
  setAutoRegimeEnabled: (enabled: boolean) => Promise<boolean>;
  setRegimeTimeframe: (tf: RegimeTimeframe) => Promise<boolean>;
  setAllowCounterTrendScalps: (allowed: boolean) => Promise<boolean>;
  setKillSwitch: (active: boolean, confirmReset?: boolean, modeOverride?: 'PAPER' | 'LIVE') => Promise<boolean>;
  resetKillSwitch: (modeOverride?: 'PAPER' | 'LIVE') => Promise<boolean>;
  reset3Sl: (acknowledge: boolean) => Promise<boolean>;
  refreshControlState: () => Promise<void>;
  reconcileWithExchange: () => Promise<boolean>;
}

const SNIPER_MODE_STORAGE_KEY = 'deltaai_sniper_strategy_mode';
const COUNTER_TREND_STORAGE_KEY = 'deltaai_allow_counter_trend_scalps';
const AUTO_REGIME_STORAGE_KEY = 'deltaai_auto_regime_enabled';
const REGIME_TIMEFRAME_STORAGE_KEY = 'deltaai_regime_timeframe';
const STRATEGY_TARGETS_STORAGE_KEY = 'deltaai_strategy_targets';

const DEFAULT_STRATEGY_TARGETS_CLIENT: StrategyTargetsConfig = {
  micro15Usd: 15,
  snapback25Usd: 25,
  swing50Usd: 50,
  fvgSweepUsd: 25,
  extendedRunnerEnabled: true,
};

function sanitizeTargetValue(raw: unknown, fallback: number): number {
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 5 || n > 1000) return fallback;
  return +n.toFixed(2);
}

function normalizeStrategyTargets(raw: unknown): StrategyTargetsConfig {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  return {
    micro15Usd: sanitizeTargetValue(obj.micro15Usd, DEFAULT_STRATEGY_TARGETS_CLIENT.micro15Usd),
    snapback25Usd: sanitizeTargetValue(obj.snapback25Usd, DEFAULT_STRATEGY_TARGETS_CLIENT.snapback25Usd),
    swing50Usd: sanitizeTargetValue(obj.swing50Usd, DEFAULT_STRATEGY_TARGETS_CLIENT.swing50Usd),
    fvgSweepUsd: sanitizeTargetValue(obj.fvgSweepUsd, DEFAULT_STRATEGY_TARGETS_CLIENT.fvgSweepUsd),
    extendedRunnerEnabled:
      typeof obj.extendedRunnerEnabled === 'boolean' ? obj.extendedRunnerEnabled : true,
  };
}

function readSavedStrategyTargets(): StrategyTargetsConfig {
  try {
    if (typeof window !== 'undefined') {
      const raw = localStorage.getItem(STRATEGY_TARGETS_STORAGE_KEY);
      if (raw) return normalizeStrategyTargets(JSON.parse(raw));
    }
  } catch {}
  return { ...DEFAULT_STRATEGY_TARGETS_CLIENT };
}

function getClientPlatformLabel(): string {
  if (typeof navigator === 'undefined') return 'web-client';
  const ua = navigator.userAgent || '';
  const isStandalone =
    typeof window !== 'undefined' &&
    (window.matchMedia?.('(display-mode: standalone)').matches || (navigator as any).standalone === true);
  if (/Android/i.test(ua)) return isStandalone ? 'android-pwa' : 'android-web';
  if (/Macintosh|Mac OS X/i.test(ua)) return 'mac-desktop';
  return 'web-client';
}

function normalizeSniperStrategyMode(raw: unknown): SniperStrategyMode {
  if (raw === 'EMA_9_21_MOMENTUM_5M') return 'EMA_9_21_MOMENTUM_5M';
  if (raw === 'PA_SNIPER_25' || raw === 'CAMARILLA_SNAPBACK_25') return 'PA_SNIPER_25';
  if (raw === 'SMC_FVG_SWEEP') return 'SMC_FVG_SWEEP';
  return 'UNIFIED_MTF_PULLBACK';
}

function readSavedSniperMode(): SniperStrategyMode {
  try {
    if (typeof window !== 'undefined') {
      return normalizeSniperStrategyMode(localStorage.getItem(SNIPER_MODE_STORAGE_KEY));
    }
  } catch {}
  return 'UNIFIED_MTF_PULLBACK';
}

function readSavedAllowCounterTrend(): boolean {
  try {
    if (typeof window !== 'undefined') {
      return localStorage.getItem(COUNTER_TREND_STORAGE_KEY) === 'true';
    }
  } catch {}
  return false;
}

function readSavedAutoRegime(): boolean {
  try {
    if (typeof window !== 'undefined') {
      const saved = localStorage.getItem(AUTO_REGIME_STORAGE_KEY);
      if (saved === 'false') return false;
      if (saved === 'true') return true;
    }
  } catch {}
  return true;
}

function readSavedRegimeTimeframe(): RegimeTimeframe {
  try {
    if (typeof window !== 'undefined') {
      return normalizeRegimeTimeframe(localStorage.getItem(REGIME_TIMEFRAME_STORAGE_KEY));
    }
  } catch {}
  return '15m';
}

function mirrorStateToLocalStorage(s: ControlStateData) {
  try {
    // Cloud backend is authoritative; localStorage only caches non-destructive UI preferences
    const modeSuffix = s.tradingMode === 'LIVE' ? 'live' : 'paper';
    localStorage.setItem(`optionsAutopilotArmed_${modeSuffix}`, String(s.optionsAutoPilotArmed));
    localStorage.setItem('deltaai_auto_hedge_armed', String(Boolean(s.autoHedgeShieldArmed)));
    localStorage.setItem('deltaai_sl70_option_rescue_armed', String(Boolean(s.sl70OptionRescueArmed)));
    localStorage.setItem(AUTO_REGIME_STORAGE_KEY, String(Boolean(s.autoRegimeEnabled)));
    localStorage.setItem(REGIME_TIMEFRAME_STORAGE_KEY, normalizeRegimeTimeframe(s.regimeTimeframe));
    if (
      s.sniperStrategyMode === 'EMA_9_21_MOMENTUM_5M' ||
      s.sniperStrategyMode === 'PA_SNIPER_25' ||
      s.sniperStrategyMode === 'CAMARILLA_SNAPBACK_25' ||
      s.sniperStrategyMode === 'UNIFIED_MTF_PULLBACK' ||
      s.sniperStrategyMode === 'SMC_FVG_SWEEP'
    ) {
      localStorage.setItem(
        SNIPER_MODE_STORAGE_KEY,
        s.sniperStrategyMode === 'CAMARILLA_SNAPBACK_25' ? 'PA_SNIPER_25' : s.sniperStrategyMode
      );
    }
    localStorage.setItem(COUNTER_TREND_STORAGE_KEY, String(Boolean(s.allowCounterTrendScalps)));
    if (s.strategyTargets) {
      localStorage.setItem(STRATEGY_TARGETS_STORAGE_KEY, JSON.stringify(s.strategyTargets));
    }
  } catch {}
}

const ControlStateContext = createContext<ControlStateContextType | null>(null);

export const ControlStateProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [state, setState] = useState<ControlStateData>({
    version: 0,
    perpAutoMode: false,
    sniperAutoPilotArmed: false,
    optionsAutoPilotArmed: false,
    autoHedgeShieldArmed: false,
    sl70OptionRescueArmed: false,
    autoRegimeEnabled: readSavedAutoRegime(),
    regimeTimeframe: readSavedRegimeTimeframe(),
    autoRegimeState: null,
    autoRegimeStateByPair: {},
    autoRegimeLastRoutedReason: '',
    sniperStrategyMode: readSavedSniperMode(),
    sniperStrategyModeByPair: {},
    strategyTargets: readSavedStrategyTargets(),
    allowCounterTrendScalps: readSavedAllowCounterTrend(),
    killSwitchActive: false,
    killSwitchActive_paper: false,
    killSwitchActive_live: false,
    killSwitchActivatedAt: null,
    killSwitchActivatedAt_paper: null,
    killSwitchActivatedAt_live: null,
    consecutiveSlCount: 0,
    dailyLosses: 0,
    dailyLossesUtcDate: null,
    threeSlLocked: false,
    processedSlIds: [],
    lastEntryCandleTs: 0,
    lastEntryCandleTsByPair: {},
    lastStopLossTs: 0,
    lastTakeProfitTs: 0,
    slTimestamps24h: [],
    initialBaselineCandleTs: 0,
    initialBaselineCandleTsByPair: {},
    lastProcessedClosedCandleTs: 0,
    lastProcessedClosedCandleTsByPair: {},
    executedSignalFingerprints: [],
    tradingMode: 'LIVE',
    updatedAt: new Date().toISOString(),
    updatedBy: 'initial-unhydrated',
    auditLog: [],
  });

  const [cloudSyncSnapshot, setCloudSyncSnapshot] = useState<AuthoritativeCloudSyncSnapshot | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [isControlStateHydrated, setIsControlStateHydrated] = useState<boolean>(false);
  const [isReconcilingExchange, setIsReconcilingExchange] = useState<boolean>(false);
  const [lastReconciledAt, setLastReconciledAt] = useState<string | null>(null);
  const latestVersionRef = useRef<number>(0);

  const applyServerState = useCallback((rawState: any) => {
    if (!rawState || typeof rawState !== 'object') return;
    const normalized: ControlStateData = {
      ...rawState,
      autoHedgeShieldArmed: Boolean(rawState.autoHedgeShieldArmed),
      sl70OptionRescueArmed: Boolean(rawState.sl70OptionRescueArmed),
      autoRegimeEnabled:
        typeof rawState.autoRegimeEnabled === 'boolean'
          ? rawState.autoRegimeEnabled
          : readSavedAutoRegime(),
      regimeTimeframe: normalizeRegimeTimeframe(rawState.regimeTimeframe ?? readSavedRegimeTimeframe()),
      autoRegimeState:
        rawState.autoRegimeState && typeof rawState.autoRegimeState === 'object'
          ? rawState.autoRegimeState
          : null,
      autoRegimeStateByPair:
        rawState.autoRegimeStateByPair && typeof rawState.autoRegimeStateByPair === 'object'
          ? rawState.autoRegimeStateByPair
          : {},
      autoRegimeLastRoutedReason:
        typeof rawState.autoRegimeLastRoutedReason === 'string'
          ? rawState.autoRegimeLastRoutedReason
          : '',
      sniperStrategyMode:
        rawState.sniperStrategyMode === 'EMA_9_21_MOMENTUM_5M' ||
        rawState.sniperStrategyMode === 'PA_SNIPER_25' ||
        rawState.sniperStrategyMode === 'UNIFIED_MTF_PULLBACK' ||
        rawState.sniperStrategyMode === 'SMC_FVG_SWEEP'
          ? rawState.sniperStrategyMode
          : rawState.sniperStrategyMode === 'CAMARILLA_SNAPBACK_25'
          ? 'PA_SNIPER_25'
          : readSavedSniperMode(),
      sniperStrategyModeByPair:
        rawState.sniperStrategyModeByPair && typeof rawState.sniperStrategyModeByPair === 'object'
          ? rawState.sniperStrategyModeByPair
          : {},
      initialBaselineCandleTsByPair:
        rawState.initialBaselineCandleTsByPair && typeof rawState.initialBaselineCandleTsByPair === 'object'
          ? rawState.initialBaselineCandleTsByPair
          : {},
      allowCounterTrendScalps:
        typeof rawState.allowCounterTrendScalps === 'boolean'
          ? rawState.allowCounterTrendScalps
          : false,
      strategyTargets: rawState.strategyTargets
        ? normalizeStrategyTargets(rawState.strategyTargets)
        : readSavedStrategyTargets(),
    };
    latestVersionRef.current = Math.max(latestVersionRef.current, Number(normalized.version || 0));
    setState((prev) => {
      if (
        prev.version === normalized.version &&
        prev.updatedAt === normalized.updatedAt &&
        prev.perpAutoMode === normalized.perpAutoMode &&
        prev.sniperAutoPilotArmed === normalized.sniperAutoPilotArmed &&
        prev.optionsAutoPilotArmed === normalized.optionsAutoPilotArmed &&
        prev.autoHedgeShieldArmed === normalized.autoHedgeShieldArmed &&
        prev.sl70OptionRescueArmed === normalized.sl70OptionRescueArmed &&
        prev.autoRegimeEnabled === normalized.autoRegimeEnabled &&
        prev.regimeTimeframe === normalized.regimeTimeframe &&
        prev.autoRegimeLastRoutedReason === normalized.autoRegimeLastRoutedReason &&
        prev.sniperStrategyMode === normalized.sniperStrategyMode &&
        prev.allowCounterTrendScalps === normalized.allowCounterTrendScalps &&
        prev.killSwitchActive === normalized.killSwitchActive &&
        Boolean(prev.killSwitchActive_paper) === Boolean(normalized.killSwitchActive_paper) &&
        Boolean(prev.killSwitchActive_live) === Boolean(normalized.killSwitchActive_live) &&
        prev.threeSlLocked === normalized.threeSlLocked &&
        prev.tradingMode === normalized.tradingMode &&
        JSON.stringify(prev.strategyTargets) === JSON.stringify(normalized.strategyTargets) &&
        JSON.stringify(prev.autoRegimeStateByPair || {}) === JSON.stringify(normalized.autoRegimeStateByPair || {}) &&
        JSON.stringify(prev.sniperStrategyModeByPair || {}) === JSON.stringify(normalized.sniperStrategyModeByPair || {}) &&
        (prev.auditLog?.length || 0) === (normalized.auditLog?.length || 0)
      ) {
        return prev;
      }
      return normalized;
    });
    setIsControlStateHydrated(true);
    mirrorStateToLocalStorage(normalized);
  }, []);

  const refreshControlState = useCallback(async () => {
    try {
      const res = await authFetch('/api/cloud-sync/state', { cache: 'no-store' });
      if (res.ok) {
        const json = await res.json();
        if (json.success && json.controlState) {
          applyServerState(json.controlState);
        }
        if (json.success && json.snapshot) {
          setCloudSyncSnapshot(json.snapshot);
        }
        return;
      }
      // Fallback to /api/control-state
      const fallbackRes = await authFetch('/api/control-state', { cache: 'no-store' });
      if (fallbackRes.ok) {
        const json = await fallbackRes.json();
        if (json.success && json.state) {
          applyServerState(json.state);
        }
      }
    } catch (err) {
      console.warn('[ControlStateContext] Fetch error:', err);
    } finally {
      setIsLoading(false);
      setIsControlStateHydrated(true);
    }
  }, [applyServerState]);

  const reconcileWithExchange = useCallback(async () => {
    setIsReconcilingExchange(true);
    try {
      const res = await authFetch('/api/cloud-sync/reconcile', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
        body: JSON.stringify({ clientLabel: getClientPlatformLabel() }),
      });
      if (res.ok) {
        const json = await res.json();
        if (json.success && json.snapshot) {
          setCloudSyncSnapshot(json.snapshot);
          setLastReconciledAt(json.reconciledAt || new Date().toISOString());
          return true;
        }
      }
      return false;
    } catch (err) {
      console.warn('[ControlStateContext] Reconcile error:', err);
      return false;
    } finally {
      setIsReconcilingExchange(false);
    }
  }, []);

  // Initial fetch and 3s polling fallback
  useEffect(() => {
    refreshControlState();
    const timer = setInterval(refreshControlState, 3000);
    return () => clearInterval(timer);
  }, [refreshControlState]);

  // Authenticated Server-Sent Events stream connection (Bearer header via authFetch, never URL query params)
  useEffect(() => {
    const closeStream = openAuthEventStream('/api/control-state/stream', {
      onEvent: (eventName, data) => {
        if (eventName !== 'message') return;
        try {
          const s = JSON.parse(data);
          if (s && typeof s.version === 'number') {
            applyServerState(s);
          }
        } catch {}
      },
      onError: () => {
        // Polling fallback above keeps control state synchronized
      },
    });

    return () => {
      closeStream();
    };
  }, [applyServerState]);

  // Visibility change & online reconnection sync + automatic exchange reconciliation
  useEffect(() => {
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        void refreshControlState();
      }
    };
    const handleOnline = () => {
      void refreshControlState();
      void reconcileWithExchange();
    };
    window.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('online', handleOnline);
    return () => {
      window.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('online', handleOnline);
    };
  }, [refreshControlState, reconcileWithExchange]);

  const toggleAuto = useCallback(
    async (
      mode:
        | 'perpAutoMode'
        | 'sniperAutoPilotArmed'
        | 'optionsAutoPilotArmed'
        | 'autoHedgeShieldArmed'
        | 'sl70OptionRescueArmed'
        | 'autoRegimeEnabled',
      enabled: boolean
    ) => {
      if (!isControlStateHydrated && mode !== 'autoRegimeEnabled') {
        console.warn('[ControlStateContext] Blocked toggleAuto before hydration.');
        return false;
      }
      if (mode === 'autoRegimeEnabled') {
        try {
          localStorage.setItem(AUTO_REGIME_STORAGE_KEY, String(Boolean(enabled)));
        } catch {}
        setState((prev) => ({ ...prev, autoRegimeEnabled: Boolean(enabled) }));
      }
      try {
        const payload: any = { clientLabel: getClientPlatformLabel() };
        payload[mode] = enabled;
        const res = await authFetch('/api/control-state/toggle-auto', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
          body: JSON.stringify(payload),
        });
        const json = await res.json();
        if (res.ok && json.success && json.state) {
          applyServerState(json.state);
          if (typeof json.enforcedAutoHedgeTriggerR === 'number' && typeof window !== 'undefined') {
            window.dispatchEvent(
              new CustomEvent('delta:auto-hedge-trigger-enforced', {
                detail: { triggerR: json.enforcedAutoHedgeTriggerR },
              })
            );
          }
          return true;
        }
        return false;
      } catch (err) {
        console.warn('[ControlStateContext] toggleAuto failed:', err);
        return false;
      }
    },
    [isControlStateHydrated, applyServerState]
  );

  const setAutoRegimeEnabled = useCallback(
    async (enabled: boolean) => {
      return toggleAuto('autoRegimeEnabled', Boolean(enabled));
    },
    [toggleAuto]
  );

  const setRegimeTimeframe = useCallback(
    async (tf: RegimeTimeframe) => {
      const normalized = normalizeRegimeTimeframe(tf);
      try {
        localStorage.setItem(REGIME_TIMEFRAME_STORAGE_KEY, normalized);
      } catch {}
      setState((prev) => ({ ...prev, regimeTimeframe: normalized }));
      try {
        const res = await authFetch('/api/control-state/regime-timeframe', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
          body: JSON.stringify({ regimeTimeframe: normalized, clientLabel: getClientPlatformLabel() }),
        });
        const json = await res.json();
        if (res.ok && json.success && json.state) {
          applyServerState(json.state);
          return true;
        }
        return false;
      } catch (err) {
        console.warn('[ControlStateContext] setRegimeTimeframe failed:', err);
        return false;
      }
    },
    [applyServerState]
  );

  const setSniperStrategyMode = useCallback(
    async (
      mode: SniperStrategyMode,
      opts?: { autoRegimeEnabled?: boolean; autoRegimeReason?: string }
    ) => {
      const normalized = normalizeSniperStrategyMode(mode);
      const nextAutoRegime =
        typeof opts?.autoRegimeEnabled === 'boolean' ? opts.autoRegimeEnabled : undefined;
      try {
        localStorage.setItem(SNIPER_MODE_STORAGE_KEY, normalized);
        if (typeof nextAutoRegime === 'boolean') {
          localStorage.setItem(AUTO_REGIME_STORAGE_KEY, String(nextAutoRegime));
        }
      } catch {}
      setState((prev) => {
        const nextAutoHedge =
          normalized === 'EMA_9_21_MOMENTUM_5M' ? false : prev.autoHedgeShieldArmed;
        const resolvedAutoRegime =
          typeof nextAutoRegime === 'boolean' ? nextAutoRegime : prev.autoRegimeEnabled;
        const resolvedReason =
          typeof opts?.autoRegimeReason === 'string'
            ? opts.autoRegimeReason
            : prev.autoRegimeLastRoutedReason;
        if (
          prev.sniperStrategyMode === normalized &&
          prev.autoHedgeShieldArmed === nextAutoHedge &&
          prev.autoRegimeEnabled === resolvedAutoRegime &&
          prev.autoRegimeLastRoutedReason === resolvedReason
        ) {
          return prev;
        }
        return {
          ...prev,
          sniperStrategyMode: normalized,
          autoHedgeShieldArmed: nextAutoHedge,
          autoRegimeEnabled: resolvedAutoRegime,
          autoRegimeLastRoutedReason: resolvedReason,
        };
      });

      try {
        const res = await authFetch('/api/control-state/sniper-mode', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
          body: JSON.stringify({
            sniperStrategyMode: normalized,
            ...(typeof nextAutoRegime === 'boolean' ? { autoRegimeEnabled: nextAutoRegime } : {}),
            ...(typeof opts?.autoRegimeReason === 'string'
              ? { autoRegimeReason: opts.autoRegimeReason }
              : {}),
            clientLabel: getClientPlatformLabel(),
          }),
        });
        const json = await res.json();
        if (res.ok && json.success && json.state) {
          applyServerState(json.state);
          if (typeof json.enforcedAutoHedgeTriggerR === 'number' && typeof window !== 'undefined') {
            window.dispatchEvent(
              new CustomEvent('delta:auto-hedge-trigger-enforced', {
                detail: { triggerR: json.enforcedAutoHedgeTriggerR },
              })
            );
          }
          return true;
        }
        return false;
      } catch (err) {
        console.warn('[ControlStateContext] setSniperStrategyMode failed:', err);
        return false;
      }
    },
    [applyServerState]
  );

  const setStrategyTargets = useCallback(
    async (patch: Partial<StrategyTargetsConfig>) => {
      const mergedTargets = normalizeStrategyTargets({
        ...state.strategyTargets,
        ...patch,
      });
      try {
        localStorage.setItem(STRATEGY_TARGETS_STORAGE_KEY, JSON.stringify(mergedTargets));
      } catch {}
      setState((prev) => ({ ...prev, strategyTargets: mergedTargets }));

      try {
        const res = await authFetch('/api/control-state/strategy-targets', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
          body: JSON.stringify({
            strategyTargets: mergedTargets,
            clientLabel: getClientPlatformLabel(),
          }),
        });
        const json = await res.json();
        if (res.ok && json.success && json.state) {
          applyServerState(json.state);
          return true;
        }
        return false;
      } catch (err) {
        console.warn('[ControlStateContext] setStrategyTargets failed:', err);
        return false;
      }
    },
    [state.strategyTargets, applyServerState]
  );

  const setAllowCounterTrendScalps = useCallback(
    async (allowed: boolean) => {
      const nextVal = Boolean(allowed);
      try {
        localStorage.setItem(COUNTER_TREND_STORAGE_KEY, String(nextVal));
      } catch {}
      setState((prev) => ({ ...prev, allowCounterTrendScalps: nextVal }));

      try {
        const res = await authFetch('/api/control-state/counter-trend', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
          body: JSON.stringify({
            allowCounterTrendScalps: nextVal,
            clientLabel: getClientPlatformLabel(),
          }),
        });
        const json = await res.json();
        if (res.ok && json.success && json.state) {
          applyServerState(json.state);
          return true;
        }
        return false;
      } catch (err) {
        console.warn('[ControlStateContext] setAllowCounterTrendScalps failed:', err);
        return false;
      }
    },
    [applyServerState]
  );

  const setKillSwitch = useCallback(
    async (active: boolean, confirmReset = false, modeOverride?: 'PAPER' | 'LIVE') => {
      if (!isControlStateHydrated) {
        console.warn('[ControlStateContext] Blocked setKillSwitch before hydration.');
        return false;
      }
      const targetMode = modeOverride || state.tradingMode || 'LIVE';
      try {
        const res = await authFetch('/api/control-state/kill-switch', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
          body: JSON.stringify({
            active,
            confirmReset,
            mode: targetMode,
            tradingMode: targetMode,
            clientLabel: getClientPlatformLabel(),
          }),
        });
        const json = await res.json();
        if (res.ok && json.success && json.state) {
          applyServerState(json.state);
          return true;
        }
        return false;
      } catch (err) {
        console.warn('[ControlStateContext] setKillSwitch failed:', err);
        return false;
      }
    },
    [isControlStateHydrated, applyServerState, state.tradingMode]
  );

  const resetKillSwitch = useCallback(async (modeOverride?: 'PAPER' | 'LIVE') => {
    const targetMode = modeOverride || state.tradingMode || 'LIVE';
    try {
      if (targetMode === 'LIVE') {
        try {
          await authFetch('/api/settings', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
            body: JSON.stringify({
              resetKillSwitch: true,
              mode: 'LIVE',
              tradingMode: 'LIVE',
              clientLabel: getClientPlatformLabel(),
            }),
          });
        } catch {}
      }

      const res = await authFetch('/api/control-state/reset-kill-switch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
        body: JSON.stringify({
          mode: targetMode,
          tradingMode: targetMode,
          clientLabel: getClientPlatformLabel(),
        }),
      });
      const json = await res.json();
      if (res.ok && json.success && json.state) {
        applyServerState(json.state);
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('delta:kill-switch-reset', { detail: { mode: targetMode } }));
        }
        return true;
      }
      return false;
    } catch (err) {
      console.warn('[ControlStateContext] resetKillSwitch failed:', err);
      return false;
    }
  }, [applyServerState, state.tradingMode]);

  const reset3Sl = useCallback(
    async (acknowledge: boolean) => {
      if (!isControlStateHydrated) {
        console.warn('[ControlStateContext] Blocked reset3Sl before hydration.');
        return false;
      }
      try {
        const res = await authFetch('/api/control-state/reset-3sl', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
          body: JSON.stringify({ acknowledge, clientLabel: getClientPlatformLabel() }),
        });
        const json = await res.json();
        if (res.ok && json.success && json.state) {
          applyServerState(json.state);
          return true;
        }
        return false;
      } catch (err) {
        console.warn('[ControlStateContext] reset3Sl failed:', err);
        return false;
      }
    },
    [isControlStateHydrated, applyServerState]
  );

  return (
    <ControlStateContext.Provider
      value={{
        ...state,
        isLoading,
        isControlStateHydrated,
        isHydrated: isControlStateHydrated,
        cloudSyncSnapshot,
        isReconcilingExchange,
        lastReconciledAt,
        toggleAuto,
        setSniperStrategyMode,
        setStrategyTargets,
        setAutoRegimeEnabled,
        setRegimeTimeframe,
        setAllowCounterTrendScalps,
        setKillSwitch,
        resetKillSwitch,
        reset3Sl,
        refreshControlState,
        reconcileWithExchange,
      }}
    >
      {children}
    </ControlStateContext.Provider>
  );
};

export const useControlState = () => {
  const context = useContext(ControlStateContext);
  if (!context) {
    throw new Error('useControlState must be used within a ControlStateProvider');
  }
  return context;
};

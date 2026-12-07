import React, { createContext, useContext, useState, useEffect, useCallback } from 'react';
import type { SniperStrategyMode } from '../types';

export interface ControlStateData {
  version: number;
  perpAutoMode: boolean;
  sniperAutoPilotArmed: boolean;
  optionsAutoPilotArmed: boolean;
  sniperStrategyMode: SniperStrategyMode;
  allowCounterTrendScalps: boolean;
  killSwitchActive: boolean;
  killSwitchActivatedAt: string | null;
  consecutiveSlCount: number;
  threeSlLocked: boolean;
  processedSlIds: string[];
  lastEntryCandleTs?: number;
  lastStopLossTs?: number;
  lastTakeProfitTs?: number;
  slTimestamps24h?: number[];
  initialBaselineCandleTs?: number;
  lastProcessedClosedCandleTs?: number;
  executedSignalFingerprints?: string[];
  tradingMode?: 'PAPER' | 'LIVE';
  autoHedgeShieldArmed: boolean;
  autoRegimeEnabled: boolean;
  autoRegimeLastRoutedReason?: string;
  updatedAt: string;
  updatedBy: string;
  auditLog: Array<{ timestamp: string; event: string; details?: any }>;
}

export interface ControlStateContextType extends ControlStateData {
  isLoading: boolean;
  isControlStateHydrated: boolean;
  isHydrated: boolean;
  toggleAuto: (mode: 'perpAutoMode' | 'sniperAutoPilotArmed' | 'optionsAutoPilotArmed' | 'autoHedgeShieldArmed' | 'autoRegimeEnabled', enabled: boolean) => Promise<boolean>;
  setSniperStrategyMode: (mode: SniperStrategyMode, opts?: { autoRegimeEnabled?: boolean; autoRegimeReason?: string }) => Promise<boolean>;
  setAutoRegimeEnabled: (enabled: boolean) => Promise<boolean>;
  setAllowCounterTrendScalps: (allowed: boolean) => Promise<boolean>;
  setKillSwitch: (active: boolean, confirmReset?: boolean) => Promise<boolean>;
  resetKillSwitch: () => Promise<boolean>;
  reset3Sl: (acknowledge: boolean) => Promise<boolean>;
  refreshControlState: () => Promise<void>;
}

const SNIPER_MODE_STORAGE_KEY = 'deltaai_sniper_strategy_mode';
const COUNTER_TREND_STORAGE_KEY = 'deltaai_allow_counter_trend_scalps';
const AUTO_REGIME_STORAGE_KEY = 'deltaai_auto_regime_enabled';

function normalizeSniperStrategyMode(raw: unknown): SniperStrategyMode {
  if (raw === 'EMA_9_21_MOMENTUM_5M') return 'EMA_9_21_MOMENTUM_5M';
  if (raw === 'CAMARILLA_SNAPBACK_25') return 'CAMARILLA_SNAPBACK_25';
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

function mirrorStateToLocalStorage(s: ControlStateData) {
  try {
    // Only options auto-pilot, auto-hedge, and strategy settings mirror here;
    // Perpetuals Auto-Pilot is strictly per-pair via autoPilotByPair (deltaai_autopilot_by_pair).
    localStorage.removeItem('deltaai_perp_auto_mode');
    localStorage.removeItem('deltaai_sniper_autopilot_armed');
    localStorage.removeItem('deltaai_auto_command_enabled');
    localStorage.setItem('deltaai_options_autopilot_armed', String(s.optionsAutoPilotArmed));
    localStorage.setItem('deltaai_auto_hedge_armed', String(Boolean(s.autoHedgeShieldArmed)));
    localStorage.setItem(AUTO_REGIME_STORAGE_KEY, String(Boolean(s.autoRegimeEnabled)));
    if (
      s.sniperStrategyMode === 'EMA_9_21_MOMENTUM_5M' ||
      s.sniperStrategyMode === 'CAMARILLA_SNAPBACK_25' ||
      s.sniperStrategyMode === 'UNIFIED_MTF_PULLBACK'
    ) {
      localStorage.setItem(SNIPER_MODE_STORAGE_KEY, s.sniperStrategyMode);
    }
    localStorage.setItem(COUNTER_TREND_STORAGE_KEY, String(Boolean(s.allowCounterTrendScalps)));
  } catch {}
}

const ControlStateContext = createContext<ControlStateContextType | null>(null);

export const ControlStateProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  // Never read perpAutoMode or active position flags from localStorage on initial mount.
  // Always initialize with isControlStateHydrated = false until GET /api/control-state returns authoritative state.
  const [state, setState] = useState<ControlStateData>({
    version: 0,
    perpAutoMode: false,
    sniperAutoPilotArmed: false,
    optionsAutoPilotArmed: false,
    autoHedgeShieldArmed: false,
    autoRegimeEnabled: readSavedAutoRegime(),
    autoRegimeLastRoutedReason: '',
    sniperStrategyMode: readSavedSniperMode(),
    allowCounterTrendScalps: readSavedAllowCounterTrend(),
    killSwitchActive: false,
    killSwitchActivatedAt: null,
    consecutiveSlCount: 0,
    threeSlLocked: false,
    processedSlIds: [],
    lastEntryCandleTs: 0,
    lastStopLossTs: 0,
    lastTakeProfitTs: 0,
    slTimestamps24h: [],
    initialBaselineCandleTs: 0,
    lastProcessedClosedCandleTs: 0,
    executedSignalFingerprints: [],
    tradingMode: 'LIVE',
    updatedAt: new Date().toISOString(),
    updatedBy: 'initial-unhydrated',
    auditLog: [],
  });

  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [isControlStateHydrated, setIsControlStateHydrated] = useState<boolean>(false);

  const applyServerState = useCallback((rawState: any) => {
    if (!rawState || typeof rawState !== 'object') return;
    const normalized: ControlStateData = {
      ...rawState,
      autoHedgeShieldArmed: Boolean(rawState.autoHedgeShieldArmed),
      autoRegimeEnabled:
        typeof rawState.autoRegimeEnabled === 'boolean'
          ? rawState.autoRegimeEnabled
          : readSavedAutoRegime(),
      autoRegimeLastRoutedReason:
        typeof rawState.autoRegimeLastRoutedReason === 'string'
          ? rawState.autoRegimeLastRoutedReason
          : '',
      sniperStrategyMode:
        rawState.sniperStrategyMode === 'EMA_9_21_MOMENTUM_5M' ||
        rawState.sniperStrategyMode === 'CAMARILLA_SNAPBACK_25' ||
        rawState.sniperStrategyMode === 'UNIFIED_MTF_PULLBACK'
          ? rawState.sniperStrategyMode
          : readSavedSniperMode(),
      allowCounterTrendScalps:
        typeof rawState.allowCounterTrendScalps === 'boolean'
          ? rawState.allowCounterTrendScalps
          : false,
    };
    setState(normalized);
    setIsControlStateHydrated(true);
    mirrorStateToLocalStorage(normalized);
  }, []);

  const refreshControlState = useCallback(async () => {
    try {
      const res = await fetch('/api/control-state', { cache: 'no-store' });
      if (res.ok) {
        const json = await res.json();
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

  // Initial fetch and 3s polling fallback
  useEffect(() => {
    refreshControlState();
    const timer = setInterval(refreshControlState, 3000);
    return () => clearInterval(timer);
  }, [refreshControlState]);

  // Server-Sent Events stream connection
  useEffect(() => {
    let eventSource: EventSource | null = null;
    try {
      eventSource = new EventSource('/api/control-state/stream');
      eventSource.onmessage = (event) => {
        try {
          const s = JSON.parse(event.data);
          if (s && typeof s.version === 'number') {
            applyServerState(s);
          }
        } catch {}
      };
      eventSource.onerror = () => {
        eventSource?.close();
      };
    } catch {}

    return () => {
      eventSource?.close();
    };
  }, [applyServerState]);

  // Visibility change & online reconnection sync
  useEffect(() => {
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        refreshControlState();
      }
    };
    const handleOnline = () => {
      refreshControlState();
    };
    window.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('online', handleOnline);
    return () => {
      window.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('online', handleOnline);
    };
  }, [refreshControlState]);

  const toggleAuto = useCallback(async (mode: 'perpAutoMode' | 'sniperAutoPilotArmed' | 'optionsAutoPilotArmed' | 'autoHedgeShieldArmed' | 'autoRegimeEnabled', enabled: boolean) => {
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
      const payload: any = { clientLabel: 'desktop-web' };
      payload[mode] = enabled;
      const res = await fetch('/api/control-state/toggle-auto', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
        body: JSON.stringify(payload),
      });
      const json = await res.json();
      if (res.ok && json.success && json.state) {
        applyServerState(json.state);
        return true;
      }
      return false;
    } catch (err) {
      console.warn('[ControlStateContext] toggleAuto failed:', err);
      return false;
    }
  }, [isControlStateHydrated, applyServerState]);

  const setAutoRegimeEnabled = useCallback(async (enabled: boolean) => {
    return toggleAuto('autoRegimeEnabled', Boolean(enabled));
  }, [toggleAuto]);

  const setSniperStrategyMode = useCallback(async (mode: SniperStrategyMode, opts?: { autoRegimeEnabled?: boolean; autoRegimeReason?: string }) => {
    const normalized = normalizeSniperStrategyMode(mode);
    const nextAutoRegime = typeof opts?.autoRegimeEnabled === 'boolean' ? opts.autoRegimeEnabled : undefined;
    try {
      localStorage.setItem(SNIPER_MODE_STORAGE_KEY, normalized);
      if (typeof nextAutoRegime === 'boolean') {
        localStorage.setItem(AUTO_REGIME_STORAGE_KEY, String(nextAutoRegime));
      }
    } catch {}
    setState((prev) => ({
      ...prev,
      sniperStrategyMode: normalized,
      ...(typeof nextAutoRegime === 'boolean' ? { autoRegimeEnabled: nextAutoRegime } : {}),
      ...(typeof opts?.autoRegimeReason === 'string' ? { autoRegimeLastRoutedReason: opts.autoRegimeReason } : {}),
    }));

    try {
      const res = await fetch('/api/control-state/sniper-mode', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
        body: JSON.stringify({
          sniperStrategyMode: normalized,
          ...(typeof nextAutoRegime === 'boolean' ? { autoRegimeEnabled: nextAutoRegime } : {}),
          ...(typeof opts?.autoRegimeReason === 'string' ? { autoRegimeReason: opts.autoRegimeReason } : {}),
          clientLabel: 'web-client',
        }),
      });
      const json = await res.json();
      if (res.ok && json.success && json.state) {
        applyServerState(json.state);
        return true;
      }
      return false;
    } catch (err) {
      console.warn('[ControlStateContext] setSniperStrategyMode failed:', err);
      return false;
    }
  }, [applyServerState]);

  const setAllowCounterTrendScalps = useCallback(async (allowed: boolean) => {
    const nextVal = Boolean(allowed);
    try {
      localStorage.setItem(COUNTER_TREND_STORAGE_KEY, String(nextVal));
    } catch {}
    setState((prev) => ({ ...prev, allowCounterTrendScalps: nextVal }));

    try {
      const res = await fetch('/api/control-state/counter-trend', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
        body: JSON.stringify({ allowCounterTrendScalps: nextVal, clientLabel: 'web-client' }),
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
  }, [applyServerState]);

  const setKillSwitch = useCallback(async (active: boolean, confirmReset = false) => {
    if (!isControlStateHydrated) {
      console.warn('[ControlStateContext] Blocked setKillSwitch before hydration.');
      return false;
    }
    try {
      const res = await fetch('/api/control-state/kill-switch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
        body: JSON.stringify({ active, confirmReset, clientLabel: 'desktop-web' }),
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
  }, [isControlStateHydrated, applyServerState]);

  const resetKillSwitch = useCallback(async () => {
    try {
      try {
        await fetch('/api/settings', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
          body: JSON.stringify({ resetKillSwitch: true, clientLabel: 'desktop-web' }),
        });
      } catch {}

      const res = await fetch('/api/control-state/reset-kill-switch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
        body: JSON.stringify({ clientLabel: 'desktop-web' }),
      });
      const json = await res.json();
      if (res.ok && json.success && json.state) {
        applyServerState(json.state);
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('delta:kill-switch-reset'));
        }
        return true;
      }
      return false;
    } catch (err) {
      console.warn('[ControlStateContext] resetKillSwitch failed:', err);
      return false;
    }
  }, [applyServerState]);

  const reset3Sl = useCallback(async (acknowledge: boolean) => {
    if (!isControlStateHydrated) {
      console.warn('[ControlStateContext] Blocked reset3Sl before hydration.');
      return false;
    }
    try {
      const res = await fetch('/api/control-state/reset-3sl', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
        body: JSON.stringify({ acknowledge, clientLabel: 'desktop-web' }),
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
  }, [isControlStateHydrated, applyServerState]);

  return (
    <ControlStateContext.Provider
      value={{
        ...state,
        isLoading,
        isControlStateHydrated,
        isHydrated: isControlStateHydrated,
        toggleAuto,
        setSniperStrategyMode,
        setAutoRegimeEnabled,
        setAllowCounterTrendScalps,
        setKillSwitch,
        resetKillSwitch,
        reset3Sl,
        refreshControlState,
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

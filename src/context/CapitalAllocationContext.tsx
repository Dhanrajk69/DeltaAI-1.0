import React, { createContext, useContext, useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { calculateNetLadderPayouts } from '../utils/frictionUtils';
import type { MarginMode, LotSizingMode, CapitalAllocationMode, RiskSettings } from '../types';
import type {
  SizingMethod,
  GlobalLeverageUpdate,
  EquitySafeLotParams,
  EquitySafeLotResult,
  SafeExecutionLotParams,
  SafeExecutionLotResult,
  CapitalAllocationConfig,
  CapitalAllocationContextType,
  EffectiveContractsParams,
  EffectiveContractsResult,
} from '../types/trading';
import {
  getContractUnitForSymbol,
  getContractsForLot,
} from '../utils/tradingMath';
import {
  DEFAULT_LOT_SIZE_BY_PAIR,
  normalizeLotSizeByPair,
  normalizeContractsInput,
  normalizePairSpecKey,
  getPairSpec,
  computeAutoRiskMarginContracts,
  computePairCoinQty,
  resolveStrategyDefaultFixedLots,
} from '../utils/pairSpecs';
import { authFetch } from '../services/firebaseClient';

function readSavedSniperMode(): string {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const raw = window.localStorage.getItem('deltaai_sniper_strategy_mode');
      if (raw && raw.trim().length > 0) return raw.trim();
    }
  } catch {
    // Ignore storage access errors
  }
  return 'EMA_9_21_MOMENTUM_5M';
}

export type { SizingMethod, CapitalAllocationMode };



const STORAGE_KEY = 'delta_capital_allocation_v1';
const RISK_SETTINGS_STORAGE_KEY = 'delta_risk_settings_v1';
const SYNC_EVENT = 'delta_capital_allocation_change';

const DEFAULT_CONFIG: CapitalAllocationConfig = {
  capitalAllocationMode: 'risk_margin',
  allocationMode: 'risk_margin',
  sizingMethod: 'FIXED_RISK',
  lotSizingMode: 'RISK_BASED',
  lotSizeByPair: { ...DEFAULT_LOT_SIZE_BY_PAIR },
  fixedLots: 10, // Integer contract count (10 cts = 0.010 BTC on Delta Exchange India)
  fixedLot: 10,
  defaultLotSize: 10,
  fixedRiskUsd: 50,
  equityPercent: 5,
  maxRiskPerTradePct: 0.5,
  maxDailyLossPct: 3,
  maxDailyLossUsd: 1500,
  maxTradesPerDay: 3,
  maxPositionSizePercent: 20,
  maxDrawdownPercent: 8,
  killSwitchArmed: true,
  autoHedgeEnabled: true,
  leverage: 10,
  globalLeverage: 10,
  defaultLeverage: 10,
  maxLeverageCap: 20,
  marginMode: 'ISOLATED',
  leverageSyncLocked: true,
};

export { getContractUnitForSymbol, getContractsForLot };


function floorLotToUnit(lot: number, unit: number): number {
  if (!Number.isFinite(lot) || lot <= unit) return unit;
  if (unit >= 1) return Math.max(1, Math.floor(lot));
  const inv = Math.round(1 / unit);
  return Math.max(unit, +(Math.floor(lot * inv) / inv).toFixed(4));
}

function roundLotToUnit(lot: number, unit: number): number {
  if (!Number.isFinite(lot) || lot <= unit) return unit;
  if (unit >= 1) return Math.max(1, Math.round(lot));
  const inv = Math.round(1 / unit);
  return Math.max(unit, +(Math.round(lot * inv) / inv).toFixed(4));
}

function sanitizeConfig(parsed: any): CapitalAllocationConfig {
  const maxCapRaw =
    typeof parsed?.maxLeverageCap === 'number' && parsed.maxLeverageCap >= 1
      ? Math.min(100, Math.round(parsed.maxLeverageCap))
      : typeof parsed?.maxLeverage === 'number' && parsed.maxLeverage >= 1
      ? Math.min(100, Math.round(parsed.maxLeverage))
      : DEFAULT_CONFIG.maxLeverageCap;

  const rawGlobal =
    typeof parsed?.defaultLeverage === 'number' && parsed.defaultLeverage >= 1
      ? parsed.defaultLeverage
      : typeof parsed?.globalLeverage === 'number' && parsed.globalLeverage >= 1
      ? parsed.globalLeverage
      : typeof parsed?.leverage === 'number' && parsed.leverage >= 1
      ? parsed.leverage
      : DEFAULT_CONFIG.globalLeverage;

  const clampedGlobal = Math.max(1, Math.min(maxCapRaw, Math.round(rawGlobal)));
  const marginMode: MarginMode =
    String(parsed?.marginMode || '').toUpperCase() === 'CROSS' ? 'CROSS' : 'ISOLATED';
  const leverageSyncLocked =
    typeof parsed?.leverageSyncLocked === 'boolean'
      ? parsed.leverageSyncLocked
      : DEFAULT_CONFIG.leverageSyncLocked;

  const rawLot =
    typeof parsed?.fixedLots === 'number' && parsed.fixedLots > 0
      ? parsed.fixedLots
      : typeof parsed?.defaultLotSize === 'number' && parsed.defaultLotSize > 0
      ? parsed.defaultLotSize
      : typeof parsed?.fixedLot === 'number' && parsed.fixedLot > 0
      ? parsed.fixedLot
      : DEFAULT_CONFIG.fixedLots;
  const sanitizedContracts = normalizeContractsInput(rawLot, 'BTCUSD', DEFAULT_CONFIG.fixedLots);
  const lotSizeByPair = normalizeLotSizeByPair(parsed?.lotSizeByPair, sanitizedContracts);

  const rawPrimaryMode = String(parsed?.capitalAllocationMode || '').toLowerCase();
  const rawAllocStr = String(parsed?.allocationMode || '').toLowerCase();
  let allocationMode: CapitalAllocationMode;
  if (rawPrimaryMode === 'fixed_lots' || rawAllocStr === 'fixed_lots' || rawAllocStr === 'fixed_lot') {
    allocationMode = 'fixed_lots';
  } else if (rawAllocStr === 'risk_pct' || rawAllocStr === 'equity_percent') {
    allocationMode = 'risk_pct';
  } else if (rawAllocStr === 'risk_usd' || rawAllocStr === 'fixed_risk') {
    allocationMode = 'risk_usd';
  } else if (rawPrimaryMode === 'risk_margin' || rawAllocStr === 'risk_margin') {
    allocationMode = 'risk_margin';
  } else if (parsed?.sizingMethod === 'FIXED_LOT' || parsed?.lotSizingMode === 'FIXED_LOT') {
    allocationMode = 'fixed_lots';
  } else if (parsed?.sizingMethod === 'EQUITY_PERCENT') {
    allocationMode = 'risk_pct';
  } else {
    allocationMode = 'risk_margin';
  }

  const capitalAllocationMode: 'risk_margin' | 'fixed_lots' =
    allocationMode === 'fixed_lots' ? 'fixed_lots' : 'risk_margin';

  const syncedSizingMethod: SizingMethod =
    allocationMode === 'fixed_lots'
      ? 'FIXED_LOT'
      : allocationMode === 'risk_pct'
      ? 'EQUITY_PERCENT'
      : 'FIXED_RISK';

  const rawLotSizingMode: LotSizingMode =
    allocationMode === 'fixed_lots' ? 'FIXED_LOT' : 'RISK_BASED';

  const numInRange = (val: any, min: number, max: number, defVal: number, decimals = 2): number => {
    const n = Number(val);
    if (!Number.isFinite(n)) return defVal;
    return Number(Math.max(min, Math.min(max, n)).toFixed(decimals));
  };

  return {
    capitalAllocationMode,
    allocationMode,
    sizingMethod: syncedSizingMethod,
    lotSizingMode: rawLotSizingMode,
    lotSizeByPair,
    fixedLots: sanitizedContracts,
    fixedLot: sanitizedContracts,
    defaultLotSize: sanitizedContracts,
    fixedRiskUsd: numInRange(parsed?.fixedRiskUsd, 1, 50000, DEFAULT_CONFIG.fixedRiskUsd, 2),
    equityPercent: numInRange(parsed?.equityPercent, 0.5, 100, DEFAULT_CONFIG.equityPercent, 2),
    maxRiskPerTradePct: numInRange(
      parsed?.riskDefaultPolicyVersion === 'v3_050pct'
        ? parsed?.maxRiskPerTradePct
        : Number(parsed?.maxRiskPerTradePct) === 3 || Number(parsed?.maxRiskPerTradePct) === 1
        ? DEFAULT_CONFIG.maxRiskPerTradePct
        : parsed?.maxRiskPerTradePct,
      0.1,
      5,
      DEFAULT_CONFIG.maxRiskPerTradePct,
      2
    ),
    maxDailyLossPct: numInRange(parsed?.maxDailyLossPct, 0.5, 50, DEFAULT_CONFIG.maxDailyLossPct, 2),
    maxDailyLossUsd: numInRange(parsed?.maxDailyLossUsd, 50, 1000000, DEFAULT_CONFIG.maxDailyLossUsd, 2),
    maxTradesPerDay: Math.round(
      numInRange(
        parsed?.riskDefaultPolicyVersion === 'v3_050pct'
          ? parsed?.maxTradesPerDay
          : Number(parsed?.maxTradesPerDay) === 25
          ? DEFAULT_CONFIG.maxTradesPerDay
          : parsed?.maxTradesPerDay,
        1,
        500,
        DEFAULT_CONFIG.maxTradesPerDay,
        0
      )
    ),
    maxPositionSizePercent: numInRange(parsed?.maxPositionSizePercent, 1, 100, DEFAULT_CONFIG.maxPositionSizePercent, 1),
    maxDrawdownPercent: numInRange(parsed?.maxDrawdownPercent, 1, 50, DEFAULT_CONFIG.maxDrawdownPercent, 1),
    killSwitchArmed: typeof parsed?.killSwitchArmed === 'boolean' ? parsed.killSwitchArmed : DEFAULT_CONFIG.killSwitchArmed,
    autoHedgeEnabled: typeof parsed?.autoHedgeEnabled === 'boolean' ? parsed.autoHedgeEnabled : DEFAULT_CONFIG.autoHedgeEnabled,
    leverage: clampedGlobal,
    globalLeverage: clampedGlobal,
    defaultLeverage: clampedGlobal,
    maxLeverageCap: maxCapRaw,
    marginMode,
    leverageSyncLocked,
  };
}

function toRiskSettingsObject(cfg: CapitalAllocationConfig): RiskSettings {
  return {
    capitalAllocationMode: cfg.capitalAllocationMode,
    allocationMode: cfg.allocationMode,
    lotSizeByPair: cfg.lotSizeByPair,
    fixedLots: cfg.fixedLots,
    sizingMethod: cfg.sizingMethod,
    fixedRiskUsd: cfg.fixedRiskUsd,
    equityPercent: cfg.equityPercent,
    defaultLotSize: cfg.defaultLotSize,
    maxRiskPerTradePct: cfg.maxRiskPerTradePct,
    maxDailyLossPct: cfg.maxDailyLossPct,
    defaultLeverage: cfg.globalLeverage,
    lotSizingMode: cfg.lotSizingMode,
    maxDailyLossUsd: cfg.maxDailyLossUsd,
    maxTradesPerDay: cfg.maxTradesPerDay,
    maxPositionSizePercent: cfg.maxPositionSizePercent,
    maxLeverage: cfg.maxLeverageCap,
    maxLeverageCap: cfg.maxLeverageCap,
    globalLeverage: cfg.globalLeverage,
    marginMode: cfg.marginMode,
    leverageSyncLocked: cfg.leverageSyncLocked,
    maxDrawdownPercent: cfg.maxDrawdownPercent,
    killSwitchArmed: cfg.killSwitchArmed,
    autoHedgeEnabled: cfg.autoHedgeEnabled,
  };
}

function getAuthHeadersForConfigSync(): Record<string, string> {
  return {
    'Content-Type': 'application/json',
  };
}

const CapitalAllocationContext = createContext<CapitalAllocationContextType | null>(null);

export const CapitalAllocationProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [config, setConfig] = useState<CapitalAllocationConfig>(DEFAULT_CONFIG);
  const configRef = useRef<CapitalAllocationConfig>(DEFAULT_CONFIG);

  useEffect(() => {
    configRef.current = config;
  }, [config]);

  const [lastServerSyncAt, setLastServerSyncAt] = useState<number | null>(null);
  const persistTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hasHydratedFromServerRef = useRef<boolean>(false);

  const persistToServer = useCallback((nextCfg: CapitalAllocationConfig, immediate = false) => {
    if (typeof window === 'undefined') return;
    if (persistTimerRef.current) {
      clearTimeout(persistTimerRef.current);
      persistTimerRef.current = null;
    }

    const executePost = () => {
      const riskPayload = toRiskSettingsObject(nextCfg);
      authFetch('/api/delta/save-config', {
        method: 'POST',
        headers: getAuthHeadersForConfigSync(),
        body: JSON.stringify({
          capitalAllocationMode: nextCfg.capitalAllocationMode,
          allocationMode: nextCfg.allocationMode,
          lotSizeByPair: nextCfg.lotSizeByPair,
          fixedLots: nextCfg.fixedLots,
          sizingMethod: nextCfg.sizingMethod,
          fixedRiskUsd: nextCfg.fixedRiskUsd,
          equityPercent: nextCfg.equityPercent,
          globalLeverage: nextCfg.globalLeverage,
          defaultLeverage: nextCfg.globalLeverage,
          maxLeverageCap: nextCfg.maxLeverageCap,
          marginMode: nextCfg.marginMode,
          leverageSyncLocked: nextCfg.leverageSyncLocked,
          defaultLotSize: nextCfg.defaultLotSize,
          maxRiskPerTradePct: nextCfg.maxRiskPerTradePct,
          maxDailyLossPct: nextCfg.maxDailyLossPct,
          lotSizingMode: nextCfg.lotSizingMode,
          riskDefaultPolicyVersion: 'v2_1pct',
          riskSettings: { ...riskPayload, riskDefaultPolicyVersion: 'v2_1pct' },
        }),
      })
        .then((res) => {
          if (res.ok) {
            setLastServerSyncAt(Date.now());
          }
        })
        .catch(() => {});
    };

    if (immediate) {
      executePost();
    } else {
      persistTimerRef.current = setTimeout(executePost, 220);
    }
  }, []);

  useEffect(() => {
    return () => {
      if (persistTimerRef.current) {
        clearTimeout(persistTimerRef.current);
      }
    };
  }, []);

  // Hydrate Risk Settings from server config on mount (in-memory only)
  useEffect(() => {
    if (hasHydratedFromServerRef.current || typeof window === 'undefined') return;
    hasHydratedFromServerRef.current = true;
    authFetch('/api/delta/server-config', {
      headers: getAuthHeadersForConfigSync(),
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!data) return;
        const srvRisk = data.riskSettings || data.config?.riskSettings;
        const srvLev = data.globalLeverageConfig || data.config?.globalLeverageConfig;
        const topPrimaryMode = data.capitalAllocationMode ?? data.config?.capitalAllocationMode;
        const topAllocationMode = data.allocationMode ?? data.config?.allocationMode;
        const topLotSizeByPair = data.lotSizeByPair ?? data.config?.lotSizeByPair ?? srvRisk?.lotSizeByPair;
        const topFixedLots = data.fixedLots ?? data.config?.fixedLots;
        if (
          srvRisk ||
          srvLev ||
          topPrimaryMode !== undefined ||
          topAllocationMode !== undefined ||
          topLotSizeByPair !== undefined ||
          topFixedLots !== undefined
        ) {
          setConfig((prev) =>
            sanitizeConfig({
              ...prev,
              ...(srvLev || {}),
              ...(srvRisk || {}),
              ...(topPrimaryMode !== undefined ? { capitalAllocationMode: topPrimaryMode } : {}),
              ...(topAllocationMode !== undefined ? { allocationMode: topAllocationMode } : {}),
              ...(topLotSizeByPair && typeof topLotSizeByPair === 'object'
                ? { lotSizeByPair: topLotSizeByPair }
                : {}),
              ...(typeof topFixedLots === 'number' && topFixedLots > 0
                ? { fixedLots: topFixedLots, fixedLot: topFixedLots, defaultLotSize: topFixedLots }
                : {}),
            })
          );
          setLastServerSyncAt(Date.now());
        }
      })
      .catch(() => {});
  }, []);

  // Broadcast cross-component event in memory and optionally persist to server config
  const updateConfig = useCallback(
    (
      updater: (prev: CapitalAllocationConfig) => CapitalAllocationConfig,
      options?: { persistServer?: boolean; immediate?: boolean }
    ) => {
      const shouldPersist = options?.persistServer !== false;
      const immediate = Boolean(options?.immediate);

      const next = sanitizeConfig(updater(configRef.current));
      configRef.current = next;
      setConfig(next);
      try {
        window.dispatchEvent(new CustomEvent(SYNC_EVENT, { detail: next }));
      } catch (err) {
        console.warn('[CapitalAllocation] Failed to dispatch config sync event:', err);
      }
      if (shouldPersist) {
        persistToServer(next, immediate);
      }
    },
    [persistToServer]
  );

  const hydrateFromServerConfig = useCallback((serverRisk: Partial<RiskSettings>) => {
    if (!serverRisk || typeof serverRisk !== 'object') return;
    updateConfig(
      (prev) => {
        const nextContracts =
          typeof serverRisk.fixedLots === 'number' && serverRisk.fixedLots > 0
            ? normalizeContractsInput(serverRisk.fixedLots, 'BTCUSD', prev.fixedLots)
            : typeof serverRisk.defaultLotSize === 'number' && serverRisk.defaultLotSize > 0
            ? normalizeContractsInput(serverRisk.defaultLotSize, 'BTCUSD', prev.fixedLots)
            : prev.fixedLots;
        const nextLotByPair =
          serverRisk.lotSizeByPair && typeof serverRisk.lotSizeByPair === 'object'
            ? normalizeLotSizeByPair(serverRisk.lotSizeByPair, nextContracts)
            : prev.lotSizeByPair;
        return {
          ...prev,
          ...serverRisk,
          lotSizeByPair: nextLotByPair,
          fixedLots: nextContracts,
          fixedLot: nextContracts,
          defaultLotSize: nextContracts,
          globalLeverage: serverRisk.defaultLeverage ?? serverRisk.globalLeverage ?? prev.globalLeverage,
          defaultLeverage: serverRisk.defaultLeverage ?? serverRisk.globalLeverage ?? prev.defaultLeverage,
          leverage: serverRisk.defaultLeverage ?? serverRisk.globalLeverage ?? prev.leverage,
        };
      },
      { persistServer: false }
    );
  }, [updateConfig]);

  const setCapitalAllocationMode = useCallback(
    (mode: 'risk_margin' | 'fixed_lots') => {
      updateConfig(
        (prev) => ({
          ...prev,
          capitalAllocationMode: mode,
          allocationMode: mode === 'fixed_lots' ? 'fixed_lots' : 'risk_margin',
          sizingMethod: mode === 'fixed_lots' ? 'FIXED_LOT' : 'FIXED_RISK',
          lotSizingMode: mode === 'fixed_lots' ? 'FIXED_LOT' : 'RISK_BASED',
        }),
        { persistServer: true, immediate: true }
      );
    },
    [updateConfig]
  );

  const setAllocationMode = useCallback(
    (mode: CapitalAllocationMode) => {
      updateConfig(
        (prev) => ({
          ...prev,
          capitalAllocationMode: mode === 'fixed_lots' ? 'fixed_lots' : 'risk_margin',
          allocationMode: mode,
          sizingMethod:
            mode === 'fixed_lots'
              ? 'FIXED_LOT'
              : mode === 'risk_pct'
              ? 'EQUITY_PERCENT'
              : 'FIXED_RISK',
          lotSizingMode: mode === 'fixed_lots' ? 'FIXED_LOT' : 'RISK_BASED',
        }),
        { persistServer: true, immediate: true }
      );
    },
    [updateConfig]
  );

  const setSizingMethod = useCallback(
    (method: SizingMethod) => {
      const nextAlloc: CapitalAllocationMode =
        method === 'FIXED_LOT'
          ? 'fixed_lots'
          : method === 'EQUITY_PERCENT'
          ? 'risk_pct'
          : 'risk_margin';
      updateConfig(
        (prev) => ({
          ...prev,
          capitalAllocationMode: nextAlloc === 'fixed_lots' ? 'fixed_lots' : 'risk_margin',
          allocationMode: nextAlloc,
          sizingMethod: method,
          lotSizingMode: method === 'FIXED_LOT' ? 'FIXED_LOT' : 'RISK_BASED',
        }),
        { persistServer: true, immediate: true }
      );
    },
    [updateConfig]
  );

  const setLotSizingMode = useCallback(
    (mode: LotSizingMode) => {
      updateConfig(
        (prev) => {
          const nextSizing: SizingMethod =
            mode === 'FIXED_LOT'
              ? 'FIXED_LOT'
              : prev.sizingMethod === 'FIXED_LOT'
              ? 'FIXED_RISK'
              : prev.sizingMethod;
          const nextAlloc: CapitalAllocationMode =
            mode === 'FIXED_LOT'
              ? 'fixed_lots'
              : nextSizing === 'EQUITY_PERCENT'
              ? 'risk_pct'
              : 'risk_margin';
          return {
            ...prev,
            capitalAllocationMode: nextAlloc === 'fixed_lots' ? 'fixed_lots' : 'risk_margin',
            allocationMode: nextAlloc,
            lotSizingMode: mode,
            sizingMethod: nextSizing,
          };
        },
        { persistServer: true, immediate: true }
      );
    },
    [updateConfig]
  );

  const setPairFixedContracts = useCallback(
    (pair: string, contracts: number) => {
      const canonical = normalizePairSpecKey(pair);
      const validContracts = normalizeContractsInput(contracts, canonical, 10);
      updateConfig(
        (prev) => ({
          ...prev,
          lotSizeByPair: {
            ...prev.lotSizeByPair,
            [canonical]: validContracts,
          },
          ...(canonical === 'BTCUSD'
            ? {
                fixedLots: validContracts,
                fixedLot: validContracts,
                defaultLotSize: validContracts,
              }
            : {}),
        }),
        { persistServer: true, immediate: true }
      );
    },
    [updateConfig]
  );

  const getPairFixedContracts = useCallback(
    (pair: string): number => {
      const canonical = normalizePairSpecKey(pair);
      const val = config.lotSizeByPair?.[canonical];
      return normalizeContractsInput(val ?? config.fixedLots ?? 10, canonical, 10);
    },
    [config.lotSizeByPair, config.fixedLots]
  );

  const resetToAutoRiskMargin = useCallback(() => {
    updateConfig(
      (prev) => ({
        ...prev,
        capitalAllocationMode: 'risk_margin',
        allocationMode: 'risk_margin',
        sizingMethod: 'FIXED_RISK',
        lotSizingMode: 'RISK_BASED',
      }),
      { persistServer: true, immediate: true }
    );
  }, [updateConfig]);

  const setFixedLot = useCallback(
    (lot: number) => {
      const validContracts = normalizeContractsInput(lot, 'BTCUSD', 10);
      updateConfig(
        (prev) => ({
          ...prev,
          fixedLots: validContracts,
          fixedLot: validContracts,
          defaultLotSize: validContracts,
          lotSizeByPair: {
            ...prev.lotSizeByPair,
            BTCUSD: validContracts,
          },
        }),
        { persistServer: true, immediate: false }
      );
    },
    [updateConfig]
  );

  const setFixedLots = setFixedLot;
  const setDefaultLotSize = setFixedLot;

  const setFixedRiskUsd = useCallback(
    (risk: number) => {
      const valid = Math.max(1, +Number(risk || 1).toFixed(2));
      updateConfig((prev) => ({ ...prev, fixedRiskUsd: valid }), { persistServer: true, immediate: false });
    },
    [updateConfig]
  );

  const setEquityPercent = useCallback(
    (pct: number) => {
      const valid = Math.min(100, Math.max(0.5, +Number(pct || 0.5).toFixed(2)));
      updateConfig((prev) => ({ ...prev, equityPercent: valid }), { persistServer: true, immediate: false });
    },
    [updateConfig]
  );

  const setMaxRiskPerTradePct = useCallback(
    (pct: number) => {
      const valid = Math.min(25, Math.max(0.1, +Number(pct || 1).toFixed(2)));
      updateConfig((prev) => ({ ...prev, maxRiskPerTradePct: valid }), { persistServer: true, immediate: false });
    },
    [updateConfig]
  );

  const setMaxDailyLossPct = useCallback(
    (pct: number) => {
      const valid = Math.min(50, Math.max(0.5, +Number(pct || 3).toFixed(2)));
      updateConfig((prev) => ({ ...prev, maxDailyLossPct: valid }), { persistServer: true, immediate: false });
    },
    [updateConfig]
  );

  const setGlobalLeverage = useCallback(
    (lev: number) => {
      updateConfig(
        (prev) => {
          const cap = prev.maxLeverageCap || 20;
          const valid = Math.max(1, Math.min(cap, Math.round(lev)));
          return { ...prev, globalLeverage: valid, defaultLeverage: valid, leverage: valid };
        },
        { persistServer: true, immediate: false }
      );
    },
    [updateConfig]
  );

  const setLeverage = setGlobalLeverage;

  const setMaxLeverageCap = useCallback(
    (cap: number) => {
      updateConfig(
        (prev) => {
          const validCap = Math.max(1, Math.min(100, Math.round(cap)));
          const clampedGlobal = Math.max(1, Math.min(validCap, prev.globalLeverage || 10));
          return {
            ...prev,
            maxLeverageCap: validCap,
            globalLeverage: clampedGlobal,
            defaultLeverage: clampedGlobal,
            leverage: clampedGlobal,
          };
        },
        { persistServer: true, immediate: false }
      );
    },
    [updateConfig]
  );

  const setMarginMode = useCallback(
    (mode: MarginMode) => {
      updateConfig(
        (prev) => ({
          ...prev,
          marginMode: mode === 'CROSS' ? 'CROSS' : 'ISOLATED',
        }),
        { persistServer: true, immediate: true }
      );
    },
    [updateConfig]
  );

  const setLeverageSyncLocked = useCallback(
    (locked: boolean) => {
      updateConfig(
        (prev) => ({ ...prev, leverageSyncLocked: Boolean(locked) }),
        { persistServer: true, immediate: true }
      );
    },
    [updateConfig]
  );

  const applyGlobalLeverageConfig = useCallback(
    (partial: GlobalLeverageUpdate) => {
      updateConfig(
        (prev) => {
          const nextCap =
            typeof partial.maxLeverageCap === 'number' && Number.isFinite(partial.maxLeverageCap)
              ? Math.max(1, Math.min(100, Math.round(partial.maxLeverageCap)))
              : prev.maxLeverageCap;
          const rawGlobal =
            typeof partial.defaultLeverage === 'number' && Number.isFinite(partial.defaultLeverage)
              ? partial.defaultLeverage
              : typeof partial.globalLeverage === 'number' && Number.isFinite(partial.globalLeverage)
              ? partial.globalLeverage
              : prev.globalLeverage;
          const nextGlobal = Math.max(1, Math.min(nextCap, Math.round(rawGlobal)));
          const nextMarginMode: MarginMode =
            partial.marginMode !== undefined
              ? partial.marginMode === 'CROSS'
                ? 'CROSS'
                : 'ISOLATED'
              : prev.marginMode;
          const nextLocked =
            partial.leverageSyncLocked !== undefined
              ? Boolean(partial.leverageSyncLocked)
              : prev.leverageSyncLocked;

          return {
            ...prev,
            maxLeverageCap: nextCap,
            globalLeverage: nextGlobal,
            defaultLeverage: nextGlobal,
            leverage: nextGlobal,
            marginMode: nextMarginMode,
            leverageSyncLocked: nextLocked,
          };
        },
        { persistServer: false }
      );
    },
    [updateConfig]
  );

  const updateRiskSettings = useCallback(
    (partial: Partial<RiskSettings>, options?: { persistServer?: boolean; immediate?: boolean }) => {
      updateConfig(
        (prev) => {
          const rawLotPartial = partial.fixedLots ?? partial.defaultLotSize;
          const nextContracts =
            typeof rawLotPartial === 'number' && rawLotPartial > 0
              ? normalizeContractsInput(rawLotPartial, 'BTCUSD', prev.fixedLots)
              : prev.fixedLots;
          const nextLotByPair =
            partial.lotSizeByPair && typeof partial.lotSizeByPair === 'object'
              ? normalizeLotSizeByPair({ ...prev.lotSizeByPair, ...partial.lotSizeByPair }, nextContracts)
              : prev.lotSizeByPair;
          const nextCap =
            typeof (partial.maxLeverageCap ?? partial.maxLeverage) === 'number'
              ? Math.max(1, Math.min(100, Math.round((partial.maxLeverageCap ?? partial.maxLeverage) as number)))
              : prev.maxLeverageCap;
          const nextLevRaw = partial.defaultLeverage ?? partial.globalLeverage ?? prev.globalLeverage;
          const nextLev = Math.max(1, Math.min(nextCap, Math.round(nextLevRaw)));

          let nextAllocationMode: CapitalAllocationMode = prev.allocationMode;
          if (
            partial.allocationMode === 'risk_margin' ||
            partial.allocationMode === 'fixed_lots' ||
            partial.allocationMode === 'risk_pct' ||
            partial.allocationMode === 'risk_usd'
          ) {
            nextAllocationMode = partial.allocationMode;
          } else if (partial.capitalAllocationMode === 'fixed_lots') {
            nextAllocationMode = 'fixed_lots';
          } else if (partial.capitalAllocationMode === 'risk_margin') {
            nextAllocationMode = 'risk_margin';
          } else if (partial.sizingMethod === 'FIXED_LOT' || partial.lotSizingMode === 'FIXED_LOT') {
            nextAllocationMode = 'fixed_lots';
          } else if (partial.sizingMethod === 'EQUITY_PERCENT') {
            nextAllocationMode = 'risk_pct';
          } else if (partial.sizingMethod === 'FIXED_RISK') {
            nextAllocationMode = 'risk_margin';
          } else if (partial.lotSizingMode === 'RISK_BASED' && prev.allocationMode === 'fixed_lots') {
            nextAllocationMode = 'risk_margin';
          }

          const nextPrimaryMode: 'risk_margin' | 'fixed_lots' =
            nextAllocationMode === 'fixed_lots' ? 'fixed_lots' : 'risk_margin';
          const nextMode: LotSizingMode = nextAllocationMode === 'fixed_lots' ? 'FIXED_LOT' : 'RISK_BASED';
          const nextSizingMethod: SizingMethod =
            nextAllocationMode === 'fixed_lots'
              ? 'FIXED_LOT'
              : nextAllocationMode === 'risk_pct'
              ? 'EQUITY_PERCENT'
              : 'FIXED_RISK';

          return {
            ...prev,
            capitalAllocationMode: nextPrimaryMode,
            allocationMode: nextAllocationMode,
            lotSizeByPair: nextLotByPair,
            fixedLots: nextContracts,
            defaultLotSize: nextContracts,
            fixedLot: nextContracts,
            lotSizingMode: nextMode,
            sizingMethod: nextSizingMethod,
            fixedRiskUsd: partial.fixedRiskUsd ?? prev.fixedRiskUsd,
            equityPercent: partial.equityPercent ?? prev.equityPercent,
            maxRiskPerTradePct: partial.maxRiskPerTradePct ?? prev.maxRiskPerTradePct,
            maxDailyLossPct: partial.maxDailyLossPct ?? prev.maxDailyLossPct,
            maxDailyLossUsd: partial.maxDailyLossUsd ?? prev.maxDailyLossUsd,
            maxTradesPerDay: partial.maxTradesPerDay ?? prev.maxTradesPerDay,
            maxPositionSizePercent: partial.maxPositionSizePercent ?? prev.maxPositionSizePercent,
            maxDrawdownPercent: partial.maxDrawdownPercent ?? prev.maxDrawdownPercent,
            killSwitchArmed: partial.killSwitchArmed ?? prev.killSwitchArmed,
            autoHedgeEnabled: partial.autoHedgeEnabled ?? prev.autoHedgeEnabled,
            maxLeverageCap: nextCap,
            globalLeverage: nextLev,
            defaultLeverage: nextLev,
            leverage: nextLev,
            marginMode: partial.marginMode ?? prev.marginMode,
            leverageSyncLocked: partial.leverageSyncLocked ?? prev.leverageSyncLocked,
          };
        },
        {
          persistServer: options?.persistServer !== false,
          immediate: options?.immediate !== false,
        }
      );
    },
    [updateConfig]
  );

  const clampLeverage = useCallback(
    (requestedLev?: number): number => {
      const cap = config.maxLeverageCap || 20;
      const syncedGlobal = Math.max(1, Math.min(cap, config.globalLeverage || 10));
      if (config.leverageSyncLocked) {
        return syncedGlobal;
      }
      const candidate =
        typeof requestedLev === 'number' && Number.isFinite(requestedLev) && requestedLev >= 1
          ? Math.round(requestedLev)
          : syncedGlobal;
      return Math.max(1, Math.min(cap, candidate));
    },
    [config.maxLeverageCap, config.globalLeverage, config.leverageSyncLocked]
  );

  const getContractUnitValue = useCallback((symbol: string): number => {
    return getPairSpec(symbol).contractSize;
  }, []);

  const getContractsCount = useCallback((symbol: string, lotOrContracts: number): number => {
    return normalizeContractsInput(lotOrContracts, symbol, 1);
  }, []);

  const resolveEffectiveContractsForPair = useCallback(
    (params: EffectiveContractsParams): EffectiveContractsResult => {
      const canonicalPair = normalizePairSpecKey(params.pair);
      const spec = getPairSpec(canonicalPair);
      const effLev = clampLeverage(params.leverage);
      const safeMark = Number(params.markPrice) > 0 ? Number(params.markPrice) : 0;
      const safeSlDist =
        typeof params.slDistanceUsd === 'number' && params.slDistanceUsd > 0
          ? params.slDistanceUsd
          : safeMark > 0
          ? safeMark * 0.005
          : 1;
      const availMargin = Math.max(0, Number(params.availableMarginUsd || 0));
      const availEquity = Math.max(availMargin, Number(params.availableEquityUsd ?? availMargin) || 0);

      const resolvedStrategyMode = params.strategyMode ?? readSavedSniperMode();
      const defaultFixedContracts =
        params.defaultFixedContracts ?? resolveStrategyDefaultFixedLots(resolvedStrategyMode);

      const autoRiskMargin = computeAutoRiskMarginContracts({
        pair: canonicalPair,
        availableMarginUsd: availMargin,
        availableEquityUsd: availEquity,
        markPrice: safeMark,
        slDistanceUsd: safeSlDist,
        leverage: effLev,
        maxRiskPerTradePct: config.maxRiskPerTradePct > 0 ? config.maxRiskPerTradePct : 1.0,
        maxMarginUtilPct: 50,
        defaultFixedContracts,
        strategyMode: resolvedStrategyMode,
      });

      const isFixedMode =
        config.capitalAllocationMode === 'fixed_lots' || config.allocationMode === 'fixed_lots';

      if (isFixedMode) {
        const fixedCts = normalizeContractsInput(
          config.lotSizeByPair?.[canonicalPair] ?? config.fixedLots ?? 10,
          canonicalPair,
          10
        );
        const coinQty = computePairCoinQty(fixedCts, canonicalPair);
        const notionalUsd = +(coinQty * safeMark).toFixed(2);
        const requiredMarginUsd = effLev > 0 ? +(notionalUsd / effLev).toFixed(2) : notionalUsd;
        const marginUtilPct = availMargin > 0 ? +((requiredMarginUsd / availMargin) * 100).toFixed(1) : 0;
        const projectedRiskUsd = +(coinQty * safeSlDist).toFixed(2);
        return {
          pair: canonicalPair,
          mode: 'fixed_lots',
          allocationSubMode: 'fixed_lots',
          effectiveContracts: fixedCts,
          riskContracts: autoRiskMargin.riskContracts,
          marginContracts: autoRiskMargin.marginContracts,
          coinQty,
          contractSize: spec.contractSize,
          baseAsset: spec.baseAsset,
          notionalUsd,
          requiredMarginUsd,
          marginUtilPct,
          projectedRiskUsd,
          limitingFactor: 'FIXED_OVERRIDE',
        };
      }

      // Auto Risk-Margin primary mode (with optional $ Risk / % Equity sub-mode sync, always capped at <= 50% margin)
      if (config.allocationMode === 'risk_usd' && safeSlDist > 0 && spec.contractSize > 0) {
        const usdCts = Math.floor(config.fixedRiskUsd / (safeSlDist * spec.contractSize));
        const cappedCts = Math.max(1, Math.min(usdCts, autoRiskMargin.marginContracts));
        const coinQty = computePairCoinQty(cappedCts, canonicalPair);
        const notionalUsd = +(coinQty * safeMark).toFixed(2);
        const requiredMarginUsd = effLev > 0 ? +(notionalUsd / effLev).toFixed(2) : notionalUsd;
        const marginUtilPct = availMargin > 0 ? +((requiredMarginUsd / availMargin) * 100).toFixed(1) : 0;
        return {
          pair: canonicalPair,
          mode: 'risk_margin',
          allocationSubMode: 'risk_usd',
          effectiveContracts: cappedCts,
          riskContracts: Math.max(0, usdCts),
          marginContracts: autoRiskMargin.marginContracts,
          coinQty,
          contractSize: spec.contractSize,
          baseAsset: spec.baseAsset,
          notionalUsd,
          requiredMarginUsd,
          marginUtilPct,
          projectedRiskUsd: +(coinQty * safeSlDist).toFixed(2),
          limitingFactor:
            Math.min(usdCts, autoRiskMargin.marginContracts) < 1
              ? 'MIN_ONE'
              : usdCts <= autoRiskMargin.marginContracts
              ? 'RISK'
              : 'MARGIN',
        };
      }

      if (config.allocationMode === 'risk_pct' && safeMark > 0 && spec.contractSize > 0) {
        const cappedEqPct = Math.min(50, Math.max(0.5, config.equityPercent));
        const eqCts = Math.floor((availEquity * (cappedEqPct / 100) * effLev) / (safeMark * spec.contractSize));
        const cappedCts = Math.max(1, Math.min(eqCts, autoRiskMargin.marginContracts));
        const coinQty = computePairCoinQty(cappedCts, canonicalPair);
        const notionalUsd = +(coinQty * safeMark).toFixed(2);
        const requiredMarginUsd = effLev > 0 ? +(notionalUsd / effLev).toFixed(2) : notionalUsd;
        const marginUtilPct = availMargin > 0 ? +((requiredMarginUsd / availMargin) * 100).toFixed(1) : 0;
        return {
          pair: canonicalPair,
          mode: 'risk_margin',
          allocationSubMode: 'risk_pct',
          effectiveContracts: cappedCts,
          riskContracts: autoRiskMargin.riskContracts,
          marginContracts: autoRiskMargin.marginContracts,
          coinQty,
          contractSize: spec.contractSize,
          baseAsset: spec.baseAsset,
          notionalUsd,
          requiredMarginUsd,
          marginUtilPct,
          projectedRiskUsd: +(coinQty * safeSlDist).toFixed(2),
          limitingFactor:
            Math.min(eqCts, autoRiskMargin.marginContracts) < 1
              ? 'MIN_ONE'
              : 'MARGIN',
        };
      }

      return {
        pair: canonicalPair,
        mode: 'risk_margin',
        allocationSubMode: 'risk_margin',
        effectiveContracts: autoRiskMargin.effectiveContracts,
        riskContracts: autoRiskMargin.riskContracts,
        marginContracts: autoRiskMargin.marginContracts,
        coinQty: autoRiskMargin.coinQty,
        contractSize: autoRiskMargin.contractSize,
        baseAsset: autoRiskMargin.baseAsset,
        notionalUsd: autoRiskMargin.notionalUsd,
        requiredMarginUsd: autoRiskMargin.requiredMarginUsd,
        marginUtilPct: autoRiskMargin.marginUtilPct,
        projectedRiskUsd: autoRiskMargin.projectedRiskUsd,
        limitingFactor: autoRiskMargin.limitingFactor,
      };
    },
    [config, clampLeverage]
  );

  // Unified Execution Lot Resolver respecting Auto Risk-Margin vs per-pair Fixed Lots override
  const resolveSafeExecutionLot = useCallback(
    (params: SafeExecutionLotParams): SafeExecutionLotResult => {
      const canonicalPair = normalizePairSpecKey(params.symbol);
      const spec = getPairSpec(canonicalPair);
      const unit = spec.contractSize;
      const price = params.markPrice > 0 ? params.markPrice : 65000;
      const effLev = clampLeverage(params.leverage);
      const availBal = Math.max(0, Number(params.availableBalance || 0));
      const eq = Math.max(availBal, Number(params.totalEquity || 0));
      const slDist =
        typeof params.stopLossDistance === 'number' && params.stopLossDistance > 0
          ? params.stopLossDistance
          : price * 0.005;
      const mode: LotSizingMode =
        config.capitalAllocationMode === 'fixed_lots' || config.allocationMode === 'fixed_lots'
          ? 'FIXED_LOT'
          : 'RISK_BASED';
      const maxRiskPct = config.maxRiskPerTradePct > 0 ? config.maxRiskPerTradePct : 1;
      const maxAllowedRiskUsd = eq > 0 ? +(eq * (maxRiskPct / 100)).toFixed(2) : 0;

      if (typeof params.overrideLotSize === 'number' && params.overrideLotSize > 0) {
        const overrideCts = normalizeContractsInput(params.overrideLotSize, canonicalPair, 1);
        const overrideCoinQty = computePairCoinQty(overrideCts, canonicalPair);
        const estMargin = params.isOption
          ? +(overrideCts * Math.max(0.25, Number(params.optionMarginPerContractUsd || 10))).toFixed(2)
          : +((overrideCoinQty * price) / effLev).toFixed(2);
        return {
          lotSize: overrideCoinQty,
          requestedLotSize: overrideCoinQty,
          contracts: overrideCts,
          requestedContracts: overrideCts,
          contractUnit: unit,
          lotSizingMode: mode,
          estimatedMarginUsd: estMargin,
          estimatedRiskUsd: +(overrideCoinQty * slDist).toFixed(2),
          maxAllowedRiskUsd,
          wasClamped: false,
        };
      }

      const resolved = resolveEffectiveContractsForPair({
        pair: canonicalPair,
        availableMarginUsd: availBal,
        availableEquityUsd: eq,
        markPrice: price,
        slDistanceUsd: slDist,
        leverage: effLev,
      });

      const finalContracts = resolved.effectiveContracts;
      const finalLot = resolved.coinQty;
      const estimatedMarginUsd = params.isOption
        ? +(finalContracts * Math.max(0.25, Number(params.optionMarginPerContractUsd || 10))).toFixed(2)
        : resolved.requiredMarginUsd;

      return {
        lotSize: finalLot,
        requestedLotSize: finalLot,
        contracts: finalContracts,
        requestedContracts: finalContracts,
        contractUnit: unit,
        lotSizingMode: mode,
        estimatedMarginUsd,
        estimatedRiskUsd: resolved.projectedRiskUsd,
        maxAllowedRiskUsd,
        wasClamped:
          resolved.limitingFactor === 'MARGIN' ||
          resolved.limitingFactor === 'RISK' ||
          resolved.limitingFactor === 'EXPOSURE' ||
          resolved.limitingFactor === 'LIQUIDITY' ||
          resolved.limitingFactor === 'VOLATILITY',
        clampReason:
          resolved.limitingFactor === 'MARGIN'
            ? `Auto Risk-Margin 50% Cap: ${finalContracts} cts (${resolved.marginUtilPct.toFixed(1)}% util)`
            : resolved.limitingFactor === 'RISK' || resolved.limitingFactor === 'VOLATILITY'
            ? `Risk Cap (${maxRiskPct}%): ${finalContracts} cts`
            : resolved.limitingFactor === 'EXPOSURE'
            ? `Exposure Cap: ${finalContracts} cts`
            : resolved.limitingFactor === 'LIQUIDITY'
            ? `Liquidity Cap: ${finalContracts} cts`
            : undefined,
        clampSource:
          resolved.limitingFactor === 'MARGIN'
            ? 'MARGIN'
            : resolved.limitingFactor === 'RISK' || resolved.limitingFactor === 'VOLATILITY'
            ? 'MAX_RISK_PCT'
            : resolved.limitingFactor === 'EXPOSURE'
            ? 'MARGIN'
            : undefined,
      };
    },
    [config, clampLeverage, resolveEffectiveContractsForPair]
  );

  // Dynamic coin lot size calculator backed directly by resolveEffectiveContractsForPair (never multiplies integers by 1000)
  const calculateLotSize = useCallback(
    (
      symbol: string,
      markPrice: number,
      stopLossDistance?: number,
      availableBalance: number = 1000,
      customLeverage?: number
    ): number => {
      const resolved = resolveEffectiveContractsForPair({
        pair: symbol,
        availableMarginUsd: availableBalance,
        availableEquityUsd: availableBalance,
        markPrice,
        slDistanceUsd: stopLossDistance,
        leverage: customLeverage,
      });
      return resolved.coinQty;
    },
    [resolveEffectiveContractsForPair]
  );

  // Margin Requirement: (Lot Size * Mark Price) / Leverage
  const getMarginRequirement = useCallback(
    (lotSize: number, markPrice: number, customLeverage?: number): number => {
      const lev = customLeverage || config.globalLeverage || config.leverage || 10;
      const price = markPrice > 0 ? markPrice : 81702.50;
      return (lotSize * price) / lev;
    },
    [config.globalLeverage, config.leverage]
  );

  // Expected dollar per point movement: ($1 move in asset price = Lot Size in USD)
  const getPointValue = useCallback((lotSize: number): number => {
    return Math.max(0.001, lotSize);
  }, []);

  // 4-Stage Profit Ladder payout calculator (calculates true net profit after deducting fees, GST, and slippage)
  const getLadderPayouts = useCallback(
    (
      entryPrice: number,
      targets: { tp1: number; tp2: number; tp3: number; tp4: number },
      lotSize: number,
      isShort: boolean = false
    ) => {
      const entry = entryPrice > 0 ? entryPrice : 81702.50;
      const netLevels = calculateNetLadderPayouts(entry, targets, lotSize, isShort);

      return {
        tp1Payout: netLevels.tp1Net,
        tp2Payout: netLevels.tp2Net,
        tp3Payout: netLevels.tp3Net,
        tp4Payout: netLevels.tp4Net,
        tp1Gross: netLevels.tp1Gross,
        tp1Net: netLevels.tp1Net,
        tp2Gross: netLevels.tp2Gross,
        tp2Net: netLevels.tp2Net,
        tp3Gross: netLevels.tp3Gross,
        tp3Net: netLevels.tp3Net,
        tp4Gross: netLevels.tp4Gross,
        tp4Net: netLevels.tp4Net,
      };
    },
    []
  );

  // Auto-fit Lot Size to safely consume at most 50% green cap of available margin
  const autoFitLotToMaxMargin = useCallback(
    (availableBalance: number, markPrice: number, customLeverage?: number): number => {
      const lev = customLeverage || config.globalLeverage || config.leverage || 10;
      const price = markPrice > 0 ? markPrice : 81702.50;
      const safeMargin = Math.max(1, availableBalance * 0.50);
      const btcUnit = getPairSpec('BTCUSD').contractSize;
      const safeContracts = Math.max(1, Math.min(10000, Math.floor((safeMargin * lev) / (price * btcUnit))));
      updateConfig(
        (prev) => ({
          ...prev,
          capitalAllocationMode: 'fixed_lots',
          allocationMode: 'fixed_lots',
          fixedLots: safeContracts,
          fixedLot: safeContracts,
          defaultLotSize: safeContracts,
          lotSizeByPair: {
            ...prev.lotSizeByPair,
            BTCUSD: safeContracts,
          },
          sizingMethod: 'FIXED_LOT',
          lotSizingMode: 'FIXED_LOT',
        }),
        { persistServer: true, immediate: true }
      );
      return safeContracts;
    },
    [config.globalLeverage, config.leverage, updateConfig]
  );

  // Auto-scale lot size & contract count respecting FIXED_LOT vs equity cap
  const autoScaleToEquityCap = useCallback(
    (params: EquitySafeLotParams): EquitySafeLotResult => {
      const cleanSym = String(params.symbol || 'BTCUSDT').toUpperCase();
      const price =
        params.markPrice > 0
          ? params.markPrice
          : cleanSym.startsWith('ETH')
          ? 3200
          : cleanSym.startsWith('SOL')
          ? 180
          : 81702.5;
      const effectiveLev = clampLeverage(params.leverage);
      const safeBalance = Math.max(0, Number(params.availableBalance || 0));
      const capPct =
        typeof params.maxEquityPct === 'number' && params.maxEquityPct > 0
          ? Math.min(0.95, params.maxEquityPct)
          : 0.95;
      const maxAllowedMarginUsd = +(safeBalance * capPct).toFixed(2);
      const step = getContractUnitForSymbol(cleanSym);

      if (params.isOption) {
        const legs = Math.max(1, Math.round(params.legsCount || 2));
        const desiredOptionLot =
          params.requestedLotSize && params.requestedLotSize > 0
            ? params.requestedLotSize
            : config.defaultLotSize || 0.1;

        const contractMult = getPairSpec(cleanSym).contractSize;
        const premUsd =
          params.optionPremiumUsd && params.optionPremiumUsd > 0 ? params.optionPremiumUsd : price * 0.012;
        const marginPerContract = Math.max(
          0.5,
          +((price * contractMult * 0.06) / Math.max(1, effectiveLev) + premUsd * contractMult * 0.35).toFixed(2)
        );

        const desiredContractsTotal = Math.max(1, Math.round(desiredOptionLot / contractMult));
        const desiredEstMargin = +(desiredContractsTotal * marginPerContract * Math.min(2, legs * 0.65)).toFixed(2);

        if (safeBalance <= 0) {
          return {
            lotSize: desiredOptionLot,
            contracts: desiredContractsTotal,
            estimatedMarginUsd: desiredEstMargin,
            maxAllowedMarginUsd: 0,
            wasScaled: false,
          };
        }

        if (desiredEstMargin <= maxAllowedMarginUsd) {
          return {
            lotSize: +desiredOptionLot.toFixed(4),
            contracts: desiredContractsTotal,
            estimatedMarginUsd: desiredEstMargin,
            maxAllowedMarginUsd,
            wasScaled: false,
          };
        }

        const safeContracts = Math.max(
          1,
          Math.floor(maxAllowedMarginUsd / (marginPerContract * Math.min(2, legs * 0.65)))
        );
        const scaledLotRaw = +(safeContracts * contractMult).toFixed(4);
        const estMargin = +(safeContracts * marginPerContract * Math.min(2, legs * 0.65)).toFixed(2);

        return {
          lotSize: scaledLotRaw,
          contracts: safeContracts,
          estimatedMarginUsd: estMargin,
          maxAllowedMarginUsd,
          wasScaled: true,
          scaleReason: `Option size clamped ${desiredContractsTotal} → ${safeContracts} cts ($${maxAllowedMarginUsd.toFixed(2)} margin cap)`,
        };
      }

      // Perpetual Futures
      const desiredLot =
        params.requestedLotSize && params.requestedLotSize > 0
          ? params.requestedLotSize
          : calculateLotSize(cleanSym, price, undefined, safeBalance || 1000, effectiveLev);
      const desiredMargin = +((desiredLot * price) / effectiveLev).toFixed(2);
      const desiredContracts = Math.max(1, Math.round(desiredLot / step));

      if (safeBalance <= 0 || desiredMargin <= maxAllowedMarginUsd) {
        return {
          lotSize: desiredLot,
          contracts: desiredContracts,
          estimatedMarginUsd: desiredMargin,
          maxAllowedMarginUsd,
          wasScaled: false,
        };
      }

      const maxNotional = maxAllowedMarginUsd * effectiveLev;
      const scaledLot = floorLotToUnit(maxNotional / price, step);
      const scaledContracts = Math.max(1, Math.round(scaledLot / step));
      const estMargin = +((scaledLot * price) / effectiveLev).toFixed(2);

      return {
        lotSize: scaledLot,
        contracts: scaledContracts,
        estimatedMarginUsd: estMargin,
        maxAllowedMarginUsd,
        wasScaled: true,
        scaleReason: `Margin Clamp: ${desiredLot} → ${scaledLot} (${scaledContracts} cts @ ${effectiveLev}x · $${maxAllowedMarginUsd.toFixed(2)} cap)`,
      };
    },
    [clampLeverage, calculateLotSize, config.defaultLotSize]
  );

  const riskSettings = useMemo(() => toRiskSettingsObject(config), [config]);

  const value = useMemo(
    () => ({
      config,
      riskSettings,
      capitalAllocationMode: config.capitalAllocationMode,
      allocationMode: config.allocationMode,
      sizingMethod: config.sizingMethod,
      lotSizingMode: config.lotSizingMode,
      lotSizeByPair: config.lotSizeByPair,
      fixedLots: config.fixedLots,
      fixedLot: config.defaultLotSize,
      defaultLotSize: config.defaultLotSize,
      fixedRiskUsd: config.fixedRiskUsd,
      equityPercent: config.equityPercent,
      maxRiskPerTradePct: config.maxRiskPerTradePct,
      maxDailyLossPct: config.maxDailyLossPct,
      leverage: config.globalLeverage,
      globalLeverage: config.globalLeverage,
      defaultLeverage: config.globalLeverage,
      maxLeverageCap: config.maxLeverageCap,
      marginMode: config.marginMode,
      leverageSyncLocked: config.leverageSyncLocked,
      lastServerSyncAt,
      setCapitalAllocationMode,
      setAllocationMode,
      setSizingMethod,
      setLotSizingMode,
      setPairFixedContracts,
      getPairFixedContracts,
      resetToAutoRiskMargin,
      resolveEffectiveContractsForPair,
      setFixedLots,
      setFixedLot,
      setDefaultLotSize,
      setFixedRiskUsd,
      setEquityPercent,
      setMaxRiskPerTradePct,
      setMaxDailyLossPct,
      setLeverage,
      setGlobalLeverage,
      setMaxLeverageCap,
      setMarginMode,
      setLeverageSyncLocked,
      applyGlobalLeverageConfig,
      updateRiskSettings,
      hydrateFromServerConfig,
      clampLeverage,
      getContractUnitValue,
      getContractsCount,
      resolveSafeExecutionLot,
      calculateLotSize,
      getMarginRequirement,
      getPointValue,
      getLadderPayouts,
      autoFitLotToMaxMargin,
      autoScaleToEquityCap,
    }),
    [
      config,
      riskSettings,
      lastServerSyncAt,
      setCapitalAllocationMode,
      setAllocationMode,
      setSizingMethod,
      setLotSizingMode,
      setPairFixedContracts,
      getPairFixedContracts,
      resetToAutoRiskMargin,
      resolveEffectiveContractsForPair,
      setFixedLots,
      setFixedLot,
      setDefaultLotSize,
      setFixedRiskUsd,
      setEquityPercent,
      setMaxRiskPerTradePct,
      setMaxDailyLossPct,
      setLeverage,
      setGlobalLeverage,
      setMaxLeverageCap,
      setMarginMode,
      setLeverageSyncLocked,
      applyGlobalLeverageConfig,
      updateRiskSettings,
      hydrateFromServerConfig,
      clampLeverage,
      getContractUnitValue,
      getContractsCount,
      resolveSafeExecutionLot,
      calculateLotSize,
      getMarginRequirement,
      getPointValue,
      getLadderPayouts,
      autoFitLotToMaxMargin,
      autoScaleToEquityCap,
    ]
  );

  return <CapitalAllocationContext.Provider value={value}>{children}</CapitalAllocationContext.Provider>;
};

export const useCapitalAllocation = (): CapitalAllocationContextType => {
  const ctx = useContext(CapitalAllocationContext);
  if (!ctx) {
    return {
      config: DEFAULT_CONFIG,
      riskSettings: toRiskSettingsObject(DEFAULT_CONFIG),
      capitalAllocationMode: DEFAULT_CONFIG.capitalAllocationMode,
      allocationMode: DEFAULT_CONFIG.allocationMode,
      sizingMethod: DEFAULT_CONFIG.sizingMethod,
      lotSizingMode: DEFAULT_CONFIG.lotSizingMode,
      lotSizeByPair: DEFAULT_CONFIG.lotSizeByPair,
      fixedLots: DEFAULT_CONFIG.fixedLots,
      fixedLot: DEFAULT_CONFIG.defaultLotSize,
      defaultLotSize: DEFAULT_CONFIG.defaultLotSize,
      fixedRiskUsd: DEFAULT_CONFIG.fixedRiskUsd,
      equityPercent: DEFAULT_CONFIG.equityPercent,
      maxRiskPerTradePct: DEFAULT_CONFIG.maxRiskPerTradePct,
      maxDailyLossPct: DEFAULT_CONFIG.maxDailyLossPct,
      leverage: DEFAULT_CONFIG.globalLeverage,
      globalLeverage: DEFAULT_CONFIG.globalLeverage,
      defaultLeverage: DEFAULT_CONFIG.globalLeverage,
      maxLeverageCap: DEFAULT_CONFIG.maxLeverageCap,
      marginMode: DEFAULT_CONFIG.marginMode,
      leverageSyncLocked: DEFAULT_CONFIG.leverageSyncLocked,
      lastServerSyncAt: null,
      setCapitalAllocationMode: () => {},
      setAllocationMode: () => {},
      setSizingMethod: () => {},
      setLotSizingMode: () => {},
      setPairFixedContracts: () => {},
      getPairFixedContracts: (pair) =>
        DEFAULT_CONFIG.lotSizeByPair[normalizePairSpecKey(pair)] ?? 10,
      resetToAutoRiskMargin: () => {},
      resolveEffectiveContractsForPair: (p) => {
        const strategyMode = p.strategyMode ?? readSavedSniperMode();
        const defaultFixedContracts =
          p.defaultFixedContracts ?? resolveStrategyDefaultFixedLots(strategyMode);
        const res = computeAutoRiskMarginContracts({
          pair: p.pair,
          availableMarginUsd: p.availableMarginUsd,
          availableEquityUsd: p.availableEquityUsd,
          markPrice: p.markPrice,
          slDistanceUsd: p.slDistanceUsd || p.markPrice * 0.005,
          leverage: p.leverage || 10,
          maxRiskPerTradePct: DEFAULT_CONFIG.maxRiskPerTradePct,
          maxMarginUtilPct: 50,
          defaultFixedContracts,
          strategyMode,
        });
        return {
          ...res,
          mode: 'risk_margin',
          allocationSubMode: 'risk_margin',
        };
      },
      setFixedLots: () => {},
      setFixedLot: () => {},
      setDefaultLotSize: () => {},
      setFixedRiskUsd: () => {},
      setEquityPercent: () => {},
      setMaxRiskPerTradePct: () => {},
      setMaxDailyLossPct: () => {},
      setLeverage: () => {},
      setGlobalLeverage: () => {},
      setMaxLeverageCap: () => {},
      setMarginMode: () => {},
      setLeverageSyncLocked: () => {},
      applyGlobalLeverageConfig: () => {},
      updateRiskSettings: () => {},
      hydrateFromServerConfig: () => {},
      clampLeverage: (lev) =>
        Math.max(1, Math.min(DEFAULT_CONFIG.maxLeverageCap, Math.round(lev || DEFAULT_CONFIG.globalLeverage))),
      getContractUnitValue: (sym) => getPairSpec(sym).contractSize,
      getContractsCount: (sym, lot) => normalizeContractsInput(lot, sym, 1),
      resolveSafeExecutionLot: (p) => {
        const strategyMode = readSavedSniperMode();
        const res = computeAutoRiskMarginContracts({
          pair: p.symbol,
          availableMarginUsd: p.availableBalance,
          availableEquityUsd: p.totalEquity ?? p.availableBalance,
          markPrice: p.markPrice || 65000,
          slDistanceUsd: p.stopLossDistance || (p.markPrice || 65000) * 0.005,
          leverage: p.leverage || 10,
          maxRiskPerTradePct: DEFAULT_CONFIG.maxRiskPerTradePct,
          maxMarginUtilPct: 50,
          defaultFixedContracts: resolveStrategyDefaultFixedLots(strategyMode),
          strategyMode,
        });
        return {
          lotSize: res.coinQty,
          requestedLotSize: res.coinQty,
          contracts: res.effectiveContracts,
          requestedContracts: res.effectiveContracts,
          contractUnit: res.contractSize,
          lotSizingMode: 'RISK_BASED',
          estimatedMarginUsd: res.requiredMarginUsd,
          estimatedRiskUsd: res.projectedRiskUsd,
          maxAllowedRiskUsd: +((p.totalEquity ?? p.availableBalance) * 0.01).toFixed(2),
          wasClamped: false,
        };
      },
      calculateLotSize: (sym) => computePairCoinQty(10, sym),
      getMarginRequirement: (lot, price, lev) => (lot * price) / (lev || 10),
      getPointValue: (lot) => lot,
      getLadderPayouts: () => ({ tp1Payout: 12.5, tp2Payout: 25.0, tp3Payout: 37.5, tp4Payout: 50.0 }),
      autoFitLotToMaxMargin: () => DEFAULT_CONFIG.fixedLots,
      autoScaleToEquityCap: (p) => {
        const lev = p.leverage || 10;
        const unit = getPairSpec(p.symbol).contractSize;
        const cts = DEFAULT_CONFIG.fixedLots;
        const lot = computePairCoinQty(cts, p.symbol);
        return {
          lotSize: lot,
          contracts: cts,
          estimatedMarginUsd: +((lot * p.markPrice) / lev).toFixed(2),
          maxAllowedMarginUsd: +((p.availableBalance || 0) * (p.maxEquityPct ?? 0.95)).toFixed(2),
          wasScaled: false,
        };
      },
    };
  }
  return ctx;
};

export const useRiskSettings = useCapitalAllocation;

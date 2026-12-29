export type ChartPresetId =
  | 'CUSTOM'
  | 'MICRO_15'
  | 'SNAPBACK_25'
  | 'SWING_50'
  | 'SMC_FVG_SWEEP'
  | 'TREND_SR_WEEKLY_OUTLOOK';

export interface ChartOverlayPreferences {
  showEma7d: boolean;
  showEma9: boolean;
  showEma21: boolean;
  showEma50: boolean;
  showEma200: boolean;
  showVwap: boolean;
  showBollinger: boolean;
  showCpr: boolean;
  showVirginCpr: boolean;
  showCamarilla: boolean;
  showVpvr: boolean;
  showPatterns: boolean;
  showFib: boolean;
  showVolume: boolean;
  showRsi: boolean;
  showSqueezeMomentum?: boolean;
  showSentimentTrend: boolean;
  showFvg: boolean;
  showCrtSweeps: boolean;
  showLiveOrders: boolean;
  showBosChoch: boolean;
  showStructureSwings: boolean;
  showLiquidityCritical: boolean;
  showOrderBlocks: boolean;
  showDisplacement: boolean;
  // Independent toggles for Trend & S/R | Next Week Outlook preset
  showAutoTrendlines?: boolean;
  showSrZones?: boolean;
  showSupplyDemandZones?: boolean;
  showWeeklyPivots?: boolean;
  showPrevWeekExtremes?: boolean;
  showWeeklyOutlook?: boolean;
  showBreakoutRetest?: boolean;
  showWeeklyPriceAlerts?: boolean;
}

export interface StrategyChartPresetDefinition {
  id: Exclude<ChartPresetId, 'CUSTOM'>;
  label: string;
  shortLabel: string;
  timeframe: '5m' | '15m' | '1h' | '4h' | '1d';
  description: string;
  overlays: Partial<ChartOverlayPreferences>;
}

/**
 * Presentation-only chart presets. They NEVER alter strategy math, targets,
 * Profit Ladder rules, Auto Mode, or execution logic.
 */
export const STRATEGY_CHART_PRESETS: StrategyChartPresetDefinition[] = [
  {
    id: 'MICRO_15',
    label: 'MICRO $15',
    shortLabel: '$15 Micro',
    timeframe: '5m',
    description: 'EMA 9 · EMA 21 · VWAP · Daily CPR · Volume · Live Orders & TP/SL',
    overlays: {
      showEma7d: false,
      showEma9: true,
      showEma21: true,
      showEma50: false,
      showEma200: false,
      showVwap: true,
      showBollinger: false,
      showCpr: true,
      showVirginCpr: false,
      showCamarilla: false,
      showVpvr: false,
      showPatterns: false,
      showFib: false,
      showVolume: true,
      showRsi: false,
      showSentimentTrend: false,
      showFvg: false,
      showCrtSweeps: false,
      showLiveOrders: true,
      showBosChoch: false,
      showStructureSwings: false,
      showLiquidityCritical: false,
      showOrderBlocks: false,
      showDisplacement: false,
      showAutoTrendlines: false,
      showSrZones: false,
      showSupplyDemandZones: false,
      showWeeklyPivots: false,
      showPrevWeekExtremes: false,
      showWeeklyOutlook: false,
      showBreakoutRetest: false,
      showWeeklyPriceAlerts: false,
    },
  },
  {
    id: 'SNAPBACK_25',
    label: '$25 PA SNIPER',
    shortLabel: '$25 PA',
    timeframe: '5m',
    description: 'Pure Price Action · BOS/CHoCH · Sweeps · FVG · Displacement · Swings · Live Orders & TP/SL',
    overlays: {
      showEma7d: false,
      showEma9: false,
      showEma21: false,
      showEma50: false,
      showEma200: false,
      showVwap: false,
      showBollinger: false,
      showCpr: false,
      showVirginCpr: false,
      showCamarilla: false,
      showVpvr: false,
      showPatterns: false,
      showFib: false,
      showVolume: false,
      showRsi: false,
      showSentimentTrend: false,
      showFvg: true,
      showCrtSweeps: false,
      showLiveOrders: true,
      showBosChoch: true,
      showStructureSwings: true,
      showLiquidityCritical: true,
      showOrderBlocks: false,
      showDisplacement: true,
      showAutoTrendlines: false,
      showSrZones: false,
      showSupplyDemandZones: false,
      showWeeklyPivots: false,
      showPrevWeekExtremes: false,
      showWeeklyOutlook: false,
      showBreakoutRetest: false,
      showWeeklyPriceAlerts: false,
    },
  },
  {
    id: 'SWING_50',
    label: 'SWING $50',
    shortLabel: '$50 Swing',
    timeframe: '15m',
    description: 'EMA 9/21/50 · BOS/CHoCH · Swings · Live Orders & TP/SL',
    overlays: {
      showEma7d: false,
      showEma9: true,
      showEma21: true,
      showEma50: true,
      showEma200: false,
      showVwap: false,
      showBollinger: false,
      showCpr: false,
      showVirginCpr: false,
      showCamarilla: false,
      showVpvr: false,
      showPatterns: false,
      showFib: false,
      showVolume: false,
      showRsi: false,
      showSentimentTrend: false,
      showFvg: false,
      showCrtSweeps: false,
      showLiveOrders: true,
      showBosChoch: true,
      showStructureSwings: true,
      showLiquidityCritical: false,
      showOrderBlocks: false,
      showDisplacement: false,
      showAutoTrendlines: false,
      showSrZones: false,
      showSupplyDemandZones: false,
      showWeeklyPivots: false,
      showPrevWeekExtremes: false,
      showWeeklyOutlook: false,
      showBreakoutRetest: false,
      showWeeklyPriceAlerts: false,
    },
  },
  {
    id: 'SMC_FVG_SWEEP',
    label: 'SMC FVG SWEEP',
    shortLabel: 'SMC FVG',
    timeframe: '5m',
    description: 'FVG (50% CE) · Liquidity & Sweeps · Order Blocks · BOS/CHoCH · Live Orders & TP/SL',
    overlays: {
      showEma7d: false,
      showEma9: false,
      showEma21: false,
      showEma50: false,
      showEma200: false,
      showVwap: false,
      showBollinger: false,
      showCpr: false,
      showVirginCpr: false,
      showCamarilla: false,
      showVpvr: false,
      showPatterns: false,
      showFib: false,
      showVolume: false,
      showRsi: false,
      showSentimentTrend: false,
      showFvg: true,
      showCrtSweeps: false,
      showLiveOrders: true,
      showBosChoch: true,
      showStructureSwings: false,
      showLiquidityCritical: true,
      showOrderBlocks: true,
      showDisplacement: false,
      showAutoTrendlines: false,
      showSrZones: false,
      showSupplyDemandZones: false,
      showWeeklyPivots: false,
      showPrevWeekExtremes: false,
      showWeeklyOutlook: false,
      showBreakoutRetest: false,
      showWeeklyPriceAlerts: false,
    },
  },
  {
    id: 'TREND_SR_WEEKLY_OUTLOOK',
    label: 'Trend & S/R | Next Week Outlook',
    shortLabel: 'Weekly Outlook',
    timeframe: '1d',
    description: 'Auto Trendlines · ATR S/R Zones (Top 3) · Supply/Demand · Weekly Pivots (PP/R1-R3/S1-S3) · PWH/PWL · HH/HL/LH/LL · Bullish/Bearish/Sideways Next Week Scenario Outlook (Visual Only)',
    overlays: {
      showEma7d: false,
      showEma9: false,
      showEma21: false,
      showEma50: false,
      showEma200: false,
      showVwap: false,
      showBollinger: false,
      showCpr: false,
      showVirginCpr: false,
      showCamarilla: false,
      showVpvr: false,
      showPatterns: false,
      showFib: false,
      showVolume: true,
      showRsi: false,
      showSentimentTrend: false,
      showFvg: false,
      showCrtSweeps: false,
      showLiveOrders: true,
      showBosChoch: false,
      showStructureSwings: true,
      showLiquidityCritical: false,
      showOrderBlocks: false,
      showDisplacement: false,
      showAutoTrendlines: true,
      showSrZones: true,
      showSupplyDemandZones: true,
      showWeeklyPivots: true,
      showPrevWeekExtremes: true,
      showWeeklyOutlook: true,
      showBreakoutRetest: true,
      showWeeklyPriceAlerts: true,
    },
  },
];

export function resolveChartPresetForStrategy(
  strategyMode?: string | null
): StrategyChartPresetDefinition {
  const s = String(strategyMode || '').trim().toUpperCase();
  let presetId: Exclude<ChartPresetId, 'CUSTOM'> = 'SWING_50';
  if (s === 'SMC_FVG_SWEEP' || s.includes('SMC') || s.includes('FVG')) {
    presetId = 'SMC_FVG_SWEEP';
  } else if (
    s === 'EMA_9_21_MOMENTUM_5M' ||
    s === 'MICRO_15' ||
    s === 'TIER_15' ||
    s === 'PERP_MICRO_15' ||
    s.includes('$15') ||
    s.includes('EMA_9_21')
  ) {
    presetId = 'MICRO_15';
  } else if (
    s === 'PA_SNIPER_25' ||
    s === 'PERP_PA_SNIPER_25' ||
    s.includes('PA_SNIPER') ||
    s.includes('PA SNIPER')
  ) {
    return {
      id: 'SNAPBACK_25',
      label: '$25 PA SNIPER',
      shortLabel: '$25 PA',
      timeframe: '5m',
      description: 'Pure Price Action · BOS/CHoCH · Liquidity Sweeps · FVG · Displacement · Swings · Live Orders & TP/SL',
      overlays: {
        showEma7d: false,
        showEma9: false,
        showEma21: false,
        showEma50: false,
        showEma200: false,
        showVwap: false,
        showBollinger: false,
        showCpr: false,
        showVirginCpr: false,
        showCamarilla: false,
        showVpvr: false,
        showPatterns: false,
        showFib: false,
        showVolume: false,
        showRsi: false,
        showSentimentTrend: false,
        showFvg: true,
        showCrtSweeps: false,
        showLiveOrders: true,
        showBosChoch: true,
        showStructureSwings: true,
        showLiquidityCritical: true,
        showOrderBlocks: false,
        showDisplacement: true,
        showAutoTrendlines: false,
        showSrZones: false,
        showSupplyDemandZones: false,
        showWeeklyPivots: false,
        showPrevWeekExtremes: false,
        showWeeklyOutlook: false,
        showBreakoutRetest: false,
        showWeeklyPriceAlerts: false,
      },
    };
  } else if (
    s === 'CAMARILLA_SNAPBACK_25' ||
    s === 'SNAPBACK_25' ||
    s === 'MICRO_25' ||
    s === 'TIER_25' ||
    s === 'PERP_CAMARILLA_25' ||
    s.includes('$25') ||
    s.includes('CAMARILLA')
  ) {
    presetId = 'SNAPBACK_25';
  }
  return (
    STRATEGY_CHART_PRESETS.find((p) => p.id === presetId) ?? STRATEGY_CHART_PRESETS[2]
  );
}

export const CHART_OVERLAY_PREFS_KEY = 'deltaai_chart_overlay_prefs_v1';
export const CHART_PRESET_KEY = 'deltaai_chart_preset_v1';
export const CHART_PRESET_BY_PAIR_KEY = 'deltaai_chart_preset_by_pair_v1';
export const CHART_OVERLAY_PREFS_BY_PAIR_KEY = 'deltaai_chart_overlay_prefs_by_pair_v1';

function isValidPresetId(val: unknown): val is ChartPresetId {
  return (
    val === 'CUSTOM' ||
    val === 'MICRO_15' ||
    val === 'SNAPBACK_25' ||
    val === 'SWING_50' ||
    val === 'SMC_FVG_SWEEP' ||
    val === 'TREND_SR_WEEKLY_OUTLOOK'
  );
}

function normPair(symbol?: string | null): string {
  return String(symbol || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
}

export function loadSavedChartOverlayPrefs(): Partial<ChartOverlayPreferences> | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    const raw = window.localStorage.getItem(CHART_OVERLAY_PREFS_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    return parsed as Partial<ChartOverlayPreferences>;
  } catch {
    return null;
  }
}

export function saveChartOverlayPrefs(prefs: ChartOverlayPreferences): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(CHART_OVERLAY_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // ignore storage quota errors
  }
}

export function loadSavedChartPreset(): ChartPresetId {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return 'CUSTOM';
    const val = window.localStorage.getItem(CHART_PRESET_KEY);
    return isValidPresetId(val) ? val : 'CUSTOM';
  } catch {
    return 'CUSTOM';
  }
}

export function saveChartPreset(presetId: ChartPresetId): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(CHART_PRESET_KEY, presetId);
  } catch {
    // ignore storage quota errors
  }
}

/**
 * Per-pair preset persistence (independent across BTCUSD, ETHUSD, SOLUSD, XRPUSD, etc.)
 */
export function loadSavedChartPresetForSymbol(symbol?: string | null): ChartPresetId {
  const key = normPair(symbol);
  try {
    if (typeof window === 'undefined' || !window.localStorage) return 'CUSTOM';
    if (key) {
      const raw = window.localStorage.getItem(CHART_PRESET_BY_PAIR_KEY);
      if (raw) {
        const map = JSON.parse(raw) as Record<string, unknown>;
        if (map && typeof map === 'object' && isValidPresetId(map[key])) {
          return map[key] as ChartPresetId;
        }
      }
    }
    return loadSavedChartPreset();
  } catch {
    return 'CUSTOM';
  }
}

export function saveChartPresetForSymbol(symbol: string | null | undefined, presetId: ChartPresetId): void {
  const key = normPair(symbol);
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    saveChartPreset(presetId);
    if (!key) return;
    const raw = window.localStorage.getItem(CHART_PRESET_BY_PAIR_KEY);
    const map = raw ? (JSON.parse(raw) as Record<string, ChartPresetId>) : {};
    map[key] = presetId;
    window.localStorage.setItem(CHART_PRESET_BY_PAIR_KEY, JSON.stringify(map));
  } catch {
    // ignore storage quota errors
  }
}

export function loadSavedChartOverlayPrefsForSymbol(
  symbol?: string | null
): Partial<ChartOverlayPreferences> | null {
  const key = normPair(symbol);
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    if (key) {
      const raw = window.localStorage.getItem(CHART_OVERLAY_PREFS_BY_PAIR_KEY);
      if (raw) {
        const map = JSON.parse(raw) as Record<string, Partial<ChartOverlayPreferences>>;
        if (map && typeof map === 'object' && map[key] && typeof map[key] === 'object') {
          return map[key];
        }
      }
    }
    return loadSavedChartOverlayPrefs();
  } catch {
    return null;
  }
}

export function saveChartOverlayPrefsForSymbol(
  symbol: string | null | undefined,
  prefs: ChartOverlayPreferences
): void {
  const key = normPair(symbol);
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    saveChartOverlayPrefs(prefs);
    if (!key) return;
    const raw = window.localStorage.getItem(CHART_OVERLAY_PREFS_BY_PAIR_KEY);
    const map = raw ? (JSON.parse(raw) as Record<string, ChartOverlayPreferences>) : {};
    map[key] = prefs;
    window.localStorage.setItem(CHART_OVERLAY_PREFS_BY_PAIR_KEY, JSON.stringify(map));
  } catch {
    // ignore storage quota errors
  }
}

export type ChartPresetId =
  | 'CUSTOM'
  | 'MICRO_15'
  | 'SNAPBACK_25'
  | 'SWING_50'
  | 'SMC_FVG_SWEEP';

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
  showSentimentTrend: boolean;
  showFvg: boolean;
  showCrtSweeps: boolean;
  showLiveOrders: boolean;
  showBosChoch: boolean;
  showStructureSwings: boolean;
  showLiquidityCritical: boolean;
  showOrderBlocks: boolean;
  showDisplacement: boolean;
}

export interface StrategyChartPresetDefinition {
  id: Exclude<ChartPresetId, 'CUSTOM'>;
  label: string;
  shortLabel: string;
  timeframe: '5m' | '15m' | '1h';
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
    description: '5M · EMA 9/21 · CPR · Structure · Volume · Entry/SL',
    overlays: {
      showEma7d: false,
      showEma9: true,
      showEma21: true,
      showEma50: false,
      showEma200: false,
      showVwap: true,
      showCpr: true,
      showVirginCpr: false,
      showCamarilla: false,
      showFib: false,
      showVolume: true,
      showRsi: false,
      showFvg: false,
      showBosChoch: true,
      showStructureSwings: true,
      showLiquidityCritical: false,
      showOrderBlocks: false,
      showDisplacement: false,
      showLiveOrders: true,
      showPatterns: false,
      showBollinger: false,
      showVpvr: false,
      showCrtSweeps: false,
      showSentimentTrend: false,
    },
  },
  {
    id: 'SNAPBACK_25',
    label: 'SNAPBACK $25',
    shortLabel: '$25 Snap',
    timeframe: '5m',
    description: '5M · Camarilla H3/L3 · RSI · Liquidity Sweeps · Patterns',
    overlays: {
      showEma7d: false,
      showEma9: false,
      showEma21: true,
      showEma50: false,
      showEma200: false,
      showVwap: true,
      showCpr: false,
      showVirginCpr: true,
      showCamarilla: true,
      showFib: false,
      showVolume: true,
      showRsi: true,
      showFvg: false,
      showBosChoch: false,
      showStructureSwings: true,
      showLiquidityCritical: true,
      showOrderBlocks: false,
      showDisplacement: false,
      showLiveOrders: true,
      showPatterns: true,
      showBollinger: false,
      showVpvr: false,
      showCrtSweeps: true,
      showSentimentTrend: false,
    },
  },
  {
    id: 'SWING_50',
    label: 'SWING $50',
    shortLabel: '$50 Swing',
    timeframe: '15m',
    description: '15M · EMA 21/50/200 · Fibonacci · BOS/CHoCH · OB · Volume',
    overlays: {
      showEma7d: true,
      showEma9: false,
      showEma21: true,
      showEma50: true,
      showEma200: true,
      showVwap: false,
      showCpr: false,
      showVirginCpr: false,
      showCamarilla: false,
      showFib: true,
      showVolume: true,
      showRsi: false,
      showFvg: false,
      showBosChoch: true,
      showStructureSwings: true,
      showLiquidityCritical: false,
      showOrderBlocks: true,
      showDisplacement: false,
      showLiveOrders: true,
      showPatterns: false,
      showBollinger: false,
      showVpvr: false,
      showCrtSweeps: false,
      showSentimentTrend: false,
    },
  },
  {
    id: 'SMC_FVG_SWEEP',
    label: 'SMC FVG SWEEP',
    shortLabel: 'SMC FVG',
    timeframe: '5m',
    description: '5M · Liquidity & Sweeps · FVG 50% CE · BOS/CHoCH · OB · Disp',
    overlays: {
      showEma7d: false,
      showEma9: false,
      showEma21: false,
      showEma50: false,
      showEma200: false,
      showVwap: false,
      showCpr: false,
      showVirginCpr: false,
      showCamarilla: false,
      showFib: false,
      showVolume: true,
      showRsi: false,
      showFvg: true,
      showBosChoch: true,
      showStructureSwings: true,
      showLiquidityCritical: true,
      showOrderBlocks: true,
      showDisplacement: true,
      showLiveOrders: true,
      showPatterns: false,
      showBollinger: false,
      showVpvr: false,
      showCrtSweeps: true,
      showSentimentTrend: false,
    },
  },
];

export const CHART_OVERLAY_PREFS_KEY = 'deltaai_chart_overlay_prefs_v1';
export const CHART_PRESET_KEY = 'deltaai_chart_preset_v1';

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
    if (
      val === 'MICRO_15' ||
      val === 'SNAPBACK_25' ||
      val === 'SWING_50' ||
      val === 'SMC_FVG_SWEEP'
    ) {
      return val;
    }
    return 'CUSTOM';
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

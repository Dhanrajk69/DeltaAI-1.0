/**
 * Unified Market Regime & Dynamic Risk-Gate Evaluator (Single Source of Truth)
 * Shared across Top Intelligence Regime Banner, Auto-Regime Router, Risk Gates 02 & 05,
 * Options Lab routing, Historical Backtester, and 24/7 Headless serverAutoEngine.ts.
 */

export type UnifiedMarketRegime =
  | 'RANGE_THETA'
  | 'EARLY_EXPANSION'
  | 'MODERATE_TREND'
  | 'STRONG_TREND';

export type AutoRegimeRouteTarget = 'OPTIONS_IRON_CONDOR' | 'PERP_SNIPER';

export interface EvaluateMarketRegimeInput {
  adx: number;
  prevAdx?: number;
  price?: number;
  ema9?: number;
  atr?: number;
}

export interface MarketRegimeEvaluation {
  regime: UnifiedMarketRegime;
  regimeLabel: string;
  shortLabel: string;
  perpAllowed: boolean;
  maxAtrMultiplier: 0.8 | 1.0;
  emaDistanceAtr: number;
  antiExhaustionPass: boolean;
  optionsRecommendation:
    | 'Iron Condor (>=2 DTE Safe)'
    | 'Bull/Bear Credit Spread'
    | 'Directional Trend Spread (Pause Iron Condors)';
  autoRouteTarget: AutoRegimeRouteTarget;
  adx: number;
  prevAdx: number;
  adxRising: boolean;
  hasValidAdx: boolean;
  hasValidExhaustionInputs: boolean;
  pullbackTargetLong?: number;
  pullbackTargetShort?: number;
  badgeText?: string;
}

export const REGIME_DISPLAY_LABELS: Record<UnifiedMarketRegime, string> = {
  RANGE_THETA: 'RANGE_THETA (<15 or Flat <18)',
  EARLY_EXPANSION: 'EARLY EXPANSION (15–18 Rising)',
  MODERATE_TREND: 'MODERATE TREND (18–22)',
  STRONG_TREND: 'STRONG TREND (>=22)',
};

export const REGIME_SHORT_LABELS: Record<UnifiedMarketRegime, string> = {
  RANGE_THETA: 'RANGE_THETA',
  EARLY_EXPANSION: 'EARLY EXPANSION',
  MODERATE_TREND: 'MODERATE TREND',
  STRONG_TREND: 'STRONG TREND',
};

/**
 * Single unified ADX regime and dynamic ATR anti-exhaustion evaluator:
 * - 'RANGE_THETA':     adx < 15 || (adx < 18 && adx <= prevAdx)
 * - 'EARLY_EXPANSION': adx >= 15 && adx < 18 && adx > prevAdx
 * - 'MODERATE_TREND':  adx >= 18 && adx < 22
 * - 'STRONG_TREND':    adx >= 22
 */
export function evaluateMarketRegime(
  params: EvaluateMarketRegimeInput
): MarketRegimeEvaluation {
  const rawAdx = Number(params.adx);
  const hasValidAdx = Number.isFinite(rawAdx) && rawAdx > 0;
  const adx = hasValidAdx ? rawAdx : 0;

  const rawPrevAdx = Number(params.prevAdx);
  const prevAdx =
    Number.isFinite(rawPrevAdx) && rawPrevAdx > 0 ? rawPrevAdx : adx;
  const adxRising = hasValidAdx && adx > prevAdx;

  let regime: UnifiedMarketRegime;
  if (adx >= 22) {
    regime = 'STRONG_TREND';
  } else if (adx >= 18) {
    regime = 'MODERATE_TREND';
  } else if (adx >= 15 && adx < 18 && adx > prevAdx) {
    regime = 'EARLY_EXPANSION';
  } else {
    regime = 'RANGE_THETA';
  }

  const perpAllowed = regime !== 'RANGE_THETA';
  const maxAtrMultiplier: 0.8 | 1.0 = regime === 'STRONG_TREND' ? 1.0 : 0.8;

  const price = Number(params.price);
  const ema9 = Number(params.ema9);
  const atr = Number(params.atr);
  const hasValidExhaustionInputs =
    Number.isFinite(price) &&
    price > 0 &&
    Number.isFinite(ema9) &&
    ema9 > 0 &&
    Number.isFinite(atr) &&
    atr > 0;

  const emaDistanceAtr = hasValidExhaustionInputs
    ? Math.abs(price - ema9) / Math.max(atr, 0.0001)
    : 0;

  const antiExhaustionPass = hasValidExhaustionInputs
    ? emaDistanceAtr <= maxAtrMultiplier
    : true;

  const optionsRecommendation: MarketRegimeEvaluation['optionsRecommendation'] =
    regime === 'RANGE_THETA'
      ? 'Iron Condor (>=2 DTE Safe)'
      : regime === 'STRONG_TREND'
      ? 'Directional Trend Spread (Pause Iron Condors)'
      : 'Bull/Bear Credit Spread';

  const autoRouteTarget: AutoRegimeRouteTarget =
    regime === 'RANGE_THETA' ? 'OPTIONS_IRON_CONDOR' : 'PERP_SNIPER';

  const pullbackTargetLong = hasValidExhaustionInputs
    ? +(ema9 + maxAtrMultiplier * atr).toFixed(2)
    : price > 0 ? +(price * 1.005).toFixed(2) : 0;
  const pullbackTargetShort = hasValidExhaustionInputs
    ? +(ema9 - maxAtrMultiplier * atr).toFixed(2)
    : price > 0 ? +(price * 0.995).toFixed(2) : 0;
  const badgeText = antiExhaustionPass
    ? `Passed: ${emaDistanceAtr.toFixed(2)}x <= ${maxAtrMultiplier.toFixed(1)}x ATR`
    : `Blocked: ${emaDistanceAtr.toFixed(2)}x > ${maxAtrMultiplier.toFixed(1)}x ATR`;

  return {
    regime,
    regimeLabel: REGIME_DISPLAY_LABELS[regime],
    shortLabel: REGIME_SHORT_LABELS[regime],
    perpAllowed,
    maxAtrMultiplier,
    emaDistanceAtr: +emaDistanceAtr.toFixed(3),
    antiExhaustionPass,
    optionsRecommendation,
    autoRouteTarget,
    adx: +adx.toFixed(2),
    prevAdx: +prevAdx.toFixed(2),
    adxRising,
    hasValidAdx,
    hasValidExhaustionInputs,
    pullbackTargetLong,
    pullbackTargetShort,
    badgeText,
  };
}

/**
 * Computes Wilder's ADX(14) series for OHLC candle arrays (returns aligned array of same length).
 * Useful in both Backtester and Server Auto Engine to obtain current `adx` and `prevAdx`.
 */
export function computeWilderAdxSeries(
  candles: Array<{ high: number; low: number; close: number }>,
  period = 14
): number[] {
  const n = candles.length;
  const out = new Array<number>(n).fill(0);
  if (n < period + 2) return out;

  const tr: number[] = new Array(n).fill(0);
  const plusDm: number[] = new Array(n).fill(0);
  const minusDm: number[] = new Array(n).fill(0);

  for (let i = 1; i < n; i++) {
    const h = candles[i].high;
    const l = candles[i].low;
    const prevC = candles[i - 1].close;
    const upMove = h - candles[i - 1].high;
    const downMove = candles[i - 1].low - l;

    tr[i] = Math.max(h - l, Math.abs(h - prevC), Math.abs(l - prevC));
    plusDm[i] = upMove > downMove && upMove > 0 ? upMove : 0;
    minusDm[i] = downMove > upMove && downMove > 0 ? downMove : 0;
  }

  let smoothTr = 0;
  let smoothPlusDm = 0;
  let smoothMinusDm = 0;
  for (let i = 1; i <= period; i++) {
    smoothTr += tr[i];
    smoothPlusDm += plusDm[i];
    smoothMinusDm += minusDm[i];
  }

  const dx: number[] = new Array(n).fill(0);
  for (let i = period; i < n; i++) {
    if (i > period) {
      smoothTr = smoothTr - smoothTr / period + tr[i];
      smoothPlusDm = smoothPlusDm - smoothPlusDm / period + plusDm[i];
      smoothMinusDm = smoothMinusDm - smoothMinusDm / period + minusDm[i];
    }
    const plusDi = smoothTr > 0 ? (smoothPlusDm / smoothTr) * 100 : 0;
    const minusDi = smoothTr > 0 ? (smoothMinusDm / smoothTr) * 100 : 0;
    const diSum = plusDi + minusDi;
    dx[i] = diSum > 0 ? (Math.abs(plusDi - minusDi) / diSum) * 100 : 0;
  }

  const firstAdxIdx = period * 2 - 1;
  if (firstAdxIdx >= n) {
    for (let i = period; i < n; i++) out[i] = +dx[i].toFixed(2);
    return out;
  }

  let adxSum = 0;
  for (let i = period; i <= firstAdxIdx; i++) {
    adxSum += dx[i];
  }
  let adxVal = adxSum / period;
  for (let i = period; i <= firstAdxIdx; i++) {
    out[i] = +adxVal.toFixed(2);
  }
  for (let i = firstAdxIdx + 1; i < n; i++) {
    adxVal = (adxVal * (period - 1) + dx[i]) / period;
    out[i] = +adxVal.toFixed(2);
  }

  return out;
}

/* ============================================================================
 * INSTITUTIONAL AUTO REGIME STATE MACHINE (4-TIER PRIORITY HIERARCHY)
 * - Priority 1: SMC_FVG_SWEEP         -> Active, non-expired, non-invalidated 1H 24-bar volume CRT sweep
 * - Priority 2: UNIFIED_MTF_PULLBACK  -> $50 SWING when ADX(14) >= 22 OR 5M CPR >= cprThresholdPct (default 0.40%)
 * - Priority 3: CAMARILLA_SNAPBACK_25 -> $25 SNAP when no higher priority qualifies & valid SNAP regime
 * - Priority 4: EMA_9_21_MOMENTUM_5M  -> $15 MICRO narrow-range fallback (5M CPR < cprThresholdPct)
 * - ADX measures trend strength ONLY; directional bias is computed separately
 *   from EMA alignment (EMA9/21/50) and swing market structure (HH/HL vs LH/LL).
 * - Requires confirmed closed-candle readings, hysteresis (SWING enter >=22 / exit <20),
 *   consecutive confirmation bars, and minimum holding period (unless mandatory invalidation).
 * - Missing/stale/incomplete data never invents indicators or switches strategies; blocks new entries.
 * ============================================================================ */

export type RegimeTimeframe = '5m' | '15m' | '1h';

export type MarketRegimePhase =
  | 'RANGING'
  | 'TRANSITION'
  | 'MOMENTUM'
  | 'TRENDING';

export type DirectionalBias = 'BULLISH' | 'BEARISH' | 'NEUTRAL';

export type SignalLifecycleStatus =
  | 'WAITING'
  | 'LONG SIGNAL'
  | 'SHORT SIGNAL'
  | 'VALIDATING'
  | 'ORDER PENDING'
  | 'POSITION ACTIVE'
  | 'NO TRADE'
  | 'INVALIDATED';

export type AutoRoutableStrategyId =
  | 'PA_SNIPER_25'
  | 'CAMARILLA_SNAPBACK_25'
  | 'EMA_9_21_MOMENTUM_5M'
  | 'UNIFIED_MTF_PULLBACK';

export type SniperStrategyId = AutoRoutableStrategyId | 'SMC_FVG_SWEEP';

export interface AutoRegimeState {
  activeStrategy: AutoRoutableStrategyId;
  regimePhase: MarketRegimePhase;
  regimeTimeframe: RegimeTimeframe;
  lastSwitchedAt: number;
  lastClosedCandleTs: number;
  pendingCandidate: AutoRoutableStrategyId | null;
  consecutiveConfirmations: number;
  lastConfirmedAdx: number;
  directionalBias: DirectionalBias;
  lastUpdatedAt: number;
}

export type AutoRegimePriorityTier = 1 | 2 | 3 | 4;

export type AutoRegimeSelectionSource =
  | 'MANUAL'
  | 'PRIORITY_1_SMC_FVG'
  | 'PRIORITY_2_SWING_50'
  | 'PRIORITY_3_SNAP_25'
  | 'PRIORITY_4_MICRO_15'
  | 'DATA_INVALID_HOLD';

export interface AutoRegimeStateMachineInput {
  autoRegimeEnabled: boolean;
  manualSelectedStrategy: SniperStrategyId;
  /** Confirmed closed-candle ADX(14) reading on the configured regime timeframe */
  closedCandleAdx: number;
  /** Timestamp (ms or sec) uniquely identifying the closed candle */
  closedCandleTs: number;
  /** True only when the candle is confirmed closed; forming candles never advance confirmation */
  isCandleClosed?: boolean;
  /** Explicit market data validity guard; false blocks switching & new entries without inventing values */
  hasValidMarketData?: boolean;
  /** Configurable regime timeframe (default: '15m') */
  regimeTimeframe?: RegimeTimeframe;
  /** Current timestamp in ms */
  nowMs?: number;
  /** Previous persisted AUTO REGIME state */
  prevState?: Partial<AutoRegimeState> | null;
  /** Separate directional bias from EMA alignment + market structure (never ADX) */
  directionalBias?: DirectionalBias;
  /** Optional closed candles to auto-compute directional bias if not provided */
  structureCandles?: ReadonlyArray<{ open?: number; high: number; low: number; close: number }>;
  /** Optional 5m CPR width %: >= cprThresholdPct routes to $50 SWING automatically */
  cpr5mWidthPct?: number | null;
  /** Configurable 5m CPR routing threshold % (default: 0.40, clamped 0.05..1.50) */
  cprThresholdPct?: number | null;
  /** True only when the pair has an active/completed 1H 24-bar volume CRT sweep */
  hasActive1hCrtSweep?: boolean;
  /** True when the 1H CRT sweep has expired — disqualifies Priority 1 immediately */
  is1hCrtSweepExpired?: boolean;
  /** True when the 1H CRT sweep has been invalidated — disqualifies Priority 1 immediately */
  is1hCrtSweepInvalidated?: boolean;
  /** Optional directional bias of the active 1H 24-bar volume CRT sweep */
  active1hCrtBias?: 'BULLISH' | 'BEARISH' | 'NEUTRAL' | null;
  /** Optional explicit flag from existing SNAP market-condition evaluator (never invents new thresholds) */
  hasValidSnapRegime?: boolean;
  /** Hysteresis buffer in ADX points (default: 1.0; SWING enter >=22, exit <20) */
  hysteresisBuffer?: number;
  /** Development 5: Configurable hysteresis buffer in 5M CPR width % (default: 0.05%) to prevent flapping at threshold */
  cprHysteresisPct?: number;
  /** Consecutive confirmed closed-candle readings required to switch (default: 2) */
  requiredConfirmations?: number;
  /** Minimum regime holding period in ms before switching again (default: 15 minutes) */
  minHoldMs?: number;
  /** If an open position already exists on the symbol, its owner strategy stays in control of that position */
  openPositionOwnerStrategy?: SniperStrategyId | null;
  /** Optional explicit mandatory invalidation override (switches immediately without waiting for minHoldMs) */
  forceImmediateSwitch?: boolean;
  /** Route Priority 3 to upgraded pure price-action $25 PA SNIPER instead of legacy Camarilla Snapback. */
  preferPaSniper25?: boolean;
  /** Pure price-action structure eligibility for Priority 3 ($25 PA SNIPER) — zero ADX dependency when provided. */
  hasValidPaStructureRegime?: boolean;
  /** Optional pure PA structural regime label (e.g. RANGING, EXHAUSTION_POSSIBLE, TRENDING_BULLISH). */
  paStructureRegime?: string | null;
  /** Optional pure PA structure summary reason for audit logs. */
  paStructureReason?: string | null;
}

export interface AutoRegimeStateMachineResult {
  autoRegimeEnabled: boolean;
  /** Strategy currently selected for NEW trade evaluation (never forces a trade) */
  selectedStrategy: SniperStrategyId;
  /** Strategy recommended by Priorities 2-4 state machine (ignores manual override) */
  preferredAutoStrategy: AutoRoutableStrategyId;
  /** Strategy that owns any existing open position (preserved across regime shifts) */
  positionManagerStrategy: SniperStrategyId;
  /** Deterministic priority tier that produced selectedStrategy (when AUTO REGIME active & valid data) */
  priorityTier: AutoRegimePriorityTier | null;
  /** Audit source label describing why selectedStrategy was chosen */
  selectedVia: AutoRegimeSelectionSource;
  /** True when market data was missing, stale, or incomplete (entries blocked, prior display preserved) */
  dataInvalid: boolean;
  /** True when AUTO REGIME blocks new trade entries due to invalid/stale data */
  entriesBlocked: boolean;
  /** True when Priority 1 sweep expired/invalidated and fell back to Priorities 2-4 */
  sweepFallbackTriggered: boolean;
  regimePhase: MarketRegimePhase;
  regimeTimeframe: RegimeTimeframe;
  directionalBias: DirectionalBias;
  confirmedAdx: number;
  switched: boolean;
  manualOverrideActive: boolean;
  smcIndependentActive: boolean;
  pendingCandidate: AutoRoutableStrategyId | null;
  consecutiveConfirmations: number;
  requiredConfirmations: number;
  holdRemainingMs: number;
  hysteresisBlocked: boolean;
  reason: string;
  nextState: AutoRegimeState;
}

export const DEFAULT_AUTO_REGIME_HYSTERESIS = 1.0;
export const DEFAULT_AUTO_REGIME_CONFIRMATIONS = 2;
export const DEFAULT_AUTO_REGIME_MIN_HOLD_MS = 15 * 60 * 1000;
export const DEFAULT_AUTO_REGIME_CPR_THRESHOLD_PCT = 0.40;
export const MIN_AUTO_REGIME_CPR_THRESHOLD_PCT = 0.05;
export const MAX_AUTO_REGIME_CPR_THRESHOLD_PCT = 1.50;
export const AUTO_REGIME_SWING_ADX_ENTRY = 22.0;
export const AUTO_REGIME_SWING_ADX_EXIT = 20.0;
export const AUTO_REGIME_SNAP_MAX_ADX = 18.0;

/**
 * Clamps the configurable AUTO REGIME 5M CPR threshold % to a safe range (0.05% – 1.50%, default 0.40%).
 */
export function clampAutoRegimeCprThresholdPct(value?: number | null): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_AUTO_REGIME_CPR_THRESHOLD_PCT;
  return +Math.max(
    MIN_AUTO_REGIME_CPR_THRESHOLD_PCT,
    Math.min(MAX_AUTO_REGIME_CPR_THRESHOLD_PCT, n)
  ).toFixed(2);
}

/**
 * Normalizes a regime timeframe input to '5m' | '15m' | '1h' (default '15m').
 */
export function normalizeRegimeTimeframe(raw?: string | null): RegimeTimeframe {
  const s = String(raw || '').trim().toLowerCase();
  if (s === '5m' || s === '5') return '5m';
  if (s === '1h' || s === '60m' || s === '60') return '1h';
  return '15m';
}

/**
 * Classifies ADX(14) into the 4 institutional Market Regime Panel phases:
 * - RANGING:     ADX < 15
 * - TRANSITION:  15 <= ADX < 18
 * - MOMENTUM:    18 <= ADX <= 25
 * - TRENDING:    ADX > 25
 */
export function classifyMarketRegimePhase(adx: number): MarketRegimePhase {
  const v = Number.isFinite(adx) && adx > 0 ? adx : 0;
  if (v > 25) return 'TRENDING';
  if (v >= 18) return 'MOMENTUM';
  if (v >= 15) return 'TRANSITION';
  return 'RANGING';
}

/**
 * Pure priority boundary map for Priorities 2-4 of AUTO REGIME routing:
 * - Priority 2: ADX >= 22 OR 5M CPR >= cprThresholdPct -> UNIFIED_MTF_PULLBACK ($50 Swing)
 * - Priority 3: hasValidSnapRegime (or legacy ADX < 18 range when undefined) -> CAMARILLA_SNAPBACK_25 ($25 Snap)
 * - Priority 4: default narrow-range fallback -> EMA_9_21_MOMENTUM_5M ($15 Micro)
 */
export function mapAdxToAutoRegimeStrategy(
  adx: number,
  options?: {
    cpr5mWidthPct?: number | null;
    cprThresholdPct?: number | null;
    hasValidSnapRegime?: boolean;
    preferPaSniper25?: boolean;
    hasValidPaStructureRegime?: boolean;
  }
): AutoRoutableStrategyId {
  const v = Number.isFinite(adx) && adx > 0 ? adx : 0;
  const threshold = clampAutoRegimeCprThresholdPct(options?.cprThresholdPct);
  const cpr =
    typeof options?.cpr5mWidthPct === 'number' &&
    Number.isFinite(options.cpr5mWidthPct) &&
    options.cpr5mWidthPct > 0
      ? options.cpr5mWidthPct
      : 0;
  const tier25Strategy: AutoRoutableStrategyId = options?.preferPaSniper25
    ? 'PA_SNIPER_25'
    : 'CAMARILLA_SNAPBACK_25';

  // Priority 3 (Pure Price Action): when PA structure explicitly qualifies PA_SNIPER_25,
  // route independently of ADX unless wide CPR >= threshold explicitly promotes $50 SWING.
  if (options?.preferPaSniper25 && typeof options?.hasValidPaStructureRegime === 'boolean') {
    if (cpr > 0 && cpr >= threshold) {
      return 'UNIFIED_MTF_PULLBACK';
    }
    if (options.hasValidPaStructureRegime) {
      return 'PA_SNIPER_25';
    }
    if (v >= AUTO_REGIME_SWING_ADX_ENTRY) {
      return 'UNIFIED_MTF_PULLBACK';
    }
    return 'EMA_9_21_MOMENTUM_5M';
  }

  // Priority 2: $50 SWING when ADX(14) >= 22 OR 5M CPR >= configured threshold
  if (v >= AUTO_REGIME_SWING_ADX_ENTRY || (cpr > 0 && cpr >= threshold)) {
    return 'UNIFIED_MTF_PULLBACK';
  }
  // Priority 3: $25 strategy when explicitly qualified (or legacy ADX < 18 range when omitted)
  if (options?.hasValidSnapRegime === true) {
    return tier25Strategy;
  }
  if (options?.hasValidSnapRegime === undefined && v < AUTO_REGIME_SNAP_MAX_ADX) {
    return tier25Strategy;
  }
  // Priority 4: $15 MICRO narrow-range fallback
  return 'EMA_9_21_MOMENTUM_5M';
}

function computeRegimeEma(values: number[], period: number): number {
  if (!values.length) return 0;
  const k = 2 / (period + 1);
  let ema = values[0];
  for (let i = 1; i < values.length; i++) {
    ema = values[i] * k + ema * (1 - k);
  }
  return ema;
}

/**
 * Computes Directional Bias strictly from EMA alignment (EMA9 / EMA21 / EMA50)
 * and closed-candle swing market structure (Higher Highs / Higher Lows vs Lower Highs / Lower Lows).
 * Never uses ADX for direction.
 */
export function computeDirectionalBiasFromStructure(
  candles?: ReadonlyArray<{ high: number; low: number; close: number }> | null
): {
  bias: DirectionalBias;
  emaAlignment: DirectionalBias;
  structureBias: DirectionalBias;
  ema9: number;
  ema21: number;
  ema50: number;
  summary: string;
} {
  if (!Array.isArray(candles) || candles.length < 22) {
    return {
      bias: 'NEUTRAL',
      emaAlignment: 'NEUTRAL',
      structureBias: 'NEUTRAL',
      ema9: 0,
      ema21: 0,
      ema50: 0,
      summary: 'Awaiting closed-candle structure history',
    };
  }

  const closes = candles.map((c) => Number(c.close)).filter((v) => Number.isFinite(v) && v > 0);
  if (closes.length < 22) {
    return {
      bias: 'NEUTRAL',
      emaAlignment: 'NEUTRAL',
      structureBias: 'NEUTRAL',
      ema9: 0,
      ema21: 0,
      ema50: 0,
      summary: 'Insufficient valid closes for directional bias',
    };
  }

  const ema9 = computeRegimeEma(closes, 9);
  const ema21 = computeRegimeEma(closes, 21);
  const ema50 = computeRegimeEma(closes, Math.min(50, closes.length));
  const lastClose = closes[closes.length - 1];

  let emaAlignment: DirectionalBias = 'NEUTRAL';
  if (lastClose > ema9 && ema9 > ema21 && ema21 >= ema50 * 0.999) {
    emaAlignment = 'BULLISH';
  } else if (lastClose < ema9 && ema9 < ema21 && ema21 <= ema50 * 1.001) {
    emaAlignment = 'BEARISH';
  } else if (ema9 > ema21 && lastClose > ema21) {
    emaAlignment = 'BULLISH';
  } else if (ema9 < ema21 && lastClose < ema21) {
    emaAlignment = 'BEARISH';
  }

  // Evaluate swing market structure over two recent non-overlapping windows (HH/HL vs LH/LL)
  const lookback = candles.slice(-20);
  const half = Math.floor(lookback.length / 2);
  const prevWin = lookback.slice(0, half);
  const currWin = lookback.slice(half);
  const prevHigh = Math.max(...prevWin.map((c) => c.high));
  const prevLow = Math.min(...prevWin.map((c) => c.low));
  const currHigh = Math.max(...currWin.map((c) => c.high));
  const currLow = Math.min(...currWin.map((c) => c.low));

  let structureBias: DirectionalBias = 'NEUTRAL';
  if (currHigh > prevHigh && currLow > prevLow) {
    structureBias = 'BULLISH';
  } else if (currHigh < prevHigh && currLow < prevLow) {
    structureBias = 'BEARISH';
  }

  // Combine EMA alignment & market structure: agree => directional, disagree => NEUTRAL
  let bias: DirectionalBias = 'NEUTRAL';
  if (emaAlignment === 'BULLISH' && structureBias !== 'BEARISH') {
    bias = 'BULLISH';
  } else if (emaAlignment === 'BEARISH' && structureBias !== 'BULLISH') {
    bias = 'BEARISH';
  } else if (emaAlignment === 'NEUTRAL' && structureBias !== 'NEUTRAL') {
    bias = structureBias;
  }

  const summary =
    bias === 'BULLISH'
      ? 'EMA9 > EMA21 & HH/HL bullish structure'
      : bias === 'BEARISH'
      ? 'EMA9 < EMA21 & LH/LL bearish structure'
      : 'Mixed EMA / swing structure (neutral directional bias)';

  return {
    bias,
    emaAlignment,
    structureBias,
    ema9: +ema9.toFixed(4),
    ema21: +ema21.toFixed(4),
    ema50: +ema50.toFixed(4),
    summary,
  };
}

/**
 * Hysteresis check: determines whether `adx` / `cpr5mWidthPct` has crossed cleanly beyond
 * the hysteresis band required to leave `currentStrategy` for `rawTarget`.
 * - Leaving $50 SWING when CPR is narrow requires ADX < 20 (entry >= 22).
 * - Leaving $25 SNAP into $15 MICRO requires clearing 18 + hysteresis (or SWING entry >= 22 / wide CPR).
 */
export const DEFAULT_AUTO_REGIME_CPR_HYSTERESIS_PCT = 0.05;

function passesRegimeHysteresis(
  currentStrategy: AutoRoutableStrategyId,
  rawTarget: AutoRoutableStrategyId,
  adx: number,
  hysteresis: number,
  cpr5mWidthPct: number,
  cprThresholdPct: number,
  cprHysteresisPct: number = DEFAULT_AUTO_REGIME_CPR_HYSTERESIS_PCT,
  hasValidPaStructureRegime?: boolean
): boolean {
  if (currentStrategy === rawTarget) return true;
  const h = Math.max(0, hysteresis);
  const cprH = Math.max(0, Math.min(0.25, cprHysteresisPct));
  const swingExitAdx = h > 0 ? Math.min(AUTO_REGIME_SWING_ADX_EXIT, AUTO_REGIME_SWING_ADX_ENTRY - h) : AUTO_REGIME_SWING_ADX_ENTRY;

  // Wide CPR >= threshold immediately justifies $50 SWING entry (Priority 2)
  if (rawTarget === 'UNIFIED_MTF_PULLBACK' && cpr5mWidthPct > 0 && cpr5mWidthPct >= cprThresholdPct) {
    return true;
  }

  // Pure PA structure transitions for PA_SNIPER_25 never wait on ADX thresholds when provided
  if (typeof hasValidPaStructureRegime === 'boolean') {
    if (rawTarget === 'PA_SNIPER_25' && hasValidPaStructureRegime) return true;
    if (currentStrategy === 'PA_SNIPER_25' && !hasValidPaStructureRegime) return true;
  }

  if (currentStrategy === 'CAMARILLA_SNAPBACK_25' || currentStrategy === 'PA_SNIPER_25') {
    if (rawTarget === 'UNIFIED_MTF_PULLBACK') return adx >= AUTO_REGIME_SWING_ADX_ENTRY;
    if (rawTarget === 'CAMARILLA_SNAPBACK_25' || rawTarget === 'PA_SNIPER_25') return true;
    return adx >= AUTO_REGIME_SNAP_MAX_ADX + h;
  }
  if (currentStrategy === 'EMA_9_21_MOMENTUM_5M') {
    if (rawTarget === 'CAMARILLA_SNAPBACK_25' || rawTarget === 'PA_SNIPER_25') {
      return adx < AUTO_REGIME_SNAP_MAX_ADX - h;
    }
    if (rawTarget === 'UNIFIED_MTF_PULLBACK') return adx >= AUTO_REGIME_SWING_ADX_ENTRY;
    return true;
  }
  // currentStrategy === 'UNIFIED_MTF_PULLBACK'
  // Hold SWING until ADX drops below exit threshold (<20 by default) AND CPR drops cleanly below (threshold - cprHysteresisPct)
  const cprExitFloor = Math.max(0.01, cprThresholdPct - cprH);
  if (cpr5mWidthPct > 0 && cpr5mWidthPct >= cprExitFloor) return false;
  return adx < swingExitAdx;
}

/**
 * Stateful AUTO REGIME Router with deterministic 4-tier priority hierarchy:
 * - Priority 1: SMC_FVG_SWEEP         (valid, non-expired, non-invalidated 1H 24-bar volume CRT sweep)
 * - Priority 2: UNIFIED_MTF_PULLBACK  ($50 SWING: ADX >= 22 OR 5M CPR >= cprThresholdPct)
 * - Priority 3: CAMARILLA_SNAPBACK_25 ($25 SNAP: valid SNAP mean-reversion/pullback regime)
 * - Priority 4: EMA_9_21_MOMENTUM_5M  ($15 MICRO: narrow-range fallback)
 * - Missing/stale/incomplete data never invents indicators or switches strategies; blocks new entries.
 * - Hysteresis (SWING enter >=22 / exit <20), confirmation bars, and min hold period prevent flapping.
 * - Manual override always respected; existing open position owner preserved across regime shifts.
 */
export function evaluateAutoRegimeStateMachine(
  input: AutoRegimeStateMachineInput
): AutoRegimeStateMachineResult {
  const nowMs =
    typeof input.nowMs === 'number' && Number.isFinite(input.nowMs) && input.nowMs > 0
      ? input.nowMs
      : Date.now();
  const timeframe = normalizeRegimeTimeframe(input.regimeTimeframe ?? input.prevState?.regimeTimeframe);
  const hysteresis =
    typeof input.hysteresisBuffer === 'number' && Number.isFinite(input.hysteresisBuffer)
      ? Math.max(0, input.hysteresisBuffer)
      : DEFAULT_AUTO_REGIME_HYSTERESIS;
  const cprHysteresisPct =
    typeof input.cprHysteresisPct === 'number' && Number.isFinite(input.cprHysteresisPct)
      ? Math.max(0, Math.min(0.25, input.cprHysteresisPct))
      : DEFAULT_AUTO_REGIME_CPR_HYSTERESIS_PCT;
  const requiredConfirmations =
    typeof input.requiredConfirmations === 'number' && Number.isFinite(input.requiredConfirmations)
      ? Math.max(1, Math.floor(input.requiredConfirmations))
      : DEFAULT_AUTO_REGIME_CONFIRMATIONS;
  const minHoldMs =
    typeof input.minHoldMs === 'number' && Number.isFinite(input.minHoldMs)
      ? Math.max(0, input.minHoldMs)
      : DEFAULT_AUTO_REGIME_MIN_HOLD_MS;

  const isCandleClosed = input.isCandleClosed !== false;
  const rawAdx = Number(input.closedCandleAdx);
  const hasValidAdx = Number.isFinite(rawAdx) && rawAdx > 0;
  const dataInvalid = input.hasValidMarketData === false || !hasValidAdx;
  const prevConfirmedAdx = Number(input.prevState?.lastConfirmedAdx || 0);
  const adx = hasValidAdx
    ? +rawAdx.toFixed(2)
    : Number.isFinite(prevConfirmedAdx) && prevConfirmedAdx > 0
    ? +prevConfirmedAdx.toFixed(2)
    : 0;
  const regimePhase = classifyMarketRegimePhase(adx);

  const directionalBias: DirectionalBias = input.directionalBias
    ? input.directionalBias
    : input.structureCandles
    ? computeDirectionalBiasFromStructure(input.structureCandles).bias
    : input.prevState?.directionalBias || 'NEUTRAL';

  const normalizedCandleTs =
    Number.isFinite(input.closedCandleTs) && input.closedCandleTs > 0
      ? input.closedCandleTs > 1e12
        ? Math.floor(input.closedCandleTs)
        : Math.floor(input.closedCandleTs * 1000)
      : 0;

  const hasPrevActive =
    input.prevState?.activeStrategy === 'PA_SNIPER_25' ||
    input.prevState?.activeStrategy === 'CAMARILLA_SNAPBACK_25' ||
    input.prevState?.activeStrategy === 'EMA_9_21_MOMENTUM_5M' ||
    input.prevState?.activeStrategy === 'UNIFIED_MTF_PULLBACK';

  const cprThresholdPct = clampAutoRegimeCprThresholdPct(input.cprThresholdPct);
  const cpr5mWidthPct =
    typeof input.cpr5mWidthPct === 'number' && Number.isFinite(input.cpr5mWidthPct) && input.cpr5mWidthPct > 0
      ? +input.cpr5mWidthPct.toFixed(4)
      : 0;

  const preferPaSniper25 =
    Boolean(input.preferPaSniper25) || input.manualSelectedStrategy === 'PA_SNIPER_25';
  const paModeActive = preferPaSniper25 && typeof input.hasValidPaStructureRegime === 'boolean';
  const paRegimeLabel = input.paStructureRegime || (input.hasValidPaStructureRegime ? 'PURE_PA_QUALIFIED' : 'PURE_PA_NO_SETUP');
  const paReasonText = input.paStructureReason || `${paRegimeLabel} on closed 4H/1H/15M/5M bars`;
  const mapOptions = {
    cpr5mWidthPct,
    cprThresholdPct,
    hasValidSnapRegime: input.hasValidSnapRegime,
    preferPaSniper25,
    hasValidPaStructureRegime: input.hasValidPaStructureRegime,
  };

  const initialAutoStrategy: AutoRoutableStrategyId = hasPrevActive
    ? (preferPaSniper25 && input.prevState!.activeStrategy === 'CAMARILLA_SNAPBACK_25'
        ? 'PA_SNIPER_25'
        : (input.prevState!.activeStrategy as AutoRoutableStrategyId))
    : hasValidAdx
    ? mapAdxToAutoRegimeStrategy(adx, mapOptions)
    : input.manualSelectedStrategy !== 'SMC_FVG_SWEEP'
    ? input.manualSelectedStrategy
    : 'EMA_9_21_MOMENTUM_5M';

  const prevLastSwitchedAt =
    typeof input.prevState?.lastSwitchedAt === 'number' && input.prevState.lastSwitchedAt > 0
      ? input.prevState.lastSwitchedAt
      : hasPrevActive
      ? nowMs
      : 0;
  const prevLastClosedCandleTs =
    typeof input.prevState?.lastClosedCandleTs === 'number' && input.prevState.lastClosedCandleTs > 0
      ? input.prevState.lastClosedCandleTs
      : 0;
  const prevPending =
    input.prevState?.pendingCandidate === 'PA_SNIPER_25' ||
    input.prevState?.pendingCandidate === 'CAMARILLA_SNAPBACK_25' ||
    input.prevState?.pendingCandidate === 'EMA_9_21_MOMENTUM_5M' ||
    input.prevState?.pendingCandidate === 'UNIFIED_MTF_PULLBACK'
      ? input.prevState.pendingCandidate
      : null;
  const prevConfirmations =
    typeof input.prevState?.consecutiveConfirmations === 'number' &&
    Number.isFinite(input.prevState.consecutiveConfirmations)
      ? Math.max(0, Math.floor(input.prevState.consecutiveConfirmations))
      : 0;

  const hasValid1hCrtSweep =
    input.hasActive1hCrtSweep === true &&
    input.is1hCrtSweepExpired !== true &&
    input.is1hCrtSweepInvalidated !== true;

  let activeStrategy: AutoRoutableStrategyId = initialAutoStrategy;
  let lastSwitchedAt = prevLastSwitchedAt || nowMs;
  let lastClosedCandleTs = prevLastClosedCandleTs;
  let pendingCandidate: AutoRoutableStrategyId | null = prevPending;
  let consecutiveConfirmations = prevConfirmations;
  let switched = false;
  let hysteresisBlocked = false;
  let holdRemainingMs = 0;
  let sweepFallbackTriggered = false;
  let reason =
    paModeActive && activeStrategy === 'PA_SNIPER_25'
      ? `Holding PA_SNIPER_25 (Pure PA · ${paReasonText})`
      : `Holding ${activeStrategy} (${regimePhase} · ADX ${adx.toFixed(1)} on ${timeframe})`;

  const isNewClosedCandle =
    !dataInvalid &&
    isCandleClosed &&
    hasValidAdx &&
    (normalizedCandleTs === 0 || normalizedCandleTs > prevLastClosedCandleTs);

  const smcIndependentActive = input.manualSelectedStrategy === 'SMC_FVG_SWEEP' && !input.autoRegimeEnabled;
  const manualOverrideActive = !input.autoRegimeEnabled;

  // Guard: Missing/stale/incomplete data when AUTO REGIME is enabled
  // Never invent indicator values or make a new selection; preserve last confirmed display state and block entries.
  if (input.autoRegimeEnabled && dataInvalid) {
    const heldStrategy: SniperStrategyId = hasPrevActive
      ? (input.prevState!.activeStrategy as AutoRoutableStrategyId)
      : input.manualSelectedStrategy;
    const positionManagerStrategy: SniperStrategyId =
      input.openPositionOwnerStrategy || heldStrategy;
    return {
      autoRegimeEnabled: true,
      selectedStrategy: heldStrategy,
      preferredAutoStrategy: activeStrategy,
      positionManagerStrategy,
      priorityTier: null,
      selectedVia: 'DATA_INVALID_HOLD',
      dataInvalid: true,
      entriesBlocked: true,
      sweepFallbackTriggered: false,
      regimePhase,
      regimeTimeframe: timeframe,
      directionalBias,
      confirmedAdx: adx,
      switched: false,
      manualOverrideActive: false,
      smcIndependentActive: false,
      pendingCandidate,
      consecutiveConfirmations,
      requiredConfirmations,
      holdRemainingMs: 0,
      hysteresisBlocked: false,
      reason: `Data unavailable/stale on ${timeframe} — holding last confirmed ${heldStrategy} and blocking new entries`,
      nextState: {
        activeStrategy,
        regimePhase,
        regimeTimeframe: timeframe,
        lastSwitchedAt,
        lastClosedCandleTs,
        pendingCandidate,
        consecutiveConfirmations,
        lastConfirmedAdx: adx,
        directionalBias,
        lastUpdatedAt: nowMs,
      },
    };
  }

  const smcFallbackRequired =
    input.autoRegimeEnabled &&
    input.manualSelectedStrategy === 'SMC_FVG_SWEEP' &&
    !hasValid1hCrtSweep;

  if (smcFallbackRequired) {
    // Priority 1 sweep absent/expired/invalidated: never sit idle in SMC FVG under AUTO REGIME.
    // Fall back deterministically: Priority 2 (CPR >= threshold or ADX >= 22 -> $50 SWING),
    // Priority 3 (explicit valid SNAP regime -> $25 SNAP), else Priority 4 ($15 MICRO).
    if (cpr5mWidthPct >= cprThresholdPct || (!paModeActive && adx >= AUTO_REGIME_SWING_ADX_ENTRY)) {
      activeStrategy = 'UNIFIED_MTF_PULLBACK';
    } else if (paModeActive && input.hasValidPaStructureRegime === true) {
      activeStrategy = 'PA_SNIPER_25';
    } else if (!paModeActive && input.hasValidSnapRegime === true) {
      activeStrategy = preferPaSniper25 ? 'PA_SNIPER_25' : 'CAMARILLA_SNAPBACK_25';
    } else if (paModeActive && adx >= AUTO_REGIME_SWING_ADX_ENTRY) {
      activeStrategy = 'UNIFIED_MTF_PULLBACK';
    } else {
      activeStrategy = 'EMA_9_21_MOMENTUM_5M';
    }
    lastSwitchedAt = nowMs;
    lastClosedCandleTs = normalizedCandleTs || prevLastClosedCandleTs || nowMs;
    pendingCandidate = null;
    consecutiveConfirmations = 0;
    switched = true;
    sweepFallbackTriggered = true;
    hysteresisBlocked = false;
    holdRemainingMs = 0;
    const sweepStatusTag = input.is1hCrtSweepExpired
      ? 'expired'
      : input.is1hCrtSweepInvalidated
      ? 'invalidated'
      : 'No active';
    reason = `${sweepStatusTag} 1H 24-bar volume CRT sweep — AUTO REGIME fallback SMC_FVG_SWEEP → ${activeStrategy} (5M CPR ${cpr5mWidthPct.toFixed(2)}% ${cpr5mWidthPct >= cprThresholdPct ? '≥' : '<'} ${cprThresholdPct.toFixed(2)}%)`;
  } else if (!hasPrevActive && hasValidAdx && isCandleClosed) {
    // First-time bootstrap from confirmed closed candle using Priorities 2-4
    activeStrategy = mapAdxToAutoRegimeStrategy(adx, mapOptions);
    lastSwitchedAt = nowMs;
    lastClosedCandleTs = normalizedCandleTs || nowMs;
    pendingCandidate = null;
    consecutiveConfirmations = 0;
    reason =
      activeStrategy === 'PA_SNIPER_25' && paModeActive
        ? `Initialized AUTO REGIME → PA_SNIPER_25 (Pure PA · ${paReasonText})`
        : activeStrategy === 'UNIFIED_MTF_PULLBACK' && cpr5mWidthPct >= cprThresholdPct
        ? `Initialized AUTO REGIME → ${activeStrategy} (5M CPR ${cpr5mWidthPct.toFixed(2)}% ≥ ${cprThresholdPct.toFixed(2)}% · ADX ${adx.toFixed(1)})`
        : `Initialized AUTO REGIME → ${activeStrategy} (${regimePhase} · ADX ${adx.toFixed(1)} on ${timeframe})`;
  } else if (isNewClosedCandle) {
    lastClosedCandleTs = normalizedCandleTs || nowMs;
    const rawTarget = mapAdxToAutoRegimeStrategy(adx, mapOptions);
    if (rawTarget === activeStrategy) {
      pendingCandidate = null;
      consecutiveConfirmations = 0;
      reason =
        activeStrategy === 'PA_SNIPER_25' && paModeActive
          ? `Confirmed PA_SNIPER_25 (Pure PA · ${paReasonText})`
          : `Confirmed ${activeStrategy} (${regimePhase} · ADX ${adx.toFixed(1)} on ${timeframe})`;
    } else if (
      !input.forceImmediateSwitch &&
      !passesRegimeHysteresis(
        activeStrategy,
        rawTarget,
        adx,
        hysteresis,
        cpr5mWidthPct,
        cprThresholdPct,
        cprHysteresisPct,
        paModeActive ? input.hasValidPaStructureRegime : undefined
      )
    ) {
      hysteresisBlocked = true;
      pendingCandidate = null;
      consecutiveConfirmations = 0;
      reason = `Hysteresis guard (±${hysteresis.toFixed(1)} ADX / ±${cprHysteresisPct.toFixed(2)}% CPR) kept ${activeStrategy} at ADX ${adx.toFixed(1)}, CPR ${cpr5mWidthPct.toFixed(2)}% (blocked switch to ${rawTarget})`;
    } else if (input.forceImmediateSwitch) {
      const fromStrategy = activeStrategy;
      activeStrategy = rawTarget;
      lastSwitchedAt = nowMs;
      pendingCandidate = null;
      consecutiveConfirmations = 0;
      switched = true;
      reason = `Mandatory invalidation shift: ${fromStrategy} → ${activeStrategy} (ADX ${adx.toFixed(1)})`;
    } else {
      // Candidate passed hysteresis on a new confirmed closed candle
      if (pendingCandidate === rawTarget) {
        consecutiveConfirmations += 1;
      } else {
        pendingCandidate = rawTarget;
        consecutiveConfirmations = 1;
      }

      const elapsedHoldMs = Math.max(0, nowMs - lastSwitchedAt);
      holdRemainingMs = Math.max(0, minHoldMs - elapsedHoldMs);

      if (consecutiveConfirmations < requiredConfirmations) {
        reason =
          (rawTarget === 'PA_SNIPER_25' || activeStrategy === 'PA_SNIPER_25') && paModeActive
            ? `Confirming Pure PA shift ${activeStrategy} → ${rawTarget}: ${consecutiveConfirmations}/${requiredConfirmations} closed ${timeframe} bars (${paRegimeLabel})`
            : `Confirming shift ${activeStrategy} → ${rawTarget}: ${consecutiveConfirmations}/${requiredConfirmations} closed ${timeframe} candles (ADX ${adx.toFixed(1)})`;
      } else if (holdRemainingMs > 0) {
        const minsLeft = Math.ceil(holdRemainingMs / 60_000);
        reason = `Min regime hold active (${minsLeft}m left) — holding ${activeStrategy} before shifting to ${rawTarget}`;
      } else {
        const fromStrategy = activeStrategy;
        activeStrategy = rawTarget;
        lastSwitchedAt = nowMs;
        pendingCandidate = null;
        consecutiveConfirmations = 0;
        switched = true;
        reason =
          (activeStrategy === 'PA_SNIPER_25' || fromStrategy === 'PA_SNIPER_25') && paModeActive
            ? `Pure PA regime confirmed (${requiredConfirmations}/${requiredConfirmations} closed ${timeframe} bars): ${fromStrategy} → ${activeStrategy} (${paReasonText})`
            : `Regime confirmed (${requiredConfirmations}/${requiredConfirmations} closed ${timeframe} bars): ${fromStrategy} → ${activeStrategy} (ADX ${adx.toFixed(1)})`;
      }
    }
  } else if (!isCandleClosed) {
    reason = `Awaiting closed ${timeframe} candle — holding ${activeStrategy} (ADX ${adx.toFixed(1)})`;
  } else {
    const elapsedHoldMs = Math.max(0, nowMs - lastSwitchedAt);
    holdRemainingMs = pendingCandidate ? Math.max(0, minHoldMs - elapsedHoldMs) : 0;
  }

  const autoSmcSweepActive = input.autoRegimeEnabled && hasValid1hCrtSweep;

  // Manual strategy selection ALWAYS overrides AUTO REGIME; re-enabling AUTO must be explicit.
  // Priority 1: SMC_FVG_SWEEP when a valid, non-expired, non-invalidated 1H 24-bar volume CRT sweep exists.
  const selectedStrategy: SniperStrategyId = input.autoRegimeEnabled
    ? autoSmcSweepActive
      ? 'SMC_FVG_SWEEP'
      : activeStrategy
    : input.manualSelectedStrategy;

  let priorityTier: AutoRegimePriorityTier | null = null;
  let selectedVia: AutoRegimeSelectionSource = 'MANUAL';

  if (input.autoRegimeEnabled) {
    if (selectedStrategy === 'SMC_FVG_SWEEP') {
      priorityTier = 1;
      selectedVia = 'PRIORITY_1_SMC_FVG';
    } else if (selectedStrategy === 'UNIFIED_MTF_PULLBACK') {
      priorityTier = 2;
      selectedVia = 'PRIORITY_2_SWING_50';
    } else if (selectedStrategy === 'PA_SNIPER_25' || selectedStrategy === 'CAMARILLA_SNAPBACK_25') {
      priorityTier = 3;
      selectedVia = 'PRIORITY_3_SNAP_25';
    } else {
      priorityTier = 4;
      selectedVia = 'PRIORITY_4_MICRO_15';
    }
  }

  if (autoSmcSweepActive) {
    switched = input.manualSelectedStrategy !== 'SMC_FVG_SWEEP';
    const biasTag =
      input.active1hCrtBias && input.active1hCrtBias !== 'NEUTRAL'
        ? ` · ${input.active1hCrtBias}`
        : '';
    reason = `AUTO REGIME [P1] → SMC_FVG_SWEEP (active 1H 24-bar volume CRT sweep${biasTag})`;
  }

  // Existing positions remain managed by their original strategy regardless of regime shift.
  const positionManagerStrategy: SniperStrategyId =
    input.openPositionOwnerStrategy || selectedStrategy;

  if (smcIndependentActive) {
    reason = `SMC FVG SWEEP independent manual mode active (AUTO REGIME bypassed · ADX ${adx.toFixed(1)} ${regimePhase})`;
  } else if (manualOverrideActive) {
    reason =
      input.manualSelectedStrategy === 'PA_SNIPER_25' && paModeActive
        ? `Manual override active: $25 PA SNIPER (Pure PA · ${paReasonText})`
        : `Manual override active: ${input.manualSelectedStrategy} (AUTO REGIME paused; preferred ${activeStrategy} at ADX ${adx.toFixed(1)})`;
  }

  const nextState: AutoRegimeState = {
    activeStrategy,
    regimePhase,
    regimeTimeframe: timeframe,
    lastSwitchedAt,
    lastClosedCandleTs,
    pendingCandidate,
    consecutiveConfirmations,
    lastConfirmedAdx: adx,
    directionalBias,
    lastUpdatedAt: nowMs,
  };

  return {
    autoRegimeEnabled: input.autoRegimeEnabled,
    selectedStrategy,
    preferredAutoStrategy: activeStrategy,
    positionManagerStrategy,
    priorityTier,
    selectedVia,
    dataInvalid: false,
    entriesBlocked: false,
    sweepFallbackTriggered,
    regimePhase,
    regimeTimeframe: timeframe,
    directionalBias,
    confirmedAdx: adx,
    switched,
    manualOverrideActive,
    smcIndependentActive,
    pendingCandidate,
    consecutiveConfirmations,
    requiredConfirmations,
    holdRemainingMs,
    hysteresisBlocked,
    reason,
    nextState,
  };
}


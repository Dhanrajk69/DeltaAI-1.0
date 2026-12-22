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
 * INSTITUTIONAL AUTO REGIME STATE MACHINE
 * - ADX < 18           -> CAMARILLA_SNAPBACK_25 ($25 Snapback)
 * - 18 <= ADX <= 25    -> EMA_9_21_MOMENTUM_5M  ($15 Micro)
 * - ADX > 25           -> UNIFIED_MTF_PULLBACK  ($50 Swing)
 * - SMC_FVG_SWEEP      -> Independently selectable (never forced into AUTO)
 * - ADX measures trend strength ONLY; directional bias is computed separately
 *   from EMA alignment (EMA9/21/50) and swing market structure (HH/HL vs LH/LL).
 * - Requires confirmed closed-candle readings, 2 consecutive confirmed readings,
 *   hysteresis around 18/25 boundaries, and a minimum regime holding period.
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

export interface AutoRegimeStateMachineInput {
  autoRegimeEnabled: boolean;
  manualSelectedStrategy: SniperStrategyId;
  /** Confirmed closed-candle ADX(14) reading on the configured regime timeframe */
  closedCandleAdx: number;
  /** Timestamp (ms or sec) uniquely identifying the closed candle */
  closedCandleTs: number;
  /** True only when the candle is confirmed closed; forming candles never advance confirmation */
  isCandleClosed?: boolean;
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
  /** Hysteresis buffer in ADX points around 18 and 25 boundaries (default: 1.0) */
  hysteresisBuffer?: number;
  /** Consecutive confirmed closed-candle readings required to switch (default: 2) */
  requiredConfirmations?: number;
  /** Minimum regime holding period in ms before switching again (default: 15 minutes) */
  minHoldMs?: number;
  /** If an open position already exists on the symbol, its owner strategy stays in control of that position */
  openPositionOwnerStrategy?: SniperStrategyId | null;
}

export interface AutoRegimeStateMachineResult {
  autoRegimeEnabled: boolean;
  /** Strategy currently selected for NEW trade evaluation (never forces a trade) */
  selectedStrategy: SniperStrategyId;
  /** Strategy recommended by ADX regime state machine (ignores manual override) */
  preferredAutoStrategy: AutoRoutableStrategyId;
  /** Strategy that owns any existing open position (preserved across regime shifts) */
  positionManagerStrategy: SniperStrategyId;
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
 * Pure boundary map for AUTO REGIME routing:
 * - ADX < 18          -> CAMARILLA_SNAPBACK_25 ($25 Snapback)
 * - 18 <= ADX <= 25   -> EMA_9_21_MOMENTUM_5M  ($15 Micro)
 * - ADX > 25          -> UNIFIED_MTF_PULLBACK  ($50 Swing)
 */
export function mapAdxToAutoRegimeStrategy(adx: number): AutoRoutableStrategyId {
  const v = Number.isFinite(adx) && adx > 0 ? adx : 0;
  if (v < 18) return 'CAMARILLA_SNAPBACK_25';
  if (v <= 25) return 'EMA_9_21_MOMENTUM_5M';
  return 'UNIFIED_MTF_PULLBACK';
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
 * Hysteresis check: determines whether `adx` has crossed cleanly beyond the
 * hysteresis band required to leave `currentStrategy` for `rawTarget`.
 */
function passesRegimeHysteresis(
  currentStrategy: AutoRoutableStrategyId,
  rawTarget: AutoRoutableStrategyId,
  adx: number,
  hysteresis: number
): boolean {
  if (currentStrategy === rawTarget) return true;
  const h = Math.max(0, hysteresis);

  if (currentStrategy === 'CAMARILLA_SNAPBACK_25') {
    // Leaving <18 range band requires ADX >= 18 + h (or > 25 + h for direct jump to $50)
    if (rawTarget === 'UNIFIED_MTF_PULLBACK') return adx > 25 + h;
    return adx >= 18 + h;
  }
  if (currentStrategy === 'EMA_9_21_MOMENTUM_5M') {
    // Leaving 18..25 band requires ADX < 18 - h (down to $25) or ADX > 25 + h (up to $50)
    if (rawTarget === 'CAMARILLA_SNAPBACK_25') return adx < 18 - h;
    if (rawTarget === 'UNIFIED_MTF_PULLBACK') return adx > 25 + h;
    return true;
  }
  // currentStrategy === 'UNIFIED_MTF_PULLBACK' (> 25)
  if (rawTarget === 'CAMARILLA_SNAPBACK_25') return adx < 18 - h;
  return adx <= 25 - h;
}

/**
 * Stateful AUTO REGIME Router with:
 * - Strict ADX boundaries: <18 ($25 Snapback), 18..25 inclusive ($15 Micro), >25 ($50 Swing)
 * - Hysteresis around 18 and 25 boundaries
 * - 2 consecutive confirmed closed-candle readings before switching
 * - Minimum regime holding period to eliminate whipsaw strategy flapping
 * - Independent SMC FVG Sweep (never overridden or auto-routed)
 * - Manual override support (disables AUTO REGIME; re-enabling AUTO must be explicit)
 * - Existing open position ownership preserved by original strategy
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
  const adx = hasValidAdx ? +rawAdx.toFixed(2) : Number(input.prevState?.lastConfirmedAdx || 0);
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
    input.prevState?.activeStrategy === 'CAMARILLA_SNAPBACK_25' ||
    input.prevState?.activeStrategy === 'EMA_9_21_MOMENTUM_5M' ||
    input.prevState?.activeStrategy === 'UNIFIED_MTF_PULLBACK';

  const initialAutoStrategy: AutoRoutableStrategyId = hasPrevActive
    ? (input.prevState!.activeStrategy as AutoRoutableStrategyId)
    : mapAdxToAutoRegimeStrategy(adx);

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

  let activeStrategy: AutoRoutableStrategyId = initialAutoStrategy;
  let lastSwitchedAt = prevLastSwitchedAt || nowMs;
  let lastClosedCandleTs = prevLastClosedCandleTs;
  let pendingCandidate: AutoRoutableStrategyId | null = prevPending;
  let consecutiveConfirmations = prevConfirmations;
  let switched = false;
  let hysteresisBlocked = false;
  let holdRemainingMs = 0;
  let reason = `Holding ${activeStrategy} (${regimePhase} · ADX ${adx.toFixed(1)} on ${timeframe})`;

  const isNewClosedCandle =
    isCandleClosed &&
    hasValidAdx &&
    (normalizedCandleTs === 0 || normalizedCandleTs > prevLastClosedCandleTs);

  if (!hasPrevActive && hasValidAdx && isCandleClosed) {
    // First-time bootstrap from confirmed closed candle
    activeStrategy = mapAdxToAutoRegimeStrategy(adx);
    lastSwitchedAt = nowMs;
    lastClosedCandleTs = normalizedCandleTs || nowMs;
    pendingCandidate = null;
    consecutiveConfirmations = 0;
    reason = `Initialized AUTO REGIME → ${activeStrategy} (${regimePhase} · ADX ${adx.toFixed(1)} on ${timeframe})`;
  } else if (isNewClosedCandle) {
    lastClosedCandleTs = normalizedCandleTs || nowMs;
    const rawTarget = mapAdxToAutoRegimeStrategy(adx);
    if (rawTarget === activeStrategy) {
      pendingCandidate = null;
      consecutiveConfirmations = 0;
      reason = `Confirmed ${activeStrategy} (${regimePhase} · ADX ${adx.toFixed(1)} on ${timeframe})`;
    } else if (!passesRegimeHysteresis(activeStrategy, rawTarget, adx, hysteresis)) {
      hysteresisBlocked = true;
      pendingCandidate = null;
      consecutiveConfirmations = 0;
      reason = `Hysteresis guard (±${hysteresis.toFixed(1)} ADX) kept ${activeStrategy} at ADX ${adx.toFixed(1)} (blocked switch to ${rawTarget})`;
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
        reason = `Confirming shift ${activeStrategy} → ${rawTarget}: ${consecutiveConfirmations}/${requiredConfirmations} closed ${timeframe} candles (ADX ${adx.toFixed(1)})`;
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
        reason = `Regime confirmed (${requiredConfirmations}/${requiredConfirmations} closed ${timeframe} bars): ${fromStrategy} → ${activeStrategy} (ADX ${adx.toFixed(1)})`;
      }
    }
  } else if (!isCandleClosed) {
    reason = `Awaiting closed ${timeframe} candle — holding ${activeStrategy} (ADX ${adx.toFixed(1)})`;
  } else {
    const elapsedHoldMs = Math.max(0, nowMs - lastSwitchedAt);
    holdRemainingMs = pendingCandidate ? Math.max(0, minHoldMs - elapsedHoldMs) : 0;
  }

  const smcIndependentActive = input.manualSelectedStrategy === 'SMC_FVG_SWEEP' && !input.autoRegimeEnabled;
  const manualOverrideActive = !input.autoRegimeEnabled;

  // Manual strategy selection ALWAYS overrides AUTO REGIME; re-enabling AUTO must be explicit.
  const selectedStrategy: SniperStrategyId = input.autoRegimeEnabled
    ? activeStrategy
    : input.manualSelectedStrategy;

  // Existing positions remain managed by their original strategy regardless of regime shift.
  const positionManagerStrategy: SniperStrategyId =
    input.openPositionOwnerStrategy || selectedStrategy;

  if (smcIndependentActive) {
    reason = `SMC FVG SWEEP independent manual mode active (AUTO REGIME bypassed · ADX ${adx.toFixed(1)} ${regimePhase})`;
  } else if (manualOverrideActive) {
    reason = `Manual override active: ${input.manualSelectedStrategy} (AUTO REGIME paused; preferred ${activeStrategy} at ADX ${adx.toFixed(1)})`;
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


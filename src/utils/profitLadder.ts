import type {
  NetProfitBreakdown,
  OptionStrategyPosition,
  StrategyTargetsConfig,
  TargetProfitMilestone,
} from '../types';
import {
  PAIR_SPECS,
  getPairSpec,
  roundPriceToPairTick,
  formatPairPrice,
  computePairCoinQty,
  getTickDecimals,
  computeRoundTripFeePerUnit,
  computeAntiWhipsawMinSlDistance,
  computeInstrumentAwareOrderSize,
  DELTA_MAKER_FEE_RATE,
  DELTA_TAKER_FEE_RATE,
  DELTA_GST_RATE,
} from './pairSpecs';
import { evaluateMarketRegime, type UnifiedMarketRegime } from './regimeGates';
import {
  DEFAULT_ESTIMATED_SLIPPAGE_PCT,
  clamp,
  isSlStrictlyBeyondEntry,
  isExchangeSlConfirmedForTarget,
  getPriceDecimals,
  resolveEffectiveTickSize,
  roundPriceToTickSize,
  roundPriceUpToTick,
  roundPriceDownToTick,
  roundPrice,
  formatLadderPriceValue,
  formatSignedUsd,
  formatSignedInr,
  computeCanonicalCprWidthPct,
} from './profitLadderMath';
import {
  type Closed5mEmaAtrSnapshot,
  type Closed5mEmaCrossoverSnapshot,
  type Closed15mMtfTrendResult,
  type AntiExhaustionPullbackZoneResult,
  computeClosed5mEmaAtr,
  computeClosed5mEmaCrossover,
  evaluateConsecutiveSameDirection5mBars,
  computeClosed15mEmaAlignment,
  computeClosed15mMtfTrend,
  evaluateAntiExhaustionPullbackZone,
  computeClosed1hEma20Slope,
  computeClosed1hEma50Trend,
  computeClosed5mVolumeRatio,
  computeClosedAdx14,
} from './profitLadderIndicators';

export {
  DEFAULT_ESTIMATED_SLIPPAGE_PCT,
  isSlStrictlyBeyondEntry,
  isExchangeSlConfirmedForTarget,
  getPriceDecimals,
  resolveEffectiveTickSize,
  roundPriceToTickSize,
  roundPriceUpToTick,
  roundPriceDownToTick,
  roundPrice,
  formatLadderPriceValue,
  formatSignedUsd,
  formatSignedInr,
  computeCanonicalCprWidthPct,
  type Closed5mEmaAtrSnapshot,
  type Closed5mEmaCrossoverSnapshot,
  type Closed15mMtfTrendResult,
  type AntiExhaustionPullbackZoneResult,
  computeClosed5mEmaAtr,
  computeClosed5mEmaCrossover,
  evaluateConsecutiveSameDirection5mBars,
  computeClosed15mEmaAlignment,
  computeClosed15mMtfTrend,
  evaluateAntiExhaustionPullbackZone,
  computeClosed1hEma20Slope,
  computeClosed1hEma50Trend,
  computeClosed5mVolumeRatio,
  computeClosedAdx14,
};

export { PAIR_SPECS, getPairSpec, roundPriceToPairTick, formatPairPrice, computePairCoinQty };

export type ProfitLadderSide = 'LONG' | 'SHORT';

export type ProfitLadderStrategyType =
  | 'PERP_MICRO_15'
  | 'PERP_PA_SNIPER_25'
  | 'PERP_CAMARILLA_25'
  | 'PERP_STANDARD_50'
  | 'PERP_SMC_FVG_SWEEP'
  | 'OPTIONS'
  | 'MANUAL';

export type ProfitLadderStepStatus = 'COMPLETED' | 'ACTIVE' | 'LOCKED';

export type ProfitLadderDirectionTone = 'PROFIT' | 'DRAWDOWN' | 'NEUTRAL';

export type HybridRunnerExitReason =
  | 'HYBRID_RUNNER_OPPOSITE_9_21_EMA_CROSS'
  | 'HYBRID_RUNNER_TRAIL_SL_HIT'
  | null;

export interface ProfitLadderPalette {
  solid: string;
  stroke: string;
  track: string;
  text: string;
  profitText: string;
  barGradient: string;
  glow: string;
}


export interface HybridRunnerEvalInput {
  side: ProfitLadderSide;
  entryPrice: number;
  tp2: number;
  tp3: number;
  currentActiveSl: number;
  markPrice: number;
  tp3Hit: boolean;
  ema9_5m?: number;
  ema21_5m?: number;
  atr5m?: number;
  isNewClosed5mBar?: boolean;
  /** When true, locks the runner minimum floor at tp3 (STEP 03 100% net target price) instead of tp2 */
  lockFloorAtTp3?: boolean;
}

export interface HybridRunnerEvalResult {
  runnerActive: boolean;
  slFloor: number;
  emaStop: number | null;
  nextActiveSl: number;
  shouldRatchetSl: boolean;
  oppositeEmaCrossExit: boolean;
  trailSlBreachedExit: boolean;
  shouldExitRunner: boolean;
  exitReason: HybridRunnerExitReason;
  modeLabel: string;
}

export interface ProfitLadderStep {
  stepNumber: 1 | 2 | 3 | 4;
  stepLabel: string;
  shortTitle: string;
  rMultiple: number;            // 1.00, 1.50, 2.25, 3.00 (reference) for Perps/Manual; 0.25..0.85 for Options
  milestonePct: number;         // 25, 50, 70, 85 for Options; 100, 150, 225, 300 (%R) for Perps
  targetPrice: number;          // Authoritative monotonic target price (or target spot for Options)
  targetOptionPremium?: number; // For Options strategies
  targetProfitUsd: number;
  targetProfitInr: number;
  currentProfitUsd: number;
  currentProfitInr: number;
  remainingDistancePrice: number;
  remainingDistancePct: number;
  closePct: number;             // 25/25/25/25 when lots >= 4; 0/0/0/100 when lots < 4
  closeContracts: number;
  trailInstruction: string;     // e.g. "SL → Breakeven+Fees", "SL → TP1", "SL → TP2", "9 EMA Trail + Opposite Cross"
  actionLabel: string;          // Concise human-readable execution action
  lotBadge: string;             // e.g. "Close 25% (2 cts)" or "100% RUNNER (2 cts)"
  status: ProfitLadderStepStatus;
  progressPct: number;          // 0..100 (or drawdown % on Step 01 when isReversing)
  isReversing: boolean;         // True ONLY on Step 01 during drawdown (anticlockwise rose ring)
  displayLabel: string;         // "COMPLETED" | "42%" | "-18%" | "RUN" | "0%"
  palette: ProfitLadderPalette;
  // Extended Runner metadata (populated on Step 04 for Perpetuals & Manual)
  isRunnerStep?: boolean;
  runnerTitle?: string;         // "STEP 04 · EXTENDED RUNNER (100% POSITION)"
  runnerModeLabel?: string;     // "5M EMA9+ATR TRAIL · NO MANDATORY TP EXIT"
  /** Reference milestone floor displayed on Step 04 (actual TP3 price, NOT TP2; stop execution remains subject to slippage) */
  referenceFloorPrice?: number;
  /** Backward-compatible alias equal to referenceFloorPrice (TP3) */
  guaranteedFloorPrice?: number;
  activeRunnerTrailSl?: number;
  currentRMultiple?: number;
  extendedRunnerEnabled?: boolean;
}

export type ProfitLadderStageCode =
  | 'INITIAL'
  | 'BE_1R'
  | 'TP1_LOCK_075R'
  | 'TP1_BE'
  | 'TP2_LOCK'
  | 'TP3_LOCK'
  | 'RUNNER_9EMA';

export type StopLossSyncStatus =
  | 'SYNCED'
  | 'SYNCING'
  | 'RETRYING'
  | 'FAILED'
  | 'RECONCILING';

export interface DynamicBreakevenInput {
  entryPrice: number;
  side: ProfitLadderSide;
  symbol?: string;
  tickSize?: number;
  coinQty?: number;
  contracts?: number;
  /** Actual commission paid on entry in USD (takes priority over entryFeeRate when > 0 and coinQty > 0) */
  actualEntryFeeUsd?: number;
  /** Set true if actualEntryFeeUsd already includes GST so GST is not double-counted on entry */
  actualEntryFeeIncludesGst?: boolean;
  /** Whether entry filled as Maker (default true = 0.02% on Delta Exchange India) or Taker (0.059%) */
  isMakerEntry?: boolean;
  /** Explicit entry fee rate override (e.g. 0.0002) */
  entryFeeRate?: number;
  /** Estimated exit fee rate (default Delta Taker 0.00059 for stop-market exits) */
  exitFeeRate?: number;
  /** Tax/GST rate on exchange fees (default 0.18 = 18% GST on Delta Exchange India) */
  gstRate?: number;
  /** Estimated stop-exit slippage fraction (default 0.0002 = 2 bps / 0.02%) */
  estimatedSlippagePct?: number;
  /** Net accrued funding cost in USD (positive = paid by trader; negative = received) */
  accruedFundingUsd?: number;
  /** Estimated per-interval funding rate when accruedFundingUsd is unavailable (default 0) */
  estimatedFundingRate?: number;
  /** Expected number of funding intervals held (default 0 for intraday) */
  expectedFundingIntervals?: number;
  /** Extra protective ticks beyond exact fee coverage (default 0; conservative directional tick rounding already guarantees >= exact cost) */
  extraSafetyTicks?: number;
}

export interface DynamicBreakevenBreakdown {
  breakevenPrice: number;
  entryPrice: number;
  side: ProfitLadderSide;
  tickSize: number;
  entryFeePerUnit: number;
  exitFeePerUnit: number;
  gstPerUnit: number;
  slippagePerUnit: number;
  fundingPerUnit: number;
  totalBufferPerUnit: number;
  totalBufferPct: number;
}

export interface InitialRiskSnapshot {
  side: ProfitLadderSide;
  symbol?: string;
  tickSize: number;
  entryPrice: number;
  initialStopLoss: number;
  initialRiskDistance: number; // Immutable 1R = |entryPrice - initialStopLoss|
  step1LockPrice: number;      // +0.75R protective stop lock upon reaching TP1 (+1.5R)
  oneRPrice: number;           // +1.0R milestone price (Step 01: dynamic BE+Fees trigger)
  tp1: number;                 // 1.5R milestone (Step 02: lock +0.75R)
  tp2: number;                 // 2.0R milestone (Step 03: lock +1.5R + activate 5m EMA9 trail)
  tp3: number;                 // 3.0R milestone (Step 04: lock +2.0R + full-position trail / Runner floor)
  tp4: number;                 // 3.0R Runner target reference
}

export interface ProfitLadderInput {
  side: ProfitLadderSide;
  entryPrice: number;
  /** Immutable Initial Stop Loss set at entry (takes strict precedence over stopLoss for 1R anchoring) */
  initialStopLoss?: number;
  /** Optional pre-stored immutable 1R distance captured at entry */
  initialRiskDistance?: number;
  stopLoss: number;             // Initial stop loss (backward-compatible anchor when initialStopLoss is omitted)
  activeStopLoss?: number;      // Live ratcheted/trailed stop loss (strictly separated from initialStopLoss)
  /** Separate intended protective stop price (while exchange sync is pending/retrying/reconciling) */
  intendedStopLoss?: number | null;
  liveExchangeStopLoss?: number | null; // Verified live exchange stop_loss_price from Delta Exchange India
  stopLossSyncStatus?: StopLossSyncStatus;
  stopLossSyncError?: string | null;
  requireExchangeSlConfirmation?: boolean; // When true (LIVE mode), steps NEVER mark COMPLETED without confirmed live exchange SL
  size: number;
  contracts?: number;
  markPrice: number;
  strategyType: ProfitLadderStrategyType;
  symbol?: string;
  /** Explicit exchange tick-size override (defaults to getPairSpec(symbol).tickSize when symbol is provided) */
  tickSize?: number;
  /** Optional dynamic breakeven cost inputs (actual entry fees, exit fees, slippage, funding) */
  breakevenOptions?: Omit<DynamicBreakevenInput, 'entryPrice' | 'side'>;
  /** Optional explicit dollar target override ($15 / $25 / $50 or configured value) */
  strategyTargetUsd?: number;
  /** Strategy-level configurable target profiles */
  strategyTargetsConfig?: Partial<StrategyTargetsConfig>;
  /** Optional Extended Runner mode (OFF by default: STEP 03 exits 100%) */
  extendedRunnerEnabled?: boolean;
  /** Realized P&L USD already booked if any */
  realizedPnlUsd?: number;
  isTradeActive?: boolean;
  unrealizedPnlUsd?: number;
  optionPosition?: OptionStrategyPosition | null;
  maxProfitUsd?: number;
  maxRiskUsd?: number;
  hitFlags?: [boolean, boolean, boolean, boolean];
  highestStageReached?: 0 | 1 | 2 | 3 | 4;
  usdInrRate?: number;
  currencyPrefix?: string;
  netBreakevenPrice?: number;
  totalFrictionUsd?: number;
  ema9_5m?: number;
  ema21_5m?: number;
  atr5m?: number;
  earlyBeArmed?: boolean;
  /** Optional percentage trailing stop offset behind favorable price (0 = disabled, 0.10–5.00%) */
  trailingStopOffsetPct?: number;
  autoHedgeArmed?: boolean;
  autoHedgeTriggerR?: number;
  hedgeStatusOverride?: string;
}

export interface ProfitLadderResult {
  side: ProfitLadderSide;
  strategyType: ProfitLadderStrategyType;
  strategyLabel: string;
  isTradeActive: boolean;
  isDrawdown: boolean;
  isSmallLotTrailMode: boolean; // True when lots < 4 (1–3 cts: SL ratchet + 100% Runner)
  lots: number;
  entryPrice: number;
  markPrice: number;
  /** Immutable initial stop loss recorded at entry (NEVER overwritten by trailed SL) */
  initialStopLoss: number;
  /** Backward-compatible alias equal to initialStopLoss */
  stopLoss: number;
  /** Current live/trailed stop loss (strictly separate from initialStopLoss) */
  activeStopLoss: number;
  /** Intended protective stop target calculated by ratchet model (separate from exchange-confirmed stop) */
  intendedStopLoss: number;
  liveExchangeStopLoss: number | null;
  /** Exchange-confirmed stop price (immediately equals intendedStopLoss in Paper mode) */
  exchangeConfirmedSl: number | null;
  stopLossSyncStatus: StopLossSyncStatus;
  stopLossSyncError: string | null;
  isBePlusFeesProtected: boolean;
  /** Immutable 1R distance = |entryPrice - initialStopLoss| */
  initialRiskDistance: number;
  /** Backward-compatible alias equal to initialRiskDistance */
  riskDistance: number;
  /** +0.75R protective stop lock level upon reaching TP1 (+1.5R) */
  step1LockPrice: number;
  /** Exact +1.0R milestone price */
  oneRPrice: number;
  tp1: number;
  tp2: number;
  tp3: number;
  tp4: number;                  // Reference 4.5R projection (Step 04 is uncapped Runner)
  /** Current lifecycle stage code & human-readable label */
  currentStage: ProfitLadderStageCode;
  currentStageLabel: string;
  /** Protective stop reference level (= activeStopLoss) and estimated USD / R outcome if filled at stop (subject to slippage) */
  protectedProfitFloorPrice: number;
  protectedProfitFloorUsd: number;
  protectedProfitFloorR: number;
  /** Dynamic fee-buffered breakeven calculation breakdown (entry fee + exit fee + GST + slippage + funding) */
  breakevenBreakdown: DynamicBreakevenBreakdown;
  livePnlUsd: number;
  livePnlInr: number;
  overallProgressPct: number;   // 0..100 positive progress across Entry -> TP3/Runner
  drawdownPct: number;          // 0..100 adverse distance Entry -> Initial StopLoss
  continuumPositionPct: number; // 0 (SL) .. 25 (Entry) .. 100 (Runner)
  activeStepIndex: 1 | 2 | 3 | 4;
  highestStageReached: 0 | 1 | 2 | 3 | 4;
  /** Highest milestone genuinely achieved by live mark price (never frozen by unconfirmed exchange SL) */
  highestAchievedStep: 0 | 1 | 2 | 3 | 4;
  earlyBeArmed?: boolean;
  earlyBeTriggerPrice: number;
  feeBufferedBePrice: number;
  earlyBeProgressPct: number;
  earlyBeStatus: 'LOCKED' | 'ACTIVE' | 'SYNCING_SL' | 'COMPLETED';
  earlyBeVerifiedCompleted: boolean;
  protectedSlLabel: string;
  allCompleted: boolean;
  directionBadgeText: string;   // e.g. "SHORT · IN PROFIT (+38%)" or "SHORT · DRAWDOWN (-22%)"
  directionBadgeTone: ProfitLadderDirectionTone;
  overallPalette: ProfitLadderPalette;
  steps: [ProfitLadderStep, ProfitLadderStep, ProfitLadderStep, ProfitLadderStep];
  // Hybrid Runner live state
  isRunnerActive: boolean;
  runnerFloorPrice: number;
  activeRunnerTrailSl: number;
  runnerModeLabel: string;
  // Trailing Stop Offset % synchronized with Ladder
  trailingStopOffsetPct?: number;
  pctTrailCandidate?: number | null;
  pctTrailActive?: boolean;
  // Options-specific summary fields when strategyType === 'OPTIONS'
  maxProfitUsd?: number;
  maxRiskUsd?: number;
  lowerBreakeven?: number;
  upperBreakeven?: number;
  // Auto-Hedge Shield Telemetry
  autoHedgeArmed?: boolean;
  autoHedgeTriggerR?: number;
  currentDrawdownR?: number;
  hedgeFiring?: boolean;
  hedgeTriggerPrice?: number;
  hedgeStatus?: string;
  hedgeSymbol?: string;
  // Unified Net Profit Engine ($15 / $25 / $50)
  selectedTargetUsd?: number;
  targetExitPrice?: number;
  netProfitBreakdown?: NetProfitBreakdown;
  targetMilestones?: TargetProfitMilestone[];
  extendedRunnerEnabled?: boolean;
  shouldTriggerFullTargetExit?: boolean;
}

export const HYBRID_RUNNER_MODE_FULL = 'MODE: FULL-POSITION RATCHET (5M EMA9+ATR TRAIL · NO MANDATORY EXIT)';
export const HYBRID_RUNNER_MODE_SHORT = '100% Position · 5m EMA9+ATR Trail · No Mandatory TP Exit';
export const HYBRID_RUNNER_ATR_MULTIPLIER = 0.15;
export const DEFAULT_TRAILING_STOP_OFFSET_PCT = 0;
export const TRAILING_STOP_OFFSET_PRESETS = [0, 0.25, 0.5, 1.0, 1.5] as const;

export function clampTrailingStopOffsetPct(raw: unknown): number {
  if (raw === null || raw === undefined || raw === '') return 0;
  const num = Number(raw);
  if (!Number.isFinite(num) || num <= 0) return 0;
  return +Math.max(0.1, Math.min(5.0, num)).toFixed(2);
}

/**
 * Computes a Ladder-synchronized percentage trailing stop candidate from live mark price.
 * Only activates once either:
 *   1. The offset trail already locks strictly above/below fee-buffered breakeven, OR
 *   2. Step 00 (+1.0R BE) is reached AND the trail price meets/beats fee-buffered breakeven.
 * Never loosens below fee-buffered breakeven or Ladder profit floors.
 */
export function computePctTrailCandidate(params: {
  side: ProfitLadderSide;
  markPrice: number;
  feeBufferedBePrice: number;
  trailingStopOffsetPct?: number;
  step00BeReached?: boolean;
  tickSize: number;
}): number | null {
  const offsetPct = clampTrailingStopOffsetPct(params.trailingStopOffsetPct);
  if (offsetPct <= 0) return null;
  const mark = params.markPrice;
  if (!Number.isFinite(mark) || mark <= 0) return null;

  const isShort = params.side === 'SHORT';
  const tick = Math.max(1e-8, Number.isFinite(params.tickSize) && params.tickSize > 0 ? params.tickSize : 0.5);
  const rawTrail = isShort ? mark * (1 + offsetPct / 100) : mark * (1 - offsetPct / 100);
  const snapped = isShort
    ? roundPriceUpToTick(rawTrail, tick)
    : roundPriceDownToTick(Math.max(tick, rawTrail), tick);

  // Must always remain on the protective side of live mark price
  if (isShort ? snapped <= mark : snapped >= mark) return null;

  // Synchronize with Ladder: never place trailing SL on the loss side of fee-buffered breakeven
  const beFloor = params.feeBufferedBePrice;
  if (Number.isFinite(beFloor) && beFloor > 0) {
    const clearsFeeBufferedBe = isShort ? snapped <= beFloor + 1e-9 : snapped >= beFloor - 1e-9;
    if (!clearsFeeBufferedBe) return null;
  } else if (!params.step00BeReached) {
    return null;
  }

  return snapped;
}

const PERP_R_MULTIPLES: readonly [number, number, number, number] = [1.5, 2.5, 3.5, 4.5];
const OPTIONS_MILESTONE_PCTS: readonly [number, number, number, number] = [25, 50, 70, 85];
const LARGE_LOT_PCTS: readonly [number, number, number, number] = [0, 0, 0, 0];

const PALETTE_CYAN: ProfitLadderPalette = {
  solid: '#38BDF8',
  stroke: '#38BDF8',
  track: 'rgba(56, 189, 248, 0.14)',
  text: '#38BDF8',
  profitText: '#38BDF8',
  barGradient: 'linear-gradient(90deg, #0284C7 0%, #38BDF8 100%)',
  glow: 'none',
};

const PALETTE_TEAL: ProfitLadderPalette = {
  solid: '#10B981',
  stroke: '#10B981',
  track: 'rgba(16, 185, 129, 0.14)',
  text: '#34D399',
  profitText: '#34D399',
  barGradient: 'linear-gradient(90deg, #38BDF8 0%, #10B981 100%)',
  glow: 'none',
};

const PALETTE_EMERALD: ProfitLadderPalette = {
  solid: '#10B981',
  stroke: '#10B981',
  track: 'rgba(16, 185, 129, 0.14)',
  text: '#A7F3D0',
  profitText: '#10B981',
  barGradient: 'linear-gradient(90deg, #059669 0%, #10B981 100%)',
  glow: 'none',
};

const PALETTE_DRAWDOWN: ProfitLadderPalette = {
  solid: '#F87171',
  stroke: '#F87171',
  track: 'rgba(248, 113, 113, 0.16)',
  text: '#FECACA',
  profitText: '#F87171',
  barGradient: 'linear-gradient(90deg, #FECACA 0%, #F87171 55%, #991B1B 100%)',
  glow: 'none',
};

const PALETTE_LOCKED: ProfitLadderPalette = {
  solid: '#64748B',
  stroke: '#64748B',
  track: 'rgba(148, 163, 184, 0.10)',
  text: '#94A3B8',
  profitText: '#94A3B8',
  barGradient: 'linear-gradient(90deg, #1B283E 0%, #64748B 100%)',
  glow: 'none',
};


/**
 * Canonical Profit Ladder R-multiples anchored strictly to 1R = |entryPrice - initialStopLoss|:
 * - Step 01 (+1.0R BE Trigger): priceAtR(1.0)
 * - Step 02 (+1.5R Profit Lock): priceAtR(1.5)
 * - Step 03 (+2.0R Partial/Lock): priceAtR(2.0)
 * - Step 04 (+3.0R / Runner): priceAtR(3.0)
 */
export const PROFIT_LADDER_R_MULTIPLES: readonly [number, number, number, number] = [
  1.0,
  1.5,
  2.0,
  3.0,
];

/**
 * Single authoritative R-multiple trigger price calculator for both UI Profit Ladder
 * and backend trailing/auto-stage evaluation (serverAutoEngine.ts).
 * - riskDistance = |entryPrice - initialStopLoss|
 * - LONG:  entryPrice + (riskDistance * rMultiple)
 * - SHORT: entryPrice - (riskDistance * rMultiple)
 */
export function computePriceAtR(params: {
  entryPrice: number;
  initialStopLoss: number;
  side: ProfitLadderSide;
  rMultiple: number;
  tickSize?: number;
  symbol?: string;
  riskDistance?: number;
}): number {
  const isShort = params.side === 'SHORT';
  const rawEntry = Number.isFinite(params.entryPrice) && params.entryPrice > 0 ? params.entryPrice : 1;
  const tickSize = resolveEffectiveTickSize(params.symbol, params.tickSize, rawEntry);
  const entryPrice = roundPriceToTickSize(rawEntry, tickSize);
  const explicitDist =
    typeof params.riskDistance === 'number' &&
    Number.isFinite(params.riskDistance) &&
    params.riskDistance >= tickSize
      ? roundPriceToTickSize(params.riskDistance, tickSize)
      : Math.max(
          tickSize,
          roundPriceToTickSize(Math.abs(entryPrice - params.initialStopLoss), tickSize)
        );
  const raw = isShort
    ? entryPrice - explicitDist * params.rMultiple
    : entryPrice + explicitDist * params.rMultiple;
  return roundPriceToTickSize(Math.max(tickSize, raw), tickSize);
}

/**
 * Authoritative Immutable Initial Risk Snapshot:
 * Anchors 1R = |entryPrice - initialStopLoss| across both LONG and SHORT.
 * - step1LockPrice = priceAtR(0.75) (protective lock when +1.5R triggers)
 * - oneRPrice      = priceAtR(1.0)  (Step 01 +1.0R BE+Fees Trigger)
 * - tp1            = priceAtR(1.5)  (Step 02 +1.5R Profit Lock)
 * - tp2            = priceAtR(2.0)  (Step 03 +2.0R Partial/Lock)
 * - tp3            = priceAtR(3.0)  (Step 04 +3.0R / Runner)
 * - tp4            = priceAtR(3.0)  (Runner target reference)
 * All levels use exchange tick-size rounding and strictly enforce LONG/SHORT monotonicity.
 */
export function computeInitialRiskSnapshot(params: {
  side: ProfitLadderSide;
  entryPrice: number;
  initialStopLoss: number;
  symbol?: string;
  tickSize?: number;
  initialRiskDistance?: number;
}): InitialRiskSnapshot {
  const isShort = params.side === 'SHORT';
  const rawEntry = Number.isFinite(params.entryPrice) && params.entryPrice > 0 ? params.entryPrice : 1;
  const tickSize = resolveEffectiveTickSize(params.symbol, params.tickSize, rawEntry);
  const entryPrice = roundPriceToTickSize(rawEntry, tickSize);

  const rawSl = Number.isFinite(params.initialStopLoss) && params.initialStopLoss > 0 ? params.initialStopLoss : 0;
  const slIsOnRiskSide = rawSl > 0 && (isShort ? rawSl > entryPrice : rawSl < entryPrice);

  let initialRiskDistance: number;
  let initialStopLoss: number;

  if (typeof params.initialRiskDistance === 'number' && Number.isFinite(params.initialRiskDistance) && params.initialRiskDistance >= tickSize) {
    initialRiskDistance = roundPriceToTickSize(params.initialRiskDistance, tickSize);
    initialStopLoss = slIsOnRiskSide
      ? roundPriceToTickSize(rawSl, tickSize)
      : roundPriceToTickSize(
          Math.max(tickSize, isShort ? entryPrice + initialRiskDistance : entryPrice - initialRiskDistance),
          tickSize
        );
  } else if (slIsOnRiskSide) {
    initialStopLoss = roundPriceToTickSize(rawSl, tickSize);
    initialRiskDistance = Math.max(tickSize, roundPriceToTickSize(Math.abs(entryPrice - initialStopLoss), tickSize));
  } else {
    const fallbackDist = Math.max(tickSize, entryPrice * 0.0045);
    initialRiskDistance = roundPriceToTickSize(fallbackDist, tickSize);
    initialStopLoss = roundPriceToTickSize(
      Math.max(tickSize, isShort ? entryPrice + initialRiskDistance : entryPrice - initialRiskDistance),
      tickSize
    );
  }

  const levelAt = (rMultiple: number): number =>
    computePriceAtR({
      entryPrice,
      initialStopLoss,
      side: params.side,
      rMultiple,
      tickSize,
      symbol: params.symbol,
      riskDistance: initialRiskDistance,
    });

  const step1LockPrice = levelAt(0.75);
  const oneRPrice = levelAt(PROFIT_LADDER_R_MULTIPLES[0]); // 1.0R
  const tp1 = levelAt(PROFIT_LADDER_R_MULTIPLES[1]);       // 1.5R
  let tp2 = levelAt(PROFIT_LADDER_R_MULTIPLES[2]);         // 2.0R
  if (isShort ? tp2 >= tp1 : tp2 <= tp1) {
    tp2 = roundPriceToTickSize(Math.max(tickSize, isShort ? tp1 - tickSize : tp1 + tickSize), tickSize);
  }
  let tp3 = levelAt(PROFIT_LADDER_R_MULTIPLES[3]);         // 3.0R
  if (isShort ? tp3 >= tp2 : tp3 <= tp2) {
    tp3 = roundPriceToTickSize(Math.max(tickSize, isShort ? tp2 - tickSize : tp2 + tickSize), tickSize);
  }
  const tp4 = tp3;

  return {
    side: params.side,
    symbol: params.symbol,
    tickSize,
    entryPrice,
    initialStopLoss,
    initialRiskDistance,
    step1LockPrice,
    oneRPrice,
    tp1,
    tp2,
    tp3,
    tp4,
  };
}

/**
 * Calculates true fee-buffered breakeven price dynamically from:
 * - Actual entry fee (USD commission when provided, else maker/taker fee rate)
 * - Estimated exit fee (default Delta Taker 0.059% for stop-market exits)
 * - Exchange GST on trading fees (default 18% GST on Delta Exchange India)
 * - Estimated stop-exit slippage (default 0.02% / 2 bps)
 * - Accrued or estimated funding cost where applicable
 * Always rounds conservatively into profit using exchange tickSize (ceil for LONG, floor for SHORT)
 * so a breakeven stop never scratches negative after fees. NEVER uses a hardcoded 0.28% constant.
 */
export function computeDynamicFeeBufferedBreakeven(
  input: DynamicBreakevenInput
): DynamicBreakevenBreakdown {
  const safeEntry = Number.isFinite(input.entryPrice) && input.entryPrice > 0 ? input.entryPrice : 0;
  const tickSize = resolveEffectiveTickSize(input.symbol, input.tickSize, safeEntry);
  if (safeEntry <= 0) {
    return {
      breakevenPrice: 0,
      entryPrice: 0,
      side: input.side,
      tickSize,
      entryFeePerUnit: 0,
      exitFeePerUnit: 0,
      gstPerUnit: 0,
      slippagePerUnit: 0,
      fundingPerUnit: 0,
      totalBufferPerUnit: 0,
      totalBufferPct: 0,
    };
  }

  const effectiveCoinQty =
    typeof input.coinQty === 'number' && Number.isFinite(input.coinQty) && input.coinQty > 0
      ? input.coinQty
      : typeof input.contracts === 'number' && Number.isFinite(input.contracts) && input.contracts > 0 && input.symbol
      ? computePairCoinQty(input.contracts, input.symbol)
      : 0;

  const isMakerEntry = input.isMakerEntry !== false;
  const entryRate =
    typeof input.entryFeeRate === 'number' && Number.isFinite(input.entryFeeRate) && input.entryFeeRate >= 0
      ? input.entryFeeRate
      : isMakerEntry
      ? DELTA_MAKER_FEE_RATE
      : DELTA_TAKER_FEE_RATE;
  const exitRate =
    typeof input.exitFeeRate === 'number' && Number.isFinite(input.exitFeeRate) && input.exitFeeRate >= 0
      ? input.exitFeeRate
      : DELTA_TAKER_FEE_RATE;
  const gstRate =
    typeof input.gstRate === 'number' && Number.isFinite(input.gstRate) && input.gstRate >= 0
      ? input.gstRate
      : DELTA_GST_RATE;
  const slippagePct =
    typeof input.estimatedSlippagePct === 'number' && Number.isFinite(input.estimatedSlippagePct) && input.estimatedSlippagePct >= 0
      ? input.estimatedSlippagePct
      : DEFAULT_ESTIMATED_SLIPPAGE_PCT;

  const hasActualEntryFee =
    typeof input.actualEntryFeeUsd === 'number' &&
    Number.isFinite(input.actualEntryFeeUsd) &&
    input.actualEntryFeeUsd > 0 &&
    effectiveCoinQty > 0;

  const entryFeePerUnit = hasActualEntryFee
    ? input.actualEntryFeeUsd! / effectiveCoinQty
    : safeEntry * entryRate;

  const exitFeePerUnit = safeEntry * exitRate;

  const gstPerUnit =
    hasActualEntryFee && input.actualEntryFeeIncludesGst
      ? exitFeePerUnit * gstRate
      : (entryFeePerUnit + exitFeePerUnit) * gstRate;

  const slippagePerUnit = safeEntry * slippagePct;

  let fundingPerUnit = 0;
  if (typeof input.accruedFundingUsd === 'number' && Number.isFinite(input.accruedFundingUsd) && effectiveCoinQty > 0) {
    // Only widen breakeven for net funding paid (never place breakeven on the loss side of entry)
    fundingPerUnit = Math.max(0, input.accruedFundingUsd) / effectiveCoinQty;
  } else if (
    typeof input.estimatedFundingRate === 'number' &&
    Number.isFinite(input.estimatedFundingRate) &&
    typeof input.expectedFundingIntervals === 'number' &&
    Number.isFinite(input.expectedFundingIntervals) &&
    input.expectedFundingIntervals > 0
  ) {
    fundingPerUnit = Math.max(0, safeEntry * input.estimatedFundingRate * input.expectedFundingIntervals);
  }

  const extraTicks = Math.max(0, Math.floor(Number(input.extraSafetyTicks ?? 0)));
  const rawBufferPerUnit = entryFeePerUnit + exitFeePerUnit + gstPerUnit + slippagePerUnit + fundingPerUnit;
  const rawTarget =
    input.side === 'SHORT'
      ? safeEntry - rawBufferPerUnit - extraTicks * tickSize
      : safeEntry + rawBufferPerUnit + extraTicks * tickSize;

  let breakevenPrice =
    input.side === 'SHORT'
      ? roundPriceDownToTick(rawTarget, tickSize)
      : roundPriceUpToTick(rawTarget, tickSize);

  // Ensure breakeven is strictly on the profit side of entry by at least 1 exchange tick
  if (input.side === 'SHORT' && breakevenPrice >= safeEntry) {
    breakevenPrice = roundPriceToTickSize(Math.max(tickSize, safeEntry - tickSize), tickSize);
  } else if (input.side === 'LONG' && breakevenPrice <= safeEntry) {
    breakevenPrice = roundPriceToTickSize(safeEntry + tickSize, tickSize);
  }

  const effectiveBufferPerUnit = Math.abs(breakevenPrice - safeEntry);
  return {
    breakevenPrice,
    entryPrice: roundPriceToTickSize(safeEntry, tickSize),
    side: input.side,
    tickSize,
    entryFeePerUnit: +entryFeePerUnit.toFixed(6),
    exitFeePerUnit: +exitFeePerUnit.toFixed(6),
    gstPerUnit: +gstPerUnit.toFixed(6),
    slippagePerUnit: +slippagePerUnit.toFixed(6),
    fundingPerUnit: +fundingPerUnit.toFixed(6),
    totalBufferPerUnit: +effectiveBufferPerUnit.toFixed(6),
    totalBufferPct: safeEntry > 0 ? +((effectiveBufferPerUnit / safeEntry) * 100).toFixed(4) : 0,
  };
}

/**
 * Computes Fee-Buffered Breakeven price dynamically from actual/estimated entry fee, exit fee,
 * 18% GST, slippage, and funding (NO hardcoded 0.28%).
 * Backward-compatible signature: accepts either an explicit `DynamicBreakevenInput` options object
 * or an optional custom buffer fraction override.
 */
export function computeFeeAdjustedBreakeven(
  entryPrice: number,
  side: ProfitLadderSide,
  optionsOrBufferPct?: number | Omit<DynamicBreakevenInput, 'entryPrice' | 'side'>
): number {
  const safeEntry = Number.isFinite(entryPrice) && entryPrice > 0 ? entryPrice : 0;
  if (safeEntry <= 0) return 0;

  if (typeof optionsOrBufferPct === 'number' && Number.isFinite(optionsOrBufferPct) && optionsOrBufferPct > 0) {
    const tickSize = resolveEffectiveTickSize(undefined, undefined, safeEntry);
    const raw = side === 'SHORT' ? safeEntry * (1 - optionsOrBufferPct) : safeEntry * (1 + optionsOrBufferPct);
    return side === 'SHORT' ? roundPriceDownToTick(raw, tickSize) : roundPriceUpToTick(raw, tickSize);
  }

  const opts = typeof optionsOrBufferPct === 'object' && optionsOrBufferPct !== null ? optionsOrBufferPct : {};
  return computeDynamicFeeBufferedBreakeven({
    ...opts,
    entryPrice: safeEntry,
    side,
  }).breakevenPrice;
}

/**
 * Computes Step 01 (TP1) cushioned Stop-Loss = Entry ± (Fees + 0.10% wick cushion)
 * positioned on the protective side of Entry (below Entry for LONG, above Entry for SHORT)
 * so minor 5m wick pullbacks do not prematurely scratch out the remaining 75% contracts at $0.00.
 * Exact Breakeven+Fees / TP1 lock engages cleanly on Step 02 (TP2).
 */
export function computeStep1CushionedStopLoss(
  entryPrice: number,
  side: ProfitLadderSide,
  symbol?: string,
  feeBufferPct = 0.0012,
  wickCushionPct = 0.0010
): number {
  const safeEntry = Number.isFinite(entryPrice) && entryPrice > 0 ? entryPrice : 0;
  if (safeEntry <= 0) return 0;
  const totalOffsetPct = Math.max(0, feeBufferPct) + Math.max(0, wickCushionPct);
  const raw =
    side === 'SHORT'
      ? safeEntry * (1 + totalOffsetPct)
      : safeEntry * (1 - totalOffsetPct);
  return symbol ? roundPriceToPairTick(raw, symbol) : roundPrice(raw, safeEntry);
}

/**
 * Strictly monotonic forward-only Stop-Loss Ratchet calculator:
 * - Step 0: Initial SL
 * - Step 1 locked: Dynamic Fee-Buffered Breakeven (actual entry fee + exit fee + GST + slippage + funding)
 * - Step 2 locked: Lock TP1 price
 * - Step 3 / Step 4 locked: Lock TP2 floor or tighter 9-EMA trail
 *   (Math.max(prevLockedSl, candidateSl) for LONG; Math.min(prevLockedSl, candidateSl) for SHORT)
 * NEVER reverts to a looser or previous stop-loss level.
 */
function snapToDeltaTickSize(price: number, referencePrice?: number, symbol?: string, explicitTickSize?: number): number {
  if (!Number.isFinite(price) || price <= 0) return 0;
  if (typeof explicitTickSize === 'number' && Number.isFinite(explicitTickSize) && explicitTickSize > 0) {
    return roundPriceToTickSize(price, explicitTickSize);
  }
  if (symbol) {
    return roundPriceToPairTick(price, symbol);
  }
  const tickSize = resolveEffectiveTickSize(undefined, undefined, referencePrice ?? price);
  return roundPriceToTickSize(price, tickSize);
}

export function computeMonotonicLockedStopLoss(params: {
  side: ProfitLadderSide;
  entryPrice: number;
  initialSl: number;
  tp1: number;
  tp2: number;
  tp3?: number;
  lockStep3AtTp3?: boolean;
  highestStepReached: 0 | 1 | 2 | 3 | 4;
  step00BeReached?: boolean;
  step1LockPrice?: number;
  prevLockedSl?: number;
  markPrice?: number;
  ema9_5m?: number;
  atr5m?: number;
  atrMultiplier?: number;
  isNewClosed5mBar?: boolean;
  symbol?: string;
  tickSize?: number;
  feeBufferedBePrice?: number;
  trailingStopOffsetPct?: number;
  breakevenOptions?: Omit<DynamicBreakevenInput, 'entryPrice' | 'side'>;
}): number {
  const {
    side,
    entryPrice,
    initialSl,
    tp1,
    tp2,
    tp3,
    lockStep3AtTp3 = false,
    highestStepReached,
    step00BeReached = false,
    step1LockPrice,
    prevLockedSl,
    markPrice,
    ema9_5m,
    atr5m,
    atrMultiplier = HYBRID_RUNNER_ATR_MULTIPLIER,
    isNewClosed5mBar = true,
    symbol,
    tickSize,
    feeBufferedBePrice,
    trailingStopOffsetPct,
    breakevenOptions,
  } = params;
  const isShort = side === 'SHORT';
  const safeRef = entryPrice > 0 ? entryPrice : initialSl > 0 ? initialSl : 1;
  const effTick = resolveEffectiveTickSize(symbol, tickSize, safeRef);
  const beWithFees =
    typeof feeBufferedBePrice === 'number' && Number.isFinite(feeBufferedBePrice) && feeBufferedBePrice > 0
      ? snapToDeltaTickSize(feeBufferedBePrice, safeRef, symbol, tickSize)
      : computeDynamicFeeBufferedBreakeven({
          ...breakevenOptions,
          entryPrice: safeRef,
          side,
          symbol: breakevenOptions?.symbol ?? symbol,
          tickSize: breakevenOptions?.tickSize ?? tickSize,
        }).breakevenPrice;

  const riskDist = Math.abs(safeRef - initialSl);
  const resolvedStep1Lock =
    typeof step1LockPrice === 'number' && Number.isFinite(step1LockPrice) && step1LockPrice > 0
      ? snapToDeltaTickSize(step1LockPrice, safeRef, symbol, tickSize)
      : snapToDeltaTickSize(
          Math.max(effTick, isShort ? safeRef - 0.75 * riskDist : safeRef + 0.75 * riskDist),
          safeRef,
          symbol,
          tickSize
        );
  // STEP 01 (+1.5R) floor = tightest of +0.75R and dynamic BE+Fees
  const step1Floor = isShort
    ? Math.min(resolvedStep1Lock, beWithFees)
    : Math.max(resolvedStep1Lock, beWithFees);

  const computeProtectiveEmaStop = (): number | null => {
    if (!isNewClosed5mBar) return null;
    if (typeof ema9_5m !== 'number' || !Number.isFinite(ema9_5m) || ema9_5m <= 0) return null;
    const safeAtr = typeof atr5m === 'number' && Number.isFinite(atr5m) && atr5m > 0 ? atr5m : 0;
    const rawEmaStop = isShort
      ? ema9_5m + atrMultiplier * safeAtr
      : ema9_5m - atrMultiplier * safeAtr;
    const snapped = isShort
      ? roundPriceUpToTick(rawEmaStop, effTick)
      : roundPriceDownToTick(Math.max(effTick, rawEmaStop), effTick);
    // Protective-side guard: LONG stop must stay strictly below live markPrice; SHORT stop strictly above live markPrice
    if (typeof markPrice === 'number' && Number.isFinite(markPrice) && markPrice > 0) {
      if (isShort && snapped <= markPrice) return null;
      if (!isShort && snapped >= markPrice) return null;
    }
    return snapped;
  };

  let stepTargetSl = initialSl;
  if (highestStepReached >= 3) {
    // STEP 04 (+3.0R / Runner): Lock STEP 04 floor (tp3 = +3.0R) when enabled;
    // otherwise preserve +2.0R (tp2) floor. Trail strictly tighten-only with 5m EMA9+ATR.
    const hasTp3Floor =
      lockStep3AtTp3 && typeof tp3 === 'number' && Number.isFinite(tp3) && tp3 > 0;
    let candidate = hasTp3Floor
      ? isShort
        ? Math.min(tp3!, tp2, tp1, step1Floor)
        : Math.max(tp3!, tp2, tp1, step1Floor)
      : isShort
      ? Math.min(tp2, tp1, step1Floor)
      : Math.max(tp2, tp1, step1Floor);
    const validEmaStop = computeProtectiveEmaStop();
    if (validEmaStop !== null) {
      candidate = isShort ? Math.min(candidate, validEmaStop) : Math.max(candidate, validEmaStop);
    }
    stepTargetSl = snapToDeltaTickSize(candidate, safeRef, symbol, tickSize);
  } else if (highestStepReached === 2) {
    // STEP 03 (+2.0R): Lock +1.5R (TP1) floor & activate 5m EMA9+ATR trailing
    let candidate = isShort ? Math.min(tp1, step1Floor) : Math.max(tp1, step1Floor);
    const validEmaStop = computeProtectiveEmaStop();
    if (validEmaStop !== null) {
      candidate = isShort ? Math.min(candidate, validEmaStop) : Math.max(candidate, validEmaStop);
    }
    stepTargetSl = snapToDeltaTickSize(candidate, safeRef, symbol, tickSize);
  } else if (highestStepReached === 1) {
    // STEP 02 (+1.5R): Lock +0.75R (at least as protective as dynamic BE+Fees)
    stepTargetSl = snapToDeltaTickSize(step1Floor, safeRef, symbol, tickSize);
  } else if (step00BeReached) {
    // STEP 01 (+1.0R): Move stop to dynamically calculated fee-buffered breakeven
    stepTargetSl = beWithFees;
  } else {
    // Before +1.0R: preserve immutable initial SL
    stepTargetSl = snapToDeltaTickSize(initialSl, safeRef, symbol, tickSize);
  }

  // Synchronize with Trailing Stop Offset %: automatically lock extra favorable gains without ever violating Ladder floors
  const pctTrailCandidate =
    typeof markPrice === 'number' && Number.isFinite(markPrice) && markPrice > 0
      ? computePctTrailCandidate({
          side,
          markPrice,
          feeBufferedBePrice: beWithFees,
          trailingStopOffsetPct,
          step00BeReached,
          tickSize: effTick,
        })
      : null;
  if (pctTrailCandidate !== null) {
    stepTargetSl = snapToDeltaTickSize(
      isShort ? Math.min(stepTargetSl, pctTrailCandidate) : Math.max(stepTargetSl, pctTrailCandidate),
      safeRef,
      symbol,
      tickSize
    );
  }

  if (typeof prevLockedSl === 'number' && Number.isFinite(prevLockedSl) && prevLockedSl > 0) {
    const tightened = isShort
      ? Math.min(prevLockedSl, stepTargetSl)
      : Math.max(prevLockedSl, stepTargetSl);
    return snapToDeltaTickSize(tightened, safeRef, symbol, tickSize);
  }

  return snapToDeltaTickSize(stepTargetSl, safeRef, symbol, tickSize);
}

export type FullPositionRatchetStageId = 'STEP_00' | 'STEP_01' | 'STEP_02' | 'STEP_03' | 'STEP_04';

export interface FullPositionRatchetInput {
  side: ProfitLadderSide;
  entryPrice: number;
  initialStopLoss: number;
  initialRiskDistance?: number;
  currentActiveStopLoss: number;
  markPrice: number;
  symbol?: string;
  tickSize?: number;
  contracts?: number;
  coinQty?: number;
  breakevenOptions?: Omit<DynamicBreakevenInput, 'entryPrice' | 'side'>;
  prevCompletedStages?: {
    step00Be?: boolean;
    step01Tp1?: boolean;
    step02Tp2?: boolean;
    step03Tp3?: boolean;
    step04Runner?: boolean;
  };
  /** Confirmed closed 5-minute candle EMA9 & ATR14 */
  closed5mEma9?: number;
  closed5mAtr?: number;
  atrMultiplier?: number;
  isNewClosed5mBar?: boolean;
  /** Currently protected stop order quantity on the exchange (triggers reconciliation when != contracts) */
  protectedStopContracts?: number;
  /** When false, STEP 04 Extended Runner is disabled and STEP 03 acts as terminal target exit (default: true) */
  extendedRunnerEnabled?: boolean;
  /** Optional strategy-specific STEP 03 fee-adjusted net profit price ($15/$25/$50) to lock as floor & trigger STEP 04 */
  step3FloorPrice?: number;
  /** Optional percentage trailing stop offset behind favorable price (0 = disabled, 0.10–5.00%) */
  trailingStopOffsetPct?: number;
}

export interface FullPositionRatchetResult {
  side: ProfitLadderSide;
  snapshot: InitialRiskSnapshot;
  breakevenBreakdown: DynamicBreakevenBreakdown;
  feeBufferedBePrice: number;
  /** All stages achieved (including caught-up multi-stage jumps) */
  completedStages: {
    step00Be: boolean;
    step01Tp1: boolean;
    step02Tp2: boolean;
    step03Tp3: boolean;
    step04Runner: boolean;
  };
  crossedStages: FullPositionRatchetStageId[];
  newlyCrossedStages: FullPositionRatchetStageId[];
  highestStepReached: 0 | 1 | 2 | 3 | 4;
  /** Current protective floor imposed by achieved milestones (never violated by EMA trailing) */
  profitFloorPrice: number;
  /** Validated protective-side 5m EMA9+ATR stop candidate (null if inactive, unclosed bar, or invalid side) */
  emaTrailCandidate: number | null;
  emaTrailActive: boolean;
  /** Normalized percentage trailing offset (0 = disabled) */
  trailingStopOffsetPct: number;
  /** Validated percentage trailing stop candidate synchronized with Ladder floors (null if disabled/not yet in profit) */
  pctTrailCandidate: number | null;
  pctTrailActive: boolean;
  /** Single consolidated tightest valid protective stop across all caught-up stages, EMA trail, % trail, and prior stop */
  intendedStopLoss: number;
  /** True when intendedStopLoss tightened vs currentActiveStopLoss or protected quantity mismatches position size */
  shouldUpdateExchangeStop: boolean;
  stopTightened: boolean;
  quantityReconciliationNeeded: boolean;
  targetProtectedContracts: number;
  /** Actual TP3 price displayed as Step 04 reference milestone floor */
  step4ReferenceFloorPrice: number;
  /** Automatic partial exit contracts — strictly 0 under the Full-Position Ratchet Model */
  autoCloseContracts: 0;
}

/**
 * Authoritative Full-Position Ratchet Evaluator with multi-stage catch-up & confirmed 5m EMA9+ATR trailing.
 * - ZERO automatic partial exits (100% of remaining contracts stay open through TP1, TP2, TP3, and Extended Runner).
 * - STEP 00 (+1.0R BE Trigger): Dynamic fee-buffered breakeven.
 * - STEP 01 (+1.5R Profit Lock): Lock +0.75R.
 * - STEP 02 (+2.0R Partial/Lock): Lock +1.5R (TP1) + activate 5m EMA9+ATR trailing.
 * - STEP 03 (+3.0R / Runner): Lock +2.0R (TP2) + trail full position (floor = +3.0R when runner enabled).
 * - STEP 04 (Extended Runner): Continue dynamic trailing (no mandatory TP exit; reference floor display = TP3).
 * - Catch-up: detects ALL crossed milestones in one pass and computes ONE consolidated tightest valid stop.
 */
export function evaluateFullPositionRatchet(
  input: FullPositionRatchetInput
): FullPositionRatchetResult {
  const isShort = input.side === 'SHORT';
  const snapshot = computeInitialRiskSnapshot({
    side: input.side,
    entryPrice: input.entryPrice,
    initialStopLoss: input.initialStopLoss,
    initialRiskDistance: input.initialRiskDistance,
    symbol: input.symbol,
    tickSize: input.tickSize,
  });
  const tickSize = snapshot.tickSize;
  const safeContracts = Math.max(1, Math.floor(Number(input.contracts || 1)));
  const coinQty =
    typeof input.coinQty === 'number' && Number.isFinite(input.coinQty) && input.coinQty > 0
      ? input.coinQty
      : input.symbol
      ? computePairCoinQty(safeContracts, input.symbol)
      : undefined;

  const breakevenBreakdown = computeDynamicFeeBufferedBreakeven({
    ...input.breakevenOptions,
    entryPrice: snapshot.entryPrice,
    side: input.side,
    symbol: input.breakevenOptions?.symbol ?? input.symbol,
    tickSize: input.breakevenOptions?.tickSize ?? tickSize,
    coinQty: input.breakevenOptions?.coinQty ?? coinQty,
    contracts: input.breakevenOptions?.contracts ?? safeContracts,
  });
  const feeBufferedBePrice = breakevenBreakdown.breakevenPrice;

  const prev = input.prevCompletedStages || {};
  const mark = Number.isFinite(input.markPrice) && input.markPrice > 0 ? input.markPrice : snapshot.entryPrice;

  const reached = (target: number): boolean =>
    isShort ? mark <= target + 1e-9 : mark >= target - 1e-9;

  const hasStep3Floor =
    typeof input.step3FloorPrice === 'number' &&
    Number.isFinite(input.step3FloorPrice) &&
    input.step3FloorPrice > 0;
  const resolvedStep3Trigger = hasStep3Floor
    ? roundPriceToTickSize(input.step3FloorPrice!, tickSize)
    : snapshot.tp3;

  // Catch-up: evaluate all milestones monotonically (higher stage automatically completes lower stages)
  const rawStep03 = Boolean(prev.step03Tp3) || reached(resolvedStep3Trigger);
  const rawStep02 = Boolean(prev.step02Tp2) || rawStep03 || reached(snapshot.tp2);
  const rawStep01 = Boolean(prev.step01Tp1) || rawStep02 || reached(snapshot.tp1);
  const rawStep00 = Boolean(prev.step00Be) || rawStep01 || reached(snapshot.oneRPrice);
  const extendedBeyondTp3 = isShort
    ? mark < resolvedStep3Trigger - tickSize * 0.5
    : mark > resolvedStep3Trigger + tickSize * 0.5;
  const allowRunner = input.extendedRunnerEnabled !== false;
  // When strategy STEP 03 floor price is active and runner is ON (default), STEP 04 auto-activates right at STEP 03!
  const rawStep04 =
    allowRunner &&
    (Boolean(prev.step04Runner) || (rawStep03 && (hasStep3Floor ? true : extendedBeyondTp3)));

  const completedStages = {
    step00Be: rawStep00,
    step01Tp1: rawStep01,
    step02Tp2: rawStep02,
    step03Tp3: rawStep03,
    step04Runner: rawStep04,
  };

  const crossedStages: FullPositionRatchetStageId[] = [];
  const newlyCrossedStages: FullPositionRatchetStageId[] = [];
  if (completedStages.step00Be) {
    crossedStages.push('STEP_00');
    if (!prev.step00Be) newlyCrossedStages.push('STEP_00');
  }
  if (completedStages.step01Tp1) {
    crossedStages.push('STEP_01');
    if (!prev.step01Tp1) newlyCrossedStages.push('STEP_01');
  }
  if (completedStages.step02Tp2) {
    crossedStages.push('STEP_02');
    if (!prev.step02Tp2) newlyCrossedStages.push('STEP_02');
  }
  if (completedStages.step03Tp3) {
    crossedStages.push('STEP_03');
    if (!prev.step03Tp3) newlyCrossedStages.push('STEP_03');
  }
  if (completedStages.step04Runner) {
    crossedStages.push('STEP_04');
    if (!prev.step04Runner) newlyCrossedStages.push('STEP_04');
  }

  const highestStepReached: 0 | 1 | 2 | 3 | 4 = completedStages.step04Runner
    ? 4
    : completedStages.step03Tp3
    ? 3
    : completedStages.step02Tp2
    ? 2
    : completedStages.step01Tp1
    ? 1
    : 0;

  const tighten = (a: number, b: number): number => (isShort ? Math.min(a, b) : Math.max(a, b));

  // Consolidated profit floor across all completed stages
  let profitFloorPrice = snapshot.initialStopLoss;
  if (completedStages.step00Be) {
    profitFloorPrice = tighten(profitFloorPrice, feeBufferedBePrice);
  }
  if (completedStages.step01Tp1) {
    profitFloorPrice = tighten(profitFloorPrice, snapshot.step1LockPrice);
  }
  if (completedStages.step02Tp2) {
    profitFloorPrice = tighten(profitFloorPrice, snapshot.tp1);
  }
  if (completedStages.step03Tp3) {
    profitFloorPrice = tighten(profitFloorPrice, hasStep3Floor ? resolvedStep3Trigger : snapshot.tp2);
  }
  profitFloorPrice = roundPriceToTickSize(profitFloorPrice, tickSize);

  // 5m EMA9 + ATR trailing activates at STEP 02 (+2.5R) and continues through STEP 03 (& STEP 04 when runner enabled)
  const emaTrailActive =
    completedStages.step02Tp2 ||
    completedStages.step03Tp3 ||
    (allowRunner && completedStages.step04Runner);
  const isNewClosed5mBar = input.isNewClosed5mBar !== false;
  const mult =
    typeof input.atrMultiplier === 'number' && Number.isFinite(input.atrMultiplier) && input.atrMultiplier >= 0
      ? input.atrMultiplier
      : HYBRID_RUNNER_ATR_MULTIPLIER;

  let emaTrailCandidate: number | null = null;
  if (
    emaTrailActive &&
    isNewClosed5mBar &&
    typeof input.closed5mEma9 === 'number' &&
    Number.isFinite(input.closed5mEma9) &&
    input.closed5mEma9 > 0
  ) {
    const safeAtr =
      typeof input.closed5mAtr === 'number' && Number.isFinite(input.closed5mAtr) && input.closed5mAtr > 0
        ? input.closed5mAtr
        : 0;
    const rawEma = isShort
      ? input.closed5mEma9 + mult * safeAtr
      : input.closed5mEma9 - mult * safeAtr;
    const snappedEma = isShort
      ? roundPriceUpToTick(rawEma, tickSize)
      : roundPriceDownToTick(Math.max(tickSize, rawEma), tickSize);
    // Accept ONLY valid protective-side stops (LONG: < markPrice; SHORT: > markPrice)
    const isProtectiveSide = isShort ? snappedEma > mark : snappedEma < mark;
    if (isProtectiveSide) {
      emaTrailCandidate = snappedEma;
    }
  }

  const normalizedOffsetPct = clampTrailingStopOffsetPct(input.trailingStopOffsetPct);
  const pctTrailCandidate = computePctTrailCandidate({
    side: input.side,
    markPrice: mark,
    feeBufferedBePrice,
    trailingStopOffsetPct: normalizedOffsetPct,
    step00BeReached: completedStages.step00Be,
    tickSize,
  });
  const pctTrailActive = pctTrailCandidate !== null;

  // Combine profit floor with validated EMA9+ATR trail and Ladder-synchronized % trail (NEVER violates profitFloorPrice)
  let candidateStop = profitFloorPrice;
  if (emaTrailCandidate !== null) {
    candidateStop = tighten(candidateStop, emaTrailCandidate);
  }
  if (pctTrailCandidate !== null) {
    candidateStop = tighten(candidateStop, pctTrailCandidate);
  }

  // Strictly monotonic vs existing active stop (LONG only moves upward; SHORT only moves downward; NEVER loosen)
  const prevActiveValid =
    Number.isFinite(input.currentActiveStopLoss) && input.currentActiveStopLoss > 0
      ? roundPriceToTickSize(input.currentActiveStopLoss, tickSize)
      : 0;
  const intendedStopLoss = roundPriceToTickSize(
    prevActiveValid > 0 ? tighten(prevActiveValid, candidateStop) : candidateStop,
    tickSize
  );

  const stopTightened =
    prevActiveValid <= 0 ||
    (isShort ? intendedStopLoss < prevActiveValid - 1e-6 : intendedStopLoss > prevActiveValid + 1e-6);

  const quantityReconciliationNeeded =
    typeof input.protectedStopContracts === 'number' &&
    Number.isFinite(input.protectedStopContracts) &&
    input.protectedStopContracts >= 0 &&
    Math.floor(input.protectedStopContracts) !== safeContracts;

  return {
    side: input.side,
    snapshot,
    breakevenBreakdown,
    feeBufferedBePrice,
    completedStages,
    crossedStages,
    newlyCrossedStages,
    highestStepReached,
    profitFloorPrice,
    emaTrailCandidate,
    emaTrailActive,
    trailingStopOffsetPct: normalizedOffsetPct,
    pctTrailCandidate,
    pctTrailActive,
    intendedStopLoss,
    shouldUpdateExchangeStop: stopTightened || quantityReconciliationNeeded,
    stopTightened,
    quantityReconciliationNeeded,
    targetProtectedContracts: safeContracts,
    step4ReferenceFloorPrice: resolvedStep3Trigger,
    autoCloseContracts: 0,
  };
}


/**
 * Resolves Delta Exchange India contract unit value per 1 perpetual contract.
 */
export function computePerpContractValue(symbol?: string): number {
  return getPairSpec(symbol).contractSize;
}

/**
 * Dynamic ATR Stop-Loss + Auto Lot Scaling:
 * - Initial SL distance = Math.max(1.5 * atr5m, markPrice * 0.0045) (tick-rounded per pair)
 *   so normal 5m candle noise does not stop out valid trades.
 * - Auto Lot Scaling = Math.max(1, Math.floor(riskBudgetUsd / (slDistance * contractValue)))
 *   so wider SLs never increase total USD risk exposure beyond 1.0% equity risk budget.
 */
export function computeDynamicAtrSlAndContracts(params: {
  entryPrice: number;
  side: ProfitLadderSide;
  atr5m?: number;
  symbol?: string;
  riskBudgetUsd?: number;
  walletBalanceUsd?: number;
  leverage?: number;
  maxContracts?: number;
  strategyMode?: string;
  defaultFixedContracts?: number;
  enforceRiskCap?: boolean;
}): {
  slDistance: number;
  stopLoss: number;
  contracts: number;
  coinSize: number;
  contractValue: number;
} {
  const {
    entryPrice,
    side,
    atr5m = 0,
    symbol = 'BTCUSD',
    riskBudgetUsd = 15,
    walletBalanceUsd = 1000,
    leverage = 10,
    maxContracts,
    strategyMode,
    defaultFixedContracts,
    enforceRiskCap,
  } = params;
  const spec = getPairSpec(symbol);
  const refEntry = Number.isFinite(entryPrice) && entryPrice > 0 ? entryPrice : 80000;
  const safeAtr5m = Number.isFinite(atr5m) && atr5m > 0 ? atr5m : refEntry * 0.003;

  // 1. Hard Anti-Whipsaw Minimum SL Floor (NO sub-0.45% wick stops):
  //    - BTCUSD / ETHUSD: Math.max(1.5 * atr14, entryPrice * 0.0045)
  //    - Altcoins:        Math.max(1.8 * atr14, entryPrice * 0.008)
  const floorRes = computeAntiWhipsawMinSlDistance({
    symbol: spec.pair,
    entryPrice: refEntry,
    atr14: safeAtr5m,
  });
  const slDistance = floorRes.minSlDistance;
  const stopLoss = roundPriceToPairTick(
    Math.max(spec.tickSize, side === 'LONG' ? refEntry - slDistance : refEntry + slDistance),
    spec.pair
  );

  const contractValue = spec.contractSize;
  const maxRiskCapUsd = Math.max(0.5, walletBalanceUsd * 0.01); // Hard 1.0% wallet equity 1R cap
  const effectiveRiskUSD = Math.max(0.5, Math.min(riskBudgetUsd, maxRiskCapUsd));
  const effectiveRiskPct =
    walletBalanceUsd > 0 ? Math.min(1.0, Math.max(0.05, (effectiveRiskUSD / walletBalanceUsd) * 100)) : 0.5;

  const hasExplicitDefault =
    (typeof defaultFixedContracts === 'number' &&
      Number.isFinite(defaultFixedContracts) &&
      defaultFixedContracts > 0) ||
    (typeof strategyMode === 'string' && strategyMode.trim().length > 0);

  const sized = computeInstrumentAwareOrderSize({
    pair: spec.pair,
    strategyMode,
    defaultFixedContracts,
    availableMarginUsd: walletBalanceUsd,
    availableEquityUsd: walletBalanceUsd,
    markPrice: refEntry,
    slDistanceUsd: slDistance,
    atr14: safeAtr5m,
    leverage: Math.max(1, leverage),
    maxRiskPerTradePct: effectiveRiskPct,
    maxMarginUtilPct: 50,
    maxContracts:
      typeof maxContracts === 'number' && Number.isFinite(maxContracts) && maxContracts >= 1
        ? Math.floor(maxContracts)
        : undefined,
    enforceRiskCap: typeof enforceRiskCap === 'boolean' ? enforceRiskCap : !hasExplicitDefault,
  });

  const contracts = Math.max(spec.minContracts, sized.effectiveContracts || spec.minContracts);
  const coinSize = +(contracts * contractValue).toFixed(8);
  return { slDistance, stopLoss, contracts, coinSize, contractValue };
}


/**
 * Deterministic Hybrid Runner Evaluator for Step 04 (after TP3 / 2.25R is reached).
 *
 * Guarantees:
 * 1. Hard minimum Stop-Loss floor locked at TP2 (1.50R) the moment TP3 is reached.
 * 2. Fast 9 EMA trailing on closed 5m bars:
 *    - LONG:  emaStop = ema9_5m - 0.15 * atr5m; activeSL = max(activeSL, slFloor, emaStop) (upward only)
 *    - SHORT: emaStop = ema9_5m + 0.15 * atr5m; activeSL = min(activeSL, slFloor, emaStop) (downward only)
 * 3. Immediate runner exit upon whichever occurs FIRST:
 *    - Opposite 5m 9/21 EMA Cross on closed 5m bar (EMA9 < EMA21 for LONG, EMA9 > EMA21 for SHORT), OR
 *    - Live price breaches the ratcheted Trailing Stop-Loss (guaranteed >= TP2 for LONG / <= TP2 for SHORT).
 */
export function evaluateHybridRunnerStep4(input: HybridRunnerEvalInput): HybridRunnerEvalResult {
  const {
    side,
    entryPrice,
    tp2,
    tp3,
    currentActiveSl,
    markPrice,
    tp3Hit,
    ema9_5m,
    atr5m,
    isNewClosed5mBar = true,
    lockFloorAtTp3 = false,
  } = input;

  const isLong = side === 'LONG';
  const safeRef = entryPrice > 0 ? entryPrice : markPrice > 0 ? markPrice : 1;
  const resolvedFloor =
    lockFloorAtTp3 && typeof tp3 === 'number' && Number.isFinite(tp3) && tp3 > 0 ? tp3 : tp2;
  const slFloor = roundPrice(resolvedFloor, safeRef);
  const runnerActive = Boolean(tp3Hit);

  const hasValidEma9 = typeof ema9_5m === 'number' && Number.isFinite(ema9_5m) && ema9_5m > 0;
  const safeAtr5m = typeof atr5m === 'number' && Number.isFinite(atr5m) && atr5m > 0 ? atr5m : 0;

  const rawEmaStop = hasValidEma9
    ? roundPrice(
        isLong
          ? ema9_5m! - HYBRID_RUNNER_ATR_MULTIPLIER * safeAtr5m
          : ema9_5m! + HYBRID_RUNNER_ATR_MULTIPLIER * safeAtr5m,
        safeRef
      )
    : null;
  // Protective-side validity guard: reject EMA stop if not on protective side of live markPrice
  const emaStop =
    rawEmaStop !== null &&
    Number.isFinite(markPrice) &&
    markPrice > 0 &&
    (isLong ? rawEmaStop < markPrice : rawEmaStop > markPrice)
      ? rawEmaStop
      : rawEmaStop !== null && (!Number.isFinite(markPrice) || markPrice <= 0)
      ? rawEmaStop
      : null;

  const prevSl = Number.isFinite(currentActiveSl) && currentActiveSl > 0 ? currentActiveSl : 0;
  let nextActiveSl = prevSl > 0 ? roundPrice(prevSl, safeRef) : slFloor;
  let shouldRatchetSl = false;

  if (runnerActive) {
    if (isLong) {
      // Strictly monotonic upward ratchet; never drops below profit floor or prior SL
      const floorProtected = prevSl > 0 ? Math.max(prevSl, slFloor) : slFloor;
      const candidate =
        emaStop !== null && isNewClosed5mBar
          ? Math.max(floorProtected, emaStop)
          : floorProtected;
      nextActiveSl = roundPrice(candidate, safeRef);
      shouldRatchetSl = prevSl <= 0 || nextActiveSl > prevSl + 1e-6;
    } else {
      // Strictly monotonic downward ratchet; never rises above profit floor or prior SL
      const floorProtected = prevSl > 0 ? Math.min(prevSl, slFloor) : slFloor;
      const candidate =
        emaStop !== null && isNewClosed5mBar
          ? Math.min(floorProtected, emaStop)
          : floorProtected;
      nextActiveSl = roundPrice(candidate, safeRef);
      shouldRatchetSl = prevSl <= 0 || nextActiveSl < prevSl - 1e-6;
    }
  }

  // Full-Position Ratchet Model: NO mandatory TP or opposite-cross auto exit; exchange protective stop handles exit
  const oppositeEmaCrossExit = false;
  const trailSlBreachedExit =
    runnerActive &&
    Number.isFinite(markPrice) &&
    markPrice > 0 &&
    nextActiveSl > 0 &&
    (isLong ? markPrice <= nextActiveSl : markPrice >= nextActiveSl);

  const shouldExitRunner = false;
  const exitReason: HybridRunnerExitReason = trailSlBreachedExit ? 'HYBRID_RUNNER_TRAIL_SL_HIT' : null;

  return {
    runnerActive,
    slFloor,
    emaStop,
    nextActiveSl,
    shouldRatchetSl,
    oppositeEmaCrossExit,
    trailSlBreachedExit,
    shouldExitRunner,
    exitReason,
    modeLabel: HYBRID_RUNNER_MODE_FULL,
  };
}

/**
 * Resolves the authoritative integer contract / lot count for dynamic 4-stage sizing.
 * - Uses explicit `contracts` when provided (> 0).
 * - For Options, uses option leg contract size when present.
 * - For Perpetuals, maps Delta Exchange India contract step sizes cleanly:
 *   BTC = 0.001, ETH = 0.01, XRP = 10, DOGE = 100, SOL/AVAX/others = 1.
 */
export function resolveContractLots(
  size: number,
  contracts?: number,
  symbol?: string,
  strategyType?: ProfitLadderStrategyType,
  optionPosition?: OptionStrategyPosition | null
): number {
  if (typeof contracts === 'number' && Number.isFinite(contracts) && contracts > 0) {
    return Math.max(1, Math.round(contracts));
  }

  if (strategyType === 'OPTIONS' && optionPosition) {
    const legContracts = optionPosition.legs?.reduce(
      (maxC, leg) => Math.max(maxC, Math.abs(Number(leg.contracts || 0))),
      0
    );
    if (legContracts && legContracts > 0) {
      return Math.max(1, Math.round(legContracts));
    }
    if (optionPosition.lotSize > 0) {
      return Math.max(1, Math.round(optionPosition.lotSize));
    }
  }

  const absSize = Math.abs(Number(size || 0));
  if (!Number.isFinite(absSize) || absSize <= 0) return 1;

  if (absSize < 1) {
    const step = getPairSpec(symbol).contractSize;
    return Math.max(1, Math.round(absSize / step));
  }

  return Math.max(1, Math.round(absSize));
}

export interface StageSizingPlan {
  closePct: number;
  closeContracts: number;
  trailInstruction: string;
  actionLabel: string;
  lotBadge: string;
}

/**
 * Full-Position Ratchet Model sizing plans:
 * - ZERO automatic partial exits (closePct = 0, closeContracts = 0 across all stages).
 * - Works identically for 1, 2, 3, 5, 10, or any supported contract quantity.
 * - TP1, TP2, and TP3 are milestone/reference prices that ratchet the protective stop on 100% of remaining contracts.
 *   STEP 01 (+1.0R BE Trigger): Stop -> Dynamic Fee-Buffered Breakeven
 *   STEP 02 (+1.5R Profit Lock): Lock +0.75R Stop · Hold 100%
 *   STEP 03 (+2.0R Partial/Lock): Lock +1.5R (TP1) + Activate 5m EMA9 Trailing · Hold 100%
 *   STEP 04 (+3.0R / Runner): Lock +2.0R (TP2) + Trail Full Position
 *   RUNNER (Extended Runner): Continue 5m EMA9+ATR Trailing · No Mandatory TP Exit
 */
export function buildStageSizingPlans(
  lots: number
): [StageSizingPlan, StageSizingPlan, StageSizingPlan, StageSizingPlan] {
  const safeLots = Math.max(1, Math.round(lots));
  const qtyLabel = `${safeLots} ${safeLots === 1 ? 'ct' : 'cts'}`;

  return [
    {
      closePct: 0,
      closeContracts: 0,
      trailInstruction: 'Lock +0.75R Stop · Hold 100%',
      actionLabel: `TP1 1.5R · Lock +0.75R Stop · Hold 100% (${qtyLabel})`,
      lotBadge: `100% OPEN (${qtyLabel}) · Lock +0.75R`,
    },
    {
      closePct: 0,
      closeContracts: 0,
      trailInstruction: 'Lock +1.5R (TP1) + 5m EMA9 Trail',
      actionLabel: `TP2 2.0R · Lock +1.5R (TP1) + 5m EMA9 Trail (${qtyLabel})`,
      lotBadge: `100% OPEN (${qtyLabel}) · 5m EMA9 Active`,
    },
    {
      closePct: 0,
      closeContracts: 0,
      trailInstruction: 'Lock +2.0R (TP2) + Trail Full Position',
      actionLabel: `TP3 3.0R · Lock +2.0R (TP2) + Trail Full Position (${qtyLabel})`,
      lotBadge: `100% OPEN (${qtyLabel}) · Lock +2.0R`,
    },
    {
      closePct: 0,
      closeContracts: 0,
      trailInstruction: 'Dynamic 5m EMA9+ATR Trail · No Mandatory Exit',
      actionLabel: `Extended Runner · Full-Position 5m EMA9+ATR Trail (${qtyLabel})`,
      lotBadge: `100% RUNNER (${qtyLabel}) · No Mandatory TP`,
    },
  ];
}

function getProfitPaletteForProgress(
  _progressPct: number,
  isCompleted: boolean,
  livePnlUsd = 0
): ProfitLadderPalette {
  if (isCompleted || livePnlUsd > 0) return PALETTE_EMERALD;
  if (livePnlUsd < 0) return PALETTE_DRAWDOWN;
  return PALETTE_LOCKED;
}

function getStrategyDisplayLabel(
  strategyType: ProfitLadderStrategyType,
  optionPosition?: OptionStrategyPosition | null
): string {
  switch (strategyType) {
    case 'PERP_MICRO_15':
      return '$15 Target · 5m EMA 9/21 Cross';
    case 'PERP_PA_SNIPER_25':
      return '$25 PA SNIPER · Pure Price Action';
    case 'PERP_CAMARILLA_25':
      return '$25 S/R Pivot (Archived)';
    case 'PERP_STANDARD_50':
      return '$50 Target · 15m MTF Pullback';
    case 'PERP_SMC_FVG_SWEEP':
      return 'SMC FVG Sweep · Liquidity Sweep + CE Retest';
    case 'OPTIONS':
      return optionPosition?.strategyName || 'Options Lab';
    case 'MANUAL':
      return 'Manual Order';
  }
}

export const DEFAULT_STRATEGY_TARGETS: StrategyTargetsConfig = {
  micro15Usd: 15,
  snapback25Usd: 25,
  swing50Usd: 50,
  fvgSweepUsd: 25,
  extendedRunnerEnabled: true,
};

export function resolveStrategyTargetUsd(
  strategyType?: ProfitLadderStrategyType | string,
  explicitTargetUsd?: number,
  targetsConfig?: Partial<StrategyTargetsConfig>
): number {
  if (
    typeof explicitTargetUsd === 'number' &&
    Number.isFinite(explicitTargetUsd) &&
    explicitTargetUsd >= 5 &&
    explicitTargetUsd <= 1000
  ) {
    return +explicitTargetUsd.toFixed(2);
  }
  const mode = String(strategyType || '').toUpperCase();
  if (
    mode.includes('SMC') ||
    mode.includes('FVG') ||
    mode === 'PERP_SMC_FVG_SWEEP' ||
    mode === 'SMC_FVG_SWEEP'
  ) {
    const fvgTarget = Number(targetsConfig?.fvgSweepUsd);
    if (Number.isFinite(fvgTarget) && fvgTarget >= 5 && fvgTarget <= 1000) {
      return +fvgTarget.toFixed(2);
    }
    return DEFAULT_STRATEGY_TARGETS.fvgSweepUsd;
  }
  if (
    mode.includes('25') ||
    mode === 'PERP_PA_SNIPER_25' ||
    mode === 'PA_SNIPER_25' ||
    mode === 'PERP_CAMARILLA_25' ||
    mode === 'CAMARILLA_SNAPBACK_25' ||
    mode === 'TIER_25' ||
    mode === 'MICRO_25'
  ) {
    const camTarget = Number(targetsConfig?.snapback25Usd);
    return Number.isFinite(camTarget) && camTarget >= 5 && camTarget <= 1000
      ? +camTarget.toFixed(2)
      : DEFAULT_STRATEGY_TARGETS.snapback25Usd;
  }
  if (
    mode.includes('50') ||
    mode === 'PERP_STANDARD_50' ||
    mode === 'UNIFIED_MTF_PULLBACK' ||
    mode === 'TIER_50' ||
    mode === 'MICRO_50' ||
    mode === 'STANDARD_50'
  ) {
    const swingTarget = Number(targetsConfig?.swing50Usd);
    return Number.isFinite(swingTarget) && swingTarget >= 5 && swingTarget <= 1000
      ? +swingTarget.toFixed(2)
      : DEFAULT_STRATEGY_TARGETS.swing50Usd;
  }
  const microTarget = Number(targetsConfig?.micro15Usd);
  return Number.isFinite(microTarget) && microTarget >= 5 && microTarget <= 1000
    ? +microTarget.toFixed(2)
    : DEFAULT_STRATEGY_TARGETS.micro15Usd;
}

export interface NetProfitTargetPriceInput {
  side: ProfitLadderSide;
  entryPrice: number;
  contracts: number;
  coinQty?: number;
  symbol?: string;
  tickSize?: number;
  desiredNetProfitUsd: number;
  isMakerEntry?: boolean;
  entryFeeRate?: number;
  exitFeeRate?: number;
  gstRate?: number;
  actualEntryFeeUsd?: number;
  actualEntryFeeIncludesGst?: boolean;
  estimatedSlippagePct?: number;
  accruedFundingUsd?: number;
  estimatedFundingRate?: number;
  expectedFundingIntervals?: number;
}

export function computeTargetPriceForNetProfit(params: NetProfitTargetPriceInput): {
  targetExitPrice: number;
  coinQty: number;
  entryFeeUsd: number;
  estimatedExitFeeUsd: number;
  gstUsd: number;
  fundingUsd: number;
  slippageUsd: number;
  expectedGrossAtTargetUsd: number;
  expectedNetAtTargetUsd: number;
} {
  const isShort = params.side === 'SHORT';
  const entry = Number.isFinite(params.entryPrice) && params.entryPrice > 0 ? params.entryPrice : 1;
  const tickSize = resolveEffectiveTickSize(params.symbol, params.tickSize, entry);
  const spec = getPairSpec(params.symbol);
  const contracts = Math.max(1, Math.round(Number(params.contracts) || 1));
  const coinQty =
    typeof params.coinQty === 'number' && Number.isFinite(params.coinQty) && params.coinQty > 0
      ? params.coinQty
      : computePairCoinQty(contracts, spec.pair);

  const desiredNet = Math.max(0, Number(params.desiredNetProfitUsd || 0));
  const entryFeeRate =
    typeof params.entryFeeRate === 'number' && params.entryFeeRate >= 0
      ? params.entryFeeRate
      : params.isMakerEntry === false
      ? DELTA_TAKER_FEE_RATE
      : DELTA_MAKER_FEE_RATE;
  const exitFeeRate =
    typeof params.exitFeeRate === 'number' && params.exitFeeRate >= 0
      ? params.exitFeeRate
      : DELTA_TAKER_FEE_RATE;
  const gstRate =
    typeof params.gstRate === 'number' && params.gstRate >= 0 ? params.gstRate : DELTA_GST_RATE;
  const slippageRate =
    typeof params.estimatedSlippagePct === 'number' && params.estimatedSlippagePct >= 0
      ? params.estimatedSlippagePct
      : DEFAULT_ESTIMATED_SLIPPAGE_PCT;

  const entryFeeBase =
    typeof params.actualEntryFeeUsd === 'number' && params.actualEntryFeeUsd > 0
      ? params.actualEntryFeeUsd
      : entry * coinQty * entryFeeRate;
  const entryGst = params.actualEntryFeeIncludesGst ? 0 : entryFeeBase * gstRate;

  const fundingUsd =
    typeof params.accruedFundingUsd === 'number' && Number.isFinite(params.accruedFundingUsd)
      ? params.accruedFundingUsd
      : entry *
        coinQty *
        (params.estimatedFundingRate ?? 0) *
        (params.expectedFundingIntervals ?? 0);

  const exitCostRate = exitFeeRate * (1 + gstRate) + slippageRate;
  const fixedEntryAndFunding = entryFeeBase + entryGst + fundingUsd;

  let rawTargetPrice: number;
  if (!isShort) {
    const denom = Math.max(1e-9, coinQty * Math.max(0.05, 1 - exitCostRate));
    rawTargetPrice = (desiredNet + entry * coinQty + fixedEntryAndFunding) / denom;
  } else {
    const denom = Math.max(1e-9, coinQty * (1 + exitCostRate));
    rawTargetPrice = Math.max(tickSize, (entry * coinQty - fixedEntryAndFunding - desiredNet) / denom);
  }

  const targetExitPrice = isShort
    ? roundPriceDownToTick(rawTargetPrice, tickSize)
    : roundPriceUpToTick(rawTargetPrice, tickSize);

  const exitFeeBase = targetExitPrice * coinQty * exitFeeRate;
  const totalGst = entryGst + exitFeeBase * gstRate;
  const exitSlippageUsd = targetExitPrice * coinQty * slippageRate;
  const grossAtTarget = isShort
    ? (entry - targetExitPrice) * coinQty
    : (targetExitPrice - entry) * coinQty;
  const netAtTarget = grossAtTarget - entryFeeBase - exitFeeBase - totalGst - fundingUsd - exitSlippageUsd;

  return {
    targetExitPrice,
    coinQty: +coinQty.toFixed(6),
    entryFeeUsd: +entryFeeBase.toFixed(4),
    estimatedExitFeeUsd: +exitFeeBase.toFixed(4),
    gstUsd: +totalGst.toFixed(4),
    fundingUsd: +fundingUsd.toFixed(4),
    slippageUsd: +exitSlippageUsd.toFixed(4),
    expectedGrossAtTargetUsd: +grossAtTarget.toFixed(2),
    expectedNetAtTargetUsd: +netAtTarget.toFixed(2),
  };
}

export function computeNetProfitEngineEvaluation(params: {
  side: ProfitLadderSide;
  strategyType?: ProfitLadderStrategyType | string;
  symbol?: string;
  tickSize?: number;
  entryPrice: number;
  markPrice: number;
  contracts: number;
  coinQty?: number;
  desiredNetProfitUsd?: number;
  strategyTargetsConfig?: Partial<StrategyTargetsConfig>;
  extendedRunnerEnabled?: boolean;
  isTradeActive?: boolean;
  realizedPnlUsd?: number;
  breakevenOptions?: Omit<DynamicBreakevenInput, 'entryPrice' | 'side'>;
  /** Optional 1R-multiple ladder overrides so Profit Ladder displays actual 3.0R target & instrument-scaled USD instead of fixed $50/$25/$15 */
  targetExitPriceOverride?: number;
  selectedTargetUsdOverride?: number;
}): {
  selectedTargetUsd: number;
  targetExitPrice: number;
  netProfitBreakdown: NetProfitBreakdown;
  targetMilestones: TargetProfitMilestone[];
  extendedRunnerEnabled: boolean;
  shouldTriggerFullTargetExit: boolean;
} {
  const isShort = params.side === 'SHORT';
  const entry = Number.isFinite(params.entryPrice) && params.entryPrice > 0 ? params.entryPrice : 1;
  const mark = Number.isFinite(params.markPrice) && params.markPrice > 0 ? params.markPrice : entry;
  const spec = getPairSpec(params.symbol);
  const contracts = Math.max(1, Math.round(Number(params.contracts) || 1));
  const coinQty =
    typeof params.coinQty === 'number' && Number.isFinite(params.coinQty) && params.coinQty > 0
      ? params.coinQty
      : computePairCoinQty(contracts, spec.pair);

  const hasTargetUsdOverride =
    typeof params.selectedTargetUsdOverride === 'number' &&
    Number.isFinite(params.selectedTargetUsdOverride) &&
    params.selectedTargetUsdOverride > 0;
  const selectedTargetUsd = hasTargetUsdOverride
    ? +params.selectedTargetUsdOverride!.toFixed(2)
    : resolveStrategyTargetUsd(
        params.strategyType,
        params.desiredNetProfitUsd,
        params.strategyTargetsConfig
      );
  const extendedRunnerEnabled = Boolean(
    params.extendedRunnerEnabled ?? params.strategyTargetsConfig?.extendedRunnerEnabled ?? true
  );

  const targetCalc = computeTargetPriceForNetProfit({
    side: params.side,
    entryPrice: entry,
    contracts,
    coinQty,
    symbol: params.symbol,
    tickSize: params.tickSize,
    desiredNetProfitUsd: selectedTargetUsd,
    isMakerEntry: params.breakevenOptions?.isMakerEntry,
    entryFeeRate: params.breakevenOptions?.entryFeeRate,
    exitFeeRate: params.breakevenOptions?.exitFeeRate,
    gstRate: params.breakevenOptions?.gstRate,
    actualEntryFeeUsd: params.breakevenOptions?.actualEntryFeeUsd,
    actualEntryFeeIncludesGst: params.breakevenOptions?.actualEntryFeeIncludesGst,
    estimatedSlippagePct: params.breakevenOptions?.estimatedSlippagePct,
    accruedFundingUsd: params.breakevenOptions?.accruedFundingUsd,
    estimatedFundingRate: params.breakevenOptions?.estimatedFundingRate,
    expectedFundingIntervals: params.breakevenOptions?.expectedFundingIntervals,
  });

  const isTradeActive = Boolean(params.isTradeActive);
  const grossPnlUsd = isTradeActive
    ? +((isShort ? entry - mark : mark - entry) * coinQty).toFixed(2)
    : 0;

  const exitFeeRate =
    typeof params.breakevenOptions?.exitFeeRate === 'number'
      ? params.breakevenOptions.exitFeeRate
      : DELTA_TAKER_FEE_RATE;
  const gstRate =
    typeof params.breakevenOptions?.gstRate === 'number'
      ? params.breakevenOptions.gstRate
      : DELTA_GST_RATE;
  const slippageRate =
    typeof params.breakevenOptions?.estimatedSlippagePct === 'number'
      ? params.breakevenOptions.estimatedSlippagePct
      : DEFAULT_ESTIMATED_SLIPPAGE_PCT;

  const liveExitFeeUsd = +(mark * coinQty * exitFeeRate).toFixed(4);
  const entryGstUsd = params.breakevenOptions?.actualEntryFeeIncludesGst
    ? 0
    : +(targetCalc.entryFeeUsd * gstRate).toFixed(4);
  const liveGstUsd = +(entryGstUsd + liveExitFeeUsd * gstRate).toFixed(4);
  const liveSlippageUsd = +(mark * coinQty * slippageRate).toFixed(4);
  const fundingUsd = +targetCalc.fundingUsd.toFixed(4);
  const totalCostsUsd = +(
    targetCalc.entryFeeUsd +
    liveExitFeeUsd +
    liveGstUsd +
    fundingUsd +
    liveSlippageUsd
  ).toFixed(2);
  const estimatedNetPnlUsd = isTradeActive
    ? +(grossPnlUsd - totalCostsUsd).toFixed(2)
    : 0;
  const realizedNetPnlUsd =
    typeof params.realizedPnlUsd === 'number' && Number.isFinite(params.realizedPnlUsd)
      ? +params.realizedPnlUsd.toFixed(2)
      : 0;
  const targetProgressPct =
    selectedTargetUsd > 0 && isTradeActive
      ? clamp(Math.round((estimatedNetPnlUsd / selectedTargetUsd) * 100), -100, 300)
      : 0;

  const milestones: TargetProfitMilestone[] = [
    {
      stepNumber: 0,
      code: 'STEP_00',
      label: 'STEP 01 — FEE-BUFFERED BE / ARM (25%)',
      targetPctOfGoal: 25,
      targetNetPnlUsd: +(selectedTargetUsd * 0.25).toFixed(2),
      protectedFloorNetUsd: 0,
      action: 'Move Active SL to Fee+GST+Funding Breakeven ($0.00 net floor)',
      completed: isTradeActive && estimatedNetPnlUsd >= selectedTargetUsd * 0.25,
    },
    {
      stepNumber: 1,
      code: 'STEP_01',
      label: 'STEP 02 — FIRST PROFIT LOCK (50%)',
      targetPctOfGoal: 50,
      targetNetPnlUsd: +(selectedTargetUsd * 0.5).toFixed(2),
      protectedFloorNetUsd: +(selectedTargetUsd * 0.25).toFixed(2),
      action: 'Lock 25% net target stop trigger floor via exchange-side stop update',
      completed: isTradeActive && estimatedNetPnlUsd >= selectedTargetUsd * 0.5,
    },
    {
      stepNumber: 2,
      code: 'STEP_02',
      label: 'STEP 03 — MID PROFIT RATCHET (75%)',
      targetPctOfGoal: 75,
      targetNetPnlUsd: +(selectedTargetUsd * 0.75).toFixed(2),
      protectedFloorNetUsd: +(selectedTargetUsd * 0.5).toFixed(2),
      action: 'Lock 50% net target stop trigger floor for full remaining position',
      completed: isTradeActive && estimatedNetPnlUsd >= selectedTargetUsd * 0.75,
    },
    {
      stepNumber: 3,
      code: 'STEP_03',
      label: extendedRunnerEnabled
        ? 'STEP 04 — FULL NET TARGET FLOOR (100%)'
        : 'STEP 04 — TARGET EXIT (100%)',
      targetPctOfGoal: 100,
      targetNetPnlUsd: selectedTargetUsd,
      protectedFloorNetUsd: extendedRunnerEnabled
        ? selectedTargetUsd
        : +(selectedTargetUsd * 0.75).toFixed(2),
      action: extendedRunnerEnabled
        ? 'Keep 100% open -> Lock STEP 04 net target floor & activate RUNNER'
        : 'Close 100% of remaining position at target (no partial auto-exits)',
      completed: isTradeActive && estimatedNetPnlUsd >= selectedTargetUsd,
    },
  ];

  if (extendedRunnerEnabled) {
    milestones.push({
      stepNumber: 4,
      code: 'STEP_04',
      label: 'RUNNER — EXTENDED RUNNER (100% Trail)',
      targetPctOfGoal: 125,
      targetNetPnlUsd: +(selectedTargetUsd * 1.25).toFixed(2),
      protectedFloorNetUsd: selectedTargetUsd,
      action: 'Trail 100% position via 5m EMA9+ATR tighten-only (floor = STEP 04 net target)',
      completed: isTradeActive && estimatedNetPnlUsd >= selectedTargetUsd * 1.25,
    });
  }

  const shouldTriggerFullTargetExit = Boolean(
    isTradeActive && !extendedRunnerEnabled && estimatedNetPnlUsd >= selectedTargetUsd
  );

  const hasTargetExitOverride =
    typeof params.targetExitPriceOverride === 'number' &&
    Number.isFinite(params.targetExitPriceOverride) &&
    params.targetExitPriceOverride > 0;
  const effectiveTargetExitPrice = hasTargetExitOverride
    ? params.targetExitPriceOverride!
    : targetCalc.targetExitPrice;

  return {
    selectedTargetUsd,
    targetExitPrice: effectiveTargetExitPrice,
    netProfitBreakdown: {
      selectedTargetUsd,
      grossPnlUsd,
      entryFeeUsd: +targetCalc.entryFeeUsd.toFixed(2),
      estimatedExitFeeUsd: +liveExitFeeUsd.toFixed(2),
      gstUsd: +liveGstUsd.toFixed(2),
      fundingUsd: +fundingUsd.toFixed(2),
      slippageUsd: +liveSlippageUsd.toFixed(2),
      totalCostsUsd,
      estimatedNetPnlUsd,
      realizedNetPnlUsd,
      targetExitPrice: effectiveTargetExitPrice,
      targetProgressPct,
    },
    targetMilestones: milestones,
    extendedRunnerEnabled,
    shouldTriggerFullTargetExit,
  };
}

/**
 * Authoritative R-Multiple Profit Ladder Levels (1.0R / 1.5R / 2.0R / 3.0R):
 * Anchored strictly to immutable Initial Stop Loss (`riskDistance = |entryPrice - initialStopLoss|`)
 * with exchange tick-size rounding via `computePriceAtR(n)`:
 * - Step 01 (+1.0R BE Trigger):    priceAtR(1.0)
 * - Step 02 (+1.5R Profit Lock):   priceAtR(1.5)
 * - Step 03 (+2.0R Partial/Lock):  priceAtR(2.0)
 * - Step 04 (+3.0R / Runner):      priceAtR(3.0)
 * Estimated USD P&L at each step uses the actual instrument contract multiplier (`getPairSpec`)
 * rather than dividing a hardcoded fixed dollar target (e.g., $50) by contract quantity.
 */
export function computeStrategyTargetLadderLevels(params: {
  side: ProfitLadderSide;
  entryPrice: number;
  contracts: number;
  strategyType?: ProfitLadderStrategyType | string;
  strategyTargetUsd?: number;
  usdInrRate?: number;
  symbol?: string;
  tickSize?: number;
  initialStopLoss?: number;
  stopLoss?: number;
  slDistance?: number;
  atr5m?: number;
  breakevenOptions?: Omit<DynamicBreakevenInput, 'entryPrice' | 'side'>;
}) {
  const isShort = params.side === 'SHORT';
  const spec = getPairSpec(params.symbol);
  const rawEntry = Number.isFinite(params.entryPrice) && params.entryPrice > 0 ? params.entryPrice : 1;
  const tickSize = resolveEffectiveTickSize(params.symbol, params.tickSize, rawEntry);
  const safeEntry = roundPriceToTickSize(rawEntry, tickSize);
  const safeContracts = Math.max(1, Math.round(Number(params.contracts) || 1));
  const coinQty = computePairCoinQty(safeContracts, spec.pair);

  const candidateInitialSl =
    Number.isFinite(params.initialStopLoss) && (params.initialStopLoss || 0) > 0
      ? Number(params.initialStopLoss)
      : Number.isFinite(params.stopLoss) && (params.stopLoss || 0) > 0
      ? Number(params.stopLoss)
      : 0;
  const slIsOnRiskSide =
    candidateInitialSl > 0 &&
    candidateInitialSl / safeEntry >= 0.4 &&
    candidateInitialSl / safeEntry <= 2.5 &&
    (isShort ? candidateInitialSl > safeEntry : candidateInitialSl < safeEntry);

  const safeAtr5m = Number.isFinite(params.atr5m) && (params.atr5m || 0) > 0 ? Number(params.atr5m) : 0;
  const atrFloorDist = Math.max(1.5 * safeAtr5m, safeEntry * 0.0045, tickSize);

  const explicitSlDist =
    Number.isFinite(params.slDistance) && (params.slDistance || 0) >= tickSize
      ? roundPriceToTickSize(Number(params.slDistance), tickSize)
      : slIsOnRiskSide
      ? Math.max(tickSize, roundPriceToTickSize(Math.abs(safeEntry - candidateInitialSl), tickSize))
      : roundPriceToTickSize(atrFloorDist, tickSize);

  const initialStopLoss = slIsOnRiskSide
    ? roundPriceToTickSize(candidateInitialSl, tickSize)
    : roundPriceToTickSize(
        Math.max(tickSize, isShort ? safeEntry + explicitSlDist : safeEntry - explicitSlDist),
        tickSize
      );

  const snap = computeInitialRiskSnapshot({
    side: params.side,
    entryPrice: safeEntry,
    initialStopLoss,
    symbol: spec.pair,
    tickSize,
    initialRiskDistance: explicitSlDist,
  });

  const { oneRPrice, step1LockPrice, tp1, tp2, tp3, tp4 } = snap;

  const tp1Move = roundPriceToTickSize(Math.abs(tp1 - safeEntry), tickSize);
  const tp2Move = roundPriceToTickSize(Math.abs(tp2 - safeEntry), tickSize);
  const tp3Move = roundPriceToTickSize(Math.abs(tp3 - safeEntry), tickSize);
  const tp4Move = roundPriceToTickSize(Math.abs(tp4 - safeEntry), tickSize);

  const safeFx =
    Number.isFinite(params.usdInrRate) && (params.usdInrRate || 0) > 0
      ? Number(params.usdInrRate)
      : 85.0;

  // Instrument-aware estimated USD P&L at each R-multiple step using actual contract multiplier (getPairSpec)
  const estimateUsdAtPrice = (targetPx: number): number =>
    +(Math.abs(targetPx - safeEntry) * coinQty).toFixed(2);

  const oneRUsd = estimateUsdAtPrice(oneRPrice);
  const tp1Usd = estimateUsdAtPrice(tp1);
  const tp2Usd = estimateUsdAtPrice(tp2);
  const tp3Usd = estimateUsdAtPrice(tp3);
  const tp4Usd = estimateUsdAtPrice(tp4);

  return {
    strategyTargetUsd: tp3Usd,
    contracts: safeContracts,
    contractSize: spec.contractSize,
    tickSize,
    coinQty,
    btcQty: coinQty,
    initialStopLoss: snap.initialStopLoss,
    slDistance: snap.initialRiskDistance,
    step1LockPrice,
    oneRPrice,
    oneRUsd,
    fullTargetMove: tp3Move,
    tp1Move,
    tp2Move,
    tp3Move,
    tp4Move,
    tp1,
    tp2,
    tp3,
    tp4,
    targetProfitUsds: [tp1Usd, tp2Usd, tp3Usd, tp4Usd] as [number, number, number, number],
    targetProfitInrs: [
      +(tp1Usd * safeFx).toFixed(2),
      +(tp2Usd * safeFx).toFixed(2),
      +(tp3Usd * safeFx).toFixed(2),
      +(tp4Usd * safeFx).toFixed(2),
    ] as [number, number, number, number],
  };
}

/**
 * Authoritative Single Global 4-Stage Profit Ladder Calculator (Hybrid Runner Strategy).
 */
export function calculateProfitLadder(input: ProfitLadderInput): ProfitLadderResult {
  const {
    side,
    strategyType,
    symbol,
    isTradeActive = false,
    optionPosition = null,
    hitFlags,
    usdInrRate = 85.0,
    ema9_5m,
    ema21_5m,
    atr5m,
  } = input;

  const isShort = side === 'SHORT';
  const safeUsdInr = Number.isFinite(usdInrRate) && usdInrRate > 0 ? usdInrRate : 85.0;
  const lots = resolveContractLots(input.size, input.contracts, symbol, strategyType, optionPosition);
  const sizingPlans = buildStageSizingPlans(lots);
  const strategyLabel = getStrategyDisplayLabel(strategyType, optionPosition);

  // ═════════════════════════════════════════════════════════════════
  // BRANCH A: OPTIONS STRATEGIES (25% / 50% / 70% / 85% Max Profit)
  // ═════════════════════════════════════════════════════════════════
  if (strategyType === 'OPTIONS') {
    const safeEntry =
      Number.isFinite(input.entryPrice) && input.entryPrice > 0
        ? input.entryPrice
        : optionPosition?.entryUnderlyingPrice || input.markPrice || 1;
    const safeMark =
      Number.isFinite(input.markPrice) && input.markPrice > 0
        ? input.markPrice
        : optionPosition?.underlyingPrice || safeEntry;

    const safeMaxProfitUsd = Math.max(
      1,
      Number(input.maxProfitUsd ?? optionPosition?.maxProfitUsd ?? 100)
    );
    const safeMaxRiskUsd = Math.max(
      1,
      Number(input.maxRiskUsd ?? optionPosition?.maxRiskUsd ?? safeMaxProfitUsd * 1.5)
    );

    const rawLivePnlUsd = isTradeActive
      ? Number(input.unrealizedPnlUsd ?? optionPosition?.unrealisedPnlUsd ?? 0)
      : 0;
    const livePnlUsd = Number.isFinite(rawLivePnlUsd) ? +rawLivePnlUsd.toFixed(2) : 0;
    const livePnlInr = +(livePnlUsd * safeUsdInr).toFixed(2);

    const riskDistance = Math.max(
      input.stopLoss > 0 ? Math.abs(safeEntry - input.stopLoss) : safeEntry * 0.015,
      safeEntry * 0.0025
    );
    const effectiveSl = roundPrice(isShort ? safeEntry + riskDistance : safeEntry - riskDistance, safeEntry);
    const activeSl =
      typeof input.activeStopLoss === 'number' && Number.isFinite(input.activeStopLoss) && input.activeStopLoss > 0
        ? roundPrice(input.activeStopLoss, safeEntry)
        : effectiveSl;

    const optTargetPrices = OPTIONS_MILESTONE_PCTS.map((_, i) => {
      const mult = PERP_R_MULTIPLES[i];
      const raw = isShort ? safeEntry - riskDistance * mult : safeEntry + riskDistance * mult;
      return roundPrice(raw, safeEntry);
    }) as [number, number, number, number];

    const netEntryPrem = Math.abs(optionPosition?.netPremiumCollectedOrPaid || 0);
    const isCreditStrategy = (optionPosition?.netPremiumCollectedOrPaid || 0) >= 0;

    const targetProfitUsds = OPTIONS_MILESTONE_PCTS.map(
      (pct) => +((safeMaxProfitUsd * pct) / 100).toFixed(2)
    ) as [number, number, number, number];

    const isDrawdown = isTradeActive && livePnlUsd < 0;
    const isInProfit = isTradeActive && livePnlUsd > 0;
    const drawdownPct = isDrawdown
      ? clamp(Math.round((Math.abs(livePnlUsd) / safeMaxRiskUsd) * 100), 1, 100)
      : 0;

    const maxLadderUsd = targetProfitUsds[3];
    const overallProgressPct =
      isTradeActive && !isDrawdown && maxLadderUsd > 0
        ? clamp(Math.round((Math.max(0, livePnlUsd) / maxLadderUsd) * 100), 0, 100)
        : 0;

    const computedOptStage = (() => {
      if (livePnlUsd >= targetProfitUsds[3]) return 4;
      if (livePnlUsd >= targetProfitUsds[2]) return 3;
      if (livePnlUsd >= targetProfitUsds[1]) return 2;
      if (livePnlUsd >= targetProfitUsds[0]) return 1;
      return 0;
    })();
    const highestStageReached = Math.max(0, Math.min(4, Math.max(input.highestStageReached ?? 0, computedOptStage))) as 0 | 1 | 2 | 3 | 4;

    const steps = buildSequentialSteps({
      isTradeActive,
      isDrawdown,
      drawdownPct,
      currentValue: livePnlUsd,
      thresholds: targetProfitUsds,
      targetPrices: optTargetPrices,
      targetProfitUsds,
      livePnlUsd,
      safeUsdInr,
      safeEntry,
      safeMark,
      isShort,
      sizingPlans,
      rMultiples: [0.25, 0.5, 0.7, 0.85],
      milestonePcts: OPTIONS_MILESTONE_PCTS,
      shortTitles: ['25% Max Profit', '50% Max Profit', '70% Max Profit', '85% Max Profit'],
      hitFlags,
      highestStageReached,
      isHybridRunnerStrategy: false,
      lots,
      optionPremiumResolver: (pct) => {
        if (netEntryPrem <= 0) return undefined;
        const prem = isCreditStrategy
          ? Math.max(0.01, netEntryPrem * (1 - pct / 100))
          : netEntryPrem * (1 + pct / 100);
        return +prem.toFixed(2);
      },
    });

    const activeStepIdx = resolveActiveStepIndex(steps);
    const allCompleted = steps.every((s) => s.status === 'COMPLETED');

    const directionBadgeTone: ProfitLadderDirectionTone = !isTradeActive
      ? 'NEUTRAL'
      : isDrawdown
      ? 'DRAWDOWN'
      : isInProfit
      ? 'PROFIT'
      : 'NEUTRAL';

    const directionBadgeText = !isTradeActive
      ? `${side} · STANDBY`
      : isDrawdown
      ? `${side} · DRAWDOWN (-${drawdownPct}%)`
      : isInProfit
      ? `${side} · IN PROFIT (+${overallProgressPct}%)`
      : `${side} · FLAT (0%)`;

    const overallPalette = !isTradeActive
      ? PALETTE_LOCKED
      : isDrawdown
      ? PALETTE_DRAWDOWN
      : getProfitPaletteForProgress(overallProgressPct, allCompleted, livePnlUsd);

    const continuumPositionPct = !isTradeActive
      ? 25
      : isDrawdown
      ? clamp(Math.round(25 - (drawdownPct / 100) * 25), 0, 25)
      : clamp(Math.round(25 + (overallProgressPct / 100) * 75), 25, 100);

    const protectedSlLabel = (() => {
      const slVal = activeSl || effectiveSl;
      if (highestStageReached >= 3) {
        return `PROTECTED BY 9-EMA TRAIL SL: $${formatLadderPriceValue(slVal)}`;
      } else if (highestStageReached === 2) {
        return `PROTECTED BY STAGE 2 SL (TP1): $${formatLadderPriceValue(slVal)}`;
      } else if (highestStageReached === 1) {
        return `PROTECTED BY BREAKEVEN SL: $${formatLadderPriceValue(slVal)}`;
      } else {
        return `PROTECTED BY INITIAL SL: $${formatLadderPriceValue(slVal)}`;
      }
    })();

    const optStageCode: ProfitLadderStageCode =
      highestStageReached >= 4
        ? 'RUNNER_9EMA'
        : highestStageReached === 3
        ? 'TP3_LOCK'
        : highestStageReached === 2
        ? 'TP2_LOCK'
        : highestStageReached === 1
        ? 'TP1_BE'
        : 'INITIAL';
    const optStageLabel =
      optStageCode === 'RUNNER_9EMA'
        ? 'Stage 4 · Completed'
        : optStageCode === 'TP3_LOCK'
        ? 'Stage 3 · 70% Max Profit'
        : optStageCode === 'TP2_LOCK'
        ? 'Stage 2 · 50% Max Profit'
        : optStageCode === 'TP1_BE'
        ? 'Stage 1 · 25% Max Profit'
        : 'Initial Risk';
    const optBeBreakdown = computeDynamicFeeBufferedBreakeven({
      entryPrice: safeEntry,
      side,
      symbol,
      tickSize: input.tickSize,
    });

    return {
      side,
      strategyType,
      strategyLabel,
      isTradeActive,
      isDrawdown,
      isSmallLotTrailMode: lots < 4,
      lots,
      entryPrice: roundPrice(safeEntry, safeEntry),
      markPrice: roundPrice(safeMark, safeEntry),
      initialStopLoss: effectiveSl,
      stopLoss: effectiveSl,
      activeStopLoss: activeSl,
      intendedStopLoss: activeSl,
      liveExchangeStopLoss: null,
      exchangeConfirmedSl: input.requireExchangeSlConfirmation ? null : activeSl,
      stopLossSyncStatus: input.stopLossSyncStatus ?? 'SYNCED',
      stopLossSyncError: input.stopLossSyncError ?? null,
      isBePlusFeesProtected: false,
      initialRiskDistance: roundPrice(riskDistance, safeEntry),
      riskDistance: roundPrice(riskDistance, safeEntry),
      step1LockPrice: roundPrice(isShort ? safeEntry - 0.75 * riskDistance : safeEntry + 0.75 * riskDistance, safeEntry),
      oneRPrice: roundPrice(isShort ? safeEntry - riskDistance : safeEntry + riskDistance, safeEntry),
      tp1: optTargetPrices[0],
      tp2: optTargetPrices[1],
      tp3: optTargetPrices[2],
      tp4: optTargetPrices[3],
      currentStage: optStageCode,
      currentStageLabel: optStageLabel,
      protectedProfitFloorPrice: activeSl,
      protectedProfitFloorUsd: 0,
      protectedProfitFloorR: 0,
      breakevenBreakdown: optBeBreakdown,
      livePnlUsd,
      livePnlInr,
      overallProgressPct,
      drawdownPct,
      continuumPositionPct,
      activeStepIndex: activeStepIdx,
      highestStageReached,
      highestAchievedStep: highestStageReached,
      earlyBeTriggerPrice: safeEntry,
      feeBufferedBePrice: safeEntry,
      earlyBeProgressPct: 0,
      earlyBeStatus: 'LOCKED',
      earlyBeVerifiedCompleted: false,
      protectedSlLabel,
      allCompleted,
      directionBadgeText,
      directionBadgeTone,
      overallPalette,
      steps,
      isRunnerActive: false,
      runnerFloorPrice: optTargetPrices[2],
      activeRunnerTrailSl: activeSl,
      runnerModeLabel: HYBRID_RUNNER_MODE_FULL,
      trailingStopOffsetPct: clampTrailingStopOffsetPct(input.trailingStopOffsetPct),
      pctTrailCandidate: null,
      pctTrailActive: false,
      maxProfitUsd: safeMaxProfitUsd,
      maxRiskUsd: safeMaxRiskUsd,
    };
  }

  // ═════════════════════════════════════════════════════════════════
  // BRANCH B: PERPETUALS ($15 / $25 / $50 Strategy Targets) & MANUAL
  //           AUTHORITATIVE IMMUTABLE-1R LADDER ENGINE
  // ═════════════════════════════════════════════════════════════════
  const pairSpec = getPairSpec(symbol);
  const rawSafeMark =
    Number.isFinite(input.markPrice) && input.markPrice > 0
      ? input.markPrice
      : Number.isFinite(input.entryPrice) && input.entryPrice > 0
      ? input.entryPrice
      : 1;
  const tickSize = resolveEffectiveTickSize(symbol, input.tickSize, rawSafeMark);
  const safeMark = roundPriceToTickSize(rawSafeMark, tickSize);

  // Guard against cross-pair stale entry prices (e.g. BTC $44k entry vs PAXG $3.7k or AVAX $5.5 mark)
  const rawEntryIn = Number.isFinite(input.entryPrice) && input.entryPrice > 0 ? input.entryPrice : safeMark;
  const entryMatchesMarkScale =
    safeMark > 0 && rawEntryIn > 0 && rawEntryIn / safeMark >= 0.4 && rawEntryIn / safeMark <= 2.5;
  const safeEntry = roundPriceToTickSize(
    !isTradeActive && !entryMatchesMarkScale ? safeMark : rawEntryIn,
    tickSize
  );

  // CRITICAL: Anchor 1R strictly to immutable initialStopLoss (NEVER recalculate 1R from activeStopLoss / trailed SL!)
  const explicitInitSl =
    typeof input.initialStopLoss === 'number' && Number.isFinite(input.initialStopLoss) && input.initialStopLoss > 0
      ? input.initialStopLoss
      : 0;
  const fallbackStopLoss =
    Number.isFinite(input.stopLoss) && input.stopLoss > 0 ? input.stopLoss : 0;

  const isValidRiskSideSl = (sl: number): boolean =>
    sl > 0 &&
    sl / safeEntry >= 0.4 &&
    sl / safeEntry <= 2.5 &&
    (isShort ? sl > safeEntry : sl < safeEntry);

  const safeAtrFloor = typeof atr5m === 'number' && Number.isFinite(atr5m) && atr5m > 0 ? 1.5 * atr5m : 0;
  const defaultRiskDist = roundPriceToTickSize(
    Math.max(safeAtrFloor, safeEntry * 0.0045, tickSize),
    tickSize
  );

  const chosenInitialSl = isValidRiskSideSl(explicitInitSl)
    ? roundPriceToTickSize(explicitInitSl, tickSize)
    : isValidRiskSideSl(fallbackStopLoss)
    ? roundPriceToTickSize(fallbackStopLoss, tickSize)
    : roundPriceToTickSize(
        Math.max(tickSize, isShort ? safeEntry + defaultRiskDist : safeEntry - defaultRiskDist),
        tickSize
      );

  const explicitInitRiskDist =
    typeof input.initialRiskDistance === 'number' &&
    Number.isFinite(input.initialRiskDistance) &&
    input.initialRiskDistance >= tickSize
      ? roundPriceToTickSize(input.initialRiskDistance, tickSize)
      : undefined;

  // Authoritative Immutable Initial Risk Snapshot:
  // 1R = |Entry - Initial SL|, Step 01 (+1.0R) = oneRPrice, Step 02 (+1.5R) = tp1, Step 03 (+2.0R) = tp2, Step 04 (+3.0R) = tp3
  const strategyLevels = computeStrategyTargetLadderLevels({
    side,
    entryPrice: safeEntry,
    contracts: lots,
    strategyType,
    usdInrRate: safeUsdInr,
    symbol,
    tickSize,
    initialStopLoss: chosenInitialSl,
    stopLoss: chosenInitialSl,
    slDistance: explicitInitRiskDist,
    atr5m,
  });

  const effectiveInitialSl = strategyLevels.initialStopLoss;
  const riskDistance = strategyLevels.slDistance;
  const step1LockPrice = strategyLevels.step1LockPrice;
  const oneRPrice = strategyLevels.oneRPrice;
  const { tp1, tp2, tp3, tp4, targetProfitUsds, coinQty } = strategyLevels;

  const targetPrices: [number, number, number, number] = [tp1, tp2, tp3, tp4];
  const priceDistances: [number, number, number, number] = [
    Math.abs(tp1 - safeEntry),
    Math.abs(tp2 - safeEntry),
    Math.abs(tp3 - safeEntry),
    Math.abs(tp4 - safeEntry),
  ];

  // Exact coin-denominated position size for USD PnL calculations
  const effectiveCoinSize = coinQty;

  // Favorable price movement from entry (positive = in profit, negative = moving toward SL)
  const favorableMove = isTradeActive ? (isShort ? safeEntry - safeMark : safeMark - safeEntry) : 0;
  const fullTargetDist = Math.max(1e-9, Math.abs(tp3 - safeEntry));
  const currentRMultiple = riskDistance > 0 ? +(favorableMove / riskDistance).toFixed(2) : 0;

  // Live PnL USD: prefer authoritative exchange/engine unrealizedPnlUsd when trade is active; fallback to price delta * size
  const computedLivePnlUsd = isTradeActive
    ? typeof input.unrealizedPnlUsd === 'number' && Number.isFinite(input.unrealizedPnlUsd)
      ? +input.unrealizedPnlUsd.toFixed(2)
      : +(favorableMove * effectiveCoinSize).toFixed(2)
    : 0;
  const livePnlInr = +(computedLivePnlUsd * safeUsdInr).toFixed(2);

  // Drawdown / Profit check strictly governed by live PnL zero-crossing (> 0 green, < 0 red, === 0 neutral)
  const slDistance = Math.max(1e-9, riskDistance);
  const isPriceAdverse = favorableMove < 0;
  const isPnlNegative = computedLivePnlUsd < 0;
  const isDrawdown = isTradeActive && isPnlNegative;
  const isInProfit = isTradeActive && computedLivePnlUsd > 0;

  const priceDrawdownPct = (Math.abs(safeMark - safeEntry) / slDistance) * 100;
  const pnlDrawdownPct =
    slDistance * effectiveCoinSize > 0
      ? (Math.abs(computedLivePnlUsd) / (slDistance * effectiveCoinSize)) * 100
      : 0;
  const drawdownPct = isDrawdown
    ? clamp(Math.round(pnlDrawdownPct > 0 ? pnlDrawdownPct : isPriceAdverse ? priceDrawdownPct : 1), 1, 100)
    : 0;

  // Resolve verified live exchange stop_loss_price (when provided in LIVE mode)
  const rawLiveExchangeSl =
    typeof input.liveExchangeStopLoss === 'number' &&
    Number.isFinite(input.liveExchangeStopLoss) &&
    input.liveExchangeStopLoss > 0 &&
    safeEntry > 0 &&
    input.liveExchangeStopLoss / safeEntry >= 0.4 &&
    input.liveExchangeStopLoss / safeEntry <= 2.5
      ? roundPriceToTickSize(input.liveExchangeStopLoss, tickSize)
      : null;

  const requireExchangeSlConfirmation = Boolean(input.requireExchangeSlConfirmation);
  // STEP 04 — EXTENDED RUNNER is ON by default: reaching STEP 03 locks 100% net profit floor & activates trailing runner
  const extendedRunnerOn = Boolean(
    input.extendedRunnerEnabled ?? input.strategyTargetsConfig?.extendedRunnerEnabled ?? true
  );

  // Dynamic Fee-Buffered Breakeven (actual entry fee + estimated exit fee + GST + slippage + funding)
  const breakevenBreakdown = computeDynamicFeeBufferedBreakeven({
    ...input.breakevenOptions,
    entryPrice: safeEntry,
    side,
    symbol: input.breakevenOptions?.symbol ?? symbol,
    tickSize: input.breakevenOptions?.tickSize ?? tickSize,
    coinQty: input.breakevenOptions?.coinQty ?? effectiveCoinSize,
    contracts: input.breakevenOptions?.contracts ?? lots,
  });
  const feeAdjustedBe = breakevenBreakdown.breakevenPrice;
  const earlyBeTriggerPrice = oneRPrice;
  const earlyBeProgressPct = isTradeActive
    ? isDrawdown
      ? 0
      : clamp(Math.round((Math.max(0, favorableMove) / Math.max(1e-9, riskDistance)) * 100), 0, 100)
    : 0;

  // Condition 1: Live mark price has genuinely crossed each rung's target price (catch-up aware)
  const priceCrossedEarlyBe =
    isTradeActive &&
    (isShort ? safeMark <= earlyBeTriggerPrice + 1e-9 : safeMark >= earlyBeTriggerPrice - 1e-9);
  const priceCrossedTp1 = isTradeActive && (isShort ? safeMark <= tp1 + 1e-9 : safeMark >= tp1 - 1e-9);
  const priceCrossedTp2 = isTradeActive && (isShort ? safeMark <= tp2 + 1e-9 : safeMark >= tp2 - 1e-9);
  const priceCrossedTp3 = isTradeActive && (isShort ? safeMark <= tp3 + 1e-9 : safeMark >= tp3 - 1e-9);
  // Automatically activate STEP 04 — EXTENDED RUNNER upon reaching STEP 03 when runner is enabled (default)
  const priceCrossedTp4Runner = isTradeActive && extendedRunnerOn && priceCrossedTp3;

  // Always compute highestAchievedStep from live mark price (NEVER frozen by unconfirmed/obsolete exchange SL!)
  const rawAchievedFromFlags: 0 | 1 | 2 | 3 | 4 = !isTradeActive
    ? 0
    : extendedRunnerOn && Boolean(hitFlags?.[3])
    ? 4
    : Boolean(hitFlags?.[2])
    ? 3
    : Boolean(hitFlags?.[1])
    ? 2
    : Boolean(hitFlags?.[0])
    ? 1
    : 0;
  const rawAchievedFromMark: 0 | 1 | 2 | 3 | 4 = !isTradeActive
    ? 0
    : priceCrossedTp4Runner
    ? 4
    : priceCrossedTp3
    ? 3
    : priceCrossedTp2
    ? 2
    : priceCrossedTp1
    ? 1
    : 0;
  const rawHighestAchieved = Math.max(
    rawAchievedFromMark,
    rawAchievedFromFlags,
    Math.min(extendedRunnerOn ? 4 : 3, input.highestStageReached ?? 0)
  );
  const highestAchievedStep = Math.min(extendedRunnerOn ? 4 : 3, Math.max(0, rawHighestAchieved)) as
    | 0
    | 1
    | 2
    | 3
    | 4;

  const earlyBeCrossed =
    priceCrossedEarlyBe || Boolean(input.earlyBeArmed) || highestAchievedStep >= 1;

  // Resolve existing active SL (never let stale/looser stop overwrite a tightened stop)
  const rawProvidedSl =
    typeof input.activeStopLoss === 'number' && Number.isFinite(input.activeStopLoss) && input.activeStopLoss > 0
      ? input.activeStopLoss
      : 0;
  const providedSlMatchesScale =
    safeEntry > 0 && rawProvidedSl > 0 && rawProvidedSl / safeEntry >= 0.4 && rawProvidedSl / safeEntry <= 2.5;
  const providedActiveSl =
    rawLiveExchangeSl && rawLiveExchangeSl > 0
      ? rawLiveExchangeSl
      : providedSlMatchesScale
      ? roundPriceToTickSize(rawProvidedSl, tickSize)
      : effectiveInitialSl;

  const normalizedTrailingOffsetPct = clampTrailingStopOffsetPct(input.trailingStopOffsetPct);
  const pctTrailCandidate = isTradeActive
    ? computePctTrailCandidate({
        side,
        markPrice: safeMark,
        feeBufferedBePrice: feeAdjustedBe,
        trailingStopOffsetPct: normalizedTrailingOffsetPct,
        step00BeReached: earlyBeCrossed,
        tickSize,
      })
    : null;
  const pctTrailActive = pctTrailCandidate !== null;

  // ALWAYS compute fresh catch-up intended stop from highestAchievedStep (NOT exchange-clamped highestStageReached!)
  // so intendedStopLoss can NEVER freeze on Initial SL or STEP 00 when mark has jumped past STEP 01–04.
  const freshCatchUpIntendedSl = !isTradeActive
    ? effectiveInitialSl
    : computeMonotonicLockedStopLoss({
        side,
        entryPrice: safeEntry,
        initialSl: effectiveInitialSl,
        tp1,
        tp2,
        tp3,
        lockStep3AtTp3: extendedRunnerOn,
        highestStepReached: highestAchievedStep,
        step00BeReached: earlyBeCrossed,
        step1LockPrice,
        prevLockedSl: providedActiveSl,
        markPrice: safeMark,
        ema9_5m,
        atr5m,
        symbol,
        tickSize,
        feeBufferedBePrice: feeAdjustedBe,
        trailingStopOffsetPct: normalizedTrailingOffsetPct,
        breakevenOptions: input.breakevenOptions,
      });

  const incomingServerIntendedValid =
    isTradeActive &&
    typeof input.intendedStopLoss === 'number' &&
    Number.isFinite(input.intendedStopLoss) &&
    input.intendedStopLoss > 0 &&
    safeEntry > 0 &&
    input.intendedStopLoss / safeEntry >= 0.4 &&
    input.intendedStopLoss / safeEntry <= 2.5
      ? roundPriceToTickSize(input.intendedStopLoss, tickSize)
      : 0;

  // Take the tightest valid tighten-only stop between live catch-up calculation and server intended SL
  // (guards against stale server intendedStopLoss frozen on STEP 00)
  const computedIntendedSl = !isTradeActive
    ? effectiveInitialSl
    : incomingServerIntendedValid > 0
    ? roundPriceToTickSize(
        isShort
          ? Math.min(freshCatchUpIntendedSl, incomingServerIntendedValid)
          : Math.max(freshCatchUpIntendedSl, incomingServerIntendedValid),
        tickSize
      )
    : freshCatchUpIntendedSl;

  // In Paper mode (simulated execution), immediately confirm exchangeConfirmedSl = intendedStopLoss
  // so STEP 00–03 NEVER get stuck in SYNCING EXCH SL / Unconfirmed!
  const effectiveConfirmedSl: number | null = !isTradeActive
    ? null
    : !requireExchangeSlConfirmation
    ? computedIntendedSl
    : rawLiveExchangeSl;

  const earlyBeSlConfirmed = !requireExchangeSlConfirmation
    ? earlyBeCrossed
    : isExchangeSlConfirmedForTarget({
        side,
        exchangeSl: rawLiveExchangeSl,
        targetSl: feeAdjustedBe,
        entryPrice: safeEntry,
        tickSize,
        requireBeyondEntry: true,
      });
  const earlyBeVerifiedCompleted = Boolean(isTradeActive && earlyBeCrossed && earlyBeSlConfirmed);
  const earlyBeStatus: 'LOCKED' | 'ACTIVE' | 'SYNCING_SL' | 'COMPLETED' = !isTradeActive
    ? 'LOCKED'
    : earlyBeVerifiedCompleted
    ? 'COMPLETED'
    : requireExchangeSlConfirmation && earlyBeCrossed && !earlyBeSlConfirmed
    ? 'SYNCING_SL'
    : 'ACTIVE';

  const isBePlusFeesProtected = Boolean(
    isTradeActive && isSlStrictlyBeyondEntry(side, effectiveConfirmedSl ?? providedActiveSl, safeEntry)
  );

  // Condition 2 (LIVE mode): Delta Exchange India's live stop_loss_price confirms updated ratchet floor
  // STEP 00 (+1.0R) -> feeBufferedBePrice; STEP 01 (+1.5R) -> +0.75R; STEP 02 (+2.5R) -> +1.5R (TP1); STEP 03 (+3.5R) -> +2.5R (TP2)
  const step1ExpectedFloor = isShort
    ? Math.min(step1LockPrice, feeAdjustedBe)
    : Math.max(step1LockPrice, feeAdjustedBe);
  const step1SlConfirmed = !requireExchangeSlConfirmation
    ? true
    : isExchangeSlConfirmedForTarget({
        side,
        exchangeSl: rawLiveExchangeSl,
        targetSl: step1ExpectedFloor,
        entryPrice: safeEntry,
        tickSize,
        requireBeyondEntry: true,
      });
  const step2ExpectedFloor = isShort
    ? Math.min(tp1, step1ExpectedFloor)
    : Math.max(tp1, step1ExpectedFloor);
  const step2SlConfirmed = !requireExchangeSlConfirmation
    ? true
    : step1SlConfirmed &&
      isExchangeSlConfirmedForTarget({
        side,
        exchangeSl: rawLiveExchangeSl,
        targetSl: step2ExpectedFloor,
        entryPrice: safeEntry,
        tickSize,
        requireBeyondEntry: true,
      });
  const step3SlConfirmed = !requireExchangeSlConfirmation
    ? true
    : step2SlConfirmed &&
      isExchangeSlConfirmedForTarget({
        side,
        exchangeSl: rawLiveExchangeSl,
        targetSl: extendedRunnerOn ? tp3 : tp2,
        entryPrice: safeEntry,
        tickSize,
        requireBeyondEntry: true,
      });

  const hitTp1Now = isTradeActive && (Boolean(hitFlags?.[0]) || highestAchievedStep >= 1) && step1SlConfirmed;
  const hitTp2Now = isTradeActive && hitTp1Now && (Boolean(hitFlags?.[1]) || highestAchievedStep >= 2) && step2SlConfirmed;
  const hitTp3Now = isTradeActive && hitTp2Now && (Boolean(hitFlags?.[2]) || highestAchievedStep >= 3) && step3SlConfirmed;

  // In LIVE mode, a step is marked COMPLETED only when BOTH target cross AND live exchange SL confirmation hold.
  // When STEP 04 Extended Runner is OFF (default), cap highestStageReached at 3 so STEP 03 cleanly closes 100%.
  const verifiedStage: 0 | 1 | 2 | 3 | 4 = !isTradeActive
    ? 0
    : extendedRunnerOn && hitTp3Now && (Boolean(hitFlags?.[3]) || priceCrossedTp4Runner)
    ? 4
    : hitTp3Now
    ? 3
    : hitTp2Now
    ? 2
    : hitTp1Now
    ? 1
    : 0;

  const maxAllowedStageByExchangeSl: 0 | 1 | 2 | 3 | 4 = !requireExchangeSlConfirmation
    ? (extendedRunnerOn ? 4 : 3)
    : step3SlConfirmed
    ? (extendedRunnerOn ? 4 : 3)
    : step2SlConfirmed
    ? 2
    : step1SlConfirmed
    ? 1
    : 0;

  const highestStageReached = (
    requireExchangeSlConfirmation
      ? Math.min(
          maxAllowedStageByExchangeSl,
          Math.max(
            verifiedStage,
            Math.min(maxAllowedStageByExchangeSl, input.highestStageReached ?? 0)
          )
        )
      : Math.min(
          extendedRunnerOn ? 4 : 3,
          Math.max(0, Math.max(input.highestStageReached ?? 0, verifiedStage))
        )
  ) as 0 | 1 | 2 | 3 | 4;

  // In LIVE mode, point awaitingSlSyncStep directly to the highest unconfirmed achieved milestone
  // (catch-up behavior — never deadlock waiting on an obsolete earlier step!)
  const awaitingSlSyncStep: 1 | 2 | 3 | null =
    isTradeActive && requireExchangeSlConfirmation && highestAchievedStep > highestStageReached
      ? (Math.min(3, highestAchievedStep) as 1 | 2 | 3)
      : null;

  const tp3ReachedNow = isTradeActive && (highestStageReached >= 3 || hitTp3Now);
  const runnerExited = Boolean(hitFlags?.[3]) && (!requireExchangeSlConfirmation || step3SlConfirmed);
  // STEP 04 Extended Runner is strictly OFF by default unless extendedRunnerOn is true
  const isRunnerActive = Boolean(isTradeActive && extendedRunnerOn && tp3ReachedNow && !runnerExited);

  // Evaluate Extended Runner Step 04 trailing SL (strictly protective-side validated, never violates STEP 03 floor when runner is ON)
  const runnerEval = evaluateHybridRunnerStep4({
    side,
    entryPrice: safeEntry,
    tp2,
    tp3,
    currentActiveSl: requireExchangeSlConfirmation ? providedActiveSl : computedIntendedSl,
    markPrice: safeMark,
    tp3Hit: extendedRunnerOn && highestAchievedStep >= 3,
    ema9_5m,
    ema21_5m,
    atr5m,
    isNewClosed5mBar: true,
    lockFloorAtTp3: extendedRunnerOn,
  });

  const runnerFloorBase = extendedRunnerOn ? tp3 : tp2;
  const activeRunnerTrailSl = roundPriceToTickSize(
    extendedRunnerOn && highestAchievedStep >= 3
      ? runnerEval.nextActiveSl
      : runnerEval.emaStop !== null
      ? isShort
        ? Math.min(runnerFloorBase, runnerEval.emaStop)
        : Math.max(runnerFloorBase, runnerEval.emaStop)
      : runnerFloorBase,
    tickSize
  );

  // In Paper mode, activeStopLoss IMMEDIATELY tracks computedIntendedSl (= exchangeConfirmedSl).
  // In Live mode, activeStopLoss shows confirmed exchange SL (while intendedStopLoss holds the caught-up target).
  const displayActiveStopLoss = !isTradeActive
    ? effectiveInitialSl
    : !requireExchangeSlConfirmation
    ? computedIntendedSl
    : rawLiveExchangeSl && rawLiveExchangeSl > 0
    ? rawLiveExchangeSl
    : providedActiveSl;

  const resolvedSyncStatus: StopLossSyncStatus = !isTradeActive
    ? 'SYNCED'
    : !requireExchangeSlConfirmation
    ? 'SYNCED'
    : input.stopLossSyncStatus ??
      (awaitingSlSyncStep !== null || earlyBeStatus === 'SYNCING_SL'
        ? 'SYNCING'
        : rawLiveExchangeSl && rawLiveExchangeSl > 0
        ? 'SYNCED'
        : 'RECONCILING');
  const resolvedSyncError = !requireExchangeSlConfirmation ? null : (input.stopLossSyncError ?? null);

  // Protective stop reference level & estimated net outcome if filled at stop (subject to market slippage; NOT guaranteed realized profit)
  const protectedProfitFloorPrice = displayActiveStopLoss;
  const floorRawDelta = isShort
    ? safeEntry - protectedProfitFloorPrice
    : protectedProfitFloorPrice - safeEntry;
  const rawFrictionPerUnit =
    breakevenBreakdown.entryFeePerUnit +
    breakevenBreakdown.exitFeePerUnit +
    breakevenBreakdown.gstPerUnit +
    breakevenBreakdown.slippagePerUnit +
    breakevenBreakdown.fundingPerUnit;
  const floorNetPerUnit = floorRawDelta - rawFrictionPerUnit;
  const protectedProfitFloorUsd = +(floorNetPerUnit * effectiveCoinSize).toFixed(2);
  const protectedProfitFloorR =
    riskDistance > 0 ? +(floorRawDelta / riskDistance).toFixed(2) : 0;

  const overallProgressPct =
    isTradeActive && !isDrawdown
      ? clamp(Math.round((Math.max(0, favorableMove) / fullTargetDist) * 100), 0, 100)
      : 0;

  const stepRMultiples: [number, number, number, number] = [1.5, 2.0, 3.0, 3.0];

  const steps = buildSequentialSteps({
    isTradeActive,
    isDrawdown,
    drawdownPct,
    currentValue: Math.max(0, favorableMove),
    thresholds: priceDistances,
    targetPrices,
    targetProfitUsds,
    livePnlUsd: computedLivePnlUsd,
    safeUsdInr,
    safeEntry,
    safeMark,
    isShort,
    sizingPlans,
    rMultiples: stepRMultiples,
    milestonePcts: [150, 200, 300, 300],
    shortTitles: [
      'PROFIT LOCK (+1.5R → Lock +0.75R · 100% Open)',
      'PARTIAL / LOCK (+2.0R → Lock +1.5R + 5m EMA9 Trail)',
      'RUNNER TARGET (+3.0R → Lock +2.0R · Full Trail)',
      'EXTENDED RUNNER (5m EMA9+ATR Trail · No Mandatory Exit)',
    ],
    hitFlags,
    highestStageReached,
    awaitingSlSyncStep,
    isHybridRunnerStrategy: true,
    extendedRunnerEnabled: extendedRunnerOn,
    lots,
    runnerFloorPrice: tp3,
    activeRunnerTrailSl,
    currentRMultiple,
  });

  const activeStepIdx = resolveActiveStepIndex(steps);
  const allCompleted = steps.every((s) => s.status === 'COMPLETED');

  const directionBadgeTone: ProfitLadderDirectionTone = !isTradeActive
    ? 'NEUTRAL'
    : isDrawdown
    ? 'DRAWDOWN'
    : isInProfit
    ? 'PROFIT'
    : 'NEUTRAL';

  const directionBadgeText = !isTradeActive
    ? `${side} · STANDBY`
    : isDrawdown
    ? `${side} · DRAWDOWN (-${drawdownPct}%)`
    : isRunnerActive && isInProfit
    ? `${side} · RUNNER ACTIVE (+${overallProgressPct}%)`
    : isInProfit
    ? `${side} · IN PROFIT (+${overallProgressPct}%)`
    : `${side} · FLAT (0%)`;

  const overallPalette = !isTradeActive
    ? PALETTE_LOCKED
    : isDrawdown
    ? PALETTE_DRAWDOWN
    : isRunnerActive && isInProfit
    ? PALETTE_EMERALD
    : getProfitPaletteForProgress(overallProgressPct, allCompleted, computedLivePnlUsd);

  const continuumPositionPct = !isTradeActive
    ? 25
    : isDrawdown
    ? clamp(Math.round(25 - (drawdownPct / 100) * 25), 0, 25)
    : clamp(Math.round(25 + (overallProgressPct / 100) * 75), 25, 100);

  // Early BE (+1.0R) is verified ONLY when price crossed +1.0R AND live exchange SL confirms Fee-Buffered Breakeven
  const earlyBeArmed = earlyBeVerifiedCompleted;

  const currentStage: ProfitLadderStageCode = !isTradeActive
    ? 'INITIAL'
    : isRunnerActive || highestStageReached >= 4
    ? 'RUNNER_9EMA'
    : highestStageReached === 3
    ? 'TP3_LOCK'
    : highestStageReached === 2
    ? 'TP2_LOCK'
    : highestStageReached === 1
    ? 'TP1_LOCK_075R'
    : earlyBeVerifiedCompleted || isBePlusFeesProtected
    ? 'BE_1R'
    : 'INITIAL';

  const currentStageLabel =
    currentStage === 'RUNNER_9EMA'
      ? 'Runner · Extended Runner (5m EMA9+ATR)'
      : currentStage === 'TP3_LOCK'
      ? 'Step 04 · TP3 (+3.0R · +2.0R Lock)'
      : currentStage === 'TP2_LOCK'
      ? 'Step 03 · TP2 (+2.0R · +1.5R + EMA9)'
      : currentStage === 'TP1_LOCK_075R'
      ? 'Step 02 · TP1 (+1.5R · +0.75R Lock)'
      : currentStage === 'BE_1R'
      ? 'Step 01 · +1.0R Breakeven+Fees'
      : 'Initial Risk (0R)';

  const protectedSlLabel = (() => {
    const slVal = displayActiveStopLoss || effectiveInitialSl;
    const formattedSl = `$${formatLadderPriceValue(slVal, symbol)}`;
    if (!isTradeActive) {
      return `PLANNED INITIAL SL: ${formattedSl}`;
    }
    if (resolvedSyncStatus === 'FAILED') {
      return `EXCHANGE SL SYNC FAILED · INTENDED $${formatLadderPriceValue(computedIntendedSl, symbol)} · LIVE ${formattedSl}`;
    }
    if (resolvedSyncStatus === 'RETRYING' || resolvedSyncStatus === 'RECONCILING') {
      return `${resolvedSyncStatus} EXCHANGE SL · INTENDED $${formatLadderPriceValue(computedIntendedSl, symbol)} · LIVE ${formattedSl}`;
    }
    if (requireExchangeSlConfirmation && (!rawLiveExchangeSl || rawLiveExchangeSl <= 0)) {
      return `AWAITING EXCHANGE SL SYNC (INTENDED $${formatLadderPriceValue(computedIntendedSl, symbol)})`;
    }
    const pctTag =
      pctTrailActive && normalizedTrailingOffsetPct > 0
        ? `${normalizedTrailingOffsetPct.toFixed(2)}% TRAIL · `
        : '';
    if (isBePlusFeesProtected && highestStageReached >= 2) {
      const floorLabel = highestStageReached >= 3 ? (extendedRunnerOn ? 'STEP 04 (+3.0R)' : '+2.0R') : '+1.5R';
      return `ACTIVE ${pctTag}5m EMA9+ATR STOP (FLOOR ${floorLabel}): ${formattedSl}`;
    }
    if (isBePlusFeesProtected && highestStageReached === 1) {
      return `ACTIVE ${pctTag}+0.75R RATCHET STOP: ${formattedSl}`;
    }
    if (isBePlusFeesProtected) {
      return pctTrailActive && normalizedTrailingOffsetPct > 0
        ? `ACTIVE ${normalizedTrailingOffsetPct.toFixed(2)}% TRAIL STOP: ${formattedSl}`
        : `ACTIVE BE+FEES STOP: ${formattedSl}`;
    }
    if (earlyBeStatus === 'SYNCING_SL' || awaitingSlSyncStep) {
      return `SYNCING RATCHET STOP · LIVE SL: ${formattedSl}`;
    }
    return `EXCHANGE INITIAL SL: ${formattedSl}`;
  })();

  const rawTriggerR = typeof input.autoHedgeTriggerR === 'number' && Number.isFinite(input.autoHedgeTriggerR)
    ? input.autoHedgeTriggerR
    : -0.35;
  const autoHedgeTriggerR = +Math.max(-0.95, Math.min(-0.1, rawTriggerR > 0 ? -rawTriggerR : rawTriggerR)).toFixed(2);
  const triggerMag = Math.abs(autoHedgeTriggerR);
  const currentDrawdownR =
    isTradeActive && riskDistance > 0
      ? +((isShort ? safeEntry - safeMark : safeMark - safeEntry) / riskDistance).toFixed(2)
      : 0;
  const hedgeTriggerPrice = roundPriceToTickSize(
    Math.max(
      tickSize,
      isShort ? safeEntry + triggerMag * riskDistance : safeEntry - triggerMag * riskDistance
    ),
    tickSize
  );
  const hedgeSymbol = pairSpec.pair === 'BTCUSD' ? 'BTCUSDT' : pairSpec.pair;
  const autoHedgeArmed = Boolean(input.autoHedgeArmed);
  const hedgeFiring = Boolean(autoHedgeArmed && isTradeActive && currentDrawdownR <= autoHedgeTriggerR);
  const defaultHedgeStatus = autoHedgeArmed
    ? (hedgeFiring ? 'FIRING' : 'STANDBY')
    : 'OFF';
  const hedgeStatus = input.hedgeStatusOverride || defaultHedgeStatus;

  const netProfitEval = computeNetProfitEngineEvaluation({
    side,
    strategyType,
    symbol,
    tickSize,
    entryPrice: safeEntry,
    markPrice: safeMark,
    contracts: lots,
    coinQty: effectiveCoinSize,
    desiredNetProfitUsd: input.strategyTargetUsd,
    strategyTargetsConfig: input.strategyTargetsConfig,
    extendedRunnerEnabled: input.extendedRunnerEnabled,
    isTradeActive,
    realizedPnlUsd: input.realizedPnlUsd,
    breakevenOptions: input.breakevenOptions,
    targetExitPriceOverride: tp3,
    selectedTargetUsdOverride: targetProfitUsds[2],
  });

  return {
    side,
    strategyType,
    strategyLabel,
    isTradeActive,
    isDrawdown,
    isSmallLotTrailMode: false,
    lots,
    entryPrice: safeEntry,
    markPrice: safeMark,
    initialStopLoss: effectiveInitialSl,
    stopLoss: effectiveInitialSl,
    activeStopLoss: displayActiveStopLoss,
    intendedStopLoss: computedIntendedSl,
    liveExchangeStopLoss: effectiveConfirmedSl,
    exchangeConfirmedSl: effectiveConfirmedSl,
    stopLossSyncStatus: resolvedSyncStatus,
    stopLossSyncError: resolvedSyncError,
    isBePlusFeesProtected,
    initialRiskDistance: riskDistance,
    riskDistance,
    step1LockPrice,
    oneRPrice,
    tp1,
    tp2,
    tp3,
    tp4,
    currentStage,
    currentStageLabel,
    protectedProfitFloorPrice,
    protectedProfitFloorUsd,
    protectedProfitFloorR,
    breakevenBreakdown,
    livePnlUsd: computedLivePnlUsd,
    livePnlInr,
    overallProgressPct,
    drawdownPct,
    continuumPositionPct,
    activeStepIndex: activeStepIdx,
    highestStageReached,
    highestAchievedStep,
    earlyBeArmed,
    earlyBeTriggerPrice,
    feeBufferedBePrice: feeAdjustedBe,
    earlyBeProgressPct,
    earlyBeStatus,
    earlyBeVerifiedCompleted,
    protectedSlLabel,
    allCompleted,
    directionBadgeText,
    directionBadgeTone,
    overallPalette,
    steps,
    isRunnerActive,
    runnerFloorPrice: tp3,
    activeRunnerTrailSl,
    runnerModeLabel: HYBRID_RUNNER_MODE_FULL,
    trailingStopOffsetPct: normalizedTrailingOffsetPct,
    pctTrailCandidate,
    pctTrailActive,
    autoHedgeArmed,
    autoHedgeTriggerR,
    currentDrawdownR,
    hedgeFiring,
    hedgeTriggerPrice,
    hedgeStatus,
    hedgeSymbol,
    selectedTargetUsd: netProfitEval.selectedTargetUsd,
    targetExitPrice: tp3,
    netProfitBreakdown: netProfitEval.netProfitBreakdown,
    targetMilestones: netProfitEval.targetMilestones,
    extendedRunnerEnabled: extendedRunnerOn,
    shouldTriggerFullTargetExit: Boolean(isTradeActive && !extendedRunnerOn && priceCrossedTp3),
  };
}

interface BuildStepsParams {
  isTradeActive: boolean;
  isDrawdown: boolean;
  drawdownPct: number;
  currentValue: number;
  thresholds: [number, number, number, number];
  targetPrices: [number, number, number, number];
  targetProfitUsds: [number, number, number, number];
  livePnlUsd: number;
  safeUsdInr: number;
  safeEntry: number;
  safeMark: number;
  isShort: boolean;
  sizingPlans: [StageSizingPlan, StageSizingPlan, StageSizingPlan, StageSizingPlan];
  rMultiples: readonly [number, number, number, number];
  milestonePcts: readonly [number, number, number, number];
  shortTitles: [string, string, string, string];
  hitFlags?: [boolean, boolean, boolean, boolean];
  highestStageReached: 0 | 1 | 2 | 3 | 4;
  awaitingSlSyncStep?: 1 | 2 | 3 | null;
  isHybridRunnerStrategy: boolean;
  extendedRunnerEnabled?: boolean;
  lots: number;
  runnerFloorPrice?: number;
  activeRunnerTrailSl?: number;
  currentRMultiple?: number;
  optionPremiumResolver?: (milestonePct: number) => number | undefined;
}

function buildSequentialSteps(
  params: BuildStepsParams
): [ProfitLadderStep, ProfitLadderStep, ProfitLadderStep, ProfitLadderStep] {
  const {
    isTradeActive,
    isDrawdown,
    drawdownPct,
    currentValue,
    thresholds,
    targetPrices,
    targetProfitUsds,
    livePnlUsd,
    safeUsdInr,
    safeEntry,
    safeMark,
    isShort,
    sizingPlans,
    rMultiples,
    milestonePcts,
    shortTitles,
    hitFlags,
    highestStageReached,
    awaitingSlSyncStep = null,
    isHybridRunnerStrategy,
    extendedRunnerEnabled = true,
    lots,
    runnerFloorPrice,
    activeRunnerTrailSl,
    currentRMultiple = 0,
    optionPremiumResolver,
  } = params;

  const built: ProfitLadderStep[] = [];

  for (let i = 0; i < 4; i++) {
    const stepNum = (i + 1) as 1 | 2 | 3 | 4;
    const prevThreshold = i === 0 ? 0 : thresholds[i - 1];
    const currThreshold = thresholds[i];
    const span = Math.max(1e-9, currThreshold - prevThreshold);
    const targetPrice = targetPrices[i];
    const targetProfitUsd = targetProfitUsds[i];
    const targetProfitInr = +(targetProfitUsd * safeUsdInr).toFixed(2);
    const plan = sizingPlans[i];
    const isStep4Runner = isHybridRunnerStrategy && stepNum === 4;

    const rawRemainingPrice = isShort
      ? Math.max(0, safeMark - targetPrice)
      : Math.max(0, targetPrice - safeMark);
    const remainingDistancePrice = roundPrice(rawRemainingPrice, safeEntry);
    const remainingDistancePct =
      safeMark > 0 ? +((rawRemainingPrice / safeMark) * 100).toFixed(2) : 0;

    let status: ProfitLadderStepStatus = 'LOCKED';
    let progressPct = 0;
    let isReversing = false;
    let displayLabel = '0%';
    let palette = PALETTE_LOCKED;
    let stepCurrentProfitUsd = 0;

    if (isStep4Runner && !extendedRunnerEnabled) {
      status = 'LOCKED';
      progressPct = 0;
      isReversing = false;
      displayLabel = 'OFF';
      palette = PALETTE_LOCKED;
      stepCurrentProfitUsd = 0;
    } else if (!isTradeActive) {
      status = 'LOCKED';
      progressPct = 0;
      isReversing = false;
      displayLabel = isStep4Runner ? 'RUN' : '0%';
      palette = PALETTE_LOCKED;
      stepCurrentProfitUsd = 0;
    } else if (isStep4Runner && extendedRunnerEnabled && highestStageReached >= 3 && !hitFlags?.[3]) {
      // Automatically ACTIVE (TRAILING LIVE) once STEP 03 profit floor is locked
      status = 'ACTIVE';
      progressPct = 100;
      isReversing = false;
      displayLabel = currentRMultiple >= 2 ? `${currentRMultiple.toFixed(1)}R` : 'TRAIL';
      palette = PALETTE_EMERALD;
      stepCurrentProfitUsd = +Math.max(targetProfitUsds[2], livePnlUsd).toFixed(2);
    } else if (stepNum <= highestStageReached) {
      // Permanently locked / achieved: NEVER unlocks or reverts backward on temporary pullbacks
      status = 'COMPLETED';
      progressPct = 100;
      isReversing = false;
      displayLabel = isStep4Runner ? 'LOCKED' : stepNum === 3 && extendedRunnerEnabled ? 'FLOOR' : 'ACHIEVED';
      palette = PALETTE_EMERALD;
      stepCurrentProfitUsd = targetProfitUsd;
    } else if (awaitingSlSyncStep !== null && stepNum === awaitingSlSyncStep) {
      // Live catch-up: show SYNC SL strictly on the highest achieved unconfirmed milestone
      status = 'ACTIVE';
      progressPct = 99;
      isReversing = false;
      displayLabel = 'SYNC SL';
      palette = PALETTE_CYAN;
      stepCurrentProfitUsd = +Math.max(0, Math.min(targetProfitUsd, livePnlUsd)).toFixed(2);
    } else if (awaitingSlSyncStep !== null && stepNum > highestStageReached && stepNum < awaitingSlSyncStep) {
      // Obsolete earlier step already bypassed by price — don't block on it
      status = 'COMPLETED';
      progressPct = 100;
      isReversing = false;
      displayLabel = 'PASSED';
      palette = PALETTE_TEAL;
      stepCurrentProfitUsd = targetProfitUsd;
    } else if (isDrawdown && i === 0 && highestStageReached === 0) {
      status = 'ACTIVE';
      progressPct = drawdownPct;
      isReversing = true;
      displayLabel = `-${drawdownPct}%`;
      palette = PALETTE_DRAWDOWN;
      stepCurrentProfitUsd = livePnlUsd;
    } else if (awaitingSlSyncStep === null && stepNum === highestStageReached + 1) {
      status = 'ACTIVE';
      const rawSegPct = ((currentValue - prevThreshold) / span) * 100;
      progressPct = clamp(Math.round(rawSegPct), 0, 99);
      isReversing = false;
      displayLabel =
        isStep4Runner && currentRMultiple >= 2
          ? `${currentRMultiple.toFixed(1)}R`
          : `${progressPct}%`;
      palette = getProfitPaletteForProgress(progressPct, false, livePnlUsd);
      stepCurrentProfitUsd = isDrawdown
        ? livePnlUsd
        : +Math.max(0, Math.min(targetProfitUsd, livePnlUsd)).toFixed(2);
    } else {
      status = 'LOCKED';
      progressPct = 0;
      isReversing = false;
      displayLabel = isStep4Runner ? 'RUN' : 'PENDING';
      palette = PALETTE_LOCKED;
      stepCurrentProfitUsd = 0;
    }

    built.push({
      stepNumber: stepNum,
      stepLabel: isStep4Runner ? 'RUNNER' : `STEP 0${stepNum + 1}`,
      shortTitle: shortTitles[i],
      rMultiple: rMultiples[i],
      milestonePct: milestonePcts[i],
      targetPrice,
      targetOptionPremium: optionPremiumResolver ? optionPremiumResolver(milestonePcts[i]) : undefined,
      targetProfitUsd,
      targetProfitInr,
      currentProfitUsd: stepCurrentProfitUsd,
      currentProfitInr: +(stepCurrentProfitUsd * safeUsdInr).toFixed(2),
      remainingDistancePrice,
      remainingDistancePct,
      closePct: plan.closePct,
      closeContracts: plan.closeContracts,
      trailInstruction: plan.trailInstruction,
      actionLabel: plan.actionLabel,
      lotBadge: plan.lotBadge,
      status,
      progressPct,
      isReversing,
      displayLabel,
      palette,
      ...(isStep4Runner
        ? {
            isRunnerStep: true,
            runnerTitle: 'RUNNER — EXTENDED RUNNER',
            runnerModeLabel: extendedRunnerEnabled
              ? HYBRID_RUNNER_MODE_SHORT
              : 'OFF by default · STEP 04 closes 100% of position',
            referenceFloorPrice: runnerFloorPrice ?? targetPrices[2],
            guaranteedFloorPrice: runnerFloorPrice ?? targetPrices[2],
            activeRunnerTrailSl: activeRunnerTrailSl ?? runnerFloorPrice ?? targetPrices[2],
            currentRMultiple,
            extendedRunnerEnabled,
          }
        : {}),
    });
  }

  return built as [ProfitLadderStep, ProfitLadderStep, ProfitLadderStep, ProfitLadderStep];
}

function resolveActiveStepIndex(
  steps: [ProfitLadderStep, ProfitLadderStep, ProfitLadderStep, ProfitLadderStep]
): 1 | 2 | 3 | 4 {
  const active = steps.find((s) => s.status === 'ACTIVE');
  if (active) return active.stepNumber;
  if (steps.every((s) => s.status === 'COMPLETED')) return 4;
  return 1;
}


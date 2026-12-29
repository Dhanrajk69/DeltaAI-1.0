import type { OhlcCandle } from '../utils/aiMatrixEngine';
import type { TradingMode } from '../types';

export const MICRO_15_CANONICAL_STRATEGY_ID = 'EMA_9_21_MOMENTUM_5M' as const;
export const MICRO_15_STRATEGY_ALIAS = 'MICRO_15' as const;
export const MICRO_UPGRADE_CONFIG_VERSION = 'micro-v2.0.0' as const;

export interface MicroUpgradeFlags {
  /** Master kill-switch for Micro Scalper 2.0 enhancements. Defaults to false (baseline path). */
  microUpgradeEnabled: boolean;
  /** When true (default), evaluated candidates are logged only and NEVER submitted as executable orders. */
  microShadowMode: boolean;
  /** Enables 4H -> 1H -> 15M -> 5M MTF & structure analyzers. */
  microMTFEnabled: boolean;
  /** Enables 15M setup & 5M setup-specific price action entry confirmations. */
  microPriceActionEnabled: boolean;
  /** Enables deterministic SQS 2.0 (0-100) candidate qualification scoring. */
  microSQSEnabled: boolean;
  /** Enables read-only MicroPerformanceAnalytics & MicroHealthMonitor telemetry. */
  microAnalyticsEnabled: boolean;
  /** Enables advisory-only MicroOptimizationAdvisor recommendations (never auto-applies). */
  microOptimizationAdvisorEnabled: boolean;
}

export type Micro4HBias = 'BULLISH' | 'BEARISH' | 'NEUTRAL';
export type Micro1HStructure = 'BULLISH_STRUCTURE' | 'BEARISH_STRUCTURE' | 'MIXED_STRUCTURE';
export type Micro15MSetupType =
  | 'BULLISH_BREAKOUT'
  | 'BEARISH_BREAKDOWN'
  | 'BULLISH_PULLBACK'
  | 'BEARISH_PULLBACK'
  | 'CONSOLIDATION'
  | 'FALSE_BREAKOUT'
  | 'NO_VALID_SETUP';

export type Micro5MConfirmationType =
  | 'BREAKOUT'
  | 'RETEST'
  | 'PULLBACK'
  | 'REVERSAL'
  | 'EMA_CROSSOVER'
  | 'NONE';

export type MicroCandidateState =
  | 'MONITORING'
  | 'SETUP_DETECTED'
  | 'WAITING_CONFIRMATION'
  | 'SQS_EVALUATION'
  | 'QUALIFIED'
  | 'SUBMITTED_TO_GATE'
  | 'AUTHORIZED'
  | 'REJECTED'
  | 'EXPIRED';

export type MicroQualityTier = 'HIGH_QUALITY' | 'QUALIFIED' | 'WAIT' | 'REJECT' | 'UNAVAILABLE';

export interface MicroDataValidity {
  valid: boolean;
  missingTimeframes: Array<'4H' | '1H' | '15M' | '5M'>;
  staleTimeframes: Array<'4H' | '1H' | '15M' | '5M'>;
  incompleteCandles: Array<'4H' | '1H' | '15M' | '5M'>;
  reasons: string[];
  freshnessSummary: string;
}

export interface Micro4HMtfAnalysis {
  timeframe: '4H';
  bias: Micro4HBias;
  ema9: number;
  ema21: number;
  adx14: number;
  plusDi14: number;
  minusDi14: number;
  trendStrength: 'STRONG' | 'MODERATE' | 'WEAK';
  directionalConsistent: boolean;
  structureBias: 'BULLISH' | 'BEARISH' | 'CHOP';
  swingSequence: string[];
  nearestSupport: number | null;
  nearestResistance: number | null;
  lastClosedTimeSec: number;
  candleCount: number;
  dataValid: boolean;
  isStale: boolean;
  isMissing: boolean;
  evidence: string[];
  fromCache: boolean;
}

export interface Micro1HStructureAnalysis {
  timeframe: '1H';
  structure: Micro1HStructure;
  lastStructureEvent: string;
  hasBosBull: boolean;
  hasBosBear: boolean;
  hasChochBull: boolean;
  hasChochBear: boolean;
  hhHlCount: number;
  lhLlCount: number;
  liquiditySweepSide: 'BULLISH_SSL_SWEEP' | 'BEARISH_BSL_SWEEP' | 'NONE';
  ema9: number;
  ema21: number;
  emaAligned: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  exhaustionDetected: boolean;
  continuationIntact: boolean;
  nearestSupport: number | null;
  nearestResistance: number | null;
  lastClosedTimeSec: number;
  candleCount: number;
  dataValid: boolean;
  isStale: boolean;
  isMissing: boolean;
  evidence: string[];
  fromCache: boolean;
}

export interface Micro15MSetupAnalysis {
  timeframe: '15M';
  setup: Micro15MSetupType;
  setupDirection: 'LONG' | 'SHORT' | 'NEUTRAL';
  setupId: string;
  cprPivot: number;
  cprTc: number;
  cprBc: number;
  cprWidthPct: number;
  priceVsCpr: 'ABOVE_CPR' | 'INSIDE_CPR' | 'BELOW_CPR' | 'UNKNOWN';
  ema9: number;
  ema21: number;
  vwap: number;
  atr14: number;
  adx14: number;
  plusDi14: number;
  minusDi14: number;
  volumeRatio20: number;
  fvgConfluenceBull: boolean;
  fvgConfluenceBear: boolean;
  srConfluenceBull: boolean;
  srConfluenceBear: boolean;
  isBreakout: boolean;
  isBreakdown: boolean;
  isPullback: boolean;
  isRetest: boolean;
  isConsolidation: boolean;
  isFalseBreakout: boolean;
  invalidationLevel: number | null;
  lastClosedTimeSec: number;
  candleCount: number;
  dataValid: boolean;
  isStale: boolean;
  isMissing: boolean;
  evidence: string[];
  fromCache: boolean;
}

export interface Micro5MEntryConfirmationAnalysis {
  timeframe: '5M';
  direction: 'LONG' | 'SHORT' | 'NEUTRAL';
  confirmed: boolean;
  confirmationType: Micro5MConfirmationType;
  hasBaselineCrossOrPullback: boolean;
  baselineTriggerLabel: string;
  cpr5mWidthPct: number;
  cpr5mNarrowOk: boolean;
  ema9: number;
  ema21: number;
  atr5m: number;
  rsi14: number;
  volumeRatio20: number;
  hasSwingBreakoutLong: boolean;
  hasSwingBreakdownShort: boolean;
  hasEngulfingConfirm: boolean;
  hasPinBarRejection: boolean;
  hasBreakoutRetest: boolean;
  hasStrongCandleClose: boolean;
  hasVolumeConfirm: boolean;
  isExtendedEntry: boolean;
  emaDistanceAtr: number;
  invalidationPrice: number | null;
  invalidationDistancePct: number | null;
  slWithinBaselineRange: boolean;
  opposingLiquidityTooClose: boolean;
  rewardToRiskToTarget: number | null;
  spreadPct: number | null;
  spreadOk: boolean;
  liquidityOk: boolean;
  conflictStatus: 'ALIGNED' | 'NEUTRAL_HTF_STRICT' | 'MTF_CONFLICT' | 'WAIT_CONFIRMATION' | 'NO_TRADE';
  rejectionReasons: string[];
  lastClosedTimeSec: number;
  closedClose: number;
  candleCount: number;
  dataValid: boolean;
  isStale: boolean;
  isMissing: boolean;
  evidence: string[];
}

export interface MicroSqsWeights {
  tf4h: { ema: number; structure: number; adxDi: number };
  tf1h: { bosChoch: number; swing: number; liquidity: number };
  tf15m: { cprLocation: number; setupQuality: number; ema: number; fvgSr: number };
  tf5m: { ema: number; candleClose: number; breakoutRetest: number; entryVsInvalidation: number };
  volumeLiquidity: { relativeVolume: number; spreadLiquidity: number };
}

export interface MicroSqsThresholds {
  highQualityMin: number; // default 85
  qualifiedMin: number; // default 70
  waitMin: number; // default 50
}

export interface MicroSqsConfig {
  version: string;
  weights: MicroSqsWeights;
  thresholds: MicroSqsThresholds;
}

export interface MicroSqsSubscoreItem {
  label: string;
  awarded: number;
  max: number;
  verified: boolean;
  reason: string;
}

export interface MicroSqsBreakdown {
  configVersion: string;
  direction: 'LONG' | 'SHORT' | 'NEUTRAL';
  /** Null if mandatory data is missing (never displayed as 0 market quality). */
  overallScore: number | null;
  tier: MicroQualityTier;
  /** Independent Dimension A: pure evidence score when data valid */
  evidenceScore: number | null;
  /** Independent Dimension B: market/candle/indicator validity */
  dataValidity: MicroDataValidity;
  /** Independent Dimension C: hard-rule eligibility */
  hardEligible: boolean;
  hardRejectionReasons: string[];
  qualifiedForGate: boolean;
  components: {
    tf4h: { score: number | null; max: number; items: MicroSqsSubscoreItem[] };
    tf1h: { score: number | null; max: number; items: MicroSqsSubscoreItem[] };
    tf15m: { score: number | null; max: number; items: MicroSqsSubscoreItem[] };
    tf5m: { score: number | null; max: number; items: MicroSqsSubscoreItem[] };
    volumeLiquidity: { score: number | null; max: number; items: MicroSqsSubscoreItem[] };
  };
  awardReasons: string[];
  deductionReasons: string[];
  /** Recorded after external Gate/Risk evaluate candidate (never impersonated). */
  externalGateOutcome?: { evaluated: boolean; passed: boolean; reason?: string | null };
  externalRiskOutcome?: { evaluated: boolean; passed: boolean; reason?: string | null };
  analysisTimestamp: number;
}

export interface MicroCandidateRecord {
  idempotencyKey: string;
  strategyId: 'MICRO_15';
  canonicalStrategyId: typeof MICRO_15_CANONICAL_STRATEGY_ID;
  symbol: string;
  mode: TradingMode;
  state: MicroCandidateState;
  shadowOnly: boolean;
  direction: 'LONG' | 'SHORT' | 'NEUTRAL';
  marketBias4H: Micro4HBias;
  marketStructure1H: Micro1HStructure;
  setup15M: Micro15MSetupType;
  confirmation5M: Micro5MConfirmationType;
  entryZone: { low: number; high: number; reference: number } | null;
  /** Analytical evidence only — MUST NOT override Strategy/Risk Engine SL calculation */
  invalidationLevel: number | null;
  /** Baseline unchanged MICRO_15 SL preview (0.25%-0.45%) */
  proposedStopLoss: number | null;
  /** Preserved $15 objective */
  targetObjective: number;
  indicatorEvidence: {
    mtf4h: Micro4HMtfAnalysis;
    structure1h: Micro1HStructureAnalysis;
    setup15m: Micro15MSetupAnalysis;
    entry5m: Micro5MEntryConfirmationAnalysis;
  };
  candleTimestamps: {
    tf4h: number;
    tf1h: number;
    tf15m: number;
    tf5m: number;
  };
  signalExpiry: number;
  qualityScore: MicroSqsBreakdown;
  qualificationStatus: MicroQualityTier;
  rejectionReasons: string[];
  configurationVersion: string;
  analysisTimestamp: number;
  stateHistory: Array<{ state: MicroCandidateState; at: number; reason?: string }>;
}

export interface MicroTimeframeCandlesInput {
  symbol: string;
  mode?: TradingMode;
  candles4h?: OhlcCandle[] | null;
  candles1h?: OhlcCandle[] | null;
  candles15m?: OhlcCandle[] | null;
  candles5m?: OhlcCandle[] | null;
  nowMs?: number;
  spreadPct?: number | null;
  liquidityUsd?: number | null;
  candlesAreClosed?: boolean;
  hasConflictingPosition?: boolean;
  existingPositionSide?: 'LONG' | 'SHORT' | null;
  hasOpenPendingOrder?: boolean;
}

export interface MicroAnalyticsSignalLog {
  id?: string;
  symbol: string;
  mode: TradingMode;
  direction?: 'LONG' | 'SHORT' | 'NEUTRAL';
  state?: MicroCandidateState;
  sqsScore?: number | null;
  marketBias4H?: Micro4HBias;
  marketStructure1H?: 'ALIGNED' | 'CONFLICTING' | 'MIXED';
  setup15M?: 'BREAKOUT' | 'BREAKDOWN' | 'PULLBACK' | 'CONSOLIDATION' | 'FVG' | 'NONE';
  confirmation5M?: 'EMA_CROSSOVER' | 'BREAKOUT' | 'RETEST' | 'CANDLE_CONFIRMATION' | 'NONE';
  regime?: string;
  timestamp: number;
  executed?: boolean;
  rejected?: boolean;
  rejectionReason?: string;
  counterfactualValidatedProfitable?: boolean;
  configurationVersion?: string;
}

export interface MicroBucketStats {
  label: string;
  trades: number;
  wins: number;
  losses: number;
  winRatePct: number;
  netPnlUsd: number;
  profitFactor: number;
  adequateSample: boolean;
}

export interface MicroPerformanceSummary {
  environment: TradingMode;
  accountId: string;
  strategyId: 'MICRO_15';
  canonicalStrategyId: typeof MICRO_15_CANONICAL_STRATEGY_ID;
  configurationVersion: string;
  dataSourceClassification: 'ACTUAL' | 'SIMULATED' | 'ESTIMATED';
  totalGeneratedSignals: number;
  qualifiedSignals: number;
  rejectedSignals: number;
  executedTrades: number;
  winningTrades: number;
  losingTrades: number;
  winRatePct: number;
  avgWinningTradeUsd: number;
  avgLosingTradeUsd: number;
  profitFactor: number;
  grossRealizedProfitUsd: number;
  grossRealizedLossUsd: number;
  netRealizedPnlUsd: number;
  tradingFeesUsd: number;
  slippageUsd: number;
  maxDrawdownUsd: number;
  maxDrawdownPct: number;
  avgHoldingTimeMs: number;
  consecutiveWins: number;
  consecutiveLosses: number;
  missedOpportunitiesCount: number;
  longPerformance: MicroBucketStats;
  shortPerformance: MicroBucketStats;
  byMarketRegime: MicroBucketStats[];
  bySqsRange: MicroBucketStats[];
  byTradingSession: MicroBucketStats[];
  mtfBreakdown: {
    by4HBias: MicroBucketStats[];
    by1HStructure: MicroBucketStats[];
    by15MSetup: MicroBucketStats[];
    by5MEntry: MicroBucketStats[];
  };
  computedAt: number;
}

export type MicroHealthStatus = 'HEALTHY' | 'WATCH' | 'DEGRADED' | 'INSUFFICIENT_EVIDENCE';

export interface MicroHealthReport {
  environment: TradingMode;
  strategyId: 'MICRO_15';
  status: MicroHealthStatus;
  closedTradesCount: number;
  minimumScreeningTrades: number; // 30
  statisticallyReliableProof: boolean; // Always false for < 30 and conservative even >= 30
  rollingWindowSize: number;
  rollingWinRatePct: number;
  rollingProfitFactor: number;
  rollingDrawdownPct: number;
  baselineWinRatePct: number;
  baselineProfitFactor: number;
  warnings: Array<{
    code:
      | 'DECLINING_WIN_RATE'
      | 'DETERIORATING_PROFIT_FACTOR'
      | 'INCREASING_DRAWDOWN'
      | 'EXCESSIVE_FALSE_BREAKOUTS'
      | 'EXCESSIVE_SL_HITS'
      | 'POOR_ENTRY_TIMING'
      | 'EXCESSIVE_SLIPPAGE'
      | 'WEAK_LIQUIDITY'
      | 'POOR_TRADING_SESSIONS'
      | 'WEAK_MARKET_REGIME';
    severity: 'INFO' | 'WARN' | 'CRITICAL';
    message: string;
  }>;
  weakSessions: string[];
  weakRegimes: string[];
  readOnly: true;
  evaluatedAt: number;
}

export type MicroAdvisorCategory =
  | 'SQS_WEIGHT_ADJUSTMENT'
  | 'ENTRY_CONFIRMATION'
  | 'SETUP_QUALIFICATION'
  | 'BREAKOUT_RETEST'
  | 'WEAK_CONDITION_AVOIDANCE'
  | 'SESSION_FILTERING'
  | 'LIQUIDITY_CHECK'
  | 'VOLATILITY_FILTERING';

export type MicroValidationStageStatus =
  | 'PENDING_VALIDATION'
  | 'PASSED_SHADOW_BACKTEST'
  | 'PASSED_PAPER_VALIDATION'
  | 'REJECTED'
  | 'AWAITING_USER_APPROVAL';

export interface MicroOptimizationRecommendation {
  id: string;
  category: MicroAdvisorCategory;
  currentConfiguration: Record<string, unknown>;
  proposedConfiguration: Record<string, unknown>;
  reason: string;
  supportingTradeSample: number;
  historicalPerformanceComparison: {
    baselineNetPnlUsd: number;
    baselineWinRatePct: number;
    baselineProfitFactor: number;
    projectedNote: string;
  };
  expectedBenefit: string;
  potentialDisadvantages: string;
  validationStatus: MicroValidationStageStatus;
  configurationVersion: string;
  /** Strictly read-only: AI recommendations may NEVER automatically modify active trading parameters. */
  autoActivated: false;
  requiresExplicitUserApproval: true;
  protectedParametersUnchanged: true;
  generatedAt: number;
}

export interface MicroValidationReport {
  recommendationId: string;
  configurationVersion: string;
  environment: TradingMode;
  dataSourceClassification: 'SIMULATED';
  checks: {
    historicalBacktest: { passed: boolean; trades: number; netPnlUsd: number; profitFactor: number };
    outOfSample: { passed: boolean; trades: number; netPnlUsd: number; profitFactor: number };
    walkForward: { passed: boolean; windowsPassed: number; totalWindows: number };
    multiRegime: { passed: boolean; bullNetUsd: number; bearNetUsd: number; rangeNetUsd: number };
    feeSimulation: { included: true; totalFeesWithGstUsd: number };
    slippageSimulation: { included: true; totalSlippageUsd: number };
    paperTradingGate: { passed: boolean; closedPaperTrades: number };
    baselineComparison: { netDeltaUsd: number; outperformsBaselineAfterCosts: boolean };
  };
  antiBiasSafeguards: {
    noLookAheadBias: true;
    noDataLeakage: true;
    noOverfittingCheck: boolean;
    noSurvivorshipBias: true;
    realisticFillsAndLiquidity: true;
  };
  overallPassed: boolean;
  requiresExplicitLiveApproval: true;
  approvedForAutoActivation: false;
  validatedAt: number;
}

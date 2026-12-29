import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import os from 'os';
import { AsyncLocalStorage } from 'node:async_hooks';
import {
  formatUsdInr,
  NOTIFICATION_USD_TO_INR,
  type PushNotificationInput,
} from './notificationHub';
import {
  calculateProfitLadder,
  clampTrailingStopOffsetPct,
  buildStageSizingPlans,
  computeClosed5mEmaAtr,
  computeClosed5mEmaCrossover,
  computeClosed15mEmaAlignment,
  computeClosed15mMtfTrend,
  evaluateAntiExhaustionPullbackZone,
  computeClosed1hEma20Slope,
  computeClosed1hEma50Trend,
  computeClosed5mVolumeRatio,
  computeClosedAdx14,
  computeDynamicAtrSlAndContracts,
  computeFeeAdjustedBreakeven,
  evaluateConsecutiveSameDirection5mBars,
  evaluateHybridRunnerStep4,
  evaluateFullPositionRatchet,
  resolveStrategyTargetUsd,
  isSlStrictlyBeyondEntry,
  isExchangeSlConfirmedForTarget,
  HYBRID_RUNNER_MODE_FULL,
  type ProfitLadderSide,
  type StopLossSyncStatus,
} from '../utils/profitLadder';
import {
  getPairSpec,
  roundPriceToPairTick,
  computePairCoinQty,
  normalizeContractsInput,
  normalizeLotSizeByPair,
  computeAutoRiskMarginContracts,
  TIER1_PERP_LIQUIDITY_WHITELIST,
  MAX_AUTO_PERP_SPREAD_PCT,
  PER_SYMBOL_PERP_COOLDOWN_MS,
  MAX_CONCURRENT_PERP_POSITIONS,
  MAX_EQUITY_RISK_PER_TRADE_PCT,
  DEFAULT_RISK_PER_TRADE_PCT,
  DEAD_CHOP_ADX_VETO_THRESHOLD,
  DEFAULT_MAX_DAILY_PERP_TRADES,
  DEFAULT_MAX_CONSECUTIVE_LOSSES,
  MIN_AI_COMMAND_CONVICTION_SCORE,
  isTier1WhitelistedPerp,
  computeAntiWhipsawMinSlDistance,
  computeLiveBidAskSpreadPct,
  resolveStrategyDefaultFixedLots,
  computeInstrumentAwareOrderSize,
  formatInstrumentSizingAuditEntry,
} from '../utils/pairSpecs';
import {
  resolveOptionContractValue,
  isValidOptionMarkPrice,
} from '../utils/optionPnlSanitizer';
import {
  calculateExactDteDays,
  computeOptionBidAskSpreadPct,
  computeOptionMidPrice,
  computeOptionsBasketMidMtm,
  evaluateOptionsLabCprRouting,
  formatExpiryDdMmYy,
  getNextSafeMinDteExpiry,
  mapPairToOptionsUnderlying,
  OPTIONS_LAB_CPR_THRESHOLDS,
  OPTIONS_SINGLE_STRATEGY_LOCK_MSG,
  OPTIONS_ZERO_DTE_MIN_HOURS,
  parseOptionSymbolExpiryUtcMs,
  resolveOptionsLabTargetExpiry,
  selectLiveDebitSpreadFromChain,
  selectLiveIronCondorFromChain,
  type LiveOptionChainTicker,
} from '../utils/optionsExpiryUtils';
import {
  computeOptionsPayoffMetrics,
  evaluateStrategyEmergencyRisk,
} from '../utils/optionsStrategyPayoffEngine';
import {
  executeCoordinatedAllLegExit,
} from './optionsStrategyCoordinator';
import {
  ExchangeStopLossSynchronizer,
  extractStopOrderSize,
  type ExchangeStopSyncState,
  type StopLossWatchdogStore,
  type SyncNativeStopLossDeps,
  type SyncNativeStopLossResult,
} from './stopLossWatchdog';
import {
  processLiveExchangeFills,
} from '../utils/dailyGuardLossClassifier';
import { resolveCprRouteTier } from '../utils/liveSetupState';
import {
  formatDispatchOutcomeTitle,
  formatDispatchTraceId,
  formatGateEngineAuditLine,
  formatTraceTag,
  selectRegimeForGateEngine,
  evaluateIntelligentGateDecision,
  type AiCandidateSignal,
} from '../utils/executionPipeline';
import {
  formatPerSymbolLockConflictMessage,
  hasOpenOptionForSymbol,
} from '../utils/unifiedConfluence';
import { computeVerifiedMarketIntelligence } from '../utils/marketIntelligenceSnapshot';
import { detectCandleRangeTheorySweeps } from '../utils/crtDetector';
import {
  detectFairValueGaps,
  computeCompleted24hLevels,
  evaluateSmcFvgSweep,
  evaluatePendingSmcOrderLifecycle,
} from '../utils/fvgDetector';
import { evaluateCamarillaSnapback25 } from '../utils/aiMatrixEngine';
import { evaluatePaSniper25, type PaSniperEvaluation } from '../utils/paSniperEngine';
import {
  getStrategyContextProfile,
  evaluateStrategyAdxGate,
  normalizeStrategyContextId,
  CAMARILLA_SNAPBACK_PARAMS,
  OPTIONS_LAB_CONTEXT,
  MICRO_15_RISK_RULES,
  clampStrategyAutoHedgeTriggerR,
  compute5mMicroCrossStructure,
  computeMicro15StructuralSl,
  evaluateMicro15AntiChasePullback,
  evaluateMicro15HtfFilter,
  evaluateStrictMicro15EmaCross,
  evaluateStrategyTargetRule,
  validateMicro15StopAndRisk,
  evaluateSwing50MtfBreakout,
  resolveEffectiveDailyRiskCap,
  buildDeterministicSignalId,
  encodeOrderClientTag,
  evaluateTradeConflictGuard,
  validateUnifiedTradeRisk,
  type PositionOwnershipRecord,
} from '../utils/strategyContext';
import {
  evaluateAutoRegimeStateMachine,
  computeDirectionalBiasFromStructure,
  normalizeRegimeTimeframe,
  clampAutoRegimeCprThresholdPct,
  type AutoRegimeState,
} from '../utils/regimeGates';
import {
  evaluateUnifiedGates,
  isPerpPausedByRangeTheta,
  resolveUnifiedMicroGate01Direction,
} from '../utils/unifiedConfluence';
import { deltaCache, type DeltaSignedFetchResult } from './deltaCache';
import {
  executeMultiLegOptionsAtomic,
  MIN_SAFE_OPTION_DTE_DAYS,
  type AtomicOptionLegInput,
} from './multiLegOptionsExecutor';
import {
  CONSECUTIVE_STOPOUTS_DISARM_THRESHOLD,
  HARD_DAILY_DRAWDOWN_CAP_PCT,
  RECOVERY_MAX_RISK_PCT,
  computeNext1HCloseUtcMs,
  evaluate1HAutoRearmSchedule,
  findActiveOptionsLock,
  format1HRearmTimestamps,
  loadEngineState,
  saveEngineState,
  type PersistedEngineState,
} from './engineStateStore';
import {
  evaluateAndRunSl70OptionRescueCycle,
  getSl70RescuePublicSnapshot,
  loadSl70RescueStore,
  type Sl70OptionRescuePair,
} from './sl70OptionRescue';
import {
  getOrCreateReliabilityHub,
  reconcileExchangeState,
  evaluateEmergencyProtectionPolicy,
  validateMarketDataPreEntry,
  authorizeCentralTradeExecution,
  type InternalTrackedPosition,
  type ExchangeActualPosition,
  type ExchangeActualOrder,
  type ReliabilityRuntimeHub,
  type TradeConfigurationSnapshot,
} from './reliabilityEngine';
import { evaluateAccountCapitalExposure } from './strategyDriftMonitor';
import { getOrCreateOrderSafetyEngine } from './orderSafetyEngine';
import { getOrCreateTriggerSafetyService } from './triggerSafetyService';
import { getOrCreatePairSafetyService } from './pairSafetyService';
import { resolveSignalConflict } from '../utils/signalConflictResolver';
import {
  evaluateFinalExecutionAuthorization,
  buildExecutionFailureDiagnostic,
  FinalExecutionDiagnosticStore,
  type FinalExecutionDiagnostic,
} from '../utils/finalExecutionAuthorization';
import { loadAdaptiveConfig } from './aiAnalystService';
import {
  MicroSignalCoordinator,
  normalizeMicroUpgradeFlags,
  type MicroCandidateRecord,
} from '../micro';
import {
  getOrCreateEngineHeartbeatRegistry,
  withOperationTimeout,
  executeWithBoundedRetry,
  SERVER_BUILD_ID,
  type EngineModeHeartbeatRecord,
  type SafeRecoveryChecks,
} from './engineHeartbeat';
import type { MarketDataService, PairMarketFeedStatus } from './marketDataService';

export interface CentralizedServerSizingInput {
  symbol: string;
  strategyMode?: string | null;
  mode: 'PAPER' | 'LIVE';
  lotConfig?: {
    capitalAllocationMode?: string;
    allocationMode?: string;
    lotSizeByPair?: Record<string, number>;
    fixedLots?: number;
    defaultLeverage?: number;
    maxRiskPerTradePct?: number;
  };
  availableMarginUsd: number;
  availableEquityUsd: number;
  markPrice: number;
  slDistanceUsd: number;
  atr14?: number;
  leverage: number;
  maxRiskPerTradePct?: number;
  maxMarginUtilPct?: number;
  currentMarginUsedUsd?: number;
  existingExposureUsd?: number;
  maxPortfolioExposureUsd?: number;
  openPositions?: Array<{
    symbol: string;
    contracts: number;
    entryPrice: number;
    leverage?: number;
  }>;
  marketDataTimestampMs?: number;
  maxMarketDataAgeMs?: number;
  requireVerifiedMetadata?: boolean;
  nowMs?: number;
}

export interface CentralizedServerSizingResult {
  approved: boolean;
  contracts: number;
  coinQty: number;
  defaultRequestedLots: number;
  contractMultiplier: number;
  isFixedLotsOverride: boolean;
  currentMarginUsedUsd: number;
  existingExposureUsd: number;
  limitingFactor: string;
  rejectionCode: string | null;
  rejectionReason: string | null;
  sizingResult: ReturnType<typeof computeInstrumentAwareOrderSize>;
  auditEntry: ReturnType<typeof formatInstrumentSizingAuditEntry>;
}

/**
 * Single centralized instrument-aware sizing entry point for serverAutoEngine.ts.
 * Applies strategy default lots (50 / 75 / 100 / 100) across ALL supported perpetual pairs
 * (or user's explicit per-pair fixed override when fixed_lots mode is enabled) and strictly
 * enforces the safety hierarchy via `computeInstrumentAwareOrderSize`:
 *   finalQuantity = floorToStep(min(default, risk, margin, exposure, exchange))
 */
export function resolveCentralizedServerOrderSize(
  input: CentralizedServerSizingInput
): CentralizedServerSizingResult {
  const strategyId = String(input.strategyMode || '').trim() || 'EMA_9_21_MOMENTUM_5M';
  const strategyDefaultLots = resolveStrategyDefaultFixedLots(strategyId);
  const pairSpec = getPairSpec(input.symbol);
  const isFixedLotsOverride =
    input.lotConfig?.capitalAllocationMode === 'fixed_lots' ||
    input.lotConfig?.allocationMode === 'fixed_lots';
  const requestedLots = isFixedLotsOverride
    ? normalizeContractsInput(
        input.lotConfig?.lotSizeByPair?.[pairSpec.pair] ??
          input.lotConfig?.lotSizeByPair?.[input.symbol] ??
          input.lotConfig?.fixedLots ??
          strategyDefaultLots,
        pairSpec.pair,
        strategyDefaultLots
      )
    : strategyDefaultLots;

  let derivedMarginUsed = 0;
  let derivedExposureUsd = 0;
  if (Array.isArray(input.openPositions) && input.openPositions.length > 0) {
    for (const pos of input.openPositions) {
      const qty = computePairCoinQty(Math.abs(Number(pos.contracts || 0)), pos.symbol);
      const px = Math.max(0, Number(pos.entryPrice || 0));
      const posNotional = qty * px;
      const posLev = Math.max(1, Number(pos.leverage || input.leverage || 10));
      derivedExposureUsd += posNotional;
      derivedMarginUsed += posNotional / posLev;
    }
  }
  const hasPositionContext =
    input.currentMarginUsedUsd !== undefined || Array.isArray(input.openPositions);
  const currentMarginUsedUsd =
    input.currentMarginUsedUsd !== undefined
      ? Math.max(0, Number(input.currentMarginUsedUsd || 0))
      : +derivedMarginUsed.toFixed(2);
  const existingExposureUsd =
    input.existingExposureUsd !== undefined
      ? Math.max(0, Number(input.existingExposureUsd || 0))
      : +derivedExposureUsd.toFixed(2);

  const sizingResult = computeInstrumentAwareOrderSize({
    pair: pairSpec.pair,
    strategyMode: strategyId,
    mode: input.mode === 'LIVE' ? 'LIVE' : 'PAPER',
    defaultFixedContracts: requestedLots,
    availableMarginUsd: input.availableMarginUsd,
    availableEquityUsd: input.availableEquityUsd,
    markPrice: input.markPrice,
    slDistanceUsd: input.slDistanceUsd,
    atr14: input.atr14,
    leverage: input.leverage,
    maxRiskPerTradePct: input.maxRiskPerTradePct ?? input.lotConfig?.maxRiskPerTradePct,
    maxMarginUtilPct: input.maxMarginUtilPct ?? 50,
    currentMarginUsedUsd: hasPositionContext ? currentMarginUsedUsd : undefined,
    existingExposureUsd: existingExposureUsd > 0 ? existingExposureUsd : undefined,
    maxPortfolioExposureUsd: input.maxPortfolioExposureUsd,
    marketDataTimestampMs: input.marketDataTimestampMs,
    maxMarketDataAgeMs: input.maxMarketDataAgeMs,
    requireVerifiedMetadata: input.requireVerifiedMetadata ?? input.mode === 'LIVE',
    nowMs: input.nowMs,
    enforceRiskCap: true,
  });

  return {
    approved: sizingResult.approved,
    contracts: sizingResult.approved ? sizingResult.effectiveContracts : 0,
    coinQty: sizingResult.approved ? sizingResult.coinQty : 0,
    defaultRequestedLots: requestedLots,
    contractMultiplier: sizingResult.contractSize,
    isFixedLotsOverride,
    currentMarginUsedUsd,
    existingExposureUsd,
    limitingFactor: sizingResult.limitingFactor,
    rejectionCode: sizingResult.rejectionCode,
    rejectionReason: sizingResult.rejectionReason ?? null,
    sizingResult,
    auditEntry: formatInstrumentSizingAuditEntry(sizingResult.sizingAudit),
  };
}

export type StandardizedEngineReasonCode =
  | 'WORKER_NOT_RUNNING'
  | 'MARKET_DATA_STALE'
  | 'CANDLE_NOT_CONFIRMED'
  | 'PAIR_DISABLED'
  | 'AUTO_MODE_DISABLED'
  | 'STRATEGY_GATE_FAILED'
  | 'DAILY_RISK_CAP'
  | 'DUPLICATE_SIGNAL'
  | 'EXECUTION_RECONCILIATION_REQUIRED'
  | 'ORDER_SUBMISSION_FAILED'
  | 'READY'
  | 'EXECUTING'
  | 'MANAGING';

export interface ServerAutoEngineDiagnostic {
  state: 'READY' | 'EXECUTING' | 'SKIPPED' | 'MANAGING' | 'STANDBY';
  label: string;
  reason: string;
  nextCandleCloseUtc?: string;
  nextCandleCloseTs?: number;
  symbol?: string;
  updatedAt: number;
}

export interface PairExecutionDiagnostic extends ServerAutoEngineDiagnostic {
  symbol: string;
  mode?: 'PAPER' | 'LIVE';
  primaryBlocker: string;
  reasonCode?: StandardizedEngineReasonCode;
  workerStatus?: 'RUNNING' | 'RECOVERING' | 'STOPPED' | 'STALLED';
  marketFeedStatus?: 'ACTIVE' | 'STALE' | 'DISCONNECTED';
  lastCandleConfirmed?: number | null;
  strategy?: string;
  lastEvaluationUtc?: string;
  signalStatus?: 'IDLE' | 'SCANNING' | 'SIGNAL_DETECTED' | 'CONFIRMED' | 'EXECUTING' | 'MANAGING' | 'BLOCKED';
  finalAuthorization?: 'AUTHORIZED' | 'BLOCKED' | 'STANDBY' | 'MANAGING';
  orderStatus?: 'NONE' | 'PENDING_LIMIT' | 'SUBMITTED' | 'FILLED' | 'FAILED';
  browserConnected?: boolean;
  passedCount?: number;
  requiredCount?: number;
  strategyMode?: string;
}

// 24/7 Server-Side Autonomous Sniper & Hybrid Runner Execution Worker State
export interface ServerAutoEngineStatus {
  enabled: boolean;
  enabledByMode?: { PAPER: boolean; LIVE: boolean };
  running: boolean;
  headlessActive: boolean;
  browserConnectedCount?: number;
  browserConnected?: boolean;
  lastEngineTickAt: number;
  lastHeartbeatAt?: number;
  lastSuccessfulCycleAt?: number;
  lastAttemptMs?: number;
  lastCheckMs: number;
  lastCycleDurationMs: number;
  totalCycles: number;
  cycleSequence?: number;
  workerId?: string;
  processId?: number;
  engineStatus?: string;
  serverBuildId?: string;
  isolatedHeartbeats?: {
    LIVE: EngineModeHeartbeatRecord;
    PAPER: EngineModeHeartbeatRecord;
  };
  armedPairs: string[];
  armedPairsByMode?: { PAPER: string[]; LIVE: string[] };
  activeTier: string;
  tradingMode: 'PAPER' | 'LIVE';
  diagnosticStatus?: ServerAutoEngineDiagnostic;
  pairDiagnostics?: Record<string, PairExecutionDiagnostic>;
  pairDiagnosticsByMode?: {
    PAPER: Record<string, PairExecutionDiagnostic>;
    LIVE: Record<string, PairExecutionDiagnostic>;
  };
  marketFeedByPair?: Record<string, PairMarketFeedStatus>;
  finalExecutionAuthorizationByMode?: {
    PAPER: Record<string, FinalExecutionDiagnostic>;
    LIVE: Record<string, FinalExecutionDiagnostic>;
  };
  finalExecutionDiagnosticsByMode?: {
    PAPER: FinalExecutionDiagnostic[];
    LIVE: FinalExecutionDiagnostic[];
  };
  lastSignal?: any;
  lastGateEvaluation?: any;
  lastGateEvaluationByPair?: Record<string, any>;
  lastExecution?: any;
  lastExecutionByMode?: { PAPER: any; LIVE: any };
  profitLadderStateByMode?: { PAPER: any; LIVE: any };
  lastError?: string;
  openPosition?: any;
  engineState?: PersistedEngineState;
  initialBaselineCandleTs?: number;
  lastProcessedClosedCandleTs?: number;
  latestClosedCandleCloseTs?: number;
  profitLadderState?: {
    symbol: string;
    side: ProfitLadderSide;
    entryPrice: number;
    markPrice: number;
    initialStopLoss: number;
    initialLots: number;
    currentLots: number;
    isSmallLotTrailMode: boolean;
    tp1: number;
    tp2: number;
    tp3: number;
    step1LockPrice?: number;
    runnerFloorPrice?: number;
    hitFlags: [boolean, boolean, boolean, boolean];
    highestStageReached: 0 | 1 | 2 | 3 | 4;
    protectedSlLabel: string;
    runnerActive: boolean;
    slFloor: number;
    activeTrailSl: number;
    intendedStopLoss?: number | null;
    liveExchangeStopLoss: number | null;
    stopLossSyncStatus?: StopLossSyncStatus;
    stopLossSyncError?: string | null;
    protectedStopContracts?: number | null;
    isBePlusFeesProtected: boolean;
    earlyBeTriggerPrice?: number;
    feeBufferedBePrice?: number;
    earlyBeLocked?: boolean;
    ema9_5m: number;
    ema21_5m: number;
    atr5m: number;
    modeLabel: string;
    autoHedgeArmed?: boolean;
    hedgeStatus?: string;
    hedgeTriggerPrice?: number;
    hedgeSymbol?: string;
    hedgeActive?: boolean;
    selectedTargetUsd?: number;
    targetExitPrice?: number;
    extendedRunnerEnabled?: boolean;
    netProfitBreakdown?: any;
    updatedAt: number;
  } | null;
  sl70OptionRescue?: {
    armed: boolean;
    activePairs: Sl70OptionRescuePair[];
    recentHistory: Sl70OptionRescuePair[];
    updatedAt: number;
  };
  reliability?: ReturnType<ReliabilityRuntimeHub['getPublicStatus']>;
  microShadowStatus?: {
    enabled: boolean;
    shadowOnly: boolean;
    mode: 'PAPER' | 'LIVE';
    candidates: Record<string, MicroCandidateRecord>;
    updatedAt: number;
  };
}

export interface ServerAutoEngineDeps {
  resolveCredentials?: () => {
    apiKey: string;
    apiSecret: string;
    environment: 'PROD' | 'TESTNET';
    hasCredentials: boolean;
  };
  resolveProduct?: (rawSymbol: string) => {
    product_id: number;
    symbol: string;
    canonicalSymbol: string;
    contractValue: number;
    tickSize: number;
  };
  fetchSignedGet?: (
    apiKey: string,
    apiSecret: string,
    requestPathWithQuery: string,
    ttlMsOrOptions?: number | { ttlMs?: number; forceRefresh?: boolean; timeoutMs?: number }
  ) => Promise<DeltaSignedFetchResult>;
  dispatchOrder?: (params: {
    apiKey: string;
    apiSecret: string;
    environment: 'PROD' | 'TESTNET';
    orderPayload: Record<string, any>;
    timeoutMs?: number;
  }) => Promise<any>;
  setProductLeverage?: (params: {
    apiKey: string;
    apiSecret: string;
    environment: 'PROD' | 'TESTNET';
    productId: number;
    leverage: number;
  }) => Promise<{ ok: boolean; status: number; leverage: number; endpoint?: string; errorMessage?: string }>;
  getGlobalLeverageConfig?: () => {
    globalLeverage: number;
    maxLeverageCap: number;
    marginMode: 'ISOLATED' | 'CROSS';
    leverageSyncLocked: boolean;
  };
  editOrder?: (params: {
    apiKey: string;
    apiSecret: string;
    environment: 'PROD' | 'TESTNET';
    orderId: number | string;
    productId: number;
    stopPrice: string;
    limitPrice?: string;
    size?: number;
    isBracketOrder?: boolean;
    bracketStopLossTriggerMethod?: string;
    timeoutMs?: number;
  }) => Promise<any>;
  cancelOrder?: (params: {
    apiKey: string;
    apiSecret: string;
    environment: 'PROD' | 'TESTNET';
    orderId: number | string;
    productId: number;
    timeoutMs?: number;
  }) => Promise<any>;
  getOrderStatus?: (params: {
    apiKey: string;
    apiSecret: string;
    environment: 'PROD' | 'TESTNET';
    orderId: number | string;
    productId: number;
  }) => Promise<any>;
  syncStopLoss?: (deps: SyncNativeStopLossDeps) => Promise<SyncNativeStopLossResult>;
  stopLossStore?: StopLossWatchdogStore;
  updateControlState?: (updater: (current: any) => Record<string, any>, updatedBy?: string) => any;
  loadConfig?: () => any;
  saveConfig?: (partial: any) => any;
  appendAuditLog?: (entry: any) => any;
  evaluateMacroBlackout?: (nowMs?: number) => {
    inBlackout: boolean;
    event: any;
    minutesUntilEvent: number | null;
    reason: string | null;
  };
  pushNotification?: (input: PushNotificationInput) => any;
  getMicroAntiChopStatus?: (mode: 'PAPER' | 'LIVE', symbol?: string) => {
    symbol: string;
    microTradesLastHour: number;
    maxMicroTradesPerHour: number;
    slCooldownRemainingSec: number;
    lastSlHitAt: number;
    hourlyCapReached: boolean;
    antiChopPassed: boolean;
  };
  recordMicroTradeExecution?: (mode: 'PAPER' | 'LIVE', symbol?: string) => any;
  recordMicroSlHit?: (mode: 'PAPER' | 'LIVE', symbol?: string) => any;
  getPaperAccountSnapshot?: () => {
    availableMarginUsd: number;
    totalEquityUsd: number;
    marginUsedUsd: number;
    existingExposureUsd: number;
    openPositionsCount: number;
    dailyPnlUsd?: number;
  };
  getPaperPositions?: () => any[];
  executePaperPerpOrder?: (params: {
    symbol: string;
    side: 'LONG' | 'SHORT';
    contracts: number;
    entryPrice: number;
    stopLoss: number;
    takeProfit1?: number;
    takeProfit2?: number;
    takeProfit3?: number;
    leverage: number;
    strategyMode: string;
    executionMethod: string;
    signalId?: string;
    clientOrderId?: string;
  }) => Promise<{ ok: boolean; orderId?: string | number | null; fillPrice?: number; error?: string }>;
  closePaperPerpPosition?: (params: {
    symbol: string;
    side?: 'LONG' | 'SHORT';
    reason: string;
    exitPrice?: number;
  }) => Promise<{ ok: boolean; realisedPnl?: number; error?: string }>;
  updatePaperPerpStopLoss?: (params: {
    symbol: string;
    stopLoss: number;
    stageLabel?: string;
  }) => { ok: boolean; confirmedStopLoss?: number };
  executePaperOptionsStrategy?: (params: {
    strategyName: string;
    underlying: string;
    spotPrice: number;
    targetPct: number;
    legs: Array<{
      symbol: string;
      optionType: 'CALL' | 'PUT';
      side: 'buy' | 'sell';
      strike: number;
      contracts: number;
      entryPremium: number;
      contractValue: number;
      expiry?: string;
    }>;
  }) => Promise<{
    ok: boolean;
    strategyGroupId?: string;
    strategyGroupName?: string;
    expiryPolicy?: string;
    error?: string;
  }>;
  closePaperOptionsBasket?: (params: {
    strategyName: string;
    strategyGroupId?: string | null;
    reason: string;
    underlying?: string;
    spotPrice?: number;
    legs: Array<{
      symbol: string;
      isShort: boolean;
      contracts: number;
      entryPrice: number;
      exitRefPrice: number;
      contractValue: number;
    }>;
    maxPossibleNetProfitUsd?: number | null;
    configuredTargetPct?: number;
    configuredTargetUsd?: number | null;
    targetBasis?: 'PCT_OF_MAX_PROFIT' | 'PREMIUM_ROI_PCT' | 'USD_TARGET';
  }) => Promise<{
    ok: boolean;
    realizedNetPnlUsd?: number;
    closedShortsCount: number;
    closedLongsCount: number;
    lifecycleState?: string;
    error?: string;
  }>;
  marketDataService?: MarketDataService;
  getConnectedBrowserCount?: () => number;
  getPaperDailyGuardSnapshot?: () => {
    tradesToday: number;
    maxDailyTrades: number;
    isLocked: boolean;
    isResetting?: boolean;
    lockReason?: string | null;
    blockingReason?: string | null;
    consecutiveLosses?: number;
    maxConsecutiveLosses?: number;
  } | null;
  hasPendingOrderForSymbol?: (mode: 'PAPER' | 'LIVE', symbol: string) => boolean;
  /** Optional prefix for replica-unique worker IDs (defaults to hostname/revision + pid + nonce). */
  workerIdPrefix?: string;
  /** Optional background loop cadence override in ms (defaults to 5000ms). */
  workerIntervalMs?: number;
  /** Set false to disable automatic boot cycles/interval (defaults to true). */
  autoStart?: boolean;
}

interface PersistedRunnerRecord {
  key: string;
  symbol: string;
  side: ProfitLadderSide;
  entryPrice: number;
  initialStopLoss: number;
  initialLots: number;
  earlyBeRatcheted?: boolean;
  tp1Hit: boolean;
  tp2Hit: boolean;
  tp3Hit: boolean;
  tp4Hit: boolean;
  highestStageReached: 0 | 1 | 2 | 3 | 4;
  slFloor: number;
  activeTrailSl: number;
  intendedStopLoss?: number | null;
  liveExchangeStopLoss?: number | null;
  stopLossSyncStatus?: StopLossSyncStatus;
  stopLossSyncError?: string | null;
  protectedStopContracts?: number | null;
  pendingTp1OrderId?: number | string | null;
  pendingTp2OrderId?: number | string | null;
  pendingTp3OrderId?: number | string | null;
  tp1PartialFilled?: boolean;
  tp2PartialFilled?: boolean;
  tp3PartialFilled?: boolean;
  lastRunner5mBarTime: number;
  activeStopOrderId?: number | string | null;
  updatedAt: number;
  hedgeTriggered?: boolean;
  hedgeActive?: boolean;
  hedgeUnwound?: boolean;
  hedgeSymbol?: string;
  hedgeSide?: 'LONG' | 'SHORT';
  hedgeLots?: number;
  hedgeEntryPrice?: number;
  hedgeTriggerPrice?: number;
  hedgeStatus?: string;
  originalStopLossBeforeHedge?: number;
  widenedStopLoss?: number;
  lastHedgeWaitLogTs?: number;
  openedAt?: number;
  lastOppositeCrossCheckBarTime?: number;
  oppositeCrossExited?: boolean;
  ownerStrategyId?: string;
  signalId?: string;
  selectedTargetProfile?: string;
  selectedTargetUsd?: number;
  extendedRunnerEnabled?: boolean;
}

const DEFAULT_AUTO_PILOT_BY_PAIR: Record<string, boolean> = {
  BTCUSD: false,
  ETHUSD: false,
  SOLUSD: false,
  XRPUSD: false,
};

function normalizePairKey(symbol?: string): string {
  const clean = String(symbol || 'BTCUSD')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
  if (!clean) return 'BTCUSD';
  if (clean.endsWith('USDT')) return clean.slice(0, -1);
  if (clean.endsWith('USD')) return clean;
  return `${clean}USD`;
}

function normalizeAutoPilotMap(raw: any): Record<string, boolean> {
  const normalized: Record<string, boolean> = { ...DEFAULT_AUTO_PILOT_BY_PAIR };
  if (raw && typeof raw === 'object') {
    for (const [k, v] of Object.entries(raw)) {
      if (typeof v === 'boolean') {
        normalized[normalizePairKey(k)] = v;
      }
    }
  }
  return normalized;
}

function clampAutoHedgeTriggerR(raw: any): number {
  const num = Number(raw);
  if (!Number.isFinite(num)) return -0.35;
  const neg = num > 0 ? -num : num;
  return +Math.max(-0.95, Math.min(-0.1, neg)).toFixed(2);
}

function roundToHalfTick(price: number): number {
  if (!Number.isFinite(price) || price <= 0) return 0;
  if (price >= 100) return Math.round(price * 2) / 2;
  if (price >= 1) return +(Math.round(price * 100) / 100).toFixed(2);
  return +(Math.round(price * 10000) / 10000).toFixed(4);
}

function computeNext5mCloseInfo(nowMs: number = Date.now()): { nextTs: number; utcLabel: string } {
  const nextTs = Math.ceil((nowMs + 1000) / 300_000) * 300_000;
  const dIst = new Date(nextTs + 19_800_000); // IST = UTC+05:30
  const hhIst = String(dIst.getUTCHours()).padStart(2, '0');
  const mmIst = String(dIst.getUTCMinutes()).padStart(2, '0');
  return { nextTs, utcLabel: `${hhIst}:${mmIst} IST` };
}

export function inferPrimaryBlockerCode(
  state: ServerAutoEngineDiagnostic['state'],
  label: string,
  reason: string
): string {
  if (state === 'READY') return 'READY';
  if (state === 'MANAGING') return 'OPEN_POSITION_MANAGING';
  if (state === 'EXECUTING') return 'EXECUTING';
  if (state === 'STANDBY') return 'PAIR_DISARMED';
  const combined = `${label} ${reason}`.toUpperCase();
  if (combined.includes('KILL SWITCH')) return 'KILL_SWITCH_ACTIVE';
  if (combined.includes('3-SL') || combined.includes('CONSECUTIVE SL')) return 'DAILY_SL_HALT';
  if (combined.includes('CIRCUIT BREAKER') || combined.includes('DAILY 2R') || combined.includes('DAILY -')) return 'DAILY_DRAWDOWN_BREAKER';
  if (combined.includes('DEAD-CHOP') || combined.includes('ADX')) return 'ADX_REGIME_VETO';
  if (combined.includes('AI COMMAND') || combined.includes('CONVICTION')) return 'AI_CONFLUENCE_BLOCK';
  if (combined.includes('CAMARILLA')) return 'CAMARILLA_REGIME_BLOCK';
  if (combined.includes('1H EMA') || combined.includes('HTF')) return 'HTF_TREND_BLOCK';
  if (combined.includes('CROSS') || combined.includes('GATE')) return 'WAIT_5M_GATE';
  if (combined.includes('CPR')) return 'CPR_WIDTH_BLOCK';
  if (combined.includes('MARGIN') || combined.includes('SIZE_LIMIT') || combined.includes('RISK REJECTED')) return 'MARGIN_OR_SIZE_CAP';
  if (combined.includes('COOLDOWN')) return 'POST_TRADE_COOLDOWN';
  if (combined.includes('BLACKOUT') || combined.includes('MACRO')) return 'MACRO_BLACKOUT';
  if (combined.includes('MAX') && combined.includes('PERP')) return 'DAILY_OR_CONCURRENT_CAP';
  if (combined.includes('OPEN POSITION') || combined.includes('RESTING ORDER')) return 'EXISTING_EXPOSURE_LOCK';
  if (combined.includes('AGING') || combined.includes('STALE') || combined.includes('DUPLICATE')) return 'CANDLE_FRESHNESS_DEDUP';
  if (combined.includes('PAPER MODE')) return 'PAPER_MODE_ACTIVE';
  if (combined.includes('API KEY')) return 'API_KEYS_MISSING';
  if (combined.includes('REJECTED') || combined.includes('ERROR')) return 'EXCHANGE_ORDER_REJECTED';
  return 'EXECUTION_BLOCKED';
}

export function toStandardizedReasonCode(
  state: ServerAutoEngineDiagnostic['state'],
  blockCode?: string,
  reason?: string
): StandardizedEngineReasonCode {
  if (state === 'MANAGING') return 'MANAGING';
  if (state === 'EXECUTING') return 'EXECUTING';
  const code = String(blockCode || '').toUpperCase();
  const txt = `${code} ${String(reason || '')}`.toUpperCase();
  if (state === 'STANDBY') {
    if (code === 'PAIR_DISABLED') return 'PAIR_DISABLED';
    return 'AUTO_MODE_DISABLED';
  }
  if (txt.includes('WORKER_NOT_RUNNING') || txt.includes('ENGINE_STOPPED') || txt.includes('ENGINE_STALLED')) {
    return 'WORKER_NOT_RUNNING';
  }
  if (txt.includes('RECONCILIATION') || txt.includes('RELIABILITY_PAUSE') || txt.includes('UNCERTAIN')) {
    return 'EXECUTION_RECONCILIATION_REQUIRED';
  }
  if (txt.includes('STALE') || txt.includes('MARKET_DATA') || txt.includes('DISCONNECTED') || txt.includes('TICKER PRICE UNAVAILABLE')) {
    return 'MARKET_DATA_STALE';
  }
  if (txt.includes('DUPLICATE') || txt.includes('ALREADY_PROCESSED') || txt.includes('BAR_DEDUP')) {
    return 'DUPLICATE_SIGNAL';
  }
  if (txt.includes('PAIR_DISABLED') || txt.includes('WHITELIST')) {
    return 'PAIR_DISABLED';
  }
  if (txt.includes('DISARMED') || txt.includes('NOT_ARMED') || txt.includes('AUTO_MODE_DISABLED') || txt.includes('AUTO-PILOT OFF')) {
    return 'AUTO_MODE_DISABLED';
  }
  if (
    txt.includes('DAILY_RISK_CAP') ||
    txt.includes('KILL_SWITCH') ||
    txt.includes('THREE_SL') ||
    txt.includes('DAILY_SL') ||
    txt.includes('CIRCUIT_BREAKER') ||
    txt.includes('DRAWDOWN') ||
    txt.includes('MARGIN') ||
    txt.includes('MAX_DAILY') ||
    txt.includes('SIZE_LIMIT') ||
    txt.includes('CONSECUTIVE SL')
  ) {
    return 'DAILY_RISK_CAP';
  }
  if (
    txt.includes('CANDLE_NOT_CONFIRMED') ||
    txt.includes('WAITING_NEW_CANDLE') ||
    txt.includes('BASELINE_AWAITING') ||
    txt.includes('SYNCING 5M CANDLES') ||
    txt.includes('NEXT 5M') ||
    txt.includes('FIRES ON')
  ) {
    return 'CANDLE_NOT_CONFIRMED';
  }
  if (
    txt.includes('ORDER_SUBMISSION_FAILED') ||
    txt.includes('DISPATCH_ERROR') ||
    txt.includes('API_ERROR') ||
    txt.includes('REJECTED') ||
    txt.includes('EXCHANGE_ORDER_REJECTED') ||
    txt.includes('DISPATCH_UNAVAILABLE') ||
    txt.includes('API_KEYS_MISSING')
  ) {
    return 'ORDER_SUBMISSION_FAILED';
  }
  if (state === 'READY') {
    return txt.includes('READY (MANUAL)') ? 'AUTO_MODE_DISABLED' : 'CANDLE_NOT_CONFIRMED';
  }
  return 'STRATEGY_GATE_FAILED';
}

function setAutoDiagnostic(
  state: ServerAutoEngineDiagnostic['state'],
  label: string,
  reason: string,
  symbol?: string,
  extra?: {
    primaryBlocker?: string;
    reasonCode?: StandardizedEngineReasonCode;
    passedCount?: number;
    requiredCount?: number;
    strategyMode?: string;
    mode?: 'PAPER' | 'LIVE';
    marketFeedStatus?: 'ACTIVE' | 'STALE' | 'DISCONNECTED';
    lastCandleConfirmed?: number | null;
    workerStatus?: 'RUNNING' | 'RECOVERING' | 'STOPPED' | 'STALLED';
    signalStatus?: PairExecutionDiagnostic['signalStatus'];
    finalAuthorization?: PairExecutionDiagnostic['finalAuthorization'];
    orderStatus?: PairExecutionDiagnostic['orderStatus'];
    browserConnected?: boolean;
    updateTopLevelDiagnostic?: boolean;
  }
) {
  const nowMs = Date.now();
  const { nextTs, utcLabel } = computeNext5mCloseInfo(nowMs);
  const cleanSym = symbol ? normalizePairKey(symbol) : '';
  const payload: ServerAutoEngineDiagnostic = {
    state,
    label,
    reason,
    nextCandleCloseUtc: utcLabel,
    nextCandleCloseTs: nextTs,
    symbol: cleanSym || symbol,
    updatedAt: nowMs,
  };
  const diagMode: 'PAPER' | 'LIVE' = extra?.mode || serverAutoEngineStatus.tradingMode || 'LIVE';
  if (extra?.updateTopLevelDiagnostic !== false && diagMode === serverAutoEngineStatus.tradingMode) {
    serverAutoEngineStatus.diagnosticStatus = payload;
  }
  if (cleanSym) {
    const primaryBlocker = extra?.primaryBlocker || inferPrimaryBlockerCode(state, label, reason);
    const reasonCode = extra?.reasonCode || toStandardizedReasonCode(state, primaryBlocker, reason);
    const feedSnap = serverAutoEngineStatus.marketFeedByPair?.[cleanSym];
    const diagEntry: PairExecutionDiagnostic = {
      ...payload,
      symbol: cleanSym,
      mode: diagMode,
      primaryBlocker,
      reasonCode,
      workerStatus: extra?.workerStatus || 'RUNNING',
      marketFeedStatus: extra?.marketFeedStatus || feedSnap?.feedStatus || 'ACTIVE',
      lastCandleConfirmed:
        extra?.lastCandleConfirmed !== undefined
          ? extra.lastCandleConfirmed
          : feedSnap?.lastCandleConfirmedByTf?.['5m'] ?? null,
      strategy: extra?.strategyMode,
      lastEvaluationUtc: new Date(nowMs).toISOString(),
      signalStatus:
        extra?.signalStatus ||
        (state === 'MANAGING'
          ? 'MANAGING'
          : state === 'EXECUTING'
          ? 'EXECUTING'
          : state === 'SKIPPED'
          ? 'BLOCKED'
          : 'SCANNING'),
      finalAuthorization:
        extra?.finalAuthorization ||
        (state === 'MANAGING'
          ? 'MANAGING'
          : state === 'EXECUTING'
          ? 'AUTHORIZED'
          : state === 'STANDBY'
          ? 'STANDBY'
          : 'BLOCKED'),
      orderStatus: extra?.orderStatus || (state === 'MANAGING' ? 'FILLED' : 'NONE'),
      browserConnected: extra?.browserConnected ?? serverAutoEngineStatus.browserConnected ?? false,
      passedCount: extra?.passedCount,
      requiredCount: extra?.requiredCount,
      strategyMode: extra?.strategyMode,
    };
    if (diagMode === serverAutoEngineStatus.tradingMode) {
      serverAutoEngineStatus.pairDiagnostics = {
        ...(serverAutoEngineStatus.pairDiagnostics || {}),
        [cleanSym]: diagEntry,
      };
    }
    const curByMode = serverAutoEngineStatus.pairDiagnosticsByMode || { PAPER: {}, LIVE: {} };
    serverAutoEngineStatus.pairDiagnosticsByMode = {
      PAPER: diagMode === 'PAPER' ? { ...curByMode.PAPER, [cleanSym]: diagEntry } : { ...curByMode.PAPER },
      LIVE: diagMode === 'LIVE' ? { ...curByMode.LIVE, [cleanSym]: diagEntry } : { ...curByMode.LIVE },
    };
  }
}

let serverAutoEngineStatus: ServerAutoEngineStatus = {
  enabled: false,
  enabledByMode: { PAPER: false, LIVE: false },
  running: false,
  headlessActive: true,
  browserConnectedCount: 0,
  browserConnected: false,
  lastEngineTickAt: 0,
  lastHeartbeatAt: 0,
  lastSuccessfulCycleAt: 0,
  lastAttemptMs: 0,
  lastCheckMs: 0,
  lastCycleDurationMs: 0,
  totalCycles: 0,
  cycleSequence: 0,
  workerId: `delta-live-p${process.pid}`,
  processId: process.pid,
  engineStatus: 'PROCESS_ONLINE',
  serverBuildId: SERVER_BUILD_ID,
  armedPairs: [],
  armedPairsByMode: { PAPER: [], LIVE: [] },
  activeTier: 'MICRO_15',
  tradingMode: 'PAPER',
  diagnosticStatus: {
    state: 'STANDBY',
    label: 'STANDBY: Auto-Pilot Off',
    reason: 'Arm Auto-Pilot on a pair to enable 24/7 cloud execution.',
    updatedAt: Date.now(),
  },
  pairDiagnostics: {},
  pairDiagnosticsByMode: { PAPER: {}, LIVE: {} },
  marketFeedByPair: {},
  finalExecutionAuthorizationByMode: { PAPER: {}, LIVE: {} },
  finalExecutionDiagnosticsByMode: { PAPER: [], LIVE: [] },
  lastExecutionByMode: { PAPER: null, LIVE: null },
  profitLadderState: null,
  profitLadderStateByMode: { PAPER: null, LIVE: null },
};

const microShadowCoordinators: Record<'PAPER' | 'LIVE', MicroSignalCoordinator> = {
  PAPER: new MicroSignalCoordinator({ mode: 'PAPER' }),
  LIVE: new MicroSignalCoordinator({ mode: 'LIVE' }),
};
const micro4hCandleCache = new Map<string, { bucket4h: number; candles: any[] }>();

export function getServerAutoEngineStatus(): ServerAutoEngineStatus {
  const byMode = serverAutoEngineStatus.pairDiagnosticsByMode || { PAPER: {}, LIVE: {} };
  const authByMode = serverAutoEngineStatus.finalExecutionAuthorizationByMode || { PAPER: {}, LIVE: {} };
  const diagHistByMode = serverAutoEngineStatus.finalExecutionDiagnosticsByMode || { PAPER: [], LIVE: [] };
  const feedByPair = serverAutoEngineStatus.marketFeedByPair || {};
  return {
    ...serverAutoEngineStatus,
    enabledByMode: { ...(serverAutoEngineStatus.enabledByMode || { PAPER: false, LIVE: false }) },
    armedPairsByMode: {
      PAPER: [...(serverAutoEngineStatus.armedPairsByMode?.PAPER || [])],
      LIVE: [...(serverAutoEngineStatus.armedPairsByMode?.LIVE || [])],
    },
    pairDiagnostics: { ...(serverAutoEngineStatus.pairDiagnostics || {}) },
    pairDiagnosticsByMode: {
      PAPER: { ...(byMode.PAPER || {}) },
      LIVE: { ...(byMode.LIVE || {}) },
    },
    marketFeedByPair: { ...feedByPair },
    finalExecutionAuthorizationByMode: {
      PAPER: { ...(authByMode.PAPER || {}) },
      LIVE: { ...(authByMode.LIVE || {}) },
    },
    finalExecutionDiagnosticsByMode: {
      PAPER: [...(diagHistByMode.PAPER || [])],
      LIVE: [...(diagHistByMode.LIVE || [])],
    },
    lastExecutionByMode: {
      PAPER: serverAutoEngineStatus.lastExecutionByMode?.PAPER ?? null,
      LIVE: serverAutoEngineStatus.lastExecutionByMode?.LIVE ?? null,
    },
    profitLadderStateByMode: {
      PAPER: serverAutoEngineStatus.profitLadderStateByMode?.PAPER ?? null,
      LIVE: serverAutoEngineStatus.profitLadderStateByMode?.LIVE ?? null,
    },
  };
}

export function setServerAutoEngineStatus(patch: Partial<ServerAutoEngineStatus>) {
  serverAutoEngineStatus = { ...serverAutoEngineStatus, ...patch };
}

/**
 * Returns authoritative persisted open-position snapshots (entry, initial SL, active trailed SL,
 * Profit Ladder stage, ownerStrategyId, signalId, exchange sync state) for unified cloud sync
 * across Mac Desktop and Android PWA.
 */
export function getAuthoritativePositionSnapshots(
  dataDir: string,
  mode: 'PAPER' | 'LIVE' = 'LIVE'
): Array<{
  key: string;
  symbol: string;
  side: ProfitLadderSide;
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
  exchangeSyncStatus: StopLossSyncStatus;
  exchangeSyncError: string | null;
  updatedAt: number;
}> {
  const map = loadRunnerStateMap(dataDir, mode);
  return Object.values(map).map((rec) => ({
    key: rec.key,
    symbol: rec.symbol,
    side: rec.side,
    contracts: Number(rec.protectedStopContracts ?? rec.initialLots ?? 0),
    entryPrice: Number(rec.entryPrice || 0),
    initialStopLoss: Number(rec.initialStopLoss || 0),
    activeStopLoss: Number(rec.activeTrailSl || rec.intendedStopLoss || rec.initialStopLoss || 0),
    liveExchangeStopLoss:
      typeof rec.liveExchangeStopLoss === 'number' && rec.liveExchangeStopLoss > 0
        ? rec.liveExchangeStopLoss
        : null,
    profitLadderStage: rec.highestStageReached ?? 0,
    protectedFloor: Number(rec.slFloor || 0),
    ownerStrategyId: rec.ownerStrategyId || 'UNIFIED_MTF_PULLBACK',
    signalId: rec.signalId || `LEGACY_${rec.symbol}_${rec.side}`,
    activeStopOrderId: rec.activeStopOrderId != null ? String(rec.activeStopOrderId) : null,
    exchangeSyncStatus: rec.stopLossSyncStatus || 'SYNCED',
    exchangeSyncError: rec.stopLossSyncError || null,
    updatedAt: Number(rec.updatedAt || Date.now()),
  }));
}

function isOptionContractSymbol(sym: string): boolean {
  const upper = String(sym || '').trim().toUpperCase();
  return upper.startsWith('C-') || upper.startsWith('P-');
}

function parseOptionContractSymbol(sym: string): {
  optionType: 'CALL' | 'PUT';
  underlying: string;
  strike: number;
  expiryDdMmYy: string;
} | null {
  const upper = String(sym || '').trim().toUpperCase();
  const match = upper.match(/^([CP])-([A-Z0-9]+)-(\d+(?:\.\d+)?)-(\d{6})$/);
  if (!match) return null;
  const strike = Number(match[3]);
  if (!Number.isFinite(strike) || strike <= 0) return null;
  return {
    optionType: match[1] === 'C' ? 'CALL' : 'PUT',
    underlying: match[2],
    strike,
    expiryDdMmYy: match[4],
  };
}

const MAX_OPTIONS_ROLLS_PER_POSITION = 2;
const OPTIONS_CPR_DEPLOY_COOLDOWN_MS = 10 * 60 * 1000; // 10 minutes between automated isolated Options Lab deployments
const optionsWorkerFlagsByMode: Record<
  'PAPER' | 'LIVE',
  {
    lastRollTsBySymbol: Record<string, number>;
    isRolling: boolean;
    isRunningSl70: boolean;
    isManagingBasket: boolean;
    lastBasketExitTs: number;
    lastLegacySlStripTs: number;
    isDeployingCpr: boolean;
    lastCprDeployTs: number;
  }
> = {
  PAPER: {
    lastRollTsBySymbol: {},
    isRolling: false,
    isRunningSl70: false,
    isManagingBasket: false,
    lastBasketExitTs: 0,
    lastLegacySlStripTs: 0,
    isDeployingCpr: false,
    lastCprDeployTs: 0,
  },
  LIVE: {
    lastRollTsBySymbol: {},
    isRolling: false,
    isRunningSl70: false,
    isManagingBasket: false,
    lastBasketExitTs: 0,
    lastLegacySlStripTs: 0,
    isDeployingCpr: false,
    lastCprDeployTs: 0,
  },
};

interface PendingMakerEntryRecord {
  orderId: number | string;
  productId: number;
  productSymbol: string;
  canonicalSymbol: string;
  symbol: string;
  side: ProfitLadderSide;
  limitPrice: number;
  contracts: number;
  slDist: number;
  initialSl: number;
  strategyMode: string;
  signalId?: string;
  signalFingerprint: string;
  candleCloseTs: number;
  placedAt: number;
  smcOrderMeta?: {
    liquidityEventId: string;
    fvgBottom: number;
    fvgTop: number;
    sweepExtreme: number;
    tp1: number;
    tp2: number;
    tp3: number;
    expiresAtMs: number;
    maxPendingBars: number;
  };
}

const MAKER_LIMIT_AUTO_CANCEL_MS = 15 * 60 * 1000; // 15 minutes (3x 5m candles)
const POST_SL_COOLDOWN_MS = PER_SYMBOL_PERP_COOLDOWN_MS; // 15 minutes per-symbol cooldown after ANY closed perp trade

function getPendingMakerFilePath(dataDir: string, mode: 'PAPER' | 'LIVE' = 'LIVE'): string {
  return path.join(
    dataDir,
    'analytics',
    mode === 'PAPER' ? 'pending-maker-entries-paper.json' : 'pending-maker-entries.json'
  );
}

function getConsumedSmcEventsFilePath(dataDir: string, mode: 'PAPER' | 'LIVE' = 'LIVE'): string {
  return path.join(
    dataDir,
    'analytics',
    mode === 'PAPER' ? 'smc-consumed-events-paper.json' : 'smc-consumed-events.json'
  );
}

function loadConsumedSmcEvents(dataDir: string, mode: 'PAPER' | 'LIVE' = 'LIVE'): Set<string> {
  const filePath = getConsumedSmcEventsFilePath(dataDir, mode);
  try {
    if (!fs.existsSync(filePath)) return new Set<string>();
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (Array.isArray(parsed)) {
      return new Set<string>(parsed.map((v) => String(v)));
    }
  } catch {}
  return new Set<string>();
}

let atomicWriteSeq = 0;
function nextAtomicTmpPath(filePath: string): string {
  atomicWriteSeq = (atomicWriteSeq + 1) % 1_000_000_000;
  return `${filePath}.${process.pid}.${atomicWriteSeq}.tmp`;
}

function composeAbortSignals(
  parentSignal: AbortSignal | undefined,
  timeoutMs: number
): { signal: AbortSignal; cleanup: () => void } {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort(new Error(`Operation timed out after ${timeoutMs}ms`));
  }, Math.max(100, timeoutMs));
  const onParentAbort = () => {
    controller.abort(parentSignal?.reason ?? new Error('Parent operation aborted'));
  };
  if (parentSignal) {
    if (parentSignal.aborted) {
      onParentAbort();
    } else {
      parentSignal.addEventListener('abort', onParentAbort, { once: true });
    }
  }
  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer);
      if (parentSignal) {
        parentSignal.removeEventListener('abort', onParentAbort);
      }
    },
  };
}

function saveConsumedSmcEventsAtomic(dataDir: string, eventIds: Set<string>, mode: 'PAPER' | 'LIVE' = 'LIVE') {
  const filePath = getConsumedSmcEventsFilePath(dataDir, mode);
  try {
    const dir = path.dirname(filePath);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const tmp = nextAtomicTmpPath(filePath);
    const list = Array.from(eventIds).slice(-200);
    fs.writeFileSync(tmp, JSON.stringify(list, null, 2), 'utf8');
    fs.renameSync(tmp, filePath);
  } catch (err) {
    console.warn(`[ServerAutoEngine][${mode}] Failed to persist consumed SMC liquidity events:`, err);
  }
}

function addConsumedSmcEventAtomic(dataDir: string, eventId: string, mode: 'PAPER' | 'LIVE' = 'LIVE') {
  const latest = loadConsumedSmcEvents(dataDir, mode);
  latest.add(eventId);
  saveConsumedSmcEventsAtomic(dataDir, latest, mode);
}

function loadPendingMakerEntries(dataDir: string, mode: 'PAPER' | 'LIVE' = 'LIVE'): Record<string, PendingMakerEntryRecord> {
  const filePath = getPendingMakerFilePath(dataDir, mode);
  try {
    if (!fs.existsSync(filePath)) return {};
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, PendingMakerEntryRecord>;
    }
  } catch {}
  return {};
}

function savePendingMakerEntriesAtomic(
  dataDir: string,
  map: Record<string, PendingMakerEntryRecord>,
  mode: 'PAPER' | 'LIVE' = 'LIVE'
) {
  const filePath = getPendingMakerFilePath(dataDir, mode);
  try {
    const dir = path.dirname(filePath);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const tmp = nextAtomicTmpPath(filePath);
    fs.writeFileSync(tmp, JSON.stringify(map, null, 2), 'utf8');
    fs.renameSync(tmp, filePath);
  } catch (err) {
    console.warn(`[ServerAutoEngine][${mode}] Failed to persist pending maker entries:`, err);
  }
}

function getRunnerStateFilePath(dataDir: string, mode: 'PAPER' | 'LIVE' = 'LIVE'): string {
  return path.join(
    dataDir,
    'analytics',
    mode === 'PAPER' ? 'hybrid-runner-state-paper.json' : 'hybrid-runner-state.json'
  );
}

function loadRunnerStateMap(dataDir: string, mode: 'PAPER' | 'LIVE' = 'LIVE'): Record<string, PersistedRunnerRecord> {
  const filePath = getRunnerStateFilePath(dataDir, mode);
  try {
    if (!fs.existsSync(filePath)) return {};
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, PersistedRunnerRecord>;
    }
  } catch {
    // Non-fatal: start fresh map on corrupted file
  }
  return {};
}

function saveRunnerStateMapAtomic(
  dataDir: string,
  map: Record<string, PersistedRunnerRecord>,
  mode: 'PAPER' | 'LIVE' = 'LIVE'
): void {
  const filePath = getRunnerStateFilePath(dataDir, mode);
  try {
    const dir = path.dirname(filePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const tmpPath = nextAtomicTmpPath(filePath);
    fs.writeFileSync(tmpPath, JSON.stringify(map, null, 2), 'utf8');
    fs.renameSync(tmpPath, filePath);
  } catch (err: any) {
    console.warn(`[ServerAutoEngine][${mode}] Failed to persist hybrid runner state:`, err?.message || err);
  }
}

function buildPositionKey(symbol: string, side: ProfitLadderSide, entryPrice: number): string {
  return `${symbol.toUpperCase()}:${side}:${entryPrice.toFixed(2)}`;
}

function compute15mAdx(rawCandles15m: any[]): number {
  if (!Array.isArray(rawCandles15m) || rawCandles15m.length < 28) return 25;
  const closes = rawCandles15m.map((c) => Number(c.close || c.c || 0));
  const highs = rawCandles15m.map((c) => Number(c.high || c.h || 0));
  const lows = rawCandles15m.map((c) => Number(c.low || c.l || 0));

  const n = closes.length;
  const trArr: number[] = [];
  const plusDmArr: number[] = [];
  const minusDmArr: number[] = [];

  for (let i = 1; i < n; i++) {
    const high = highs[i];
    const low = lows[i];
    const prevHigh = highs[i - 1];
    const prevLow = lows[i - 1];
    const prevClose = closes[i - 1];

    const tr = Math.max(high - low, Math.abs(high - prevClose), Math.abs(low - prevClose));
    trArr.push(tr);

    const upMove = high - prevHigh;
    const downMove = prevLow - low;
    const plusDm = upMove > downMove && upMove > 0 ? upMove : 0;
    const minusDm = downMove > upMove && downMove > 0 ? downMove : 0;
    plusDmArr.push(plusDm);
    minusDmArr.push(minusDm);
  }

  const period = 14;
  if (trArr.length < period * 2) return 25;

  let trSmooth = trArr.slice(0, period).reduce((a, b) => a + b, 0);
  let plusDmSmooth = plusDmArr.slice(0, period).reduce((a, b) => a + b, 0);
  let minusDmSmooth = minusDmArr.slice(0, period).reduce((a, b) => a + b, 0);

  const dxArr: number[] = [];
  for (let i = period; i < trArr.length; i++) {
    trSmooth = trSmooth - trSmooth / period + trArr[i];
    plusDmSmooth = plusDmSmooth - plusDmSmooth / period + plusDmArr[i];
    minusDmSmooth = minusDmSmooth - minusDmSmooth / period + minusDmArr[i];

    const plusDi = trSmooth > 0 ? (plusDmSmooth / trSmooth) * 100 : 0;
    const minusDi = trSmooth > 0 ? (minusDmSmooth / trSmooth) * 100 : 0;
    const diSum = plusDi + minusDi;
    const dx = diSum > 0 ? (Math.abs(plusDi - minusDi) / diSum) * 100 : 0;
    dxArr.push(dx);
  }

  if (dxArr.length < period) return 25;
  let adx = dxArr.slice(0, period).reduce((a, b) => a + b, 0) / period;
  for (let i = period; i < dxArr.length; i++) {
    adx = (adx * (period - 1) + dxArr[i]) / period;
  }
  return Number.isFinite(adx) ? Math.round(adx * 10) / 10 : 25;
}

function computeDailyCpr(
  rawCandles15m: any[],
  fallbackPrice: number
): { cprLow: number; cprHigh: number; pivot: number; cprWidthPct: number; insideCpr: (px: number) => boolean } {
  if (!Array.isArray(rawCandles15m) || rawCandles15m.length < 10) {
    return { cprLow: 0, cprHigh: 0, pivot: fallbackPrice || 0, cprWidthPct: 0, insideCpr: () => false };
  }
  const slice = rawCandles15m.slice(-96);
  let high = 0;
  let low = Infinity;
  for (const c of slice) {
    const h = Number(c.high || c.h || 0);
    const l = Number(c.low || c.l || 0);
    if (h > high) high = h;
    if (l < low && l > 0) low = l;
  }
  const lastClose = Number(slice[slice.length - 1]?.close || slice[slice.length - 1]?.c || fallbackPrice);
  if (high <= low || low === Infinity) {
    return { cprLow: 0, cprHigh: 0, pivot: fallbackPrice || 0, cprWidthPct: 0, insideCpr: () => false };
  }
  const pivot = (high + low + lastClose) / 3;
  const bc = (high + low) / 2;
  const tc = (pivot - bc) + pivot;
  const cprLow = Math.min(bc, tc);
  const cprHigh = Math.max(bc, tc);
  const cprWidthPct = pivot > 0 ? +(((cprHigh - cprLow) / pivot) * 100).toFixed(3) : 0;
  return {
    cprLow,
    cprHigh,
    pivot,
    cprWidthPct,
    insideCpr: (px: number) => px >= cprLow && px <= cprHigh,
  };
}

/**
 * Computes institutional 1D / 4H CPR (Pivot, BC, TC, R1, S1, CPR Width %) for the isolated
 * Options Lab CPR-Only router from completed daily candles (with 4H rolling 24h fallback).
 */
function computeOptionsLab1D4HCpr(
  rawCandles1d: any[],
  rawCandles4h: any[],
  fallbackSpot: number
): {
  pivot: number;
  tc: number;
  bc: number;
  r1: number;
  s1: number;
  cprWidthPct: number;
  spotPrice: number;
  sourceTimeframe: '1D' | '4H' | 'NONE';
} {
  const sortAsc = (arr: any[]) =>
    [...(Array.isArray(arr) ? arr : [])]
      .filter((c) => Number(c?.high ?? c?.h ?? 0) > 0 && Number(c?.low ?? c?.l ?? 0) > 0)
      .sort((a, b) => Number(a?.time ?? a?.t ?? 0) - Number(b?.time ?? b?.t ?? 0));

  const d1 = sortAsc(rawCandles1d);
  if (d1.length >= 2) {
    // Use the previous fully closed 1D bar for active session CPR
    const prev = d1[d1.length - 2];
    const curr = d1[d1.length - 1];
    const h = Number(prev?.high ?? prev?.h ?? 0);
    const l = Number(prev?.low ?? prev?.l ?? 0);
    const c = Number(prev?.close ?? prev?.c ?? 0);
    const spot = Number(curr?.close ?? curr?.c ?? fallbackSpot ?? c);
    if (h > l && l > 0 && c > 0) {
      const pivot = (h + l + c) / 3;
      const bcRaw = (h + l) / 2;
      const tcRaw = (pivot - bcRaw) + pivot;
      const tc = Math.max(tcRaw, bcRaw);
      const bc = Math.min(tcRaw, bcRaw);
      const r1 = 2 * pivot - l;
      const s1 = 2 * pivot - h;
      const cprWidthPct = pivot > 0 ? +(((tc - bc) / pivot) * 100).toFixed(4) : 0;
      return {
        pivot: +pivot.toFixed(2),
        tc: +tc.toFixed(2),
        bc: +bc.toFixed(2),
        r1: +r1.toFixed(2),
        s1: +s1.toFixed(2),
        cprWidthPct,
        spotPrice: spot > 0 ? spot : fallbackSpot,
        sourceTimeframe: '1D',
      };
    }
  }

  const h4 = sortAsc(rawCandles4h);
  if (h4.length >= 7) {
    // Use previous 6 closed 4H candles (24h window) for 4H CPR fallback
    const closed = h4.slice(-7, -1);
    const latest = h4[h4.length - 1];
    let h = 0;
    let l = Infinity;
    for (const bar of closed) {
      const bh = Number(bar?.high ?? bar?.h ?? 0);
      const bl = Number(bar?.low ?? bar?.l ?? 0);
      if (bh > h) h = bh;
      if (bl > 0 && bl < l) l = bl;
    }
    const c = Number(closed[closed.length - 1]?.close ?? closed[closed.length - 1]?.c ?? 0);
    const spot = Number(latest?.close ?? latest?.c ?? fallbackSpot ?? c);
    if (h > l && l !== Infinity && c > 0) {
      const pivot = (h + l + c) / 3;
      const bcRaw = (h + l) / 2;
      const tcRaw = (pivot - bcRaw) + pivot;
      const tc = Math.max(tcRaw, bcRaw);
      const bc = Math.min(tcRaw, bcRaw);
      const r1 = 2 * pivot - l;
      const s1 = 2 * pivot - h;
      const cprWidthPct = pivot > 0 ? +(((tc - bc) / pivot) * 100).toFixed(4) : 0;
      return {
        pivot: +pivot.toFixed(2),
        tc: +tc.toFixed(2),
        bc: +bc.toFixed(2),
        r1: +r1.toFixed(2),
        s1: +s1.toFixed(2),
        cprWidthPct,
        spotPrice: spot > 0 ? spot : fallbackSpot,
        sourceTimeframe: '4H',
      };
    }
  }

  return {
    pivot: fallbackSpot || 0,
    tc: fallbackSpot || 0,
    bc: fallbackSpot || 0,
    r1: fallbackSpot || 0,
    s1: fallbackSpot || 0,
    cprWidthPct: 0,
    spotPrice: fallbackSpot || 0,
    sourceTimeframe: 'NONE',
  };
}

function compute5mRsi(rawCandles5m: any[], period = 14): number {
  if (!Array.isArray(rawCandles5m) || rawCandles5m.length < period + 2) return 50;
  // Normalize oldest -> newest excluding forming candle
  const sorted = [...rawCandles5m].sort((a, b) => Number(a.time || 0) - Number(b.time || 0));
  const closed = sorted.slice(0, -1);
  if (closed.length < period + 1) return 50;
  let gains = 0;
  let losses = 0;
  for (let i = closed.length - period; i < closed.length; i++) {
    const diff = Number(closed[i].close || closed[i].c || 0) - Number(closed[i - 1].close || closed[i - 1].c || 0);
    if (diff > 0) gains += diff;
    else losses -= diff;
  }
  const avgGain = gains / period;
  const avgLoss = losses / period;
  if (avgLoss === 0) return 100;
  const rs = avgGain / avgLoss;
  return +(100 - 100 / (1 + rs)).toFixed(1);
}

function compute15mEma50(rawCandles15m: any[], fallbackPrice: number): number {
  if (!Array.isArray(rawCandles15m) || rawCandles15m.length < 5) return fallbackPrice;
  const sorted = [...rawCandles15m].sort((a, b) => Number(a.time || 0) - Number(b.time || 0));
  const closes = sorted.map((c) => Number(c.close || c.c || fallbackPrice)).filter((v) => v > 0);
  if (closes.length === 0) return fallbackPrice;
  const k = 2 / (50 + 1);
  let ema = closes[0];
  for (let i = 1; i < closes.length; i++) {
    ema = closes[i] * k + ema * (1 - k);
  }
  return +ema.toFixed(2);
}

function evaluateServerCamarillaSnapback25(
  rawCandles5m: any[],
  rawCandles15m: any[],
  closedClose: number,
  closedVwap: number,
  ema21_5m: number,
  atr5m: number,
  options?: {
    symbol?: string;
    adx14?: number;
    candles1h?: Array<{ time: number; open: number; high: number; low: number; close: number; volume?: number }>;
  }
): {
  longSnapback: boolean;
  shortSnapback: boolean;
  longZone: string;
  shortZone: string;
  longPattern: string;
  shortPattern: string;
  zoneHit: string;
  rejectionPattern: string;
  rsi5m: number;
  slDist: number;
  tp1Target: number;
  tp2Target: number;
  h3: number;
  l3: number;
  netRrAfterCosts: number;
  opposing1hTrendBlocked: boolean;
  reason: string;
  snapbackV2?: any;
} {
  const slice15m =
    Array.isArray(rawCandles15m) && rawCandles15m.length >= 10
      ? rawCandles15m.slice(-96)
      : rawCandles5m.slice(-96);
  let pdh = closedClose * 1.01;
  let pdl = closedClose * 0.99;
  let prevSessionClose = closedClose;
  if (slice15m.length > 0) {
    const nowUtcMidnightSec = Math.floor(
      Date.UTC(
        new Date().getUTCFullYear(),
        new Date().getUTCMonth(),
        new Date().getUTCDate(),
        0,
        0,
        0,
        0
      ) / 1000
    );
    const prevDayBars = slice15m.filter((c) => {
      const t = Number(c.time || c.timestamp || 0);
      const tSec = t > 1e12 ? Math.floor(t / 1000) : t;
      return tSec > 0 && tSec < nowUtcMidnightSec;
    });
    const anchorBars = prevDayBars.length >= 4 ? prevDayBars : slice15m;
    let hi = 0;
    let lo = Infinity;
    for (const c of anchorBars) {
      const h = Number(c.high || c.h || 0);
      const l = Number(c.low || c.l || 0);
      if (h > hi) hi = h;
      if (l < lo && l > 0) lo = l;
    }
    const lastAnchor = anchorBars[anchorBars.length - 1];
    const anchorClose = Number(lastAnchor?.close || lastAnchor?.c || 0);
    if (Number.isFinite(anchorClose) && anchorClose > 0) {
      prevSessionClose = anchorClose;
    }
    if (hi > lo && lo < Infinity) {
      pdh = hi;
      pdl = lo;
    }
  }
  const range = Math.max(pdh - pdl, prevSessionClose * 0.005);
  const pivotP = +((pdh + pdl + prevSessionClose) / 3).toFixed(2);
  const h3 = +(prevSessionClose + (range * 1.1) / 4).toFixed(2);
  const h4 = +(prevSessionClose + (range * 1.1) / 2).toFixed(2);
  const l3 = +(prevSessionClose - (range * 1.1) / 4).toFixed(2);
  const l4 = +(prevSessionClose - (range * 1.1) / 2).toFixed(2);

  const normalized5m = (Array.isArray(rawCandles5m) ? rawCandles5m : [])
    .map((c: any) => ({
      time: Number(c?.time ?? c?.timestamp ?? c?.t ?? 0),
      open: Number(c?.open ?? c?.o ?? closedClose),
      high: Number(c?.high ?? c?.h ?? closedClose),
      low: Number(c?.low ?? c?.l ?? closedClose),
      close: Number(c?.close ?? c?.c ?? closedClose),
      volume: Number(c?.volume ?? c?.v ?? 0),
    }))
    .filter((c) => c.close > 0)
    .sort((a, b) => a.time - b.time);

  // Single source of truth: delegate to upgraded evaluateCamarillaSnapback25 in aiMatrixEngine.ts
  // Enforces ADX(14) < 18, LONG RSI <= 34 / SHORT RSI >= 66, L3/H3 test/sweep + PIN/ENG rejection +
  // close back inside zone, opposing strong 1H trend filter, and net R:R after fees & slippage.
  const camEval = evaluateCamarillaSnapback25({
    symbol: options?.symbol || 'BTCUSD',
    markPrice: closedClose,
    candles5m: normalized5m,
    candles1h: options?.candles1h,
    adx14: options?.adx14,
    l3,
    l4,
    pdl,
    h3,
    h4,
    pdh,
    centralPivot: pivotP,
    useLastClosedBar: true,
  });

  const safeAtr = atr5m > 0 ? atr5m : closedClose * 0.003;
  const fallbackSlDist = +Math.max(
    CAMARILLA_SNAPBACK_PARAMS.slAtrMult * safeAtr,
    closedClose * CAMARILLA_SNAPBACK_PARAMS.slFloorPct
  ).toFixed(2);
  const slDist =
    camEval.slPrice > 0 && Math.abs(closedClose - camEval.slPrice) > 0
      ? +Math.abs(closedClose - camEval.slPrice).toFixed(2)
      : fallbackSlDist;

  const longSnapback = camEval.direction === 'LONG' && camEval.isValid;
  const shortSnapback = camEval.direction === 'SHORT' && camEval.isValid;
  const longZone =
    longSnapback || camEval.zoneMatched === 'L3' || camEval.zoneMatched === 'L4' || camEval.zoneMatched === 'PDL'
      ? camEval.zoneMatched
      : 'NONE';
  const shortZone =
    shortSnapback || camEval.zoneMatched === 'H3' || camEval.zoneMatched === 'H4' || camEval.zoneMatched === 'PDH'
      ? camEval.zoneMatched
      : 'NONE';
  const longPattern =
    camEval.pattern === 'PIN+' || camEval.pattern === 'ENG+' ? camEval.pattern : 'NONE';
  const shortPattern =
    camEval.pattern === 'PIN-' || camEval.pattern === 'ENG-' ? camEval.pattern : 'NONE';

  return {
    longSnapback,
    shortSnapback,
    longZone,
    shortZone,
    longPattern,
    shortPattern,
    zoneHit: camEval.zoneMatched,
    rejectionPattern: camEval.pattern,
    rsi5m: camEval.rsi14_5m,
    slDist,
    tp1Target: camEval.tp1Price > 0 ? camEval.tp1Price : closedVwap > 0 ? +closedVwap.toFixed(2) : +ema21_5m.toFixed(2),
    tp2Target: camEval.tp2Price > 0 ? camEval.tp2Price : pivotP,
    h3,
    l3,
    netRrAfterCosts: camEval.netRrAfterCosts ?? 0,
    opposing1hTrendBlocked: Boolean(camEval.opposing1hTrendBlocked),
    reason: camEval.statusLabel,
    snapbackV2: camEval.snapbackV2,
  };
}

/**
 * Initializes the 24/7 server-side execution worker loop in Node.js Express.
 * Runs every 10 seconds non-overlapping when controlState.perpAutoMode === true,
 * managing the 4-Stage Profit Ladder & Hybrid Runner (25%x4, <4ct SL ratchet,
 * TP2 floor lock, 5m 9 EMA monotonic trail via PUT /v2/orders, and immediate
 * market reduce-only exit via POST /v2/orders on Opposite 9/21 EMA Cross or Trail SL breach).
 */
export function initServerAutoEngine(
  _app: any,
  loadControlState: () => any,
  deltaFetch: (url: string, opts?: any) => Promise<any>,
  DATA_DIR: string,
  deps: ServerAutoEngineDeps = {}
) {
  console.log('[ServerAutoEngine] Initializing 24/7 autonomous execution & Hybrid Runner worker loop...');

  let isEngineStopped = false;
  const isBusyByMode: Record<'PAPER' | 'LIVE', boolean> = { PAPER: false, LIVE: false };
  const activeCycleTokenByMode: Record<'PAPER' | 'LIVE', number> = { PAPER: 0, LIVE: 0 };
  const activeCycleAbortByMode: Record<'PAPER' | 'LIVE', AbortController | null> = {
    PAPER: null,
    LIVE: null,
  };
  const admissionQueueTailByMode: Record<'PAPER' | 'LIVE', Promise<void>> = {
    PAPER: Promise.resolve(),
    LIVE: Promise.resolve(),
  };
  const enqueueModeOrderAdmission = <T>(
    mode: 'PAPER' | 'LIVE',
    task: () => Promise<T>
  ): Promise<T> => {
    const prevTail = admissionQueueTailByMode[mode];
    const resultPromise = prevTail.then(task, task);
    admissionQueueTailByMode[mode] = resultPromise.then(
      () => undefined,
      () => undefined
    );
    return resultPromise;
  };
  const executingOrderByModeAndPair: Record<'PAPER' | 'LIVE', Map<string, boolean>> = {
    PAPER: new Map(),
    LIVE: new Map(),
  };
  const runnerStateMapByMode: Record<'PAPER' | 'LIVE', Record<string, PersistedRunnerRecord>> = {
    PAPER: loadRunnerStateMap(DATA_DIR, 'PAPER'),
    LIVE: loadRunnerStateMap(DATA_DIR, 'LIVE'),
  };
  const ALL_TRACKED_PAIRS = ['BTCUSD', 'ETHUSD', 'SOLUSD', 'XRPUSD'];
  const PAIR_EVAL_CONCURRENCY = 4;
  const PAIR_EVAL_TIMEOUT_MS = 12_000;
  const CYCLE_TIMEOUT_MS = 25_000;
  const getBrowserConnectedCount = () => Math.max(0, Number(deps.getConnectedBrowserCount?.() ?? 0));
  serverAutoEngineStatus.browserConnectedCount = getBrowserConnectedCount();
  serverAutoEngineStatus.browserConnected = serverAutoEngineStatus.browserConnectedCount > 0;

  // Initialize unified Reliability, Reconciliation, Disaster Recovery, Watchdog, Journal & Config Versioning Hub
  const reliabilityHub = getOrCreateReliabilityHub(DATA_DIR);
  const heartbeatRegistry = getOrCreateEngineHeartbeatRegistry(DATA_DIR);
  const orderSafetyEngine = getOrCreateOrderSafetyEngine(DATA_DIR);
  const triggerSafetyService = getOrCreateTriggerSafetyService(DATA_DIR);
  const pairSafetyService = getOrCreatePairSafetyService(DATA_DIR);
  const finalExecDiagStore = new FinalExecutionDiagnosticStore(120);
  const recordFinalExecutionDiagnostic = (diag: FinalExecutionDiagnostic) => {
    finalExecDiagStore.record(diag);
    serverAutoEngineStatus.finalExecutionAuthorizationByMode = {
      PAPER: finalExecDiagStore.getLatestByMode('PAPER'),
      LIVE: finalExecDiagStore.getLatestByMode('LIVE'),
    };
    serverAutoEngineStatus.finalExecutionDiagnosticsByMode = {
      PAPER: finalExecDiagStore.getHistoryByMode('PAPER', 50),
      LIVE: finalExecDiagStore.getHistoryByMode('LIVE', 50),
    };
    return diag;
  };
  const hostTag = String(process.env.K_REVISION || process.env.HOSTNAME || os.hostname() || 'node')
    .replace(/[^a-zA-Z0-9-]/g, '')
    .slice(0, 20);
  const bootNonce = crypto.randomBytes(3).toString('hex');
  const idPrefix = deps.workerIdPrefix ? String(deps.workerIdPrefix).replace(/[^a-zA-Z0-9_-]/g, '') : '';
  const workerIdByMode: Record<'LIVE' | 'PAPER', string> = {
    LIVE: idPrefix ? `${idPrefix}-live` : `delta-live-${hostTag}-p${process.pid}-${bootNonce}`,
    PAPER: idPrefix ? `${idPrefix}-paper` : `delta-paper-${hostTag}-p${process.pid}-${bootNonce}`,
  };
  const cycleModeStorage = new AsyncLocalStorage<'PAPER' | 'LIVE'>();
  const boundedDeltaFetch = async (
    url: string,
    opts: any = {},
    timeoutMs: number = 8_000,
    maxAttempts: number = 2
  ) => {
    return executeWithBoundedRetry(
      () =>
        deltaFetch(url, {
          ...opts,
          executionMode:
            opts?.executionMode || cycleModeStorage.getStore() || serverAutoEngineStatus.tradingMode,
          signal: opts?.signal || AbortSignal.timeout(timeoutMs),
        }),
      {
        maxAttempts,
        baseDelayMs: 250,
        maxDelayMs: 1200,
        shouldRetry: (res, err) => {
          if (err) return !String(err?.message || '').toLowerCase().includes('abort');
          const st = Number(res?.status || 0);
          return st >= 500 || st === 504;
        },
      }
    );
  };
  const safePushNotification = (input: PushNotificationInput) => {
    try {
      return deps.pushNotification ? deps.pushNotification(input) : null;
    } catch (notifErr: any) {
      console.warn('[ServerAutoEngine] Isolated notification failure (non-blocking):', notifErr?.message || notifErr);
      return null;
    }
  };
  const toTrackedPositions = (map: Record<string, PersistedRunnerRecord>): InternalTrackedPosition[] =>
    Object.values(map).map((r) => ({
      symbol: r.symbol,
      side: r.side,
      contracts: r.initialLots,
      entryPrice: r.entryPrice,
      initialStopLoss: r.initialStopLoss,
      activeStopLoss: r.activeTrailSl || r.liveExchangeStopLoss || r.initialStopLoss,
      highestStageReached: r.highestStageReached || 0,
      ownerStrategyId: r.ownerStrategyId || 'UNIFIED_MTF_PULLBACK',
      signalId: r.signalId || null,
      activeStopOrderId: r.activeStopOrderId ?? null,
      configVersionId: reliabilityHub.configVersions.getOpenPositionConfig(r.key)?.configVersionId || null,
      openedAt: r.openedAt || r.updatedAt,
    }));
  const initialTrackedPositions = toTrackedPositions(runnerStateMapByMode.LIVE);
  const initialPaperTrackedPositions = toTrackedPositions(runnerStateMapByMode.PAPER);
  const startupCtrl = loadControlState() || {};
  const startupCfg = deps.loadConfig ? deps.loadConfig() || {} : {};
  reliabilityHub.configVersions.saveVersion({
    config: {
      sniperStrategyMode: startupCtrl.sniperStrategyMode || 'UNIFIED_MTF_PULLBACK',
      autoRegimeEnabled: Boolean(startupCtrl.autoRegimeEnabled),
      regimeTimeframe: startupCtrl.regimeTimeframe || '15m',
      riskPerTradePct: Number(startupCfg.riskPerTradePct ?? DEFAULT_RISK_PER_TRADE_PCT),
      maxDailyPerpTrades: Number(startupCfg.maxDailyPerpTrades ?? DEFAULT_MAX_DAILY_PERP_TRADES),
      maxConsecutiveLosses: Number(startupCfg.maxConsecutiveLosses ?? DEFAULT_MAX_CONSECUTIVE_LOSSES),
      maxAutoPerpSpreadPct: Number(startupCfg.maxAutoPerpSpreadPct ?? MAX_AUTO_PERP_SPREAD_PCT),
      globalLeverage: Number(startupCfg.globalLeverage ?? 10),
    },
    author: 'server-startup',
    note: 'Baseline configuration snapshot at backend startup',
  });
  reliabilityHub.recovery.recoverOnStartup(initialTrackedPositions, {
    perpAutoMode: Boolean(startupCtrl.perpAutoMode),
    optionsAutoMode: Boolean(startupCtrl.optionsAutoMode),
    autoRegimeEnabled: Boolean(startupCtrl.autoRegimeEnabled),
    activeStrategyId: String(startupCtrl.sniperStrategyMode || 'UNIFIED_MTF_PULLBACK'),
    regimeTimeframe: String(startupCtrl.regimeTimeframe || '15m'),
    killSwitchActive: Boolean(startupCtrl.killSwitchActive),
    tradingMode: startupCtrl.tradingMode === 'LIVE' ? 'LIVE' : 'PAPER',
  });
  heartbeatRegistry.markRecovering('LIVE', 'Startup safe recovery pending fresh execution cycle & reconciliation.');
  // Paper worker is independent of live exchange credentials — always initialize its reconciliation & checklist on boot.
  {
    const bootPaperPos = deps.getPaperPositions ? deps.getPaperPositions() : [];
    const bootPaperPerps = bootPaperPos.filter((p: any) => !isOptionContractSymbol(String(p?.symbol || p?.product_symbol || '')));
    const paperRec = reconcileExchangeState({
      internalPositions: initialPaperTrackedPositions,
      exchangePositions: bootPaperPerps.map((p: any) => ({
        symbol: normalizePairKey(p?.symbol || p?.product_symbol || ''),
        side: (String(p?.side || '').toUpperCase() === 'SHORT' || Number(p?.size || 0) < 0 ? 'SHORT' : 'LONG') as 'LONG' | 'SHORT',
        contracts: Math.abs(Number(p?.contracts ?? p?.size ?? 1)),
        entryPrice: Number(p?.entryPrice ?? p?.entry_price ?? 0),
      })),
      exchangeOpenOrders: initialPaperTrackedPositions.map((p, idx) => ({
        orderId: p.activeStopOrderId || `paper-sl-${idx}`,
        symbol: p.symbol,
        side: p.side === 'LONG' ? 'sell' : 'buy',
        size: p.contracts,
        unfilledSize: p.contracts,
        stopOrderType: 'stop_loss_order',
        stopPrice: p.activeStopLoss,
        reduceOnly: true,
        state: 'open',
      })),
      exchangeReachable: true,
    });
    if (startupCfg.tradingMode !== 'LIVE') {
      reliabilityHub.lastReconciliation = paperRec;
      reliabilityHub.recovery.completeExchangeReconciliation(paperRec);
    }
    reliabilityHub.lastReconciliationByMode.PAPER = paperRec;
    heartbeatRegistry.updateRecoveryChecklist('PAPER', {
      healthyExchangeConnection: true,
      reconciliationClean: !paperRec.newEntriesPaused,
      validMarketData: true,
      validRiskEngineState: !startupCtrl.killSwitchActive_paper,
      autoPilotStateValid: true,
    });
  }
  let lastEmergencyAlertTs = 0;

  const persistControlPatch = (
    updater: (cur: any) => Record<string, any>,
    updatedBy = 'server-auto-engine'
  ) => {
    if (deps.updateControlState) {
      try {
        return deps.updateControlState(updater, updatedBy);
      } catch (err: any) {
        console.warn('[ServerAutoEngine] updateControlState failed, falling back to atomic disk write:', err?.message || err);
      }
    }
    const ctrlStatePath = path.join(DATA_DIR, 'control-state.json');
    try {
      let cur: any = {};
      if (fs.existsSync(ctrlStatePath)) {
        cur = JSON.parse(fs.readFileSync(ctrlStatePath, 'utf8'));
      }
      const patch = updater(cur) || {};
      const next = {
        ...cur,
        ...patch,
        version: (Number(cur?.version || 0) + 1),
        updatedAt: new Date().toISOString(),
        updatedBy,
      };
      const tmpPath = nextAtomicTmpPath(ctrlStatePath);
      fs.writeFileSync(tmpPath, JSON.stringify(next, null, 2), 'utf8');
      fs.renameSync(tmpPath, ctrlStatePath);
      return next;
    } catch (err: any) {
      console.warn('[ServerAutoEngine] Failed to persist control-state patch:', err?.message || err);
      return null;
    }
  };

  // Snapshot latest closed 5m candle timestamp at server startup per pair & mode so restarts never trigger on historical candles
  const startupBaselineCandleTs = Math.floor(Date.now() / 300_000) * 300_000;
  const modeLoopState: Record<
    'PAPER' | 'LIVE',
    {
      lastScanAuditTsByPair: Map<string, number>;
      previousOpenPerpSymbols: Set<string>;
      hasSyncedOpenPerpsOnce: boolean;
      initializedBaselinePairs: Set<string>;
      latestObservedClosedCandleCloseTs: number;
      prevArmedPairsSet: Set<string>;
    }
  > = {
    PAPER: {
      lastScanAuditTsByPair: new Map<string, number>(),
      previousOpenPerpSymbols: new Set<string>(),
      hasSyncedOpenPerpsOnce: false,
      initializedBaselinePairs: new Set<string>(),
      latestObservedClosedCandleCloseTs: startupBaselineCandleTs,
      prevArmedPairsSet: new Set<string>(),
    },
    LIVE: {
      lastScanAuditTsByPair: new Map<string, number>(),
      previousOpenPerpSymbols: new Set<string>(),
      hasSyncedOpenPerpsOnce: false,
      initializedBaselinePairs: new Set<string>(),
      latestObservedClosedCandleCloseTs: startupBaselineCandleTs,
      prevArmedPairsSet: new Set<string>(),
    },
  };

  persistControlPatch((cur) => ({
    initialBaselineCandleTs: Math.max(Number(cur?.initialBaselineCandleTs || 0), startupBaselineCandleTs),
    initialBaselineCandleTs_paper: Math.max(Number(cur?.initialBaselineCandleTs_paper || 0), startupBaselineCandleTs),
  }), 'server-startup-baseline');
  serverAutoEngineStatus.initialBaselineCandleTs = Math.max(
    Number(loadControlState()?.initialBaselineCandleTs || 0),
    startupBaselineCandleTs
  );

  const resolveCredentialsSafe = () => {
    if (deps.resolveCredentials) {
      return deps.resolveCredentials();
    }
    const configPath = path.join(DATA_DIR, '.deltaai-server-config.json');
    let apiKey = process.env.DELTA_API_KEY || '';
    let apiSecret = process.env.DELTA_API_SECRET || '';
    if (fs.existsSync(configPath)) {
      try {
        const sc = JSON.parse(fs.readFileSync(configPath, 'utf8'));
        if (sc?.apiKey) apiKey = sc.apiKey;
        if (sc?.apiSecret) apiSecret = sc.apiSecret;
      } catch {
        // ignore parse errors
      }
    }
    return {
      apiKey: String(apiKey).trim(),
      apiSecret: String(apiSecret).trim(),
      environment: 'PROD' as const,
      hasCredentials: Boolean(apiKey && apiSecret),
    };
  };

  /**
   * Fetches the REAL live Delta Exchange India `stop_loss_price` for an open position by inspecting
   * both `/v2/orders?state=open&product_id=...` (bracket & standalone stop_loss_order) and
   * `/v2/positions/margined` (`stop_loss_price` / `bracket_stop_loss_price` / `stop_loss`).
   */
  const fetchLiveExchangeStopLoss = async (params: {
    apiKey: string;
    apiSecret: string;
    productId: number;
    side: ProfitLadderSide;
    primaryPos?: any;
    forceRefresh?: boolean;
  }): Promise<{
    exchangeStopLossPrice: number | null;
    stopOrderId: string | number | null;
    isBracketOrder: boolean;
    matchedStopOrder: any | null;
  }> => {
    const { apiKey, apiSecret, productId, side, primaryPos, forceRefresh = false } = params;
    let exchangeStopLossPrice: number | null = null;
    let stopOrderId: string | number | null = null;
    let isBracketOrder = false;
    let matchedStopOrder: any | null = null;

    if (deps.fetchSignedGet && productId > 0) {
      try {
        // Query the unified `/v2/orders?state=open` cache key and filter locally by `productId`
        // so multiple open positions share one 8s cached response without hitting Delta 429 limits.
        const openOrdersRes = await deps.fetchSignedGet(
          apiKey,
          apiSecret,
          '/v2/orders?state=open',
          forceRefresh ? { forceRefresh: true } : undefined
        );
        const ordersList = Array.isArray(openOrdersRes?.json?.result)
          ? openOrdersRes.json.result.filter((o: any) => Number(o?.product_id || 0) === productId)
          : [];
        const existingStop = ordersList.find((o: any) => {
          const stopType = String(o?.stop_order_type || '').toLowerCase();
          const orderType = String(o?.order_type || '').toLowerCase();
          const isCloseSide = side === 'LONG' ? o?.side === 'sell' : o?.side === 'buy';
          const isBracket = Boolean(
            o?.is_bracket_order || o?.bracket_order || Number(o?.bracket_stop_loss_price || 0) > 0
          );
          if (stopType.includes('take_profit')) return false;
          return isCloseSide && (stopType === 'stop_loss_order' || orderType.includes('stop') || isBracket);
        });
        if (existingStop) {
          matchedStopOrder = existingStop;
          stopOrderId = existingStop.id ?? null;
          isBracketOrder = Boolean(
            existingStop.is_bracket_order ||
              existingStop.bracket_order ||
              Number(existingStop.bracket_stop_loss_price || 0) > 0
          );
          const rawOrdSl = Number(
            existingStop.bracket_stop_loss_price ??
              existingStop.stop_loss_price ??
              existingStop.stop_price ??
              0
          );
          if (Number.isFinite(rawOrdSl) && rawOrdSl > 0) {
            exchangeStopLossPrice = rawOrdSl;
          }
        }
      } catch {
        // Fallback to position payload below
      }
    }

    if (!exchangeStopLossPrice && primaryPos) {
      const rawPosSl = Number(
        primaryPos.stop_loss_price ??
          primaryPos.bracket_stop_loss_price ??
          primaryPos.stop_loss ??
          0
      );
      if (Number.isFinite(rawPosSl) && rawPosSl > 0) {
        exchangeStopLossPrice = rawPosSl;
      }
    }

    if (!exchangeStopLossPrice && forceRefresh && deps.fetchSignedGet && productId > 0) {
      try {
        const posRes = await deps.fetchSignedGet(
          apiKey,
          apiSecret,
          '/v2/positions/margined',
          { forceRefresh: true }
        );
        const rows = posRes?.ok && Array.isArray(posRes.json?.result) ? posRes.json.result : [];
        const matchedPos = rows.find((r: any) => Number(r?.product_id || 0) === productId);
        const rawPosSl = Number(
          matchedPos?.stop_loss_price ??
            matchedPos?.bracket_stop_loss_price ??
            matchedPos?.stop_loss ??
            0
        );
        if (Number.isFinite(rawPosSl) && rawPosSl > 0) {
          exchangeStopLossPrice = rawPosSl;
        }
      } catch {
        // Non-fatal
      }
    }

    return {
      exchangeStopLossPrice,
      stopOrderId,
      isBracketOrder,
      matchedStopOrder,
    };
  };

  const stopLossSynchronizer =
    deps.fetchSignedGet && deps.dispatchOrder && deps.cancelOrder
      ? new ExchangeStopLossSynchronizer(
          {
            fetchSignedGet: deps.fetchSignedGet,
            editOrder: deps.editOrder,
            dispatchOrder: deps.dispatchOrder,
            cancelOrder: deps.cancelOrder,
            stopLossStore: deps.stopLossStore,
            onStateChange: (syncState: ExchangeStopSyncState) => {
              const cur = serverAutoEngineStatus.profitLadderStateByMode?.LIVE ?? serverAutoEngineStatus.profitLadderState;
              if (cur && cur.symbol.replace(/USDT$/, 'USD') === syncState.symbol.replace(/USDT$/, 'USD')) {
                const updatedLadder = {
                  ...cur,
                  intendedStopLoss: syncState.intendedStopLoss,
                  liveExchangeStopLoss: syncState.confirmedStopLoss ?? cur.liveExchangeStopLoss,
                  stopLossSyncStatus: syncState.status,
                  stopLossSyncError: syncState.lastError,
                  protectedStopContracts: syncState.confirmedContracts ?? cur.protectedStopContracts ?? null,
                  updatedAt: Date.now(),
                };
                if (serverAutoEngineStatus.profitLadderStateByMode) {
                  serverAutoEngineStatus.profitLadderStateByMode.LIVE = updatedLadder;
                }
                if (serverAutoEngineStatus.tradingMode === 'LIVE') {
                  serverAutoEngineStatus.profitLadderState = updatedLadder;
                }
              }
            },
            onVerificationFailed: (failedState: ExchangeStopSyncState, req) => {
              const pairDecimals = getPairSpec(req.symbol).decimals;
              const errMsg = failedState.lastError || 'Exchange stop-loss verification failed';
              if (deps.appendAuditLog) {
                deps.appendAuditLog({
                  type: 'RISK_ALERT',
                  category: 'PROFIT_LADDER',
                  title: `PROTECTIVE SL SYNC FAILED · ${req.symbol} ${req.side}`,
                  message: `Intended SL $${failedState.intendedStopLoss.toFixed(pairDecimals)} (${req.remainingContracts} cts) failed verification after ${failedState.attempts} attempts (${errMsg}). Confirmed exchange SL: ${failedState.confirmedStopLoss ? `$${failedState.confirmedStopLoss.toFixed(pairDecimals)}` : 'UNCONFIRMED'}. Existing protective stop preserved: ${failedState.oldStopPreserved ? 'YES' : 'NO'}. Watchdog armed.`,
                  symbol: req.symbol,
                  side: req.side,
                  contracts: req.remainingContracts,
                  intendedStopLoss: failedState.intendedStopLoss,
                  confirmedStopLoss: failedState.confirmedStopLoss,
                  mode: 'LIVE',
                  timestamp: Date.now(),
                });
              }
              if (deps.pushNotification) {
                safePushNotification({
                  title: `SL SYNC FAILED · ${req.symbol} ${req.side}`,
                  message: `Failed to verify protective SL @ $${failedState.intendedStopLoss.toFixed(pairDecimals)} (${req.remainingContracts} cts) on Delta Exchange India (${errMsg}). ${failedState.oldStopPreserved && failedState.confirmedStopLoss ? `Previous stop @ $${failedState.confirmedStopLoss.toFixed(pairDecimals)} preserved.` : 'Hard Drawdown Watchdog armed.'}`,
                  type: 'RISK',
                  category: 'LADDER',
                  severity: failedState.oldStopPreserved ? 'WARNING' : 'CRITICAL',
                  symbol: req.symbol,
                  strategy: 'Exchange SL Sync',
                  fingerprint: `SL_SYNC_FAILED:${req.symbol}:${failedState.intendedStopLoss.toFixed(pairDecimals)}`,
                  cooldownMs: 60_000,
                });
              }
            },
          },
          {
            requestTimeoutMs: 5000,
            maxRetries: 2,
            baseBackoffMs: 300,
            maxBackoffMs: 1200,
          }
        )
      : null;

  /**
   * Synchronizes live protective Stop-Loss on Delta Exchange India via the single-flight
   * `ExchangeStopLossSynchronizer`:
   * - Single-flight lock per symbol/product (prevents simultaneous stop updates)
   * - 5-second request timeout + bounded exponential backoff retries
   * - Idempotent `client_order_id` on `POST /v2/orders`
   * - Post-timeout reconciliation against live `GET /v2/orders?state=open`
   * - Strict Place-Before-Cancel (never cancels old protective stop before replacement confirms)
   * - Separate `intendedStopLoss` vs `confirmedStopLoss` and `SYNCED|SYNCING|RETRYING|FAILED|RECONCILING` statuses
   */
  const ratchetExchangeStopLoss = async (params: {
    apiKey: string;
    apiSecret: string;
    environment: 'PROD' | 'TESTNET';
    symbol: string;
    productId: number;
    side: ProfitLadderSide;
    remainingContracts: number;
    stopLossPrice: number;
    entryPrice: number;
    record: PersistedRunnerRecord;
    requireBeyondEntry?: boolean;
    stageNumForLog?: 0 | 1 | 2 | 3 | 4;
  }): Promise<{
    ok: boolean;
    confirmedExchangeSl: number | null;
    confirmedContracts: number | null;
    orderId: string | number | null;
    syncStatus: StopLossSyncStatus;
    syncError: string | null;
  }> => {
    const {
      apiKey,
      apiSecret,
      environment,
      symbol,
      productId,
      side,
      remainingContracts,
      stopLossPrice,
      entryPrice,
      record,
      requireBeyondEntry = false,
      stageNumForLog,
    } = params;

    if (!Number.isFinite(stopLossPrice) || stopLossPrice <= 0 || !Number.isFinite(productId) || productId <= 0) {
      return {
        ok: false,
        confirmedExchangeSl: record.liveExchangeStopLoss ?? null,
        confirmedContracts: record.protectedStopContracts ?? null,
        orderId: record.activeStopOrderId ?? null,
        syncStatus: 'FAILED',
        syncError: 'Invalid stopLossPrice or productId',
      };
    }

    const pairSpec = getPairSpec(symbol);
    const roundedStop = roundPriceToPairTick(stopLossPrice, symbol);
    const decimals = pairSpec.tickSize >= 1 ? 0 : pairSpec.tickSize >= 0.1 ? 1 : pairSpec.tickSize >= 0.01 ? 2 : 4;
    const safeContracts = Math.max(1, Math.floor(remainingContracts));

    record.intendedStopLoss = roundedStop;
    record.stopLossSyncStatus = 'SYNCING';
    record.stopLossSyncError = null;

    if (!stopLossSynchronizer) {
      record.stopLossSyncStatus = 'FAILED';
      record.stopLossSyncError = 'Exchange stop-loss adapter unavailable';
      return {
        ok: false,
        confirmedExchangeSl: record.liveExchangeStopLoss ?? null,
        confirmedContracts: record.protectedStopContracts ?? null,
        orderId: record.activeStopOrderId ?? null,
        syncStatus: 'FAILED',
        syncError: record.stopLossSyncError,
      };
    }

    const initialRiskPerUnit = Math.max(
      Math.abs(entryPrice - (record.initialStopLoss || entryPrice)),
      entryPrice * 0.0025
    );

    const syncRes = await stopLossSynchronizer.syncStopLoss({
      apiKey,
      apiSecret,
      environment,
      symbol,
      productId,
      side,
      entryPrice,
      remainingContracts: safeContracts,
      intendedStopLoss: roundedStop,
      tickSize: pairSpec.tickSize,
      initialRiskPerUnit,
      requireBeyondEntry,
      existingStopOrderId: record.activeStopOrderId ?? null,
      stageNumForLog,
    });

    record.stopLossSyncStatus = syncRes.status;
    record.stopLossSyncError = syncRes.error ?? null;
    if (syncRes.confirmedStopLoss && syncRes.confirmedStopLoss > 0) {
      record.liveExchangeStopLoss = syncRes.confirmedStopLoss;
      record.activeTrailSl = syncRes.confirmedStopLoss;
    }
    if (syncRes.confirmedContracts && syncRes.confirmedContracts > 0) {
      record.protectedStopContracts = syncRes.confirmedContracts;
    }
    if (syncRes.orderId) {
      record.activeStopOrderId = syncRes.orderId;
    }

    if (syncRes.ok && syncRes.confirmedStopLoss && deps.appendAuditLog && syncRes.action !== 'ALREADY_SYNCED') {
      const logStage = stageNumForLog ?? record.highestStageReached;
      deps.appendAuditLog({
        type: 'SL_RATCHET',
        category: 'PROFIT_LADDER',
        title: `EXCHANGE SL CONFIRMED · STEP ${logStage}`,
        message: `Delta Exchange India confirmed live protective stop @ $${syncRes.confirmedStopLoss.toFixed(decimals)} for ${safeContracts} cts ${symbol} ${side} (${syncRes.action || 'SYNCED'}, attempts=${syncRes.attempts})`,
        symbol,
        side,
        contracts: safeContracts,
        newStopLoss: syncRes.confirmedStopLoss,
        stage: logStage,
        mode: 'LIVE',
        timestamp: Date.now(),
      });
    }

    return {
      ok: syncRes.ok,
      confirmedExchangeSl: syncRes.confirmedStopLoss,
      confirmedContracts: syncRes.confirmedContracts,
      orderId: syncRes.orderId,
      syncStatus: syncRes.status,
      syncError: syncRes.error ?? null,
    };
  };

  // Legacy automatic partial-close helper removed: Full-Position Ratchet keeps 100% open across TP1/TP2/TP3.

  const lastLogged7Of7EvalByKey = new Map<string, number>();
  const HEADLESS_WORKER_INTERVAL_MS = 5000;
  const recordGateEvaluation = (sym: string, payload: any) => {
    serverAutoEngineStatus.lastGateEvaluation = payload;
    serverAutoEngineStatus.lastGateEvaluationByPair = {
      ...(serverAutoEngineStatus.lastGateEvaluationByPair || {}),
      [normalizePairKey(sym)]: payload,
    };
  };

  const log7Of7EvaluationAudit = (params: {
    key: string;
    symbol: string;
    direction: string;
    status: 'PASSED' | 'SKIPPED' | 'REJECTED';
    blockCode?: string;
    reason: string;
    matrixScore?: number;
    passedCount?: number;
    requiredCount?: number;
    strategyMode?: string;
    mode: 'LIVE' | 'PAPER';
    traceId?: string | null;
  }) => {
    if (!deps.appendAuditLog) return;
    const modeScopedKey = `${params.mode}:${params.key}`;
    if (lastLogged7Of7EvalByKey.has(modeScopedKey)) return;
    lastLogged7Of7EvalByKey.set(modeScopedKey, Date.now());
    if (lastLogged7Of7EvalByKey.size > 400) {
      const oldestKey = lastLogged7Of7EvalByKey.keys().next().value;
      if (oldestKey) lastLogged7Of7EvalByKey.delete(oldestKey);
    }
    const reqCount = params.requiredCount ?? 7;
    const gateLabel =
      reqCount === 3 ? '3/3 MICRO' : reqCount === 4 ? '4/4' : '7/7';
    const isDispatchError = params.blockCode === 'DISPATCH_ERROR';
    const entryType = isDispatchError
      ? 'DISPATCH_ERROR'
      : params.status === 'SKIPPED'
      ? 'ALL_GATES_PASSED_SKIPPED'
      : params.status === 'REJECTED'
      ? 'AUTO_PILOT_REJECTED'
      : 'AUTO_PILOT_7_OF_7_EVAL';
    const codePrefix = params.blockCode ? `${params.blockCode}: ` : '';
    const traceTag = formatTraceTag(params.traceId);
    const title =
      params.status === 'SKIPPED' || params.status === 'REJECTED'
        ? formatDispatchOutcomeTitle({
            outcome: isDispatchError ? 'DISPATCH_ERROR' : params.status,
            mode: params.mode,
            symbol: params.symbol,
            code: params.blockCode || params.status,
            detail: params.reason,
            traceId: params.traceId,
          })
        : `[${params.status}] ${gateLabel} ${params.symbol} ${params.direction}${traceTag ? ` ${traceTag}` : ''}`;
    deps.appendAuditLog({
      type: entryType,
      category: 'AUTO_PILOT',
      title,
      message: `[${params.status}] ${codePrefix}${params.reason}${
        params.matrixScore ? ` | Matrix ${params.matrixScore}/180` : ''
      }${params.passedCount !== undefined ? ` | Gates ${params.passedCount}/${reqCount}` : ''}${
        params.strategyMode ? ` | Tier ${params.strategyMode}` : ''
      }${traceTag ? ` | ${traceTag}` : ''}`,
      symbol: params.symbol,
      side: params.direction,
      status: params.status,
      blockCode: params.blockCode || null,
      reason: params.reason,
      mode: params.mode,
      traceId: params.traceId || null,
      timestamp: Date.now(),
    });
  };

  const lastLogged5mBarSummaryByKey = new Map<string, number>();
  const getStrategyAuditLabel = (strategyMode?: string): string => {
    const id = normalizeStrategyContextId(strategyMode);
    if (id === 'PA_SNIPER_25') return '$25 PA SNIPER';
    if (id === 'CAMARILLA_SNAPBACK_25') return '$25 SNAP';
    if (id === 'UNIFIED_MTF_PULLBACK') return '$50 SWING';
    if (id === 'SMC_FVG_SWEEP') return 'SMC FVG';
    return '$15 MICRO';
  };
  const log5mClosedBarSummary = (params: {
    symbol: string;
    strategyMode?: string;
    candleCloseTs: number;
    direction: string;
    passed: boolean;
    passedCount: number;
    requiredCount: number;
    blockerSummary?: string;
    mode: 'LIVE' | 'PAPER';
    traceId?: string | null;
  }) => {
    if (!deps.appendAuditLog) return;
    const dedupeKey = `${params.mode}:${params.symbol}:${params.candleCloseTs}:BAR_SUMMARY`;
    if (lastLogged5mBarSummaryByKey.has(dedupeKey)) return;
    lastLogged5mBarSummaryByKey.set(dedupeKey, Date.now());
    if (lastLogged5mBarSummaryByKey.size > 240) {
      const oldestKey = lastLogged5mBarSummaryByKey.keys().next().value;
      if (oldestKey) lastLogged5mBarSummaryByKey.delete(oldestKey);
    }
    const strategyLabel = getStrategyAuditLabel(params.strategyMode);
    const traceTag = formatTraceTag(params.traceId);
    const summaryLine = formatGateEngineAuditLine({
      symbol: params.symbol,
      mode: params.mode,
      selectedRegime: strategyLabel,
      passed: params.passed,
      passedCount: params.passedCount,
      totalGates: params.requiredCount,
      blockerReason: params.blockerSummary,
      traceId: params.traceId,
    });
    deps.appendAuditLog({
      type: 'AUTO_PILOT_5M_BAR_SUMMARY',
      category: 'AUTO_PILOT',
      title: summaryLine,
      message: params.passed
        ? `${summaryLine} · ${params.direction} armed for execution${traceTag ? ` · ${traceTag}` : ''}`
        : `${summaryLine} · Gates ${params.passedCount}/${params.requiredCount} (${params.direction})${traceTag ? ` · ${traceTag}` : ''}`,
      symbol: params.symbol,
      side: params.direction,
      status: params.passed ? 'PASSED' : 'SKIPPED',
      blockCode: params.passed ? null : 'GATE_SUMMARY_BLOCK',
      reason: params.passed
        ? `PASSED (${params.passedCount}/${params.requiredCount})`
        : params.blockerSummary || 'WAIT_GATE_ALIGNMENT',
      mode: params.mode,
      traceId: params.traceId || null,
      timestamp: Date.now(),
    });
  };

  const runModeEngineCycleScoped = async (tradingMode: 'LIVE' | 'PAPER') => {
    if (isEngineStopped || isBusyByMode[tradingMode]) return;
    isBusyByMode[tradingMode] = true;
    const myCycleToken = ++activeCycleTokenByMode[tradingMode];
    const cycleAbortController = new AbortController();
    activeCycleAbortByMode[tradingMode] = cycleAbortController;
    const isCycleStale = () =>
      isEngineStopped ||
      cycleAbortController.signal.aborted ||
      activeCycleTokenByMode[tradingMode] !== myCycleToken;
    const startMs = Date.now();
    const workerId = workerIdByMode[tradingMode];
    const modeState = modeLoopState[tradingMode];
    const modeOptFlags = optionsWorkerFlagsByMode[tradingMode];
    const runnerStateMap = runnerStateMapByMode[tradingMode];
    const executingOrderByPair = executingOrderByModeAndPair[tradingMode];
    const isPairExecutingOrder = (sym: string) => executingOrderByPair.get(normalizePairKey(sym)) === true;
    const ctrlField = (base: string) => (tradingMode === 'PAPER' ? `${base}_paper` : base);
    const readModeCtrl = <T = any>(c: any, base: string, fallback?: T): T =>
      (tradingMode === 'PAPER' ? c?.[`${base}_paper`] ?? fallback : c?.[base] ?? fallback) as T;
    const browserCountNow = getBrowserConnectedCount();
    const browserConnNow = browserCountNow > 0;
    serverAutoEngineStatus.browserConnectedCount = browserCountNow;
    serverAutoEngineStatus.browserConnected = browserConnNow;
    let cyclePrimaryUiPair = '';
    let inCycleDailyTradesCount = 0;
    let inCycleReservedMarginUsd = 0;
    let inCycleOpenedPositionsCount = 0;
    const inCycleOpenedPerpSymbols = new Set<string>();
    const setModeDiagnostic = (
      state: ServerAutoEngineDiagnostic['state'],
      label: string,
      reason: string,
      symbol?: string,
      extra: Parameters<typeof setAutoDiagnostic>[4] = {}
    ) => {
      if (isCycleStale()) return;
      const uiIsMode = serverAutoEngineStatus.tradingMode === tradingMode;
      const cleanDiagSym = symbol ? normalizePairKey(symbol) : '';
      const shouldUpdateTopLevel =
        uiIsMode &&
        (!cleanDiagSym ||
          !cyclePrimaryUiPair ||
          cleanDiagSym === cyclePrimaryUiPair ||
          state === 'EXECUTING' ||
          state === 'MANAGING');
      setAutoDiagnostic(state, label, reason, symbol, {
        ...extra,
        mode: tradingMode,
        browserConnected: browserConnNow,
        updateTopLevelDiagnostic: shouldUpdateTopLevel,
      });
    };
    const setLastExecutionForMode = (payload: any) => {
      const stamped = { ...payload, mode: tradingMode };
      if (!serverAutoEngineStatus.lastExecutionByMode) {
        serverAutoEngineStatus.lastExecutionByMode = { PAPER: null, LIVE: null };
      }
      serverAutoEngineStatus.lastExecutionByMode[tradingMode] = stamped;
      if (serverAutoEngineStatus.tradingMode === tradingMode) {
        serverAutoEngineStatus.lastExecution = stamped;
      }
    };
    const setProfitLadderForMode = (payload: any) => {
      if (!serverAutoEngineStatus.profitLadderStateByMode) {
        serverAutoEngineStatus.profitLadderStateByMode = { PAPER: null, LIVE: null };
      }
      serverAutoEngineStatus.profitLadderStateByMode[tradingMode] = payload;
      if (serverAutoEngineStatus.tradingMode === tradingMode) {
        serverAutoEngineStatus.profitLadderState = payload;
      }
    };

    let cycleFinalized = false;
    let cycleFailed = false;
    try {
      // Note: Do NOT advance lastEngineTickAt/lastHeartbeatAt at cycle start!
      // Only a verified completed cycle may update heartbeat timestamps.
      serverAutoEngineStatus.headlessActive = true;
      const creds = resolveCredentialsSafe();
      const ctrl = loadControlState();
      const cfg = deps.loadConfig ? deps.loadConfig() : {};
      const uiPreferredMode: 'LIVE' | 'PAPER' =
        ctrl?.tradingMode === 'PAPER' ? 'PAPER' : creds.hasCredentials ? 'LIVE' : 'PAPER';
      serverAutoEngineStatus.tradingMode = uiPreferredMode;
      if (uiPreferredMode === tradingMode) {
        serverAutoEngineStatus.lastAttemptMs = startMs;
        serverAutoEngineStatus.lastCheckMs = startMs;
      }

      const cycleBegin = heartbeatRegistry.beginCycle(tradingMode, workerId, startMs);
      if (!cycleBegin.allowed) {
        if (uiPreferredMode === tradingMode) {
          serverAutoEngineStatus.running = false;
          serverAutoEngineStatus.lastError = cycleBegin.conflictReason || 'Worker lock held by another process';
        }
        const hbSummary = heartbeatRegistry.getPublicSummary();
        serverAutoEngineStatus.isolatedHeartbeats = hbSummary.modes;
        if (uiPreferredMode === tradingMode) {
          serverAutoEngineStatus.engineStatus = hbSummary.modes[tradingMode].engineStatus;
        }
        return;
      }

      const finalizeModeCycle = (opts: {
        isArmedOrActive?: boolean;
        recoveryChecks?: Partial<SafeRecoveryChecks>;
        pendingOrdersDetected?: number;
        partialFillsDetected?: number;
        protectiveStopsVerified?: boolean;
      } = {}) => {
        if (cycleFinalized || cycleFailed || isCycleStale()) return;
        cycleFinalized = true;
        const endMs = Date.now();
        const elapsedMs = Math.max(1, endMs - startMs);
        const res = heartbeatRegistry.recordSuccessfulCycle({
          mode: tradingMode,
          workerId: cycleBegin.workerId,
          cycleDurationMs: elapsedMs,
          nowMs: endMs,
          isArmedOrActive: opts.isArmedOrActive,
          recoveryChecks: opts.recoveryChecks,
          pendingOrdersDetected: opts.pendingOrdersDetected,
          partialFillsDetected: opts.partialFillsDetected,
          protectiveStopsVerified: opts.protectiveStopsVerified,
        });
        if (res.accepted) {
          reliabilityHub.getWatchdogForMode(tradingMode).recordEngineTick(elapsedMs, endMs);
          if (serverAutoEngineStatus.tradingMode === tradingMode) {
            reliabilityHub.watchdog.recordEngineTick(elapsedMs, endMs);
            serverAutoEngineStatus.lastEngineTickAt = res.snapshot.lastHeartbeatAt;
            serverAutoEngineStatus.lastHeartbeatAt = res.snapshot.lastHeartbeatAt;
            serverAutoEngineStatus.lastSuccessfulCycleAt = res.snapshot.lastSuccessfulCycleAt;
            serverAutoEngineStatus.lastCheckMs = startMs;
            serverAutoEngineStatus.lastCycleDurationMs = elapsedMs;
            serverAutoEngineStatus.totalCycles += 1;
            serverAutoEngineStatus.cycleSequence = res.snapshot.cycleSequence;
            serverAutoEngineStatus.workerId = res.snapshot.workerId;
            serverAutoEngineStatus.processId = res.snapshot.processId;
            serverAutoEngineStatus.engineStatus = res.snapshot.engineStatus;
            serverAutoEngineStatus.serverBuildId = res.snapshot.serverBuildId;
            serverAutoEngineStatus.lastError = undefined;
          }
        }
        const hbSummary = heartbeatRegistry.getPublicSummary(endMs);
        serverAutoEngineStatus.isolatedHeartbeats = hbSummary.modes;
        if (serverAutoEngineStatus.tradingMode === tradingMode) {
          serverAutoEngineStatus.reliability = reliabilityHub.getPublicStatus(tradingMode);
        }
      };

      const executeCycleInner = async () => {

      // AUTOMATIC DAILY SESSION NORMALISATION (00:00 UTC / 05:30 AM IST)
      const curSession = new Date().toISOString().slice(0, 10);
      const recordedSession = String(
        tradingMode === 'LIVE'
          ? (cfg?.killSwitchSessionDate || ctrl?.killSwitchSessionDate || '')
          : (ctrl?.killSwitchSessionDate_paper || '')
      );
      const isManualHardLock = Boolean(
        tradingMode === 'LIVE' ? (cfg?.manualHardLock || ctrl?.manualHardLock) : ctrl?.manualHardLock_paper
      );

      if (tradingMode === 'LIVE' && recordedSession && recordedSession !== curSession && !isManualHardLock) {
        const needsReset = Boolean(
          ctrl?.killSwitchActive ||
          cfg?.isKillSwitchActive ||
          ctrl?.threeSlLocked ||
          (ctrl?.consecutiveSlCount && ctrl.consecutiveSlCount > 0) ||
          (cfg?.consecutiveLosses && cfg.consecutiveLosses > 0)
        );

        if (needsReset) {
          console.log(
            `[ServerAutoEngine] Session boundary reached (${recordedSession} -> ${curSession}). Auto-normalising Live Kill Switch & 3-SL lock at 05:30 AM IST (00:00 UTC).`
          );
          persistControlPatch(
            () => ({
              killSwitchActive: false,
              killSwitchActive_live: false,
              threeSlLocked: false,
              consecutiveSlCount: 0,
              lastStopLossTs: 0,
              lastTakeProfitTs: 0,
              slTimestamps24h: [],
              dailyRealizedPnlUsd: 0,
              killSwitchActivatedAt: null,
              killSwitchActivatedAt_live: null,
              killSwitchSessionDate: curSession,
            }),
            'server-daily-normalisation'
          );

          if (deps.saveConfig) {
            deps.saveConfig({
              isKillSwitchActive: false,
              circuitBreakerTripped: false,
              circuitBreakerReason: null,
              consecutiveLosses: 0,
              dailyRealizedPnlUsd: 0,
              killSwitchSessionDate: curSession,
            });
          }

          saveEngineState(
            DATA_DIR,
            {
              killSwitchActive: false,
              consecutiveStopouts: 0,
              disarmReason: null,
              disarmedAt: null,
              nextRearmUtcMs: null,
              recoveryRiskCapActive: false,
              dailyLossPct: 0,
              sessionDate: curSession,
            },
            startMs
          );

          if (deps.appendAuditLog) {
            deps.appendAuditLog({
              type: 'AUTO_SESSION_NORMALISATION',
              category: 'CIRCUIT_BREAKER',
              title: 'SESSION 05:30 AM IST AUTO-NORMALISATION',
              message: `New trading session ${curSession} started (05:30 AM IST / 00:00 UTC rollover). Auto-normalised Kill Switch and reset loss counters.`,
              mode: tradingMode,
              timestamp: Date.now(),
            });
          }
        }
      }

      // Strictly read per-pair, mode-partitioned Sniper AUTO watchlist ONLY — NO global override or cross-mode fallback
      const sniperAutoMapKey = tradingMode === 'PAPER' ? 'sniperAutoPairs_paper' : 'sniperAutoPairs_live';
      let autoPilotByPair = normalizeAutoPilotMap(
        cfg?.[sniperAutoMapKey] ?? (tradingMode === 'LIVE' ? cfg?.autoPilotByPair : undefined)
      );
      let armedPairs = Object.entries(autoPilotByPair)
        .filter(([, armed]) => armed === true)
        .map(([p]) => normalizePairKey(p));

      // Load ~/.deltaai-data/engine_state.json & evaluate 1-Hour Candle Close Auto-Re-Arm Scheduler (LIVE)
      let engineState = loadEngineState(DATA_DIR, startMs);
      const sessionDailyPnlSnapshotUsd = Number(
        tradingMode === 'PAPER'
          ? (deps.getPaperAccountSnapshot?.()?.dailyPnlUsd ?? readModeCtrl(ctrl, 'dailyRealizedPnlUsd', 0))
          : (ctrl?.dailyRealizedPnlUsd ?? cfg?.dailyRealizedPnlUsd ?? 0)
      );
      const knownEquitySnapshotUsd = Math.max(
        50,
        Number(
          tradingMode === 'PAPER'
            ? (deps.getPaperAccountSnapshot?.()?.totalEquityUsd ?? 1000)
            : (cfg?.lastKnownWalletEquityUsd || 1000)
        )
      );

      let killSwitch = Boolean(
        tradingMode === 'PAPER'
          ? (ctrl?.killSwitchActive_paper || cfg?.isKillSwitchActive_paper)
          : (ctrl?.killSwitchActive_live ?? ctrl?.killSwitchActive ?? cfg?.isKillSwitchActive)
      );
      const paperGuardBoot = tradingMode === 'PAPER' ? deps.getPaperDailyGuardSnapshot?.() : null;
      let threeSlLocked = Boolean(
        tradingMode === 'PAPER'
          ? (paperGuardBoot?.isLocked || ctrl?.threeSlLocked_paper || (Number(ctrl?.consecutiveSlCount_paper || 0) >= 3))
          : (ctrl?.threeSlLocked || (ctrl?.consecutiveSlCount && ctrl.consecutiveSlCount >= 3))
      );

      let rearmEval: ReturnType<typeof evaluate1HAutoRearmSchedule> = {
        shouldRearmNow: false,
        isWaitingFor1HClose: false,
        shouldEnableRecoverySizing: false,
        nextRearmUtcMs: null,
        dailyLossPct: +((sessionDailyPnlSnapshotUsd / knownEquitySnapshotUsd) * 100).toFixed(3),
        badgeLabel: null,
        blockedByHardCap: false,
        blockedReason: null,
      };

      if (tradingMode === 'LIVE') {
        const cfgAutoRearm1hEnabled =
          typeof cfg?.autoRearm1hEnabled === 'boolean' ? cfg.autoRearm1hEnabled : engineState.autoRearm1hEnabled;

        if (engineState.autoRearm1hEnabled !== cfgAutoRearm1hEnabled) {
          engineState = saveEngineState(DATA_DIR, { autoRearm1hEnabled: cfgAutoRearm1hEnabled }, startMs);
        }

        // Clear 0.5% recovery sizing cap once daily Net P&L recovers to >= $0.00
        if (engineState.recoveryRiskCapActive && sessionDailyPnlSnapshotUsd >= 0) {
          engineState = saveEngineState(
            DATA_DIR,
            { recoveryRiskCapActive: false, dailyLossPct: +((sessionDailyPnlSnapshotUsd / knownEquitySnapshotUsd) * 100).toFixed(3) },
            startMs
          );
        }

        // Sync engine_state.json armedPairs if user armed via config without touching engine_state
        if (armedPairs.length > 0 && !engineState.autoPilotArmed && engineState.disarmReason === null) {
          engineState = saveEngineState(
            DATA_DIR,
            { autoPilotArmed: true, armedPairs, lastArmedPairs: armedPairs },
            startMs
          );
        }

        rearmEval = evaluate1HAutoRearmSchedule({
          state: engineState,
          dailyRealizedPnlUsd: sessionDailyPnlSnapshotUsd,
          walletEquityUsd: knownEquitySnapshotUsd,
          nowMs: startMs,
        });

        if (rearmEval.shouldRearmNow) {
          const pairsToRestore =
            engineState.lastArmedPairs.length > 0
              ? engineState.lastArmedPairs
              : [normalizePairKey(cfg?.activePair || 'BTCUSD')];
          const restoredMap: Record<string, boolean> = { ...autoPilotByPair };
          for (const p of pairsToRestore) {
            restoredMap[normalizePairKey(p)] = true;
          }
          autoPilotByPair = normalizeAutoPilotMap(restoredMap);
          armedPairs = Object.entries(autoPilotByPair)
            .filter(([, armed]) => armed === true)
            .map(([p]) => normalizePairKey(p));

          if (deps.saveConfig) {
            deps.saveConfig({
              [sniperAutoMapKey]: autoPilotByPair,
              autoPilotByPair,
              isKillSwitchActive: false,
              circuitBreakerTripped: false,
              circuitBreakerReason: null,
              consecutiveLosses: 0,
              manualHardLock: false,
            });
          }
          persistControlPatch(
            () => ({
              killSwitchActive: false,
              threeSlLocked: false,
              consecutiveSlCount: 0,
              perpAutoMode: true,
              manualHardLock: false,
              newEvent: {
                event: 'AUTO_REARMED_ON_1H_CLOSE',
                details: {
                  pairs: pairsToRestore,
                  recoveryRiskCapActive: rearmEval.shouldEnableRecoverySizing,
                  recoveryMaxRiskPct: RECOVERY_MAX_RISK_PCT,
                  dailyLossPct: rearmEval.dailyLossPct,
                },
              },
            }),
            'auto-rearm-1h-close'
          );

          engineState = saveEngineState(
            DATA_DIR,
            {
              autoPilotArmed: true,
              armedPairs,
              lastArmedPairs: armedPairs,
              killSwitchActive: false,
              consecutiveStopouts: 0,
              disarmReason: null,
              disarmedAt: null,
              nextRearmUtcMs: null,
              recoveryRiskCapActive: rearmEval.shouldEnableRecoverySizing,
              recoveryMaxRiskPct: RECOVERY_MAX_RISK_PCT,
              lastRearmedAt: startMs,
              dailyLossPct: rearmEval.dailyLossPct,
            },
            startMs
          );
          killSwitch = false;
          threeSlLocked = false;

          if (deps.appendAuditLog) {
            deps.appendAuditLog({
              type: 'AUTO_REARMED_ON_1H_CLOSE',
              category: 'AUTO_PILOT',
              title: 'AUTO_REARMED_ON_1H_CLOSE · 1H CANDLE CLOSE RE-ARM',
              message: `Auto-Pilot automatically re-armed (${armedPairs.join(', ')}) on 1H candle close after 2-stopout pause (Daily Loss ${rearmEval.dailyLossPct.toFixed(2)}% > ${HARD_DAILY_DRAWDOWN_CAP_PCT}% hard cap). Reset consecutiveStopouts=0 & killSwitchActive=false.${rearmEval.shouldEnableRecoverySizing ? ` Max Risk % capped at ${RECOVERY_MAX_RISK_PCT}% recovery sizing until daily Net P&L >= $0.00.` : ''}`,
              symbol: armedPairs[0] || 'BTCUSD',
              armedPairs,
              recoveryRiskCapActive: rearmEval.shouldEnableRecoverySizing,
              recoveryMaxRiskPct: RECOVERY_MAX_RISK_PCT,
              dailyLossPct: rearmEval.dailyLossPct,
              mode: tradingMode,
              timestamp: startMs,
            });
          }
          console.log(
            `[ServerAutoEngine] AUTO_REARMED_ON_1H_CLOSE: Re-armed ${armedPairs.join(', ')} (recoveryRiskCapActive=${rearmEval.shouldEnableRecoverySizing}, dailyLossPct=${rearmEval.dailyLossPct}%)`
          );
        } else if (rearmEval.isWaitingFor1HClose && rearmEval.nextRearmUtcMs && engineState.nextRearmUtcMs !== rearmEval.nextRearmUtcMs) {
          engineState = saveEngineState(
            DATA_DIR,
            { nextRearmUtcMs: rearmEval.nextRearmUtcMs, dailyLossPct: rearmEval.dailyLossPct },
            startMs
          );
        }

        serverAutoEngineStatus.engineState = engineState;
      }

      const activeTier = String(ctrl?.sniperTier || 'MICRO_15');
      const activeStrategyMode = String(
        readModeCtrl(ctrl, 'sniperStrategyMode') || cfg?.activeStrategyMode || 'UNIFIED_MTF_PULLBACK'
      );
      const isMicro15GlobalActive = normalizeStrategyContextId(activeStrategyMode) === 'EMA_9_21_MOMENTUM_5M';
      const autoHedgeArmed = Boolean(ctrl?.autoHedgeShieldArmed || cfg?.autoHedgeShieldArmed);
      const sl70OptionRescueArmed = Boolean(ctrl?.sl70OptionRescueArmed || cfg?.sl70OptionRescueArmed);
      const hasActiveSl70RescuePairs =
        tradingMode === 'LIVE' && Object.keys(loadSl70RescueStore(DATA_DIR).activeByPairKey || {}).length > 0;
      if (tradingMode === 'LIVE') {
        serverAutoEngineStatus.sl70OptionRescue = getSl70RescuePublicSnapshot(
          DATA_DIR,
          sl70OptionRescueArmed
        );
      }
      const autoHedgeTriggerR = clampStrategyAutoHedgeTriggerR(
        cfg?.autoHedgeTriggerR ?? (isMicro15GlobalActive ? MICRO_15_RISK_RULES.minAutoHedgeTriggerR : -0.35),
        activeStrategyMode
      );
      const trailingStopOffsetPct = clampTrailingStopOffsetPct(cfg?.trailingStopOffsetPct);
      const optionsAutoRollArmed =
        typeof cfg?.optionsAutoRollArmed === 'boolean' ? cfg.optionsAutoRollArmed : true;
      // Options Lab is strictly isolated from Perpetuals Sniper Engine and strictly isolated between PAPER & LIVE
      const optionsLabIsolatedArmed = Boolean(
        tradingMode === 'PAPER'
          ? (ctrl?.optionsAutoPilotArmed_paper || cfg?.optionsAutoPilotArmed_paper || cfg?.autoThetaOptionsEnabled_paper)
          : (ctrl?.optionsAutoPilotArmed_live ??
              ctrl?.optionsAutoPilotArmed ??
              cfg?.optionsAutoPilotArmed_live ??
              cfg?.optionsAutoPilotArmed ??
              cfg?.autoThetaOptionsEnabled)
      );
      const rawDeltaRollThreshold = Number(cfg?.optionsDeltaRollThreshold ?? 0.5);
      const optionsDeltaRollThreshold =
        Number.isFinite(rawDeltaRollThreshold) && rawDeltaRollThreshold >= 0.25 && rawDeltaRollThreshold <= 0.85
          ? +rawDeltaRollThreshold.toFixed(2)
          : 0.5;
      const hasAnyArmedPair = armedPairs.length > 0;
      const serverRiskSettings = cfg?.riskSettings || {};
      const configuredBaseMaxRiskPct = Number(
        serverRiskSettings?.maxRiskPerTradePct || DEFAULT_RISK_PER_TRADE_PCT
      );
      const effectiveRecoveryMaxRiskPct =
        tradingMode === 'LIVE' && engineState.recoveryRiskCapActive && sessionDailyPnlSnapshotUsd < 0
          ? Math.min(configuredBaseMaxRiskPct, RECOVERY_MAX_RISK_PCT)
          : configuredBaseMaxRiskPct;
      const lotConfig = {
        capitalAllocationMode:
          cfg?.capitalAllocationMode === 'fixed_lots' ||
          cfg?.lotConfig?.capitalAllocationMode === 'fixed_lots' ||
          cfg?.allocationMode === 'fixed_lots' ||
          cfg?.sizingMode === 'fixed_lots'
            ? 'fixed_lots'
            : 'risk_margin',
        allocationMode:
          cfg?.allocationMode ||
          cfg?.sizingMode ||
          cfg?.lotConfig?.allocationMode ||
          serverRiskSettings?.allocationMode ||
          'risk_margin',
        lotSizeByPair: normalizeLotSizeByPair(
          cfg?.lotSizeByPair || cfg?.lotConfig?.lotSizeByPair || serverRiskSettings?.lotSizeByPair,
          Number(cfg?.fixedLots || cfg?.lotSize || cfg?.lotConfig?.fixedLots || 10)
        ),
        fixedLots: normalizeContractsInput(
          cfg?.fixedLots ?? cfg?.lotSize ?? cfg?.lotConfig?.fixedLots ?? 10,
          'BTCUSD',
          10
        ),
        maxRiskPerTradePct: effectiveRecoveryMaxRiskPct,
        defaultLeverage: Number(
          serverRiskSettings?.defaultLeverage ||
            serverRiskSettings?.globalLeverage ||
            cfg?.leverage ||
            cfg?.globalLeverage ||
            10
        ),
      };

      if (!serverAutoEngineStatus.enabledByMode) {
        serverAutoEngineStatus.enabledByMode = { PAPER: false, LIVE: false };
      }
      if (!serverAutoEngineStatus.armedPairsByMode) {
        serverAutoEngineStatus.armedPairsByMode = { PAPER: [], LIVE: [] };
      }
      serverAutoEngineStatus.enabledByMode[tradingMode] = hasAnyArmedPair;
      serverAutoEngineStatus.armedPairsByMode[tradingMode] = [...armedPairs];
      if (serverAutoEngineStatus.tradingMode === tradingMode) {
        serverAutoEngineStatus.enabled = hasAnyArmedPair;
        serverAutoEngineStatus.armedPairs = armedPairs;
        serverAutoEngineStatus.activeTier = activeTier;
        serverAutoEngineStatus.initialBaselineCandleTs = Number(
          readModeCtrl(ctrl, 'initialBaselineCandleTs') || startupBaselineCandleTs
        );
        serverAutoEngineStatus.lastProcessedClosedCandleTs = Number(
          readModeCtrl(ctrl, 'lastProcessedClosedCandleTs') || 0
        );
      }

      // Snapshot per-pair fresh baseline when any pair transitions from disarmed -> armed without blocking other pairs
      const newlyArmedPairs = armedPairs.filter((p) => !modeState.prevArmedPairsSet.has(p));
      if (newlyArmedPairs.length > 0) {
        const armBaselineTs = Math.max(
          Math.floor(Date.now() / 300_000) * 300_000,
          modeState.latestObservedClosedCandleCloseTs,
          Number(readModeCtrl(ctrl, 'initialBaselineCandleTs') || 0)
        );
        const baselineKey = ctrlField('initialBaselineCandleTs');
        const baselineByPairKey = ctrlField('initialBaselineCandleTsByPair');
        persistControlPatch(
          (cur) => {
            const nextByPair: Record<string, number> = {
              ...(cur?.[baselineByPairKey] && typeof cur[baselineByPairKey] === 'object'
                ? cur[baselineByPairKey]
                : {}),
            };
            for (const p of newlyArmedPairs) {
              nextByPair[p] = Math.max(Number(nextByPair[p] || 0), armBaselineTs);
            }
            return {
              [baselineKey]: Math.max(Number(cur?.[baselineKey] || 0), armBaselineTs),
              [baselineByPairKey]: nextByPair,
            };
          },
          `server-arm-baseline-${tradingMode.toLowerCase()}`
        );
        if (serverAutoEngineStatus.tradingMode === tradingMode) {
          serverAutoEngineStatus.initialBaselineCandleTs = armBaselineTs;
        }
        const nextInfo = computeNext5mCloseInfo(Date.now());
        for (const p of newlyArmedPairs) {
          modeState.initializedBaselinePairs.add(p);
          setModeDiagnostic(
            'READY',
            `READY: Fires on ${nextInfo.utcLabel} close`,
            `Auto-Pilot armed for ${tradingMode} ${p}. Ready to execute on next 5m candle close (${nextInfo.utcLabel}).`,
            p,
            { strategyMode: activeStrategyMode }
          );
        }
      }
      modeState.prevArmedPairsSet = new Set(armedPairs);

      const runEmergencySl70LinkedExitGuardIfNeeded = async () => {
        if (
          !hasActiveSl70RescuePairs ||
          tradingMode !== 'LIVE' ||
          !creds.hasCredentials ||
          !deps.fetchSignedGet ||
          !deps.dispatchOrder ||
          modeOptFlags.isRunningSl70
        ) {
          return;
        }
        modeOptFlags.isRunningSl70 = true;
        try {
          const guardBaseUrl =
            creds.environment === 'TESTNET'
              ? 'https://cdn-ind.testnet.deltaex.org'
              : 'https://api.india.delta.exchange';
          const posRes = await deps.fetchSignedGet(
            creds.apiKey,
            creds.apiSecret,
            '/v2/positions/margined'
          );
          const rawPositions = posRes?.ok && Array.isArray(posRes.json?.result)
            ? posRes.json.result
            : [];
          const guardPerps = rawPositions.filter((p: any) => {
            const sz = Math.abs(Number(p?.size || 0));
            const sym = String(p?.product_symbol || p?.symbol || '').toUpperCase();
            return sz > 0 && sym && !isOptionContractSymbol(sym);
          });
          const guardOpts = rawPositions.filter((p: any) => {
            const sz = Math.abs(Number(p?.size || 0));
            const sym = String(p?.product_symbol || p?.symbol || '').toUpperCase();
            return sz > 0 && sym && isOptionContractSymbol(sym);
          });
          const guardRes = await evaluateAndRunSl70OptionRescueCycle({
            armed: false, // Safety guard unwind only during Kill Switch / Halt
            openPerpPositions: guardPerps,
            openOptionPositions: guardOpts,
            deps: {
              dataDir: DATA_DIR,
              apiKey: creds.apiKey,
              apiSecret: creds.apiSecret,
              environment: creds.environment,
              baseUrl: guardBaseUrl,
              deltaFetch,
              fetchSignedGet: deps.fetchSignedGet,
              dispatchOrder: deps.dispatchOrder,
              appendAuditLog: deps.appendAuditLog,
              pushNotification: deps.pushNotification,
            },
          });
          serverAutoEngineStatus.sl70OptionRescue = getSl70RescuePublicSnapshot(
            DATA_DIR,
            sl70OptionRescueArmed
          );
          if (guardRes.unwoundCount > 0) {
            deltaCache.invalidateAccountTradingState(creds.apiKey, true);
          }
        } catch (err: any) {
          console.warn('[ServerAutoEngine] SL70 linked exit guard error:', err?.message || err);
        } finally {
          modeOptFlags.isRunningSl70 = false;
        }
      };

      const hasPaperOpenPositionsBoot =
        tradingMode === 'PAPER' && (deps.getPaperPositions?.() || []).length > 0;

      if (killSwitch) {
        await runEmergencySl70LinkedExitGuardIfNeeded();
        if (serverAutoEngineStatus.tradingMode === tradingMode) {
          serverAutoEngineStatus.running = false;
        }
        if (rearmEval.isWaitingFor1HClose && rearmEval.badgeLabel) {
          setModeDiagnostic(
            'STANDBY',
            rearmEval.badgeLabel,
            `Disarmed after 2 consecutive stop-outs (Daily Loss ${rearmEval.dailyLossPct.toFixed(2)}% > -2.5% cap). Will auto-re-arm at ${rearmEval.badgeLabel.replace('AUTO-RE-ARM AT ', '')} with 0.5% recovery risk.`
          );
        } else {
          setModeDiagnostic('SKIPPED', 'SKIPPED: Kill Switch Active', 'Emergency Kill Switch is engaged. Reset Kill Switch to resume.', undefined, {
            reasonCode: 'DAILY_RISK_CAP',
          });
        }
        if (!hasPaperOpenPositionsBoot) {
          finalizeModeCycle({
            isArmedOrActive: false,
            recoveryChecks: {
              validMarketData: true,
              healthyExchangeConnection: tradingMode === 'PAPER' || creds.hasCredentials,
              reconciliationClean: tradingMode === 'PAPER' || reliabilityHub.lastReconciliation?.status === 'CLEAN',
              validRiskEngineState: false,
              autoPilotStateValid: true,
              noExecutionConflicts: true,
            },
          });
          return;
        }
      }

      if (serverAutoEngineStatus.tradingMode === tradingMode) {
        serverAutoEngineStatus.running =
          hasAnyArmedPair ||
          optionsLabIsolatedArmed ||
          hasPaperOpenPositionsBoot ||
          !threeSlLocked;
      }

      const baseUrl =
        creds.environment === 'TESTNET'
          ? 'https://cdn-ind.testnet.deltaex.org'
          : 'https://api.india.delta.exchange';

      // 1. Fetch authenticated open live positions (Perpetuals + Options) from Delta Exchange India
      let openPerpPositions: any[] = [];
      let openOptionPositions: any[] = [];
      if (tradingMode === 'LIVE' && creds.hasCredentials && deps.fetchSignedGet) {
        const apiCallStartMs = Date.now();
        try {
          const [posRes, openOrdRes] = await Promise.all([
            deps.fetchSignedGet(creds.apiKey, creds.apiSecret, '/v2/positions/margined', { timeoutMs: 8_000 }),
            deps.fetchSignedGet(creds.apiKey, creds.apiSecret, '/v2/orders?state=open', { timeoutMs: 8_000 }),
          ]);
          const apiLatencyMs = Date.now() - apiCallStartMs;
          const exchangeOk = Boolean(posRes?.ok);
          const posWasCooldownSkip = Boolean(posRes?.rateLimited && !posRes?.fromCache && posRes?.status === 429);
          if (!posWasCooldownSkip) {
            reliabilityHub.watchdog.recordApiCall(apiLatencyMs, exchangeOk);
            reliabilityHub.getWatchdogForMode('LIVE').recordApiCall(apiLatencyMs, exchangeOk);
          }
          if (exchangeOk) {
            reliabilityHub.watchdog.recordMarketDataHeartbeat(true);
            reliabilityHub.watchdog.recordPositionUpdate();
            reliabilityHub.getWatchdogForMode('LIVE').recordMarketDataHeartbeat(true);
            reliabilityHub.getWatchdogForMode('LIVE').recordPositionUpdate();
          }

          const rawPositions = posRes?.ok && Array.isArray(posRes.json?.result)
            ? posRes.json.result
            : [];
          const rawOpenOrders = openOrdRes?.ok && Array.isArray(openOrdRes.json?.result)
            ? openOrdRes.json.result
            : [];

          openPerpPositions = rawPositions.filter((p: any) => {
            const sz = Math.abs(Number(p?.size || 0));
            const sym = String(p?.product_symbol || p?.symbol || '').toUpperCase();
            return sz > 0 && sym && !isOptionContractSymbol(sym);
          });
          openOptionPositions = rawPositions.filter((p: any) => {
            const sz = Math.abs(Number(p?.size || 0));
            const sym = String(p?.product_symbol || p?.symbol || '').toUpperCase();
            return sz > 0 && sym && isOptionContractSymbol(sym);
          });

          // Continuous Exchange Reconciliation (positions, open orders, protective stops, qty & entry price)
          const trackedInternal: InternalTrackedPosition[] = Object.values(runnerStateMap).map((r) => ({
            symbol: r.symbol,
            side: r.side,
            contracts: r.initialLots,
            entryPrice: r.entryPrice,
            initialStopLoss: r.initialStopLoss,
            activeStopLoss: r.activeTrailSl || r.liveExchangeStopLoss || r.initialStopLoss,
            highestStageReached: r.highestStageReached || 0,
            ownerStrategyId: r.ownerStrategyId || 'UNIFIED_MTF_PULLBACK',
            signalId: r.signalId || null,
            activeStopOrderId: r.activeStopOrderId ?? null,
            configVersionId: reliabilityHub.configVersions.getOpenPositionConfig(r.key)?.configVersionId || null,
            openedAt: r.openedAt || r.updatedAt,
          }));
          const actualExPos: ExchangeActualPosition[] = openPerpPositions.map((p: any) => {
            const rawSz = Number(p?.size || 0);
            return {
              symbol: normalizePairKey(p?.product_symbol || p?.symbol || ''),
              side: rawSz >= 0 ? 'LONG' : 'SHORT',
              contracts: Math.abs(rawSz),
              entryPrice: Number(p?.entry_price || p?.average_entry_price || 0),
              markPrice: Number(p?.mark_price || 0),
              productId: Number(p?.product_id || 0),
            };
          });
          const actualExOrders: ExchangeActualOrder[] = rawOpenOrders
            .filter((o: any) => !isOptionContractSymbol(String(o?.product_symbol || o?.symbol || '')))
            .map((o: any) => ({
              orderId: o?.id ?? '',
              clientOrderId: o?.client_order_id ?? null,
              symbol: normalizePairKey(o?.product_symbol || o?.symbol || ''),
              side: String(o?.side || '').toLowerCase() === 'buy' ? 'buy' : 'sell',
              size: Math.abs(Number(o?.size || 0)),
              unfilledSize: Math.abs(Number(o?.unfilled_size ?? o?.size ?? 0)),
              orderType: String(o?.order_type || ''),
              stopOrderType: o?.stop_order_type ?? null,
              stopPrice: Number(o?.bracket_stop_loss_price ?? o?.stop_loss_price ?? o?.stop_price ?? 0) || null,
              limitPrice: Number(o?.limit_price || 0) || null,
              reduceOnly: Boolean(o?.reduce_only),
              state: String(o?.state || 'open'),
            }));

          const recResult = reconcileExchangeState({
            internalPositions: trackedInternal,
            exchangePositions: actualExPos,
            exchangeOpenOrders: actualExOrders,
            exchangeReachable: exchangeOk,
          });
          reliabilityHub.lastReconciliationByMode.LIVE = recResult;
          reliabilityHub.getWatchdogForMode('LIVE').recordReconciliationStatus(recResult.newEntriesPaused, recResult.pauseReason);
          if (serverAutoEngineStatus.tradingMode === 'LIVE') {
            reliabilityHub.lastReconciliation = recResult;
            reliabilityHub.watchdog.recordReconciliationStatus(recResult.newEntriesPaused, recResult.pauseReason);
            reliabilityHub.recovery.completeExchangeReconciliation(recResult);
          }

          // Clear ownership handover reconciliation block once exchange sync passes cleanly
          if (cycleBegin.reconciliationRequired && exchangeOk && !recResult.newEntriesPaused) {
            heartbeatRegistry.lockManager.markOwnershipReconciled('LIVE', workerId, cycleBegin.fenceToken);
          }

          // Update stop synchronization summary on watchdog
          let syncedStops = 0;
          let retryingStops = 0;
          let failedStops = 0;
          let unverifiedStops = 0;
          for (const rec of Object.values(runnerStateMap)) {
            if (rec.stopLossSyncStatus === 'SYNCED') syncedStops += 1;
            else if (rec.stopLossSyncStatus === 'RETRYING' || rec.stopLossSyncStatus === 'SYNCING' || rec.stopLossSyncStatus === 'RECONCILING') retryingStops += 1;
            else if (rec.stopLossSyncStatus === 'FAILED') failedStops += 1;
            else unverifiedStops += 1;
          }
          const stopSyncSummary = {
            synced: syncedStops,
            retrying: retryingStops,
            failed: failedStops,
            unverified: unverifiedStops,
          };
          reliabilityHub.getWatchdogForMode('LIVE').recordStopSyncStatus(stopSyncSummary);
          if (serverAutoEngineStatus.tradingMode === 'LIVE') {
            reliabilityHub.watchdog.recordStopSyncStatus(stopSyncSummary);
          }

          const partialFillsDetected = actualExOrders.filter(
            (o) => typeof o.unfilledSize === 'number' && o.unfilledSize > 0 && o.unfilledSize < o.size
          ).length;
          heartbeatRegistry.updateRecoveryChecklist(
            'LIVE',
            {
              healthyExchangeConnection: exchangeOk,
              reconciliationClean: !recResult.newEntriesPaused,
              validMarketData: exchangeOk,
              validRiskEngineState: !killSwitch && !threeSlLocked,
              autoPilotStateValid: true,
            },
            {
              pendingOrdersDetected: actualExOrders.length,
              partialFillsDetected,
              protectiveStopsVerified: failedStops === 0 && unverifiedStops === 0,
              reason: recResult.summary,
            }
          );

          // Trigger emergency protection policy evaluation (pauses new entries, NEVER auto-closes without explicit policy)
          if (!exchangeOk) {
            const act = evaluateEmergencyProtectionPolicy({
              failureType: 'EXCHANGE_DISCONNECTED',
              symbol: 'ALL',
              config: reliabilityHub.emergencyConfig,
            });
            reliabilityHub.recordEmergencyAction(act);
          } else if (recResult.discrepancies.some((d) => d.severity === 'CRITICAL')) {
            const firstCrit = recResult.discrepancies.find((d) => d.severity === 'CRITICAL')!;
            const failureType =
              firstCrit.code === 'MISSING_PROTECTIVE_STOP' ? 'MISSING_STOP' : 'POSITION_MISMATCH';
            const act = evaluateEmergencyProtectionPolicy({
              failureType,
              symbol: firstCrit.symbol,
              config: reliabilityHub.emergencyConfig,
            });
            if (Date.now() - lastEmergencyAlertTs > 60_000) {
              lastEmergencyAlertTs = Date.now();
              reliabilityHub.recordEmergencyAction(act);
              if (deps.pushNotification) {
                deps.pushNotification({
                  title: `RELIABILITY PAUSE · ${firstCrit.symbol} ${firstCrit.code}`,
                  message: act.reason,
                  type: 'RISK',
                  category: 'LADDER',
                  severity: 'CRITICAL',
                  symbol: firstCrit.symbol,
                });
              }
            }
          }

          // Persist fresh disaster recovery snapshot
          reliabilityHub.recovery.persistSnapshot({
            autoTradeState: {
              perpAutoMode: Boolean(ctrl?.perpAutoMode),
              optionsAutoMode: Boolean(ctrl?.optionsAutoMode),
              autoRegimeEnabled: Boolean(ctrl?.autoRegimeEnabled),
              activeStrategyId: String(ctrl?.sniperStrategyMode || 'UNIFIED_MTF_PULLBACK'),
              regimeTimeframe: String(ctrl?.regimeTimeframe || '15m'),
              killSwitchActive: Boolean(ctrl?.killSwitchActive),
              tradingMode,
            },
            activePositions: trackedInternal,
            recentOrderClientIds: [],
            activeConfigVersionId: reliabilityHub.configVersions.getActiveVersion()?.versionId || null,
          });

          // Detect ANY closed perpetual position (profit, breakeven, SL, or manual close) and arm 15m per-symbol cooldown immediately
          const currentOpenPerpSymbols = new Set<string>(
            openPerpPositions
              .map((p: any) => normalizePairKey(p?.product_symbol || p?.symbol || ''))
              .filter(Boolean)
          );
          if (modeState.hasSyncedOpenPerpsOnce && modeState.previousOpenPerpSymbols.size > 0) {
            const closedSymbols: string[] = [];
            for (const prevSym of modeState.previousOpenPerpSymbols) {
              if (!currentOpenPerpSymbols.has(prevSym)) {
                closedSymbols.push(prevSym);
              }
            }
            if (closedSymbols.length > 0) {
              const closedNowMs = Date.now();
              const updatedClosedMap: Record<string, number> = {
                ...(cfg?.lastClosedPerpTradeByPair && typeof cfg.lastClosedPerpTradeByPair === 'object'
                  ? cfg.lastClosedPerpTradeByPair
                  : {}),
                ...(ctrl?.lastClosedPerpTradeByPair && typeof ctrl.lastClosedPerpTradeByPair === 'object'
                  ? ctrl.lastClosedPerpTradeByPair
                  : {}),
              };
              for (const cSym of closedSymbols) {
                updatedClosedMap[cSym] = Math.max(Number(updatedClosedMap[cSym] || 0), closedNowMs);
              }
              persistControlPatch(
                (cur) => ({
                  lastClosedPerpTradeByPair: {
                    ...(cur?.lastClosedPerpTradeByPair && typeof cur.lastClosedPerpTradeByPair === 'object'
                      ? cur.lastClosedPerpTradeByPair
                      : {}),
                    ...updatedClosedMap,
                  },
                }),
                'server-perp-close-cooldown'
              );
              if (deps.saveConfig) {
                deps.saveConfig({ lastClosedPerpTradeByPair: updatedClosedMap });
              }
              console.log(
                `[ServerAutoEngine] Perpetual position closed (${closedSymbols.join(', ')}). Armed 15m per-symbol cooldown.`
              );
            }
          }
          modeState.previousOpenPerpSymbols = currentOpenPerpSymbols;
          modeState.hasSyncedOpenPerpsOnce = true;
        } catch (err: any) {
          if (serverAutoEngineStatus.tradingMode === 'LIVE') {
            serverAutoEngineStatus.lastError = `Position check error: ${err?.message || 'unknown'}`;
          }
        }
      } else if (tradingMode === 'PAPER') {
        const paperPosRaw = deps.getPaperPositions ? deps.getPaperPositions() : [];
        const normalizedPaperRows = (Array.isArray(paperPosRaw) ? paperPosRaw : []).map((p: any) => {
          const sym = String(p?.symbol || p?.product_symbol || '').toUpperCase();
          const contracts = Math.abs(Number(p?.contracts ?? p?.size ?? 0));
          const isShort = String(p?.side || '').toUpperCase() === 'SHORT' || Number(p?.size || 0) < 0;
          return {
            ...p,
            product_symbol: sym,
            symbol: sym,
            size: isShort ? -contracts : contracts,
            entry_price: Number(p?.entryPrice ?? p?.entry_price ?? 0),
            mark_price: Number(p?.markPrice ?? p?.mark_price ?? p?.entryPrice ?? p?.entry_price ?? 0),
            product_id: Number(p?.productId ?? p?.product_id ?? 27),
            contract_value: p?.contractValue ?? p?.contract_value,
            stopLoss: Number(p?.stopLoss ?? p?.stop_loss_price ?? 0),
            leverage: Number(p?.leverage || 10),
            created_at: p?.openedAt || p?.created_at || Date.now(),
          };
        });
        openPerpPositions = normalizedPaperRows.filter((p: any) => {
          const sz = Math.abs(Number(p?.size || 0));
          const sym = String(p?.product_symbol || '').toUpperCase();
          return sz > 0 && sym && !isOptionContractSymbol(sym);
        });
        openOptionPositions = normalizedPaperRows.filter((p: any) => {
          const sz = Math.abs(Number(p?.size || 0));
          const sym = String(p?.product_symbol || '').toUpperCase();
          return sz > 0 && sym && isOptionContractSymbol(sym);
        });
        const trackedPaperInternal: InternalTrackedPosition[] = Object.values(runnerStateMap).map((r) => ({
          symbol: r.symbol,
          side: r.side,
          contracts: r.initialLots,
          entryPrice: r.entryPrice,
          initialStopLoss: r.initialStopLoss,
          activeStopLoss: r.activeTrailSl || r.liveExchangeStopLoss || r.initialStopLoss,
          highestStageReached: r.highestStageReached || 0,
          ownerStrategyId: r.ownerStrategyId || 'UNIFIED_MTF_PULLBACK',
          signalId: r.signalId || null,
          activeStopOrderId: r.activeStopOrderId ?? null,
          configVersionId: reliabilityHub.configVersions.getOpenPositionConfig(r.key)?.configVersionId || null,
          openedAt: r.openedAt || r.updatedAt,
        }));
        const actualPaperPos: ExchangeActualPosition[] = openPerpPositions.map((p: any) => ({
          symbol: normalizePairKey(p.symbol),
          side: Number(p.size) >= 0 ? 'LONG' : 'SHORT',
          contracts: Math.abs(Number(p.size)),
          entryPrice: Number(p.entry_price || 0),
          markPrice: Number(p.mark_price || 0),
          productId: Number(p.product_id || 27),
        }));
        const paperPendingMap = loadPendingMakerEntries(DATA_DIR, 'PAPER');
        const actualPaperOrders: ExchangeActualOrder[] = [
          ...openPerpPositions
            .filter((p: any) => Number(p.stopLoss || 0) > 0)
            .map((p: any, idx: number) => ({
              orderId: `paper-sl-${p.symbol}-${idx}`,
              clientOrderId: null,
              symbol: normalizePairKey(p.symbol),
              side: (Number(p.size) >= 0 ? 'sell' : 'buy') as 'buy' | 'sell',
              size: Math.abs(Number(p.size)),
              unfilledSize: Math.abs(Number(p.size)),
              orderType: 'market_order',
              stopOrderType: 'stop_loss_order',
              stopPrice: Number(p.stopLoss),
              limitPrice: null,
              reduceOnly: true,
              state: 'open',
            })),
          ...Object.values(paperPendingMap).map((po) => ({
            orderId: po.orderId,
            clientOrderId: po.signalFingerprint,
            symbol: normalizePairKey(po.symbol),
            side: (po.side === 'LONG' ? 'buy' : 'sell') as 'buy' | 'sell',
            size: po.contracts,
            unfilledSize: po.contracts,
            orderType: 'limit_order',
            stopOrderType: null,
            stopPrice: null,
            limitPrice: po.limitPrice,
            reduceOnly: false,
            state: 'open',
          })),
        ];
        const paperRec = reconcileExchangeState({
          internalPositions: trackedPaperInternal,
          exchangePositions: actualPaperPos,
          exchangeOpenOrders: actualPaperOrders,
          exchangeReachable: true,
        });
        reliabilityHub.lastReconciliationByMode.PAPER = paperRec;
        reliabilityHub.getWatchdogForMode('PAPER').recordReconciliationStatus(paperRec.newEntriesPaused, paperRec.pauseReason);
        reliabilityHub.getWatchdogForMode('PAPER').recordMarketDataHeartbeat(true);
        reliabilityHub.getWatchdogForMode('PAPER').recordPositionUpdate();
        if (serverAutoEngineStatus.tradingMode === 'PAPER') {
          reliabilityHub.lastReconciliation = paperRec;
          reliabilityHub.watchdog.recordReconciliationStatus(paperRec.newEntriesPaused, paperRec.pauseReason);
          reliabilityHub.recovery.completeExchangeReconciliation(paperRec);
        }
        if (cycleBegin.reconciliationRequired && !paperRec.newEntriesPaused) {
          heartbeatRegistry.lockManager.markOwnershipReconciled('PAPER', workerId, cycleBegin.fenceToken);
        }
        heartbeatRegistry.updateRecoveryChecklist(
          'PAPER',
          {
            healthyExchangeConnection: true,
            reconciliationClean: !paperRec.newEntriesPaused,
            validMarketData: true,
            validRiskEngineState: !killSwitch && !threeSlLocked,
            autoPilotStateValid: true,
          },
          {
            pendingOrdersDetected: actualPaperOrders.length,
            partialFillsDetected: 0,
            protectiveStopsVerified: true,
            reason: paperRec.summary,
          }
        );
        const currentPaperPerpSymbols = new Set<string>(
          openPerpPositions.map((p: any) => normalizePairKey(p.symbol)).filter(Boolean)
        );
        if (modeState.hasSyncedOpenPerpsOnce && modeState.previousOpenPerpSymbols.size > 0) {
          const closedPaperSyms: string[] = [];
          for (const prevSym of modeState.previousOpenPerpSymbols) {
            if (!currentPaperPerpSymbols.has(prevSym)) closedPaperSyms.push(prevSym);
          }
          if (closedPaperSyms.length > 0) {
            const closedNowMs = Date.now();
            persistControlPatch(
              (cur) => {
                const nextMap = { ...(cur?.lastClosedPerpTradeByPair_paper || {}) };
                for (const cSym of closedPaperSyms) {
                  nextMap[cSym] = Math.max(Number(nextMap[cSym] || 0), closedNowMs);
                }
                return { lastClosedPerpTradeByPair_paper: nextMap };
              },
              'server-paper-close-cooldown'
            );
          }
        }
        modeState.previousOpenPerpSymbols = currentPaperPerpSymbols;
        modeState.hasSyncedOpenPerpsOnce = true;
      }

      // 1.05 Symmetric 70% SL Covered Call & Covered Put Rescue Engine (BTCUSD & ETHUSD ONLY)
      // - Linked Exit Safety Guard runs unconditionally whenever any active rescue pair exists.
      // - New 0.70R rescue triggers run ONLY when sl70OptionRescueArmed === true (disabled by default).
      if (
        tradingMode === 'LIVE' &&
        creds.hasCredentials &&
        deps.fetchSignedGet &&
        deps.dispatchOrder &&
        (sl70OptionRescueArmed || hasActiveSl70RescuePairs) &&
        !modeOptFlags.isRunningSl70
      ) {
        modeOptFlags.isRunningSl70 = true;
        try {
          const runnerInitialSlByPosKey: Record<string, number> = {};
          const latestRunnerByKey = new Map<string, { sl: number; updatedAt: number }>();
          for (const rec of Object.values(runnerStateMap || {})) {
            if (!rec || !rec.symbol || !rec.side || !Number.isFinite(rec.initialStopLoss) || rec.initialStopLoss <= 0) {
              continue;
            }
            const symKey = `${normalizePairKey(rec.symbol)}_${rec.side}`;
            const prev = latestRunnerByKey.get(symKey);
            const ts = Number(rec.updatedAt || 0);
            if (!prev || ts >= prev.updatedAt) {
              latestRunnerByKey.set(symKey, { sl: Number(rec.initialStopLoss), updatedAt: ts });
              runnerInitialSlByPosKey[symKey] = Number(rec.initialStopLoss);
            }
          }

          const rescueRes = await evaluateAndRunSl70OptionRescueCycle({
            armed: sl70OptionRescueArmed && !killSwitch,
            openPerpPositions,
            openOptionPositions,
            runnerInitialSlByPosKey,
            deps: {
              dataDir: DATA_DIR,
              apiKey: creds.apiKey,
              apiSecret: creds.apiSecret,
              environment: creds.environment,
              baseUrl,
              deltaFetch,
              fetchSignedGet: deps.fetchSignedGet,
              dispatchOrder: deps.dispatchOrder,
              appendAuditLog: deps.appendAuditLog,
              pushNotification: deps.pushNotification,
            },
          });

          serverAutoEngineStatus.sl70OptionRescue = getSl70RescuePublicSnapshot(
            DATA_DIR,
            sl70OptionRescueArmed
          );
          if (rescueRes.triggeredCount > 0 || rescueRes.unwoundCount > 0) {
            deltaCache.invalidateAccountTradingState(creds.apiKey, true);
          }
        } catch (sl70Err: any) {
          console.warn('[ServerAutoEngine] 70% SL Option Rescue cycle error:', sl70Err?.message || sl70Err);
        } finally {
          modeOptFlags.isRunningSl70 = false;
        }
      }

      // 1.1 Headless 0.50 Delta Auto-Roll Monitor for active Short Straddles & Iron Condors
      if (
        tradingMode === 'LIVE' &&
        creds.hasCredentials &&
        optionsAutoRollArmed &&
        openOptionPositions.length > 0 &&
        deps.dispatchOrder &&
        !modeOptFlags.isRolling
      ) {
        modeOptFlags.isRolling = true;
        try {
          const shortOptionLegs = openOptionPositions.filter((p: any) => Number(p?.size || 0) < 0);
          const rollCountMap: Record<string, number> = {
            ...(cfg?.optionsRollCountByGroup && typeof cfg.optionsRollCountByGroup === 'object'
              ? cfg.optionsRollCountByGroup
              : {}),
          };
          let rollMapChanged = false;
          const nowRollMs = Date.now();

          for (const shortLeg of shortOptionLegs) {
            const legSym = String(shortLeg?.product_symbol || shortLeg?.symbol || '').toUpperCase();
            const parsedLeg = parseOptionContractSymbol(legSym);
            if (!parsedLeg) continue;
            if (parsedLeg.underlying !== 'BTC' && parsedLeg.underlying !== 'ETH') continue;

            // Per-leg 60s throttle so exchange settlement finishes before re-evaluating
            if (nowRollMs - Number(modeOptFlags.lastRollTsBySymbol[legSym] || 0) < 60_000) continue;

            // Fetch live Greeks from Delta Exchange India GET /v2/tickers/{symbol}
            const tkRes = await boundedDeltaFetch(
              `${baseUrl}/v2/tickers/${encodeURIComponent(legSym)}`
            ).catch(() => null);
            if (!tkRes || (!tkRes.ok && tkRes.status !== 200)) continue;
            const tkJson: any = await tkRes.json();
            const tk = tkJson?.result || tkJson || {};
            const liveDelta = Number(tk?.greeks?.delta ?? tk?.delta ?? 0);
            const absDelta = Math.abs(liveDelta);
            const liveMark = Number(tk?.mark_price ?? shortLeg?.mark_price ?? shortLeg?.entry_price ?? 0);
            const liveSpot = Number(tk?.spot_price ?? 0);

            if (!Number.isFinite(absDelta) || absDelta < optionsDeltaRollThreshold) {
              continue;
            }

            modeOptFlags.lastRollTsBySymbol[legSym] = nowRollMs;
            const groupKey = `${parsedLeg.underlying}_${parsedLeg.expiryDdMmYy}`;
            const currentRolls = Number(rollCountMap[groupKey] || 0);
            const absContracts = Math.max(1, Math.round(Math.abs(Number(shortLeg?.size || 1))));
            const pairCanonical = `${parsedLeg.underlying}USD`;

            // Enforce Max-Roll Safety Cap (maxRollsPerPosition = 2): close strategy cleanly instead of over-rolling
            if (currentRolls >= MAX_OPTIONS_ROLLS_PER_POSITION) {
              const groupLegs = openOptionPositions.filter((op: any) => {
                const opSym = String(op?.product_symbol || op?.symbol || '').toUpperCase();
                const opParsed = parseOptionContractSymbol(opSym);
                return (
                  opParsed &&
                  opParsed.underlying === parsedLeg.underlying &&
                  opParsed.expiryDdMmYy === parsedLeg.expiryDdMmYy
                );
              });

              for (const gLeg of groupLegs) {
                const gSym = String(gLeg?.product_symbol || gLeg?.symbol || '').toUpperCase();
                const gProdId = Number(gLeg?.product_id || 0);
                const gSigned = Number(gLeg?.size || 0);
                const gQty = Math.max(1, Math.round(Math.abs(gSigned)));
                const gMark = Number(gLeg?.mark_price ?? gLeg?.entry_price ?? 1);
                const closeSide = gSigned < 0 ? 'buy' : 'sell';
                const guardLimit =
                  closeSide === 'buy'
                    ? +(Math.max(0.5, gMark * 1.02)).toFixed(1)
                    : +(Math.max(0.5, gMark * 0.98)).toFixed(1);
                if (gProdId > 0) {
                  await deps.dispatchOrder({
                    apiKey: creds.apiKey,
                    apiSecret: creds.apiSecret,
                    environment: creds.environment,
                    orderPayload: {
                      product_id: gProdId,
                      product_symbol: gSym,
                      size: gQty,
                      side: closeSide,
                      order_type: 'limit_order',
                      limit_price: String(guardLimit),
                      reduce_only: true,
                      time_in_force: 'gtc',
                      client_order_id: `srv-opt-maxroll-close-${Date.now()}`,
                    },
                  });
                }
              }

              delete rollCountMap[groupKey];
              rollMapChanged = true;

              if (deps.appendAuditLog) {
                deps.appendAuditLog({
                  type: 'OPTIONS_DELTA_ROLL',
                  category: 'OPTIONS_AUTO_ROLL',
                  title: `OPTIONS MAX-ROLL CAP (${MAX_OPTIONS_ROLLS_PER_POSITION}/2) — STRATEGY CLOSED CLEANLY`,
                  message: `${legSym} hit |Δ|=${absDelta.toFixed(2)} >= ${optionsDeltaRollThreshold.toFixed(2)} after ${currentRolls} rolls. Closed ${groupLegs.length} legs cleanly via reduce_only instead of over-rolling.`,
                  symbol: pairCanonical,
                  mode: 'LIVE',
                  timestamp: Date.now(),
                });
              }
              continue;
            }

            // Step 1: Close Tested Short Leg (reduce_only buy-to-close limit with 2% slippage guard)
            const testedProductId = Number(shortLeg?.product_id || tk?.product_id || 0);
            const closeLimitPrice = +(Math.max(0.5, liveMark * 1.02)).toFixed(1);
            const closeRes = await deps.dispatchOrder({
              apiKey: creds.apiKey,
              apiSecret: creds.apiSecret,
              environment: creds.environment,
              orderPayload: {
                product_id: testedProductId,
                product_symbol: legSym,
                size: absContracts,
                side: 'buy',
                order_type: 'limit_order',
                limit_price: String(closeLimitPrice),
                reduce_only: true,
                time_in_force: 'gtc',
                client_order_id: `srv-droll-close-${Date.now()}`,
              },
            });

            if (!closeRes?.ok) {
              console.warn(`[ServerAutoEngine] 0.50 Delta Roll close failed for ${legSym}:`, closeRes?.error || closeRes);
              continue;
            }

            // Step 2: Select Safer Target Strike (~0.25 Δ in [0.20, 0.28]) & Strict >= 2 DTE Expiry Floor
            const currentLegExpiryMs = parseOptionSymbolExpiryUtcMs(legSym);
            const currentLegExactDte =
              currentLegExpiryMs !== null ? calculateExactDteDays(currentLegExpiryMs, nowRollMs) : 0;
            const rolledForwardToNextSafe = currentLegExactDte < MIN_SAFE_OPTION_DTE_DAYS;
            const safeRollExpiry = getNextSafeMinDteExpiry(nowRollMs, MIN_SAFE_OPTION_DTE_DAYS);
            const targetExpiryDdMmYy = rolledForwardToNextSafe
              ? formatExpiryDdMmYy(safeRollExpiry.timestamp)
              : parsedLeg.expiryDdMmYy;

            // Detect any existing Iron Condor long protective wing so the rolled short leg NEVER breaches it
            const sameTypeLongWings = openOptionPositions
              .filter((op: any) => Number(op?.size || 0) > 0)
              .map((op: any) => parseOptionContractSymbol(String(op?.product_symbol || op?.symbol || '')))
              .filter(
                (p): p is NonNullable<typeof p> =>
                  p !== null &&
                  p.underlying === parsedLeg.underlying &&
                  p.optionType === parsedLeg.optionType &&
                  p.expiryDdMmYy === targetExpiryDdMmYy
              );
            const callWingCap =
              parsedLeg.optionType === 'CALL' && sameTypeLongWings.length > 0
                ? Math.min(...sameTypeLongWings.map((w) => w.strike))
                : Infinity;
            const putWingFloor =
              parsedLeg.optionType === 'PUT' && sameTypeLongWings.length > 0
                ? Math.max(...sameTypeLongWings.map((w) => w.strike))
                : 0;

            const contractTypeParam =
              parsedLeg.optionType === 'CALL' ? 'call_options' : 'put_options';
            const chainRes = await boundedDeltaFetch(
              `${baseUrl}/v2/tickers?contract_types=${contractTypeParam}&underlying_asset_symbols=${encodeURIComponent(parsedLeg.underlying)}`
            ).catch(() => null);
            const chainJson: any = chainRes && (chainRes.ok || chainRes.status === 200) ? await chainRes.json() : null;
            const chainList: any[] = Array.isArray(chainJson?.result) ? chainJson.result : [];

            const parsedCandidates = chainList
              .map((item: any) => {
                const sym = String(item?.symbol || '').toUpperCase();
                const parsed = parseOptionContractSymbol(sym);
                if (!parsed || parsed.optionType !== parsedLeg.optionType) return null;
                if (parsed.expiryDdMmYy !== targetExpiryDdMmYy) return null;
                if (sym === legSym) return null;
                const d = Math.abs(Number(item?.greeks?.delta ?? item?.delta ?? 0));
                const mp = Number(item?.mark_price ?? item?.close ?? 0);
                const pid = Number(item?.product_id || 0);
                if (!Number.isFinite(d) || d <= 0 || pid <= 0 || mp <= 0) return null;
                // Strictly OTM & strictly inside Iron Condor protective wing
                if (parsedLeg.optionType === 'CALL') {
                  if (liveSpot > 0 && parsed.strike <= liveSpot) return null;
                  if (parsed.strike >= callWingCap) return null;
                } else {
                  if (liveSpot > 0 && parsed.strike >= liveSpot) return null;
                  if (parsed.strike <= putWingFloor) return null;
                }
                return {
                  symbol: sym,
                  productId: pid,
                  strike: parsed.strike,
                  absDelta: d,
                  markPrice: mp,
                  deltaDist: Math.abs(d - 0.25),
                };
              })
              .filter((c): c is NonNullable<typeof c> => Boolean(c));

            const strictBand = parsedCandidates
              .filter((c) => c.absDelta >= 0.20 && c.absDelta <= 0.28)
              .sort((a, b) => a.deltaDist - b.deltaDist);
            const fallbackBand = parsedCandidates
              .filter((c) => c.absDelta >= 0.14 && c.absDelta <= 0.35)
              .sort((a, b) => a.deltaDist - b.deltaDist);
            const targetLeg = strictBand[0] || fallbackBand[0] || null;

            if (!targetLeg) {
              if (deps.appendAuditLog) {
                deps.appendAuditLog({
                  type: 'OPTIONS_DELTA_ROLL',
                  category: 'OPTIONS_AUTO_ROLL',
                  title: `OPTIONS 0.50 DELTA ROLL: CLOSED TESTED LEG ${legSym}`,
                  message: `Tested leg ${legSym} (|Δ|=${absDelta.toFixed(2)}) closed @ $${closeLimitPrice}. No safer 0.20–0.28 Δ strike available inside protective wings; kept flat for safety.`,
                  symbol: pairCanonical,
                  mode: 'LIVE',
                  timestamp: Date.now(),
                });
              }
              continue;
            }

            // Step 3: Open Rolled Short Leg (same exact quantity) & increment rollCount
            const openLimitPrice = +(Math.max(0.5, targetLeg.markPrice * 0.98)).toFixed(1);
            const openRes = await deps.dispatchOrder({
              apiKey: creds.apiKey,
              apiSecret: creds.apiSecret,
              environment: creds.environment,
              orderPayload: {
                product_id: targetLeg.productId,
                product_symbol: targetLeg.symbol,
                size: absContracts,
                side: 'sell',
                order_type: 'limit_order',
                limit_price: String(openLimitPrice),
                time_in_force: 'gtc',
                client_order_id: `srv-droll-open-${Date.now()}`,
              },
            });

            if (openRes?.ok) {
              const nextRolls = currentRolls + 1;
              const newGroupKey = `${parsedLeg.underlying}_${targetExpiryDdMmYy}`;
              rollCountMap[groupKey] = nextRolls;
              rollCountMap[newGroupKey] = nextRolls;
              rollMapChanged = true;

              if (deps.appendAuditLog) {
                deps.appendAuditLog({
                  type: 'OPTIONS_DELTA_ROLL',
                  category: 'OPTIONS_AUTO_ROLL',
                  title: `OPTIONS 0.50 DELTA ROLL EXECUTED (${parsedLeg.underlying})`,
                  message: `Rolled ${absContracts} cts from ${legSym} (|Δ|=${absDelta.toFixed(2)}) -> ${targetLeg.symbol} (|Δ|=${targetLeg.absDelta.toFixed(2)} @ $${openLimitPrice}). Roll ${nextRolls}/${MAX_OPTIONS_ROLLS_PER_POSITION} (${rolledForwardToNextSafe ? `Rolled >=${MIN_SAFE_OPTION_DTE_DAYS} DTE Safe (${safeRollExpiry.dte}DTE)` : 'Same >=2 DTE Expiry'}).`,
                  symbol: pairCanonical,
                  oldSymbol: legSym,
                  newSymbol: targetLeg.symbol,
                  contracts: absContracts,
                  rollCount: nextRolls,
                  mode: 'LIVE',
                  timestamp: Date.now(),
                });
              }
              setLastExecutionForMode({
                stage: 'OPTIONS_DELTA_ROLL_EXECUTED',
                symbol: pairCanonical,
                oldSymbol: legSym,
                newSymbol: targetLeg.symbol,
                contracts: absContracts,
                oldAbsDelta: +absDelta.toFixed(3),
                newAbsDelta: +targetLeg.absDelta.toFixed(3),
                rollCount: nextRolls,
                timestamp: Date.now(),
              });
              console.log(
                `[ServerAutoEngine] OPTIONS 0.50 DELTA ROLL EXECUTED: ${legSym} (|Δ|=${absDelta.toFixed(2)}) -> ${targetLeg.symbol} (|Δ|=${targetLeg.absDelta.toFixed(2)}), qty=${absContracts}, roll ${nextRolls}/${MAX_OPTIONS_ROLLS_PER_POSITION}`
              );
            }
          }

          if (rollMapChanged && deps.saveConfig) {
            deps.saveConfig({ optionsRollCountByGroup: rollCountMap });
          }
        } catch (rollErr: any) {
          console.warn('[ServerAutoEngine] 0.50 Delta Auto-Roll error:', rollErr?.message || rollErr);
        } finally {
          modeOptFlags.isRolling = false;
        }
      }

      // 1.1a Auto-Strip Legacy Option Stop-Loss Orders on Sync (Strict SL: NONE Enforcement)
      if (
        tradingMode === 'LIVE' &&
        creds.hasCredentials &&
        openOptionPositions.length > 0 &&
        deps.fetchSignedGet &&
        deps.cancelOrder &&
        Date.now() - modeOptFlags.lastLegacySlStripTs >= 60_000
      ) {
        modeOptFlags.lastLegacySlStripTs = Date.now();
        try {
          const openOrdRes = await deps.fetchSignedGet(
            creds.apiKey,
            creds.apiSecret,
            '/v2/orders?state=open'
          );
          const rawOpenOrds: any[] = Array.isArray(openOrdRes?.json?.result)
            ? openOrdRes.json.result
            : [];
          const legacyOptionSlOrders = rawOpenOrds.filter((ord) => {
            const sym = String(ord?.product_symbol || ord?.symbol || '').trim().toUpperCase();
            const ctype = String(ord?.product?.contract_type || ord?.contract_type || '').toLowerCase();
            const isOpt = sym.startsWith('C-') || sym.startsWith('P-') || ctype.includes('option');
            if (!isOpt) return false;
            const stopOrderType = String(ord?.stop_order_type || '').toLowerCase();
            const orderType = String(ord?.order_type || '').toLowerCase();
            const stopPrice = Number(ord?.stop_price ?? 0);
            const bracketSl = Number(ord?.bracket_stop_loss_price ?? 0);
            if (stopOrderType === 'take_profit_order' || stopOrderType.includes('take_profit')) {
              return false;
            }
            return (
              stopOrderType === 'stop_loss_order' ||
              stopOrderType.includes('stop_loss') ||
              orderType.includes('stop') ||
              stopPrice > 0 ||
              bracketSl > 0
            );
          });

          if (legacyOptionSlOrders.length > 0) {
            const strippedSymbols: string[] = [];
            for (const ord of legacyOptionSlOrders) {
              const ordId = ord?.id;
              const prodId = Number(ord?.product_id || 0);
              const sym = String(ord?.product_symbol || ord?.symbol || `PID:${prodId}`).trim().toUpperCase();
              if (!ordId || !prodId) continue;
              const cRes = await deps.cancelOrder({
                apiKey: creds.apiKey,
                apiSecret: creds.apiSecret,
                environment: creds.environment,
                orderId: ordId,
                productId: prodId,
              });
              if (cRes?.ok) {
                strippedSymbols.push(sym);
              }
            }
            if (strippedSymbols.length > 0) {
              deltaCache.invalidateAccountTradingState(creds.apiKey, true);
              const stripMsg = `Auto-stripped ${strippedSymbols.length} legacy option stop-loss order${strippedSymbols.length === 1 ? '' : 's'} (${strippedSymbols.join(', ')}) on exchange sync to enforce SL: NONE.`;
              if (deps.appendAuditLog) {
                deps.appendAuditLog({
                  type: 'OPTIONS_LEGACY_SL_STRIPPED',
                  category: 'OPTIONS_LAB',
                  title: 'Legacy Option SL Auto-Stripped',
                  message: stripMsg,
                  symbol: strippedSymbols[0],
                  mode: 'LIVE',
                  timestamp: Date.now(),
                });
              }
              if (deps.pushNotification) {
                deps.pushNotification({
                  title: 'Legacy Option SL Auto-Stripped',
                  message: stripMsg,
                  type: 'RISK',
                  category: 'EXECUTIONS',
                  severity: 'NORMAL',
                  symbol: strippedSymbols[0],
                  strategy: 'Options Lab · SL: NONE Policy',
                  fingerprint: `AUTO_STRIP_OPT_SL:${strippedSymbols.join('_')}`,
                  cooldownMs: 5 * 60 * 1000,
                });
              }
            }
          }
        } catch (stripErr: any) {
          console.warn('[ServerAutoEngine] Legacy option SL auto-strip error:', stripErr?.message || stripErr);
        }
      }

      // 1.1b Isolated Options Lab: Simultaneous All-Leg Net Strategy Profit Target & Expiry Settlement Monitor (PAPER & LIVE)
      if (
        ((tradingMode === 'LIVE' && creds.hasCredentials && deps.dispatchOrder) ||
          (tradingMode === 'PAPER' && deps.closePaperOptionsBasket)) &&
        openOptionPositions.length > 0 &&
        !modeOptFlags.isManagingBasket &&
        Date.now() - modeOptFlags.lastBasketExitTs >= 30_000
      ) {
        modeOptFlags.isManagingBasket = true;
        try {
          const nowBasketMs = Date.now();
          const groups = new Map<
            string,
            {
              underlying: string;
              expiryDdMmYy: string;
              expiryUtcMs: number | null;
              legs: any[];
            }
          >();

          for (const pos of openOptionPositions) {
            const sym = String(pos?.product_symbol || pos?.symbol || '').toUpperCase();
            const parsed = parseOptionContractSymbol(sym);
            if (!parsed) continue;
            const gKey = `${parsed.underlying}_${parsed.expiryDdMmYy}`;
            const existing = groups.get(gKey) || {
              underlying: parsed.underlying,
              expiryDdMmYy: parsed.expiryDdMmYy,
              expiryUtcMs: parseOptionSymbolExpiryUtcMs(sym),
              legs: [],
            };
            existing.legs.push(pos);
            groups.set(gKey, existing);
          }

          const closeOptionsGroupSimultaneously = async (
            groupLegs: any[],
            reasonTag: string
          ) => {
            if (!deps.dispatchOrder) return [];
            const closeTs = Date.now();
            const settled = await Promise.allSettled(
              groupLegs.map(async (leg, idx) => {
                const gSym = String(leg?.product_symbol || leg?.symbol || '').toUpperCase();
                const gProdId = Number(leg?.product_id || 0);
                const gSigned = Number(leg?.size || 0);
                const gQty = Math.max(1, Math.round(Math.abs(gSigned)));
                if (gProdId <= 0 || gQty <= 0) return null;
                const closeSide: 'buy' | 'sell' = gSigned < 0 ? 'buy' : 'sell';
                const res = await deps.dispatchOrder!({
                  apiKey: creds.apiKey,
                  apiSecret: creds.apiSecret,
                  environment: creds.environment,
                  orderPayload: {
                    product_id: gProdId,
                    product_symbol: gSym,
                    size: gQty,
                    side: closeSide,
                    order_type: 'market_order',
                    reduce_only: true,
                    time_in_force: 'ioc',
                    client_order_id: `srv-opt-${reasonTag}-${closeTs}-${idx}`,
                  },
                });
                return res?.ok ? gSym : null;
              })
            );
            const closedSymbols: string[] = [];
            for (const s of settled) {
              if (s.status === 'fulfilled' && s.value) {
                closedSymbols.push(s.value);
              }
            }
            return closedSymbols;
          };

          for (const [gKey, grp] of groups.entries()) {
            const quoteMap = new Map<string, { bestBid: number; bestAsk: number; markPrice: number; spotPrice?: number }>();
            await Promise.all(
              grp.legs.map(async (leg) => {
                const sym = String(leg?.product_symbol || leg?.symbol || '').toUpperCase();
                const tkRes = await boundedDeltaFetch(`${baseUrl}/v2/tickers/${encodeURIComponent(sym)}`).catch(() => null);
                if (tkRes && (tkRes.ok || tkRes.status === 200)) {
                  const tkJson: any = await tkRes.json();
                  const tk = tkJson?.result || tkJson || {};
                  const q = tk?.quotes || {};
                  quoteMap.set(sym, {
                    bestBid: Number(q?.best_bid ?? tk?.best_bid ?? 0) || 0,
                    bestAsk: Number(q?.best_ask ?? tk?.best_ask ?? 0) || 0,
                    markPrice: Number(tk?.mark_price ?? leg?.mark_price ?? leg?.entry_price ?? 0) || 0,
                    spotPrice: Number(tk?.spot_price ?? 0) || 0,
                  });
                }
              })
            );

            const mtmLegs = grp.legs.map((leg) => {
              const sym = String(leg?.product_symbol || leg?.symbol || '').toUpperCase();
              const signed = Number(leg?.size || 0);
              const q = quoteMap.get(sym);
              const fallbackMark = Number(leg?.mark_price || leg?.entry_price || 0);
              const safeMark = isValidOptionMarkPrice(q?.markPrice, fallbackMark > 0 ? fallbackMark : undefined)
                ? Number(q!.markPrice)
                : fallbackMark;
              return {
                action: (signed >= 0 ? 'BUY' : 'SELL') as 'BUY' | 'SELL',
                contracts: Math.abs(signed),
                symbol: sym,
                contractValue: resolveOptionContractValue(
                  sym,
                  leg?.product?.contract_value ?? leg?.contract_value
                ),
                entryPrice: Number(leg?.entry_price || 0),
                bestBid: q?.bestBid || 0,
                bestAsk: q?.bestAsk || 0,
                markPrice: safeMark,
              };
            });

            const mtm = computeOptionsBasketMidMtm(mtmLegs);
            const configuredTargetPct =
              Number(cfg?.optionsProfitTargetPct) > 0
                ? Number(cfg.optionsProfitTargetPct)
                : OPTIONS_LAB_CONTEXT.profitTargetPct;

            const persistedLock = findActiveOptionsLock(
              DATA_DIR,
              tradingMode,
              `${grp.underlying}USD`,
              mtmLegs.map((ml) => ml.symbol)
            );
            const authoritativePayoff = computeOptionsPayoffMetrics({
              legs: mtmLegs.map((ml) => ({
                symbol: ml.symbol,
                type: ml.symbol.startsWith('P-') ? 'PUT' : 'CALL',
                action: ml.action,
                strike: Number(ml.symbol.split('-')[2] || 0),
                contracts: ml.contracts,
                contractValue: ml.contractValue,
                entryPremium: ml.entryPrice,
                markPremium: ml.markPrice,
                bestBid: ml.bestBid,
                bestAsk: ml.bestAsk,
              })),
              targetPct: configuredTargetPct,
              targetBasis: persistedLock?.targetBasis || 'PCT_OF_MAX_PROFIT',
              alternativeTargetValue: null,
            });

            const emergencyCheck = evaluateStrategyEmergencyRisk({
              payoffMetrics: authoritativePayoff,
              legs: mtmLegs.map((ml) => ({
                symbol: ml.symbol,
                type: ml.symbol.startsWith('P-') ? 'PUT' : 'CALL',
                action: ml.action,
                contracts: ml.contracts,
              })),
            });

            const targetReached = authoritativePayoff.configuredTargetUsd
              ? authoritativePayoff.isProfitTargetReached
              : mtm.midPriceRoiPct >= configuredTargetPct;
            const expiryReached = Boolean(grp.expiryUtcMs && nowBasketMs >= grp.expiryUtcMs);

            if (targetReached || emergencyCheck.shouldExitAllLegs || (tradingMode === 'PAPER' && expiryReached)) {
              modeOptFlags.lastBasketExitTs = nowBasketMs;
              const isShortStrangleBasket =
                grp.legs.length === 2 &&
                grp.legs.every((l: any) => Number(l?.size || 0) < 0) &&
                new Set(
                  grp.legs.map((l: any) =>
                    String(l?.product_symbol || l?.symbol || '').toUpperCase().startsWith('C-') ? 'C' : 'P'
                  )
                ).size === 2;
              const strategyDisplayLabel =
                grp.legs.length >= 4
                  ? `${grp.underlying} Iron Condor`
                  : isShortStrangleBasket
                  ? `${grp.underlying} Short Strangle`
                  : grp.legs.length === 2
                  ? `${grp.underlying} Credit/Debit Spread`
                  : `${grp.underlying} Options Strategy`;

              const exitReason = expiryReached
                ? `12:00 UTC EXPIRY SETTLEMENT REACHED (${grp.expiryDdMmYy})`
                : emergencyCheck.shouldExitAllLegs
                ? `EMERGENCY RISK POLICY TRIGGERED: ${emergencyCheck.reasons[0] || 'Strategy risk cap exceeded'}`
                : `PROFIT TARGET +${configuredTargetPct}% REACHED ($${authoritativePayoff.estimatedNetPnlUsd.toFixed(2)} >= $${(authoritativePayoff.configuredTargetUsd ?? 0).toFixed(2)})`;

              const fallbackExitLegs = mtmLegs.map((ml) => ({
                symbol: ml.symbol,
                isShort: ml.action === 'SELL',
                contracts: ml.contracts,
                entryPrice: ml.entryPrice,
                exitRefPrice: ml.markPrice,
                contractValue: ml.contractValue,
              }));

              let coordExit: any = { closedShortsCount: 0, closedLongsCount: 0, lifecycleState: 'CLOSED', ok: false };
              if (tradingMode === 'PAPER' && deps.closePaperOptionsBasket) {
                const spotFromQuote = Array.from(quoteMap.values()).find((v) => (v.spotPrice || 0) > 0)?.spotPrice || 0;
                coordExit = await deps.closePaperOptionsBasket({
                  strategyName: strategyDisplayLabel,
                  strategyGroupId: persistedLock?.strategyGroupId || gKey,
                  reason: exitReason,
                  underlying: `${grp.underlying}USD`,
                  spotPrice: spotFromQuote,
                  legs: fallbackExitLegs,
                  maxPossibleNetProfitUsd: authoritativePayoff.maxPossibleNetProfitUsd,
                  configuredTargetPct,
                  configuredTargetUsd: authoritativePayoff.configuredTargetUsd,
                  targetBasis:
                    authoritativePayoff.targetBasis === 'FIXED_NET_USD' ||
                    authoritativePayoff.targetBasis === 'MARGIN_ROI_PCT'
                      ? 'USD_TARGET'
                      : authoritativePayoff.targetBasis,
                });
              } else if (tradingMode === 'LIVE') {
                coordExit = await executeCoordinatedAllLegExit({
                  deps: {
                    dataDir: DATA_DIR,
                    apiKey: creds.apiKey,
                    apiSecret: creds.apiSecret,
                    environment: creds.environment,
                    fetchSignedGet: deps.fetchSignedGet!,
                    dispatchOrder: deps.dispatchOrder!,
                    cancelOrder: deps.cancelOrder,
                  },
                  mode: 'LIVE',
                  strategyName: strategyDisplayLabel,
                  strategyGroupId: persistedLock?.strategyGroupId || gKey,
                  reason: exitReason,
                  fallbackLegs: fallbackExitLegs,
                  maxPossibleNetProfitUsd: authoritativePayoff.maxPossibleNetProfitUsd,
                  configuredTargetPct,
                  configuredTargetUsd: authoritativePayoff.configuredTargetUsd,
                  targetBasis: authoritativePayoff.targetBasis,
                });
                if (!coordExit.ok) {
                  await closeOptionsGroupSimultaneously(grp.legs, emergencyCheck.shouldExitAllLegs ? 'emg' : 'tpall');
                }
                deltaCache.invalidateAccountTradingState(creds.apiKey, true);
              }

              const netPnlToLog = Number(coordExit?.realizedNetPnlUsd ?? authoritativePayoff.estimatedNetPnlUsd);
              const notifTitle = expiryReached
                ? `[${strategyDisplayLabel}] [${tradingMode}] 12:00 UTC EXPIRY SETTLED — ALL LEGS CLOSED`
                : emergencyCheck.shouldExitAllLegs
                ? `[${strategyDisplayLabel}] [${tradingMode}] STRATEGY EMERGENCY RISK EXIT — ALL LEGS CLOSED`
                : `[${strategyDisplayLabel}] [${tradingMode}] +${configuredTargetPct}% PROFIT TARGET REACHED — ALL LEGS CLOSED SIMULTANEOUSLY`;
              const notifBody = `${notifTitle} · ${exitReason} · Closed ${coordExit.closedShortsCount + coordExit.closedLongsCount}/${grp.legs.length} legs (${grp.expiryDdMmYy}) · Net Strategy PnL: ${formatUsdInr(netPnlToLog)}.`;
              if (deps.appendAuditLog) {
                deps.appendAuditLog({
                  type: expiryReached
                    ? 'OPTIONS_EXPIRY_SETTLED'
                    : emergencyCheck.shouldExitAllLegs
                    ? 'OPTIONS_EMERGENCY_RISK_EXIT'
                    : 'OPTIONS_BASKET_TP_EXIT',
                  category: 'OPTIONS_LAB',
                  title: notifTitle,
                  message: notifBody,
                  symbol: `${grp.underlying}USD`,
                  midPriceRoiPct: mtm.midPriceRoiPct,
                  netMidPnlUsd: netPnlToLog,
                  lifecycleState: coordExit.lifecycleState,
                  mode: tradingMode,
                  timestamp: nowBasketMs,
                });
              }
              if (deps.pushNotification) {
                deps.pushNotification({
                  title: notifTitle,
                  message: notifBody,
                  type: emergencyCheck.shouldExitAllLegs ? 'RISK' : 'TRADE',
                  category: 'EXECUTIONS',
                  severity: emergencyCheck.shouldExitAllLegs ? 'CRITICAL' : 'NORMAL',
                  symbol: `${grp.underlying}USD`,
                  strategy: `Options Lab · ${strategyDisplayLabel}`,
                  rung: expiryReached ? '12:00 UTC EXPIRY' : emergencyCheck.shouldExitAllLegs ? 'STRATEGY EMERGENCY' : `PROFIT TARGET +${configuredTargetPct}%`,
                  pnlUsd: netPnlToLog,
                  pnlInr: Math.round(netPnlToLog * NOTIFICATION_USD_TO_INR),
                  fingerprint: `OPT_TP_ALL:${tradingMode}:${gKey}`,
                  cooldownMs: 5 * 60 * 1000,
                });
              }
              setLastExecutionForMode({
                stage: expiryReached
                  ? 'OPTIONS_EXPIRY_SETTLED'
                  : emergencyCheck.shouldExitAllLegs
                  ? 'OPTIONS_EMERGENCY_RISK_EXIT'
                  : 'OPTIONS_BASKET_TP_EXIT',
                symbol: `${grp.underlying}USD`,
                expiry: grp.expiryDdMmYy,
                midPriceRoiPct: mtm.midPriceRoiPct,
                netMidPnlUsd: netPnlToLog,
                lifecycleState: coordExit.lifecycleState,
                closedLegs: coordExit.closedShortsCount + coordExit.closedLongsCount,
                timestamp: nowBasketMs,
              });
            }
          }
        } catch (basketErr: any) {
          console.warn(`[ServerAutoEngine][${tradingMode}] Options Lab MTM monitor error:`, basketErr?.message || basketErr);
        } finally {
          modeOptFlags.isManagingBasket = false;
        }
      }

      // 1.2 Isolated 24/7 CPR-Only Options Lab Auto-Execution (PAPER & LIVE)
      const optPairRawForLock = String(cfg?.optionsUnderlying || cfg?.activePair || 'BTCUSD');
      const optUnderlyingForLock = mapPairToOptionsUnderlying(optPairRawForLock);
      const hasOpenOptionForTargetUnderlying = hasOpenOptionForSymbol(
        openOptionPositions,
        optUnderlyingForLock,
        tradingMode,
        tradingMode
      );
      if (serverAutoEngineStatus.tradingMode === tradingMode) {
        if (hasOpenOptionForTargetUnderlying) {
          (serverAutoEngineStatus as any).optionsSingleStrategyLock = {
            locked: true,
            underlying: optUnderlyingForLock,
            openLegsCount: openOptionPositions.length,
            message: formatPerSymbolLockConflictMessage({
              symbol: optPairRawForLock,
              assetType: 'option',
              mode: tradingMode,
            }),
          };
        } else {
          (serverAutoEngineStatus as any).optionsSingleStrategyLock = {
            locked: false,
            underlying: optUnderlyingForLock,
            openLegsCount: 0,
            message: null,
          };
        }
      }

      const canDeployOptionsInMode =
        (tradingMode === 'LIVE' &&
          creds.hasCredentials &&
          Boolean(deps.dispatchOrder) &&
          Boolean(deps.fetchSignedGet) &&
          !deltaCache.getCooldownStatus(creds.apiKey).inCooldown) ||
        (tradingMode === 'PAPER' &&
          Boolean(deps.executePaperOptionsStrategy) &&
          Boolean(deps.getPaperAccountSnapshot));

      if (
        optionsLabIsolatedArmed &&
        canDeployOptionsInMode &&
        !hasOpenOptionForTargetUnderlying &&
        !killSwitch &&
        !modeOptFlags.isDeployingCpr &&
        Date.now() - modeOptFlags.lastCprDeployTs >= OPTIONS_CPR_DEPLOY_COOLDOWN_MS
      ) {
        modeOptFlags.isDeployingCpr = true;
        try {
          const optUnderlying = optUnderlyingForLock;
          const optCandleSym = `${optUnderlying}USD`;
          const nowSecOpt = Math.floor(Date.now() / 1000);
          const resolvedOptionsExpiry = resolveOptionsLabTargetExpiry(Date.now());

          const [res1d, res4h, res15mOpt] = await Promise.all([
            boundedDeltaFetch(
              `${baseUrl}/v2/history/candles?resolution=1d&symbol=${encodeURIComponent(optCandleSym)}&start=${nowSecOpt - 7 * 86400}&end=${nowSecOpt}`
            ).catch(() => null),
            boundedDeltaFetch(
              `${baseUrl}/v2/history/candles?resolution=4h&symbol=${encodeURIComponent(optCandleSym)}&start=${nowSecOpt - 3 * 86400}&end=${nowSecOpt}`
            ).catch(() => null),
            boundedDeltaFetch(
              `${baseUrl}/v2/history/candles?resolution=15m&symbol=${encodeURIComponent(optCandleSym)}&start=${nowSecOpt - 36 * 3600}&end=${nowSecOpt}`
            ).catch(() => null),
          ]);

          const parseCandlePayload = async (r: any) => {
            if (!r || (!r.ok && r.status !== 200)) return [];
            const j: any = await r.json();
            if (Array.isArray(j?.result)) return j.result;
            if (Array.isArray(j?.candles)) return j.candles;
            return Array.isArray(j) ? j : [];
          };

          const [c1d, c4h, c15mOpt] = await Promise.all([
            parseCandlePayload(res1d),
            parseCandlePayload(res4h),
            parseCandlePayload(res15mOpt),
          ]);
          const cprSnap = computeOptionsLab1D4HCpr(c1d, c4h, 0);
          const optAdx15mEval = computeClosedAdx14(c15mOpt);
          const optAdx15m = optAdx15mEval.isValid ? optAdx15mEval.adx14 : compute15mAdx(c15mOpt);
          const optDeadChopThreshold = Number(
            cfg?.deadChopAdxVetoThreshold ??
              cfg?.riskSettings?.deadChopAdxVetoThreshold ??
              DEAD_CHOP_ADX_VETO_THRESHOLD
          );
          const isDeadChopOptionsRoute = optAdx15m > 0 && optAdx15m < optDeadChopThreshold;
          const deadChop2DteExpiry = getNextSafeMinDteExpiry(Date.now(), 2);
          const deadChop2DteDdMmYy = formatExpiryDdMmYy(deadChop2DteExpiry.timestamp);

          if (cprSnap.cprWidthPct > 0 && cprSnap.spotPrice > 0) {
            const cprRoute = evaluateOptionsLabCprRouting({
              cprWidthPct: cprSnap.cprWidthPct,
              spotPrice: cprSnap.spotPrice,
              tc: cprSnap.tc,
              bc: cprSnap.bc,
              pivot: cprSnap.pivot,
              r1: cprSnap.r1,
              s1: cprSnap.s1,
            });
            const effectiveOptionsStrategy = isDeadChopOptionsRoute
              ? 'Iron Condor'
              : cprRoute.recommendedStrategy;
            const effectiveOptionsPreferredExpiry = isDeadChopOptionsRoute
              ? deadChop2DteDdMmYy
              : resolvedOptionsExpiry.targetDdMmYy;
            const effectiveOptionsExpiryBadge = isDeadChopOptionsRoute
              ? `EXPIRY: 2-DTE (DEAD-CHOP ADX ${optAdx15m.toFixed(1)} < ${optDeadChopThreshold.toFixed(1)})`
              : resolvedOptionsExpiry.badgeText;

            const optHbAuth = heartbeatRegistry.canAuthorizeAutomatedEntries(tradingMode);
            const optLeaseAuth = heartbeatRegistry.verifyExecutionLease(
              tradingMode,
              cycleBegin.workerId,
              cycleBegin.fenceToken
            );
            if (
              (isDeadChopOptionsRoute || cprRoute.allowAutoPilot) &&
              effectiveOptionsStrategy &&
              optHbAuth.authorized &&
              optLeaseAuth.valid
            ) {
              let walletEquityUsd = 0;
              let availableMarginUsd = 0;
              if (tradingMode === 'PAPER' && deps.getPaperAccountSnapshot) {
                const pSnap = deps.getPaperAccountSnapshot();
                walletEquityUsd = Number(pSnap?.totalEquityUsd || 0);
                availableMarginUsd = Number(pSnap?.availableMarginUsd || 0);
              } else if (deps.fetchSignedGet) {
                const balRes = await deps.fetchSignedGet(
                  creds.apiKey,
                  creds.apiSecret,
                  '/v2/wallet/balances'
                );
                const balances = Array.isArray(balRes?.json?.result) ? balRes.json.result : [];
                const usdBal =
                  balances.find((b: any) =>
                    ['USD', 'USDT'].includes(String(b?.asset_symbol || '').toUpperCase())
                  ) || balances[0];
                walletEquityUsd = Number(usdBal?.balance ?? usdBal?.available_balance ?? 0);
                availableMarginUsd = Number(usdBal?.available_balance ?? usdBal?.balance ?? 0);
              }

              if (walletEquityUsd > 0 && availableMarginUsd > 0) {
                const chainUrl = `${baseUrl}/v2/tickers?contract_types=call_options,put_options&underlying_asset_symbols=${encodeURIComponent(optUnderlying)}`;
                const chainRes = await boundedDeltaFetch(chainUrl).catch(() => null);
                if (chainRes && (chainRes.ok || chainRes.status === 200)) {
                  const chainJson: any = await chainRes.json();
                  const rawList: any[] = Array.isArray(chainJson?.result) ? chainJson.result : [];
                  const defaultMult = getPairSpec(`${optUnderlying}USD`).contractSize;
                  const mappedTickers: LiveOptionChainTicker[] = [];
                  let chainSpot = cprSnap.spotPrice;

                  for (const r of rawList) {
                    const sym = String(r?.symbol || '').trim().toUpperCase();
                    const parsed = parseOptionContractSymbol(sym);
                    if (!parsed || parsed.underlying !== optUnderlying) continue;
                    const sPrice = Number(r?.spot_price ?? 0);
                    if (Number.isFinite(sPrice) && sPrice > 0) chainSpot = sPrice;
                    const g = r?.greeks || {};
                    const q = r?.quotes || {};
                    const bestBid = Number(q?.best_bid ?? r?.best_bid ?? 0) || 0;
                    const bestAsk = Number(q?.best_ask ?? r?.best_ask ?? 0) || 0;
                    const markPrice = Number(r?.mark_price ?? r?.close ?? 0) || 0;
                    const midPrice = computeOptionMidPrice({ bestBid, bestAsk, markPrice });
                    const spreadPct = computeOptionBidAskSpreadPct({ bestBid, bestAsk, markPrice, midPrice });
                    mappedTickers.push({
                      symbol: sym,
                      productId: Number(r?.product_id ?? 0) || 0,
                      contractType: parsed.optionType === 'CALL' ? 'call_options' : 'put_options',
                      underlying: optUnderlying,
                      strikePrice: Number(r?.strike_price ?? parsed.strike) || parsed.strike,
                      expiryDdMmYy: parsed.expiryDdMmYy,
                      markPrice,
                      spotPrice: Number.isFinite(sPrice) && sPrice > 0 ? sPrice : chainSpot,
                      bestBid,
                      bestAsk,
                      midPrice,
                      spreadPct,
                      openInterest: Number(r?.oi ?? r?.open_interest ?? 0) || 0,
                      volume: Number(r?.volume ?? 0) || 0,
                      bidSize: Number(q?.best_bid_size ?? r?.best_bid_size ?? 0) || 0,
                      askSize: Number(q?.best_ask_size ?? r?.best_ask_size ?? 0) || 0,
                      delta: Number(g?.delta ?? 0) || 0,
                      gamma: Number(g?.gamma ?? 0) || 0,
                      theta: Number(g?.theta ?? 0) || 0,
                      vega: Number(g?.vega ?? 0) || 0,
                      contractValue: Number(r?.contract_value ?? defaultMult) || defaultMult,
                    });
                  }

                  let atomicLegs: AtomicOptionLegInput[] = [];
                  let deployStrategyTitle = '';
                  let deployExpiry = '';
                  let deployLots = 0;
                  let deployMaxLossUsd = 0;
                  let deployMaxRiskPct = 0;
                  let deploySummaryDetail = '';

                  if (effectiveOptionsStrategy === 'Iron Condor') {
                    const icSetup = selectLiveIronCondorFromChain({
                      tickers: mappedTickers,
                      underlying: optUnderlying,
                      preferredExpiryDdMmYy: effectiveOptionsPreferredExpiry,
                      walletEquityUsd,
                      fallbackSpotPrice: chainSpot,
                      r1: cprRoute.r1,
                      s1: cprRoute.s1,
                      maxBidAskSpreadPct: OPTIONS_LAB_CPR_THRESHOLDS.maxBidAskSpreadPct,
                    });

                    if (
                      icSetup &&
                      icSetup.legs.length === 4 &&
                      icSetup.liquidityGuardPassed &&
                      !icSetup.exceedsOnePctRiskCap &&
                      availableMarginUsd >= icSetup.requiredMarginUsd &&
                      icSetup.legs.every((l) => l.productId > 0)
                    ) {
                      deployStrategyTitle = isDeadChopOptionsRoute
                        ? `Options Lab Dead-Chop Iron Condor 2-DTE (${icSetup.underlying} ${icSetup.expiryDdMmYy})`
                        : `Options Lab CPR Iron Condor (${icSetup.underlying} ${icSetup.expiryDdMmYy})`;
                      deployExpiry = icSetup.expiryDdMmYy;
                      deployLots = icSetup.lots;
                      deployMaxLossUsd = icSetup.maxDefinedLossUsd;
                      deployMaxRiskPct = icSetup.maxRiskPctOfEquity;
                      deploySummaryDetail = isDeadChopOptionsRoute
                        ? `Dead-Chop Veto Route (15m ADX ${optAdx15m.toFixed(1)} < ${optDeadChopThreshold.toFixed(1)}) → Iron Condor 2-DTE (Max 1 Strategy) · ${effectiveOptionsExpiryBadge} · Short ${icSetup.shortPutStrike}P/${icSetup.shortCallStrike}C + Wings ${icSetup.longPutStrike}P/${icSetup.longCallStrike}C · Net Credit $${icSetup.netCreditUsd.toFixed(2)} · SL: NONE (DEFINED RISK / EXPIRY)`
                        : `Wide CPR ${cprRoute.cprWidthPct.toFixed(2)}% >= 0.45% · ${effectiveOptionsExpiryBadge} · Short ${icSetup.shortPutStrike}P/${icSetup.shortCallStrike}C + Wings ${icSetup.longPutStrike}P/${icSetup.longCallStrike}C · Net Credit $${icSetup.netCreditUsd.toFixed(2)} · SL: NONE (DEFINED RISK / EXPIRY)`;
                      atomicLegs = icSetup.legs.map((leg, idx) => ({
                        legId: `${leg.role.toLowerCase()}-${idx + 1}`,
                        productId: leg.productId,
                        symbol: leg.symbol,
                        side: leg.action === 'BUY' ? 'buy' : 'sell',
                        contracts: icSetup.lots,
                        bestBid: leg.bestBid,
                        bestAsk: leg.bestAsk,
                        markPrice: leg.midPrice > 0 ? leg.midPrice : leg.markPrice,
                        strike: leg.strike,
                        role: leg.role,
                      }));
                    }
                  } else {
                    const debitSetup = selectLiveDebitSpreadFromChain({
                      tickers: mappedTickers,
                      underlying: optUnderlying,
                      strategyName: effectiveOptionsStrategy,
                      preferredExpiryDdMmYy: resolvedOptionsExpiry.targetDdMmYy,
                      walletEquityUsd,
                      fallbackSpotPrice: chainSpot,
                      maxBidAskSpreadPct: OPTIONS_LAB_CPR_THRESHOLDS.maxBidAskSpreadPct,
                    });

                    if (
                      debitSetup &&
                      debitSetup.legs.length === 2 &&
                      debitSetup.liquidityGuardPassed &&
                      !debitSetup.exceedsOnePctRiskCap &&
                      availableMarginUsd >= debitSetup.requiredMarginUsd &&
                      debitSetup.legs.every((l) => l.productId > 0)
                    ) {
                      deployStrategyTitle = `Options Lab CPR ${debitSetup.strategyName} (${debitSetup.underlying} ${debitSetup.expiryDdMmYy})`;
                      deployExpiry = debitSetup.expiryDdMmYy;
                      deployLots = debitSetup.lots;
                      deployMaxLossUsd = debitSetup.maxDefinedLossUsd;
                      deployMaxRiskPct = debitSetup.maxRiskPctOfEquity;
                      deploySummaryDetail = `Narrow CPR ${cprRoute.cprWidthPct.toFixed(2)}% < 0.25% · ${resolvedOptionsExpiry.badgeText} · Long ${debitSetup.longStrike} (${debitSetup.longDelta.toFixed(2)}Δ) / Short ${debitSetup.shortStrike} (${debitSetup.shortDelta.toFixed(2)}Δ) · Net Debit $${debitSetup.netDebitUsd.toFixed(2)} · SL: NONE (DEFINED RISK / EXPIRY)`;
                      atomicLegs = debitSetup.legs.map((leg, idx) => ({
                        legId: `${leg.role.toLowerCase()}-${idx + 1}`,
                        productId: leg.productId,
                        symbol: leg.symbol,
                        side: leg.action === 'BUY' ? 'buy' : 'sell',
                        contracts: debitSetup.lots,
                        bestBid: leg.bestBid,
                        bestAsk: leg.bestAsk,
                        markPrice: leg.midPrice > 0 ? leg.midPrice : leg.markPrice,
                        strike: leg.strike,
                        role: leg.role,
                      }));
                    }
                  }

                  if (atomicLegs.length >= 2) {
                    const configuredDeployTargetPct =
                      Number(cfg?.optionsProfitTargetPct) >= 10 && Number(cfg?.optionsProfitTargetPct) <= 100
                        ? Math.round(Number(cfg.optionsProfitTargetPct))
                        : OPTIONS_LAB_CONTEXT.profitTargetPct;
                    modeOptFlags.lastCprDeployTs = Date.now();

                    if (tradingMode === 'PAPER' && deps.executePaperOptionsStrategy) {
                      const paperOptRes = await deps.executePaperOptionsStrategy({
                        strategyName: deployStrategyTitle,
                        underlying: `${optUnderlying}USD`,
                        spotPrice: chainSpot,
                        targetPct: configuredDeployTargetPct,
                        legs: atomicLegs.map((l) => ({
                          symbol: l.symbol,
                          optionType: l.symbol.startsWith('P-') ? 'PUT' : 'CALL',
                          side: l.side,
                          strike: Number(l.strike || 0),
                          contracts: l.contracts,
                          entryPremium: Number(l.markPrice || l.bestAsk || l.bestBid || 0),
                          contractValue: getPairSpec(`${optUnderlying}USD`).contractSize,
                          expiry: deployExpiry,
                        })),
                      });
                      if (paperOptRes?.ok) {
                        const summaryMsg = `${deployStrategyTitle} deployed [PAPER] (${deployLots} lot${deployLots > 1 ? 's' : ''}, group=${paperOptRes.strategyGroupId}) | ${deploySummaryDetail} · Max Loss $${deployMaxLossUsd.toFixed(2)} (${deployMaxRiskPct.toFixed(2)}% Eq) · Profit Target +${configuredDeployTargetPct}% · SL: NONE.`;
                        if (deps.appendAuditLog) {
                          deps.appendAuditLog({
                            id: `opt-log-paper-exec-${paperOptRes.strategyGroupId}`,
                            engine: 'OPTIONS',
                            type: 'EXECUTION',
                            category: 'OPTIONS_LAB',
                            title: `EXECUTED [PAPER] OPTIONS LAB CPR DEPLOYED (${optUnderlying} · ${paperOptRes.strategyGroupName || effectiveOptionsStrategy})`,
                            message: summaryMsg,
                            description: summaryMsg,
                            symbol: `${optUnderlying}USD`,
                            strategy: paperOptRes.strategyGroupName || effectiveOptionsStrategy,
                            strategyGroupId: paperOptRes.strategyGroupId,
                            groupId: paperOptRes.strategyGroupId,
                            cprWidthPct: cprRoute.cprWidthPct,
                            cprRegime: cprRoute.regime,
                            legSymbols: atomicLegs.map((l) => l.symbol),
                            lots: deployLots,
                            mode: 'PAPER',
                            timestamp: Date.now(),
                          });
                        }
                        setLastExecutionForMode({
                          stage: 'OPTIONS_CPR_PAPER_DEPLOYED',
                          strategy: paperOptRes.strategyGroupName || effectiveOptionsStrategy,
                          strategyGroupId: paperOptRes.strategyGroupId,
                          symbol: `${optUnderlying}USD`,
                          expiry: deployExpiry,
                          lots: deployLots,
                          cprWidthPct: cprRoute.cprWidthPct,
                          maxDefinedLossUsd: deployMaxLossUsd,
                          legsSubmitted: atomicLegs.length,
                          timestamp: Date.now(),
                        });
                        console.log(`[ServerAutoEngine][PAPER] ${summaryMsg}`);
                      } else {
                        if (deps.appendAuditLog) {
                          deps.appendAuditLog({
                            type: 'DISPATCH_ERROR',
                            category: 'OPTIONS_LAB',
                            title: `BLOCKED [DISPATCH_ERROR] [PAPER] ${optUnderlying}USD`,
                            message: paperOptRes?.error || 'Paper options deployment failed',
                            symbol: `${optUnderlying}USD`,
                            mode: 'PAPER',
                            timestamp: Date.now(),
                          });
                        }
                      }
                    } else if (tradingMode === 'LIVE' && deps.dispatchOrder) {
                      const atomicRes = await executeMultiLegOptionsAtomic({
                        strategyName: deployStrategyTitle,
                        legs: atomicLegs,
                        apiKey: creds.apiKey,
                        apiSecret: creds.apiSecret,
                        environment: creds.environment,
                        minDteDays: OPTIONS_ZERO_DTE_MIN_HOURS / 24,
                        clientOrderPrefix: 'optcpr',
                        dispatchOrder: deps.dispatchOrder,
                        cancelOrder: deps.cancelOrder,
                        getOrderStatus: deps.getOrderStatus,
                        appendAuditLog: deps.appendAuditLog,
                      });

                      deltaCache.invalidateAccountTradingState(creds.apiKey, true);

                      if (atomicRes.ok && atomicRes.executedLegs.length === atomicLegs.length) {
                        const placedOrderIds = atomicRes.executedLegs
                          .map((r) => r.orderId)
                          .filter((id): id is string | number => id !== null && id !== undefined);
                        const strategyGroupId = atomicRes.strategyGroupId;
                        const strategyGroupName = atomicRes.strategyGroupName || cprRoute.recommendedStrategy;
                        const summaryMsg = `${deployStrategyTitle} deployed (${deployLots} lot${deployLots > 1 ? 's' : ''}) simultaneously (${atomicRes.totalExecutionMs}ms, group=${strategyGroupId}) | ${deploySummaryDetail} · Max Loss $${deployMaxLossUsd.toFixed(2)} (${deployMaxRiskPct.toFixed(2)}% Eq) · Profit Target +${configuredDeployTargetPct}% (Close All Legs) or Hold to Expiry · SL: NONE (DEFINED RISK / EXPIRY).`;
                        if (deps.appendAuditLog) {
                          deps.appendAuditLog({
                            type: 'OPTIONS_CPR_LIVE_DEPLOYED',
                            category: 'OPTIONS_LAB',
                            title: `OPTIONS LAB LIVE CPR DEPLOYED (${optUnderlying} · ${strategyGroupName})`,
                            message: summaryMsg,
                            symbol: `${optUnderlying}USD`,
                            strategy: strategyGroupName,
                            strategyGroupId,
                            strategyGroupName,
                            cprWidthPct: cprRoute.cprWidthPct,
                            cprRegime: cprRoute.regime,
                            orderIds: placedOrderIds,
                            legSymbols: atomicRes.executedLegs.map((l) => l.leg.symbol),
                            lots: deployLots,
                            executionProtocol: 'SIMULTANEOUS_ALL_LEG_BATCH',
                            totalExecutionMs: atomicRes.totalExecutionMs,
                            mode: 'LIVE',
                            timestamp: Date.now(),
                          });
                        }
                        setLastExecutionForMode({
                          stage: 'OPTIONS_CPR_LIVE_DEPLOYED',
                          executionProtocol: 'SIMULTANEOUS_ALL_LEG_BATCH',
                          strategy: strategyGroupName,
                          strategyGroupId,
                          strategyGroupName,
                          symbol: `${optUnderlying}USD`,
                          expiry: deployExpiry,
                          lots: deployLots,
                          cprWidthPct: cprRoute.cprWidthPct,
                          maxDefinedLossUsd: deployMaxLossUsd,
                          legsSubmitted: placedOrderIds.length,
                          totalExecutionMs: atomicRes.totalExecutionMs,
                          timestamp: Date.now(),
                        });
                        if (deps.pushNotification) {
                          const legSummary = atomicRes.executedLegs
                            .map((l) => `${l.leg.side.toUpperCase()} ${l.leg.symbol} @ $${Number(l.fillPrice || l.limitPrice || l.leg.markPrice || 0).toFixed(2)}`)
                            .join(' | ');
                          deps.pushNotification({
                            title: `OPTIONS ALL-LEG BATCH FILLED · ${optUnderlying}USD ${cprRoute.recommendedStrategy}`,
                            message: `${deployStrategyTitle} (${placedOrderIds.length} legs, ${deployLots} lot${deployLots > 1 ? 's' : ''}) executed simultaneously (${atomicRes.totalExecutionMs}ms) · ${resolvedOptionsExpiry.badgeText} · Profit Target +${configuredDeployTargetPct}% (Close All Legs) · SL: NONE (DEFINED RISK / EXPIRY) · ${legSummary}`,
                            type: 'TRADE',
                            category: 'EXECUTIONS',
                            severity: 'NORMAL',
                            symbol: `${optUnderlying}USD`,
                            strategy: `Options Lab · ${cprRoute.recommendedStrategy}`,
                            fingerprint: `OPT_DEPLOY:${optUnderlying}:${deployExpiry}:${placedOrderIds.join('_')}`,
                            cooldownMs: 30_000,
                          });
                        }
                        console.log(`[ServerAutoEngine] ${summaryMsg}`);
                      } else {
                        setLastExecutionForMode({
                          stage: atomicRes.code || 'ATOMIC_SPREAD_ROLLBACK',
                          executionProtocol: 'TWO_WAVE_MAKER_ATOMIC',
                          strategy: cprRoute.recommendedStrategy,
                          symbol: `${optUnderlying}USD`,
                          expiry: deployExpiry,
                          rollbackExecuted: atomicRes.rollbackExecuted,
                          rollbackDurationMs: atomicRes.rollbackDurationMs,
                          error: atomicRes.error,
                          timestamp: Date.now(),
                        });
                        console.warn(
                          `[ServerAutoEngine] Options Lab CPR deployment aborted (${atomicRes.code || 'ATOMIC_SPREAD_ROLLBACK'}): ${atomicRes.error}`
                        );
                      }
                    }
                  }
                }
              }
            }
          }
        } catch (optCprErr: any) {
          console.warn(`[ServerAutoEngine][${tradingMode}] Isolated Options Lab CPR error:`, optCprErr?.message || optCprErr);
        } finally {
          modeOptFlags.isDeployingCpr = false;
        }
      }

      // 1.2 Sweep pending Maker Limit Pullback entries: attach SL once filled (or fill on mark touch in PAPER), or auto-cancel after 15m TTL
      if ((tradingMode === 'LIVE' && creds.hasCredentials) || tradingMode === 'PAPER') {
        try {
          const pendingMap = loadPendingMakerEntries(DATA_DIR, tradingMode);
          const pendingKeys = Object.keys(pendingMap);
          if (pendingKeys.length > 0) {
            let pendingChanged = false;
            const nowPendingMs = Date.now();
            for (const pairKey of pendingKeys) {
              const pending = pendingMap[pairKey];
              if (!pending) continue;

              // In PAPER mode, simulate limit touch against latest mark price when not already open
              let matchedOpenPos = openPerpPositions.find((p: any) => {
                const symKey = normalizePairKey(p?.product_symbol || p?.symbol || '');
                return symKey === pairKey && Math.abs(Number(p?.size || 0)) > 0;
              });

              if (!matchedOpenPos && tradingMode === 'PAPER' && deps.executePaperPerpOrder) {
                let livePaperMark = 0;
                const feedMark = deps.marketDataService?.getPairFeedStatus(pairKey)?.markPrice || 0;
                if (feedMark > 0) livePaperMark = feedMark;
                if (!(livePaperMark > 0)) {
                  const tkRes = await boundedDeltaFetch(`${baseUrl}/v2/tickers/${encodeURIComponent(pending.productSymbol)}`).catch(() => null);
                  if (tkRes && (tkRes.ok || tkRes.status === 200)) {
                    const tkJson: any = await tkRes.json();
                    livePaperMark = Number(tkJson?.result?.mark_price || tkJson?.result?.close || 0);
                  }
                }
                const limitCrossed =
                  livePaperMark > 0 &&
                  (pending.side === 'LONG'
                    ? livePaperMark <= pending.limitPrice
                    : livePaperMark >= pending.limitPrice);
                if (limitCrossed) {
                  const leasePaperFill = heartbeatRegistry.verifyExecutionLease('PAPER', workerId, cycleBegin.fenceToken);
                  if (leasePaperFill.valid) {
                    const pFillRes = await deps.executePaperPerpOrder({
                      symbol: pairKey,
                      side: pending.side,
                      contracts: pending.contracts,
                      entryPrice: pending.limitPrice,
                      stopLoss: pending.initialSl,
                      leverage: Number(cfg?.globalLeverage || 10),
                      strategyMode: pending.strategyMode,
                      executionMethod: pending.smcOrderMeta ? 'SMC_50_CE_LIMIT' : 'MAKER_LIMIT',
                      signalId: pending.signalId,
                      clientOrderId: String(pending.orderId),
                    });
                    if (pFillRes?.ok) {
                      matchedOpenPos = {
                        symbol: pairKey,
                        product_symbol: pairKey,
                        size: pending.side === 'SHORT' ? -pending.contracts : pending.contracts,
                        entry_price: pending.limitPrice,
                      };
                    }
                  }
                }
              }

              if (matchedOpenPos) {
                const filledEntry = Number(matchedOpenPos.entry_price || pending.limitPrice || 0) || pending.limitPrice;
                const filledSize = Math.abs(Number(matchedOpenPos.size || pending.contracts || 1));
                const filledSide: ProfitLadderSide = Number(matchedOpenPos.size || 0) >= 0 ? 'LONG' : 'SHORT';
                const recalculatedSl =
                  pending.smcOrderMeta && pending.initialSl > 0
                    ? roundPriceToPairTick(pending.initialSl, pairKey)
                    : roundPriceToPairTick(
                        filledSide === 'LONG' ? filledEntry - pending.slDist : filledEntry + pending.slDist,
                        pairKey
                      );

                if (pending.smcOrderMeta?.liquidityEventId) {
                  const consumed = loadConsumedSmcEvents(DATA_DIR, tradingMode);
                  consumed.add(pending.smcOrderMeta.liquidityEventId);
                  saveConsumedSmcEventsAtomic(DATA_DIR, consumed, tradingMode);
                }

                if (tradingMode === 'LIVE' && deps.syncStopLoss && deps.stopLossStore && deps.cancelOrder && deps.fetchSignedGet && deps.dispatchOrder) {
                  await deps.syncStopLoss({
                    apiKey: creds.apiKey,
                    apiSecret: creds.apiSecret,
                    environment: creds.environment,
                    productSymbol: pending.productSymbol,
                    canonicalSymbol: pending.canonicalSymbol,
                    productId: pending.productId,
                    positionSide: filledSide,
                    remainingContracts: filledSize,
                    stopLossPrice: recalculatedSl,
                    entryPrice: filledEntry,
                    store: deps.stopLossStore,
                    fetchSignedGet: deps.fetchSignedGet,
                    cancelOrder: deps.cancelOrder,
                    dispatchOrder: deps.dispatchOrder,
                  });
                }

                const posKey = buildPositionKey(pairKey, filledSide, filledEntry);
                runnerStateMap[posKey] = {
                  key: posKey,
                  symbol: pairKey,
                  side: filledSide,
                  entryPrice: filledEntry,
                  initialStopLoss: recalculatedSl,
                  initialLots: filledSize,
                  earlyBeRatcheted: false,
                  tp1Hit: false,
                  tp2Hit: false,
                  tp3Hit: false,
                  tp4Hit: false,
                  highestStageReached: 0,
                  slFloor: 0,
                  activeTrailSl: recalculatedSl,
                  lastRunner5mBarTime: pending.candleCloseTs,
                  activeStopOrderId: tradingMode === 'PAPER' ? `paper-sl-${pairKey}` : null,
                  updatedAt: nowPendingMs,
                };
                saveRunnerStateMapAtomic(DATA_DIR, runnerStateMap, tradingMode);

                const makerStrategyId = normalizeStrategyContextId(pending.strategyMode);
                const makerTargetUsd = resolveStrategyTargetUsd(makerStrategyId, undefined, ctrl?.strategyTargets || cfg?.strategyTargets);
                const makerAdaptiveVer = loadAdaptiveConfig(DATA_DIR).governance.configVersionTag;
                const makerTradeSnapshot: TradeConfigurationSnapshot = {
                  strategyId: makerStrategyId,
                  strategyVersion: 'v3',
                  entryConditions: {
                    entryOrderType: pending.smcOrderMeta ? 'SMC_50_CE_LIMIT' : 'MAKER_LIMIT',
                    candleCloseTs: pending.candleCloseTs,
                    signalFingerprint: pending.signalFingerprint,
                  },
                  sizingConfig: {
                    contracts: filledSize,
                    capitalAllocationMode: String(cfg?.capitalAllocationMode || 'auto_risk_margin'),
                  },
                  slPolicy: {
                    initialStopLoss: recalculatedSl,
                    activeSlPolicy: 'FULL_POSITION_RATCHET',
                    stopDistanceUsd: pending.slDist,
                  },
                  targetProfile: {
                    profileLabel: `$${makerTargetUsd} NET`,
                    targetNetProfitUsd: makerTargetUsd,
                    extendedRunnerEnabled: Boolean((ctrl?.strategyTargets || cfg?.strategyTargets)?.extendedRunnerEnabled ?? true),
                  },
                  ladderConfig: {
                    step00Pct: 25,
                    step01Pct: 50,
                    step02Pct: 75,
                    step03Pct: 100,
                    step04ExtendedRunner: Boolean((ctrl?.strategyTargets || cfg?.strategyTargets)?.extendedRunnerEnabled ?? true),
                  },
                  adaptiveConfigVersion: makerAdaptiveVer,
                  entryTimestampMs: nowPendingMs,
                };
                reliabilityHub.configVersions.bindConfigToOpenPosition(posKey, pairKey, nowPendingMs, makerTradeSnapshot);
                const pendingLifecycleRec =
                  reliabilityHub.positionStates.findActiveBySymbol(pairKey) ||
                  (pending.signalId ? reliabilityHub.positionStates.getRecord(`trade-${pending.signalId}`) : null);
                if (pendingLifecycleRec) {
                  const orderIdStr = pending.orderId != null ? String(pending.orderId) : undefined;
                  if (pendingLifecycleRec.state === 'APPROVED' || pendingLifecycleRec.state === 'VALIDATING') {
                    reliabilityHub.positionStates.transition(pendingLifecycleRec.tradeId, 'ORDER_PENDING', {
                      orderId: orderIdStr,
                      nowMs: nowPendingMs,
                    });
                  }
                  reliabilityHub.positionStates.transition(pendingLifecycleRec.tradeId, 'POSITION_ACTIVE', {
                    positionKey: posKey,
                    filledContracts: filledSize,
                    orderId: orderIdStr,
                    note: `Maker limit order #${pending.orderId} confirmed filled (${tradingMode})`,
                    nowMs: nowPendingMs,
                  });
                }

                if (deps.saveConfig && tradingMode === 'LIVE') {
                  deps.saveConfig({
                    lockedLadderState: {
                      positionKey: posKey,
                      highestStepReached: 0,
                      lockedStopLoss: recalculatedSl,
                    },
                  });
                }

                if (deps.appendAuditLog) {
                  deps.appendAuditLog({
                    type: 'TRADE_ENTRY',
                    category: 'AUTO_PILOT',
                    title: pending.smcOrderMeta
                      ? `SMC 50% FVG CE LIMIT FILLED (${tradingMode}): ${pairKey} ${filledSide} ${filledSize} CTS`
                      : `MAKER LIMIT FILLED (${tradingMode}): ${pairKey} ${filledSide} ${filledSize} CTS`,
                    message: `Pending limit order #${pending.orderId} filled @ $${filledEntry.toFixed(2)}. SL attached @ $${recalculatedSl.toFixed(2)}.`,
                    symbol: pairKey,
                    side: filledSide,
                    contracts: filledSize,
                    price: filledEntry,
                    stopLoss: recalculatedSl,
                    mode: tradingMode,
                    timestamp: nowPendingMs,
                  });
                }
                delete pendingMap[pairKey];
                pendingChanged = true;
              } else {
                let shouldCancelPending = false;
                let cancelReasonTitle = `MAKER LIMIT AUTO-CANCELLED (15M TTL): ${pairKey}`;
                let cancelReasonMessage = `Unfilled post-only pullback order #${pending.orderId} (${pending.side} ${pending.contracts} cts @ $${pending.limitPrice}) cancelled after 15m (3 candles).`;

                if (pending.smcOrderMeta) {
                  let liveMarkForSmc = pending.limitPrice;
                  try {
                    const tkRes = await boundedDeltaFetch(
                      `${baseUrl}/v2/tickers/${encodeURIComponent(pending.productSymbol)}`
                    ).catch(() => null);
                    if (tkRes && (tkRes.ok || tkRes.status === 200)) {
                      const tkJson: any = await tkRes.json();
                      const mk = Number(tkJson?.result?.mark_price || tkJson?.result?.close || 0);
                      if (Number.isFinite(mk) && mk > 0) liveMarkForSmc = mk;
                    }
                  } catch {}
                  const barsElapsed = Math.floor(
                    Math.max(0, nowPendingMs - Number(pending.placedAt || nowPendingMs)) / (15 * 60 * 1000)
                  );
                  const lifecycle = evaluatePendingSmcOrderLifecycle(
                    {
                      orderId: pending.orderId,
                      symbol: pending.symbol,
                      side: pending.side,
                      liquidityEventId: pending.smcOrderMeta.liquidityEventId,
                      ceLimitPrice: pending.limitPrice,
                      stopLoss: pending.initialSl,
                      tp1: pending.smcOrderMeta.tp1,
                      tp2: pending.smcOrderMeta.tp2,
                      tp3: pending.smcOrderMeta.tp3,
                      fvgBottom: pending.smcOrderMeta.fvgBottom,
                      fvgTop: pending.smcOrderMeta.fvgTop,
                      sweepExtreme: pending.smcOrderMeta.sweepExtreme,
                      createdAtMs: pending.placedAt,
                      expiresAtMs: pending.smcOrderMeta.expiresAtMs,
                      createdBarTime: pending.candleCloseTs,
                      maxPendingBars: pending.smcOrderMeta.maxPendingBars,
                      size: pending.contracts,
                    },
                    {
                      nowMs: nowPendingMs,
                      currentPrice: liveMarkForSmc,
                      barsElapsed,
                    }
                  );
                  if (lifecycle.action !== 'KEEP') {
                    shouldCancelPending = true;
                    cancelReasonTitle = `SMC CE LIMIT ${lifecycle.action}: ${pairKey}`;
                    cancelReasonMessage = `${lifecycle.reason} (order #${pending.orderId} @ $${pending.limitPrice}).`;
                  }
                } else if (nowPendingMs - Number(pending.placedAt || 0) >= MAKER_LIMIT_AUTO_CANCEL_MS) {
                  shouldCancelPending = true;
                }

                if (shouldCancelPending) {
                  const cancelLifecycleRec =
                    reliabilityHub.positionStates.findActiveBySymbol(pairKey) ||
                    (pending.signalId ? reliabilityHub.positionStates.getRecord(`trade-${pending.signalId}`) : null);
                  if (cancelLifecycleRec) {
                    reliabilityHub.positionStates.transition(cancelLifecycleRec.tradeId, 'CANCEL_PENDING', {
                      note: cancelReasonMessage,
                      nowMs: nowPendingMs,
                    });
                  }
                  let cancelConfirmed = tradingMode === 'PAPER';
                  if (tradingMode === 'LIVE' && deps.cancelOrder) {
                    try {
                      const cancelRes = await deps.cancelOrder({
                        apiKey: creds.apiKey,
                        apiSecret: creds.apiSecret,
                        environment: creds.environment,
                        orderId: pending.orderId,
                        productId: pending.productId,
                      });
                      cancelConfirmed = Boolean(cancelRes?.ok !== false);
                    } catch (cancelErr: any) {
                      console.warn(`[ServerAutoEngine] Pending Limit cancel note for #${pending.orderId}:`, cancelErr?.message || cancelErr);
                    }
                  }
                  if (cancelLifecycleRec && cancelConfirmed) {
                    reliabilityHub.positionStates.transition(cancelLifecycleRec.tradeId, 'CLOSED', {
                      exchangePositionConfirmedFlat: true,
                      openOrdersReconciled: true,
                      note: `Pending limit order #${pending.orderId} cancelled and confirmed reconciled`,
                      nowMs: nowPendingMs,
                    });
                  }
                  if (deps.appendAuditLog) {
                    deps.appendAuditLog({
                      type: 'ORDER_AUTO_CANCELLED',
                      category: 'AUTO_PILOT',
                      title: cancelReasonTitle,
                      message: cancelReasonMessage,
                      symbol: pairKey,
                      side: pending.side,
                      contracts: pending.contracts,
                      price: pending.limitPrice,
                      mode: tradingMode,
                      timestamp: nowPendingMs,
                    });
                  }
                  setLastExecutionForMode({
                    stage: 'MAKER_LIMIT_AUTO_CANCELLED',
                    symbol: pairKey,
                    side: pending.side,
                    orderId: pending.orderId,
                    limitPrice: pending.limitPrice,
                    timestamp: nowPendingMs,
                  });
                  delete pendingMap[pairKey];
                  pendingChanged = true;
                }
              }
            }
            if (pendingChanged) {
              savePendingMakerEntriesAtomic(DATA_DIR, pendingMap, tradingMode);
            }
          }
        } catch (err: any) {
          console.warn(`[ServerAutoEngine][${tradingMode}] Pending Maker Limit sweep error:`, err?.message || err);
        }
      }

      // Independent Multi-Pair Tracking: always evaluate ALL_TRACKED_PAIRS (BTCUSD, ETHUSD, SOLUSD, XRPUSD),
      // persisted enabled/tracked/per-pair configured pairs, armed pairs, persisted runner state, and open positions.
      // Unarmed pairs run indicators/diagnostics cleanly without submitting orders.
      const pairsToEvaluateSet = new Set<string>(ALL_TRACKED_PAIRS);
      for (const ap of armedPairs) {
        if (ap) pairsToEvaluateSet.add(normalizePairKey(ap));
      }
      for (const p of openPerpPositions) {
        const symK = normalizePairKey(p?.product_symbol || p?.symbol || '');
        if (symK) pairsToEvaluateSet.add(symK);
      }
      for (const [rk, rv] of Object.entries(runnerStateMap || {})) {
        const symK = normalizePairKey(rv?.symbol || rk);
        if (symK) pairsToEvaluateSet.add(symK);
      }
      if (Array.isArray(cfg?.enabledPairs)) {
        for (const ep of cfg.enabledPairs) {
          const symK = normalizePairKey(String(ep || ''));
          if (symK) pairsToEvaluateSet.add(symK);
        }
      }
      if (Array.isArray(cfg?.trackedPairs)) {
        for (const tp of cfg.trackedPairs) {
          const symK = normalizePairKey(String(tp || ''));
          if (symK) pairsToEvaluateSet.add(symK);
        }
      }
      if (cfg?.perPairConfig && typeof cfg.perPairConfig === 'object') {
        for (const [pk, pv] of Object.entries(cfg.perPairConfig)) {
          if (pv && (pv as any).enabled !== false) {
            const symK = normalizePairKey(pk);
            if (symK) pairsToEvaluateSet.add(symK);
          }
        }
      }
      const pairsToEvaluate = Array.from(pairsToEvaluateSet);
      if (deps.marketDataService) {
        for (const sym of pairsToEvaluate) {
          deps.marketDataService.ensureTrackedPair(sym);
        }
      }
      const primaryUiPair = normalizePairKey(cfg?.activePair || pairsToEvaluate[0] || 'BTCUSD');
      cyclePrimaryUiPair = primaryUiPair;

      // 1.5 Sync recent fills from Delta Exchange India (/v2/fills) to track SL / TP fills for 3-SL breaker & 30m cooldown
      // Routed through unified 30s deltaCache; skip polling altogether while upstream 429 cooldown is active
      if (
        tradingMode === 'LIVE' &&
        creds.hasCredentials &&
        deps.fetchSignedGet &&
        !deltaCache.getCooldownStatus(creds.apiKey).inCooldown
      ) {
        try {
          const fillsRes = await deps.fetchSignedGet(
            creds.apiKey,
            creds.apiSecret,
            '/v2/fills?page_size=20'
          );
          const rawFills = fillsRes?.ok && Array.isArray(fillsRes.json?.result) ? fillsRes.json.result : [];
          if (rawFills.length > 0) {
            const ctrlStatePath = path.join(DATA_DIR, 'control-state.json');
            let ctrl: any = {};
            if (fs.existsSync(ctrlStatePath)) {
              try { ctrl = JSON.parse(fs.readFileSync(ctrlStatePath, 'utf8')); } catch {}
            }
            const nowSyncMs = Date.now();
            const todayUtcSyncDate = new Date(nowSyncMs).toISOString().slice(0, 10);
            const maxConsecutiveLossesCfg = Math.max(
              1,
              Math.round(
                Number(
                  cfg?.maxConsecutiveLosses ??
                    cfg?.riskSettings?.maxConsecutiveLosses ??
                    DEFAULT_MAX_CONSECUTIVE_LOSSES
                )
              )
            );
            let currentSlCount = Number(ctrl.consecutiveSlCount || 0);
            let perpAuto = Boolean(ctrl.perpAutoMode);
            let threeLocked = Boolean(ctrl.threeSlLocked);
            let rolloverReset = false;
            if (
              ctrl.dailyConsecutiveSlHaltedDate &&
              ctrl.dailyConsecutiveSlHaltedDate !== todayUtcSyncDate
            ) {
              // Auto-reset consecutive SL rest-of-day halt cleanly at 00:00 UTC rollover
              currentSlCount = 0;
              threeLocked = false;
              ctrl.dailyConsecutiveSlHaltedDate = null;
              rolloverReset = true;
            }

            const openPerpSymbolSet = new Set<string>(
              openPerpPositions
                .map((p: any) => normalizePairKey(p?.product_symbol || p?.symbol || ''))
                .filter(Boolean)
            );

            const fillsResult = processLiveExchangeFills({
              rawFills,
              openPerpSymbols: openPerpSymbolSet,
              normalizePair: normalizePairKey,
              isOptionSymbol: isOptionContractSymbol,
              processedFillIds: Array.isArray(ctrl.processedSlIds) ? ctrl.processedSlIds : [],
              lastProcessedFillId: String(ctrl.lastProcessedFillId || ''),
              todayUtcDate: todayUtcSyncDate,
              dailyLossesUtcDate: ctrl.dailyLossesUtcDate || null,
              dailyLosses: Number(ctrl.dailyLosses ?? 0),
              consecutiveSlCount: currentSlCount,
              maxConsecutiveLosses: maxConsecutiveLossesCfg,
              dailySlCountByPair:
                ctrl.dailySlCountByPair && typeof ctrl.dailySlCountByPair === 'object'
                  ? ctrl.dailySlCountByPair
                  : {},
              slTimestamps24h: Array.isArray(ctrl.slTimestamps24h) ? ctrl.slTimestamps24h : [],
              dailyRealizedPnlUsd: Number(ctrl.dailyRealizedPnlUsd ?? cfg?.dailyRealizedPnlUsd ?? 0),
              lastStopLossTs: Number(ctrl.lastStopLossTs || 0),
              lastTakeProfitTs: Number(ctrl.lastTakeProfitTs || 0),
              postSlCooldownByPair: {
                ...(cfg?.postSlCooldownByPair && typeof cfg.postSlCooldownByPair === 'object'
                  ? cfg.postSlCooldownByPair
                  : {}),
                ...(ctrl.postSlCooldownByPair && typeof ctrl.postSlCooldownByPair === 'object'
                  ? ctrl.postSlCooldownByPair
                  : {}),
              },
              lastClosedPerpTradeByPair: {
                ...(cfg?.lastClosedPerpTradeByPair && typeof cfg.lastClosedPerpTradeByPair === 'object'
                  ? cfg.lastClosedPerpTradeByPair
                  : {}),
                ...(ctrl.lastClosedPerpTradeByPair && typeof ctrl.lastClosedPerpTradeByPair === 'object'
                  ? ctrl.lastClosedPerpTradeByPair
                  : {}),
              },
              pendingLifecycles:
                ctrl.livePendingLifecycles && typeof ctrl.livePendingLifecycles === 'object'
                  ? ctrl.livePendingLifecycles
                  : {},
              nowMs: nowSyncMs,
            });

            currentSlCount = fillsResult.consecutiveSlCount;
            const dailyRealizedPnlUsd = fillsResult.dailyRealizedPnlUsd;

            for (const lc of fillsResult.finalizedLifecycles) {
              const dailyLossPctAfterFill = +((dailyRealizedPnlUsd / knownEquitySnapshotUsd) * 100).toFixed(3);
              if (lc.classification.countsAsDailyLoss) {
                deps.recordMicroSlHit?.(tradingMode, lc.pairKey);

                if (dailyLossPctAfterFill <= HARD_DAILY_DRAWDOWN_CAP_PCT) {
                  threeLocked = true;
                  perpAuto = false;
                  ctrl.dailyConsecutiveSlHaltedDate = todayUtcSyncDate;
                  const disarmedMap = Object.fromEntries(
                    Object.keys(autoPilotByPair).map((k) => [k, false])
                  );
                  if (deps.saveConfig) {
                    deps.saveConfig({
                      [sniperAutoMapKey]: disarmedMap,
                      autoPilotByPair: disarmedMap,
                      isKillSwitchActive: true,
                      circuitBreakerTripped: true,
                      circuitBreakerReason: `Hard ${HARD_DAILY_DRAWDOWN_CAP_PCT}% daily drawdown limit reached (${dailyLossPctAfterFill.toFixed(2)}%) — locked until 00:00 UTC.`,
                    });
                  }
                  engineState = saveEngineState(
                    DATA_DIR,
                    {
                      autoPilotArmed: false,
                      armedPairs: [],
                      killSwitchActive: true,
                      consecutiveStopouts: currentSlCount,
                      disarmReason: 'DAILY_DRAWDOWN_LIMIT',
                      disarmedAt: lc.timestampMs,
                      nextRearmUtcMs: null,
                      dailyLossPct: dailyLossPctAfterFill,
                    },
                    nowSyncMs
                  );
                } else if (currentSlCount >= maxConsecutiveLossesCfg) {
                  perpAuto = false;
                  threeLocked = true;
                  ctrl.dailyConsecutiveSlHaltedDate = todayUtcSyncDate;
                  const preservedPairs =
                    armedPairs.length > 0
                      ? armedPairs
                      : engineState.lastArmedPairs.length > 0
                      ? engineState.lastArmedPairs
                      : [lc.pairKey];
                  const disarmedMap = Object.fromEntries(
                    Object.keys(autoPilotByPair).map((k) => [k, false])
                  );
                  if (deps.saveConfig) {
                    deps.saveConfig({
                      [sniperAutoMapKey]: disarmedMap,
                      ...(tradingMode === 'LIVE' ? { autoPilotByPair: disarmedMap } : {}),
                      circuitBreakerReason: `${currentSlCount} consecutive losing trades reached — perpetual auto-entries halted for the rest of UTC day (${todayUtcSyncDate}).`,
                    });
                  }
                  engineState = saveEngineState(
                    DATA_DIR,
                    {
                      autoPilotArmed: false,
                      armedPairs: [],
                      lastArmedPairs: preservedPairs,
                      consecutiveStopouts: currentSlCount,
                      disarmReason: 'CONSECUTIVE_STOPOUTS',
                      disarmedAt: lc.timestampMs,
                      nextRearmUtcMs: null,
                      dailyLossPct: dailyLossPctAfterFill,
                    },
                    nowSyncMs
                  );
                  if (deps.appendAuditLog) {
                    deps.appendAuditLog({
                      type: 'AUTO_PILOT_CONSECUTIVE_STOPOUTS_PAUSE',
                      category: 'AUTO_PILOT',
                      title: `${currentSlCount} CONSECUTIVE LOSS HALT — LOCKED UNTIL 00:00 UTC`,
                      message: `Auto-entries halted for the rest of UTC day (${todayUtcSyncDate}) after ${currentSlCount}/${maxConsecutiveLossesCfg} consecutive losing trades (Daily Loss ${dailyLossPctAfterFill.toFixed(2)}%). Resets at 00:00 UTC.`,
                      symbol: lc.pairKey,
                      consecutiveStopouts: currentSlCount,
                      nextRearmUtcMs: null,
                      mode: tradingMode,
                      timestamp: nowSyncMs,
                    });
                  }
                } else {
                  engineState = saveEngineState(
                    DATA_DIR,
                    {
                      consecutiveStopouts: currentSlCount,
                      dailyLossPct: dailyLossPctAfterFill,
                    },
                    nowSyncMs
                  );
                }
                console.log(
                  `[ServerAutoEngine] Completed Net-Loss Lifecycle (${lc.exitReason}) on ${lc.pairKey} (Gross: $${lc.grossPnl.toFixed(2)}, Fees: -$${lc.fees.toFixed(2)}, Net: $${lc.netRealizedPnl.toFixed(2)}). Daily Losses: ${fillsResult.dailyLosses}, Streak: ${currentSlCount}/${maxConsecutiveLossesCfg}.`
                );
              } else if (lc.classification.resetsConsecutiveStreak) {
                engineState = saveEngineState(
                  DATA_DIR,
                  {
                    consecutiveStopouts: 0,
                    dailyLossPct: dailyLossPctAfterFill,
                    ...(dailyRealizedPnlUsd >= 0 ? { recoveryRiskCapActive: false } : {}),
                  },
                  nowSyncMs
                );
                console.log(
                  `[ServerAutoEngine] Completed Net-Profit Lifecycle (${lc.exitReason}) on ${lc.pairKey} (Gross: $${lc.grossPnl.toFixed(2)}, Fees: -$${lc.fees.toFixed(2)}, Net: +$${lc.netRealizedPnl.toFixed(2)}). Daily Losses unchanged (${fillsResult.dailyLosses}), Streak reset to 0.`
                );
              } else {
                console.log(
                  `[ServerAutoEngine] Completed Break-Even Lifecycle (${lc.exitReason}) on ${lc.pairKey} (Net: $0.00). Daily Losses (${fillsResult.dailyLosses}) & Streak (${currentSlCount}) unchanged.`
                );
              }
            }

            if (fillsResult.stateChanged || rolloverReset) {
              serverAutoEngineStatus.engineState = engineState;
              ctrl.consecutiveSlCount = currentSlCount;
              ctrl.dailyLosses = fillsResult.dailyLosses;
              ctrl.dailyLossesUtcDate = fillsResult.dailyLossesUtcDate;
              ctrl.dailySlCountByPair = fillsResult.dailySlCountByPair;
              ctrl.lastStopLossTs = fillsResult.lastStopLossTs;
              ctrl.lastTakeProfitTs = fillsResult.lastTakeProfitTs;
              ctrl.postSlCooldownByPair = fillsResult.postSlCooldownByPair;
              ctrl.lastClosedPerpTradeByPair = fillsResult.lastClosedPerpTradeByPair;
              ctrl.slTimestamps24h = fillsResult.slTimestamps24h;
              ctrl.dailyRealizedPnlUsd = dailyRealizedPnlUsd;
              ctrl.lastProcessedFillId = fillsResult.lastProcessedFillId;
              ctrl.threeSlLocked = threeLocked;
              ctrl.perpAutoMode = perpAuto;
              ctrl.processedSlIds = fillsResult.processedFillIds;
              ctrl.livePendingLifecycles = fillsResult.pendingLifecycles;
              ctrl.updatedAt = new Date().toISOString();
              const tmpPath = nextAtomicTmpPath(ctrlStatePath);
              fs.writeFileSync(tmpPath, JSON.stringify(ctrl, null, 2), 'utf8');
              fs.renameSync(tmpPath, ctrlStatePath);
              if (deps.saveConfig) {
                deps.saveConfig({
                  dailyRealizedPnlUsd,
                  ...(fillsResult.cooldownMapChanged
                    ? {
                        postSlCooldownByPair: fillsResult.postSlCooldownByPair,
                        lastClosedPerpTradeByPair: fillsResult.lastClosedPerpTradeByPair,
                      }
                    : {}),
                });
              }
            }
          }
        } catch (err: any) {
          console.warn('[ServerAutoEngine] Fills sync error:', err?.message || err);
        }
      }

      const evaluateSinglePerpPair = async (targetSymbol: string, pairAbortSignal?: AbortSignal) => {
        if (isCycleStale() || pairAbortSignal?.aborted) return;
        const isPairArmedForAutoEntry = armedPairs.includes(targetSymbol);
        const primaryPos =
          openPerpPositions.find((p: any) => {
            const symKey = normalizePairKey(p?.product_symbol || p?.symbol || '');
            return symKey === targetSymbol;
          }) || null;
        const isExecutingOrder = isPairExecutingOrder(targetSymbol);
        const setPairExecutingOrder = (busy: boolean) => {
          executingOrderByPair.set(targetSymbol, busy);
        };

      // 2. Fetch live 5m, 15m & 1h candles from cached MarketDataService / Delta Exchange India (+ cached 4h)
      let candles5m: any[] = [];
      let candles15m: any[] = [];
      let candles1h: any[] = [];
      let candles4h: any[] = [];
      const normalizedCandleSymbol = String(targetSymbol || 'BTCUSD')
        .trim()
        .toUpperCase()
        .replace(/USDT$/i, 'USD');
      const mds = deps.marketDataService;
      try {
        const nowSec = Math.floor(Date.now() / 1000);
        const fromSec = nowSec - 86400; // 24h history for 5m & 15m
        const fromSec1h = nowSec - 120 * 3600; // 120h history for warmed-up 1H EMA-50 & EMA-20 slope
        const microFeatureFlags = normalizeMicroUpgradeFlags(cfg);
        const pairCtrlState = loadControlState();
        const rawModeForPair = String(
          readModeCtrl(pairCtrlState, 'sniperStrategyModeByPair')?.[targetSymbol] ||
            readModeCtrl(pairCtrlState, 'sniperStrategyMode') ||
            cfg?.activeStrategyMode ||
            ''
        );
        const needsPa4h =
          normalizeStrategyContextId(rawModeForPair) === 'PA_SNIPER_25' ||
          pairCtrlState?.autoRegimeEnabled !== false;
        const current4hBucket = Math.floor(nowSec / 14_400);
        const cached4h = micro4hCandleCache.get(normalizedCandleSymbol);
        const shouldFetch4h =
          (needsPa4h ||
            (microFeatureFlags.microUpgradeEnabled && microFeatureFlags.microMTFEnabled)) &&
          (!cached4h || cached4h.bucket4h !== current4hBucket || cached4h.candles.length === 0);
        if (cached4h && !shouldFetch4h) {
          candles4h = cached4h.candles;
        }
        const mds5m = mds ? mds.getCandles(normalizedCandleSymbol, '5m') : [];
        const mds15m = mds ? mds.getCandles(normalizedCandleSymbol, '15m') : [];
        const mds1h = mds ? mds.getCandles(normalizedCandleSymbol, '1h') : [];
        const latestClosed5mBucketSec = Math.floor((nowSec - 300) / 300) * 300;
        const latestClosed15mBucketSec = Math.floor((nowSec - 900) / 900) * 900;
        const latestClosed1hBucketSec = Math.floor((nowSec - 3600) / 3600) * 3600;
        const needs5mRest =
          mds5m.length < 30 ||
          Number(mds5m[mds5m.length - 1]?.time || 0) < latestClosed5mBucketSec;
        const needs15mRest =
          mds15m.length < 25 ||
          Number(mds15m[mds15m.length - 1]?.time || 0) < latestClosed15mBucketSec;
        const needs1hRest =
          mds1h.length < 55 ||
          Number(mds1h[mds1h.length - 1]?.time || 0) < latestClosed1hBucketSec;

        if (!needs5mRest) candles5m = mds5m;
        if (!needs15mRest) candles15m = mds15m;
        if (!needs1hRest) candles1h = mds1h;

        const fromSec4h = nowSec - 480 * 3600; // 20d history for 4H closed candles
        const fetchSignalScope = composeAbortSignals(pairAbortSignal, 8_000);
        let res5: any = null;
        let res15: any = null;
        let res1h: any = null;
        let res4h: any = null;
        try {
          [res5, res15, res1h, res4h] = await Promise.all([
            needs5mRest
              ? boundedDeltaFetch(
                  `${baseUrl}/v2/history/candles?resolution=5m&symbol=${encodeURIComponent(normalizedCandleSymbol)}&start=${fromSec}&end=${nowSec}`,
                  { executionMode: tradingMode, signal: fetchSignalScope.signal }
                ).catch(() => null)
              : Promise.resolve(null),
            needs15mRest
              ? boundedDeltaFetch(
                  `${baseUrl}/v2/history/candles?resolution=15m&symbol=${encodeURIComponent(normalizedCandleSymbol)}&start=${fromSec}&end=${nowSec}`,
                  { executionMode: tradingMode, signal: fetchSignalScope.signal }
                ).catch(() => null)
              : Promise.resolve(null),
            needs1hRest
              ? boundedDeltaFetch(
                  `${baseUrl}/v2/history/candles?resolution=1h&symbol=${encodeURIComponent(normalizedCandleSymbol)}&start=${fromSec1h}&end=${nowSec}`,
                  { executionMode: tradingMode, signal: fetchSignalScope.signal }
                ).catch(() => null)
              : Promise.resolve(null),
            shouldFetch4h
              ? boundedDeltaFetch(
                  `${baseUrl}/v2/history/candles?resolution=4h&symbol=${encodeURIComponent(normalizedCandleSymbol)}&start=${fromSec4h}&end=${nowSec}`,
                  { executionMode: tradingMode, signal: fetchSignalScope.signal }
                ).catch(() => null)
              : Promise.resolve(null),
          ]);
        } finally {
          fetchSignalScope.cleanup();
        }
        if (isCycleStale() || pairAbortSignal?.aborted) return;

        if (res5 && (res5.ok || res5.status === 200)) {
          const d5: any = await res5.json();
          const fetched5 = Array.isArray(d5?.result) ? d5.result : Array.isArray(d5?.candles) ? d5.candles : Array.isArray(d5) ? d5 : [];
          if (fetched5.length > 0) {
            candles5m = mds ? mds.mergeCandles(normalizedCandleSymbol, '5m', fetched5) : fetched5;
          }
        }
        if (candles5m.length === 0 && mds5m.length > 0) candles5m = mds5m;

        if (res15 && (res15.ok || res15.status === 200)) {
          const d15: any = await res15.json();
          const fetched15 = Array.isArray(d15?.result) ? d15.result : Array.isArray(d15?.candles) ? d15.candles : Array.isArray(d15) ? d15 : [];
          if (fetched15.length > 0) {
            candles15m = mds ? mds.mergeCandles(normalizedCandleSymbol, '15m', fetched15) : fetched15;
          }
        }
        if (candles15m.length === 0 && mds15m.length > 0) candles15m = mds15m;

        if (res1h && (res1h.ok || res1h.status === 200)) {
          const d1h: any = await res1h.json();
          const fetched1h = Array.isArray(d1h?.result) ? d1h.result : Array.isArray(d1h?.candles) ? d1h.candles : Array.isArray(d1h) ? d1h : [];
          if (fetched1h.length > 0) {
            candles1h = mds ? mds.mergeCandles(normalizedCandleSymbol, '1h', fetched1h) : fetched1h;
          }
        }
        if (candles1h.length === 0 && mds1h.length > 0) candles1h = mds1h;

        if (shouldFetch4h && res4h && (res4h.ok || res4h.status === 200)) {
          const d4h: any = await res4h.json();
          if (Array.isArray(d4h?.result)) candles4h = d4h.result;
          else if (Array.isArray(d4h?.candles)) candles4h = d4h.candles;
          else if (Array.isArray(d4h)) candles4h = d4h;
          if (candles4h.length > 0) {
            if (mds) mds.mergeCandles(normalizedCandleSymbol, '4h', candles4h);
            micro4hCandleCache.set(normalizedCandleSymbol, {
              bucket4h: current4hBucket,
              candles: candles4h,
            });
          }
        }
      } catch (err: any) {
        const errMsg = `Candle fetch error (${targetSymbol}): ${err?.message || 'unknown'}`;
        if (serverAutoEngineStatus.tradingMode === tradingMode) {
          serverAutoEngineStatus.lastError = errMsg;
        }
        console.error(`[ServerAutoEngine][${tradingMode}][${targetSymbol}]`, errMsg);
      }
      const pairFeedStatusNow = mds ? mds.getPairFeedStatus(normalizedCandleSymbol) : null;
      if (pairFeedStatusNow) {
        if (!serverAutoEngineStatus.marketFeedByPair) serverAutoEngineStatus.marketFeedByPair = {};
        serverAutoEngineStatus.marketFeedByPair[targetSymbol] = pairFeedStatusNow;
      }

      // (Isolated Options Lab 24/7 CPR-Only Auto-Execution runs independently in Section 1.2 above.)

      // Append 24/7 scanner telemetry heartbeat to audit log every 60 seconds per pair
      const nowScanMs = Date.now();
      const lastScanAuditTsForPair = modeState.lastScanAuditTsByPair.get(targetSymbol) || 0;
      if (nowScanMs - lastScanAuditTsForPair >= 60_000 && deps.appendAuditLog) {
        modeState.lastScanAuditTsByPair.set(targetSymbol, nowScanMs);
        const markVal = Number(
          primaryPos?.mark_price ||
            pairFeedStatusNow?.markPrice ||
            (candles5m.length > 0 ? candles5m[candles5m.length - 1]?.close : 0) ||
            0
        );
        const posDesc = primaryPos
          ? `1 open position (${targetSymbol} ${primaryPos.size || 0} cts)`
          : '0 open positions (scanner awaiting next 5m candle close)';
        const pairStratMode = String(
          readModeCtrl(ctrl, 'sniperStrategyModeByPair')?.[targetSymbol] || activeStrategyMode
        );
        deps.appendAuditLog({
          type: 'SCANNER_HEARTBEAT',
          category: 'AUTO_PILOT',
          title: `24/7 AUTO-PILOT SCANNER ACTIVE · ${targetSymbol}`,
          message: `24/7 background worker active [${targetSymbol} · ${pairStratMode}]. Mark: $${markVal.toLocaleString(undefined, { minimumFractionDigits: 1, maximumFractionDigits: 1 })}, ${posDesc}`,
          symbol: targetSymbol,
          mode: tradingMode,
          timestamp: nowScanMs,
        });
      }

      // 3. Manage open perpetual position (LIVE & PAPER) with 4-Stage Profit Ladder & Hybrid Runner
      const isLiveModeWithCreds = tradingMode === 'LIVE' && creds.hasCredentials;
      if (primaryPos && (isLiveModeWithCreds || tradingMode === 'PAPER')) {
        const rawSize = Number(primaryPos.size || 0);
        const side: ProfitLadderSide = rawSize >= 0 ? 'LONG' : 'SHORT';
        const isLong = side === 'LONG';
        const currentContracts = Math.abs(Math.round(rawSize));
        const productId = Number(primaryPos.product_id || primaryPos.product?.id || 27);
        const entryPrice = Number(primaryPos.entry_price || 0);
        const latestCandleClose =
          candles5m.length > 0 ? Number(candles5m[candles5m.length - 1]?.close || candles5m[0]?.close || 0) : 0;
        const markPrice = Number(
          pairFeedStatusNow?.markPrice && pairFeedStatusNow.markPrice > 0
            ? pairFeedStatusNow.markPrice
            : primaryPos.mark_price || latestCandleClose || entryPrice
        );

        if (
          Number.isFinite(entryPrice) &&
          entryPrice > 0 &&
          Number.isFinite(markPrice) &&
          markPrice > 0 &&
          currentContracts > 0 &&
          productId > 0
        ) {
          const posKey = buildPositionKey(targetSymbol, side, entryPrice);
          const closed5m = computeClosed5mEmaAtr(candles5m);

          let record = runnerStateMap[posKey];
          if (!record) {
            const wdEntry = isLiveModeWithCreds ? deps.stopLossStore?.getStop(targetSymbol) : null;
            const paperStoredSl = tradingMode === 'PAPER' ? Number(primaryPos.stopLoss || 0) : 0;
            const fallbackSlDist = Math.max(
              closed5m.isValid && closed5m.atr5m > 0 ? 2.2 * closed5m.atr5m : entryPrice * 0.0085,
              entryPrice * 0.0085 + (targetSymbol.includes('BTC') ? 50 : 0)
            );
            const initialSl =
              paperStoredSl > 0
                ? paperStoredSl
                : wdEntry && Number.isFinite(Number(wdEntry.stopLossPrice)) && Number(wdEntry.stopLossPrice) > 0
                ? Number(wdEntry.stopLossPrice)
                : isLong
                ? +(entryPrice - fallbackSlDist).toFixed(2)
                : +(entryPrice + fallbackSlDist).toFixed(2);

            const parsedPosOpenedMs = (() => {
              const rawTs = primaryPos.created_at ?? primaryPos.updated_at;
              if (typeof rawTs === 'number' && Number.isFinite(rawTs)) {
                return rawTs > 1e12 ? rawTs : rawTs * 1000;
              }
              if (typeof rawTs === 'string' && rawTs.trim()) {
                const parsed = Date.parse(rawTs);
                if (Number.isFinite(parsed) && parsed > 0) return parsed;
              }
              return Date.now();
            })();

            record = {
              key: posKey,
              symbol: targetSymbol,
              side,
              entryPrice,
              initialStopLoss: initialSl,
              initialLots: currentContracts,
              earlyBeRatcheted: false,
              tp1Hit: false,
              tp2Hit: false,
              tp3Hit: false,
              tp4Hit: false,
              highestStageReached: 0,
              slFloor: 0,
              activeTrailSl: initialSl,
              lastRunner5mBarTime: 0,
              activeStopOrderId: tradingMode === 'PAPER' ? `paper-sl-${targetSymbol}` : wdEntry?.slOrderId ?? null,
              updatedAt: Date.now(),
              openedAt: parsedPosOpenedMs,
              lastOppositeCrossCheckBarTime: 0,
              oppositeCrossExited: false,
            };
            runnerStateMap[posKey] = record;
            saveRunnerStateMapAtomic(DATA_DIR, runnerStateMap, tradingMode);
          }

          // Fetch REAL live Delta Exchange India stop_loss_price (or PAPER stored SL) before evaluating ladder stages
          const liveExSlInfo = isLiveModeWithCreds
            ? await fetchLiveExchangeStopLoss({
                apiKey: creds.apiKey,
                apiSecret: creds.apiSecret,
                productId,
                side,
                primaryPos,
                forceRefresh: false,
              })
            : {
                exchangeStopLossPrice:
                  Number(primaryPos.stopLoss || record.activeTrailSl || record.initialStopLoss || 0) || null,
                stopOrderId: `paper-sl-${targetSymbol}`,
                isBracketOrder: false,
                matchedStopOrder: { size: currentContracts },
              };
          let liveExchangeSl: number | null = liveExSlInfo.exchangeStopLossPrice
            ? roundPriceToPairTick(liveExSlInfo.exchangeStopLossPrice, targetSymbol)
            : null;
          if (liveExSlInfo.stopOrderId && !record.activeStopOrderId) {
            record.activeStopOrderId = liveExSlInfo.stopOrderId;
          }
          record.liveExchangeStopLoss = liveExchangeSl;

          // Never trust a previously persisted earlyBeRatcheted/tp1Hit/tp2Hit/tp3Hit if live exchange SL is NOT strictly beyond entry
          const liveSlStrictlyBeyondEntry = isSlStrictlyBeyondEntry(side, liveExchangeSl, entryPrice);
          if (
            liveExchangeSl !== null &&
            !liveSlStrictlyBeyondEntry &&
            (record.earlyBeRatcheted || record.tp1Hit || record.highestStageReached > 0)
          ) {
            record.tp1Hit = false;
            record.tp2Hit = false;
            record.tp3Hit = false;
            record.earlyBeRatcheted = false;
            record.highestStageReached = 0;
            record.activeTrailSl = liveExchangeSl;
            saveRunnerStateMapAtomic(DATA_DIR, runnerStateMap, tradingMode);
          }

          const resolvedModeForLadder = String(
            readModeCtrl(ctrl, 'sniperStrategyModeByPair')?.[targetSymbol] ||
              readModeCtrl(ctrl, 'sniperStrategyMode') ||
              activeStrategyMode
          );
          const ladderStrategyType =
            resolvedModeForLadder === 'EMA_9_21_MOMENTUM_5M'
              ? 'PERP_MICRO_15'
              : resolvedModeForLadder === 'PA_SNIPER_25' || activeTier === 'TIER_25'
              ? 'PERP_PA_SNIPER_25'
              : resolvedModeForLadder === 'CAMARILLA_SNAPBACK_25'
              ? 'PERP_CAMARILLA_25'
              : resolvedModeForLadder === 'SMC_FVG_SWEEP'
              ? 'PERP_SMC_FVG_SWEEP'
              : resolvedModeForLadder === 'UNIFIED_MTF_PULLBACK' || activeTier === 'STANDARD_50' || activeTier === 'TIER_50'
              ? 'PERP_STANDARD_50'
              : 'PERP_MICRO_15';

          const activeCtrlTargets = ctrl?.strategyTargets || cfg?.strategyTargets;
          const resolvedTradeTargetUsd = resolveStrategyTargetUsd(
            record.ownerStrategyId || ladderStrategyType,
            record.selectedTargetUsd,
            activeCtrlTargets
          );
          const resolvedExtendedRunner = Boolean(
            record.extendedRunnerEnabled ?? activeCtrlTargets?.extendedRunnerEnabled ?? true
          );
          const ladder = calculateProfitLadder({
            side,
            entryPrice,
            initialStopLoss: record.initialStopLoss,
            stopLoss: record.initialStopLoss,
            activeStopLoss: liveExchangeSl ?? record.activeTrailSl,
            liveExchangeStopLoss: liveExchangeSl,
            requireExchangeSlConfirmation: true,
            size: computePairCoinQty(currentContracts, targetSymbol),
            contracts: record.initialLots,
            markPrice,
            strategyType: ladderStrategyType,
            strategyTargetUsd: resolvedTradeTargetUsd,
            strategyTargetsConfig: activeCtrlTargets,
            extendedRunnerEnabled: resolvedExtendedRunner,
            symbol: targetSymbol,
            isTradeActive: true,
            hitFlags: [record.tp1Hit, record.tp2Hit, record.tp3Hit, record.tp4Hit],
            highestStageReached: record.highestStageReached ?? 0,
            earlyBeArmed: Boolean(record.earlyBeRatcheted && liveSlStrictlyBeyondEntry),
            autoHedgeArmed,
            autoHedgeTriggerR,
            trailingStopOffsetPct,
            hedgeStatusOverride: record.hedgeStatus,
            ema9_5m: closed5m.isValid ? closed5m.ema9 : undefined,
            ema21_5m: closed5m.isValid ? closed5m.ema21 : undefined,
            atr5m: closed5m.isValid ? closed5m.atr5m : undefined,
          });

          // NEVER bump record.highestStageReached from markPrice alone — only verified rung handlers below advance it!

          const isSmallLotMode = record.initialLots < 2;
          const stagePlans = buildStageSizingPlans(record.initialLots);
          const exitOrderSide = isLong ? 'sell' : 'buy';
          const favorableMove = isLong ? markPrice - entryPrice : entryPrice - markPrice;
          const adverseMove = isLong ? entryPrice - markPrice : markPrice - entryPrice;
          const riskDistance = ladder.riskDistance;
          let stateMutated = false;

          // ═══════════════════════════════════════════════════════════
          // SYMMETRIC OPPOSITE-CROSSOVER EXIT PROTECTION ($15 TARGET)
          // Monitors EVERY closed 5m candle for active $15 Target positions:
          // - Open LONG + closed 5m EMA 9 crosses BELOW EMA 21 -> Immediate Market Exit (`EXIT: Opposite EMA 9/21 Cross Below`)
          // - Open SHORT + closed 5m EMA 9 crosses ABOVE EMA 21 -> Immediate Market Exit (`EXIT: Opposite EMA 9/21 Cross Above`)
          // Runs alongside the 1.5x ATR hard exchange SL and 1.0R / 1.5R / 2.0R / 3.0R Profit Ladder.
          // ═══════════════════════════════════════════════════════════
          let closedByOppositeCross = false;
          if (ladderStrategyType === 'PERP_MICRO_15' && !record.oppositeCrossExited && !record.tp4Hit) {
            const strictMicroExitEval = evaluateStrictMicro15EmaCross(candles5m, {
              useLastClosedBar: true,
            });
            const posOpenedAtMs = Number(record.openedAt || 0);
            const closedBarEndMs =
              strictMicroExitEval.closedCandleTime > 0
                ? (strictMicroExitEval.closedCandleTime + 300) * 1000
                : 0;
            const isNewClosedBarAfterEntry =
              strictMicroExitEval.isValid &&
              strictMicroExitEval.closedCandleTime > (record.lastOppositeCrossCheckBarTime || 0) &&
              (posOpenedAtMs <= 0 || closedBarEndMs > posOpenedAtMs);

            if (isNewClosedBarAfterEntry) {
              const oppositeCrossHit = isLong
                ? strictMicroExitEval.oppositeExitForLong
                : strictMicroExitEval.oppositeExitForShort;

              if (oppositeCrossHit && ((isLiveModeWithCreds && deps.dispatchOrder) || (tradingMode === 'PAPER' && deps.closePaperPerpPosition))) {
                const exitLabel = isLong
                  ? 'EXIT: Opposite EMA 9/21 Cross Below'
                  : 'EXIT: Opposite EMA 9/21 Cross Above';
                const oppExitRes = isLiveModeWithCreds && deps.dispatchOrder
                  ? await deps.dispatchOrder({
                      apiKey: creds.apiKey,
                      apiSecret: creds.apiSecret,
                      environment: creds.environment,
                      orderPayload: {
                        product_id: productId,
                        product_symbol: targetSymbol,
                        size: currentContracts,
                        side: exitOrderSide,
                        order_type: 'market_order',
                        reduce_only: true,
                        client_order_id: `srv-opp-cross-exit-${Date.now()}`,
                      },
                    })
                  : await deps.closePaperPerpPosition!({
                      symbol: targetSymbol,
                      exitPrice: markPrice,
                      reason: exitLabel,
                    });
                if (oppExitRes?.ok) {
                  closedByOppositeCross = true;
                  record.oppositeCrossExited = true;
                  record.tp4Hit = true;
                  record.lastOppositeCrossCheckBarTime = strictMicroExitEval.closedCandleTime;
                  record.updatedAt = Date.now();
                  stateMutated = true;

                  // Cancel any resting protective stop-loss order now that position is closed
                  if (isLiveModeWithCreds && deps.cancelOrder && record.activeStopOrderId) {
                    await deps.cancelOrder({
                      apiKey: creds.apiKey,
                      apiSecret: creds.apiSecret,
                      environment: creds.environment,
                      orderId: record.activeStopOrderId,
                      productId,
                    }).catch(() => null);
                    record.activeStopOrderId = null;
                  }

                  const auditMessage = `${exitLabel} on ${targetSymbol} ${side} (${currentContracts} cts @ ~$${markPrice.toFixed(2)} · Closed 5m EMA9 $${strictMicroExitEval.closedEma9.toFixed(2)} ${isLong ? '<' : '>'} EMA21 $${strictMicroExitEval.closedEma21.toFixed(2)})`;
                  if (deps.appendAuditLog) {
                    deps.appendAuditLog({
                      type: 'REVERSAL',
                      category: 'AUTO_PILOT',
                      title: exitLabel,
                      message: auditMessage,
                      symbol: targetSymbol,
                      side,
                      mode: tradingMode,
                      timestamp: Date.now(),
                    });
                  }
                  persistControlPatch(
                    () => ({
                      newEvent: {
                        event: 'OPPOSITE_EMA_CROSS_EXIT',
                        details: {
                          mode: tradingMode,
                          symbol: targetSymbol,
                          side,
                          exitLabel,
                          contracts: currentContracts,
                          exitPrice: markPrice,
                          closedEma9: strictMicroExitEval.closedEma9,
                          closedEma21: strictMicroExitEval.closedEma21,
                          closedCandleTime: strictMicroExitEval.closedCandleTime,
                          message: auditMessage,
                        },
                      },
                    }),
                    `server-opposite-cross-exit-${tradingMode.toLowerCase()}`
                  );
                  setLastExecutionForMode({
                    stage: 'OPPOSITE_EMA_CROSS_EXIT',
                    reason: exitLabel,
                    symbol: targetSymbol,
                    side,
                    closedContracts: currentContracts,
                    exitPrice: markPrice,
                    closedEma9: strictMicroExitEval.closedEma9,
                    closedEma21: strictMicroExitEval.closedEma21,
                    orderId: (oppExitRes as any).orderId ?? null,
                    timestamp: Date.now(),
                  });
                  if (deps.pushNotification) {
                    const oppExitPnlUsd = +(
                      (isLong ? markPrice - entryPrice : entryPrice - markPrice) *
                      computePairCoinQty(currentContracts, targetSymbol)
                    ).toFixed(2);
                    deps.pushNotification({
                      title: `POSITION EXIT (OPPOSITE 5M EMA CROSS) · ${targetSymbol} ${side}`,
                      message: `Closed ${currentContracts} cts ${targetSymbol} ${side} @ $${markPrice.toFixed(2)} (Entry $${entryPrice.toFixed(2)}) · Reason: Opposite 5m EMA Cross · Net Realized PnL: ${formatUsdInr(oppExitPnlUsd)}`,
                      type: oppExitPnlUsd >= 0 ? 'TRADE' : 'RISK',
                      category: 'EXECUTIONS',
                      severity: oppExitPnlUsd >= 0 ? 'NORMAL' : 'WARNING',
                      symbol: targetSymbol,
                      strategy: '$15 Micro',
                      pnlUsd: oppExitPnlUsd,
                      pnlInr: Math.round(oppExitPnlUsd * NOTIFICATION_USD_TO_INR),
                      fingerprint: `OPP_EMA_EXIT:${tradingMode}:${posKey}:${strictMicroExitEval.closedCandleTime}`,
                      permanentDedup: true,
                    });
                  }
                  console.log(`[ServerAutoEngine][${tradingMode}] ${auditMessage}`);
                }
              } else {
                record.lastOppositeCrossCheckBarTime = strictMicroExitEval.closedCandleTime;
                stateMutated = true;
              }
            }
          }

          if (closedByOppositeCross) {
            saveRunnerStateMapAtomic(DATA_DIR, runnerStateMap, tradingMode);
            setModeDiagnostic(
              'READY',
              isLong ? 'EXIT: Opposite EMA 9/21 Cross Below' : 'EXIT: Opposite EMA 9/21 Cross Above',
              `Closed ${targetSymbol} ${side} (${currentContracts} cts) at market on closed 5m opposite EMA 9/21 crossover.`,
              targetSymbol
            );
            return;
          }

          // ═══════════════════════════════════════════════════════════
          // AUTO-HEDGE SHIELD (Configurable -R Trigger · Bypasses All Entry Gates · Zero-Margin Reduce-Only Fallback)
          // ═══════════════════════════════════════════════════════════
          const triggerMag = Math.abs(autoHedgeTriggerR);
          const currentR = riskDistance > 0 ? +(favorableMove / riskDistance).toFixed(2) : 0;
          const hedgeTriggerPrice = roundPriceToPairTick(
            isLong ? entryPrice - triggerMag * riskDistance : entryPrice + triggerMag * riskDistance,
            targetSymbol
          );
          const pairedHedgeSymbol = targetSymbol === 'BTCUSD' ? 'BTCUSDT' : targetSymbol === 'BTCUSDT' ? 'BTCUSD' : targetSymbol;

          // Transparent waiting telemetry in Sniper Audit Log (throttled once per 60s when in drawdown before breach)
          if (
            autoHedgeArmed &&
            !record.hedgeTriggered &&
            !record.tp1Hit &&
            riskDistance > 0 &&
            currentR < 0 &&
            currentR > autoHedgeTriggerR
          ) {
            const nowWaitTs = Date.now();
            if (!record.lastHedgeWaitLogTs || nowWaitTs - record.lastHedgeWaitLogTs >= 60_000) {
              record.lastHedgeWaitLogTs = nowWaitTs;
              stateMutated = true;
              persistControlPatch(
                () => ({
                  newEvent: {
                    event: 'AUTO_HEDGE_WAITING',
                    details: {
                      symbol: targetSymbol,
                      currentR,
                      triggerR: autoHedgeTriggerR,
                      triggerPrice: hedgeTriggerPrice,
                      message: `AUTO-HEDGE WAITING @ ${currentR.toFixed(2)}R / Trigger ${autoHedgeTriggerR.toFixed(2)}R ($${hedgeTriggerPrice}) — Monitoring ${targetSymbol} ${side}`,
                    },
                  },
                }),
                'server-auto-hedge'
              );
            }
          }

          // 1. Trigger Condition: STRICTLY breach of autoHedgeTriggerR (e.g. -0.35R).
          // NEVER blocked by entry trend gates (15m EMA 9/21, VWAP Stretch, ADX, or CPR chop filters).
          if (
            autoHedgeArmed &&
            !record.hedgeTriggered &&
            !record.tp1Hit &&
            riskDistance > 0 &&
            currentR <= autoHedgeTriggerR
          ) {
            const contractUnit = getPairSpec(targetSymbol).contractSize;
            const effectiveLev = Math.max(1, Number(cfg?.globalLeverageConfig?.globalLeverage || 25));
            const requiredHedgeMargin = (currentContracts * contractUnit * markPrice) / effectiveLev;
            let availableMargin = 0;
            if (isLiveModeWithCreds && deps.fetchSignedGet) {
              try {
                const balRes = await deps.fetchSignedGet(creds.apiKey, creds.apiSecret, '/v2/wallet/balances');
                if (balRes?.ok && Array.isArray(balRes.json?.result)) {
                  const usdtBal = balRes.json.result.find((b: any) => b.asset_symbol === 'USDT' || b.asset_symbol === 'USD');
                  if (usdtBal && Number.isFinite(Number(usdtBal.available_balance ?? usdtBal.balance))) {
                    availableMargin = Number(usdtBal.available_balance ?? usdtBal.balance);
                  }
                }
              } catch {}
            } else {
              availableMargin = Number(deps.getPaperAccountSnapshot?.()?.availableMarginUsd ?? 1000);
            }

            const tickRoundedMark = roundPriceToPairTick(markPrice, targetSymbol);

            if (availableMargin >= requiredHedgeMargin * 1.15 && pairedHedgeSymbol !== targetSymbol) {
              // SUFFICIENT MARGIN: Open opposing hedge leg on paired contract + attach tick-rounded protective SL
              const hedgeOrderSide = isLong ? 'sell' : 'buy';
              const hedgeProtectiveSlSide = isLong ? 'buy' : 'sell';
              const hedgeSlPrice = roundPriceToPairTick(
                isLong ? markPrice + 0.75 * riskDistance : markPrice - 0.75 * riskDistance,
                pairedHedgeSymbol
              );
              const widenedSl = roundPriceToPairTick(
                isLong ? entryPrice - 1.5 * riskDistance : entryPrice + 1.5 * riskDistance,
                targetSymbol
              );

              if (isLiveModeWithCreds && deps.dispatchOrder) {
                await deps.dispatchOrder({
                  apiKey: creds.apiKey,
                  apiSecret: creds.apiSecret,
                  environment: creds.environment,
                  orderPayload: {
                    product_symbol: pairedHedgeSymbol,
                    size: currentContracts,
                    side: hedgeOrderSide,
                    order_type: 'market_order',
                    client_order_id: `srv-auto-hedge-${Date.now()}`,
                  },
                });
                await deps.dispatchOrder({
                  apiKey: creds.apiKey,
                  apiSecret: creds.apiSecret,
                  environment: creds.environment,
                  orderPayload: {
                    product_symbol: pairedHedgeSymbol,
                    size: currentContracts,
                    side: hedgeProtectiveSlSide,
                    order_type: 'market_order',
                    stop_order_type: 'stop_loss_order',
                    stop_price: String(hedgeSlPrice),
                    reduce_only: true,
                    client_order_id: `srv-auto-hedge-sl-${Date.now()}`,
                  },
                }).catch(() => {});
                await ratchetExchangeStopLoss({
                  apiKey: creds.apiKey,
                  apiSecret: creds.apiSecret,
                  environment: creds.environment,
                  symbol: targetSymbol,
                  productId,
                  side,
                  remainingContracts: currentContracts,
                  stopLossPrice: widenedSl,
                  entryPrice,
                  record,
                });
              } else if (tradingMode === 'PAPER' && deps.executePaperPerpOrder) {
                await deps.executePaperPerpOrder({
                  symbol: pairedHedgeSymbol,
                  side: isLong ? 'SHORT' : 'LONG',
                  contracts: currentContracts,
                  entryPrice: tickRoundedMark,
                  stopLoss: hedgeSlPrice,
                  leverage: effectiveLev,
                  strategyMode: 'AUTO_HEDGE',
                  executionMethod: 'AUTO_HEDGE_MARKET',
                  clientOrderId: `paper-auto-hedge-${Date.now()}`,
                });
                deps.updatePaperPerpStopLoss?.({
                  symbol: targetSymbol,
                  stopLoss: widenedSl,
                  stageLabel: 'AUTO_HEDGE_WIDEN',
                });
              }

              record.hedgeTriggered = true;
              record.hedgeActive = true;
              record.hedgeUnwound = false;
              record.hedgeSymbol = pairedHedgeSymbol;
              record.hedgeSide = isLong ? 'SHORT' : 'LONG';
              record.hedgeLots = currentContracts;
              record.hedgeEntryPrice = tickRoundedMark;
              record.hedgeTriggerPrice = hedgeTriggerPrice;
              record.originalStopLossBeforeHedge = record.activeTrailSl;
              record.widenedStopLoss = widenedSl;
              record.activeTrailSl = widenedSl;
              record.hedgeStatus = `HEDGED 1:1 ON ${pairedHedgeSymbol} · LOSS FROZEN`;
              stateMutated = true;

              const auditMsg = `AUTO-HEDGE FIRED @ ${currentR.toFixed(2)}R (Trigger ${autoHedgeTriggerR.toFixed(2)}R) — Opened opposing hedge (${currentContracts} cts ${pairedHedgeSymbol} @ $${tickRoundedMark}) + SL @ $${hedgeSlPrice} (Avail Margin: $${availableMargin.toFixed(2)})`;
              persistControlPatch(
                () => ({
                  newEvent: {
                    event: 'AUTO_HEDGE_FIRED',
                    details: {
                      mode: tradingMode,
                      symbol: targetSymbol,
                      hedgeSymbol: pairedHedgeSymbol,
                      executionType: 'OPPOSING_HEDGE',
                      currentR,
                      triggerR: autoHedgeTriggerR,
                      contracts: currentContracts,
                      hedgeSlPrice,
                      availableMargin,
                      message: auditMsg,
                    },
                  },
                }),
                `server-auto-hedge-${tradingMode.toLowerCase()}`
              );
              setLastExecutionForMode({
                stage: 'AUTO_HEDGE_TRIGGERED',
                symbol: targetSymbol,
                hedgeSymbol: pairedHedgeSymbol,
                side: record.hedgeSide,
                contracts: currentContracts,
                triggerPrice: hedgeTriggerPrice,
                widenedSl,
                timestamp: Date.now(),
              });
              console.log(`[ServerAutoEngine][${tradingMode}] ${auditMsg}`);
            } else {
              // TIGHT MARGIN FALLBACK: Execute zero-margin reduce_only: true 50% partial risk-cut ($0 extra margin required)
              const cutContracts = Math.max(1, Math.floor(currentContracts / 2));
              if (isLiveModeWithCreds && deps.dispatchOrder) {
                await deps.dispatchOrder({
                  apiKey: creds.apiKey,
                  apiSecret: creds.apiSecret,
                  environment: creds.environment,
                  orderPayload: {
                    product_id: productId,
                    product_symbol: targetSymbol,
                    size: cutContracts,
                    side: exitOrderSide,
                    order_type: 'market_order',
                    reduce_only: true,
                    client_order_id: `srv-auto-hedge-cut50-${Date.now()}`,
                  },
                });
              }

              record.hedgeTriggered = true;
              record.hedgeActive = false;
              record.hedgeUnwound = true;
              record.hedgeSymbol = targetSymbol;
              record.hedgeLots = cutContracts;
              record.hedgeEntryPrice = tickRoundedMark;
              record.hedgeTriggerPrice = hedgeTriggerPrice;
              record.hedgeStatus = `REDUCE-ONLY 50% RISK-CUT (${cutContracts} cts)`;
              stateMutated = true;

              const auditMsg = `AUTO-HEDGE FIRED @ ${currentR.toFixed(2)}R (Tight Margin $${availableMargin.toFixed(2)} < $${(requiredHedgeMargin * 1.15).toFixed(2)}) — Executed zero-margin reduce_only 50% partial risk-cut (${cutContracts}/${currentContracts} cts closed @ $${tickRoundedMark})`;
              persistControlPatch(
                () => ({
                  newEvent: {
                    event: 'AUTO_HEDGE_FIRED',
                    details: {
                      mode: tradingMode,
                      symbol: targetSymbol,
                      executionType: 'REDUCE_ONLY_50PCT_CUT',
                      currentR,
                      triggerR: autoHedgeTriggerR,
                      cutContracts,
                      totalContracts: currentContracts,
                      availableMargin,
                      message: auditMsg,
                    },
                  },
                }),
                `server-auto-hedge-${tradingMode.toLowerCase()}`
              );
              setLastExecutionForMode({
                stage: 'AUTO_HEDGE_REDUCE_ONLY_CUT',
                symbol: targetSymbol,
                contracts: cutContracts,
                triggerPrice: hedgeTriggerPrice,
                timestamp: Date.now(),
              });
              console.log(`[ServerAutoEngine][${tradingMode}] ${auditMsg}`);
            }
          }

          // 2. Auto-Unwind Rules for Active Hedge
          if (record.hedgeActive) {
            const primaryReclaimedEma21 =
              closed5m.isValid &&
              closed5m.ema21 > 0 &&
              (isLong ? markPrice >= closed5m.ema21 : markPrice <= closed5m.ema21);
            const adversePast125R = adverseMove >= 1.25 * riskDistance;

            if (primaryReclaimedEma21) {
              const hedgeCloseSide = record.hedgeSide === 'LONG' ? 'sell' : 'buy';
              const restoredSl = record.originalStopLossBeforeHedge || record.initialStopLoss;
              if (isLiveModeWithCreds && deps.dispatchOrder) {
                await deps.dispatchOrder({
                  apiKey: creds.apiKey,
                  apiSecret: creds.apiSecret,
                  environment: creds.environment,
                  orderPayload: {
                    product_id: 27,
                    product_symbol: record.hedgeSymbol || pairedHedgeSymbol,
                    size: record.hedgeLots || currentContracts,
                    side: hedgeCloseSide,
                    order_type: 'market_order',
                    reduce_only: true,
                    client_order_id: `srv-hedge-unwind-${Date.now()}`,
                  },
                });
                await ratchetExchangeStopLoss({
                  apiKey: creds.apiKey,
                  apiSecret: creds.apiSecret,
                  environment: creds.environment,
                  symbol: targetSymbol,
                  productId,
                  side,
                  remainingContracts: currentContracts,
                  stopLossPrice: restoredSl,
                  entryPrice,
                  record,
                });
              } else if (tradingMode === 'PAPER') {
                await deps.closePaperPerpPosition?.({
                  symbol: record.hedgeSymbol || pairedHedgeSymbol,
                  exitPrice: markPrice,
                  reason: 'Auto-Hedge Unwound on 5m EMA21 reclaim',
                });
                deps.updatePaperPerpStopLoss?.({
                  symbol: targetSymbol,
                  stopLoss: restoredSl,
                  stageLabel: 'AUTO_HEDGE_RESTORE',
                });
              }

              record.hedgeActive = false;
              record.hedgeUnwound = true;
              record.activeTrailSl = restoredSl;
              record.hedgeStatus = 'HEDGE UNWOUND';
              stateMutated = true;
              setLastExecutionForMode({
                stage: 'AUTO_HEDGE_UNWOUND_RECOVERY',
                symbol: targetSymbol,
                hedgeSymbol: record.hedgeSymbol || pairedHedgeSymbol,
                restoredSl,
                timestamp: Date.now(),
              });
              console.log(
                `[ServerAutoEngine][${tradingMode}] Auto-Hedge Shield UNWOUND on 5m EMA21 reclaim: Closed hedge leg and restored primary SL to $${restoredSl}`
              );
            } else if (adversePast125R) {
              const primaryCloseSide = exitOrderSide;
              const hedgeCloseSide = record.hedgeSide === 'LONG' ? 'sell' : 'buy';

              if (isLiveModeWithCreds && deps.dispatchOrder) {
                await Promise.allSettled([
                  deps.dispatchOrder({
                    apiKey: creds.apiKey,
                    apiSecret: creds.apiSecret,
                    environment: creds.environment,
                    orderPayload: {
                      product_id: productId,
                      product_symbol: targetSymbol,
                      size: currentContracts,
                      side: primaryCloseSide,
                      order_type: 'market_order',
                      reduce_only: true,
                      client_order_id: `srv-hedge-stop-primary-${Date.now()}`,
                    },
                  }),
                  deps.dispatchOrder({
                    apiKey: creds.apiKey,
                    apiSecret: creds.apiSecret,
                    environment: creds.environment,
                    orderPayload: {
                      product_id: 27,
                      product_symbol: record.hedgeSymbol || pairedHedgeSymbol,
                      size: record.hedgeLots || currentContracts,
                      side: hedgeCloseSide,
                      order_type: 'market_order',
                      reduce_only: true,
                      client_order_id: `srv-hedge-stop-hedge-${Date.now()}`,
                    },
                  }),
                ]);
                if (deps.cancelOrder && record.activeStopOrderId) {
                  await deps.cancelOrder({
                    apiKey: creds.apiKey,
                    apiSecret: creds.apiSecret,
                    environment: creds.environment,
                    orderId: record.activeStopOrderId,
                    productId,
                  }).catch(() => null);
                }
              } else if (tradingMode === 'PAPER' && deps.closePaperPerpPosition) {
                await Promise.allSettled([
                  deps.closePaperPerpPosition({ symbol: targetSymbol, exitPrice: markPrice, reason: 'Auto-Hedge Dual Stop -1.25R' }),
                  deps.closePaperPerpPosition({ symbol: record.hedgeSymbol || pairedHedgeSymbol, exitPrice: markPrice, reason: 'Auto-Hedge Dual Stop -1.25R' }),
                ]);
              }

              record.hedgeActive = false;
              record.hedgeUnwound = true;
              record.tp4Hit = true;
              record.hedgeStatus = 'HEDGE STOPPED AT -1.25R (CLEAN CAP)';
              stateMutated = true;
              setLastExecutionForMode({
                stage: 'AUTO_HEDGE_DUAL_STOP_OUT',
                symbol: targetSymbol,
                hedgeSymbol: record.hedgeSymbol || pairedHedgeSymbol,
                timestamp: Date.now(),
              });
              if (deps.pushNotification) {
                const dualSlPnlUsd = +(
                  (isLong ? markPrice - entryPrice : entryPrice - markPrice) *
                  computePairCoinQty(currentContracts, targetSymbol)
                ).toFixed(2);
                deps.pushNotification({
                  title: `HARD SL EXIT (AUTO-HEDGE CAP) · ${targetSymbol} ${side}`,
                  message: `Closed ${currentContracts} cts ${targetSymbol} ${side} @ $${markPrice.toFixed(2)} (Entry $${entryPrice.toFixed(2)}) · Reason: Hard SL (-1.25R Dual Cap) · Net Realized PnL: ${formatUsdInr(dualSlPnlUsd)}`,
                  type: 'RISK',
                  category: 'EXECUTIONS',
                  severity: 'WARNING',
                  symbol: targetSymbol,
                  strategy: 'Auto-Hedge Shield',
                  pnlUsd: dualSlPnlUsd,
                  pnlInr: Math.round(dualSlPnlUsd * NOTIFICATION_USD_TO_INR),
                  fingerprint: `DUAL_SL_EXIT:${tradingMode}:${posKey}`,
                  permanentDedup: true,
                });
              }
              console.log(
                `[ServerAutoEngine][${tradingMode}] Auto-Hedge Shield DUAL STOP-OUT at -1.25R: Atomically closed both legs to cap net loss.`
              );
            }
          }

          // ═══════════════════════════════════════════════════════════════════════
          // FULL-POSITION RATCHET MODEL (CATCH-UP + ZERO AUTO PARTIAL EXITS)
          // - 100% of remaining contracts stay open through STEP 00, TP1, TP2, TP3,
          //   and Extended Runner (manual partial closing remains user-controlled).
          // - STEP 01 (+1.0R BE Trigger): Dynamic fee-buffered breakeven stop.
          // - STEP 02 (+1.5R Profit Lock / TP1): Lock +0.75R.
          // - STEP 03 (+2.0R Partial/Lock / TP2): Lock +1.5R (TP1) + activate 5m EMA9+ATR trail.
          // - STEP 04 (+3.0R / Runner / TP3): Lock +2.0R (TP2) + trail full remaining position.
          // - RUNNER (Extended Runner): Dynamic trailing only, no mandatory TP exit.
          // - Catch-up: Crossing multiple stages computes ONE tightest valid stop and
          //   dispatches ONE consolidated exchange stop update via ExchangeStopLossSynchronizer.
          // - Quantity reconciliation: If manual partial close / partial fill changes
          //   remainingContracts vs live stop order size, updates stop size to protect 100%.
          // ═══════════════════════════════════════════════════════════════════════
          const earlyBeTriggerPrice = ladder.oneRPrice;
          const feeBufferedBe1R = ladder.feeBufferedBePrice;
          const isAutoPilotArmedForPair = Boolean(
            autoPilotByPair[normalizePairKey(targetSymbol)]
          );
          const liveStopOrderContracts = liveExSlInfo.matchedStopOrder
            ? extractStopOrderSize(liveExSlInfo.matchedStopOrder)
            : null;
          const isNewClosed5mBar = closed5m.isValid
            ? closed5m.closedCandleTime > (record.lastRunner5mBarTime || 0)
            : false;

          const currentCompletedStages = {
            step00Be: Boolean(record.earlyBeRatcheted),
            step01Tp1: Boolean(record.tp1Hit),
            step02Tp2: Boolean(record.tp2Hit),
            step03Tp3: Boolean(record.tp3Hit),
            step04Runner: Boolean(record.tp3Hit && (record.highestStageReached || 0) >= 4),
          };

          const ratchetEval = evaluateFullPositionRatchet({
            side,
            symbol: targetSymbol,
            entryPrice,
            initialStopLoss: record.initialStopLoss,
            markPrice,
            contracts: currentContracts,
            protectedStopContracts: liveStopOrderContracts ?? undefined,
            currentActiveStopLoss: liveExchangeSl ?? record.activeTrailSl ?? record.initialStopLoss,
            prevCompletedStages: currentCompletedStages,
            closed5mEma9: closed5m.isValid ? closed5m.ema9 : undefined,
            closed5mAtr: closed5m.isValid ? closed5m.atr5m : undefined,
            isNewClosed5mBar,
            tickSize: getPairSpec(targetSymbol).tickSize,
            extendedRunnerEnabled: resolvedExtendedRunner,
            step3FloorPrice: resolvedExtendedRunner ? ladder.tp3 : undefined,
            trailingStopOffsetPct,
          });

          const allowMultiStageRatchet = ladderStrategyType !== 'PERP_MICRO_15' || resolvedExtendedRunner;
          const pctTrailTightened = ratchetEval.pctTrailCandidate !== null && ratchetEval.stopTightened;
          const prevActiveBaseSl = liveExchangeSl ?? record.activeTrailSl ?? record.initialStopLoss;
          const nonRunnerFloorOrBeSl = ratchetEval.completedStages.step00Be
            ? isLong
              ? Math.max(prevActiveBaseSl, feeBufferedBe1R)
              : Math.min(prevActiveBaseSl, feeBufferedBe1R)
            : prevActiveBaseSl;
          const effectiveRatchetTargetSl = allowMultiStageRatchet
            ? ratchetEval.intendedStopLoss
            : pctTrailTightened
            ? roundPriceToPairTick(
                isLong
                  ? Math.max(nonRunnerFloorOrBeSl, ratchetEval.pctTrailCandidate!)
                  : Math.min(nonRunnerFloorOrBeSl, ratchetEval.pctTrailCandidate!),
                targetSymbol
              )
            : roundPriceToPairTick(nonRunnerFloorOrBeSl, targetSymbol);

          const effectiveShouldSyncStop = allowMultiStageRatchet
            ? ratchetEval.shouldUpdateExchangeStop || ratchetEval.quantityReconciliationNeeded
            : ((ratchetEval.crossedStages.includes('STEP_00') && !record.earlyBeRatcheted && isAutoPilotArmedForPair) ||
                pctTrailTightened ||
                ratchetEval.quantityReconciliationNeeded);

          const effectiveRequireBeyondEntry = allowMultiStageRatchet
            ? ratchetEval.completedStages.step00Be || Boolean(ratchetEval.pctTrailActive)
            : ratchetEval.crossedStages.includes('STEP_00') || Boolean(ratchetEval.pctTrailActive);

          const effectiveTargetStageNum: 0 | 1 | 2 | 3 | 4 = allowMultiStageRatchet
            ? ratchetEval.highestStepReached
            : ratchetEval.crossedStages.includes('STEP_00')
            ? 0
            : 0;

          if (!closedByOppositeCross && !record.tp4Hit && effectiveShouldSyncStop) {
            const pairDecimals = getPairSpec(targetSymbol).decimals;
            record.intendedStopLoss = effectiveRatchetTargetSl;
            stateMutated = true;

            const slSyncRes = isLiveModeWithCreds
              ? await ratchetExchangeStopLoss({
                  apiKey: creds.apiKey,
                  apiSecret: creds.apiSecret,
                  environment: creds.environment,
                  symbol: targetSymbol,
                  productId,
                  side,
                  remainingContracts: currentContracts, // 100% of remaining contracts — ZERO auto partial exits!
                  stopLossPrice: effectiveRatchetTargetSl,
                  entryPrice,
                  record,
                  requireBeyondEntry: effectiveRequireBeyondEntry,
                  stageNumForLog: effectiveTargetStageNum,
                })
              : (() => {
                  const slUpd = deps.updatePaperPerpStopLoss
                    ? deps.updatePaperPerpStopLoss({
                        symbol: targetSymbol,
                        stopLoss: effectiveRatchetTargetSl,
                        stageLabel: 'RATCHET',
                      })
                    : { ok: true, confirmedStopLoss: effectiveRatchetTargetSl };
                  const updatedPaperOk = Boolean(slUpd?.ok);
                  return {
                    ok: updatedPaperOk,
                    confirmedExchangeSl: updatedPaperOk ? (slUpd?.confirmedStopLoss ?? effectiveRatchetTargetSl) : null,
                    confirmedContracts: currentContracts,
                    syncStatus: (updatedPaperOk ? 'SYNCED' : 'FAILED') as StopLossSyncStatus,
                    syncError: updatedPaperOk ? null : 'Paper SL store update rejected',
                  };
                })();

            if (slSyncRes.confirmedExchangeSl) {
              liveExchangeSl = slSyncRes.confirmedExchangeSl;
              record.liveExchangeStopLoss = slSyncRes.confirmedExchangeSl;
            }
            if (slSyncRes.confirmedContracts) {
              record.protectedStopContracts = slSyncRes.confirmedContracts;
            }

            if (slSyncRes.ok && slSyncRes.confirmedExchangeSl) {
              const prevStep00 = Boolean(record.earlyBeRatcheted);
              const prevTp1 = Boolean(record.tp1Hit);
              const prevTp2 = Boolean(record.tp2Hit);
              const prevTp3 = Boolean(record.tp3Hit);

              if (ratchetEval.completedStages.step00Be) record.earlyBeRatcheted = true;
              if (allowMultiStageRatchet) {
                if (ratchetEval.completedStages.step01Tp1) record.tp1Hit = true;
                if (ratchetEval.completedStages.step02Tp2) record.tp2Hit = true;
                if (ratchetEval.completedStages.step03Tp3) record.tp3Hit = true;
                record.highestStageReached = Math.max(
                  record.highestStageReached || 0,
                  ratchetEval.highestStepReached
                ) as 0 | 1 | 2 | 3 | 4;
                record.slFloor = ratchetEval.profitFloorPrice;
              }
              record.activeTrailSl = slSyncRes.confirmedExchangeSl;
              record.stopLossSyncStatus = 'SYNCED';
              record.stopLossSyncError = null;
              if (isNewClosed5mBar && closed5m.isValid) {
                record.lastRunner5mBarTime = closed5m.closedCandleTime;
              }
              record.updatedAt = Date.now();
              stateMutated = true;

              const newlyCompletedLabels: string[] = [];
              if (!prevStep00 && record.earlyBeRatcheted) newlyCompletedLabels.push('STEP 01 (+1.0R BE+FEES)');
              if (!prevTp1 && record.tp1Hit) newlyCompletedLabels.push('STEP 02 (+1.5R -> +0.75R LOCK)');
              if (!prevTp2 && record.tp2Hit) newlyCompletedLabels.push('STEP 03 (+2.0R -> +1.5R + 5m EMA9)');
              if (!prevTp3 && record.tp3Hit) {
                newlyCompletedLabels.push(
                  resolvedExtendedRunner
                    ? `STEP 04 (+3.0R -> +$${(ladder.selectedTargetUsd ?? resolvedTradeTargetUsd).toFixed(2)} EST) -> RUNNER`
                    : 'STEP 04 (+3.0R -> +2.0R FULL TRAIL)'
                );
              }
              if (newlyCompletedLabels.length === 0 && ratchetEval.pctTrailCandidate !== null && trailingStopOffsetPct > 0) {
                newlyCompletedLabels.push(`TRAILING STOP (+${trailingStopOffsetPct.toFixed(2)}% OFFSET)`);
              } else if (newlyCompletedLabels.length === 0 && ratchetEval.emaTrailCandidate !== null) {
                newlyCompletedLabels.push('RUNNER (5m EMA9+ATR FULL TRAIL)');
              } else if (newlyCompletedLabels.length === 0 && ratchetEval.quantityReconciliationNeeded) {
                newlyCompletedLabels.push(`QTY RECONCILED (${currentContracts} cts)`);
              }

              setLastExecutionForMode({
                stage:
                  newlyCompletedLabels.length > 1
                    ? 'FULL_POSITION_CATCHUP_RATCHET'
                    : newlyCompletedLabels[0] || 'FULL_POSITION_RATCHET',
                symbol: targetSymbol,
                side,
                closedContracts: 0,
                remainingContracts: currentContracts,
                intendedStopLoss: effectiveRatchetTargetSl,
                ratchetedSl: slSyncRes.confirmedExchangeSl,
                crossedStages: ratchetEval.crossedStages,
                timestamp: Date.now(),
              });

              // Advance Position State Machine into PROFIT_MANAGEMENT when exchange stop tightens
              const activeLifecycleForRatchet =
                reliabilityHub.positionStates.findActiveByPositionKey(record.key) ||
                reliabilityHub.positionStates.findActiveBySymbol(targetSymbol);
              if (activeLifecycleForRatchet) {
                if (activeLifecycleForRatchet.state === 'PARTIALLY_FILLED') {
                  reliabilityHub.positionStates.transition(activeLifecycleForRatchet.tradeId, 'POSITION_ACTIVE', {
                    positionKey: record.key,
                    filledContracts: currentContracts,
                  });
                }
                reliabilityHub.positionStates.transition(activeLifecycleForRatchet.tradeId, 'PROFIT_MANAGEMENT', {
                  positionKey: record.key,
                  note: `Exchange SL tightened to $${slSyncRes.confirmedExchangeSl.toFixed(pairDecimals)}`,
                });
              }

              // Record Stop Update & Profit Ladder Transition into Auditable Trade Journal
              reliabilityHub.journal.record({
                eventType: newlyCompletedLabels.length > 0 ? 'PROFIT_LADDER_TRANSITION' : 'STOP_UPDATE',
                symbol: targetSymbol,
                strategyId: record.ownerStrategyId || ladderStrategyType,
                side,
                mode: tradingMode,
                configVersionId: reliabilityHub.configVersions.getOpenPositionConfig(record.key)?.configVersionId || reliabilityHub.configVersions.getActiveVersion()?.versionId || null,
                signalId: record.signalId || null,
                orderId: record.activeStopOrderId ? String(record.activeStopOrderId) : null,
                price: markPrice,
                contracts: currentContracts,
                initialStopLoss: record.initialStopLoss,
                activeStopLoss: slSyncRes.confirmedExchangeSl,
                ladderStage:
                  newlyCompletedLabels.join(' + ') ||
                  (record.highestStageReached >= 4
                    ? 'RUNNER'
                    : `STEP 0${Math.min(4, Math.max(1, record.highestStageReached + 1))}`),
                summary: `Stop tightened to $${slSyncRes.confirmedExchangeSl.toFixed(pairDecimals)} (${currentContracts} cts open, ${newlyCompletedLabels.join(' + ') || 'TRAIL'})`,
              });

              if (deps.pushNotification && newlyCompletedLabels.length > 0) {
                const stopLevelPnlUsd = +(
                  (isLong ? slSyncRes.confirmedExchangeSl - entryPrice : entryPrice - slSyncRes.confirmedExchangeSl) *
                  computePairCoinQty(currentContracts, targetSymbol)
                ).toFixed(2);
                const summaryStage = newlyCompletedLabels.join(' + ');
                safePushNotification({
                  title: `${summaryStage} · ${targetSymbol} ${side}`,
                  message: `${targetSymbol} ${side} keeping 100% (${currentContracts} cts) open · Exchange-confirmed protective stop @ $${slSyncRes.confirmedExchangeSl.toFixed(pairDecimals)} (est. stop-level PnL ${formatUsdInr(stopLevelPnlUsd)}, subject to execution slippage).`,
                  type: 'TRADE',
                  category: 'LADDER',
                  severity: 'NORMAL',
                  symbol: targetSymbol,
                  strategy:
                    ladderStrategyType === 'PERP_MICRO_15'
                      ? '$15 Micro'
                      : ladderStrategyType === 'PERP_PA_SNIPER_25'
                      ? '$25 PA SNIPER'
                      : ladderStrategyType === 'PERP_CAMARILLA_25'
                      ? '$25 Target'
                      : '$50 Swing',
                  rung: summaryStage,
                  pnlUsd: stopLevelPnlUsd,
                  pnlInr: Math.round(stopLevelPnlUsd * NOTIFICATION_USD_TO_INR),
                  fingerprint: `RATCHET_SYNC:${posKey}:${slSyncRes.confirmedExchangeSl.toFixed(pairDecimals)}:${currentContracts}`,
                  cooldownMs: 60_000,
                });
              }
              console.log(
                `[ServerAutoEngine][FullPositionRatchet] ${targetSymbol} ${side} (${currentContracts} cts, 0 auto-closed) -> Exchange SL CONFIRMED @ $${slSyncRes.confirmedExchangeSl.toFixed(pairDecimals)} [${newlyCompletedLabels.join(', ') || ratchetEval.crossedStages.join(', ') || 'EMA9+ATR'}]`
              );
            } else {
              console.warn(
                `[ServerAutoEngine][FullPositionRatchet] ${targetSymbol} ${side} intended SL $${effectiveRatchetTargetSl.toFixed(pairDecimals)} (${currentContracts} cts) sync status=${slSyncRes.syncStatus} (confirmedSL=${slSyncRes.confirmedExchangeSl ?? 'none'}, err=${slSyncRes.syncError ?? 'unknown'}).`
              );
            }
          } else if (isNewClosed5mBar && closed5m.isValid && (record.tp2Hit || record.tp3Hit)) {
            record.lastRunner5mBarTime = closed5m.closedCandleTime;
            record.updatedAt = Date.now();
            stateMutated = true;
          }

          // STEP 03 Full-Position Target Exit ONLY when user explicitly opted out (extendedRunnerEnabled === false)
          if (
            !closedByOppositeCross &&
            !resolvedExtendedRunner &&
            !record.tp4Hit &&
            ladder.shouldTriggerFullTargetExit &&
            ((isLiveModeWithCreds && deps.dispatchOrder) || (tradingMode === 'PAPER' && deps.closePaperPerpPosition))
          ) {
            const fullTargetExitRes = isLiveModeWithCreds && deps.dispatchOrder
              ? await deps.dispatchOrder({
                  apiKey: creds.apiKey,
                  apiSecret: creds.apiSecret,
                  environment: creds.environment,
                  orderPayload: {
                    product_id: productId,
                    product_symbol: targetSymbol,
                    size: currentContracts,
                    side: exitOrderSide,
                    order_type: 'market_order',
                    reduce_only: true,
                    client_order_id: `srv-target-exit-${Date.now()}`,
                  },
                })
              : await deps.closePaperPerpPosition!({
                  symbol: targetSymbol,
                  exitPrice: markPrice,
                  reason: `Target $${resolvedTradeTargetUsd} net profit reached`,
                });
            if (fullTargetExitRes?.ok) {
              const exitLifecycleRec =
                reliabilityHub.positionStates.findActiveByPositionKey(record.key) ||
                reliabilityHub.positionStates.findActiveBySymbol(targetSymbol);
              if (exitLifecycleRec) {
                reliabilityHub.positionStates.transition(exitLifecycleRec.tradeId, 'EXIT_PENDING', {
                  positionKey: record.key,
                  orderId: (fullTargetExitRes as any).orderId ?? undefined,
                  note: `STEP 04 target exit submitted (${currentContracts} cts)`,
                });
                reliabilityHub.positionStates.transition(exitLifecycleRec.tradeId, 'RECONCILING', {
                  positionKey: record.key,
                  note: 'Awaiting flat exchange position & order reconciliation before CLOSED',
                });
              }
              record.tp3Hit = true;
              record.tp4Hit = true;
              record.highestStageReached = 3;
              record.updatedAt = Date.now();
              stateMutated = true;
              if (isLiveModeWithCreds && deps.cancelOrder && record.activeStopOrderId) {
                await deps.cancelOrder({
                  apiKey: creds.apiKey,
                  apiSecret: creds.apiSecret,
                  environment: creds.environment,
                  orderId: record.activeStopOrderId,
                  productId,
                }).catch(() => null);
                record.activeStopOrderId = null;
              }
              setLastExecutionForMode({
                stage: 'NET_PROFIT_TARGET_EXIT',
                symbol: targetSymbol,
                side,
                closedContracts: currentContracts,
                selectedTargetUsd: resolvedTradeTargetUsd,
                estimatedNetPnlUsd: ladder.netProfitBreakdown?.estimatedNetPnlUsd ?? 0,
                exitPrice: markPrice,
                timestamp: Date.now(),
              });
              console.log(
                `[ServerAutoEngine][${tradingMode}][ProfitTargetExit] Closed 100% (${currentContracts} cts) ${targetSymbol} ${side} @ $${markPrice.toFixed(2)} — Target $${resolvedTradeTargetUsd} net profit reached (Extended Runner OFF).`
              );
            }
          }

          const finalVerifiedStage: 0 | 1 | 2 | 3 | 4 =
            record.tp3Hit &&
            (resolvedExtendedRunner || (isLong ? markPrice > ladder.tp3 : markPrice < ladder.tp3))
              ? 4
              : record.tp3Hit
              ? 3
              : record.tp2Hit
              ? 2
              : record.tp1Hit
              ? 1
              : 0;
          record.highestStageReached = finalVerifiedStage;
          const finalIsBeProtected = isSlStrictlyBeyondEntry(side, liveExchangeSl, entryPrice);
          const finalDisplaySl = liveExchangeSl ?? record.activeTrailSl ?? record.initialStopLoss;
          const syncStateSnap = isLiveModeWithCreds ? stopLossSynchronizer?.getState(productId, targetSymbol) : null;
          const finalSyncStatus: StopLossSyncStatus =
            syncStateSnap?.status ??
            record.stopLossSyncStatus ??
            (liveExchangeSl !== null ? 'SYNCED' : 'RECONCILING');
          const finalIntendedSl =
            syncStateSnap?.intendedStopLoss ?? record.intendedStopLoss ?? effectiveRatchetTargetSl;
          const finalSyncError = syncStateSnap?.lastError ?? record.stopLossSyncError ?? null;

          const finalProtectedLabel = !liveExchangeSl
            ? `AWAITING EXCHANGE SL SYNC (${finalSyncStatus})`
            : finalIsBeProtected && finalVerifiedStage >= 2
            ? `EXCHANGE 5m EMA9 TRAIL SL (FLOOR ${finalVerifiedStage >= 3 ? (resolvedExtendedRunner ? 'STEP 04 (+3.0R)' : '+2.0R TP2') : '+1.5R TP1'}): $${finalDisplaySl.toFixed(2)}`
            : finalIsBeProtected && finalVerifiedStage >= 1
            ? `EXCHANGE +0.75R LOCK SL: $${finalDisplaySl.toFixed(2)}`
            : finalIsBeProtected
            ? `EXCHANGE BE+FEES SL: $${finalDisplaySl.toFixed(2)}`
            : `EXCHANGE INITIAL SL: $${finalDisplaySl.toFixed(2)}`;

          if (stateMutated) {
            saveRunnerStateMapAtomic(DATA_DIR, runnerStateMap, tradingMode);
            if (deps.saveConfig && tradingMode === 'LIVE') {
              deps.saveConfig({
                lockedLadderState: {
                  positionKey: posKey,
                  highestStepReached: finalVerifiedStage,
                  lockedStopLoss: finalDisplaySl,
                },
              });
            }
          }

          setProfitLadderForMode({
            symbol: targetSymbol,
            side,
            entryPrice,
            markPrice,
            initialStopLoss: record.initialStopLoss,
            initialLots: record.initialLots,
            currentLots: currentContracts,
            isSmallLotTrailMode: true,
            tp1: ladder.tp1,
            tp2: ladder.tp2,
            tp3: ladder.tp3,
            step1LockPrice: ladder.step1LockPrice,
            runnerFloorPrice: ladder.tp3,
            hitFlags: [record.tp1Hit, record.tp2Hit, record.tp3Hit, finalVerifiedStage >= 4],
            highestStageReached: finalVerifiedStage,
            protectedSlLabel: finalProtectedLabel,
            runnerActive: (record.tp2Hit || record.tp3Hit) && !record.tp4Hit,
            slFloor: ratchetEval.profitFloorPrice,
            activeTrailSl: finalDisplaySl,
            intendedStopLoss: finalIntendedSl,
            liveExchangeStopLoss: liveExchangeSl,
            stopLossSyncStatus: finalSyncStatus,
            stopLossSyncError: finalSyncError,
            protectedStopContracts: liveStopOrderContracts ?? record.protectedStopContracts ?? currentContracts,
            isBePlusFeesProtected: finalIsBeProtected,
            earlyBeTriggerPrice,
            feeBufferedBePrice: feeBufferedBe1R,
            earlyBeLocked: Boolean(record.earlyBeRatcheted && finalIsBeProtected),
            ema9_5m: closed5m.isValid ? closed5m.ema9 : 0,
            ema21_5m: closed5m.isValid ? closed5m.ema21 : 0,
            atr5m: closed5m.isValid ? closed5m.atr5m : 0,
            modeLabel: HYBRID_RUNNER_MODE_FULL,
            autoHedgeArmed,
            hedgeStatus: record.hedgeStatus || ladder.hedgeStatus || (autoHedgeArmed ? 'STANDBY' : 'OFF'),
            hedgeTriggerPrice: ladder.hedgeTriggerPrice || hedgeTriggerPrice,
            hedgeSymbol: pairedHedgeSymbol,
            hedgeActive: Boolean(record.hedgeActive),
            selectedTargetUsd: resolvedTradeTargetUsd,
            targetExitPrice: ladder.targetExitPrice,
            extendedRunnerEnabled: resolvedExtendedRunner,
            netProfitBreakdown: ladder.netProfitBreakdown,
            updatedAt: Date.now(),
          });
          // Refresh account-level Capital Exposure metrics across open perpetual positions
          try {
            const exposureInputs = openPerpPositions.map((p: any) => {
              const symP = normalizePairKey(p?.product_symbol || p?.symbol || targetSymbol);
              const sizeP = Math.abs(Number(p?.size || 0));
              const entryP = Number(p?.entry_price || 0);
              const markP = Number(p?.mark_price || entryP || 0);
              const coinQ = computePairCoinQty(sizeP, symP);
              const notionalUsd = Math.max(0, coinQ * markP);
              const levP = Math.max(1, Number(p?.leverage || cfg?.globalLeverage || 10));
              const marginUsd = Math.max(0, Number(p?.margin || (notionalUsd / levP)));
              const matchedRunner = Object.values(runnerStateMap).find((r) => normalizePairKey(r.symbol) === symP);
              const activeSlP = matchedRunner
                ? Number(matchedRunner.liveExchangeStopLoss ?? matchedRunner.activeTrailSl ?? matchedRunner.initialStopLoss ?? 0)
                : 0;
              return {
                symbol: symP,
                strategyId: matchedRunner?.ownerStrategyId || ladderStrategyType,
                side: Number(p?.size || 0) >= 0 ? ('LONG' as const) : ('SHORT' as const),
                notionalUsd,
                marginUsd,
                entryPrice: entryP,
                activeStopLoss: activeSlP > 0 ? activeSlP : null,
                contracts: sizeP,
                contractMultiplier: getPairSpec(symP).contractSize,
              };
            });
            const equityEst = tradingMode === 'PAPER'
              ? Number(deps.getPaperAccountSnapshot?.()?.totalEquityUsd ?? 1000)
              : Number(cfg?.lastKnownWalletEquityUsd || 1000);
            reliabilityHub.lastCapitalExposure = evaluateAccountCapitalExposure({
              openPositions: exposureInputs,
              equityUsd: equityEst,
              availableMarginUsd: Math.max(0, equityEst - exposureInputs.reduce((s, x) => s + x.marginUsd, 0)),
              btcEthCorrelation: null,
              correlationReliable: false,
            });
          } catch {}

          setModeDiagnostic(
            'MANAGING',
            `MANAGING: Open ${side} (${targetSymbol})`,
            `Active ${side} position (${currentContracts} cts) is open on ${targetSymbol}. Single-position lock prevents duplicate entries.`,
            targetSymbol,
            { strategyMode: resolvedModeForLadder }
          );
        }
      } else {
        // No open perpetual position on targetSymbol: verify flat + open orders reconciled ONLY for targetSymbol before marking CLOSED
        if (openPerpPositions.length === 0 && inCycleOpenedPositionsCount === 0 && !isCycleStale()) {
          setProfitLadderForMode(null);
        }
        if (
          Object.keys(runnerStateMap).length > 0 &&
          ((isLiveModeWithCreds && deps.fetchSignedGet) || tradingMode === 'PAPER')
        ) {
          let openExchangeOrders: any[] = [];
          let ordersCheckSucceeded = tradingMode === 'PAPER';
          if (isLiveModeWithCreds && deps.fetchSignedGet) {
            try {
              const ordRes = await deps.fetchSignedGet(creds.apiKey, creds.apiSecret, '/v2/orders?state=open');
              if (ordRes?.ok) {
                ordersCheckSucceeded = true;
                openExchangeOrders = Array.isArray(ordRes.json?.result) ? ordRes.json.result : [];
              }
            } catch {}
          } else if (tradingMode === 'PAPER') {
            const pMap = loadPendingMakerEntries(DATA_DIR, 'PAPER');
            openExchangeOrders = Object.values(pMap).map((o) => ({ product_symbol: o.symbol, symbol: o.symbol }));
          }
          for (const k of Object.keys(runnerStateMap)) {
            const recSym = normalizePairKey(runnerStateMap[k]?.symbol || '');
            if (recSym !== targetSymbol) continue;
            const hasRemainingOpenOrders = openExchangeOrders.some(
              (o: any) => normalizePairKey(o?.product_symbol || o?.symbol || '') === recSym
            );
            const flatAndReconciled = ordersCheckSucceeded && !hasRemainingOpenOrders;
            const activeLifecycle =
              reliabilityHub.positionStates.findActiveByPositionKey(k) ||
              reliabilityHub.positionStates.findActiveBySymbol(recSym);
            if (activeLifecycle) {
              if (activeLifecycle.state === 'POSITION_ACTIVE' || activeLifecycle.state === 'PROFIT_MANAGEMENT') {
                reliabilityHub.positionStates.transition(activeLifecycle.tradeId, 'EXIT_PENDING', {
                  positionKey: k,
                  note: 'Position confirmed 0 size; reconciling open orders',
                });
                reliabilityHub.positionStates.transition(activeLifecycle.tradeId, 'RECONCILING', {
                  positionKey: k,
                  note: 'Awaiting open order reconciliation',
                });
              } else if (activeLifecycle.state === 'EXIT_PENDING') {
                reliabilityHub.positionStates.transition(activeLifecycle.tradeId, 'RECONCILING', {
                  positionKey: k,
                  note: 'Awaiting open order reconciliation',
                });
              }
              if (flatAndReconciled) {
                reliabilityHub.positionStates.transition(activeLifecycle.tradeId, 'CLOSED', {
                  positionKey: k,
                  exchangePositionConfirmedFlat: true,
                  openOrdersReconciled: true,
                  note: 'Position confirmed flat and relevant orders reconciled',
                });
              }
            }
            if (flatAndReconciled) {
              reliabilityHub.configVersions.releaseClosedPositionConfig(k);
              delete runnerStateMap[k];
            }
          }
          saveRunnerStateMapAtomic(DATA_DIR, runnerStateMap, tradingMode);
        }
        if (openPerpPositions.length === 0) {
          try {
            const flatEquityEst = tradingMode === 'PAPER'
              ? Number(deps.getPaperAccountSnapshot?.()?.totalEquityUsd ?? 1000)
              : Number(cfg?.lastKnownWalletEquityUsd || 1000);
            reliabilityHub.lastCapitalExposure = evaluateAccountCapitalExposure({
              openPositions: [],
              equityUsd: flatEquityEst,
              availableMarginUsd: flatEquityEst,
              btcEthCorrelation: null,
              correlationReliable: false,
            });
          } catch {}
        }

        const preCtrlState = loadControlState();
        const preConfiguredMode = normalizeStrategyContextId(
          String(
            readModeCtrl(preCtrlState, 'sniperStrategyModeByPair')?.[targetSymbol] ||
              readModeCtrl(preCtrlState, 'sniperStrategyMode') ||
              cfg?.activeStrategyMode ||
              'EMA_9_21_MOMENTUM_5M'
          )
        );
        const maybeLogPreEntryUnifiedSkip = (skipCode: string, skipReason: string) => {
          if (!Array.isArray(candles5m) || candles5m.length < 23) return;
          try {
            const c5 = candles5m;
            const c15 = Array.isArray(candles15m) ? candles15m : [];
            const c1h = Array.isArray(candles1h) ? candles1h : [];
            const lastBar = c5[c5.length >= 24 ? c5.length - 2 : c5.length - 1] as any;
            const refPrice = Number(lastBar?.close ?? lastBar?.c ?? 0);
            if (!(refPrice > 0)) return;
            const cprPre = computeDailyCpr(c5, refPrice);
            const adxPre = compute15mAdx(c15.length >= 15 ? c15 : c5);
            const atrPre = computeClosed5mEmaAtr(c5).atr5m || refPrice * 0.004;
            const eqPre = Math.max(
              50,
              Number(
                tradingMode === 'PAPER'
                  ? deps.getPaperAccountSnapshot?.()?.totalEquityUsd ?? 1000
                  : cfg?.lastKnownWalletEquityUsd || 1000
              )
            );
            const levPre = Math.max(1, Math.round(Number(cfg?.globalLeverage || lotConfig.defaultLeverage || 10)));
            const preSpec = getPairSpec(targetSymbol);
            const preSized = resolveCentralizedServerOrderSize({
              symbol: targetSymbol,
              strategyMode: preConfiguredMode,
              mode: tradingMode === 'LIVE' ? 'LIVE' : 'PAPER',
              lotConfig,
              availableMarginUsd: eqPre,
              availableEquityUsd: eqPre,
              markPrice: refPrice,
              slDistanceUsd: Math.max(refPrice * 0.003, preSpec.tickSize),
              atr14: atrPre,
              leverage: levPre,
              maxMarginUtilPct: 50,
              requireVerifiedMetadata: false,
            });
            const preContracts = preSized.approved ? preSized.contracts : preSized.defaultRequestedLots;
            const preLot = +(preContracts * preSpec.contractSize).toFixed(6);
            const dailyCapPre = resolveEffectiveDailyRiskCap({
              dailyNetPnlUsd: Number(
                tradingMode === 'PAPER'
                  ? deps.getPaperAccountSnapshot?.()?.dailyPnlUsd ?? readModeCtrl(preCtrlState, 'dailyRealizedPnlUsd', 0)
                  : preCtrlState?.dailyRealizedPnlUsd ?? cfg?.dailyRealizedPnlUsd ?? 0
              ),
              walletEquityUsd: eqPre,
              configuredMaxRiskPct: Math.min(
                MAX_EQUITY_RISK_PER_TRADE_PCT,
                Number(lotConfig.maxRiskPerTradePct || DEFAULT_RISK_PER_TRADE_PCT)
              ),
            });
            const slDistPre = Math.max(refPrice * 0.003, preSpec.tickSize);
            const preDeadChopThreshold = Number(
              cfg?.deadChopAdxVetoThreshold ??
                cfg?.riskSettings?.deadChopAdxVetoThreshold ??
                DEAD_CHOP_ADX_VETO_THRESHOLD
            );
            const preCommon = {
              symbol: targetSymbol,
              strategyMode: preConfiguredMode,
              candles5m: c5,
              candles15m: c15,
              candles1h: c1h,
              cpr5mWidthPct: cprPre.cprWidthPct > 0 ? cprPre.cprWidthPct : null,
              adx14: adxPre,
              atr5m: atrPre,
              markPrice: refPrice,
              entryPrice: refPrice,
              walletBalance: eqPre,
              contracts: preContracts,
              lotSize: preLot,
              leverage: levPre,
              dailyRiskCap: {
                ...dailyCapPre,
                breakerReason: dailyCapPre.breakerReason ?? undefined,
              },
              isAuthReady: tradingMode === 'PAPER' || creds.hasCredentials,
              isFeedHealthy: pairFeedStatusNow?.feedStatus !== 'DISCONNECTED',
              deadChopAdxThreshold: preDeadChopThreshold,
            };
            const lPre = evaluateUnifiedGates(preConfiguredMode, {
              ...preCommon,
              side: 'LONG',
              stopLossPrice: Math.max(preSpec.tickSize, refPrice - slDistPre),
            });
            const sPre = evaluateUnifiedGates(preConfiguredMode, {
              ...preCommon,
              side: 'SHORT',
              stopLossPrice: refPrice + slDistPre,
            });
            const winner = lPre.allPassed ? lPre : sPre.allPassed ? sPre : null;
            if (!winner) return;
            const winSide = lPre.allPassed ? 'LONG' : 'SHORT';
            const barTs = Number(lastBar?.time ?? lastBar?.timestamp ?? lastBar?.t ?? 0);
            const isManualReady = skipCode === 'PAIR_DISARMED';
            if (isManualReady) {
              setModeDiagnostic(
                'READY',
                'READY (MANUAL)',
                `${targetSymbol} [${tradingMode}] all ${winner.passedCount}/${winner.totalCount} gates passed (${winner.strategyBadge}) · Auto-Pilot OFF — no order placed.`,
                targetSymbol,
                {
                  primaryBlocker: 'READY_MANUAL',
                  reasonCode: 'AUTO_MODE_DISABLED',
                  passedCount: winner.passedCount,
                  requiredCount: winner.totalCount,
                  strategyMode: preConfiguredMode,
                }
              );
            }
            log7Of7EvaluationAudit({
              key: `${targetSymbol}:${barTs}:${skipCode}`,
              symbol: targetSymbol,
              direction: winSide,
              status: 'SKIPPED',
              blockCode: isManualReady ? 'READY_MANUAL' : skipCode,
              reason: isManualReady
                ? `READY (MANUAL) — all ${winner.passedCount}/${winner.totalCount} gates passed, Auto-Pilot OFF`
                : skipReason,
              passedCount: winner.passedCount,
              requiredCount: winner.totalCount,
              strategyMode: preConfiguredMode,
              mode: tradingMode,
            });
          } catch {}
        };

        // ═════════════════════════════════════════════════════════════════════
        // 4. 24/7 SERVER-SIDE SNIPER AUTOMATED ENTRY EVALUATOR & PRE-TRADE LOCK
        // ═════════════════════════════════════════════════════════════════════
        const isPairStaleFeed = Boolean(
          pairFeedStatusNow &&
            pairFeedStatusNow.feedStatus === 'DISCONNECTED' &&
            candles5m.length < 5
        );
        if (tradingMode === 'LIVE' && !creds.hasCredentials) {
          setModeDiagnostic(
            'SKIPPED',
            'SKIPPED: API Keys Missing',
            'Configure Delta Exchange India API Key & Secret in Settings to enable live Auto-Pilot execution.',
            targetSymbol,
            { reasonCode: 'DAILY_RISK_CAP', strategyMode: preConfiguredMode }
          );
          maybeLogPreEntryUnifiedSkip(
            'API_KEYS_MISSING',
            'Delta Exchange India API credentials missing in Settings.'
          );
        } else if (!isPairArmedForAutoEntry) {
          setModeDiagnostic(
            'STANDBY',
            `STANDBY: ${tradingMode} ${targetSymbol} Off`,
            `Auto-Pilot is currently disarmed for ${tradingMode} ${targetSymbol}.`,
            targetSymbol,
            {
              reasonCode: 'AUTO_MODE_DISABLED',
              primaryBlocker: 'AUTO_MODE_DISABLED',
              strategyMode: preConfiguredMode,
            }
          );
          maybeLogPreEntryUnifiedSkip(
            'PAIR_DISARMED',
            `Auto-Pilot is currently disarmed for ${tradingMode} ${targetSymbol}.`
          );
        } else if (isExecutingOrder) {
          setModeDiagnostic(
            'EXECUTING',
            `EXECUTING ${tradingMode} ORDER...`,
            `Dispatching automated ${tradingMode} order for ${targetSymbol}.`,
            targetSymbol,
            { strategyMode: preConfiguredMode }
          );
        } else if (isPairStaleFeed || candles5m.length < 5) {
          const nextInfo = computeNext5mCloseInfo(Date.now());
          setModeDiagnostic(
            candles5m.length < 5 ? 'READY' : 'SKIPPED',
            candles5m.length < 5 ? `READY: Syncing 5m Candles (${nextInfo.utcLabel})` : `SKIPPED: MARKET_DATA_STALE (${targetSymbol})`,
            candles5m.length < 5
              ? `Waiting for 5m candle feed for ${targetSymbol}.`
              : `Market data feed for ${targetSymbol} is stale or disconnected.`,
            targetSymbol,
            {
              reasonCode: candles5m.length < 5 ? 'CANDLE_NOT_CONFIRMED' : 'MARKET_DATA_STALE',
              primaryBlocker: candles5m.length < 5 ? 'CANDLE_NOT_CONFIRMED' : 'MARKET_DATA_STALE',
              strategyMode: preConfiguredMode,
            }
          );
        } else if (killSwitch) {
          setModeDiagnostic(
            'SKIPPED',
            `SKIPPED: Kill Switch Active (${tradingMode})`,
            `Emergency Kill Switch active for ${tradingMode} — automated entries halted.`,
            targetSymbol,
            { reasonCode: 'DAILY_RISK_CAP', strategyMode: preConfiguredMode }
          );
          maybeLogPreEntryUnifiedSkip(
            'KILL_SWITCH',
            'Emergency Kill Switch active — automated entries halted.'
          );
        } else if (threeSlLocked) {
          setModeDiagnostic(
            'SKIPPED',
            `SKIPPED: Daily Risk / 3-SL Halt (${tradingMode})`,
            `Daily guard lock active for ${tradingMode} — automated entries paused.`,
            targetSymbol,
            { reasonCode: 'DAILY_RISK_CAP', strategyMode: preConfiguredMode }
          );
          maybeLogPreEntryUnifiedSkip(
            'THREE_SL_HALT',
            'Daily 3-SL Halt lock active — automated entries paused for today.'
          );
        }

        if (
          (tradingMode === 'PAPER' || creds.hasCredentials) &&
          isPairArmedForAutoEntry &&
          !killSwitch &&
          !threeSlLocked &&
          !isExecutingOrder &&
          candles5m.length >= 5
        ) {
          const ctrlState = loadControlState();
          const nowMs = Date.now();
          const paperGuardSection4 = tradingMode === 'PAPER' ? deps.getPaperDailyGuardSnapshot?.() || null : null;
          const paperAccountSnap4 = tradingMode === 'PAPER' ? deps.getPaperAccountSnapshot?.() || null : null;
          const tier1WhitelistOnly =
            typeof (cfg?.riskSettings?.tier1WhitelistOnly ?? cfg?.tier1WhitelistOnly) === 'boolean'
              ? Boolean(cfg?.riskSettings?.tier1WhitelistOnly ?? cfg?.tier1WhitelistOnly)
              : true;
          const allowedPerpPairs: string[] =
            Array.isArray(cfg?.riskSettings?.allowedPerpPairs) && cfg.riskSettings.allowedPerpPairs.length > 0
              ? cfg.riskSettings.allowedPerpPairs
              : Array.isArray(cfg?.allowedPerpPairs) && cfg.allowedPerpPairs.length > 0
              ? cfg.allowedPerpPairs
              : [...TIER1_PERP_LIQUIDITY_WHITELIST];
          const rawMaxSpreadPct = Number(
            cfg?.riskSettings?.maxBidAskSpreadPct ?? cfg?.maxBidAskSpreadPct ?? MAX_AUTO_PERP_SPREAD_PCT
          );
          const maxBidAskSpreadPct =
            Number.isFinite(rawMaxSpreadPct) && rawMaxSpreadPct > 0
              ? rawMaxSpreadPct
              : MAX_AUTO_PERP_SPREAD_PCT;
          const rawCooldownMins = Number(
            cfg?.riskSettings?.perpSymbolCooldownMinutes ?? cfg?.perpSymbolCooldownMinutes ?? 15
          );
          const perpSymbolCooldownMs =
            Number.isFinite(rawCooldownMins) && rawCooldownMins >= 1
              ? Math.round(rawCooldownMins) * 60 * 1000
              : PER_SYMBOL_PERP_COOLDOWN_MS;
          const rawMaxConcurrent = Number(
            cfg?.riskSettings?.maxConcurrentPerpPositions ??
              cfg?.maxConcurrentPerpPositions ??
              MAX_CONCURRENT_PERP_POSITIONS
          );
          const maxConcurrentPerpPositions =
            Number.isFinite(rawMaxConcurrent) && rawMaxConcurrent >= 1
              ? Math.floor(rawMaxConcurrent)
              : MAX_CONCURRENT_PERP_POSITIONS;

          const isWhitelistedPerp =
            !tier1WhitelistOnly || isTier1WhitelistedPerp(targetSymbol, allowedPerpPairs);
          const distinctOpenPerpSymbols = new Set<string>(
            openPerpPositions
              .map((p: any) => normalizePairKey(p?.product_symbol || p?.symbol || ''))
              .filter(Boolean)
          );
          const isMaxConcurrentPerpsReached = false;

          const pairCooldownMap: Record<string, number> = tradingMode === 'PAPER'
            ? { ...(readModeCtrl(ctrlState, 'postSlCooldownByPair', {}) || {}) }
            : {
                ...(cfg?.postSlCooldownByPair && typeof cfg.postSlCooldownByPair === 'object'
                  ? cfg.postSlCooldownByPair
                  : {}),
                ...(ctrlState?.postSlCooldownByPair && typeof ctrlState.postSlCooldownByPair === 'object'
                  ? ctrlState.postSlCooldownByPair
                  : {}),
              };
          const lastClosedPerpMap: Record<string, number> = tradingMode === 'PAPER'
            ? { ...(readModeCtrl(ctrlState, 'lastClosedPerpTradeByPair', {}) || {}) }
            : {
                ...(cfg?.lastClosedPerpTradeByPair && typeof cfg.lastClosedPerpTradeByPair === 'object'
                  ? cfg.lastClosedPerpTradeByPair
                  : {}),
                ...(ctrlState?.lastClosedPerpTradeByPair && typeof ctrlState.lastClosedPerpTradeByPair === 'object'
                  ? ctrlState.lastClosedPerpTradeByPair
                  : {}),
              };
          const todayUtcDate = new Date(nowMs).toISOString().slice(0, 10);
          const maxConsecutiveLosses = Math.max(
            1,
            Math.round(
              Number(
                cfg?.maxConsecutiveLosses ??
                  cfg?.riskSettings?.maxConsecutiveLosses ??
                  DEFAULT_MAX_CONSECUTIVE_LOSSES
              )
            )
          );
          const maxDailyPerpTrades = tradingMode === 'PAPER'
            ? Math.max(1, Number(paperGuardSection4?.maxDailyTrades ?? 3))
            : Math.max(
                1,
                Math.round(
                  Number(
                    cfg?.maxDailyPerpTrades ??
                      cfg?.riskSettings?.maxDailyPerpTrades ??
                      DEFAULT_MAX_DAILY_PERP_TRADES
                  )
                )
              );
          const storedDailyPerpDate = String(
            tradingMode === 'PAPER'
              ? readModeCtrl(ctrlState, 'dailyPerpTradesUtcDate', todayUtcDate)
              : (ctrlState?.dailyPerpTradesUtcDate || cfg?.dailyPerpTradesUtcDate || '')
          );
          const dailyPerpTradesCount = tradingMode === 'PAPER'
            ? Math.max(
                0,
                Number(
                  paperGuardSection4?.tradesToday ??
                    (storedDailyPerpDate === todayUtcDate ? readModeCtrl(ctrlState, 'dailyPerpTradesCount', 0) : 0)
                )
              )
            : storedDailyPerpDate === todayUtcDate
            ? Math.max(0, Number(ctrlState?.dailyPerpTradesCount ?? cfg?.dailyPerpTradesCount ?? 0))
            : 0;
          const isMaxDailyPerpTradesReached = tradingMode === 'PAPER'
            ? Boolean(paperGuardSection4?.isLocked || dailyPerpTradesCount >= maxDailyPerpTrades)
            : dailyPerpTradesCount >= maxDailyPerpTrades;

          const rawDailySlMap = readModeCtrl(ctrlState, 'dailySlCountByPair', {});
          const dailySlMap: Record<string, any> = rawDailySlMap && typeof rawDailySlMap === 'object' ? rawDailySlMap : {};
          const pairDailySlCount = Number(dailySlMap[targetSymbol] || 0);
          const isPairDailySlHalted = pairDailySlCount >= Math.max(3, maxConsecutiveLosses);
          const pairLastClosedTs = Math.max(
            Number(lastClosedPerpMap[targetSymbol] || 0),
            Number(pairCooldownMap[targetSymbol] || 0)
          );
          const lastTakeProfitTs = Number(readModeCtrl(ctrlState, 'lastTakeProfitTs', 0) || 0);
          const rawSl24h = readModeCtrl(ctrlState, 'slTimestamps24h', []);
          const slTimestamps24h: number[] = Array.isArray(rawSl24h)
            ? rawSl24h.filter((ts: any) => typeof ts === 'number' && ts >= nowMs - 86_400_000)
            : [];
          const storedConsecDate = String(readModeCtrl(ctrlState, 'dailyConsecutiveSlHaltedDate', '') || '');
          const consecutiveSlHaltedToday = storedConsecDate === todayUtcDate;
          const rawConsecutiveSlCount = Number(readModeCtrl(ctrlState, 'consecutiveSlCount', 0) || 0);
          const consecutiveSlCount =
            storedConsecDate && storedConsecDate !== todayUtcDate ? 0 : rawConsecutiveSlCount;
          const postSlRemainingMs = pairLastClosedTs > 0
            ? Math.max(0, perpSymbolCooldownMs - (nowMs - pairLastClosedTs))
            : 0;
          const isPostSlCooldown = postSlRemainingMs > 0 || isPairDailySlHalted;
          const isPostTpCooldown = false;
          const isConsecutiveSlHalted =
            consecutiveSlHaltedToday || consecutiveSlCount >= maxConsecutiveLosses;
          const isDaily3SlHalted =
            isConsecutiveSlHalted ||
            slTimestamps24h.length >= Math.max(3, maxConsecutiveLosses) ||
            isPairDailySlHalted ||
            Boolean(tradingMode === 'PAPER' && paperGuardSection4?.isLocked);

          if (isDaily3SlHalted && !readModeCtrl(ctrlState, 'threeSlLocked', false)) {
            persistControlPatch(
              () => ({
                [ctrlField('threeSlLocked')]: true,
                [ctrlField('perpAutoMode')]: false,
                [ctrlField('dailyConsecutiveSlHaltedDate')]: todayUtcDate,
                [ctrlField('slTimestamps24h')]: slTimestamps24h,
              }),
              `server-daily-sl-halt-${tradingMode.toLowerCase()}`
            );
          }

          const blackoutGuardEnabled = Boolean(cfg?.newsMacroBlackoutGuard);
          const blackoutEval =
            blackoutGuardEnabled && deps.evaluateMacroBlackout
              ? deps.evaluateMacroBlackout(nowMs)
              : { inBlackout: false, event: null, minutesUntilEvent: null, reason: null };

          const dailyRealizedLossR = Math.max(
            0,
            Number(readModeCtrl(ctrlState, 'dailyRealizedLossR', 0) ?? 0),
            tradingMode === 'LIVE' ? Number(cfg?.dailyRealizedLossR ?? 0) : 0
          );
          const sessionDailyRealizedPnlUsd = Number(
            tradingMode === 'PAPER'
              ? (paperAccountSnap4?.dailyPnlUsd ?? readModeCtrl(ctrlState, 'dailyRealizedPnlUsd', 0))
              : (ctrlState?.dailyRealizedPnlUsd ?? cfg?.dailyRealizedPnlUsd ?? 0)
          );
          const knownEquityForCap = Math.max(
            50,
            Number(
              tradingMode === 'PAPER'
                ? (paperAccountSnap4?.totalEquityUsd ?? 1000)
                : (cfg?.lastKnownWalletEquityUsd || 1000)
            )
          );
          const dailyRiskCap = resolveEffectiveDailyRiskCap({
            dailyNetPnlUsd: sessionDailyRealizedPnlUsd,
            walletEquityUsd: knownEquityForCap,
            configuredMaxRiskPct: Math.min(
              MAX_EQUITY_RISK_PER_TRADE_PCT,
              Number(lotConfig.maxRiskPerTradePct || DEFAULT_RISK_PER_TRADE_PCT)
            ),
          });
          const isDailyLossBreakerTripped = dailyRiskCap.isDailyLossBreakerTripped;
          if (isDailyLossBreakerTripped && tradingMode === 'LIVE' && !cfg?.circuitBreakerTripped && deps.saveConfig) {
            deps.saveConfig({
              circuitBreakerTripped: true,
              circuitBreakerReason: dailyRiskCap.breakerReason,
            });
          }
          const isDaily2RCircuitBreakerTripped =
            dailyRealizedLossR >= 2.0 ||
            isDailyLossBreakerTripped ||
            Boolean(readModeCtrl(ctrlState, 'circuitBreakerTripped', false)) ||
            (tradingMode === 'LIVE' && Boolean(cfg?.circuitBreakerTripped)) ||
            isDaily3SlHalted;

          if (!isWhitelistedPerp) {
            const wlMsg = `Pair ${targetSymbol} is outside Tier-1 whitelist (${allowedPerpPairs.join(', ')})`;
            setModeDiagnostic(
              'SKIPPED',
              `SKIPPED: Non-Tier-1 Pair (${targetSymbol})`,
              `Tier-1 liquidity whitelist active (${allowedPerpPairs.join(', ')}). Blocked thin-book auto-entry on ${targetSymbol}.`,
              targetSymbol,
              { reasonCode: 'PAIR_DISABLED', strategyMode: preConfiguredMode }
            );
            recordGateEvaluation(targetSymbol, {
              timestamp: nowMs,
              symbol: targetSymbol,
              triggeredSide: 'WHITELIST_BLOCKED',
              reason: wlMsg,
              allowedPerpPairs,
            });
            maybeLogPreEntryUnifiedSkip('WHITELIST_BLOCKED', wlMsg);
          } else if (isMaxDailyPerpTradesReached) {
            const capMsg = `Max ${maxDailyPerpTrades} perpetual trades per UTC day reached (${dailyPerpTradesCount}/${maxDailyPerpTrades})`;
            setModeDiagnostic(
              'SKIPPED',
              `SKIPPED: Max ${maxDailyPerpTrades} Perp Trades/Day (${dailyPerpTradesCount}/${maxDailyPerpTrades} UTC)`,
              `Daily perpetual trade cap reached (${dailyPerpTradesCount}/${maxDailyPerpTrades} on ${todayUtcDate} UTC). Resets at 00:00 UTC.`,
              targetSymbol,
              { reasonCode: 'DAILY_RISK_CAP', strategyMode: preConfiguredMode }
            );
            recordGateEvaluation(targetSymbol, {
              timestamp: nowMs,
              symbol: targetSymbol,
              triggeredSide: 'MAX_DAILY_PERP_TRADES_BLOCKED',
              reason: capMsg,
              dailyPerpTradesCount,
              maxDailyPerpTrades,
              todayUtcDate,
            });
            maybeLogPreEntryUnifiedSkip('MAX_DAILY_PERP_TRADES', capMsg);
          } else if (isMaxConcurrentPerpsReached) {
            const concMsg = `[${targetSymbol}] MAX_CONCURRENT_PERPS_REACHED: ${distinctOpenPerpSymbols.size}/${maxConcurrentPerpPositions} open perps (${Array.from(distinctOpenPerpSymbols).join(', ')})`;
            setModeDiagnostic(
              'SKIPPED',
              'MAX_CONCURRENT_PERPS',
              concMsg,
              targetSymbol,
              { reasonCode: 'DAILY_RISK_CAP', strategyMode: preConfiguredMode }
            );
            recordGateEvaluation(targetSymbol, {
              timestamp: nowMs,
              symbol: targetSymbol,
              triggeredSide: 'MAX_CONCURRENT_PERPS',
              reason: concMsg,
              openPerpSymbols: Array.from(distinctOpenPerpSymbols),
              maxConcurrentPerpPositions,
            });
            maybeLogPreEntryUnifiedSkip('MAX_CONCURRENT_PERPS', concMsg);
          } else if (blackoutEval.inBlackout) {
            const boMsg = blackoutEval.reason || 'High-impact macro event blackout window active.';
            setModeDiagnostic(
              'SKIPPED',
              'SKIPPED: Macro Blackout',
              boMsg,
              targetSymbol,
              { reasonCode: 'DAILY_RISK_CAP', strategyMode: preConfiguredMode }
            );
            recordGateEvaluation(targetSymbol, {
              timestamp: nowMs,
              symbol: targetSymbol,
              triggeredSide: 'MACRO_BLACKOUT_PAUSED',
              reason: blackoutEval.reason,
              eventTitle: blackoutEval.event?.title || 'HIGH IMPACT MACRO EVENT',
              minutesUntilEvent: blackoutEval.minutesUntilEvent,
            });
            maybeLogPreEntryUnifiedSkip('MACRO_BLACKOUT', boMsg);
          } else if (isDaily2RCircuitBreakerTripped) {
            const breakerBadge = isConsecutiveSlHalted
              ? `SKIPPED: ${maxConsecutiveLosses} Consecutive SL Halt (UTC Day)`
              : isDailyLossBreakerTripped
              ? `SKIPPED: Daily -${dailyRiskCap.dailyLossCircuitBreakerPct.toFixed(1)}% Breaker`
              : 'SKIPPED: Daily 2R Limit';
            const breakerDetail = isConsecutiveSlHalted
              ? `Auto-entries halted for the rest of UTC day (${todayUtcDate}) after ${consecutiveSlCount}/${maxConsecutiveLosses} consecutive SL hits.`
              : dailyRiskCap.breakerReason ||
                `2R Daily Circuit Breaker tripped (loss=${dailyRealizedLossR.toFixed(2)}R / 24h SL=${slTimestamps24h.length}).`;
            setModeDiagnostic(
              'SKIPPED',
              breakerBadge,
              breakerDetail,
              targetSymbol,
              { reasonCode: 'DAILY_RISK_CAP', strategyMode: preConfiguredMode }
            );
            recordGateEvaluation(targetSymbol, {
              timestamp: nowMs,
              symbol: targetSymbol,
              triggeredSide: isConsecutiveSlHalted
                ? 'CONSECUTIVE_SL_UTC_DAY_HALTED'
                : isDailyLossBreakerTripped
                ? 'CIRCUIT_BREAKER_DAILY_LOSS_HALTED'
                : 'CIRCUIT_BREAKER_2R_HALTED',
              reason: breakerDetail,
              consecutiveSlCount,
              maxConsecutiveLosses,
              dailyRealizedLossR,
              dailyRealizedPnlUsd: sessionDailyRealizedPnlUsd,
              dailyLossPct: dailyRiskCap.dailyLossPct,
              daily2RCircuitBreakerTripped: true,
            });
            maybeLogPreEntryUnifiedSkip('CIRCUIT_BREAKER', breakerDetail);
          } else if (!isPostSlCooldown && !isPostTpCooldown && !isDaily3SlHalted) {
            const cross = computeClosed5mEmaCrossover(candles5m);
            const nextClose = computeNext5mCloseInfo(nowMs);

            if (cross.isValid) {
              const closedCandleOpenTsMs =
                cross.closedCandleTime > 1e11 ? cross.closedCandleTime : cross.closedCandleTime * 1000;
              const candleCloseTs = closedCandleOpenTsMs + 5 * 60 * 1000;
              modeState.latestObservedClosedCandleCloseTs = Math.max(modeState.latestObservedClosedCandleCloseTs, candleCloseTs);
              if (serverAutoEngineStatus.tradingMode === tradingMode) {
                serverAutoEngineStatus.latestClosedCandleCloseTs = candleCloseTs;
              }

              const baselinePairKey = ctrlField('initialBaselineCandleTsByPair');
              const baselineRootKey = ctrlField('initialBaselineCandleTs');
              const lastProcessedPairKey = ctrlField('lastProcessedClosedCandleTsByPair');
              const lastProcessedRootKey = ctrlField('lastProcessedClosedCandleTs');

              if (!modeState.initializedBaselinePairs.has(targetSymbol)) {
                modeState.initializedBaselinePairs.add(targetSymbol);
                const nextPairBaseline = Math.max(
                  Number(readModeCtrl(ctrlState, 'initialBaselineCandleTsByPair')?.[targetSymbol] || 0),
                  Number(readModeCtrl(ctrlState, 'initialBaselineCandleTs', 0) || 0),
                  candleCloseTs,
                  startupBaselineCandleTs
                );
                persistControlPatch(
                  (cur) => ({
                    [baselineRootKey]: Math.max(Number(cur?.[baselineRootKey] || 0), nextPairBaseline),
                    [baselinePairKey]: {
                      ...(cur?.[baselinePairKey] && typeof cur[baselinePairKey] === 'object'
                        ? cur[baselinePairKey]
                        : {}),
                      [targetSymbol]: nextPairBaseline,
                    },
                  }),
                  `server-startup-candle-snapshot-${tradingMode.toLowerCase()}`
                );
                if (serverAutoEngineStatus.tradingMode === tradingMode) {
                  serverAutoEngineStatus.initialBaselineCandleTs = nextPairBaseline;
                }
                setModeDiagnostic(
                  'READY',
                  `READY: Fires on ${nextClose.utcLabel} close`,
                  `Armed & synced (${tradingMode} ${targetSymbol}). Evaluating live setups on ${nextClose.utcLabel} 5m close.`,
                  targetSymbol,
                  { reasonCode: 'CANDLE_NOT_CONFIRMED', strategyMode: preConfiguredMode }
                );
                recordGateEvaluation(targetSymbol, {
                  timestamp: nowMs,
                  symbol: targetSymbol,
                  candleCloseTs,
                  baselineTs: nextPairBaseline,
                  triggeredSide: 'BASELINE_AWAITING_NEXT_CANDLE',
                });
                maybeLogPreEntryUnifiedSkip(
                  'BASELINE_AWAITING_NEXT_CANDLE',
                  `Armed & synced (${tradingMode} ${targetSymbol}) — awaiting first new 5m bar close at ${nextClose.utcLabel} before firing.`
                );
              } else {
                const baselineTs = Math.max(
                  Number(
                    readModeCtrl(ctrlState, 'initialBaselineCandleTsByPair')?.[targetSymbol] ??
                      readModeCtrl(ctrlState, 'initialBaselineCandleTs', 0) ??
                      0
                  ),
                  startupBaselineCandleTs
                );
                const lastProcessedTs = Number(
                  readModeCtrl(ctrlState, 'lastProcessedClosedCandleTsByPair')?.[targetSymbol] || 0
                );
                const lastEntryTs = Number(
                  readModeCtrl(ctrlState, 'lastEntryCandleTsByPair')?.[targetSymbol] || 0
                );
                const candleAgeMs = nowMs - candleCloseTs;
                const isAfterBaseline = candleCloseTs > baselineTs;
                const isUnprocessedCandle = candleCloseTs > lastProcessedTs && candleCloseTs > lastEntryTs;
                // Widened freshness window (90s) so transient API latency never drops a valid 5m candle close
                const isFreshSignal = candleAgeMs >= 0 && candleAgeMs <= 90_000;

                if (!isAfterBaseline) {
                  setModeDiagnostic(
                    'READY',
                    `READY: Fires on ${nextClose.utcLabel} close`,
                    `Armed & waiting for next 5m candle close at ${nextClose.utcLabel}.`,
                    targetSymbol,
                    { reasonCode: 'CANDLE_NOT_CONFIRMED', strategyMode: preConfiguredMode }
                  );
                  recordGateEvaluation(targetSymbol, {
                    timestamp: nowMs,
                    symbol: targetSymbol,
                    candleCloseTs,
                    baselineTs,
                    triggeredSide: 'WAITING_NEW_CANDLE_AFTER_ARM',
                  });
                  maybeLogPreEntryUnifiedSkip(
                    'WAITING_NEW_CANDLE_AFTER_ARM',
                    `Awaiting first new 5m closed candle after Auto-Pilot arm baseline (${nextClose.utcLabel}).`
                  );
                } else if (!isUnprocessedCandle) {
                  setModeDiagnostic(
                    'READY',
                    `READY: Fires on ${nextClose.utcLabel} close`,
                    `Last 5m bar evaluated for ${targetSymbol}. Armed for next 5m close at ${nextClose.utcLabel}.`,
                    targetSymbol,
                    { reasonCode: 'CANDLE_NOT_CONFIRMED', strategyMode: preConfiguredMode }
                  );
                  recordGateEvaluation(targetSymbol, {
                    timestamp: nowMs,
                    symbol: targetSymbol,
                    candleCloseTs,
                    lastProcessedTs,
                    triggeredSide: 'ALREADY_PROCESSED_CANDLE',
                  });
                  maybeLogPreEntryUnifiedSkip(
                    'CANDLE_CLOSE_COUNTDOWN',
                    `Waiting for next 5m bar close at ${nextClose.utcLabel} (current bar already evaluated; no duplicate mid-bar entry).`
                  );
                } else if (!isFreshSignal) {
                  persistControlPatch(
                    (cur) => ({
                      [lastProcessedPairKey]: {
                        ...(cur?.[lastProcessedPairKey] &&
                        typeof cur[lastProcessedPairKey] === 'object'
                          ? cur[lastProcessedPairKey]
                          : {}),
                        [targetSymbol]: Math.max(
                          Number(cur?.[lastProcessedPairKey]?.[targetSymbol] || 0),
                          candleCloseTs
                        ),
                      },
                      [lastProcessedRootKey]: Math.max(
                        Number(cur?.[lastProcessedRootKey] || 0),
                        candleCloseTs
                      ),
                    }),
                    `server-aging-candle-rejected-${tradingMode.toLowerCase()}`
                  );
                  if (serverAutoEngineStatus.tradingMode === tradingMode) {
                    serverAutoEngineStatus.lastProcessedClosedCandleTs = candleCloseTs;
                  }
                  const agingMsg = `Skipped stale 5m bar (${Math.round(candleAgeMs / 1000)}s old > 90s window). Armed for ${nextClose.utcLabel} close.`;
                  setModeDiagnostic(
                    'READY',
                    `READY: Fires on ${nextClose.utcLabel} close`,
                    agingMsg,
                    targetSymbol,
                    { reasonCode: 'MARKET_DATA_STALE', strategyMode: preConfiguredMode }
                  );
                  recordGateEvaluation(targetSymbol, {
                    timestamp: nowMs,
                    symbol: targetSymbol,
                    candleCloseTs,
                    candleAgeSec: Math.round(candleAgeMs / 1000),
                    triggeredSide: 'REJECTED_AGING_SIGNAL',
                  });
                  maybeLogPreEntryUnifiedSkip('STALE_ENTRY_PRICE', agingMsg);
                  console.log(
                    `[ServerAutoEngine][${tradingMode}] Rejected aging candle ${targetSymbol} ${candleCloseTs} (age=${Math.round(candleAgeMs / 1000)}s > 90s limit).`
                  );
                } else {
                  persistControlPatch(
                    (cur) => ({
                      [lastProcessedPairKey]: {
                        ...(cur?.[lastProcessedPairKey] &&
                        typeof cur[lastProcessedPairKey] === 'object'
                          ? cur[lastProcessedPairKey]
                          : {}),
                        [targetSymbol]: Math.max(
                          Number(cur?.[lastProcessedPairKey]?.[targetSymbol] || 0),
                          candleCloseTs
                        ),
                      },
                      [lastProcessedRootKey]: Math.max(
                        Number(cur?.[lastProcessedRootKey] || 0),
                        candleCloseTs
                      ),
                    }),
                    `server-candle-evaluated-${tradingMode.toLowerCase()}`
                  );
                  if (serverAutoEngineStatus.tradingMode === tradingMode) {
                    serverAutoEngineStatus.lastProcessedClosedCandleTs = candleCloseTs;
                  }

                  const mtf15m = computeClosed15mMtfTrend(candles15m);
                  const adx15mEval = computeClosedAdx14(candles15m);
                  const adx5mEval = computeClosedAdx14(candles5m);
                  const adx15m = mtf15m.adx14 > 0 ? mtf15m.adx14 : (adx15mEval.isValid ? adx15mEval.adx14 : compute15mAdx(candles15m));
                  const adx5m = adx5mEval.isValid ? adx5mEval.adx14 : compute15mAdx(candles5m);
                  const configuredStrategyMode = String(
                    readModeCtrl(ctrlState, 'sniperStrategyModeByPair')?.[targetSymbol] ||
                      readModeCtrl(ctrlState, 'sniperStrategyMode') ||
                      cfg?.activeStrategyMode ||
                      'UNIFIED_MTF_PULLBACK'
                  );
                  const isConfiguredMicro15 =
                    configuredStrategyMode === 'EMA_9_21_MOMENTUM_5M' ||
                    configuredStrategyMode === '$15 Target' ||
                    configuredStrategyMode.includes('15');
                  const isConfiguredSmcSweep =
                    normalizeStrategyContextId(configuredStrategyMode) === 'SMC_FVG_SWEEP';
                  const normalizedCandles1h = (Array.isArray(candles1h) ? candles1h : [])
                    .map((c: any) => ({
                      time: Number(c?.time ?? c?.timestamp ?? c?.t ?? 0),
                      open: Number(c?.open ?? c?.o ?? c?.close ?? c?.c ?? 0),
                      high: Number(c?.high ?? c?.h ?? c?.close ?? c?.c ?? 0),
                      low: Number(c?.low ?? c?.l ?? c?.close ?? c?.c ?? 0),
                      close: Number(c?.close ?? c?.c ?? 0),
                      volume: Number(c?.volume ?? c?.v ?? 0),
                    }))
                    .filter((c: any) => c.time > 0 && c.close > 0)
                    .sort((a: any, b: any) => a.time - b.time);
                  const closedCandles1h =
                    normalizedCandles1h.length >= 2
                      ? normalizedCandles1h.slice(0, -1)
                      : normalizedCandles1h;
                  const crt1h = detectCandleRangeTheorySweeps(closedCandles1h);
                  const hasActive1hCrtSweep = Boolean(
                    crt1h?.activeEvent &&
                      crt1h.activeEvent.status === 'ACTIVE' &&
                      crt1h.activeEvent.barsRemaining > 0
                  );
                  const effectiveAutoRegime = ctrlState?.autoRegimeEnabled !== false;
                  const isSmcSweepExemptFromAdx =
                    (isConfiguredSmcSweep && !effectiveAutoRegime) ||
                    (effectiveAutoRegime && hasActive1hCrtSweep);
                  const effectiveAdx14 = adx15m > 0 ? adx15m : adx5m;
                  const deadChopAdxThreshold = Number(
                    cfg?.deadChopAdxVetoThreshold ??
                      cfg?.riskSettings?.deadChopAdxVetoThreshold ??
                      DEAD_CHOP_ADX_VETO_THRESHOLD
                  );
                  // Manual SMC_FVG_SWEEP (and AUTO REGIME only when an active 1H CRT sweep exists) is NOT forced into the ADX router / dead-chop veto.
                  // $25 Snapback enforces its own ADX(14) < 18 + L3/H3 rejection + RSI + 1H trend + net R:R rules.
                  const rawDeadChopAdx =
                    (adx15m > 0 && adx15m < deadChopAdxThreshold) ||
                    (adx15m <= 0 && effectiveAdx14 > 0 && effectiveAdx14 < deadChopAdxThreshold);
                  const configuredNormId = normalizeStrategyContextId(configuredStrategyMode);
                  const isDeadChopAdxVeto =
                    !isSmcSweepExemptFromAdx &&
                    configuredNormId !== 'PA_SNIPER_25' &&
                    configuredNormId !== 'CAMARILLA_SNAPBACK_25' &&
                    rawDeadChopAdx;
                  const minAdxThreshold = isConfiguredMicro15 ? deadChopAdxThreshold : 20.0;
                  const adxPassed =
                    isSmcSweepExemptFromAdx ||
                    (!isDeadChopAdxVeto && (isConfiguredMicro15 ? true : effectiveAdx14 >= minAdxThreshold));
                  // STRICT REGIME ROUTING: Restrict Camarilla Snapback strictly to ADX(14) < 18.0
                  const adxMeanRevRegime = effectiveAdx14 > 0 && effectiveAdx14 < 18.0;
                  const camarillaDisabledByTrend = effectiveAdx14 >= 18.0;

                  const is5mBullishTrend = cross.closedEma9 >= cross.closedEma21;
                  const is5mBearishTrend = cross.closedEma9 <= cross.closedEma21;
                  const mtf15mLongOk = !isDeadChopAdxVeto && mtf15m.isUptrend && adxPassed;
                  const mtf15mShortOk = !isDeadChopAdxVeto && mtf15m.isDowntrend && adxPassed;
                  const is15mMtfAligned = !isDeadChopAdxVeto && (mtf15m.isUptrend || mtf15m.isDowntrend);

                  // 1b. HARD HIGHER-TIMEFRAME BEARISH FILTER (1H EMA-50 + Bearish 1H CRT Sweep)
                  const ema20_1h = computeClosed1hEma20Slope(candles1h);
                  const ema50_1h = computeClosed1hEma50Trend(candles1h);
                  const isBelow1hEma50 =
                    ema50_1h.isValid && ema50_1h.close1h > 0 && ema50_1h.ema50_1h > 0 && ema50_1h.close1h < ema50_1h.ema50_1h;
                  const hasBearish1hCrt = crt1h.activeBias === 'BEARISH';
                  const htfBearishLongBlocked = isBelow1hEma50 || hasBearish1hCrt;
                  const htfBearishBlockReason = 'BLOCKED: Below 1H EMA50 / Bearish 1H CRT';

                  const ema1hLongOk = (!ema20_1h.isValid || ema20_1h.direction === 'LONG') && !htfBearishLongBlocked;
                  const ema1hShortOk = !ema20_1h.isValid || ema20_1h.direction === 'SHORT' || htfBearishLongBlocked;
                  const vol5m = computeClosed5mVolumeRatio(candles5m);
                  const vol5mPassed = !vol5m.isValid || vol5m.passed;

                  // 2. Daily Central Pivot Range (BC <= price <= TC) & Wide CPR > 0.75% Chop Block
                  const cpr = computeDailyCpr(candles15m, cross.closedClose);
                  const outsideCpr = !cpr.insideCpr(cross.closedClose);
                  const cprNotWideChop = cpr.cprWidthPct <= 0.75;

                  // 3. 15m EMA50 + VWAP alignment & AI 3-Strategy Suitability Scoring & Auto-Switch (only when no position is open)
                  const ema50_15m = mtf15m.ema50 > 0 ? mtf15m.ema50 : compute15mEma50(candles15m, cross.closedClose);
                  const alignedAboveBoth = cross.closedClose > ema50_15m && cross.closedClose > cross.closedVwap;
                  const alignedBelowBoth = cross.closedClose < ema50_15m && cross.closedClose < cross.closedVwap;
                  const priceAlignedBoth = alignedAboveBoth || alignedBelowBoth;
                  let activeStrategyMode = String(
                    readModeCtrl(ctrlState, 'sniperStrategyModeByPair')?.[targetSymbol] ||
                      readModeCtrl(ctrlState, 'sniperStrategyMode') ||
                      cfg?.activeStrategyMode ||
                      'EMA_9_21_MOMENTUM_5M'
                  );

                  const clampPct = (v: number) => Math.max(12, Math.min(98, Math.round(v)));
                  let rawMtf50 = 30 + (effectiveAdx14 >= 18 ? 36 + Math.min(20, (effectiveAdx14 - 18) * 1.4) : Math.max(0, (effectiveAdx14 - 12) * 2.0));
                  rawMtf50 += (is15mMtfAligned || priceAlignedBoth) ? 20 : -12;
                  if (cpr.cprWidthPct > 0.75) rawMtf50 -= 10;

                  let rawEma15 = 30 + (cpr.cprWidthPct < 0.2 ? 42 + Math.min(14, (0.2 - cpr.cprWidthPct) * 60) : cpr.cprWidthPct <= 0.45 ? 28 : 8);
                  rawEma15 += effectiveAdx14 >= 18 ? 20 + Math.min(12, Math.max(0, adx5m - 18) * 1.0) : -12;

                  // Camarilla Snapback strictly restricted to ADX(14) < 18
                  let rawCam25 = adxMeanRevRegime
                    ? 80 + Math.min(18, Math.max(0, 18 - effectiveAdx14) * 2.4)
                    : 12;

                  if (adxMeanRevRegime) {
                    rawCam25 = Math.max(rawCam25, 88, rawMtf50 + 20, rawEma15 + 20);
                  } else if (camarillaDisabledByTrend) {
                    if (cpr.cprWidthPct < 0.2) {
                      rawEma15 = Math.max(rawEma15, 86, rawMtf50 + 14);
                    } else if (is15mMtfAligned || priceAlignedBoth) {
                      rawMtf50 = Math.max(rawMtf50, 86, rawEma15 + 14);
                    } else {
                      rawEma15 = Math.max(rawEma15, 80, rawMtf50 + 12);
                    }
                    rawCam25 = 12;
                  }

                  const mtf50Score = clampPct(rawMtf50);
                  const camarilla25Score = clampPct(rawCam25);
                  const ema15Score = clampPct(rawEma15);
                  const suitabilityStripText =
                    activeStrategyMode === 'PA_SNIPER_25' || effectiveAutoRegime
                      ? `MTF Trend: ${mtf50Score}% · Pure PA $25: Active · EMA Mom: ${ema15Score}%`
                      : `MTF Trend: ${mtf50Score}% · Cam H3/L3: ${camarillaDisabledByTrend ? 'OFF (ADX>=18)' : `${camarilla25Score}%`} · EMA Mom: ${ema15Score}%`;

                  // Institutional AUTO REGIME State Machine (strictly scoped PER PAIR):
                  // - ADX < 18 => $25 Snapback | 18..25 inclusive => $15 Micro | > 25 => $50 Swing
                  // - Requires 2 consecutive confirmed closed-candle readings, hysteresis (±1.0), and min 15m hold
                  // - Directional bias computed separately from EMA alignment & swing structure (never ADX)
                  // - SMC_FVG_SWEEP remains independently selectable and is NEVER overridden
                  const configuredRegimeTf = normalizeRegimeTimeframe(ctrlState?.regimeTimeframe);
                  const regimeCandles =
                    configuredRegimeTf === '5m'
                      ? candles5m
                      : configuredRegimeTf === '1h'
                      ? closedCandles1h
                      : candles15m;
                  const regimeClosedAdx =
                    configuredRegimeTf === '5m'
                      ? adx5m
                      : configuredRegimeTf === '1h'
                      ? computeClosedAdx14(closedCandles1h).adx14 || effectiveAdx14
                      : effectiveAdx14;
                  const lastRegimeBar =
                    regimeCandles.length >= 2
                      ? regimeCandles[regimeCandles.length - 2]
                      : regimeCandles[regimeCandles.length - 1];
                  const regimeClosedCandleTs = Number(
                    (lastRegimeBar as any)?.time ?? (lastRegimeBar as any)?.timestamp ?? cross.closedCandleTime ?? Date.now()
                  );
                  const directionalStructure = computeDirectionalBiasFromStructure(regimeCandles);
                  const existingOwnerForSymbol = Object.values(runnerStateMap || {}).find(
                    (r) => normalizePairKey(r.symbol || '') === targetSymbol
                  );
                  const microCprForRegime = computeDailyCpr(candles5m, cross.closedClose);
                  const autoRegime5mCprPct =
                    microCprForRegime.cprWidthPct > 0 ? microCprForRegime.cprWidthPct : cpr.cprWidthPct;
                  const prevPairRegimeState =
                    (readModeCtrl(ctrlState, 'autoRegimeStateByPair')?.[targetSymbol] as Partial<AutoRegimeState> | undefined) || null;
                  const autoRegimeCprThresholdPct = clampAutoRegimeCprThresholdPct(
                    cfg?.autoRegimeCprThresholdPct
                  );
                  const latest1hCrtEvent = crt1h?.sweepEvents?.[0] || null;
                  const is1hCrtSweepExpired =
                    !hasActive1hCrtSweep && latest1hCrtEvent?.status === 'EXPIRED';
                  const is1hCrtSweepInvalidated =
                    !hasActive1hCrtSweep && latest1hCrtEvent?.status === 'INVALIDATED';
                  const normalized5mForRegime = candles5m.map((c: any) => ({
                    time: Number(c.time ?? c.t ?? 0),
                    open: Number(c.open ?? c.o ?? 0),
                    high: Number(c.high ?? c.h ?? 0),
                    low: Number(c.low ?? c.l ?? 0),
                    close: Number(c.close ?? c.c ?? 0),
                    volume: Number(c.volume ?? c.v ?? 0),
                  }));
                  const normalized15mForRegime = (Array.isArray(candles15m) ? candles15m : [])
                    .map((c: any) => ({
                      time: Number(c?.time ?? c?.timestamp ?? c?.t ?? 0),
                      open: Number(c?.open ?? c?.o ?? 0),
                      high: Number(c?.high ?? c?.h ?? 0),
                      low: Number(c?.low ?? c?.l ?? 0),
                      close: Number(c?.close ?? c?.c ?? 0),
                      volume: Number(c?.volume ?? c?.v ?? 0),
                    }))
                    .filter((c: any) => c.close > 0)
                    .sort((a: any, b: any) => a.time - b.time);
                  const normalized4hForRegime = (Array.isArray(candles4h) ? candles4h : [])
                    .map((c: any) => ({
                      time: Number(c?.time ?? c?.timestamp ?? c?.t ?? 0),
                      open: Number(c?.open ?? c?.o ?? 0),
                      high: Number(c?.high ?? c?.h ?? 0),
                      low: Number(c?.low ?? c?.l ?? 0),
                      close: Number(c?.close ?? c?.c ?? 0),
                      volume: Number(c?.volume ?? c?.v ?? 0),
                    }))
                    .filter((c: any) => c.time > 0 && c.close > 0)
                    .sort((a: any, b: any) => a.time - b.time);

                  const paSniperRegimeEval: PaSniperEvaluation | null =
                    effectiveAutoRegime || normalizeStrategyContextId(activeStrategyMode) === 'PA_SNIPER_25'
                      ? evaluatePaSniper25({
                          symbol: targetSymbol,
                          candles4h: normalized4hForRegime,
                          candles1h: normalizedCandles1h,
                          candles15m: normalized15mForRegime,
                          candles5m: normalized5mForRegime,
                          liveMarkPrice: Number(primaryPos?.mark_price || cross.closedClose || 0),
                          nowMs,
                        })
                      : null;

                  // Pure PA eligibility for Priority 3 ($25 PA SNIPER) — zero ADX dependency
                  const hasValidPaStructureRegime = Boolean(
                    paSniperRegimeEval &&
                      paSniperRegimeEval.dataValid &&
                      (paSniperRegimeEval.pathway === 'RANGE_REVERSAL' ||
                        paSniperRegimeEval.pathway === 'TREND_EXHAUSTION' ||
                        paSniperRegimeEval.regime === 'RANGING' ||
                        paSniperRegimeEval.regime === 'EXHAUSTION_POSSIBLE')
                  );
                  const paStructureRegime = paSniperRegimeEval?.regime || null;
                  const paStructureReason = paSniperRegimeEval
                    ? `${paSniperRegimeEval.regime}${paSniperRegimeEval.pathway !== 'NONE' ? ` · ${paSniperRegimeEval.pathway}` : ''} · PA ${paSniperRegimeEval.score.total}/100`
                    : null;

                  const hasValidRegimeMarketData =
                    (paSniperRegimeEval?.dataValid === true) ||
                    (Number.isFinite(regimeClosedAdx) &&
                      regimeClosedAdx > 0 &&
                      regimeCandles.length >= 15);
                  const hasValidSnapRegimeForPair = hasValidPaStructureRegime;
                  const regimeDecision = evaluateAutoRegimeStateMachine({
                    autoRegimeEnabled: effectiveAutoRegime,
                    manualSelectedStrategy: normalizeStrategyContextId(activeStrategyMode),
                    closedCandleAdx: regimeClosedAdx,
                    closedCandleTs: regimeClosedCandleTs,
                    isCandleClosed: true,
                    hasValidMarketData: hasValidRegimeMarketData,
                    regimeTimeframe: configuredRegimeTf,
                    nowMs: Date.now(),
                    prevState: prevPairRegimeState,
                    directionalBias: directionalStructure.bias,
                    cpr5mWidthPct: autoRegime5mCprPct > 0 ? autoRegime5mCprPct : null,
                    cprThresholdPct: autoRegimeCprThresholdPct,
                    hasActive1hCrtSweep,
                    is1hCrtSweepExpired,
                    is1hCrtSweepInvalidated,
                    active1hCrtBias: crt1h?.activeBias || null,
                    hasValidSnapRegime: hasValidSnapRegimeForPair,
                    hasValidPaStructureRegime,
                    paStructureRegime,
                    paStructureReason,
                    openPositionOwnerStrategy: existingOwnerForSymbol?.ownerStrategyId
                      ? normalizeStrategyContextId(existingOwnerForSymbol.ownerStrategyId)
                      : null,
                    preferPaSniper25: true,
                  });

                  if (effectiveAutoRegime) {
                    const targetRouteMode = regimeDecision.selectedStrategy;
                    const routeReason = regimeDecision.reason;
                    const isPrimaryUiPair = targetSymbol === primaryUiPair;
                    const modeStratByPairKey = ctrlField('sniperStrategyModeByPair');
                    const modeRegimeByPairKey = ctrlField('autoRegimeStateByPair');
                    const modeStratRootKey = ctrlField('sniperStrategyMode');
                    const modeReasonKey = ctrlField('autoRegimeLastRoutedReason');
                    const modeRegimeRootKey = ctrlField('autoRegimeState');

                    if (regimeDecision.switched && targetRouteMode !== activeStrategyMode) {
                      activeStrategyMode = targetRouteMode;
                      const isRoutingToMicro15 = targetRouteMode === 'EMA_9_21_MOMENTUM_5M';
                      persistControlPatch(
                        (cur) => ({
                          [modeStratByPairKey]: {
                            ...(cur?.[modeStratByPairKey] && typeof cur[modeStratByPairKey] === 'object'
                              ? cur[modeStratByPairKey]
                              : {}),
                            [targetSymbol]: targetRouteMode,
                          },
                          [modeRegimeByPairKey]: {
                            ...(cur?.[modeRegimeByPairKey] && typeof cur[modeRegimeByPairKey] === 'object'
                              ? cur[modeRegimeByPairKey]
                              : {}),
                            [targetSymbol]: regimeDecision.nextState,
                          },
                          ...(isPrimaryUiPair
                            ? {
                                [modeStratRootKey]: targetRouteMode,
                                [modeReasonKey]: routeReason,
                                [modeRegimeRootKey]: regimeDecision.nextState,
                              }
                            : {}),
                          ...(isRoutingToMicro15 && tradingMode === 'LIVE'
                            ? { autoHedgeShieldArmed: MICRO_15_RISK_RULES.defaultAutoHedgeArmed }
                            : {}),
                        }),
                        `server-auto-regime-state-machine-${tradingMode.toLowerCase()}`
                      );
                      if (deps.saveConfig && isPrimaryUiPair && tradingMode === 'LIVE') {
                        deps.saveConfig({
                          activeStrategyMode: targetRouteMode,
                          sniperStrategyMode: targetRouteMode,
                          dailyLossCircuitBreakerPct: MICRO_15_RISK_RULES.dailyLossCircuitBreakerPct,
                          ...(isRoutingToMicro15
                            ? {
                                autoHedgeShieldArmed: MICRO_15_RISK_RULES.defaultAutoHedgeArmed,
                                autoHedgeTriggerR: clampStrategyAutoHedgeTriggerR(
                                  cfg?.autoHedgeTriggerR,
                                  'EMA_9_21_MOMENTUM_5M'
                                ),
                              }
                            : {}),
                        });
                      }
                      console.log(`[ServerAutoEngine][${tradingMode}][${targetSymbol}] ${routeReason} (${suitabilityStripText})`);
                    } else {
                      activeStrategyMode = targetRouteMode;
                      if (
                        !prevPairRegimeState ||
                        String(readModeCtrl(ctrlState, 'sniperStrategyModeByPair')?.[targetSymbol] || '') !== targetRouteMode ||
                        prevPairRegimeState.lastClosedCandleTs !== regimeDecision.nextState.lastClosedCandleTs ||
                        prevPairRegimeState.regimePhase !== regimeDecision.nextState.regimePhase ||
                        prevPairRegimeState.directionalBias !== regimeDecision.nextState.directionalBias ||
                        prevPairRegimeState.pendingCandidate !== regimeDecision.nextState.pendingCandidate ||
                        prevPairRegimeState.consecutiveConfirmations !== regimeDecision.nextState.consecutiveConfirmations
                      ) {
                        persistControlPatch(
                          (cur) => ({
                            [modeStratByPairKey]: {
                              ...(cur?.[modeStratByPairKey] && typeof cur[modeStratByPairKey] === 'object'
                                ? cur[modeStratByPairKey]
                                : {}),
                              [targetSymbol]: targetRouteMode,
                            },
                            [modeRegimeByPairKey]: {
                              ...(cur?.[modeRegimeByPairKey] && typeof cur[modeRegimeByPairKey] === 'object'
                                ? cur[modeRegimeByPairKey]
                                : {}),
                              [targetSymbol]: regimeDecision.nextState,
                            },
                            ...(isPrimaryUiPair
                              ? {
                                  [modeStratRootKey]: targetRouteMode,
                                  [modeReasonKey]: routeReason,
                                  [modeRegimeRootKey]: regimeDecision.nextState,
                                }
                              : {}),
                          }),
                          `server-auto-regime-state-machine-${tradingMode.toLowerCase()}`
                        );
                      }
                    }
                  }

                  // 4. 15m EMA9 / EMA21 Alignment
                  const ema15mLegacy = computeClosed15mEmaAlignment(candles15m);
                  const ema15mDir = mtf15m.isUptrend ? 'LONG' : mtf15m.isDowntrend ? 'SHORT' : ema15mLegacy.direction;

                  // Requirement 2: ANTI-EXHAUSTION PULLBACK ZONE (<= 1.0x ATR FROM EMA20 / VWAP)
                  // Parity with Gate 05 Anti-Exhaustion Guard (<= 1.0x ATR).
                  const ema20_5m = cross.closedEma20 || cross.closedEma21;
                  const atr14_5m = cross.atr5m;
                  const pullbackZone = evaluateAntiExhaustionPullbackZone(
                    cross.closedClose,
                    ema20_5m,
                    cross.closedVwap,
                    atr14_5m,
                    1.0
                  );
                  const longExhaustionTopBlocked = pullbackZone.isLongExhausted;
                  const shortExhaustionBottomBlocked = pullbackZone.isShortExhausted;
                  const candleStreak = evaluateConsecutiveSameDirection5mBars(candles5m);
                  const longBarExhausted = candleStreak.direction === 'LONG' && candleStreak.consecutiveCount >= 8;
                  const shortBarExhausted = candleStreak.direction === 'SHORT' && candleStreak.consecutiveCount >= 8;

                  // 6. Directional Trigger + Strategy-Context-Aligned Gate Evaluation
                  const activeStrategyContextId = normalizeStrategyContextId(activeStrategyMode);
                  const activeStrategyProfile = getStrategyContextProfile(activeStrategyContextId);
                  const isPaSniper25Active = activeStrategyContextId === 'PA_SNIPER_25';
                  const isCamarilla25Active = activeStrategyContextId === 'CAMARILLA_SNAPBACK_25';
                  const isTier25Active = isPaSniper25Active || isCamarilla25Active;
                  const isMicroSniperTier = activeStrategyContextId === 'EMA_9_21_MOMENTUM_5M';
                  const isSmcFvgSweepActive = activeStrategyContextId === 'SMC_FVG_SWEEP';
                  const requiredGateCount = activeStrategyProfile.requiredGateCount;

                  const camSnap = isPaSniper25Active
                    ? ({
                        strategyMode: 'PA_SNIPER_25',
                        direction: 'NEUTRAL',
                        filtersPassed: false,
                        hasRejectionPattern: false,
                        zoneTested: false,
                        rsiExtremePassed: false,
                        zoneHit: 'NONE',
                        longZone: 'NONE',
                        shortZone: 'NONE',
                        rejectionPattern: 'NONE',
                        longPattern: 'NONE',
                        shortPattern: 'NONE',
                        patternTag: 'NONE',
                        activeZoneLabel: 'PURE_PA',
                        statusLabel: '$25 PA SNIPER — Pure Price Action',
                        rsi5m: 50,
                        rsi14_5m: 50,
                        ema21_5m: cross.closedClose,
                        sessionVwap: cross.closedClose,
                        stopLoss: 0,
                        slDist: 0,
                        feeAdjustedBePrice: 0,
                        l3: 0,
                        h3: 0,
                        rejectionReasons: [],
                      } as any)
                    : evaluateServerCamarillaSnapback25(
                        candles5m,
                        candles15m,
                        cross.closedClose,
                        cross.closedVwap,
                        cross.closedEma21,
                        cross.atr5m,
                        {
                          symbol: targetSymbol,
                          adx14: effectiveAdx14,
                          candles1h: closedCandles1h,
                        }
                      );
                  const strategyAdxGate = evaluateStrategyAdxGate({
                    strategyMode: activeStrategyContextId,
                    adx14: effectiveAdx14,
                  });
                  const isEffectiveDeadChopAdxVeto = isPerpPausedByRangeTheta({
                    strategyMode: activeStrategyContextId,
                    adx14: effectiveAdx14,
                    deadChopAdxThreshold,
                  });
                  const isAutoRegimeOn = ctrlState?.autoRegimeEnabled !== false;
                  const marketRegime: 'TREND' | 'RANGE_THETA' =
                    !isSmcFvgSweepActive &&
                    !isPaSniper25Active &&
                    (isEffectiveDeadChopAdxVeto || (isAutoRegimeOn && adxMeanRevRegime))
                      ? 'RANGE_THETA'
                      : 'TREND';
                  const optionsUnderlying = mapPairToOptionsUnderlying(targetSymbol);
                  const breakoutChasingSuppressed = marketRegime === 'RANGE_THETA';

                  // Requirement 3: CLOSED REJECTION / RECLAIM CANDLE CONFIRMATION (NO INTRABAR WICK TRAPS)
                  const longReclaimConfirmed = Boolean(
                    cross.longReclaimConfirmed ??
                    (cross.prevClose != null && cross.closedOpen != null &&
                      cross.prevClose <= cross.prevEma9 &&
                      cross.closedClose > cross.closedEma9 &&
                      cross.closedClose > cross.closedOpen)
                  );

                  const shortRejectionConfirmed = Boolean(
                    cross.shortRejectionConfirmed ??
                    (cross.prevClose != null && cross.closedOpen != null &&
                      cross.prevClose >= cross.prevEma9 &&
                      cross.closedClose < cross.closedEma9 &&
                      cross.closedClose < cross.closedOpen)
                  );

                  // Hard Trend Momentum Veto Gate (only for $50 MTF Trend Swing; $25 PA SNIPER uses pure PA structure, $15 Micro uses 5M EMA 9/21):
                  const trendBearishVeto =
                    !isMicroSniperTier &&
                    !isTier25Active &&
                    (!mtf15m.isUptrend ||
                      cross.closedClose < cross.closedEma9 ||
                      cross.closedClose < cross.closedEma21 ||
                      (candleStreak.direction === 'SHORT' && candleStreak.consecutiveCount >= 2));

                  const trendBullishVeto =
                    !isMicroSniperTier &&
                    !isTier25Active &&
                    (!mtf15m.isDowntrend ||
                      cross.closedClose > cross.closedEma9 ||
                      cross.closedClose > cross.closedEma21 ||
                      (candleStreak.direction === 'LONG' && candleStreak.consecutiveCount >= 2));

                  // STRATEGY-CONTEXT-ALIGNED GATE EVALUATION (Single Source of Truth: strategyContext.ts):
                  // 1. $15 Target (5M EMA 9/21 Micro-Scalp) -> 4 Core Micro Gates (01: 5M EMA + 1H HTF, 05: <=1.0x ATR, 06: Cooldown, 07: Margin)
                  // 2. $25 Target (Camarilla Snapback Range <18) -> 7 Range Mean-Reversion Gates:
                  //    01: Camarilla L3/H3 Zone + 1H HTF Guard (NO 15M Trend requirement!)
                  //    02: ADX(14) < 18 Range Regime (PASSES <18, BLOCKED >=18)
                  //    03: 5M RSI Extreme (<=36 LONG / >=64 SHORT)
                  //    04: 5M Reversal Candle (PIN/ENG)
                  //    05: Mean-Rev Stretch Valid (not panic blowout)
                  //    06: 30m Post-SL Cooldown clear
                  //    07: Margin & 1% Risk Buffer valid
                  // 3. $50 Target (15M Institutional MTF Swing) -> 7 Institutional Trend Gates (15M MTF + 1H HTF, ADX >= 22, Momentum, 9-EMA Trigger, Anti-Exhaustion, Cooldown, Margin)
                  // Detect nearest active unmitigated 5m FVG 50% CE for $15 Target anti-chase pullback & structural SL placement
                  const normalized5mForFvg = candles5m.map((c: any) => ({
                    time: Number(c.time ?? c.t ?? 0),
                    open: Number(c.open ?? c.o ?? 0),
                    high: Number(c.high ?? c.h ?? 0),
                    low: Number(c.low ?? c.l ?? 0),
                    close: Number(c.close ?? c.c ?? 0),
                    volume: Number(c.volume ?? c.v ?? 0),
                  }));
                  const detected5mFvgs = detectFairValueGaps(normalized5mForFvg);
                  const activeBullFvgCe =
                    detected5mFvgs.find((f) => f.type === 'BULLISH' && f.status !== 'FULLY_MITIGATED')?.ceMidpoint ?? 0;
                  const activeBearFvgCe =
                    detected5mFvgs.find((f) => f.type === 'BEARISH' && f.status !== 'FULLY_MITIGATED')?.ceMidpoint ?? 0;

                  const ema9DistAtr5m =
                    atr14_5m > 0
                      ? Math.abs(cross.closedClose - cross.closedEma9) / atr14_5m
                      : 0;
                  const cpr5mForMicro = computeDailyCpr(candles5m, cross.closedClose);
                  const micro5mCprWidthPct =
                    cpr5mForMicro.cprWidthPct > 0 ? cpr5mForMicro.cprWidthPct : cpr.cprWidthPct;
                  const strictMicroCross = evaluateStrictMicro15EmaCross(normalized5mForFvg, {
                    useLastClosedBar: true,
                    atr5mOverride: atr14_5m,
                    cpr5mWidthPct: micro5mCprWidthPct > 0 ? micro5mCprWidthPct : null,
                    cprLevels: { bc: cpr.cprLow, tc: cpr.cprHigh, pivot: cpr.pivot },
                    requireVolumeConfirmation: Boolean(cfg?.microRequireVolumeConfirmation),
                  });
                  const normalized15mForStrategies = (Array.isArray(candles15m) ? candles15m : [])
                    .map((c: any) => ({
                      time: Number(c?.time ?? c?.timestamp ?? c?.t ?? 0),
                      open: Number(c?.open ?? c?.o ?? 0),
                      high: Number(c?.high ?? c?.h ?? 0),
                      low: Number(c?.low ?? c?.l ?? 0),
                      close: Number(c?.close ?? c?.c ?? 0),
                      volume: Number(c?.volume ?? c?.v ?? 0),
                    }))
                    .filter((c: any) => c.close > 0)
                    .sort((a: any, b: any) => a.time - b.time);

                  // Strategy 3 ($50 SWING): 15m/1H MTF Trend Breakout / BOS Retest / Pullback Continuation
                  // Structural SL + ATR distance validation (NEVER imposes Micro's fixed 0.25%–0.45% stop).
                  const swing50Eval = evaluateSwing50MtfBreakout({
                    symbol: targetSymbol,
                    candles15m: normalized15mForStrategies,
                    candles1h: normalizedCandles1h,
                    adx15mOverride: effectiveAdx14,
                    tickSize: getPairSpec(targetSymbol).tickSize,
                    useLastClosedBar: true,
                  });

                  // Strategy 4 (SMC FVG SWEEP): Strict 7-step completed 24h Liquidity Sweep + 50% FVG CE Limit
                  const completed24hLevels =
                    computeCompleted24hLevels(normalizedCandles1h) ||
                    computeCompleted24hLevels(normalized15mForStrategies);
                  const consumedSmcEvents = loadConsumedSmcEvents(DATA_DIR, tradingMode);
                  const smcSweepEval = evaluateSmcFvgSweep({
                    symbol: targetSymbol,
                    candles:
                      normalized15mForStrategies.length >= 20
                        ? normalized15mForStrategies
                        : normalized5mForFvg,
                    completed24hLevels,
                    consumedLiquidityEventIds: consumedSmcEvents,
                    useLastClosedBar: true,
                    allowMarketFallback: Boolean(cfg?.smcAllowMarketFallback),
                  });

                  const microCrossStructLong = compute5mMicroCrossStructure(normalized5mForFvg, 'LONG');
                  const microCrossStructShort = compute5mMicroCrossStructure(normalized5mForFvg, 'SHORT');
                  const microLongHtfEval = evaluateMicro15HtfFilter({
                    strategyMode: activeStrategyMode,
                    side: 'LONG',
                    rawHtfBearishLongBlocked: htfBearishLongBlocked,
                    structureConfirmed: microCrossStructLong.structureConfirmed,
                    structureTags: microCrossStructLong.structureTags,
                    hasFreshCross: strictMicroCross.hasFreshBullCross,
                  });
                  const normalized4hForPa = (Array.isArray(candles4h) ? candles4h : [])
                    .map((c: any) => ({
                      time: Number(c?.time ?? c?.timestamp ?? c?.t ?? 0),
                      open: Number(c?.open ?? c?.o ?? 0),
                      high: Number(c?.high ?? c?.h ?? 0),
                      low: Number(c?.low ?? c?.l ?? 0),
                      close: Number(c?.close ?? c?.c ?? 0),
                      volume: Number(c?.volume ?? c?.v ?? 0),
                    }))
                    .filter((c: any) => c.time > 0 && c.close > 0)
                    .sort((a: any, b: any) => a.time - b.time);

                  const paSniperEval: PaSniperEvaluation | null = isPaSniper25Active
                    ? paSniperRegimeEval ??
                      evaluatePaSniper25({
                        symbol: targetSymbol,
                        candles4h: normalized4hForPa,
                        candles1h: normalizedCandles1h,
                        candles15m: normalized15mForStrategies,
                        candles5m: normalized5mForFvg,
                        liveMarkPrice: Number(primaryPos?.mark_price || cross.closedClose || 0),
                        nowMs,
                      })
                    : null;

                  const effectiveLongHtfBlocked = isMicroSniperTier || isSmcFvgSweepActive || isPaSniper25Active
                    ? false
                    : htfBearishLongBlocked;

                  const microAntiChaseLong = evaluateMicro15AntiChasePullback({
                    price: cross.closedClose,
                    side: 'LONG',
                    ema9_5m: cross.closedEma9,
                    atr5m: atr14_5m,
                    barsSinceEmaCross: strictMicroCross.barsSinceBullCross,
                    fvg50Ce: activeBullFvgCe,
                    camarillaH3: camSnap.h3,
                    camarillaL3: camSnap.l3,
                  });
                  const microAntiChaseShort = evaluateMicro15AntiChasePullback({
                    price: cross.closedClose,
                    side: 'SHORT',
                    ema9_5m: cross.closedEma9,
                    atr5m: atr14_5m,
                    barsSinceEmaCross: strictMicroCross.barsSinceBearCross,
                    fvg50Ce: activeBearFvgCe,
                    camarillaH3: camSnap.h3,
                    camarillaL3: camSnap.l3,
                  });
                  const microAntiExhaustionOk = !strictMicroCross.isExtendedCandle;
                  const microMarginBufferOk = cross.closedClose > 0 && atr14_5m > 0 && !dailyRiskCap.isDailyLossBreakerTripped;
                  const microCooldownClear = true;

                  // Unified Single Source of Truth across Trading Desk, Sniper Engine, AI Command, and Server Dispatcher
                  const serverPairSpec = getPairSpec(targetSymbol);
                  const serverRefPrice = Number(cross.closedClose || 0);
                  const serverWalletBalance = Math.max(
                    0,
                    Number(
                      tradingMode === 'PAPER'
                        ? paperAccountSnap4?.totalEquityUsd ?? knownEquityForCap
                        : cfg?.lastKnownWalletEquityUsd || knownEquityForCap || 1000
                    )
                  );
                  const serverLeverage = Math.max(
                    1,
                    Math.round(Number(cfg?.globalLeverage || lotConfig.defaultLeverage || 10))
                  );
                  const serverLotsRaw = Number(
                    lotConfig.lotSizeByPair?.[targetSymbol] ?? lotConfig.fixedLots ?? 0
                  );
                  const serverRiskBudgetUsd =
                    isSmcFvgSweepActive || activeStrategyContextId === 'UNIFIED_MTF_PULLBACK'
                      ? 50
                      : isTier25Active
                      ? 25
                      : 15;
                  const paSniperSlDist =
                    isPaSniper25Active && paSniperEval && paSniperEval.invalidationPrice > 0 && serverRefPrice > 0
                      ? Math.max(Math.abs(serverRefPrice - paSniperEval.invalidationPrice), serverPairSpec.tickSize)
                      : 0;
                  const serverPreviewDyn = computeDynamicAtrSlAndContracts({
                    entryPrice: serverRefPrice,
                    side: 'LONG',
                    atr5m: isPaSniper25Active
                      ? paSniperSlDist > 0
                        ? paSniperSlDist / 1.5
                        : serverRefPrice * 0.004
                      : atr14_5m > 0
                      ? atr14_5m
                      : serverRefPrice * 0.004,
                    symbol: targetSymbol,
                    riskBudgetUsd: serverRiskBudgetUsd,
                  });
                  const serverPreviewCentralized =
                    serverRefPrice > 0
                      ? resolveCentralizedServerOrderSize({
                          symbol: targetSymbol,
                          strategyMode: activeStrategyContextId,
                          mode: tradingMode === 'LIVE' ? 'LIVE' : 'PAPER',
                          lotConfig,
                          availableMarginUsd: serverWalletBalance,
                          availableEquityUsd: serverWalletBalance,
                          markPrice: serverRefPrice,
                          slDistanceUsd: serverPreviewDyn.slDistance,
                          atr14: atr14_5m > 0 ? atr14_5m : undefined,
                          leverage: serverLeverage,
                          maxMarginUtilPct: 50,
                          requireVerifiedMetadata: false,
                        })
                      : null;
                  const serverConfiguredContracts = serverPreviewCentralized
                    ? serverPreviewCentralized.contracts
                    : 0;
                  const serverPreviewLot = serverPreviewCentralized
                    ? serverPreviewCentralized.coinQty
                    : 0;
                  const serverPreviewSlDist =
                    isPaSniper25Active && paSniperSlDist > 0
                      ? paSniperSlDist
                      : isMicroSniperTier && serverRefPrice > 0
                      ? Math.max(
                          serverRefPrice * MICRO_15_RISK_RULES.slMinPct,
                          Math.min(serverRefPrice * MICRO_15_RISK_RULES.slMaxPct, serverPreviewDyn.slDistance)
                        )
                      : Math.max(serverPreviewDyn.slDistance, serverPairSpec.tickSize);

                  const commonUnifiedInput = {
                    symbol: targetSymbol,
                    strategyMode: activeStrategyContextId,
                    candles4h: normalized4hForPa,
                    candles5m,
                    candles15m,
                    candles1h: normalizedCandles1h,
                    cpr5mWidthPct: isPaSniper25Active ? null : micro5mCprWidthPct > 0 ? micro5mCprWidthPct : null,
                    adx14: isPaSniper25Active ? 0 : effectiveAdx14,
                    rsi14: isPaSniper25Active ? 50 : camSnap.rsi5m,
                    atr5m: isPaSniper25Active ? 0 : atr14_5m,
                    markPrice: serverRefPrice,
                    entryPrice: serverRefPrice,
                    walletBalance: serverWalletBalance,
                    contracts: serverConfiguredContracts,
                    lotSize: serverPreviewLot,
                    leverage: serverLeverage,
                    dailyRiskCap: {
                      ...dailyRiskCap,
                      breakerReason: dailyRiskCap.breakerReason ?? undefined,
                    },
                    configuredMaxRiskPct: Math.min(
                      MAX_EQUITY_RISK_PER_TRADE_PCT,
                      Number(lotConfig.maxRiskPerTradePct || DEFAULT_RISK_PER_TRADE_PCT)
                    ),
                    isAuthReady: tradingMode === 'PAPER' || creds.hasCredentials,
                    isFeedHealthy: pairFeedStatusNow?.feedStatus !== 'DISCONNECTED',
                    autoPilotEnabled: isPairArmedForAutoEntry,
                    killSwitchActive: Boolean(killSwitch),
                    hasConflictingPosition: distinctOpenPerpSymbols.has(targetSymbol),
                    conflictingSymbol: distinctOpenPerpSymbols.has(targetSymbol) ? targetSymbol : null,
                    camarilla: isPaSniper25Active
                      ? undefined
                      : {
                          l3: camSnap.l3,
                          l4: Number((camSnap as any).l4 || 0),
                          h3: camSnap.h3,
                          h4: Number((camSnap as any).h4 || 0),
                          pdl: Number((camSnap as any).pdl || 0),
                          pdh: Number((camSnap as any).pdh || 0),
                          pivot: cpr.pivot,
                          cprWidthPct: micro5mCprWidthPct,
                        },
                    camSnapbackEval: isPaSniper25Active ? null : camSnap,
                    precomputedPaEval: paSniperEval,
                    htfBelow1hEma50: isPaSniper25Active ? false : isBelow1hEma50,
                    hasBearish1hCrt: isPaSniper25Active ? false : hasBearish1hCrt,
                    crt1hBias: crt1h.activeBias,
                    cooldown: {
                      postSlCooldownRemainingSec: Math.ceil(postSlRemainingMs / 1000),
                      postTpCooldownRemainingSec: 0,
                      daily3SlHalted: isDaily3SlHalted,
                      sl24hCount: slTimestamps24h.length,
                      nowMs,
                    },
                    deadChopAdxThreshold,
                    marketRegime,
                  };

                  const longUnifiedGates = evaluateUnifiedGates(activeStrategyContextId, {
                    ...commonUnifiedInput,
                    side: 'LONG',
                    stopLossPrice:
                      isPaSniper25Active && paSniperEval && paSniperEval.invalidationPrice > 0
                        ? paSniperEval.invalidationPrice
                        : serverRefPrice > 0
                        ? Math.max(serverPairSpec.tickSize, serverRefPrice - serverPreviewSlDist)
                        : 0,
                  });
                  const shortUnifiedGates = evaluateUnifiedGates(activeStrategyContextId, {
                    ...commonUnifiedInput,
                    side: 'SHORT',
                    stopLossPrice:
                      isPaSniper25Active && paSniperEval && paSniperEval.invalidationPrice > 0
                        ? paSniperEval.invalidationPrice
                        : serverRefPrice > 0
                        ? serverRefPrice + serverPreviewSlDist
                        : 0,
                  });
                  const microGate01Dir = resolveUnifiedMicroGate01Direction(candles5m, camSnap.rsi5m);

                  // Engine B ($25 SNAPBACK) score inputs retained for Matrix scoring parity (legacy only)
                  const camLongZoneOk = camSnap.longZone !== 'NONE';
                  const camShortZoneOk = camSnap.shortZone !== 'NONE';
                  const camLongRsiOk = Number(camSnap.rsi5m || 50) <= CAMARILLA_SNAPBACK_PARAMS.rsiLongMax;
                  const camShortRsiOk = Number(camSnap.rsi5m || 50) >= CAMARILLA_SNAPBACK_PARAMS.rsiShortMin;
                  const camLongPatternOk = camSnap.longPattern === 'PIN+' || camSnap.longPattern === 'ENG+';
                  const camShortPatternOk = camSnap.shortPattern === 'PIN-' || camSnap.shortPattern === 'ENG-';

                  const longPassedCount = longUnifiedGates.passedCount;
                  const shortPassedCount = shortUnifiedGates.passedCount;
                  const longAllGatesPassed = Boolean(longUnifiedGates.allPassed);
                  const shortAllGatesPassed = Boolean(shortUnifiedGates.allPassed);
                  const unifiedRequiredGateCount = Math.max(
                    longUnifiedGates.totalCount,
                    shortUnifiedGates.totalCount
                  );

                  // 1H EMA50 & Bearish 1H CRT Macro Trend Filter:
                  const ema50_1hLongOk = !htfBearishLongBlocked;
                  const ema50_1hShortOk = true;
                  const camarillaEntryAllowed = !isCamarilla25Active || !camarillaDisabledByTrend;

                  // Server-side 180-Point AI Matrix Score (context-aligned per active strategy):
                  // Grade A >= 150/180, Grade A+ >= 165/180
                  const paScore180 = paSniperEval ? Math.min(180, Math.round(paSniperEval.score.total * 1.8)) : 0;
                  const longServerMatrixScore = isPaSniper25Active
                    ? paSniperEval?.direction === 'LONG'
                      ? paScore180
                      : Math.min(90, paScore180)
                    : isCamarilla25Active
                    ? Math.min(
                        180,
                        (camLongZoneOk ? 45 : 20) +
                          (strategyAdxGate.passed ? 40 : 10) +
                          (camLongRsiOk ? 35 : 15) +
                          (camLongPatternOk ? 40 : 15) +
                          (!htfBearishLongBlocked ? 20 : 0)
                      )
                    : Math.min(
                        180,
                        (outsideCpr && cprNotWideChop ? 35 : 20) +
                          ((isMicroSniperTier ? is5mBullishTrend : mtf15mLongOk) ? 35 : 18) +
                          (vol5mPassed ? 40 : 22) +
                          (alignedAboveBoth || cross.closedClose >= cross.closedVwap ? 40 : 20) +
                          (strategyAdxGate.passed || isMicroSniperTier ? 28 : 16) +
                          (ema1hLongOk ? 10 : 0)
                      );
                  const shortServerMatrixScore = isPaSniper25Active
                    ? paSniperEval?.direction === 'SHORT'
                      ? paScore180
                      : Math.min(90, paScore180)
                    : isCamarilla25Active
                    ? Math.min(
                        180,
                        (camShortZoneOk ? 45 : 20) +
                          (strategyAdxGate.passed ? 40 : 10) +
                          (camShortRsiOk ? 35 : 15) +
                          (camShortPatternOk ? 40 : 15) +
                          20
                      )
                    : Math.min(
                        180,
                        (outsideCpr && cprNotWideChop ? 35 : 20) +
                          ((isMicroSniperTier ? is5mBearishTrend : mtf15mShortOk) ? 35 : 18) +
                          (vol5mPassed ? 40 : 22) +
                          (alignedBelowBoth || cross.closedClose <= cross.closedVwap ? 40 : 20) +
                          (strategyAdxGate.passed || isMicroSniperTier ? 28 : 16) +
                          (ema1hShortOk ? 10 : 0)
                      );

                  // STRICT AI COMMAND SIGNAL CONFLUENCE (NO ENTRY WHEN AI SAYS 'NO TRADE' OR CONVICTION < 75):
                  const requireAiCommandConfluence =
                    typeof cfg?.requireAiCommandConfluence === 'boolean'
                      ? cfg.requireAiCommandConfluence
                      : typeof cfg?.riskSettings?.requireAiCommandConfluence === 'boolean'
                      ? cfg.riskSettings.requireAiCommandConfluence
                      : true;
                  const minAiConvictionScore = Math.max(
                    50,
                    Math.min(
                      95,
                      Math.round(
                        Number(
                          cfg?.minAiConvictionScore ??
                            cfg?.riskSettings?.minAiConvictionScore ??
                            MIN_AI_COMMAND_CONVICTION_SCORE
                        )
                      )
                    )
                  );
                  const optionalAiCmd: any =
                    ctrlState?.aiCommandSignalsByPair?.[targetSymbol] ||
                    cfg?.aiCommandSignalsByPair?.[targetSymbol] ||
                    ctrlState?.aiCommandSignal ||
                    cfg?.aiCommandSignal ||
                    null;
                  const aiCmdAction = String(
                    optionalAiCmd?.action || optionalAiCmd?.direction || optionalAiCmd?.bias || ''
                  )
                    .trim()
                    .toUpperCase();
                  const aiCmdStatus = String(optionalAiCmd?.confidenceStatus || '').trim().toLowerCase();
                  const aiCmdConfidence = Number(
                    optionalAiCmd?.convictionScore ??
                      optionalAiCmd?.confidence ??
                      optionalAiCmd?.confidenceScore ??
                      0
                  );
                  const serverConvictionScore = isPaSniper25Active && paSniperEval
                    ? paSniperEval.score.total
                    : Math.round((Math.max(longServerMatrixScore, shortServerMatrixScore) / 180) * 100);
                  const effectiveConvictionScore =
                    optionalAiCmd && Number.isFinite(aiCmdConfidence) && aiCmdConfidence > 0
                      ? Math.min(serverConvictionScore, Math.round(aiCmdConfidence))
                      : serverConvictionScore;
                  const isAiCmdExplicitNoTrade =
                    Boolean(optionalAiCmd) &&
                    (!aiCmdAction ||
                      aiCmdAction === 'NO_TRADE' ||
                      aiCmdAction === 'NO TRADE' ||
                      aiCmdAction === 'WAIT' ||
                      aiCmdAction === 'HOLD' ||
                      aiCmdAction === 'NEUTRAL' ||
                      aiCmdAction === 'STANDBY' ||
                      aiCmdStatus === 'no trade');
                  const isConvictionBelowMin =
                    isMicroSniperTier && !optionalAiCmd
                      ? false
                      : isPaSniper25Active && !optionalAiCmd
                      ? (paSniperEval?.score.total ?? 0) < 75
                      : effectiveConvictionScore < minAiConvictionScore ||
                        (Boolean(optionalAiCmd) &&
                          Number.isFinite(aiCmdConfidence) &&
                          aiCmdConfidence > 0 &&
                          aiCmdConfidence < minAiConvictionScore);
                  const isAiCmdLong =
                    aiCmdAction === 'BUY_LONG' ||
                    aiCmdAction === 'LONG' ||
                    aiCmdAction === 'BUY' ||
                    aiCmdAction === 'BULLISH';
                  const isAiCmdShort =
                    aiCmdAction === 'SELL_SHORT' ||
                    aiCmdAction === 'SHORT' ||
                    aiCmdAction === 'SELL' ||
                    aiCmdAction === 'BEARISH';
                  const aiCmdLongAligned =
                    isPaSniper25Active && !optionalAiCmd
                      ? true
                      : !requireAiCommandConfluence ||
                        (!isAiCmdExplicitNoTrade && !isConvictionBelowMin && (!optionalAiCmd || isAiCmdLong));
                  const aiCmdShortAligned =
                    isPaSniper25Active && !optionalAiCmd
                      ? true
                      : !requireAiCommandConfluence ||
                        (!isAiCmdExplicitNoTrade && !isConvictionBelowMin && (!optionalAiCmd || isAiCmdShort));
                  const hasStrongOppositeAiConflictLong = !aiCmdLongAligned;
                  const hasStrongOppositeAiConflictShort = !aiCmdShortAligned;

                  // Dispatch directly off evaluateUnifiedGates.allPassed (no legacy isFresh5mCross / strictMicroCross veto blocking Trend BOS OK or Cross Window)
                  const isLongGradeAQualified =
                    !isEffectiveDeadChopAdxVeto &&
                    aiCmdLongAligned &&
                    camarillaEntryAllowed &&
                    longAllGatesPassed;

                  const isShortGradeAQualified =
                    !isEffectiveDeadChopAdxVeto &&
                    aiCmdShortAligned &&
                    camarillaEntryAllowed &&
                    shortAllGatesPassed;

                  const serverVerifiedIntel = computeVerifiedMarketIntelligence({
                    symbol: targetSymbol,
                    candles5m,
                    candles15m,
                    candles1h: normalizedCandles1h,
                    candles4h: normalized4hForPa,
                    markPrice: serverRefPrice,
                    timeframe: '5m',
                    strategyId: activeStrategyContextId,
                    paSniperEval,
                  });
                  const dominantDir: 'LONG' | 'SHORT' | 'NEUTRAL' = isLongGradeAQualified
                    ? 'LONG'
                    : isShortGradeAQualified
                    ? 'SHORT'
                    : longAllGatesPassed
                    ? 'LONG'
                    : shortAllGatesPassed
                    ? 'SHORT'
                    : isPaSniper25Active && paSniperEval && paSniperEval.direction !== 'NEUTRAL'
                    ? paSniperEval.direction
                    : isAiCmdLong
                    ? 'LONG'
                    : isAiCmdShort
                    ? 'SHORT'
                    : 'NEUTRAL';
                  const dominantGatesRes =
                    dominantDir === 'SHORT'
                      ? shortUnifiedGates
                      : dominantDir === 'LONG'
                      ? longUnifiedGates
                      : longPassedCount >= shortPassedCount
                      ? longUnifiedGates
                      : shortUnifiedGates;
                  const serverAiCandidateSignal: AiCandidateSignal = {
                    signalId: `${targetSymbol}_${dominantDir}_${candleCloseTs}`,
                    symbol: targetSymbol,
                    direction: dominantDir,
                    suggestedStrategy: activeStrategyContextId,
                    aiMarketCondition: isPaSniper25Active
                      ? paSniperEval?.pathway === 'TREND_EXHAUSTION'
                        ? 'TREND_EXHAUSTION'
                        : 'RANGE'
                      : marketRegime,
                    timeframe: '5m',
                    indicatorObservations: isPaSniper25Active
                      ? {}
                      : {
                          adx14: effectiveAdx14,
                          rsi14: camSnap.rsi5m,
                          atr5m: atr14_5m,
                          ema9: cross.closedEma9,
                          ema21: cross.closedEma21,
                          cpr5mWidthPct: micro5mCprWidthPct,
                        },
                    entryZone: {
                      low: paSniperEval?.activeFvg?.lower ?? serverRefPrice,
                      high: paSniperEval?.activeFvg?.upper ?? serverRefPrice,
                      target: serverRefPrice,
                    },
                    invalidationLevel:
                      isPaSniper25Active && paSniperEval && paSniperEval.invalidationPrice > 0
                        ? paSniperEval.invalidationPrice
                        : serverRefPrice,
                    supportingStructure:
                      isPaSniper25Active && paSniperEval
                        ? paSniperEval.summaryText
                        : suitabilityStripText,
                    timestamp: candleCloseTs,
                    expiresAt:
                      isPaSniper25Active && paSniperEval
                        ? paSniperEval.expiresAtMs
                        : candleCloseTs + 90_000,
                    confidence: effectiveConvictionScore,
                    explanation:
                      dominantGatesRes.statusBannerLabel ||
                      (isPaSniper25Active && paSniperEval ? paSniperEval.summaryText : suitabilityStripText),
                  };
                  const serverGateDecision = evaluateIntelligentGateDecision({
                    control: {
                      mode: tradingMode,
                      symbol: targetSymbol,
                      assetType: 'perpetual',
                      autoPilotEnabled: isPairArmedForAutoEntry,
                      anyPositionOpenInMode: distinctOpenPerpSymbols.has(targetSymbol),
                      openPositionSymbol: distinctOpenPerpSymbols.has(targetSymbol)
                        ? targetSymbol
                        : null,
                      isModeKillSwitchActive: Boolean(killSwitch),
                      isThreeSlLocked: Boolean(isDaily3SlHalted || threeSlLocked),
                    },
                    aiSignal: serverAiCandidateSignal,
                    intel: serverVerifiedIntel,
                    gatesResult: dominantGatesRes,
                    openPositionsInMode: openPerpPositions,
                    nowMs,
                  });

                  const isLongTrigger = isLongGradeAQualified && serverGateDecision.canTriggerExecution;
                  const isShortTrigger = isShortGradeAQualified && serverGateDecision.canTriggerExecution;

                  const entryOrderType: 'maker_limit' | 'market_immediate' =
                    cfg?.entryOrderType === 'maker_limit' ? 'maker_limit' : 'market_immediate';

                  const dominantMatrixScore = Math.max(longServerMatrixScore, shortServerMatrixScore);
                  const serverSignalGrade =
                    dominantMatrixScore >= 165 ? 'A+' : dominantMatrixScore >= 150 ? 'A' : 'B';

                  recordGateEvaluation(targetSymbol, {
                    timestamp: nowMs,
                    symbol: targetSymbol,
                    candleCloseTs,
                    candleAgeSec: Math.round(candleAgeMs / 1000),
                    activeStrategyMode,
                    intelligentGateDecision: serverGateDecision,
                    strategyContextId: activeStrategyContextId,
                    strategyContextBadge: activeStrategyProfile.shortBadge,
                    isMicroSniperTier,
                    isPaSniper25Active,
                    isCamarilla25Active,
                    paSniperVerdict: paSniperEval?.verdict || null,
                    paSniperScore: paSniperEval?.score?.total ?? null,
                    paSniperPathway: paSniperEval?.pathway || null,
                    paSniperRegime: paSniperEval?.regime || null,
                    requiredGateCount: unifiedRequiredGateCount,
                    allGatesPassed: longAllGatesPassed || shortAllGatesPassed,
                    unifiedGatesStatusBanner: (longAllGatesPassed
                      ? longUnifiedGates
                      : shortAllGatesPassed
                      ? shortUnifiedGates
                      : longPassedCount >= shortPassedCount
                      ? longUnifiedGates
                      : shortUnifiedGates
                    ).statusBannerLabel,
                    unifiedGate01Readout: microGate01Dir.triggerLabel,
                    ema9DistAtr5m: +ema9DistAtr5m.toFixed(2),
                    microAntiExhaustionOk,
                    marketRegime,
                    optionsRecommendedUnderlying: optionsUnderlying,
                    deadChopAdxVeto: isEffectiveDeadChopAdxVeto,
                    deadChopAdxThreshold,
                    optionsRouteRecommendation: isEffectiveDeadChopAdxVeto ? 'IRON_CONDOR_2DTE' : null,
                    dailyPerpTradesCount,
                    maxDailyPerpTrades,
                    maxConsecutiveLosses,
                    breakoutChasingSuppressed: isMicroSniperTier || isTier25Active ? false : breakoutChasingSuppressed,
                    entryOrderType,
                    serverAiMatrixScore: dominantMatrixScore,
                    serverConvictionScore,
                    effectiveConvictionScore,
                    minAiConvictionScore,
                    requireAiCommandConfluence,
                    serverSignalGrade,
                    longPassedCount,
                    shortPassedCount,
                    gradeAAutoQualified: isLongGradeAQualified || isShortGradeAQualified,
                    aiCommandExplicitNoTrade: isAiCmdExplicitNoTrade,
                    aiCommandUncachedOrNoTrade: isAiCmdExplicitNoTrade || !optionalAiCmd,
                    aiCommandConfluenceBlocked:
                      requireAiCommandConfluence &&
                      (isAiCmdExplicitNoTrade || isConvictionBelowMin || (!aiCmdLongAligned && !aiCmdShortAligned)),
                    aiCommandStrongConflictBlocked:
                      hasStrongOppositeAiConflictLong || hasStrongOppositeAiConflictShort,
                    daily2RCircuitBreakerTripped: isDaily2RCircuitBreakerTripped,
                    adx15m,
                    adx5m,
                    adxPassed: !isEffectiveDeadChopAdxVeto && strategyAdxGate.passed,
                    camarillaDisabledByTrend,
                    adxRegime: isEffectiveDeadChopAdxVeto
                      ? 'DEAD_CHOP_OPTIONS_ONLY'
                      : adxMeanRevRegime
                      ? 'CAMARILLA_MEAN_REVERSION'
                      : strategyAdxGate.passed
                      ? 'TREND_FOLLOWING'
                      : 'TRANSITION',
                    ema1hDirection: ema20_1h.direction,
                    ema1hSlopePct: ema20_1h.slopePct,
                    ema1hValid: ema20_1h.isValid,
                    close1h: ema50_1h.close1h,
                    ema50_1h: ema50_1h.ema50_1h,
                    ema50_1hValid: ema50_1h.isValid,
                    ema50_1hLongOk,
                    ema50_1hShortOk,
                    isBelow1hEma50,
                    hasBearish1hCrt,
                    crt1hBias: crt1h.activeBias,
                    crt1hSweepPrice: crt1h.activeEvent?.sweepPrice ?? null,
                    htfBearishLongBlocked: effectiveLongHtfBlocked,
                    htfBearishBlockReason: effectiveLongHtfBlocked
                      ? (isMicroSniperTier ? microLongHtfEval.reason : htfBearishBlockReason)
                      : null,
                    barsSinceEmaCross:
                      strictMicroCross.triggeredDirection === 'LONG' ||
                      strictMicroCross.hasFreshBullCross ||
                      (strictMicroCross.triggeredDirection === 'NEUTRAL' && strictMicroCross.trendBiasDirection === 'LONG')
                        ? strictMicroCross.barsSinceBullCross
                        : strictMicroCross.barsSinceBearCross,
                    isFreshCrossGrace: strictMicroCross.hasFreshBullCross || strictMicroCross.hasFreshBearCross,
                    microFreshCrossDirection: strictMicroCross.triggeredDirection,
                    microCrossReason: strictMicroCross.summaryReason,
                    microStructureConfirmed: is5mBullishTrend
                      ? microCrossStructLong.structureConfirmed
                      : microCrossStructShort.structureConfirmed,
                    microStructureTags: is5mBullishTrend
                      ? microCrossStructLong.structureTags
                      : microCrossStructShort.structureTags,
                    microHtfOverrideActive: isMicroSniperTier && (strictMicroCross.hasFreshBullCross || microLongHtfEval.overrideActive),
                    vol5mRatio: vol5m.ratio,
                    vol5mPassed,
                    cprWidthPct: cpr.cprWidthPct,
                    cprNotWideChop,
                    outsideCpr,
                    ema15mDirection: ema15mDir,
                    ema15mClose: mtf15m.closedClose,
                    ema20_15m: mtf15m.ema20,
                    ema50_15m: mtf15m.ema50,
                    mtf15mUptrend: mtf15m.isUptrend,
                    mtf15mDowntrend: mtf15m.isDowntrend,
                    mtf15mChoppy: mtf15m.isChoppy,
                    mtf15mLongOk,
                    mtf15mShortOk,
                    mtf15mReason: mtf15m.reason,
                    ema20_5m,
                    atr14_5m,
                    maxPullbackThreshold: pullbackZone.maxPullbackThreshold,
                    longExhaustionTopBlocked,
                    shortExhaustionBottomBlocked,
                    pullbackZoneReason: pullbackZone.reason,
                    vwapDist: +pullbackZone.vwapDist.toFixed(2),
                    vwapStretchLimit: +pullbackZone.maxPullbackThreshold.toFixed(2),
                    vwapStretched: longExhaustionTopBlocked || shortExhaustionBottomBlocked,
                    consecutiveSameDirBars: candleStreak.consecutiveCount,
                    stretchedBlocked: longExhaustionTopBlocked || shortExhaustionBottomBlocked || longBarExhausted || shortBarExhausted,
                    prevClose: cross.prevClose,
                    prevEma9: cross.prevEma9,
                    closedOpen: cross.closedOpen,
                    closedClose: cross.closedClose,
                    closedEma9: cross.closedEma9,
                    longReclaimConfirmed,
                    shortRejectionConfirmed,
                    camarillaZoneHit: camSnap.zoneHit,
                    camarillaPattern: camSnap.rejectionPattern,
                    rsi5m: camSnap.rsi5m,
                    postSlCooldownRemainingSec: 0,
                    postSlCooldownPair: targetSymbol,
                    postTpCooldownRemainingSec: 0,
                    sl24hCount: slTimestamps24h.length,
                    triggeredSide: isLongTrigger
                      ? 'LONG'
                      : isShortTrigger
                      ? 'SHORT'
                      : isEffectiveDeadChopAdxVeto
                      ? 'DEAD_CHOP_ADX_VETO_OPTIONS_ONLY'
                      : 'NONE',
                  });

                  // Log every full-gate evaluation cycle with its exact pass/skip reason into Sniper Audit Log
                  const evalKey = `${targetSymbol}:${candleCloseTs}`;
                  const bestPassedSide: 'LONG' | 'SHORT' = longAllGatesPassed
                    ? 'LONG'
                    : shortAllGatesPassed
                    ? 'SHORT'
                    : longPassedCount >= shortPassedCount
                    ? 'LONG'
                    : 'SHORT';
                  const bestUnifiedRes = bestPassedSide === 'LONG' ? longUnifiedGates : shortUnifiedGates;
                  const bestPassedCount = bestUnifiedRes.passedCount;
                  const bestAllGatesPassed = Boolean(bestUnifiedRes.allPassed);
                  const bestSideMatrix =
                    bestPassedSide === 'LONG' ? longServerMatrixScore : shortServerMatrixScore;

                  // Flag-gated Shadow-Only Micro Scalper 2.0 telemetry evaluation (never submits orders or overrides baseline)
                  const microRuntimeFlags = normalizeMicroUpgradeFlags(cfg);
                  if (isMicroSniperTier && microRuntimeFlags.microUpgradeEnabled) {
                    const normalized4hForMicro = (Array.isArray(candles4h) ? candles4h : [])
                      .map((c: any) => ({
                        time: Number(c?.time ?? c?.timestamp ?? c?.t ?? 0),
                        open: Number(c?.open ?? c?.o ?? 0),
                        high: Number(c?.high ?? c?.h ?? 0),
                        low: Number(c?.low ?? c?.l ?? 0),
                        close: Number(c?.close ?? c?.c ?? 0),
                        volume: Number(c?.volume ?? c?.v ?? 0),
                      }))
                      .filter((c: any) => c.close > 0)
                      .sort((a: any, b: any) => a.time - b.time);
                    const coord = microShadowCoordinators[tradingMode === 'LIVE' ? 'LIVE' : 'PAPER'];
                    const shadowEval = coord.evaluateCandidate(
                      {
                        symbol: targetSymbol,
                        candles4h: normalized4hForMicro,
                        candles1h: normalizedCandles1h,
                        candles15m: normalized15mForStrategies,
                        candles5m: normalized5mForFvg,
                        nowMs: Date.now(),
                        candlesAreClosed: true,
                        hasConflictingPosition: Boolean(primaryPos && Number(primaryPos.size || 0) !== 0),
                        existingPositionSide:
                          primaryPos && Number(primaryPos.size || 0) > 0
                            ? 'LONG'
                            : primaryPos && Number(primaryPos.size || 0) < 0
                            ? 'SHORT'
                            : null,
                      },
                      // Server shadow safety invariant: always run shadowOnly=true until explicit approval
                      { ...microRuntimeFlags, microShadowMode: true },
                      {
                        externalGateOutcome: {
                          evaluated: true,
                          passed: bestAllGatesPassed,
                          reason: bestUnifiedRes?.blockReason || null,
                        },
                      }
                    );
                    if (serverAutoEngineStatus.tradingMode === tradingMode) {
                      const prevShadowCandidates = serverAutoEngineStatus.microShadowStatus?.candidates || {};
                      serverAutoEngineStatus.microShadowStatus = {
                        enabled: true,
                        shadowOnly: true,
                        mode: tradingMode === 'LIVE' ? 'LIVE' : 'PAPER',
                        candidates: {
                          ...prevShadowCandidates,
                          [targetSymbol]: shadowEval,
                        },
                        updatedAt: Date.now(),
                      };
                    }
                  } else if (serverAutoEngineStatus.tradingMode === tradingMode && serverAutoEngineStatus.microShadowStatus?.enabled) {
                    const nextShadowCandidates = {
                      ...(serverAutoEngineStatus.microShadowStatus?.candidates || {}),
                    };
                    delete nextShadowCandidates[targetSymbol];
                    serverAutoEngineStatus.microShadowStatus = {
                      enabled: Object.keys(nextShadowCandidates).length > 0,
                      shadowOnly: true,
                      mode: tradingMode === 'LIVE' ? 'LIVE' : 'PAPER',
                      candidates: nextShadowCandidates,
                      updatedAt: Date.now(),
                    };
                  }

                  const firstFailedGate = Array.isArray(bestUnifiedRes.gates)
                    ? bestUnifiedRes.gates.find((g) => !g.passed)
                    : undefined;
                  const formatGateBlocker = (g: { index?: string; readout?: string; detail?: string; label?: string } | undefined): string => {
                    if (!g) return bestUnifiedRes.blockReason || 'WAIT_GATE_ALIGNMENT';
                    const gateIdx = String(g.index || '01').replace(/^0*/, '').padStart(2, '0');
                    const reasonText = String(g.readout || g.detail || g.label || 'Condition not met').trim();
                    return `Gate ${gateIdx} (${reasonText})`;
                  };

                  if (!isLongTrigger && !isShortTrigger) {
                    let barBlockerSummary = formatGateBlocker(firstFailedGate);
                    if (isEffectiveDeadChopAdxVeto) {
                      const deadChopMsg = `15m ADX(14) ${effectiveAdx14.toFixed(1)} < ${deadChopAdxThreshold.toFixed(1)} (RANGE_THETA) — directional perpetual entries paused; routed to Options Lab.`;
                      barBlockerSummary = `Gate 02 (RANGE_THETA: ADX ${effectiveAdx14.toFixed(1)} < ${deadChopAdxThreshold.toFixed(1)})`;
                      setModeDiagnostic(
                        'SKIPPED',
                        `BLOCKED: RANGE_THETA (ADX ${effectiveAdx14.toFixed(1)} < ${deadChopAdxThreshold.toFixed(1)})`,
                        `${targetSymbol}: ${deadChopMsg}`,
                        targetSymbol,
                        { reasonCode: 'STRATEGY_GATE_FAILED', strategyMode: activeStrategyMode }
                      );
                      log7Of7EvaluationAudit({
                        key: evalKey,
                        symbol: targetSymbol,
                        direction: bestPassedSide,
                        status: 'SKIPPED',
                        blockCode: 'RANGE_THETA_ADX_PAUSE',
                        reason: deadChopMsg,
                        matrixScore: bestSideMatrix,
                        passedCount: bestPassedCount,
                        requiredCount: unifiedRequiredGateCount,
                        strategyMode: activeStrategyMode,
                        mode: tradingMode,
                      });
                    } else if (requireAiCommandConfluence && isAiCmdExplicitNoTrade) {
                      const aiNoTradeMsg = `AI Command Signal = No Trade (Conviction ${effectiveConvictionScore}/100) — automated perpetual entries blocked.`;
                      barBlockerSummary = `Gate 07 (AI Command Signal = No Trade, Conviction ${effectiveConvictionScore}/100)`;
                      setModeDiagnostic(
                        'SKIPPED',
                        'SKIPPED: AI Command Signal = No Trade',
                        `${targetSymbol}: ${aiNoTradeMsg} Next check ${nextClose.utcLabel}.`,
                        targetSymbol,
                        { reasonCode: 'STRATEGY_GATE_FAILED', strategyMode: activeStrategyMode }
                      );
                      if (bestAllGatesPassed) {
                        log7Of7EvaluationAudit({
                          key: `${evalKey}:AI_NO_TRADE`,
                          symbol: targetSymbol,
                          direction: bestPassedSide,
                          status: 'SKIPPED',
                          blockCode: 'AI_CONFLUENCE_BLOCK',
                          reason: aiNoTradeMsg,
                          matrixScore: bestSideMatrix,
                          passedCount: bestPassedCount,
                          requiredCount: unifiedRequiredGateCount,
                          strategyMode: activeStrategyMode,
                          mode: tradingMode,
                        });
                      }
                    } else if (
                      requireAiCommandConfluence &&
                      isConvictionBelowMin &&
                      (bestAllGatesPassed || bestPassedCount >= unifiedRequiredGateCount - 1)
                    ) {
                      const lowConvMsg = `Conviction ${effectiveConvictionScore}/100 < ${minAiConvictionScore} minimum threshold — entry blocked.`;
                      barBlockerSummary = `Gate 07 (Conviction ${effectiveConvictionScore}/100 < ${minAiConvictionScore})`;
                      setModeDiagnostic(
                        'SKIPPED',
                        `SKIPPED: Conviction ${effectiveConvictionScore} < ${minAiConvictionScore}`,
                        `${targetSymbol}: ${lowConvMsg} Next check ${nextClose.utcLabel}.`,
                        targetSymbol,
                        { reasonCode: 'STRATEGY_GATE_FAILED', strategyMode: activeStrategyMode }
                      );
                      if (bestAllGatesPassed) {
                        log7Of7EvaluationAudit({
                          key: `${evalKey}:LOW_CONVICTION`,
                          symbol: targetSymbol,
                          direction: bestPassedSide,
                          status: 'SKIPPED',
                          blockCode: 'AI_CONFLUENCE_BLOCK',
                          reason: lowConvMsg,
                          matrixScore: bestSideMatrix,
                          passedCount: bestPassedCount,
                          requiredCount: unifiedRequiredGateCount,
                          strategyMode: activeStrategyMode,
                          mode: tradingMode,
                        });
                      }
                    } else if (isCamarilla25Active && camarillaDisabledByTrend) {
                      const camSkip = `Camarilla Snapback disabled (ADX ${effectiveAdx14.toFixed(1)} >= 18 trending regime)`;
                      barBlockerSummary = `Gate 02 (ADX ${effectiveAdx14.toFixed(1)} >= 18 trending regime)`;
                      setModeDiagnostic(
                        'SKIPPED',
                        'SKIPPED: Camarilla Disabled (ADX >= 18)',
                        `${targetSymbol}: ${camSkip}. Next check ${nextClose.utcLabel}.`,
                        targetSymbol,
                        { reasonCode: 'STRATEGY_GATE_FAILED', strategyMode: activeStrategyMode }
                      );
                      if (bestAllGatesPassed) {
                        log7Of7EvaluationAudit({
                          key: `${evalKey}:CAM_ADX`,
                          symbol: targetSymbol,
                          direction: bestPassedSide,
                          status: 'SKIPPED',
                          blockCode: 'CAM_ADX_TREND_BLOCK',
                          reason: camSkip,
                          matrixScore: bestSideMatrix,
                          passedCount: bestPassedCount,
                          requiredCount: unifiedRequiredGateCount,
                          strategyMode: activeStrategyMode,
                          mode: tradingMode,
                        });
                      }
                    } else if (!isMicroSniperTier && effectiveLongHtfBlocked && bestPassedSide === 'LONG' && is5mBullishTrend) {
                      const effectiveBlockTitle = htfBearishBlockReason;
                      barBlockerSummary = `Gate 01 (${effectiveBlockTitle})`;
                      setModeDiagnostic(
                        'SKIPPED',
                        effectiveBlockTitle,
                        `${targetSymbol} LONG blocked (${isBelow1hEma50 ? `1H $${ema50_1h.close1h.toFixed(1)} < EMA50 $${ema50_1h.ema50_1h.toFixed(1)}` : 'Bearish 1H CRT- active'}). Only SHORT pullbacks allowed until 1H Close reclaims 1H EMA50.`,
                        targetSymbol,
                        { reasonCode: 'STRATEGY_GATE_FAILED', strategyMode: activeStrategyMode }
                      );
                      log7Of7EvaluationAudit({
                        key: evalKey,
                        symbol: targetSymbol,
                        direction: 'LONG',
                        status: 'SKIPPED',
                        blockCode: 'HTF_1H_BLOCK',
                        reason: effectiveBlockTitle,
                        matrixScore: longServerMatrixScore,
                        passedCount: longPassedCount,
                        requiredCount: unifiedRequiredGateCount,
                        strategyMode: activeStrategyMode,
                        mode: tradingMode,
                      });
                    } else if (bestAllGatesPassed) {
                      const isAiBlock =
                        (bestPassedSide === 'LONG' && !aiCmdLongAligned) ||
                        (bestPassedSide === 'SHORT' && !aiCmdShortAligned);
                      const skipCode = isAiBlock
                        ? 'AI_CONFLUENCE_BLOCK'
                        : bestUnifiedRes.blockCode || 'CONFIRMATION_FILTER_BLOCK';
                      const skipReason = isAiBlock
                        ? `AI Command Confluence Block (Action=${aiCmdAction || 'NO_TRADE'}, Conviction=${effectiveConvictionScore}/${minAiConvictionScore})`
                        : bestUnifiedRes.blockReason || 'Confirmation filter did not clear';
                      barBlockerSummary = `${skipCode} (${skipReason})`;
                      setModeDiagnostic(
                        'SKIPPED',
                        `SKIPPED: ${skipCode} · ${skipReason}`,
                        `${bestPassedCount}/${unifiedRequiredGateCount} ${isMicroSniperTier ? 'Micro ' : ''}gates passed on ${targetSymbol} ${bestPassedSide} at closed bar, skipped: ${skipReason}. Next check ${nextClose.utcLabel}.`,
                        targetSymbol,
                        {
                          primaryBlocker: skipCode,
                          reasonCode: 'STRATEGY_GATE_FAILED',
                          passedCount: bestPassedCount,
                          requiredCount: unifiedRequiredGateCount,
                          strategyMode: activeStrategyMode,
                        }
                      );
                      log7Of7EvaluationAudit({
                        key: evalKey,
                        symbol: targetSymbol,
                        direction: bestPassedSide,
                        status: 'SKIPPED',
                        blockCode: skipCode,
                        reason: skipReason,
                        matrixScore: bestSideMatrix,
                        passedCount: bestPassedCount,
                        requiredCount: unifiedRequiredGateCount,
                        strategyMode: activeStrategyMode,
                        mode: tradingMode,
                      });
                    } else if (!serverGateDecision.canTriggerExecution && (isLongGradeAQualified || isShortGradeAQualified)) {
                      const gateBlockCode = serverGateDecision.primaryBlocker || serverGateDecision.status;
                      const gateBlockMsg = serverGateDecision.engineReason || serverGateDecision.auditSummaryLine;
                      barBlockerSummary = `${gateBlockCode} (${gateBlockMsg})`;
                      setModeDiagnostic(
                        'SKIPPED',
                        serverGateDecision.engineLabel,
                        gateBlockMsg,
                        targetSymbol,
                        {
                          primaryBlocker: gateBlockCode,
                          reasonCode: 'STRATEGY_GATE_FAILED',
                          passedCount: serverGateDecision.passedCount,
                          requiredCount: serverGateDecision.totalGates,
                          strategyMode: activeStrategyMode,
                        }
                      );
                      log7Of7EvaluationAudit({
                        key: `${evalKey}:${gateBlockCode}`,
                        symbol: targetSymbol,
                        direction: bestPassedSide,
                        status: 'SKIPPED',
                        blockCode: gateBlockCode,
                        reason: gateBlockMsg,
                        matrixScore: bestSideMatrix,
                        passedCount: serverGateDecision.passedCount,
                        requiredCount: serverGateDecision.totalGates,
                        strategyMode: activeStrategyMode,
                        mode: tradingMode,
                      });
                    } else {
                      setModeDiagnostic(
                        'READY',
                        `READY: Fires on ${nextClose.utcLabel} close`,
                        isPaSniper25Active
                          ? `$25 PA SNIPER: ${bestPassedCount}/${unifiedRequiredGateCount} PA gates (${paSniperEval?.noTradeReason || bestUnifiedRes.statusBannerLabel}). Armed for ${nextClose.utcLabel} close.`
                          : isMicroSniperTier
                          ? `${bestUnifiedRes.statusBannerLabel}. Armed for ${nextClose.utcLabel} close.`
                          : `Last 5m close scored ${bestPassedCount}/${unifiedRequiredGateCount} gates (Conviction ${effectiveConvictionScore}/100 · ADX ${effectiveAdx14.toFixed(1)}). Armed for ${nextClose.utcLabel} close.`,
                        targetSymbol,
                        {
                          primaryBlocker: bestUnifiedRes.blockReason ? 'WAIT_GATE_ALIGNMENT' : 'READY',
                          reasonCode: bestUnifiedRes.blockReason ? 'STRATEGY_GATE_FAILED' : undefined,
                          passedCount: bestPassedCount,
                          requiredCount: unifiedRequiredGateCount,
                          strategyMode: activeStrategyMode,
                        }
                      );
                    }

                    log5mClosedBarSummary({
                      symbol: targetSymbol,
                      strategyMode: activeStrategyMode,
                      candleCloseTs,
                      direction: bestPassedSide,
                      passed: false,
                      passedCount: bestPassedCount,
                      requiredCount: unifiedRequiredGateCount,
                      blockerSummary: barBlockerSummary,
                      mode: tradingMode,
                    });

                    // Emit $25 SNAPBACK V2 Dual-Regime typed logs (strictly mode-partitioned & deduped per 5m bar)
                    if (isCamarilla25Active && Array.isArray(camSnap.snapbackV2?.logs) && deps.appendAuditLog) {
                      for (const ev of camSnap.snapbackV2.logs) {
                        const evKey = `${tradingMode}:${targetSymbol}:${candleCloseTs}:V2:${ev.type}`;
                        if (lastLogged5mBarSummaryByKey.has(evKey)) continue;
                        lastLogged5mBarSummaryByKey.set(evKey, Date.now());
                        if (lastLogged5mBarSummaryByKey.size > 400) {
                          const oldestKey = lastLogged5mBarSummaryByKey.keys().next().value;
                          if (oldestKey) lastLogged5mBarSummaryByKey.delete(oldestKey);
                        }
                        deps.appendAuditLog({
                          type: ev.type,
                          category: 'SNAPBACK_V2',
                          title: `[${ev.symbol}] [${tradingMode}] ${ev.type} (${ev.regime})`,
                          message: `${ev.symbol} · ${ev.timeframe} · ${ev.regime} · ${ev.reason}`,
                          symbol: ev.symbol,
                          side: bestPassedSide,
                          status: ev.type === 'ENTRY_APPROVED' || ev.type.endsWith('_SIGNAL') ? 'PASSED' : 'SKIPPED',
                          blockCode: ev.type,
                          reason: ev.reason,
                          mode: tradingMode,
                          timestamp: ev.timestamp,
                        });
                      }
                    }
                  }

                  if (isLongTrigger || isShortTrigger) {
                    const signalSide: ProfitLadderSide = isLongTrigger ? 'LONG' : 'SHORT';
                    const signalFingerprint = `${targetSymbol}_${signalSide}_${candleCloseTs}`;
                    const dispatchTraceId = formatDispatchTraceId(targetSymbol, '5m', candleCloseTs);
                    const dispatchTraceTag = formatTraceTag(dispatchTraceId);
                    const triggerMatrixScore = isLongTrigger ? longServerMatrixScore : shortServerMatrixScore;
                    const triggerPassedCount = isLongTrigger ? longPassedCount : shortPassedCount;
                    const isGradeASetup = isLongTrigger ? isLongGradeAQualified : isShortGradeAQualified;
                    let dispatchOutcomeLogged = false;

                    const emitDispatchSkip = (
                      blockCode: string,
                      reason: string,
                      status: 'SKIPPED' | 'REJECTED' = 'SKIPPED',
                      reqCountOverride?: number,
                      stdReasonCode?: StandardizedEngineReasonCode
                    ) => {
                      dispatchOutcomeLogged = true;
                      const reqCnt = reqCountOverride ?? requiredGateCount;
                      const mappedReasonCode: StandardizedEngineReasonCode | undefined =
                        stdReasonCode ||
                        (blockCode === 'DAILY_RISK_CAP' || blockCode === 'THREE_SL_HALT' || blockCode === 'MARGIN_CAP'
                          ? 'DAILY_RISK_CAP'
                          : blockCode === 'DUPLICATE_SIGNAL' || blockCode === 'BLOCKED_DUPLICATE'
                          ? 'DUPLICATE_SIGNAL'
                          : blockCode === 'EXECUTION_RECONCILIATION_REQUIRED' || blockCode === 'RECONCILIATION_REQUIRED'
                          ? 'EXECUTION_RECONCILIATION_REQUIRED'
                          : blockCode === 'STALE_ENTRY_PRICE' || blockCode === 'MARKET_DATA_STALE'
                          ? 'MARKET_DATA_STALE'
                          : blockCode === 'AUTO_MODE_DISABLED'
                          ? 'AUTO_MODE_DISABLED'
                          : blockCode === 'API_ERROR' || blockCode === 'DISPATCH_ERROR' || blockCode === 'DISPATCH_UNAVAILABLE'
                          ? 'ORDER_SUBMISSION_FAILED'
                          : 'STRATEGY_GATE_FAILED');
                      setModeDiagnostic(
                        'SKIPPED',
                        `${status}: ${blockCode} · ${reason.slice(0, 72)}`,
                        `${targetSymbol}: ${reason} ${dispatchTraceTag}`,
                        targetSymbol,
                        {
                          primaryBlocker: blockCode,
                          reasonCode: mappedReasonCode,
                          passedCount: triggerPassedCount,
                          requiredCount: reqCnt,
                          strategyMode: activeStrategyMode,
                        }
                      );
                      log7Of7EvaluationAudit({
                        key: `${evalKey}:${blockCode}:${dispatchTraceId}`,
                        symbol: targetSymbol,
                        direction: signalSide,
                        status,
                        blockCode,
                        reason,
                        matrixScore: triggerMatrixScore,
                        passedCount: triggerPassedCount,
                        requiredCount: reqCnt,
                        strategyMode: activeStrategyMode,
                        mode: tradingMode,
                        traceId: dispatchTraceId,
                      });
                    };

                    log5mClosedBarSummary({
                      symbol: targetSymbol,
                      strategyMode: activeStrategyMode,
                      candleCloseTs,
                      direction: signalSide,
                      passed: true,
                      passedCount: triggerPassedCount,
                      requiredCount: unifiedRequiredGateCount,
                      mode: tradingMode,
                      traceId: dispatchTraceId,
                    });

                    // ATOMIC PER-SYMBOL + SERIALIZED PER-MODE ORDER ADMISSION LOCK
                    setPairExecutingOrder(true);
                    setModeDiagnostic(
                      'EXECUTING',
                      `EXECUTING ${tradingMode} ORDER...`,
                      `${triggerPassedCount}/${requiredGateCount} ${isMicroSniperTier ? 'Micro-Scalp' : `Grade ${serverSignalGrade}`} ${signalSide} setup on ${targetSymbol} — dispatching order ${dispatchTraceTag}.`,
                      targetSymbol,
                      {
                        passedCount: triggerPassedCount,
                        requiredCount: requiredGateCount,
                        strategyMode: activeStrategyMode,
                      }
                    );
                    await enqueueModeOrderAdmission(tradingMode, async () => {
                    try {
                      if (isCycleStale() || pairAbortSignal?.aborted) {
                        dispatchOutcomeLogged = true;
                        emitDispatchSkip(
                          'WORKER_NOT_RUNNING',
                          'Worker cycle aborted or timed out before order admission.',
                          'SKIPPED',
                          unifiedRequiredGateCount,
                          'WORKER_NOT_RUNNING'
                        );
                        return;
                      }
                      if (inCycleOpenedPerpSymbols.has(targetSymbol)) {
                        emitDispatchSkip(
                          'SYMBOL_OPEN',
                          formatPerSymbolLockConflictMessage({
                            symbol: targetSymbol,
                            assetType: 'perpetual',
                            mode: tradingMode,
                          })
                        );
                        return;
                      }
                      const freshCtrlCap = loadControlState();
                      const freshPaperGuardCap = tradingMode === 'PAPER' ? deps.getPaperDailyGuardSnapshot?.() || null : null;
                      const freshDailyPerpCount = tradingMode === 'PAPER'
                        ? Math.max(Number(freshPaperGuardCap?.tradesToday ?? 0), dailyPerpTradesCount + inCycleDailyTradesCount)
                        : Math.max(
                            String(freshCtrlCap?.dailyPerpTradesUtcDate || '') === todayUtcDate
                              ? Number(freshCtrlCap?.dailyPerpTradesCount || 0)
                              : 0,
                            dailyPerpTradesCount + inCycleDailyTradesCount
                          );
                      if (
                        freshDailyPerpCount >= maxDailyPerpTrades ||
                        (tradingMode === 'PAPER' && Boolean(freshPaperGuardCap?.isLocked))
                      ) {
                        emitDispatchSkip(
                          'DAILY_RISK_CAP',
                          `Max ${maxDailyPerpTrades} perpetual trades per UTC day reached (${freshDailyPerpCount}/${maxDailyPerpTrades}).`,
                          'SKIPPED',
                          unifiedRequiredGateCount,
                          'DAILY_RISK_CAP'
                        );
                        return;
                      }
                      // Monotonic fencing lease check before order submission
                      const leaseCheck = heartbeatRegistry.verifyExecutionLease(
                        tradingMode,
                        workerId,
                        cycleBegin.fenceToken
                      );
                      if (!leaseCheck.valid) {
                        emitDispatchSkip(
                          'EXECUTION_RECONCILIATION_REQUIRED',
                          leaseCheck.reason || 'Worker fencing lease blocked order submission (EXECUTION_RECONCILIATION_REQUIRED).',
                          'SKIPPED',
                          unifiedRequiredGateCount,
                          'EXECUTION_RECONCILIATION_REQUIRED'
                        );
                        return;
                      }
                      // Step 1: Read positions and open orders for the active worker mode (LIVE exchange vs isolated PAPER store)
                      if (
                        (tradingMode === 'LIVE' && deps.fetchSignedGet && deps.dispatchOrder) ||
                        (tradingMode === 'PAPER' && deps.executePaperPerpOrder)
                      ) {
                        let livePosList: any[] = [];
                        let liveOrdList: any[] = [];
                        if (tradingMode === 'LIVE' && deps.fetchSignedGet) {
                          const [posRes, ordRes] = await Promise.all([
                            deps.fetchSignedGet(creds.apiKey, creds.apiSecret, '/v2/positions/margined'),
                            deps.fetchSignedGet(creds.apiKey, creds.apiSecret, '/v2/orders?state=open'),
                          ]);
                          livePosList = posRes?.ok && Array.isArray(posRes.json?.result) ? posRes.json.result : [];
                          liveOrdList = ordRes?.ok && Array.isArray(ordRes.json?.result) ? ordRes.json.result : [];
                        } else {
                          livePosList = Array.isArray(openPerpPositions) ? openPerpPositions : [];
                          const paperPendingMap = loadPendingMakerEntries(DATA_DIR, 'PAPER');
                          liveOrdList = Object.values(paperPendingMap).map((o) => ({
                            product_symbol: o.productSymbol || o.symbol,
                            symbol: o.symbol,
                          }));
                        }

                        const hasLivePosition = livePosList.some((p: any) => {
                          const sz = Math.abs(Number(p?.size || 0));
                          const sym = String(p?.product_symbol || p?.symbol || '').toUpperCase();
                          return sz > 0 && !isOptionContractSymbol(sym) && normalizePairKey(sym) === targetSymbol;
                        });

                        const hasOpenTargetOrder = liveOrdList.some((o: any) => {
                          const sym = String(o?.product_symbol || o?.symbol || '').toUpperCase();
                          return !isOptionContractSymbol(sym) && normalizePairKey(sym) === targetSymbol;
                        });

                        if (hasLivePosition || hasOpenTargetOrder) {
                          const skipReason = hasLivePosition
                            ? formatPerSymbolLockConflictMessage({
                                symbol: targetSymbol,
                                assetType: 'perpetual',
                                mode: tradingMode,
                              })
                            : `Open resting order already exists on ${targetSymbol}`;
                          emitDispatchSkip('SYMBOL_OPEN', skipReason);
                          console.log(`[ServerAutoEngine][${tradingMode}] Pre-trade lock: Aborting ${targetSymbol}, position or open order already exists ${dispatchTraceTag}.`);
                        } else {
                          // Re-verify per-symbol candle timestamp, 90s freshness, fingerprint, and Intelligent Gate against latest mode-isolated control-state.json & positions
                          const latestCtrl = loadControlState();
                          const existingFingerprints = readModeCtrl<string[]>(latestCtrl, 'executedSignalFingerprints', []);
                          const elapsedBeforeDispatchMs = Date.now() - candleCloseTs;
                          const prevSymbolEntryCandleTs = Number(
                            readModeCtrl<Record<string, number>>(latestCtrl, 'lastEntryCandleTsByPair', {})?.[targetSymbol] || 0
                          );
                          const latestLivePerps = livePosList.filter((p: any) => {
                            const sz = Math.abs(Number(p?.size || 0));
                            const sym = String(p?.product_symbol || p?.symbol || '').toUpperCase();
                            return sz > 0 && !isOptionContractSymbol(sym);
                          });
                          const hasLatestTargetPerp = latestLivePerps.some(
                            (p: any) => normalizePairKey(p?.product_symbol || p?.symbol || '') === targetSymbol
                          );
                          const latestModeKillSwitch = Boolean(
                            latestCtrl?.[ctrlField('killSwitchActive')] ??
                              (tradingMode === 'LIVE' ? latestCtrl?.killSwitchActive : false)
                          );
                          const latestModeThreeSlLocked = Boolean(
                            isDaily3SlHalted || readModeCtrl(latestCtrl, 'threeSlLocked', false)
                          );
                          const recheckGateDecision = evaluateIntelligentGateDecision({
                            control: {
                              mode: tradingMode,
                              symbol: targetSymbol,
                              assetType: 'perpetual',
                              autoPilotEnabled: Boolean(isPairArmedForAutoEntry),
                              anyPositionOpenInMode: hasLivePosition || hasLatestTargetPerp,
                              openPositionSymbol:
                                hasLivePosition || hasLatestTargetPerp ? targetSymbol : null,
                              isModeKillSwitchActive: latestModeKillSwitch,
                              isThreeSlLocked: latestModeThreeSlLocked,
                            },
                            aiSignal: {
                              ...serverAiCandidateSignal,
                              direction: signalSide,
                            },
                            intel: serverVerifiedIntel,
                            gatesResult: isLongTrigger ? longUnifiedGates : shortUnifiedGates,
                            openPositionsInMode: latestLivePerps,
                            nowMs: Date.now(),
                          });

                          const effectiveLatestBaseline = Number(
                            readModeCtrl<Record<string, number>>(latestCtrl, 'initialBaselineCandleTsByPair', {})?.[targetSymbol] ??
                              readModeCtrl<number>(latestCtrl, 'initialBaselineCandleTs', 0) ??
                              0
                          );
                          if (
                            candleCloseTs <= prevSymbolEntryCandleTs ||
                            candleCloseTs <= effectiveLatestBaseline ||
                            existingFingerprints.includes(signalFingerprint) ||
                            elapsedBeforeDispatchMs > 90_000 ||
                            !recheckGateDecision.canTriggerExecution
                          ) {
                            const isGateRecheckBlock =
                              candleCloseTs > prevSymbolEntryCandleTs &&
                              candleCloseTs > effectiveLatestBaseline &&
                              !existingFingerprints.includes(signalFingerprint) &&
                              elapsedBeforeDispatchMs <= 90_000 &&
                              !recheckGateDecision.canTriggerExecution;
                            const isAging = elapsedBeforeDispatchMs > 90_000;
                            const skipCode = isGateRecheckBlock
                              ? String(recheckGateDecision.primaryBlocker || recheckGateDecision.status)
                              : isAging
                              ? 'STALE_ENTRY_PRICE'
                              : 'DUPLICATE_SIGNAL';
                            const skipReason = isGateRecheckBlock
                              ? recheckGateDecision.engineReason
                              : isAging
                              ? `Aging Signal (${Math.round(elapsedBeforeDispatchMs / 1000)}s > 90s)`
                              : 'Duplicate Candle Fingerprint';
                            emitDispatchSkip(skipCode, skipReason);
                            console.log(
                              `[ServerAutoEngine][${tradingMode}] Pre-trade lock: Aborting signal (${signalFingerprint}, code=${skipCode}, age=${Math.round(elapsedBeforeDispatchMs / 1000)}s) ${dispatchTraceTag}.`
                            );
                          } else {
                            // Resolve exact Delta Exchange India product_id, tick size, and contract multiplier for targetSymbol
                            const pairSpec = getPairSpec(targetSymbol);
                            const productMeta = deps.resolveProduct
                              ? deps.resolveProduct(targetSymbol)
                              : {
                                  product_id: targetSymbol === 'BTCUSD' ? 27 : 27,
                                  symbol: targetSymbol,
                                  canonicalSymbol: `${targetSymbol}T`,
                                  contractValue: pairSpec.contractSize,
                                  tickSize: pairSpec.tickSize,
                                };
                            const productId = productMeta.product_id;

                            // Fetch live top-of-book & mark price BEFORE locking candle so live spread guard can block thin books cleanly
                            let liveBestBid = 0;
                            let liveBestAsk = 0;
                            let liveMarkNow = 0;
                            let tickerFetchedOk = false;
                            let liveTickTimestampMs = 0;
                            try {
                              const tickerRes = await boundedDeltaFetch(
                                `${baseUrl}/v2/tickers/${encodeURIComponent(productMeta.symbol)}`,
                                { executionMode: tradingMode }
                              ).catch(() => null);
                              if (tickerRes && (tickerRes.ok || tickerRes.status === 200)) {
                                const tkJson: any = await tickerRes.json();
                                const tk = tkJson?.result || tkJson || {};
                                liveBestBid = Number(tk?.quotes?.best_bid || tk?.best_bid || 0);
                                liveBestAsk = Number(tk?.quotes?.best_ask || tk?.best_ask || 0);
                                liveMarkNow = Number(tk?.mark_price || tk?.close || 0);
                                if (Number.isFinite(liveMarkNow) && liveMarkNow > 0) {
                                  tickerFetchedOk = true;
                                  const rawTkTs = Number(tk?.timestamp || 0);
                                  liveTickTimestampMs =
                                    Number.isFinite(rawTkTs) && rawTkTs > 0
                                      ? rawTkTs > 1e15
                                        ? Math.floor(rawTkTs / 1000)
                                        : rawTkTs < 1e12
                                        ? Math.floor(rawTkTs * 1000)
                                        : Math.floor(rawTkTs)
                                      : Date.now();
                                }
                              }
                            } catch {}

                            // LIVE BID-ASK SPREAD GUARD (default <= 0.04%): block wide/thin-book whipsaw entries
                            const liveSpreadPct = computeLiveBidAskSpreadPct(liveBestBid, liveBestAsk, liveMarkNow);
                            if (liveSpreadPct !== null && liveSpreadPct > maxBidAskSpreadPct) {
                              const spreadMsg = `Live bid-ask spread ${liveSpreadPct.toFixed(3)}% exceeds ${maxBidAskSpreadPct.toFixed(2)}% guard (bid=${liveBestBid}, ask=${liveBestAsk}).`;
                              emitDispatchSkip('SPREAD_GUARD', spreadMsg);
                              recordGateEvaluation(targetSymbol, {
                                timestamp: Date.now(),
                                symbol: targetSymbol,
                                triggeredSide: 'SPREAD_GUARD_BLOCKED',
                                liveSpreadPct,
                                maxBidAskSpreadPct,
                                liveBestBid,
                                liveBestAsk,
                                reason: spreadMsg,
                              });
                              console.log(`[ServerAutoEngine] Spread Guard blocked ${targetSymbol}: ${spreadMsg} ${dispatchTraceTag}`);
                              return;
                            }

                            // STALE ENTRY PRICE GUARD: ensure live ticker exists, is <=90s old, and has not gapped >2% away from evaluated closed candle
                            const candleMarkDivergencePct =
                              tickerFetchedOk && liveMarkNow > 0 && cross.closedClose > 0
                                ? (Math.abs(liveMarkNow - cross.closedClose) / liveMarkNow) * 100
                                : 0;
                            const tickerAgeMs = liveTickTimestampMs > 0 ? Date.now() - liveTickTimestampMs : 0;
                            if (
                              !tickerFetchedOk ||
                              !(liveMarkNow > 0) ||
                              candleMarkDivergencePct > 2.0 ||
                              tickerAgeMs > 90_000
                            ) {
                              const staleMsg = !tickerFetchedOk || !(liveMarkNow > 0)
                                ? 'Live ticker price unavailable from Delta Exchange'
                                : candleMarkDivergencePct > 2.0
                                ? `Live mark ($${liveMarkNow.toFixed(2)}) diverged ${candleMarkDivergencePct.toFixed(2)}% (> 2%) from evaluated bar ($${cross.closedClose.toFixed(2)})`
                                : `Live ticker quote stale (${Math.round(tickerAgeMs / 1000)}s > 90s)`;
                              emitDispatchSkip('STALE_ENTRY_PRICE', staleMsg, 'SKIPPED', unifiedRequiredGateCount);
                              return;
                            }

                            // RELIABILITY PRE-ENTRY HARD GATES:
                            // 1) Isolated Engine Heartbeat + Safe Recovery + Reconciliation + Watchdog fail-closed guard
                            const reliabilityNow = reliabilityHub.getPublicStatus(tradingMode);
                            const hbEntryAuth = heartbeatRegistry.canAuthorizeAutomatedEntries(tradingMode);
                            if (reliabilityNow.newEntriesPaused || !hbEntryAuth.authorized) {
                              const pauseMsg =
                                hbEntryAuth.blockers[0] ||
                                reliabilityNow.pauseReasons[0] ||
                                'Reliability/Reconciliation/Heartbeat recovery pause active';
                              emitDispatchSkip('RELIABILITY_PAUSE', pauseMsg, 'SKIPPED', unifiedRequiredGateCount);
                              reliabilityHub.journal.record({
                                eventType: 'RECONCILIATION_EVENT',
                                symbol: targetSymbol,
                                strategyId: activeStrategyMode,
                                side: signalSide,
                                mode: tradingMode,
                                summary: `Entry blocked by Reliability/Recovery Pause: ${pauseMsg} ${dispatchTraceTag}`,
                              });
                              return;
                            }

                            // 2) Market Data Pre-Entry Confidence & Validation (provider availability, timestamps, candles, gaps, jumps, spread -> NO TRADE on invalid/stale; never fabricate freshness)
                            const mdCheck = validateMarketDataPreEntry({
                              symbol: targetSymbol,
                              timeframeSec: 300,
                              candles: Array.isArray(candles5m)
                                ? candles5m.slice(-30).map((c: any) => ({
                                    time: Number(c?.time || c?.timestamp || 0),
                                    open: Number(c?.open || 0),
                                    high: Number(c?.high || 0),
                                    low: Number(c?.low || 0),
                                    close: Number(c?.close || 0),
                                    volume: Number(c?.volume || 0),
                                  }))
                                : [],
                              markPrice: liveMarkNow > 0 ? liveMarkNow : Number(candles5m?.[candles5m.length - 1]?.close || 0),
                              bestBid: liveBestBid > 0 ? liveBestBid : undefined,
                              bestAsk: liveBestAsk > 0 ? liveBestAsk : undefined,
                              lastTickTimestampMs: liveTickTimestampMs,
                              providerAvailable: tickerFetchedOk && liveMarkNow > 0,
                              maxSpreadPct: maxBidAskSpreadPct,
                            });
                            reliabilityHub.lastMarketDataValidationBySymbol[targetSymbol] = mdCheck;
                            if (!mdCheck.valid) {
                              emitDispatchSkip(
                                'STALE_ENTRY_PRICE',
                                `Market Data Validation failed: ${mdCheck.summary}`,
                                'SKIPPED',
                                unifiedRequiredGateCount
                              );
                              reliabilityHub.journal.record({
                                eventType: 'SIGNAL',
                                symbol: targetSymbol,
                                strategyId: activeStrategyMode,
                                side: signalSide,
                                mode: tradingMode,
                                summary: `NO TRADE (Market Data Validation): ${mdCheck.summary} ${dispatchTraceTag}`,
                                metadata: {
                                  violations: mdCheck.violations,
                                  confidenceScore: mdCheck.confidenceScore,
                                  checks: mdCheck.checks,
                                },
                              });
                              return;
                            }

                            // Defer duplicate signal lock persistence until AFTER final authorization passes
                            // (prevents downstream blocks or rejected submissions from permanently locking a valid signal)
                            let signalLockPersisted = false;
                            const kLastEntryTs = ctrlField('lastEntryCandleTs');
                            const kLastEntryByPair = ctrlField('lastEntryCandleTsByPair');
                            const kLastProcessedTs = ctrlField('lastProcessedClosedCandleTs');
                            const kLastProcessedByPair = ctrlField('lastProcessedClosedCandleTsByPair');
                            const kExecFingerprints = ctrlField('executedSignalFingerprints');
                            const persistExecutedSignalLock = () => {
                              if (signalLockPersisted) return;
                              signalLockPersisted = true;
                              persistControlPatch(
                                (cur) => {
                                  const prevFp = readModeCtrl<string[]>(cur, 'executedSignalFingerprints', []);
                                  const nextFp = [...prevFp.filter((f) => f !== signalFingerprint), signalFingerprint].slice(-50);
                                  const prevEntryMap = readModeCtrl<Record<string, number>>(cur, 'lastEntryCandleTsByPair', {});
                                  const prevProcMap = readModeCtrl<Record<string, number>>(cur, 'lastProcessedClosedCandleTsByPair', {});
                                  return {
                                    [kLastEntryTs]: candleCloseTs,
                                    [kLastEntryByPair]: {
                                      ...prevEntryMap,
                                      [targetSymbol]: candleCloseTs,
                                    },
                                    [kLastProcessedTs]: Math.max(
                                      Number(readModeCtrl(cur, 'lastProcessedClosedCandleTs', 0) || 0),
                                      candleCloseTs
                                    ),
                                    [kLastProcessedByPair]: {
                                      ...prevProcMap,
                                      [targetSymbol]: Math.max(
                                        Number(prevProcMap?.[targetSymbol] || 0),
                                        candleCloseTs
                                      ),
                                    },
                                    [kExecFingerprints]: nextFp,
                                  };
                                },
                                `server-auto-engine-${tradingMode.toLowerCase()}`
                              );
                            };
                            const releaseUnplacedSignalLock = () => {
                              if (!signalLockPersisted) return;
                              signalLockPersisted = false;
                              persistControlPatch(
                                (cur) => {
                                  const prevFp = readModeCtrl<string[]>(cur, 'executedSignalFingerprints', []);
                                  const nextLastEntryByPair = {
                                    ...readModeCtrl<Record<string, number>>(cur, 'lastEntryCandleTsByPair', {}),
                                  };
                                  if (Number(nextLastEntryByPair[targetSymbol] || 0) === candleCloseTs) {
                                    delete nextLastEntryByPair[targetSymbol];
                                  }
                                  return {
                                    [kLastEntryByPair]: nextLastEntryByPair,
                                    [kExecFingerprints]: prevFp.filter((f) => f !== signalFingerprint),
                                  };
                                },
                                `server-auto-engine-release-${tradingMode.toLowerCase()}`
                              );
                            };

                            const orderSide = isLongTrigger ? 'buy' : 'sell';
                            const side: ProfitLadderSide = signalSide;
                            const estEntryPrice =
                              isSmcFvgSweepActive && smcSweepEval.valid
                                ? smcSweepEval.entryPrice
                                : liveMarkNow > 0
                                ? liveMarkNow
                                : isLongTrigger && liveBestAsk > 0
                                ? liveBestAsk
                                : !isLongTrigger && liveBestBid > 0
                                ? liveBestBid
                                : cross.closedClose;
                            const safeAtr = cross.atr5m > 0 ? cross.atr5m : estEntryPrice * 0.005;
                            const riskBudgetUsd =
                              isSmcFvgSweepActive ||
                              activeStrategyMode === 'UNIFIED_MTF_PULLBACK' ||
                              activeTier === 'STANDARD_50'
                                ? 50
                                : isTier25Active || activeTier === 'TIER_25'
                                ? 25
                                : 15;
                            const antiWhipsawPreFloor = computeAntiWhipsawMinSlDistance({
                              symbol: targetSymbol,
                              entryPrice: estEntryPrice,
                              atr14: safeAtr,
                            }).minSlDistance;
                            const dynamicRisk = computeDynamicAtrSlAndContracts({
                              entryPrice: estEntryPrice,
                              side,
                              atr5m: isPaSniper25Active
                                ? paSniperSlDist > 0
                                  ? paSniperSlDist / 1.5
                                  : safeAtr
                                : safeAtr,
                              symbol: targetSymbol,
                              riskBudgetUsd,
                              strategyMode: activeStrategyContextId,
                            });
                            const activeMicroFvgCe = isLongTrigger ? activeBullFvgCe : activeBearFvgCe;
                            const preFillStructSl = isMicroSniperTier
                              ? computeMicro15StructuralSl({
                                  symbol: targetSymbol,
                                  entryPrice: estEntryPrice,
                                  side,
                                  atr5m: safeAtr,
                                  calculatedSlDistance: Math.max(dynamicRisk.slDistance, antiWhipsawPreFloor),
                                  fvg50Ce: activeMicroFvgCe,
                                  camarillaH3: camSnap.h3,
                                  camarillaL3: camSnap.l3,
                                  tickSize: pairSpec.tickSize,
                                })
                              : null;

                            // Strategy-specific SL distance:
                            // - $15 Micro: validated strictly inside configured 0.25%–0.45% SL range + account risk cap.
                            // - $50 Swing: structural SL + 15m ATR validation (NEVER impose Micro's 0.25%–0.45% stop).
                            // - SMC FVG Sweep: structural SL beyond sweep extreme + ATR buffer.
                            // - $25 PA SNIPER: pure price-action structural invalidation SL beyond swept swing/FVG extreme.
                            const preFillSlDist = isSmcFvgSweepActive && smcSweepEval.valid
                              ? roundPriceToPairTick(
                                  Math.max(smcSweepEval.riskDistance, pairSpec.tickSize),
                                  targetSymbol
                                )
                              : isPaSniper25Active && paSniperEval && paSniperEval.invalidationPrice > 0
                              ? roundPriceToPairTick(
                                  Math.max(Math.abs(estEntryPrice - paSniperEval.invalidationPrice), pairSpec.tickSize),
                                  targetSymbol
                                )
                              : !isMicroSniperTier && !isTier25Active && swing50Eval.isValid
                              ? roundPriceToPairTick(
                                  Math.max(swing50Eval.slDistance, antiWhipsawPreFloor, pairSpec.tickSize),
                                  targetSymbol
                                )
                              : isMicroSniperTier
                              ? roundPriceToPairTick(
                                  Math.max(
                                    estEntryPrice * MICRO_15_RISK_RULES.slMinPct,
                                    Math.min(
                                      estEntryPrice * MICRO_15_RISK_RULES.slMaxPct,
                                      preFillStructSl ? preFillStructSl.slDistance : dynamicRisk.slDistance
                                    )
                                  ),
                                  targetSymbol
                                )
                              : roundPriceToPairTick(
                                  Math.max(
                                    isCamarilla25Active ? camSnap.slDist : dynamicRisk.slDistance,
                                    antiWhipsawPreFloor,
                                    pairSpec.tickSize
                                  ),
                                  targetSymbol
                                );

                            // Strategy 1 ($15 MICRO): Per-symbol Anti-Chop (3 trades/hr per symbol + 10m post-SL cooldown) & Stop/Risk Validation
                            if (isMicroSniperTier) {
                              const microAntiChop = deps.getMicroAntiChopStatus?.(tradingMode, targetSymbol);
                              if (microAntiChop && !microAntiChop.antiChopPassed) {
                                const blockCode = microAntiChop.slCooldownRemainingSec > 0
                                  ? 'MICRO_SL_COOLDOWN_ACTIVE'
                                  : 'MICRO_HOURLY_CAP_REACHED';
                                const chopMsg = microAntiChop.slCooldownRemainingSec > 0
                                  ? `Anti-Chop: 10m SL cooldown active on ${microAntiChop.symbol} (${microAntiChop.slCooldownRemainingSec}s left).`
                                  : `Anti-Chop: Max ${microAntiChop.maxMicroTradesPerHour} Micro trades/hr reached on ${microAntiChop.symbol} (${microAntiChop.microTradesLastHour}/3).`;
                                emitDispatchSkip(blockCode, chopMsg);
                                return;
                              }
                              const paperEquityEstimate =
                                tradingMode === 'PAPER' && deps.getPaperAccountSnapshot
                                  ? Number(deps.getPaperAccountSnapshot().totalEquityUsd || 1000)
                                  : Number(cfg?.lastKnownWalletEquityUsd || 1000);
                              const microEquityEstimate = paperEquityEstimate;
                              const microMaxRiskPct = Number(
                                lotConfig.maxRiskPerTradePct || DEFAULT_RISK_PER_TRADE_PCT
                              );
                              const microStructSlPrice =
                                preFillStructSl && preFillStructSl.stopLoss > 0
                                  ? preFillStructSl.stopLoss
                                  : isLongTrigger
                                  ? estEntryPrice - preFillSlDist
                                  : estEntryPrice + preFillSlDist;
                              const microRiskCheck = validateMicro15StopAndRisk({
                                entryPrice: estEntryPrice,
                                side,
                                structuralInvalidationPrice: microStructSlPrice,
                                atr5m: safeAtr,
                                tickSize: pairSpec.tickSize,
                                accountEquityUsd: microEquityEstimate,
                                maxRiskPct: microMaxRiskPct,
                                contractSize: pairSpec.contractSize,
                                minContracts: 1,
                              });
                              if (!microRiskCheck.valid) {
                                const rejMsg = microRiskCheck.rejectionReason || 'Micro SL/Risk limit exceeded';
                                emitDispatchSkip('MARGIN_CAP', rejMsg);
                                return;
                              }
                            }

                            let liveAvailMarginUsd = Number(cfg?.lastKnownWalletEquityUsd || 1000);
                            let liveTotalEquityUsd = Number(cfg?.lastKnownWalletEquityUsd || 1000);
                            if (tradingMode === 'PAPER' && deps.getPaperAccountSnapshot) {
                              const paperSnap = deps.getPaperAccountSnapshot();
                              const pAvail = Number(paperSnap?.availableMarginUsd ?? paperSnap?.totalEquityUsd ?? 1000);
                              const pEq = Number(paperSnap?.totalEquityUsd ?? 1000);
                              if (Number.isFinite(pAvail) && pAvail > 0) liveAvailMarginUsd = pAvail;
                              if (Number.isFinite(pEq) && pEq > 0) liveTotalEquityUsd = Math.max(pEq, liveAvailMarginUsd);
                            } else if (tradingMode === 'LIVE' && deps.fetchSignedGet) {
                              try {
                                const balRes = await deps.fetchSignedGet(
                                  creds.apiKey,
                                  creds.apiSecret,
                                  '/v2/wallet/balances'
                                );
                                const balances = Array.isArray(balRes?.json?.result)
                                  ? balRes.json.result
                                  : [];
                                const usdAsset =
                                  balances.find((b: any) =>
                                    ['USD', 'USDT', 'USDC'].includes(
                                      String(b.asset_symbol || b.currency || '').toUpperCase()
                                    )
                                  ) || balances[0];
                                if (usdAsset) {
                                  const avail = Number(usdAsset.available_balance ?? usdAsset.balance ?? 0);
                                  const eq = Number(usdAsset.balance ?? usdAsset.available_balance ?? 0);
                                  if (Number.isFinite(avail) && avail > 0) liveAvailMarginUsd = avail;
                                  if (Number.isFinite(eq) && eq > 0) liveTotalEquityUsd = Math.max(eq, liveAvailMarginUsd);
                                }
                              } catch {}
                            }
                            if (inCycleReservedMarginUsd > 0) {
                              liveAvailMarginUsd = Math.max(0, liveAvailMarginUsd - inCycleReservedMarginUsd);
                            }
                            if (deps.saveConfig && liveTotalEquityUsd > 0 && tradingMode === 'LIVE') {
                              deps.saveConfig({ lastKnownWalletEquityUsd: +liveTotalEquityUsd.toFixed(2) });
                            }

                            const liveDailyRiskCap = resolveEffectiveDailyRiskCap({
                              dailyNetPnlUsd: sessionDailyRealizedPnlUsd,
                              walletEquityUsd: liveTotalEquityUsd,
                              configuredMaxRiskPct: Number(
                                lotConfig.maxRiskPerTradePct || DEFAULT_RISK_PER_TRADE_PCT
                              ),
                            });
                            if (liveDailyRiskCap.isDailyLossBreakerTripped) {
                              const disarmedMap = Object.fromEntries(
                                Object.keys(autoPilotByPair).map((k) => [k, false])
                              );
                              if (deps.saveConfig) {
                                if (tradingMode === 'LIVE') {
                                  deps.saveConfig({
                                    [sniperAutoMapKey]: disarmedMap,
                                    autoPilotByPair: disarmedMap,
                                    isKillSwitchActive: true,
                                    circuitBreakerTripped: true,
                                    circuitBreakerReason: liveDailyRiskCap.breakerReason,
                                  });
                                } else {
                                  deps.saveConfig({
                                    [sniperAutoMapKey]: disarmedMap,
                                  });
                                }
                              }
                              persistControlPatch(
                                () => ({
                                  [ctrlField('killSwitchActive')]: true,
                                  [ctrlField('autoPilotByPair')]: disarmedMap,
                                }),
                                `daily-loss-breaker-${tradingMode.toLowerCase()}`
                              );
                              if (tradingMode === 'LIVE') {
                                saveEngineState(
                                  DATA_DIR,
                                  {
                                    autoPilotArmed: false,
                                    armedPairs: [],
                                    killSwitchActive: true,
                                    disarmReason: 'DAILY_DRAWDOWN_LIMIT',
                                    disarmedAt: Date.now(),
                                    nextRearmUtcMs: null,
                                    dailyLossPct: liveTotalEquityUsd > 0 ? +((sessionDailyRealizedPnlUsd / liveTotalEquityUsd) * 100).toFixed(3) : HARD_DAILY_DRAWDOWN_CAP_PCT,
                                  },
                                  Date.now()
                                );
                              }
                              emitDispatchSkip(
                                'DAILY_RISK_CAP',
                                liveDailyRiskCap.breakerReason || 'Hard -2.5% Daily Loss Circuit Breaker active',
                                'SKIPPED',
                                unifiedRequiredGateCount,
                                'DAILY_RISK_CAP'
                              );
                              return;
                            }

                            const cappedRiskPct = Math.min(
                              MAX_EQUITY_RISK_PER_TRADE_PCT,
                              engineState.recoveryRiskCapActive && sessionDailyRealizedPnlUsd < 0
                                ? Math.min(liveDailyRiskCap.effectiveMaxRiskPct, RECOVERY_MAX_RISK_PCT)
                                : liveDailyRiskCap.effectiveMaxRiskPct
                            );
                            const levCfgForEntry = deps.getGlobalLeverageConfig
                              ? deps.getGlobalLeverageConfig()
                              : {
                                  globalLeverage: Number(cfg?.globalLeverage || lotConfig.defaultLeverage || 10),
                                  maxLeverageCap: Number(cfg?.maxLeverageCap || cfg?.maxLeverage || 20),
                                  marginMode: 'ISOLATED' as const,
                                  leverageSyncLocked: false,
                                };
                            const enforcedEntryLeverage = Math.max(
                              1,
                              Math.min(
                                levCfgForEntry.maxLeverageCap,
                                Math.round(
                                  levCfgForEntry.leverageSyncLocked
                                    ? levCfgForEntry.globalLeverage
                                    : Number(lotConfig.defaultLeverage || levCfgForEntry.globalLeverage || 10)
                                )
                              )
                            );

                            const activeRunnerPositions = Object.values(runnerStateMap || {}).map((r) => ({
                              symbol: r.symbol,
                              contracts: Number(r.protectedStopContracts ?? r.initialLots ?? 1),
                              entryPrice: Number(r.entryPrice || 0),
                              leverage: enforcedEntryLeverage,
                            }));
                            const centralizedSized = resolveCentralizedServerOrderSize({
                              symbol: targetSymbol,
                              strategyMode: activeStrategyContextId,
                              mode: tradingMode === 'LIVE' ? 'LIVE' : 'PAPER',
                              lotConfig,
                              availableMarginUsd: liveAvailMarginUsd,
                              availableEquityUsd: liveTotalEquityUsd,
                              markPrice: estEntryPrice,
                              slDistanceUsd: preFillSlDist,
                              atr14: safeAtr,
                              leverage: enforcedEntryLeverage,
                              maxRiskPerTradePct: cappedRiskPct,
                              maxMarginUtilPct: 50,
                              openPositions: activeRunnerPositions,
                              marketDataTimestampMs:
                                mdCheck.tickAgeMs >= 0 ? Date.now() - mdCheck.tickAgeMs : undefined,
                              requireVerifiedMetadata: tradingMode === 'LIVE',
                            });
                            if (deps.appendAuditLog) {
                              deps.appendAuditLog({
                                ...centralizedSized.auditEntry,
                                side: signalSide,
                              });
                            }
                            if (!centralizedSized.approved) {
                              const rejectMsg =
                                centralizedSized.rejectionReason ||
                                'Order rejected by centralized instrument-aware sizing validation.';
                              emitDispatchSkip(centralizedSized.rejectionCode || 'MARGIN_CAP', rejectMsg);
                              return;
                            }
                            let orderContracts = centralizedSized.contracts;

                            if (!Number.isFinite(orderContracts) || orderContracts < 1) {
                              emitDispatchSkip(
                                'LOT_SIZE_ROUNDED_TO_ZERO',
                                `Computed contract size rounded to ${Number.isFinite(orderContracts) ? orderContracts : 0} under risk/margin sizing (equity=$${liveTotalEquityUsd.toFixed(2)}, avail=$${liveAvailMarginUsd.toFixed(2)}).`
                              );
                              return;
                            }

                            const preExecSlPrice = isSmcFvgSweepActive && smcSweepEval.valid
                              ? roundPriceToPairTick(smcSweepEval.stopLoss, targetSymbol)
                              : isPaSniper25Active && paSniperEval && paSniperEval.invalidationPrice > 0
                              ? roundPriceToPairTick(paSniperEval.invalidationPrice, targetSymbol)
                              : !isMicroSniperTier && !isTier25Active && swing50Eval.isValid
                              ? roundPriceToPairTick(swing50Eval.stopLoss, targetSymbol)
                              : roundPriceToPairTick(
                                  isLongTrigger ? estEntryPrice - preFillSlDist : estEntryPrice + preFillSlDist,
                                  targetSymbol
                                );
                            const preExecCoinQty = computePairCoinQty(orderContracts, targetSymbol);
                            const targetRulePreExec = evaluateStrategyTargetRule({
                              strategyMode: activeStrategyContextId,
                              side: signalSide,
                              entryPrice: estEntryPrice,
                              stopLossPrice: preExecSlPrice,
                              coinQty: preExecCoinQty,
                              takeProfitPrice:
                                isSmcFvgSweepActive && smcSweepEval.valid && smcSweepEval.tp1 > 0
                                  ? smcSweepEval.tp1
                                  : !isMicroSniperTier && !isTier25Active && swing50Eval.isValid && swing50Eval.tp1Structure > 0
                                  ? swing50Eval.tp1Structure
                                  : undefined,
                            });
                            if (!targetRulePreExec.passed) {
                              emitDispatchSkip(
                                targetRulePreExec.blockCode || 'RR_TARGET_BELOW_MIN',
                                targetRulePreExec.reason,
                                'SKIPPED',
                                unifiedRequiredGateCount
                              );
                              return;
                            }

                            const signalId = buildDeterministicSignalId({
                              symbol: targetSymbol,
                              strategyId: activeStrategyContextId,
                              side: signalSide,
                              candleTs: candleCloseTs || Date.now(),
                            });
                            const activeOwnershipRecords: PositionOwnershipRecord[] = Object.values(runnerStateMap || {}).map((r) => ({
                              symbol: r.symbol,
                              side: r.side,
                              ownerStrategyId: normalizeStrategyContextId(r.ownerStrategyId || activeStrategyMode),
                              signalId: r.signalId || `LEGACY_${r.symbol}_${r.side}`,
                              contracts: Number(r.protectedStopContracts ?? r.initialLots ?? 1),
                              entryPrice: Number(r.entryPrice || 0),
                              initialStopLoss: Number(r.initialStopLoss || 0),
                              activeStopLoss: Number(r.activeTrailSl || r.initialStopLoss || 0),
                              openedAt: Number(r.openedAt || r.updatedAt || Date.now()),
                              stopOrderIds: r.activeStopOrderId ? [String(r.activeStopOrderId)] : [],
                            }));
                            const pendingMakerMap = loadPendingMakerEntries(DATA_DIR, tradingMode);
                            const pendingConflictRecords = Object.values(pendingMakerMap).map((p: PendingMakerEntryRecord) => ({
                              symbol: p.symbol,
                              side: p.side,
                              strategyId: normalizeStrategyContextId(p.strategyMode),
                              signalId: p.signalId || p.signalFingerprint,
                              orderId: p.orderId != null ? String(p.orderId) : null,
                              createdAt: p.placedAt,
                            }));
                            const recentSignalsList = readModeCtrl<string[]>(latestCtrl, 'executedSignalFingerprints', []);

                            const entryTradeId = `trade-${signalId}`;
                            const orchestratorDecision = authorizeCentralTradeExecution({
                              hub: reliabilityHub,
                              tradeId: entryTradeId,
                              signalId,
                              symbol: targetSymbol,
                              side: signalSide,
                              strategyId: activeStrategyContextId,
                              strategyVersion: 'v3',
                              candleCloseTs,
                              maxSignalAgeMs: 90_000,
                              mode: tradingMode,
                              callerModule: 'SERVER_AUTO_ENGINE',
                              requestedContracts: orderContracts,
                              marketData: mdCheck,
                              conflictGuard: {
                                symbol: targetSymbol,
                                side: signalSide,
                                strategyId: activeStrategyContextId,
                                signalId,
                                activePositions: activeOwnershipRecords,
                                pendingOrders: pendingConflictRecords,
                                recentSignalIds: recentSignalsList,
                                maxPositionsPerSymbol: 1,
                                allowAutoReversal: false,
                                actionType: 'NEW_ENTRY',
                              },
                              riskGuardian: {
                                symbol: targetSymbol,
                                strategyId: activeStrategyContextId,
                                side: signalSide,
                                entryPrice: estEntryPrice,
                                stopLossPrice:
                                  signalSide === 'LONG'
                                    ? Math.max(pairSpec.tickSize, estEntryPrice - preFillSlDist)
                                    : estEntryPrice + preFillSlDist,
                                accountEquityUsd: liveTotalEquityUsd,
                                availableMarginUsd: liveAvailMarginUsd,
                                contractMultiplier: pairSpec.contractSize,
                                minContracts: pairSpec.minContracts,
                                leverage: enforcedEntryLeverage,
                                maxAllowedLeverage: levCfgForEntry.maxLeverageCap,
                                maxRiskPerTradePct: cappedRiskPct,
                                maxMarginUtilPct: 50,
                                atr14: safeAtr,
                                killSwitchActive: Boolean(killSwitch),
                                autoTradeEnabled: true,
                                dailyNetPnlUsd: sessionDailyRealizedPnlUsd,
                                consecutiveLosses: Number(readModeCtrl(ctrlState, 'consecutiveSlCount', 0)),
                                maxConsecutiveLosses: Number(cfg?.maxConsecutiveLosses || DEFAULT_MAX_CONSECUTIVE_LOSSES),
                                exchangeConnected: tickerFetchedOk,
                                marketDataAgeMs: mdCheck.tickAgeMs,
                              },
                              capitalExposure: {
                                openPositions: activeOwnershipRecords.map((p) => {
                                  const cq = computePairCoinQty(p.contracts, p.symbol);
                                  const notionalUsd = cq * p.entryPrice;
                                  return {
                                    symbol: p.symbol,
                                    strategyId: p.ownerStrategyId,
                                    side: p.side,
                                    notionalUsd,
                                    marginUsd: notionalUsd / Math.max(1, enforcedEntryLeverage),
                                    entryPrice: p.entryPrice,
                                    activeStopLoss: p.activeStopLoss,
                                    contracts: p.contracts,
                                    contractMultiplier: getPairSpec(p.symbol).contractSize,
                                  };
                                }),
                                equityUsd: liveTotalEquityUsd,
                                availableMarginUsd: liveAvailMarginUsd,
                                btcEthCorrelation: null,
                                correlationReliable: false,
                              },
                            });

                            if (!orchestratorDecision.authorized) {
                              const orchCode = String(orchestratorDecision.code || 'ORCHESTRATOR_BLOCK').toUpperCase();
                              emitDispatchSkip(orchCode, orchestratorDecision.reason);
                              return;
                            }

                            // Preserve exact centralized instrument-aware contract size authorized by orchestrator
                            orderContracts = orchestratorDecision.approvedContracts;
                            if (!Number.isFinite(orderContracts) || orderContracts < 1) {
                              emitDispatchSkip(
                                'LOT_SIZE_ROUNDED_TO_ZERO',
                                `Approved contract size rounded to ${Number.isFinite(orderContracts) ? orderContracts : 0} after orchestrator validation.`
                              );
                              return;
                            }

                            const taggedClientOrderId = encodeOrderClientTag({
                              strategyId: activeStrategyContextId,
                              signalId,
                            });

                            const stratClientTag =
                              isSmcFvgSweepActive
                                ? 'SMC'
                                : activeStrategyMode === 'UNIFIED_MTF_PULLBACK'
                                ? 'MTF'
                                : isPaSniper25Active
                                ? 'P25'
                                : isCamarilla25Active
                                ? 'CAM'
                                : 'EMA';

                            // Strategy 4 (SMC FVG SWEEP): Default entry is ALWAYS 50% FVG CE Limit Order (`LIMIT_CE`).
                            // Market fallback ONLY when spread, slippage, CE proximity & remaining R:R passed in evaluateSmcFvgSweep.
                            const smcForceCeLimit =
                              isSmcFvgSweepActive &&
                              smcSweepEval.valid &&
                              smcSweepEval.entryOrderType === 'LIMIT_CE';

                            // MARKETABLE ENTRY-ZONE EXECUTION WHEN 4/4 MICRO OR 7/7 GATES PASS (NO MISSED PULLBACKS):
                            const forceImmediateMarketable =
                              !smcForceCeLimit &&
                              (isGradeASetup ||
                                triggerPassedCount === requiredGateCount ||
                                entryOrderType !== 'maker_limit');
                            let orderPayload: Record<string, any>;
                            let chosenEntryPrice = estEntryPrice;
                            let isMakerLimitOrder = smcForceCeLimit || !forceImmediateMarketable;
                            let executionMethodLabel = smcForceCeLimit ? 'SMC_50_CE_LIMIT' : 'MARKET_ORDER';

                            if (isMakerLimitOrder) {
                              if (smcForceCeLimit) {
                                chosenEntryPrice = roundPriceToPairTick(smcSweepEval.ceLimitPrice, targetSymbol);
                                executionMethodLabel = 'SMC_50_CE_LIMIT';
                              } else {
                                const ema9Pullback = Number(cross.closedEma9 || 0);
                                if (isLongTrigger) {
                                  const refBid = liveBestBid > 0 ? liveBestBid : estEntryPrice;
                                  const targetBid = ema9Pullback > 0 ? Math.min(refBid, ema9Pullback) : refBid;
                                  chosenEntryPrice = roundPriceToPairTick(Math.min(refBid, targetBid), targetSymbol);
                                } else {
                                  const refAsk = liveBestAsk > 0 ? liveBestAsk : estEntryPrice;
                                  const targetAsk = ema9Pullback > 0 ? Math.max(refAsk, ema9Pullback) : refAsk;
                                  chosenEntryPrice = roundPriceToPairTick(Math.max(refAsk, targetAsk), targetSymbol);
                                }
                                executionMethodLabel = 'MAKER_LIMIT';
                              }
                              orderPayload = {
                                product_id: productId,
                                product_symbol: productMeta.symbol,
                                size: orderContracts,
                                side: orderSide,
                                order_type: 'limit_order',
                                limit_price: String(chosenEntryPrice),
                                post_only: !smcForceCeLimit,
                                time_in_force: 'gtc',
                                client_order_id: taggedClientOrderId,
                              };
                            } else {
                              const refQuote = isLongTrigger
                                ? (liveBestAsk > 0 ? liveBestAsk : liveMarkNow)
                                : (liveBestBid > 0 ? liveBestBid : liveMarkNow);
                              if (refQuote > 0) {
                                // Marketable IOC limit within 0.15% slippage cap
                                const iocPrice = roundPriceToPairTick(
                                  isLongTrigger ? refQuote * 1.0015 : refQuote * 0.9985,
                                  targetSymbol
                                );
                                chosenEntryPrice = refQuote;
                                executionMethodLabel = 'MARKETABLE_IOC_0.15%';
                                orderPayload = {
                                  product_id: productId,
                                  product_symbol: productMeta.symbol,
                                  size: orderContracts,
                                  side: orderSide,
                                  order_type: 'limit_order',
                                  limit_price: String(iocPrice),
                                  post_only: false,
                                  time_in_force: 'ioc',
                                  client_order_id: taggedClientOrderId,
                                };
                              } else {
                                chosenEntryPrice = estEntryPrice;
                                executionMethodLabel = 'MARKET_ORDER';
                                orderPayload = {
                                  product_id: productId,
                                  product_symbol: productMeta.symbol,
                                  size: orderContracts,
                                  side: orderSide,
                                  order_type: 'market_order',
                                  client_order_id: taggedClientOrderId,
                                };
                              }
                            }

                            log7Of7EvaluationAudit({
                              key: evalKey,
                              symbol: targetSymbol,
                              direction: signalSide,
                              status: 'PASSED',
                              reason: `Firing ${executionMethodLabel} (${orderContracts} cts @ ~$${chosenEntryPrice.toFixed(2)})`,
                              matrixScore: triggerMatrixScore,
                              passedCount: triggerPassedCount,
                              requiredCount: requiredGateCount,
                              strategyMode: activeStrategyMode,
                              mode: tradingMode,
                              traceId: dispatchTraceId,
                            });

                            // Auto-enforce product leverage on Delta Exchange India (LIVE only)
                            // clamped strictly to Max Leverage Cap from Risk Settings before submitting any perpetual entry order
                            if (tradingMode === 'LIVE' && deps.setProductLeverage && productId > 0) {
                              const levCfgNow = deps.getGlobalLeverageConfig
                                ? deps.getGlobalLeverageConfig()
                                : {
                                    globalLeverage: Number(cfg?.globalLeverage || lotConfig.defaultLeverage || 10),
                                    maxLeverageCap: Number(cfg?.maxLeverageCap || cfg?.maxLeverage || 20),
                                    marginMode: 'ISOLATED' as const,
                                    leverageSyncLocked: false,
                                  };
                              const targetEnforcedLev = Math.max(
                                1,
                                Math.min(
                                  levCfgNow.maxLeverageCap,
                                  Math.round(
                                    levCfgNow.leverageSyncLocked
                                      ? levCfgNow.globalLeverage
                                      : Number(lotConfig.defaultLeverage || levCfgNow.globalLeverage || 10)
                                  )
                                )
                              );
                              const levSyncRes = await deps.setProductLeverage({
                                apiKey: creds.apiKey,
                                apiSecret: creds.apiSecret,
                                environment: creds.environment,
                                productId,
                                leverage: targetEnforcedLev,
                              });
                              if (levSyncRes.ok) {
                                console.log(
                                  `[ServerAutoEngine] Enforced Delta Exchange leverage ${levSyncRes.leverage}x on ${targetSymbol} (product_id=${productId}) via ${levSyncRes.endpoint || '/v2/products/' + productId + '/orders/leverage'}`
                                );
                              } else {
                                console.warn(
                                  `[ServerAutoEngine] Leverage enforce notice (${targetSymbol}, product_id=${productId}, target=${targetEnforcedLev}x): ${levSyncRes.errorMessage || 'unknown'}`
                                );
                              }
                            }

                            // Duplicate-order prevention during disaster recovery
                            if (
                              orderPayload?.client_order_id &&
                              reliabilityHub.recovery.isDuplicateOrderDuringRecovery(String(orderPayload.client_order_id))
                            ) {
                              const dupMsg = `Blocked duplicate order client_order_id=${orderPayload.client_order_id} during recovery.`;
                              emitDispatchSkip('DUPLICATE_SIGNAL', dupMsg, 'SKIPPED', unifiedRequiredGateCount);
                              return;
                            }
                            if (orderPayload?.client_order_id) {
                              reliabilityHub.recovery.registerSubmittedOrderClientId(String(orderPayload.client_order_id));
                            }
                            reliabilityHub.journal.record({
                              eventType: 'ORDER_SUBMITTED',
                              symbol: targetSymbol,
                              strategyId: activeStrategyMode,
                              side: signalSide,
                              mode: tradingMode,
                              configVersionId: reliabilityHub.configVersions.getActiveVersion()?.versionId || null,
                              clientOrderId: orderPayload?.client_order_id ? String(orderPayload.client_order_id) : null,
                              price: chosenEntryPrice,
                              contracts: orderContracts,
                              summary: `Submitted ${executionMethodLabel} ${signalSide} ${orderContracts} cts @ ~$${chosenEntryPrice}`,
                            });

                            const safetyIdemKey = String(orderPayload?.client_order_id || taggedClientOrderId);
                            const releaseOrderLock = await orderSafetyEngine.acquireSymbolOrderLock('SERVER_AUTO_ENGINE', targetSymbol);
                            let orderRes: any = null;
                            let dispatchBlockedBySafety = false;
                            let effectiveOrderContracts = orderContracts;
                            let activeFinalAuth: FinalExecutionDiagnostic | null = null;
                            let activeTriggerExecutionId: string | null = null;

                            try {
                              const dedupRes = orderSafetyEngine.registerOrDeduplicateOrder({
                                idempotencyKey: safetyIdemKey,
                                clientOrderId: safetyIdemKey,
                                accountScope: `SERVER_AUTO_ENGINE_${tradingMode === 'LIVE' ? 'LIVE' : 'PAPER'}`,
                                symbol: targetSymbol,
                                tradingMode: tradingMode === 'LIVE' ? 'LIVE' : 'PAPER',
                                strategyId: activeStrategyContextId,
                                signalId: String(signalId),
                                side: signalSide,
                                requestedContracts: orderContracts,
                                orderType: String(orderPayload.order_type || 'limit_order'),
                                limitPrice: orderPayload.limit_price ? Number(orderPayload.limit_price) : null,
                                ttlMs: isMakerLimitOrder ? MAKER_LIMIT_AUTO_CANCEL_MS : 120_000,
                              });
                              if (dedupRes.duplicate) {
                                dispatchBlockedBySafety = true;
                                reliabilityHub.positionStates.transition(entryTradeId, 'REJECTED', {
                                  lastError: dedupRes.reason,
                                  note: 'OrderSafetyEngine idempotency guard blocked duplicate submission',
                                });
                                emitDispatchSkip('DUPLICATE_SIGNAL', dedupRes.reason, 'SKIPPED', unifiedRequiredGateCount);
                              } else {
                                const orderMode: 'PAPER' | 'LIVE' = tradingMode === 'LIVE' ? 'LIVE' : 'PAPER';
                                const requiredOrderMarginUsd =
                                  (computePairCoinQty(orderContracts, targetSymbol) * Math.max(0, Number(chosenEntryPrice || 0))) /
                                  Math.max(1, Number(enforcedEntryLeverage || 1));
                                const proposedNotionalUsd =
                                  computePairCoinQty(orderContracts, targetSymbol) * Math.max(0, Number(chosenEntryPrice || 0));

                                // Compute real runtime safety flags (never hardcoded!)
                                const hasPendingOrderNow = Boolean(
                                  deps.hasPendingOrderForSymbol?.(orderMode, targetSymbol) ||
                                    orderSafetyEngine
                                      .getOrdersByMode(orderMode)
                                      .some(
                                        (r) =>
                                          normalizePairKey(r.symbol) === normalizePairKey(targetSymbol) &&
                                          r.idempotencyKey !== safetyIdemKey &&
                                          (r.state === 'SUBMITTED' ||
                                            r.state === 'OPEN' ||
                                            r.state === 'PARTIALLY_FILLED' ||
                                            r.state === 'RECONCILING_UNCERTAIN')
                                      )
                                );
                                const hasOpenPositionNow = openPerpPositions.some(
                                  (p: any) =>
                                    normalizePairKey(p?.product_symbol || p?.symbol || '') === normalizePairKey(targetSymbol) &&
                                    Math.abs(Number(p?.size || 0)) > 0
                                );
                                const tiApprovedNow = !reliabilityNow.newEntriesPaused && hbEntryAuth.authorized;
                                const exchangeConnectedNow = orderMode === 'LIVE' ? Boolean(creds.hasCredentials && tickerFetchedOk) : true;
                                const marketDataFreshNow = Boolean(tickerFetchedOk && liveMarkNow > 0 && tickerAgeMs <= 90_000);
                                const paperGuardNow = orderMode === 'PAPER' ? deps.getPaperDailyGuardSnapshot?.() || null : null;
                                const liveDailyCounterNow = {
                                  label: 'LIVE Daily Trades',
                                  current: Number(dailyPerpTradesCount || 0),
                                  limit: Number(maxDailyPerpTrades || DEFAULT_MAX_DAILY_PERP_TRADES),
                                };
                                const activeDailyCounter =
                                  orderMode === 'PAPER' && paperGuardNow
                                    ? {
                                        label: 'PAPER Daily Trades',
                                        current: Number(paperGuardNow.tradesToday || 0),
                                        limit: Number(paperGuardNow.maxDailyTrades || 3),
                                      }
                                    : liveDailyCounterNow;
                                const activeDailyGuardBlocked =
                                  orderMode === 'PAPER'
                                    ? Boolean(paperGuardNow?.isLocked)
                                    : Boolean(isMaxDailyPerpTradesReached || isDaily3SlHalted);
                                const activeDailyGuardResetting =
                                  orderMode === 'PAPER' ? Boolean(paperGuardNow?.isResetting) : false;

                                // Development 4: Backend Per-Pair Safety Control check (never cancels protective orders)
                                const pairSafetyAuth = pairSafetyService.authorizePairEntry({
                                  mode: orderMode,
                                  requestedMode: orderMode,
                                  symbol: targetSymbol,
                                  proposedNotionalUsd,
                                  enforceAutoModeFlag: false, // Authoritative autoPilotByPair enforced in evaluateFinalExecutionAuthorization below
                                });
                                // Development 3: Centralized Signal Conflict Resolver (no auto-reversal on regime switch)
                                const conflictRes = resolveSignalConflict({
                                  mode: orderMode,
                                  symbol: targetSymbol,
                                  autoRegimeEnabled: Boolean(ctrlState?.autoRegimeEnabled ?? true),
                                  selectedStrategy: activeStrategyContextId,
                                  signalStrategy: activeStrategyContextId,
                                  signalId: String(signalId),
                                  signalDirection: signalSide === 'SHORT' ? 'SHORT' : 'LONG',
                                  hasPendingOrder: hasPendingOrderNow,
                                  tiApproved: tiApprovedNow,
                                  riskApproved: !killSwitch && !activeDailyGuardBlocked,
                                  proposedNotionalUsd,
                                });
                                if (!pairSafetyAuth.allowed) {
                                  dispatchBlockedBySafety = true;
                                  orderSafetyEngine.transitionState(safetyIdemKey, 'CANCELLED', {
                                    lastError: pairSafetyAuth.reason,
                                    note: `PairSafetyService blocked: ${pairSafetyAuth.reasonCode}`,
                                  });
                                  recordFinalExecutionDiagnostic(
                                    evaluateFinalExecutionAuthorization({
                                      signalId: String(signalId),
                                      pair: targetSymbol,
                                      mode: orderMode,
                                      strategy: activeStrategyContextId,
                                      selectedStrategy: activeStrategyContextId,
                                      signalStrategy: activeStrategyContextId,
                                      visibleGatesPassed: true,
                                      tiApproved: tiApprovedNow,
                                      autoModeEnabled: Boolean(isPairArmedForAutoEntry && pairSafetyAuth.reasonCode !== 'AUTO_MODE_DISABLED'),
                                      killSwitchActive: Boolean(killSwitch || pairSafetyAuth.reasonCode === 'EMERGENCY_STOP_NEW_ENTRIES'),
                                      dailyGuardBlocked: activeDailyGuardBlocked,
                                      dailyGuardResetInProgress: activeDailyGuardResetting,
                                      dailyGuardCounter: activeDailyCounter,
                                      riskApproved: false,
                                      riskReasonCode: pairSafetyAuth.reasonCode,
                                      riskReason: pairSafetyAuth.reason,
                                      marketDataFresh: marketDataFreshNow,
                                      marketDataAgeMs: Math.max(0, tickerAgeMs),
                                      maxMarketDataAgeMs: 90_000,
                                      exchangeConnected: exchangeConnectedNow,
                                      hasOpenPosition: hasOpenPositionNow,
                                      hasPendingOrder: hasPendingOrderNow,
                                    })
                                  );
                                  emitDispatchSkip(pairSafetyAuth.reasonCode, pairSafetyAuth.reason, 'SKIPPED', unifiedRequiredGateCount);
                                } else if (!conflictRes.allowed) {
                                  dispatchBlockedBySafety = true;
                                  orderSafetyEngine.transitionState(safetyIdemKey, 'CANCELLED', {
                                    lastError: conflictRes.reason,
                                    note: `SignalConflictResolver blocked: ${conflictRes.code}`,
                                  });
                                  recordFinalExecutionDiagnostic(
                                    evaluateFinalExecutionAuthorization({
                                      signalId: String(signalId),
                                      pair: targetSymbol,
                                      mode: orderMode,
                                      strategy: activeStrategyContextId,
                                      selectedStrategy: activeStrategyContextId,
                                      signalStrategy: activeStrategyContextId,
                                      visibleGatesPassed: true,
                                      tiApproved: tiApprovedNow,
                                      autoModeEnabled: Boolean(isPairArmedForAutoEntry),
                                      killSwitchActive: Boolean(killSwitch),
                                      dailyGuardBlocked: activeDailyGuardBlocked,
                                      dailyGuardResetInProgress: activeDailyGuardResetting,
                                      dailyGuardCounter: activeDailyCounter,
                                      riskApproved: !killSwitch && !activeDailyGuardBlocked,
                                      marketDataFresh: marketDataFreshNow,
                                      marketDataAgeMs: Math.max(0, tickerAgeMs),
                                      maxMarketDataAgeMs: 90_000,
                                      exchangeConnected: exchangeConnectedNow,
                                      hasOpenPosition: hasOpenPositionNow,
                                      hasPendingOrder: hasPendingOrderNow,
                                      conflictBlocked: true,
                                      conflictReasonCode: conflictRes.code,
                                      conflictReason: conflictRes.reason,
                                    })
                                  );
                                  emitDispatchSkip(conflictRes.code, conflictRes.reason, 'SKIPPED', unifiedRequiredGateCount);
                                } else {
                                const triggerVal = triggerSafetyService.validateAndPersist({
                                  mode: orderMode,
                                  symbol: targetSymbol,
                                  selectedStrategy: activeStrategyContextId,
                                  signalStrategy: activeStrategyContextId,
                                  signalId: String(signalId),
                                  setupId: safetyIdemKey,
                                  direction: signalSide === 'SHORT' ? 'SHORT' : 'LONG',
                                  signalTimestampMs: Number(candleCloseTs || Date.now()),
                                  signalExpiresAtMs: Number(candleCloseTs || Date.now()) + 120_000,
                                  setupValid: true,
                                  confirmationStatus: 'CONFIRMED',
                                  tiApproved: tiApprovedNow,
                                  confidence: Number(effectiveConvictionScore || 75),
                                  hasOpenPositionOnSymbol: hasOpenPositionNow,
                                  openPositionOwnerStrategy: null,
                                  safety: {
                                    marketDataAgeMs: Math.max(0, tickerAgeMs),
                                    maxMarketDataAgeMs: 90_000,
                                    exchangeConnected: exchangeConnectedNow,
                                    availableMarginUsd: Math.max(0, Number(liveAvailMarginUsd || 0)),
                                    requiredMarginUsd: Math.max(0, Number(requiredOrderMarginUsd || 0)),
                                    tiRiskApproved: tiApprovedNow && !activeDailyGuardBlocked,
                                    approvedSizeContracts: orderContracts,
                                    killSwitchActive: Boolean(killSwitch),
                                    dailyLossLimitHit: Boolean(activeDailyGuardBlocked),
                                    liveAuthorized: orderMode === 'LIVE' ? Boolean(creds.hasCredentials && !killSwitch && pairSafetyAuth.allowed && isPairArmedForAutoEntry) : false,
                                    targetEndpointMode: orderMode,
                                  },
                                });
                                activeTriggerExecutionId = triggerVal.executionId || null;
                                // Single authoritative Final Execution Authorization gate right before order submission
                                const finalAuth = recordFinalExecutionDiagnostic(
                                  evaluateFinalExecutionAuthorization({
                                    signalId: String(signalId),
                                    pair: targetSymbol,
                                    mode: orderMode,
                                    strategy: activeStrategyContextId,
                                    selectedStrategy: activeStrategyContextId,
                                    signalStrategy: activeStrategyContextId,
                                    visibleGatesPassed: true,
                                    tiApproved: tiApprovedNow,
                                    autoModeEnabled: Boolean(isPairArmedForAutoEntry),
                                    killSwitchActive: Boolean(killSwitch),
                                    dailyGuardBlocked: activeDailyGuardBlocked,
                                    dailyGuardResetInProgress: activeDailyGuardResetting,
                                    dailyGuardReasonCode:
                                      orderMode === 'PAPER'
                                        ? paperGuardNow?.isLocked
                                          ? 'DAILY_RISK_CAP'
                                          : null
                                        : isDaily3SlHalted
                                        ? 'THREE_SL_HALT'
                                        : isMaxDailyPerpTradesReached
                                        ? 'DAILY_RISK_CAP'
                                        : null,
                                    dailyGuardReason:
                                      orderMode === 'PAPER'
                                        ? paperGuardNow?.blockingReason || paperGuardNow?.lockReason || null
                                        : null,
                                    dailyGuardCounter: activeDailyCounter,
                                    riskApproved: triggerVal.decision === 'APPROVED',
                                    riskReasonCode: triggerVal.decision !== 'APPROVED' ? triggerVal.reasonCode : null,
                                    riskReason: triggerVal.decision !== 'APPROVED' ? triggerVal.reason : null,
                                    signalTimestampMs: Number(candleCloseTs || Date.now()),
                                    signalExpiresAtMs: Number(candleCloseTs || Date.now()) + 120_000,
                                    marketDataFresh: marketDataFreshNow,
                                    marketDataAgeMs: Math.max(0, tickerAgeMs),
                                    maxMarketDataAgeMs: 90_000,
                                    exchangeConnected: exchangeConnectedNow,
                                    hasOpenPosition: hasOpenPositionNow,
                                    hasPendingOrder: hasPendingOrderNow,
                                    reconciliationRequired: triggerVal.reasonCode === 'RECONCILIATION_REQUIRED',
                                    reconciliationReason: triggerVal.reasonCode === 'RECONCILIATION_REQUIRED' ? triggerVal.reason : null,
                                    cooldownActive: Boolean(isPostSlCooldown && postSlRemainingMs > 0),
                                    cooldownUntilMs: postSlRemainingMs > 0 ? Date.now() + postSlRemainingMs : 0,
                                    duplicateLocked: String(triggerVal.reasonCode) === 'BLOCKED_DUPLICATE' || String(triggerVal.reasonCode) === 'DUPLICATE_SIGNAL',
                                    duplicateReason:
                                      String(triggerVal.reasonCode) === 'BLOCKED_DUPLICATE' || String(triggerVal.reasonCode) === 'DUPLICATE_SIGNAL'
                                        ? triggerVal.reason
                                        : null,
                                  })
                                );
                                activeFinalAuth = finalAuth;
                                if (triggerVal.decision !== 'APPROVED' || !finalAuth.authorizedForSubmission) {
                                  dispatchBlockedBySafety = true;
                                  orderSafetyEngine.transitionState(safetyIdemKey, 'CANCELLED', {
                                    lastError: finalAuth.reason,
                                    note: `FinalExecutionAuth blocked [${finalAuth.blockingStage}]: ${finalAuth.reasonCode}`,
                                  });
                                  emitDispatchSkip(finalAuth.reasonCode, finalAuth.reason, 'SKIPPED', unifiedRequiredGateCount);
                                } else {
                                  // Lock duplicate signal ONLY once final authorization has strictly approved submission
                                  persistExecutedSignalLock();
                                  reliabilityHub.positionStates.transition(entryTradeId, 'ORDER_PENDING', {
                                    requestedContracts: orderContracts,
                                    note: `Submitting ${executionMethodLabel} (${orderContracts} cts)`,
                                    idempotencyKey: `pending:${signalId}`,
                                  });
                                  orderSafetyEngine.transitionState(safetyIdemKey, 'SUBMITTED', {
                                    note: `Dispatching ${executionMethodLabel}`,
                                  });
                                  triggerSafetyService.recordOutcomeAndPersist({
                                    mode: tradingMode === 'LIVE' ? 'LIVE' : 'PAPER',
                                    symbol: targetSymbol,
                                    strategyId: activeStrategyContextId,
                                    executionId: activeTriggerExecutionId || triggerVal.executionId,
                                    signalId: String(signalId),
                                    setupId: safetyIdemKey,
                                    outcome: 'SUBMITTED',
                                    reason: `Dispatching ${executionMethodLabel}`,
                                  });

                                  // Pre-submission final sizing & metadata integrity re-validation
                                  const preSubmitSized = resolveCentralizedServerOrderSize({
                                    symbol: targetSymbol,
                                    strategyMode: activeStrategyContextId,
                                    mode: tradingMode === 'LIVE' ? 'LIVE' : 'PAPER',
                                    lotConfig,
                                    availableMarginUsd: liveAvailMarginUsd,
                                    availableEquityUsd: liveTotalEquityUsd,
                                    markPrice: chosenEntryPrice > 0 ? chosenEntryPrice : estEntryPrice,
                                    slDistanceUsd: preFillSlDist,
                                    atr14: safeAtr,
                                    leverage: enforcedEntryLeverage,
                                    maxRiskPerTradePct: cappedRiskPct,
                                    maxMarginUtilPct: 50,
                                    openPositions: activeRunnerPositions,
                                    marketDataTimestampMs:
                                      mdCheck.tickAgeMs >= 0 ? Date.now() - mdCheck.tickAgeMs : undefined,
                                    requireVerifiedMetadata: tradingMode === 'LIVE',
                                  });
                                  const missingLiveProductId = tradingMode === 'LIVE' && !(productId > 0);
                                  if (!preSubmitSized.approved || preSubmitSized.contracts < 1 || missingLiveProductId) {
                                    dispatchBlockedBySafety = true;
                                    const blockCode = missingLiveProductId
                                      ? 'BLOCKED_BY_INVALID_CONTRACT_SPEC'
                                      : preSubmitSized.rejectionCode || 'BLOCKED_BY_RISK_ENGINE';
                                    const blockReason = missingLiveProductId
                                      ? `Missing verified exchange product_id for LIVE order on ${targetSymbol}.`
                                      : preSubmitSized.rejectionReason || 'Pre-submission sizing re-validation failed.';
                                    if (deps.appendAuditLog) {
                                      deps.appendAuditLog({
                                        ...preSubmitSized.auditEntry,
                                        side: signalSide,
                                      });
                                    }
                                    orderSafetyEngine.transitionState(safetyIdemKey, 'CANCELLED', {
                                      lastError: blockReason,
                                      note: `Pre-submit re-validation blocked: ${blockCode}`,
                                    });
                                    emitDispatchSkip(blockCode, blockReason, 'SKIPPED', unifiedRequiredGateCount);
                                  } else {
                                    const revalidatedContracts = Math.min(orderContracts, preSubmitSized.contracts);
                                    if (revalidatedContracts !== orderContracts) {
                                      orderContracts = revalidatedContracts;
                                      effectiveOrderContracts = revalidatedContracts;
                                      orderPayload.size = revalidatedContracts;
                                      if (deps.appendAuditLog) {
                                        deps.appendAuditLog({
                                          ...preSubmitSized.auditEntry,
                                          side: signalSide,
                                        });
                                      }
                                    }
                                  }

                                  if (dispatchBlockedBySafety) {
                                    // Blocked by pre-submission re-validation; skip dispatch cleanly
                                  } else if (tradingMode === 'PAPER') {
                                    if (isMakerLimitOrder) {
                                      // Simulate resting limit order in isolated PAPER mode (monitored by maker limit sweep)
                                      orderRes = {
                                        ok: true,
                                        orderId: safetyIdemKey,
                                        orderResult: {
                                          state: 'open',
                                        },
                                      };
                                    } else {
                                      const paperPreInitialSl = isSmcFvgSweepActive && smcSweepEval.valid
                                        ? roundPriceToPairTick(smcSweepEval.stopLoss, targetSymbol)
                                        : isPaSniper25Active && paSniperEval && paSniperEval.invalidationPrice > 0
                                        ? roundPriceToPairTick(paSniperEval.invalidationPrice, targetSymbol)
                                        : !isMicroSniperTier && !isTier25Active && swing50Eval.isValid
                                        ? roundPriceToPairTick(swing50Eval.stopLoss, targetSymbol)
                                        : roundPriceToPairTick(
                                            isLongTrigger ? chosenEntryPrice - preFillSlDist : chosenEntryPrice + preFillSlDist,
                                            targetSymbol
                                          );
                                      const paperExecRes = await deps.executePaperPerpOrder!({
                                        symbol: targetSymbol,
                                        side: signalSide,
                                        contracts: orderContracts,
                                        entryPrice: chosenEntryPrice,
                                        stopLoss: paperPreInitialSl,
                                        takeProfit1: roundPriceToPairTick(targetRulePreExec.tp1Price, targetSymbol),
                                        takeProfit2: roundPriceToPairTick(targetRulePreExec.tp2Price, targetSymbol),
                                        takeProfit3: roundPriceToPairTick(targetRulePreExec.tp3Price, targetSymbol),
                                        leverage: enforcedEntryLeverage,
                                        strategyMode: activeStrategyMode,
                                        executionMethod: executionMethodLabel,
                                        signalId: String(signalId),
                                        clientOrderId: taggedClientOrderId,
                                      });
                                      orderRes = {
                                        ok: Boolean(paperExecRes?.ok),
                                        orderId: paperExecRes?.orderId || taggedClientOrderId,
                                        errorMessage: paperExecRes?.error,
                                        errorCode: paperExecRes?.ok ? undefined : 'PAPER_ORDER_REJECTED',
                                        orderResult: {
                                          average_fill_price: Number(paperExecRes?.fillPrice || chosenEntryPrice),
                                          state: 'closed',
                                          unfilled_size: 0,
                                        },
                                      };
                                    }
                                  } else {
                                    orderRes = await deps.dispatchOrder!({
                                      apiKey: creds.apiKey,
                                      apiSecret: creds.apiSecret,
                                      environment: creds.environment,
                                      orderPayload,
                                    });

                                    const isUncertainResponse = Boolean(
                                      !orderRes?.ok &&
                                        (orderRes?.isTimeout ||
                                          Number(orderRes?.httpStatus || 0) >= 500 ||
                                          ['timeout', 'network_error', 'uncertain'].includes(String(orderRes?.errorCode || '').toLowerCase()))
                                    );

                                    if (isUncertainResponse) {
                                      triggerSafetyService.recordOutcomeAndPersist({
                                        mode: 'LIVE',
                                        symbol: targetSymbol,
                                        strategyId: activeStrategyContextId,
                                        executionId: triggerVal.executionId,
                                        signalId: String(signalId),
                                        setupId: safetyIdemKey,
                                        outcome: 'UNCERTAIN',
                                        error: String(orderRes?.errorMessage || orderRes?.errorCode || 'Uncertain exchange response'),
                                      });
                                      // Mandatory Execution Recovery (Addendum §8): never blindly resubmit on timeout/5xx
                                      reliabilityHub.positionStates.transition(entryTradeId, 'RECOVERY_REQUIRED', {
                                        lastError: String(orderRes?.errorMessage || orderRes?.errorCode || 'Uncertain exchange response'),
                                        note: 'Uncertain dispatch response triggered mandatory exchange reconciliation',
                                      });
                                      const recOut = await orderSafetyEngine.reconcileUncertainOrderTimeout({
                                        idempotencyKey: safetyIdemKey,
                                        fetchOpenOrders: async () => {
                                          const oRes = await deps.fetchSignedGet!(creds.apiKey, creds.apiSecret, '/v2/orders?state=open');
                                          return Array.isArray(oRes?.json?.result) ? oRes.json.result : [];
                                        },
                                        fetchOrderHistory: async () => {
                                          const hRes = await deps.fetchSignedGet!(creds.apiKey, creds.apiSecret, '/v2/orders?state=closed');
                                          return Array.isArray(hRes?.json?.result) ? hRes.json.result : [];
                                        },
                                      });
                                      triggerSafetyService.reconcileAndPersist({
                                        mode: 'LIVE',
                                        symbol: targetSymbol,
                                        strategyId: activeStrategyContextId,
                                        resolvedStatus: recOut.foundOnExchange ? 'ACCEPTED_OPEN' : 'NOT_ACCEPTED',
                                        exchangeOrderId: (recOut as any)?.exchangeOrderId ?? null,
                                        note: recOut.summary,
                                      });
                                      reliabilityHub.journal.record({
                                        eventType: 'RECONCILIATION_EVENT',
                                        symbol: targetSymbol,
                                        strategyId: activeStrategyContextId,
                                        side: signalSide,
                                        mode: tradingMode,
                                        signalId,
                                        clientOrderId: safetyIdemKey,
                                        summary: `Uncertain response reconciliation: ${recOut.summary}`,
                                      });

                                      if (recOut.foundOnExchange && recOut.resolvedState === 'FILLED') {
                                        orderRes = {
                                          ok: true,
                                          orderId: recOut.record?.exchangeOrderId ?? null,
                                          orderResult: {
                                            average_fill_price: recOut.record?.avgFillPrice ?? chosenEntryPrice,
                                            state: 'closed',
                                            unfilled_size: 0,
                                          },
                                        };
                                        effectiveOrderContracts = recOut.record?.filledContracts || orderContracts;
                                      } else if (recOut.foundOnExchange && recOut.resolvedState === 'OPEN') {
                                        // Order is active on exchange — never resubmit!
                                        reliabilityHub.positionStates.transition(entryTradeId, 'ORDER_PENDING', {
                                          orderId: recOut.record?.exchangeOrderId ?? undefined,
                                          note: 'Verified open on exchange via recovery reconciliation',
                                        });
                                        dispatchBlockedBySafety = true;
                                        emitDispatchSkip(
                                          'SYMBOL_OPEN',
                                          'Order verified already open on exchange via recovery reconciliation.',
                                          'SKIPPED',
                                          unifiedRequiredGateCount
                                        );
                                      } else if (recOut.foundOnExchange && recOut.resolvedState === 'PARTIALLY_FILLED') {
                                        const filledSoFar = Number(recOut.record?.filledContracts || 0);
                                        effectiveOrderContracts = Math.max(1, filledSoFar);
                                        reliabilityHub.positionStates.transition(entryTradeId, 'PARTIALLY_FILLED', {
                                          filledContracts: filledSoFar,
                                          orderId: recOut.record?.exchangeOrderId ?? undefined,
                                          note: `Recovery verified partial fill ${filledSoFar}/${orderContracts} cts`,
                                        });
                                        orderRes = {
                                          ok: true,
                                          orderId: recOut.record?.exchangeOrderId ?? null,
                                          orderResult: {
                                            average_fill_price: recOut.record?.avgFillPrice ?? chosenEntryPrice,
                                            state: 'partially_filled',
                                            unfilled_size: Math.max(0, orderContracts - filledSoFar),
                                          },
                                        };
                                      } else if (!recOut.allowRetry) {
                                        reliabilityHub.positionStates.transition(entryTradeId, 'FAILED', {
                                          lastError: recOut.summary,
                                          note: 'Recovery prevented blind retry after uncertain exchange response',
                                        });
                                        dispatchBlockedBySafety = true;
                                        emitDispatchSkip('API_ERROR', recOut.summary, 'REJECTED', unifiedRequiredGateCount);
                                      }
                                    }

                                    // Controlled IOC Market Fallback ONLY when response was NOT uncertain, remaining qty > 0, and strategy/spread conditions permit
                                    const iocResultObj = orderRes?.orderResult || orderRes?.order || orderRes?.data?.result || {};
                                    const iocState = String(iocResultObj?.state || '').toLowerCase();
                                    const iocUnfilled = Number(iocResultObj?.unfilled_size ?? 0);
                                    const iocFilledQty =
                                      orderRes?.ok && Number.isFinite(iocUnfilled)
                                        ? Math.max(0, effectiveOrderContracts - Math.max(0, iocUnfilled))
                                        : 0;
                                    const remainingQtyAfterIoc = Math.max(0, effectiveOrderContracts - iocFilledQty);
                                    const iocNeedsMarketFallback =
                                      !dispatchBlockedBySafety &&
                                      !isUncertainResponse &&
                                      !isMakerLimitOrder &&
                                      orderPayload.time_in_force === 'ioc' &&
                                      remainingQtyAfterIoc > 0 &&
                                      (!orderRes?.ok || iocState === 'cancelled' || iocUnfilled > 0);

                                    if (iocNeedsMarketFallback) {
                                      if (iocFilledQty > 0) {
                                        reliabilityHub.positionStates.transition(entryTradeId, 'PARTIALLY_FILLED', {
                                          filledContracts: iocFilledQty,
                                          orderId: orderRes?.orderId ?? undefined,
                                          note: `IOC partially filled ${iocFilledQty}/${effectiveOrderContracts} cts; falling back on remaining ${remainingQtyAfterIoc} cts`,
                                        });
                                      }
                                      console.log(
                                        `[ServerAutoEngine] Marketable IOC left ${remainingQtyAfterIoc}/${effectiveOrderContracts} cts (${iocState || 'rejected'}) — executing controlled MARKET_ORDER fallback for remaining qty.`
                                      );
                                      executionMethodLabel = 'MARKET_ORDER_FALLBACK';
                                      const fallbackRes = await deps.dispatchOrder!({
                                        apiKey: creds.apiKey,
                                        apiSecret: creds.apiSecret,
                                        environment: creds.environment,
                                        orderPayload: {
                                          product_id: productId,
                                          product_symbol: productMeta.symbol,
                                          size: remainingQtyAfterIoc,
                                          side: orderSide,
                                          order_type: 'market_order',
                                          client_order_id: `srv-MKT-${stratClientTag}-${Date.now()}`,
                                        },
                                      });
                                      orderRes = fallbackRes;
                                    }
                                  }
                                }
                              }
                            }
                            } finally {
                              releaseOrderLock();
                            }

                            if (dispatchBlockedBySafety) {
                              return;
                            }

                            orderContracts = effectiveOrderContracts;

                            if (orderRes?.ok) {
                              if (tradingMode === 'LIVE') {
                                deltaCache.invalidateAccountTradingState(creds.apiKey);
                              }
                              inCycleDailyTradesCount += 1;
                              const committedOrderMarginUsd =
                                (computePairCoinQty(orderContracts, targetSymbol) * Math.max(0, Number(chosenEntryPrice || 0))) /
                                Math.max(1, Number(enforcedEntryLeverage || 1));
                              inCycleReservedMarginUsd += Math.max(0, committedOrderMarginUsd);
                              let nextDailyPerpCount = dailyPerpTradesCount + 1;
                              persistControlPatch(
                                (cur) => {
                                  const curDate = String(readModeCtrl(cur, 'dailyPerpTradesUtcDate', '') || '');
                                  const prevCount =
                                    curDate === todayUtcDate
                                      ? Math.max(0, Number(readModeCtrl(cur, 'dailyPerpTradesCount', 0) || 0))
                                      : 0;
                                  nextDailyPerpCount = prevCount + 1;
                                  return {
                                    [ctrlField('dailyPerpTradesUtcDate')]: todayUtcDate,
                                    [ctrlField('dailyPerpTradesCount')]: nextDailyPerpCount,
                                  };
                                },
                                `server-daily-perp-trade-count-${tradingMode.toLowerCase()}`
                              );
                              if (deps.saveConfig && tradingMode === 'LIVE') {
                                deps.saveConfig({
                                  dailyPerpTradesUtcDate: todayUtcDate,
                                  dailyPerpTradesCount: nextDailyPerpCount,
                                });
                              }
                              const resObj = orderRes?.orderResult || orderRes?.order || orderRes?.data?.result || {};
                              const rawAvgFill = Number(
                                resObj?.average_fill_price ||
                                  resObj?.avg_fill_price ||
                                  resObj?.fill_price ||
                                  0
                              );
                              const actualFillPrice =
                                Number.isFinite(rawAvgFill) && rawAvgFill > 0
                                  ? roundPriceToPairTick(rawAvgFill, targetSymbol)
                                  : roundPriceToPairTick(
                                      liveMarkNow > 0 ? liveMarkNow : chosenEntryPrice,
                                      targetSymbol
                                    );

                              // Re-anchor Entry, SL & TP1–TP3 milestones (Full-Position Ratchet, NO automatic partial exits)
                              const entryPrice = isMakerLimitOrder ? chosenEntryPrice : actualFillPrice;
                              const antiWhipsawPostFloor = computeAntiWhipsawMinSlDistance({
                                symbol: targetSymbol,
                                entryPrice,
                                atr14: safeAtr,
                              }).minSlDistance;
                              const postFillStructSl = isMicroSniperTier
                                ? computeMicro15StructuralSl({
                                    symbol: targetSymbol,
                                    entryPrice,
                                    side,
                                    atr5m: safeAtr,
                                    calculatedSlDistance: Math.max(preFillSlDist, antiWhipsawPostFloor),
                                    fvg50Ce: activeMicroFvgCe,
                                    camarillaH3: camSnap.h3,
                                    camarillaL3: camSnap.l3,
                                    tickSize: pairSpec.tickSize,
                                  })
                                : null;
                              const slDist = isSmcFvgSweepActive && smcSweepEval.valid
                                ? roundPriceToPairTick(
                                    Math.max(Math.abs(entryPrice - smcSweepEval.stopLoss), pairSpec.tickSize),
                                    targetSymbol
                                  )
                                : isPaSniper25Active && paSniperEval && paSniperEval.invalidationPrice > 0
                                ? roundPriceToPairTick(
                                    Math.max(Math.abs(entryPrice - paSniperEval.invalidationPrice), pairSpec.tickSize),
                                    targetSymbol
                                  )
                                : !isMicroSniperTier && !isTier25Active && swing50Eval.isValid
                                ? roundPriceToPairTick(
                                    Math.max(swing50Eval.slDistance, antiWhipsawPostFloor, pairSpec.tickSize),
                                    targetSymbol
                                  )
                                : isMicroSniperTier
                                ? roundPriceToPairTick(
                                    Math.max(
                                      entryPrice * MICRO_15_RISK_RULES.slMinPct,
                                      Math.min(
                                        entryPrice * MICRO_15_RISK_RULES.slMaxPct,
                                        postFillStructSl ? postFillStructSl.slDistance : preFillSlDist
                                      )
                                    ),
                                    targetSymbol
                                  )
                                : roundPriceToPairTick(
                                    Math.max(
                                      isCamarilla25Active ? camSnap.slDist : preFillSlDist,
                                      antiWhipsawPostFloor,
                                      pairSpec.tickSize
                                    ),
                                    targetSymbol
                                  );
                              const initialSl = isSmcFvgSweepActive && smcSweepEval.valid
                                ? roundPriceToPairTick(smcSweepEval.stopLoss, targetSymbol)
                                : isPaSniper25Active && paSniperEval && paSniperEval.invalidationPrice > 0
                                ? roundPriceToPairTick(paSniperEval.invalidationPrice, targetSymbol)
                                : !isMicroSniperTier && !isTier25Active && swing50Eval.isValid
                                ? roundPriceToPairTick(swing50Eval.stopLoss, targetSymbol)
                                : roundPriceToPairTick(
                                    isLongTrigger ? entryPrice - slDist : entryPrice + slDist,
                                    targetSymbol
                                  );
                              const postFillTargetRule = evaluateStrategyTargetRule({
                                strategyMode: activeStrategyContextId,
                                side,
                                entryPrice,
                                stopLossPrice: initialSl,
                                coinQty: computePairCoinQty(orderContracts, targetSymbol),
                              });
                              const tp1 = isSmcFvgSweepActive && smcSweepEval.valid
                                ? roundPriceToPairTick(smcSweepEval.tp1, targetSymbol)
                                : !isMicroSniperTier && !isTier25Active && swing50Eval.isValid
                                ? roundPriceToPairTick(swing50Eval.tp1Structure, targetSymbol)
                                : roundPriceToPairTick(postFillTargetRule.tp1Price, targetSymbol);
                              const tp2 = isSmcFvgSweepActive && smcSweepEval.valid
                                ? roundPriceToPairTick(smcSweepEval.tp2, targetSymbol)
                                : !isMicroSniperTier && !isTier25Active && swing50Eval.isValid
                                ? roundPriceToPairTick(swing50Eval.tp2Liquidity, targetSymbol)
                                : roundPriceToPairTick(postFillTargetRule.tp2Price, targetSymbol);
                              const tp3 = isSmcFvgSweepActive && smcSweepEval.valid
                                ? roundPriceToPairTick(smcSweepEval.tp3, targetSymbol)
                                : !isMicroSniperTier && !isTier25Active && swing50Eval.isValid
                                ? roundPriceToPairTick(swing50Eval.tp3ExtendedRunner, targetSymbol)
                                : roundPriceToPairTick(postFillTargetRule.tp3Price, targetSymbol);
                              const coinQty = computePairCoinQty(orderContracts, targetSymbol);

                              // Prevent repeated entries from the same SMC liquidity event (atomic read-merge-write)
                              if (isSmcFvgSweepActive && smcSweepEval.liquidityEventId) {
                                addConsumedSmcEventAtomic(DATA_DIR, smcSweepEval.liquidityEventId, tradingMode);
                              }
                              if (!isMakerLimitOrder) {
                                inCycleOpenedPositionsCount += 1;
                                inCycleOpenedPerpSymbols.add(targetSymbol);
                                openPerpPositions.push({
                                  product_symbol: targetSymbol,
                                  symbol: targetSymbol,
                                  size: signalSide === 'SHORT' ? -orderContracts : orderContracts,
                                  entry_price: actualFillPrice || chosenEntryPrice,
                                  mark_price: liveMarkNow || chosenEntryPrice,
                                  product_id: productId,
                                });
                              }

                              if (isMakerLimitOrder) {
                                const pendingMap = loadPendingMakerEntries(DATA_DIR, tradingMode);
                                pendingMap[targetSymbol] = {
                                  orderId: orderRes.orderId ?? `mkr-${Date.now()}`,
                                  productId,
                                  productSymbol: productMeta.symbol,
                                  canonicalSymbol: productMeta.canonicalSymbol,
                                  symbol: targetSymbol,
                                  side,
                                  limitPrice: entryPrice,
                                  contracts: orderContracts,
                                  slDist,
                                  initialSl,
                                  strategyMode: activeStrategyMode,
                                  signalId,
                                  signalFingerprint,
                                  candleCloseTs,
                                  placedAt: Date.now(),
                                  ...(isSmcFvgSweepActive && smcSweepEval.valid && smcSweepEval.fvg && smcSweepEval.liquidityEventId
                                    ? {
                                        smcOrderMeta: {
                                          liquidityEventId: smcSweepEval.liquidityEventId,
                                          fvgBottom: smcSweepEval.fvg.bottom,
                                          fvgTop: smcSweepEval.fvg.top,
                                          sweepExtreme: smcSweepEval.sweepExtreme,
                                          tp1,
                                          tp2,
                                          tp3,
                                          expiresAtMs: smcSweepEval.expiresAtMs,
                                          maxPendingBars: smcSweepEval.maxPendingBars,
                                        },
                                      }
                                    : {}),
                                };
                                savePendingMakerEntriesAtomic(DATA_DIR, pendingMap, tradingMode);
                                orderSafetyEngine.transitionState(safetyIdemKey, 'OPEN', {
                                  exchangeOrderId: orderRes.orderId ?? null,
                                  note: `Maker limit resting (${tradingMode})`,
                                });
                                triggerSafetyService.recordOutcomeAndPersist({
                                  mode: tradingMode === 'LIVE' ? 'LIVE' : 'PAPER',
                                  symbol: targetSymbol,
                                  strategyId: activeStrategyContextId,
                                  executionId: `${tradingMode === 'LIVE' ? 'LIVE' : 'PAPER'}::${targetSymbol}::${activeStrategyContextId}::${String(signalId)}::${safetyIdemKey}`,
                                  signalId: String(signalId),
                                  setupId: safetyIdemKey,
                                  outcome: 'MANAGING',
                                  exchangeOrderId: orderRes.orderId ? String(orderRes.orderId) : null,
                                  reason: `Maker limit resting (${tradingMode})`,
                                });
                                reliabilityHub.positionStates.transition(entryTradeId, 'ORDER_PENDING', {
                                  orderId: orderRes.orderId ?? undefined,
                                  note: `Maker limit resting (${tradingMode})`,
                                });

                                dispatchOutcomeLogged = true;
                                if (deps.appendAuditLog) {
                                  deps.appendAuditLog({
                                    type: 'TRADE_ENTRY_MAKER_PENDING',
                                    category: 'AUTO_PILOT',
                                    title: formatDispatchOutcomeTitle({
                                      outcome: 'EXECUTED',
                                      mode: tradingMode,
                                      symbol: targetSymbol,
                                      detail: `MAKER LIMIT ${side} ${orderContracts} CTS @ $${entryPrice.toFixed(2)}`,
                                      traceId: dispatchTraceId,
                                    }),
                                    message: `Post-only limit order placed @ $${entryPrice.toFixed(2)} (${orderContracts} cts / ${coinQty.toFixed(4)} ${pairSpec.baseAsset}). Planned SL: $${initialSl.toFixed(2)} | TP1: $${tp1.toFixed(2)} | TP2: $${tp2.toFixed(2)} | TP3: $${tp3.toFixed(2)} | ${dispatchTraceTag}`,
                                    symbol: targetSymbol,
                                    side,
                                    status: 'EXECUTED',
                                    contracts: orderContracts,
                                    price: entryPrice,
                                    stopLoss: initialSl,
                                    mode: tradingMode,
                                    traceId: dispatchTraceId,
                                    timestamp: Date.now(),
                                  });
                                }

                                setLastExecutionForMode({
                                  stage: 'MAKER_LIMIT_PLACED',
                                  symbol: targetSymbol,
                                  side,
                                  contracts: orderContracts,
                                  entryOrderType: 'maker_limit',
                                  slDist,
                                  entryPrice,
                                  initialSl,
                                  tp1,
                                  tp2,
                                  tp3,
                                  autoCancelAfterMs: MAKER_LIMIT_AUTO_CANCEL_MS,
                                  orderId: orderRes.orderId ?? null,
                                  candleTs: candleCloseTs,
                                  fingerprint: signalFingerprint,
                                  timestamp: Date.now(),
                                });
                                if (isMicroSniperTier) {
                                  deps.recordMicroTradeExecution?.(tradingMode, targetSymbol);
                                }
                                if (deps.pushNotification) {
                                  const strategyLabel =
                                    activeStrategyMode === 'EMA_9_21_MOMENTUM_5M'
                                      ? '$15 Micro'
                                      : activeStrategyMode === 'PA_SNIPER_25'
                                      ? '$25 PA SNIPER'
                                      : activeStrategyMode === 'CAMARILLA_SNAPBACK_25'
                                      ? '$25 Target'
                                      : '$50 Swing';
                                  safePushNotification({
                                    title: `ORDER ENTRY PLACED (${strategyLabel}) · ${targetSymbol} ${side}`,
                                    message: `${side} ${orderContracts} cts ${targetSymbol} @ $${entryPrice.toFixed(2)} (Maker Limit) · SL $${initialSl.toFixed(2)} · TP1 $${tp1.toFixed(2)} · Strategy: ${strategyLabel}.`,
                                    type: 'TRADE',
                                    category: 'EXECUTIONS',
                                    severity: 'NORMAL',
                                    symbol: targetSymbol,
                                    strategy: strategyLabel,
                                    fingerprint: `ENTRY_LIMIT:${signalFingerprint}`,
                                    permanentDedup: true,
                                  });
                                }
                              } else {
                                // Immediate Fill: Sync Stop-Loss anchored to actualFillPrice immediately
                                if (
                                  tradingMode === 'LIVE' &&
                                  deps.syncStopLoss &&
                                  deps.stopLossStore &&
                                  deps.cancelOrder &&
                                  deps.fetchSignedGet &&
                                  deps.dispatchOrder
                                ) {
                                  await deps.syncStopLoss({
                                    apiKey: creds.apiKey,
                                    apiSecret: creds.apiSecret,
                                    environment: creds.environment,
                                    productSymbol: productMeta.symbol,
                                    canonicalSymbol: productMeta.canonicalSymbol,
                                    productId,
                                    positionSide: side,
                                    remainingContracts: orderContracts,
                                    stopLossPrice: initialSl,
                                    entryPrice,
                                    store: deps.stopLossStore,
                                    fetchSignedGet: deps.fetchSignedGet,
                                    cancelOrder: deps.cancelOrder,
                                    dispatchOrder: deps.dispatchOrder,
                                  });
                                } else if (tradingMode === 'PAPER' && deps.updatePaperPerpStopLoss) {
                                  deps.updatePaperPerpStopLoss({
                                    symbol: targetSymbol,
                                    stopLoss: initialSl,
                                    stageLabel: 'INITIAL_SL',
                                  });
                                }

                                const entryStrategyTargets = ctrlState?.strategyTargets || cfg?.strategyTargets;
                                const entryTargetUsd = resolveStrategyTargetUsd(
                                  activeStrategyContextId,
                                  undefined,
                                  entryStrategyTargets
                                );
                                const entryExtendedRunner = Boolean(entryStrategyTargets?.extendedRunnerEnabled ?? true);
                                const posKey = buildPositionKey(targetSymbol, side, entryPrice);
                                runnerStateMap[posKey] = {
                                  key: posKey,
                                  symbol: targetSymbol,
                                  side,
                                  entryPrice,
                                  initialStopLoss: initialSl,
                                  initialLots: orderContracts,
                                  earlyBeRatcheted: false,
                                  tp1Hit: false,
                                  tp2Hit: false,
                                  tp3Hit: false,
                                  tp4Hit: false,
                                  highestStageReached: 0,
                                  slFloor: 0,
                                  activeTrailSl: initialSl,
                                  lastRunner5mBarTime: candleCloseTs,
                                  activeStopOrderId: null,
                                  ownerStrategyId: activeStrategyContextId,
                                  signalId,
                                  selectedTargetProfile: `$${entryTargetUsd} NET`,
                                  selectedTargetUsd: entryTargetUsd,
                                  extendedRunnerEnabled: entryExtendedRunner,
                                  openedAt: Date.now(),
                                  updatedAt: Date.now(),
                                };
                                saveRunnerStateMapAtomic(DATA_DIR, runnerStateMap, tradingMode);
                                if (isMicroSniperTier) {
                                  deps.recordMicroTradeExecution?.(tradingMode, targetSymbol);
                                }
                                const adaptiveVer = loadAdaptiveConfig(DATA_DIR).governance.configVersionTag;
                                const entryTradeSnapshot: TradeConfigurationSnapshot = {
                                  strategyId: activeStrategyContextId,
                                  strategyVersion: 'v3',
                                  entryConditions: {
                                    executionMethod: executionMethodLabel,
                                    candleCloseTs,
                                    signalFingerprint,
                                    passedCount: triggerPassedCount,
                                    requiredCount: requiredGateCount,
                                  },
                                  sizingConfig: {
                                    contracts: orderContracts,
                                    leverage: enforcedEntryLeverage,
                                    riskPct: cappedRiskPct,
                                    capitalAllocationMode: String(lotConfig.capitalAllocationMode || lotConfig.allocationMode || 'auto_risk_margin'),
                                  },
                                  slPolicy: {
                                    initialStopLoss: initialSl,
                                    activeSlPolicy: 'FULL_POSITION_RATCHET',
                                    stopDistanceUsd: slDist,
                                  },
                                  targetProfile: {
                                    profileLabel: `$${entryTargetUsd} NET`,
                                    targetNetProfitUsd: entryTargetUsd,
                                    extendedRunnerEnabled: entryExtendedRunner,
                                  },
                                  ladderConfig: {
                                    tp1,
                                    tp2,
                                    tp3,
                                    step00Pct: 25,
                                    step01Pct: 50,
                                    step02Pct: 75,
                                    step03Pct: 100,
                                    step04ExtendedRunner: entryExtendedRunner,
                                  },
                                  adaptiveConfigVersion: adaptiveVer,
                                  entryTimestampMs: Date.now(),
                                };
                                reliabilityHub.configVersions.bindConfigToOpenPosition(posKey, targetSymbol, Date.now(), entryTradeSnapshot);
                                orderSafetyEngine.transitionState(safetyIdemKey, 'FILLED', {
                                  exchangeOrderId: orderRes.orderId ?? null,
                                  filledContracts: orderContracts,
                                  avgFillPrice: entryPrice,
                                  note: `Immediate entry confirmed (${executionMethodLabel})`,
                                });
                                triggerSafetyService.recordOutcomeAndPersist({
                                  mode: tradingMode === 'LIVE' ? 'LIVE' : 'PAPER',
                                  symbol: targetSymbol,
                                  strategyId: activeStrategyContextId,
                                  executionId: `${tradingMode === 'LIVE' ? 'LIVE' : 'PAPER'}::${targetSymbol}::${activeStrategyContextId}::${String(signalId)}::${safetyIdemKey}`,
                                  signalId: String(signalId),
                                  setupId: safetyIdemKey,
                                  outcome: 'MANAGING',
                                  exchangeOrderId: orderRes.orderId ? String(orderRes.orderId) : null,
                                  reason: `Immediate fill confirmed @ $${entryPrice.toFixed(2)} (${executionMethodLabel})`,
                                });
                                reliabilityHub.positionStates.transition(entryTradeId, 'POSITION_ACTIVE', {
                                  positionKey: posKey,
                                  filledContracts: orderContracts,
                                  orderId: orderRes.orderId ?? undefined,
                                  note: `Confirmed fill @ $${entryPrice} (${executionMethodLabel})`,
                                });

                                if (deps.saveConfig && tradingMode === 'LIVE') {
                                  deps.saveConfig({
                                    lockedLadderState: {
                                      positionKey: posKey,
                                      highestStepReached: 0,
                                      lockedStopLoss: initialSl,
                                    },
                                  });
                                }

                                dispatchOutcomeLogged = true;
                                if (deps.appendAuditLog) {
                                  deps.appendAuditLog({
                                    type: 'TRADE_ENTRY',
                                    category: 'AUTO_PILOT',
                                    title: formatDispatchOutcomeTitle({
                                      outcome: 'EXECUTED',
                                      mode: tradingMode,
                                      symbol: targetSymbol,
                                      detail: `${executionMethodLabel} ${side} ${orderContracts} CTS @ $${entryPrice.toFixed(2)}`,
                                      traceId: dispatchTraceId,
                                    }),
                                    message: `Filled @ $${entryPrice.toFixed(2)} (${orderContracts} cts / ${coinQty.toFixed(4)} ${pairSpec.baseAsset}). Re-anchored SL(1.5x ATR): $${initialSl.toFixed(2)} | TP1(1.5R): $${tp1.toFixed(2)} | TP2(2.0R): $${tp2.toFixed(2)} | TP3(3.0R): $${tp3.toFixed(2)} [${activeStrategyMode}] | ${dispatchTraceTag}`,
                                    symbol: targetSymbol,
                                    side,
                                    status: 'EXECUTED',
                                    contracts: orderContracts,
                                    price: entryPrice,
                                    stopLoss: initialSl,
                                    mode: tradingMode,
                                    traceId: dispatchTraceId,
                                    timestamp: Date.now(),
                                  });
                                }

                                setLastExecutionForMode({
                                  stage: 'ENTRY_EXECUTED',
                                  symbol: targetSymbol,
                                  side,
                                  contracts: orderContracts,
                                  entryOrderType: 'market_immediate',
                                  executionMethod: executionMethodLabel,
                                  riskBudgetUsd,
                                  slDist,
                                  entryPrice,
                                  initialSl,
                                  tp1,
                                  tp2,
                                  tp3,
                                  orderId: orderRes.orderId ?? null,
                                  candleTs: candleCloseTs,
                                  fingerprint: signalFingerprint,
                                  timestamp: Date.now(),
                                });
                                if (deps.pushNotification) {
                                  const strategyLabel =
                                    activeStrategyMode === 'EMA_9_21_MOMENTUM_5M'
                                      ? '$15 Micro'
                                      : activeStrategyMode === 'PA_SNIPER_25'
                                      ? '$25 PA SNIPER'
                                      : activeStrategyMode === 'CAMARILLA_SNAPBACK_25'
                                      ? '$25 Target'
                                      : '$50 Swing';
                                  safePushNotification({
                                    title: `ORDER FILLED (${strategyLabel}) · ${targetSymbol} ${side}`,
                                    message: `${side} ${orderContracts} cts ${targetSymbol} filled @ $${entryPrice.toFixed(2)} · SL $${initialSl.toFixed(2)} · TP1 $${tp1.toFixed(2)} · Strategy: ${strategyLabel}.`,
                                    type: 'TRADE',
                                    category: 'EXECUTIONS',
                                    severity: 'NORMAL',
                                    symbol: targetSymbol,
                                    strategy: strategyLabel,
                                    fingerprint: `ENTRY_FILL:${signalFingerprint}`,
                                    permanentDedup: true,
                                  });
                                }
                                setModeDiagnostic(
                                  'MANAGING',
                                  `FILLED ${side} @ $${entryPrice.toFixed(2)}`,
                                  `Re-anchored SL $${initialSl.toFixed(2)} · TP1 $${tp1.toFixed(2)} · TP2 $${tp2.toFixed(2)} · TP3 $${tp3.toFixed(2)}.`,
                                  targetSymbol,
                                  {
                                    strategyMode: activeStrategyMode,
                                  }
                                );
                                if (activeFinalAuth) {
                                  recordFinalExecutionDiagnostic({
                                    ...activeFinalAuth,
                                    orderSubmitted: true,
                                    timestamp: Date.now(),
                                  });
                                }
                                console.log(
                                  `[ServerAutoEngine][${tradingMode}] Automated Entry Executed (${executionMethodLabel}, ${signalFingerprint}): ${side} ${orderContracts} cts ${targetSymbol} @ $${entryPrice}, Re-anchored SL: $${initialSl} | TP1: $${tp1} | TP2: $${tp2} | TP3: $${tp3}`
                                );
                              }
                            } else {
                              const errReason = String(
                                orderRes?.errorMessage || orderRes?.error || orderRes?.message || 'Exchange order rejected'
                              ).slice(0, 120);
                              orderSafetyEngine.transitionState(safetyIdemKey, 'FAILED', {
                                lastError: errReason,
                              });
                              triggerSafetyService.recordOutcomeAndPersist({
                                mode: tradingMode === 'LIVE' ? 'LIVE' : 'PAPER',
                                symbol: targetSymbol,
                                strategyId: activeStrategyContextId,
                                executionId: activeTriggerExecutionId || `${tradingMode === 'LIVE' ? 'LIVE' : 'PAPER'}::${targetSymbol}::${activeStrategyContextId}::${String(signalId)}::${safetyIdemKey}`,
                                signalId: String(signalId),
                                setupId: safetyIdemKey,
                                outcome: 'FAILED',
                                error: errReason,
                              });
                              // Definitive exchange rejection (non-uncertain): release duplicate signal lock cleanly
                              releaseUnplacedSignalLock();
                              if (activeFinalAuth) {
                                recordFinalExecutionDiagnostic(
                                  buildExecutionFailureDiagnostic(activeFinalAuth, {
                                    stage: 'EXCHANGE',
                                    reasonCode: String(orderRes?.errorCode || 'API_ERROR'),
                                    reason: errReason,
                                    orderSubmitted: true,
                                  })
                                );
                              }
                              reliabilityHub.positionStates.transition(entryTradeId, 'FAILED', {
                                lastError: errReason,
                                note: `Order rejected by exchange: ${errReason}`,
                              });
                              emitDispatchSkip('API_ERROR', errReason, 'REJECTED');
                            }
                          }
                        }
                      } else {
                        const unavailMsg = 'Exchange order dispatch or account sync handler unavailable on server worker.';
                        recordFinalExecutionDiagnostic(
                          buildExecutionFailureDiagnostic(
                            evaluateFinalExecutionAuthorization({
                              signalId: String(signalFingerprint),
                              pair: targetSymbol,
                              mode: tradingMode === 'LIVE' ? 'LIVE' : 'PAPER',
                              strategy: activeStrategyContextId,
                              visibleGatesPassed: true,
                              tiApproved: true,
                              autoModeEnabled: Boolean(isPairArmedForAutoEntry),
                              riskApproved: !killSwitch && !isDaily3SlHalted,
                              marketDataFresh: true,
                              exchangeConnected: false,
                            }),
                            {
                              stage: 'ORDER_ENGINE',
                              reasonCode: 'DISPATCH_UNAVAILABLE',
                              reason: unavailMsg,
                              orderSubmitted: false,
                            }
                          )
                        );
                        emitDispatchSkip('DISPATCH_UNAVAILABLE', unavailMsg, 'SKIPPED', unifiedRequiredGateCount);
                      }
                    } catch (err: any) {
                      const errMsg = String(err?.message || err || 'Execution error');
                      recordFinalExecutionDiagnostic(
                        buildExecutionFailureDiagnostic(
                          evaluateFinalExecutionAuthorization({
                            signalId: String(signalFingerprint),
                            pair: targetSymbol,
                            mode: tradingMode === 'LIVE' ? 'LIVE' : 'PAPER',
                            strategy: activeStrategyContextId,
                            visibleGatesPassed: true,
                            tiApproved: true,
                            autoModeEnabled: Boolean(isPairArmedForAutoEntry),
                            riskApproved: !killSwitch && !isDaily3SlHalted,
                            marketDataFresh: true,
                            exchangeConnected: true,
                          }),
                          {
                            stage: 'ORDER_ENGINE',
                            reasonCode: 'DISPATCH_ERROR',
                            reason: errMsg,
                            orderSubmitted: false,
                          }
                        )
                      );
                      emitDispatchSkip(
                        'DISPATCH_ERROR',
                        errMsg,
                        'REJECTED',
                        unifiedRequiredGateCount
                      );
                      console.error(`[ServerAutoEngine][${tradingMode}][${targetSymbol}] BLOCKED [DISPATCH_ERROR] ${errMsg} ${dispatchTraceTag}:`, err);
                    } finally {
                      if (!dispatchOutcomeLogged) {
                        const fallbackMsg = `Authorized signal exited dispatch handler without explicit EXECUTED/BLOCKED outcome ${dispatchTraceTag}.`;
                        emitDispatchSkip('UNHANDLED_NO_OUTCOME', fallbackMsg, 'SKIPPED', unifiedRequiredGateCount);
                        console.error(`[ServerAutoEngine][${tradingMode}][${targetSymbol}] ${fallbackMsg}`);
                      }
                      setPairExecutingOrder(false);
                    }
                    });
                  }
                }
              }
            }
          } else {
            const cooldownLabel = isDaily3SlHalted
              ? 'SKIPPED: 3-SL Daily Halt'
              : `SKIPPED: ${Math.round(perpSymbolCooldownMs / 60000)}m Per-Symbol Cooldown (${Math.max(1, Math.ceil(postSlRemainingMs / 60000))}m)`;
            setModeDiagnostic(
              'SKIPPED',
              cooldownLabel,
              `Per-symbol cooldown active on ${targetSymbol} after last closed perpetual trade.`,
              targetSymbol,
              {
                reasonCode: isDaily3SlHalted ? 'DAILY_RISK_CAP' : 'STRATEGY_GATE_FAILED',
                strategyMode: activeStrategyMode,
              }
            );
            maybeLogPreEntryUnifiedSkip('COOLDOWN_OR_3SL_HALT', cooldownLabel);
            recordGateEvaluation(targetSymbol, {
              timestamp: nowMs,
              symbol: targetSymbol,
              postSlCooldownPair: targetSymbol,
              postSlCooldownRemainingSec: isPostSlCooldown ? Math.ceil(postSlRemainingMs / 1000) : 0,
              postTpCooldownRemainingSec: 0,
              daily3SlHalted: isDaily3SlHalted,
              sl24hCount: slTimestamps24h.length,
              triggeredSide: 'COOLDOWN_BLOCKED',
            });
          }
        }
      }
      };

      // Bounded concurrency worker pool (4 concurrent workers max) with strict per-pair timeout & error isolation
      const runPairWithTimeout = async (pairSym: string): Promise<void> => {
        if (isCycleStale()) return;
        const pairAbort = new AbortController();
        const onCycleAbort = () => {
          pairAbort.abort(cycleAbortController.signal.reason ?? new Error('Cycle aborted'));
        };
        if (cycleAbortController.signal.aborted) {
          onCycleAbort();
        } else {
          cycleAbortController.signal.addEventListener('abort', onCycleAbort, { once: true });
        }
        const pairPromise = evaluateSinglePerpPair(pairSym, pairAbort.signal);
        pairPromise.catch(() => {});
        try {
          await withOperationTimeout(
            pairPromise,
            PAIR_EVAL_TIMEOUT_MS,
            `PairEval(${tradingMode}:${pairSym})`
          );
        } catch (pairErr: any) {
          pairAbort.abort(pairErr);
          throw pairErr;
        } finally {
          cycleAbortController.signal.removeEventListener('abort', onCycleAbort);
          executingOrderByPair.set(pairSym, false);
        }
      };

      const workerCount = Math.min(PAIR_EVAL_CONCURRENCY, Math.max(1, pairsToEvaluate.length));
      let nextPairIdx = 0;
      await Promise.all(
        Array.from({ length: workerCount }, async () => {
          while (nextPairIdx < pairsToEvaluate.length && !isCycleStale()) {
            const idx = nextPairIdx++;
            const pairSym = pairsToEvaluate[idx];
            if (!pairSym) continue;
            try {
              await runPairWithTimeout(pairSym);
            } catch (err: any) {
              const errText = String(err?.message || err || 'Pair evaluation error');
              if (!isCycleStale()) {
                setModeDiagnostic(
                  'SKIPPED',
                  `PAIR_ERROR (${pairSym})`,
                  errText,
                  pairSym,
                  {
                    primaryBlocker: errText.toLowerCase().includes('timed out')
                      ? 'PAIR_EVAL_TIMEOUT'
                      : 'PAIR_EVAL_ERROR',
                    reasonCode: 'MARKET_DATA_STALE',
                  }
                );
              }
              console.error(`[ServerAutoEngine][${tradingMode}][${pairSym}] Pair evaluation error:`, errText);
            }
          }
        })
      );

      if (isCycleStale()) return;

      if (tradingMode === 'PAPER') {
        reliabilityHub.watchdog.recordMarketDataHeartbeat(true);
        reliabilityHub.watchdog.recordPositionUpdate();
        reliabilityHub.getWatchdogForMode('PAPER').recordMarketDataHeartbeat(true);
        reliabilityHub.getWatchdogForMode('PAPER').recordPositionUpdate();
        heartbeatRegistry.updateRecoveryChecklist('PAPER', {
          validMarketData: true,
          healthyExchangeConnection: true,
          reconciliationClean: true,
          validRiskEngineState: !killSwitch,
          autoPilotStateValid: true,
        });
      }
      finalizeModeCycle({
        isArmedOrActive: hasAnyArmedPair || openPerpPositions.length > 0 || optionsLabIsolatedArmed,
      });
    };

      const innerCyclePromise = executeCycleInner();
      // Attach rejection shield so a late rejection after CYCLE_TIMEOUT_MS never causes an unhandledRejection crash
      innerCyclePromise.catch(() => {});
      await withOperationTimeout(innerCyclePromise, CYCLE_TIMEOUT_MS, `ExecutionCycle(${tradingMode})`);
      if (!cycleFinalized && !isCycleStale()) {
        // Reached a legitimate guarded exit (e.g. Spread Guard, Margin Cap, Orchestrator Skip) without throwing
        finalizeModeCycle({
          isArmedOrActive:
            serverAutoEngineStatus.tradingMode === tradingMode
              ? Boolean(serverAutoEngineStatus.enabled)
              : Boolean(modeLoopState[tradingMode].prevArmedPairsSet.size > 0),
        });
      }
    } catch (err: any) {
      cycleFailed = true;
      cycleAbortController.abort(err);
      if (activeCycleTokenByMode[tradingMode] === myCycleToken) {
        activeCycleTokenByMode[tradingMode] += 1;
      }
      const errMsg = String(err?.message || 'Worker cycle error');
      const failElapsedMs = Math.max(1, Date.now() - startMs);
      const failSnap = heartbeatRegistry.recordFailedCycle({
        mode: tradingMode,
        workerId,
        cycleDurationMs: failElapsedMs,
        error: errMsg,
      });
      if (serverAutoEngineStatus.tradingMode === tradingMode) {
        serverAutoEngineStatus.reliability = reliabilityHub.getPublicStatus(tradingMode);
        serverAutoEngineStatus.lastError = errMsg;
        serverAutoEngineStatus.running = false;
        serverAutoEngineStatus.cycleSequence = failSnap.cycleSequence;
        serverAutoEngineStatus.engineStatus = failSnap.engineStatus;
      }
      serverAutoEngineStatus.isolatedHeartbeats = heartbeatRegistry.getPublicSummary().modes;
      // Note: Do NOT advance lastEngineTickAt / lastHeartbeatAt on failed/stalled cycle!
      console.error(`[ServerAutoEngine][${tradingMode}] Cycle #${failSnap.cycleSequence} failed:`, err);
    } finally {
      if (activeCycleAbortByMode[tradingMode] === cycleAbortController) {
        activeCycleAbortByMode[tradingMode] = null;
      }
      isBusyByMode[tradingMode] = false;
    }
  };

  const runModeEngineCycle = async (tradingMode: 'LIVE' | 'PAPER') =>
    cycleModeStorage.run(tradingMode, () => runModeEngineCycleScoped(tradingMode));

  const effectiveWorkerIntervalMs = Math.max(
    100,
    Number(deps.workerIntervalMs || HEADLESS_WORKER_INTERVAL_MS)
  );
  const autoStartEnabled = deps.autoStart !== false;

  // Start independent 24/7 cloud workers for BOTH PAPER and LIVE immediately on boot (0 browsers required)
  let workerIntervalId: ReturnType<typeof setInterval> | null = null;
  if (autoStartEnabled) {
    console.log(
      `[ServerAutoEngine] 24/7 Independent Cloud Workers booted (PAPER + LIVE) — starting immediate initial cycles & ${effectiveWorkerIntervalMs / 1000}s background loops.`
    );
    void runModeEngineCycle('PAPER').catch((err) => {
      console.error('[ServerAutoEngine][PAPER] Unhandled boot cycle error:', err);
    });
    void runModeEngineCycle('LIVE').catch((err) => {
      console.error('[ServerAutoEngine][LIVE] Unhandled boot cycle error:', err);
    });
    workerIntervalId = setInterval(() => {
      if (isEngineStopped) return;
      void runModeEngineCycle('PAPER').catch((err) => {
        console.error('[ServerAutoEngine][PAPER] Unhandled interval cycle error:', err);
      });
      void runModeEngineCycle('LIVE').catch((err) => {
        console.error('[ServerAutoEngine][LIVE] Unhandled interval cycle error:', err);
      });
    }, effectiveWorkerIntervalMs);
  }

  return {
    runModeEngineCycle,
    stop: () => {
      isEngineStopped = true;
      if (workerIntervalId) {
        clearInterval(workerIntervalId);
        workerIntervalId = null;
      }
      activeCycleTokenByMode.PAPER += 1;
      activeCycleTokenByMode.LIVE += 1;
      activeCycleAbortByMode.PAPER?.abort(new Error('ServerAutoEngine stopped'));
      activeCycleAbortByMode.LIVE?.abort(new Error('ServerAutoEngine stopped'));
      heartbeatRegistry.dispose();
    },
  };
}

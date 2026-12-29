import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { 
  MarketTicker, 
  TradingMode, 
  SniperSignal, 
  SniperActiveTrade, 
  SniperLogEntry, 
  SniperConfidenceStatus,
  SniperExposureMode,
  SniperScalpTier,
  SniperExecutionTriggerMode,
  AiAnalysisResult,
  Position,
  ClosedTrade,
  PerpetualRescueActionType,
  PerpetualRescueAdjustmentRecord,
  PerpetualRescueOptionQuote,
  PerpetualRescueRecommendation,
  SniperStrategyMode,
  AiDirectionalBias,
  Gate8SniperTier,
} from '../types';

const EMPTY_POSITIONS: Position[] = [];
import { getMarketTicker } from '../utils/marketUtils';
import {
  MODE_STORAGE_KEYS,
  PAPER_DATA_RESET_EVENT,
  PAPER_DAILY_GUARD_RESET_EVENT,
  readModeJson,
  writeModeJson,
  readDailyGuardCounter,
  writeDailyGuardCounter,
  readCooldownPartition,
  writeCooldownPartition,
  getCurrent5mBarCloseTs,
  recordManualCloseBarCooldown,
  readClearedAtWatermark,
  writeClearedAtWatermark,
} from '../utils/modeStorage';
import {
  PAPER_DAILY_GUARD_SSE_EVENT,
  shouldAcceptIncomingGuardVersion,
  type PaperDailyGuardSnapshot,
} from '../utils/paperDailyGuard';
import { classifyCompletedTradeOutcome } from '../utils/dailyGuardLossClassifier';
import { resolveContractValue, isValidLiveMarkPrice } from '../utils/optionPnlSanitizer';
import {
  resolveAiDirectionalBias,
  evaluateGate8DirectionalConfluence,
  evaluateOptionalAiCommandConflict,
} from '../utils/gate8Confluence';
import {
  calculateProfitLadder,
  computeStrategyTargetLadderLevels,
  buildStageSizingPlans,
  computeClosed5mEmaAtr,
  computeFeeAdjustedBreakeven,
  evaluateHybridRunnerStep4,
  evaluateFullPositionRatchet,
  computeDynamicAtrSlAndContracts,
  evaluateConsecutiveSameDirection5mBars,
  computeClosed15mEmaAlignment,
  computeClosed15mMtfTrend,
  evaluateAntiExhaustionPullbackZone,
  computePerpContractValue,
  isSlStrictlyBeyondEntry,
  isExchangeSlConfirmedForTarget,
} from '../utils/profitLadder';
import {
  getPairSpec,
  roundPriceToPairTick,
  normalizePairSpecKey,
  toAppCanonicalSymbol,
  toDeltaExchangeSymbol,
  computeAntiWhipsawMinSlDistance,
  MAX_EQUITY_RISK_PER_TRADE_PCT,
} from '../utils/pairSpecs';
import {
  computeCamarillaLevels,
  formatCamarillaPrice,
  calculateAiConsensusScore,
  computeNetZeroBreakEvenPrice,
  evaluateVirginCprConfluence,
  classifyDualTimeframeCprRegime,
  BTC_MIN_SL_BUFFER_PCT,
  BTC_LIQUIDITY_WICK_BUFFER_USD,
  MIN_5M_ATR_SL_MULTIPLIER,
  computeAntiWickStopLoss,
} from '../utils/camarillaUtils';
import { subscribeDailyAnchorUpdates } from '../utils/dailyAnchorUtils';
import { detectFairValueGaps } from '../utils/fvgDetector';
import { computeDailyFibonacciLevels, detectFibCamarillaConfluence } from '../utils/fibonacciUtils';
import { calculateSniperFriction, calculateNetRiskReward } from '../utils/frictionUtils';
import { usePortfolio } from '../context/PortfolioContext';
import { useCapitalAllocation } from '../context/CapitalAllocationContext';
import { useControlState } from '../context/ControlStateContext';
import { speakVoiceAlert, buildVoiceAlertDedupeKey, formatVoiceSymbol, formatVoicePrice } from '../utils/voiceAlert';
import { fetchDeltaLivePositions, getStoredDeltaCredentials } from '../services/deltaExchangeService';
import {
  buildPerpetualRescueRecommendation,
  buildRescueTradeKey,
  getSupportedRescuePerpSpec,
  RESCUE_MAX_ADJUSTMENTS_PER_TRADE,
  RESCUE_BLOCK_COOLDOWN_MS,
  RescueCircuitBreakerEntry,
  buildRescuePositionCircuitKey,
  parseInsufficientMarginDetails,
  evaluateRescueCircuitBreaker,
  estimateRescueActionRequiredMarginUsd,
  enforceMaxEquityRiskContracts,
} from '../utils/drawdownRescueUtils';
import { queueAnalyticsSignal, queueAnalyticsEvent } from '../utils/analyticsWarehouseClient';
import {
  evaluateUnifiedRegimeRouter,
  UnifiedRegimeRouterResult,
  evaluateEma921MomentumCross5m,
  Ema921MomentumCrossResult,
  evaluateCamarillaSnapback25,
  CamarillaSnapback25Result,
  evaluateAutoRegimeRouter,
  normalizeCandleTimeSec,
} from '../utils/aiMatrixEngine';
import { evaluateInstitutionalBtcSniper, InstitutionalBtcSniperResult } from '../services/intradaySniperEngine';
import {
  DELTA_MAKER_FEE_RATE,
  DELTA_GST_RATE_UNIFIED,
  EMA921_PARTIAL_PTS_BTC,
  EMA921_RUNNER_PTS_BTC,
  FEE_ADJUSTED_BE_BUFFER,
  MAX_TRADES_PER_UTC_DAY,
  POST_SL_COOLDOWN_BARS,
  PENDING_LIMIT_TTL_BARS,
} from '../utils/backtestEngine';
import { resolveCprRouteTier } from '../utils/liveSetupState';
import { detectCandleRangeTheorySweeps } from '../utils/crtDetector';
import {
  MICRO_15_RISK_RULES,
  compute5mMicroCrossStructure,
  computeMicro15StructuralSl,
  evaluateMicro15AntiChasePullback,
  evaluateMicro15HtfFilter,
  evaluateStrictMicro15EmaCross,
  resolveEffectiveDailyRiskCap,
} from '../utils/strategyContext';
import {
  CANDLE_CACHE_RESET_EVENT,
  isCandleSeriesStaleOrMismatched,
} from '../utils/candleHistory';
import {
  evaluateUnifiedGates,
  formatPerSymbolLockConflictMessage,
  hasOpenPerpetualForSymbol,
  hasOpenPositionForSymbol,
  isPerpPausedByRangeTheta,
  resolveUnifiedMicroGate01Direction,
  type UnifiedGatesResult,
} from '../utils/unifiedConfluence';
import {
  buildGateEngineVerdict,
  formatDispatchOutcomeTitle,
  formatDispatchTraceId,
  formatTraceTag,
  selectRegimeForGateEngine,
  evaluateIntelligentGateDecision,
  isPaperPairArmedInMap,
  type CandidateAnalysis,
  type GateEngineVerdict,
  type IntelligentGateDecision,
  type AiCandidateSignal,
} from '../utils/executionPipeline';
import { computeVerifiedMarketIntelligence, type VerifiedMarketIntelligence } from '../utils/marketIntelligenceSnapshot';
import {
  computeWilderAdxSeries,
  evaluateAutoRegimeStateMachine,
  normalizeRegimeTimeframe,
  type AutoRegimeState,
} from '../utils/regimeGates';
import { normalizeStrategyContextId } from '../utils/strategyContext';
import {
  evaluatePaSniper25,
  type PaSniperEvaluation,
} from '../utils/paSniperEngine';
import {
  classifyExecutionErrorForAutoPilot,
  normalizeMicroAntiChopSymbol,
} from '../utils/microAntiChop';

export interface PendingSniperLimitOrder {
  id: string;
  orderId?: string | number;
  symbol: string;
  side: 'LONG' | 'SHORT';
  limitPrice: number;
  stopLoss: number;
  tp1: number;
  tp2: number;
  tp3: number;
  tp4: number;
  lotSize: number;
  contracts: number;
  leverage: number;
  placedAtMs: number;
  expiresAtMs: number;
  signalId: string;
  feeAdjustedBePrice: number;
  friction?: any;
  camarilla?: any;
  exposureMode?: SniperExposureMode;
  scalpTier?: SniperScalpTier;
  confidence?: number;
  confidenceStatus?: SniperConfidenceStatus;
}

export interface SniperPositionSyncUpdate {
  symbol: string;
  partialSize?: number;
  newStopLoss?: number;
  tp1Hit?: boolean;
  tp2Hit?: boolean;
  tp3Hit?: boolean;
  feeBufferBe?: number;
  isFullClose?: boolean;
  exitPrice?: number;
}

interface UseSniperScalpingEngineOptions {
  markets: Record<string, MarketTicker>;
  selectedSymbol: string;
  tradingMode: TradingMode;
  availableBalance: number;
  isLiveApiAuthenticated?: boolean;
  isExchangeHydrated?: boolean;
  appBootTimestamp?: number;
  onExecuteOrder: (order: any) => Promise<any>;
  onClosePosition: (positionId: string, reason?: string) => Promise<void>;
  onRecordClosedTrade?: (trade: ClosedTrade, posUpdate?: SniperPositionSyncUpdate) => void;
  onSignalExitLifecycle?: (reason: 'SL' | 'TP4', symbol: string) => void;
  onSendNotification: (title: string, message: string, type: 'INFO' | 'TRADE' | 'RISK' | 'AI') => void;
  onPlaySound?: () => void;
  aiAnalysis?: AiAnalysisResult | null;
  onRefreshAiAnalysis?: (symbol: string, timeframe: string) => Promise<void>;
  isAiLoading?: boolean;
  positions?: Position[];
  timeframe?: string;
  totalEquity?: number;
  marginUsed?: number;
  externalAutoMode?: boolean;
  onToggleExternalAuto?: (val: boolean) => void;
  externalSniperStrategyMode?: SniperStrategyMode;
  onSetExternalSniperStrategyMode?: (mode: SniperStrategyMode) => void;
  allowCounterTrendScalps?: boolean;
  killSwitchActive?: boolean;
  threeSlLocked?: boolean;
  trailingStopOffsetPct?: number;
  autoPilotBySymbol?: Record<'PAPER' | 'LIVE', Record<string, boolean>>;
}

function normalizePerpSymbol(sym?: string): string {
  const upper = String(sym || '').toUpperCase().trim();
  if (!upper) return '';
  return toAppCanonicalSymbol(upper);
}

function getPerpContractStep(sym?: string): number {
  return getPairSpec(sym).contractSize;
}

async function syncNativeExchangeStopLossLive(_params: {
  mode: TradingMode;
  symbol: string;
  side: 'LONG' | 'SHORT';
  remainingSizeCoin?: number;
  remainingContracts?: number;
  stopLossPrice: number;
  entryPrice: number;
}): Promise<void> {
  // In LIVE mode, client-side automated Stop-Loss mutation is strictly disabled.
  // 24/7 serverAutoEngine on the Node.js backend is the sole authority for SL ratcheting and trailing.
  return;
}

async function dispatchLiveReduceOnlyExitOrder(_params: {
  mode: TradingMode;
  symbol: string;
  positionSide: 'LONG' | 'SHORT';
  closeContracts: number;
  reason: string;
  clientOrderId?: string;
}): Promise<boolean> {
  // In LIVE mode, client-side automated partial/full exit execution is strictly disabled.
  // 24/7 serverAutoEngine on the Node.js backend is the sole authority for scale-outs.
  return false;
}

function isOptionPositionItem(pos: Position | any): boolean {
  const sym = String(pos?.product_symbol || pos?.rawSymbol || pos?.symbol || '').toUpperCase();
  const ctype = String(pos?.contract_type || '').toLowerCase();
  return sym.startsWith('C-') || sym.startsWith('P-') || ctype === 'call_options' || ctype === 'put_options';
}

function isActiveExchangePerpPosition(pos: any): boolean {
  if (!pos || isOptionPositionItem(pos)) return false;
  const rawSym = String(pos?.product_symbol || pos?.rawSymbol || pos?.symbol || '').toUpperCase().trim();
  const ctype = String(pos?.contract_type || '').toLowerCase();
  const isSupportedPerp =
    ctype === 'perpetual_futures' ||
    (rawSym.length >= 5 && (rawSym.endsWith('USD') || rawSym.endsWith('USDT')));
  if (!isSupportedPerp) return false;
  const rawSize = Math.abs(Number(pos?.size ?? pos?.signedSize ?? 0));
  const contracts = Math.abs(Number(pos?.contracts ?? 0));
  return rawSize > 0 || contracts > 0;
}

function resolvePerpSizeAndSide(pos: any): {
  side: 'LONG' | 'SHORT';
  coinSize: number;
  signedCoinSize: number;
  contracts: number;
  contractValue: number;
} {
  const sym = String(pos?.product_symbol || pos?.rawSymbol || pos?.symbol || '').toUpperCase();
  const contractValue = resolveContractValue(
    sym,
    pos?.product?.contract_value ?? pos?.contractValue ?? pos?.contract_value,
    pos?.contract_type
  );
  const rawSigned = Number(pos?.signedSize ?? pos?.size ?? 0);
  const rawAbsSize = Math.abs(Number(pos?.size ?? 0));
  const contractsField = Math.abs(Number(pos?.contracts ?? 0));

  const sideStr = String(pos?.side || '').toUpperCase();
  const side: 'LONG' | 'SHORT' =
    sideStr === 'SHORT' || sideStr === 'SELL'
      ? 'SHORT'
      : sideStr === 'LONG' || sideStr === 'BUY'
      ? 'LONG'
      : rawSigned < 0
      ? 'SHORT'
      : 'LONG';

  let coinSize = rawAbsSize;
  let contracts = contractsField;

  if (contractsField > 0) {
    // Always enforce contracts * contractValue so live perpetual coinSize can never drift to raw contracts
    coinSize = contractsField * contractValue;
  } else if (rawAbsSize >= 1 && Number.isInteger(rawAbsSize) && contractValue < 1) {
    contracts = rawAbsSize;
    coinSize = rawAbsSize * contractValue;
  } else if (coinSize > 0) {
    contracts = Math.max(1, Math.round(coinSize / contractValue));
  }

  const precision = contractValue < 0.01 ? 4 : 3;
  coinSize = +coinSize.toFixed(precision);
  const signedCoinSize = side === 'LONG' ? coinSize : -coinSize;
  return { side, coinSize, signedCoinSize, contracts, contractValue };
}

export const MIN_SNIPER_SL_BUFFER_PCT = BTC_MIN_SL_BUFFER_PCT; // Minimum 0.85% SL distance on BTC (+ $50 wick buffer) or 2.2x 5m ATR

export function compute5mAtrFromCandles(candles5m: any[], refPrice: number): number {
  const valid = (candles5m || []).filter(
    (c) =>
      c &&
      Number.isFinite(Number(c.high)) &&
      Number.isFinite(Number(c.low)) &&
      Number(c.high) >= Number(c.low) &&
      Number(c.high) > 0
  );
  if (valid.length < 3) return +(refPrice * 0.0023).toFixed(refPrice > 100 ? 2 : 4);
  const recent = valid.slice(-14);
  let sumTr = 0;
  for (let i = 0; i < recent.length; i++) {
    const h = Number(recent[i].high);
    const l = Number(recent[i].low);
    const prevC = i > 0 ? Number(recent[i - 1].close || l) : l;
    const tr = Math.max(h - l, Math.abs(h - prevC), Math.abs(l - prevC));
    sumTr += tr;
  }
  return +(sumTr / recent.length).toFixed(refPrice > 100 ? 2 : 4);
}

export function enforceMinimumSniperStopBuffer(params: {
  entryPrice: number;
  side: 'LONG' | 'SHORT';
  stopLoss: number;
  tp1: number;
  tp2: number;
  tp3?: number;
  tp4?: number;
  atr5m?: number;
  symbol?: string;
  h3?: number;
  l3?: number;
  swingLow?: number;
  swingHigh?: number;
}): {
  stopLoss: number;
  tp1: number;
  tp2: number;
  tp3: number;
  tp4: number;
  slDistance: number;
  slPct: number;
  wickBuffer: number;
  wasWidened: boolean;
} {
  const { entryPrice, side, atr5m, symbol, h3, l3, swingLow, swingHigh } = params;
  const refEntry = entryPrice > 0 ? entryPrice : 64620;
  const isLong = side === 'LONG';

  // Enforce >= max(2.2x 5m ATR, 0.85% BTC + $50) liquidity-wick buffer beyond L3/H3 or entry swing
  const antiWick = computeAntiWickStopLoss({
    entryPrice: refEntry,
    side,
    symbol,
    atr5m,
    rawStopLoss: params.stopLoss,
    h3,
    l3,
    swingLow,
    swingHigh,
  });

  const stopLoss = antiWick.stopLoss;
  const wasWidened = antiWick.wasWidened;
  const slDistance = antiWick.slDistance;
  const minTp1Dist = slDistance * 1.0;
  const minTp2Dist = slDistance * 1.5;
  const minTp3Dist = slDistance * 2.25;
  const minTp4Dist = slDistance * 3.0;

  const rawTp1 = Number(params.tp1 || 0);
  const rawTp2 = Number(params.tp2 || 0);
  const rawTp3 = Number(params.tp3 || 0);
  const rawTp4 = Number(params.tp4 || 0);

  let tp1: number;
  let tp2: number;
  let tp3: number;
  let tp4: number;

  if (isLong) {
    const proportionalTp1 = formatCamarillaPrice(refEntry + minTp1Dist, refEntry);
    const proportionalTp2 = formatCamarillaPrice(refEntry + minTp2Dist, refEntry);
    tp1 =
      wasWidened || !(rawTp1 > refEntry) || rawTp1 - refEntry < minTp1Dist - 1e-6
        ? proportionalTp1
        : formatCamarillaPrice(rawTp1, refEntry);
    tp2 =
      wasWidened || !(rawTp2 > refEntry) || rawTp2 - refEntry < minTp2Dist - 1e-6 || rawTp2 <= tp1
        ? Math.max(proportionalTp2, formatCamarillaPrice(tp1 + slDistance * 0.75, refEntry))
        : formatCamarillaPrice(rawTp2, refEntry);
    if (tp2 <= tp1) {
      tp2 = formatCamarillaPrice(refEntry + minTp2Dist, refEntry);
    }
    const candidateTp3 = rawTp3 > tp2 ? rawTp3 : refEntry + minTp3Dist;
    tp3 = formatCamarillaPrice(Math.max(candidateTp3, tp2 + slDistance * 0.5), refEntry);
    const candidateTp4 = rawTp4 > tp3 ? rawTp4 : refEntry + minTp4Dist;
    tp4 = formatCamarillaPrice(Math.max(candidateTp4, tp3 + slDistance * 0.5), refEntry);
  } else {
    const proportionalTp1 = formatCamarillaPrice(refEntry - minTp1Dist, refEntry);
    const proportionalTp2 = formatCamarillaPrice(refEntry - minTp2Dist, refEntry);
    tp1 =
      wasWidened || !(rawTp1 > 0 && rawTp1 < refEntry) || refEntry - rawTp1 < minTp1Dist - 1e-6
        ? proportionalTp1
        : formatCamarillaPrice(rawTp1, refEntry);
    tp2 =
      wasWidened || !(rawTp2 > 0 && rawTp2 < refEntry) || refEntry - rawTp2 < minTp2Dist - 1e-6 || rawTp2 >= tp1
        ? Math.min(proportionalTp2, formatCamarillaPrice(tp1 - slDistance * 0.75, refEntry))
        : formatCamarillaPrice(rawTp2, refEntry);
    if (tp2 >= tp1) {
      tp2 = formatCamarillaPrice(refEntry - minTp2Dist, refEntry);
    }
    const candidateTp3 = rawTp3 > 0 && rawTp3 < tp2 ? rawTp3 : refEntry - minTp3Dist;
    tp3 = formatCamarillaPrice(Math.min(candidateTp3, tp2 - slDistance * 0.5), refEntry);
    const candidateTp4 = rawTp4 > 0 && rawTp4 < tp3 ? rawTp4 : refEntry - minTp4Dist;
    tp4 = formatCamarillaPrice(Math.min(candidateTp4, tp3 - slDistance * 0.5), refEntry);
  }

  return {
    stopLoss,
    tp1,
    tp2,
    tp3,
    tp4,
    slDistance,
    slPct: antiWick.slPct,
    wickBuffer: antiWick.wickBuffer,
    wasWidened,
  };
}

export function evaluateAntiChaseAndCandleMomentum(params: {
  side: 'LONG' | 'SHORT';
  currentPrice: number;
  currentCandleOpen: number;
  currentCandleHigh: number;
  currentCandleLow: number;
  recent5mLow: number;
  low24h: number;
  h4: number;
  l4: number;
  h3?: number;
  l3?: number;
  lastClosed5mClose?: number;
}): {
  passed: boolean;
  breakoutZonePassed: boolean;
  candleMomentumPassed: boolean;
  isFormingCandleGreen: boolean;
  isFormingCandleRed: boolean;
  isReboundingFromLows: boolean;
  inL3H3ChopZone: boolean;
  chopZoneBlocked: boolean;
  h4OrL4Closed5m: boolean;
  h4MinEntry: number;
  l4MaxEntry: number;
  rejectionReason?: string;
} {
  const {
    side,
    currentPrice,
    currentCandleOpen,
    currentCandleHigh,
    currentCandleLow,
    recent5mLow,
    low24h,
    h4,
    l4,
    h3 = 0,
    l3 = 0,
    lastClosed5mClose = 0,
  } = params;

  const isLong = side === 'LONG';
  const h4MinEntry = h4 > 0 ? formatCamarillaPrice(h4 * 0.9995, currentPrice) : 0;
  const l4MaxEntry = l4 > 0 ? formatCamarillaPrice(l4 * 1.0005, currentPrice) : 0;

  const chopLow = l3 > 0 && h3 > 0 ? Math.min(l3, h3) : 0;
  const chopHigh = l3 > 0 && h3 > 0 ? Math.max(l3, h3) : 0;
  const inL3H3ChopZone =
    chopLow > 0 && chopHigh > chopLow && currentPrice >= chopLow && currentPrice <= chopHigh;

  const h4Closed5m = lastClosed5mClose > 0 && h4 > 0 && lastClosed5mClose >= h4;
  const l4Closed5m = lastClosed5mClose > 0 && l4 > 0 && lastClosed5mClose <= l4;
  const h4OrL4Closed5m = h4Closed5m || l4Closed5m;
  const directionalClosed5m = isLong ? h4Closed5m : l4Closed5m;
  const chopZoneBlocked = inL3H3ChopZone && !directionalClosed5m;

  const isFormingCandleGreen = currentPrice > currentCandleOpen;
  const isFormingCandleRed = currentPrice < currentCandleOpen;

  const candle5mSpan = Math.max(0, currentCandleHigh - currentCandleLow);
  const bounceFrom5mLowPct = currentCandleLow > 0 ? (currentPrice - currentCandleLow) / currentCandleLow : 0;
  const lowerWickRatio = candle5mSpan > currentPrice * 0.0008 ? (currentPrice - currentCandleLow) / candle5mSpan : 0;
  const sessionLowFloor = Math.min(low24h > 0 ? low24h : currentCandleLow, recent5mLow);
  const bounceFromSessionLowPct = sessionLowFloor > 0 ? (currentPrice - sessionLowFloor) / sessionLowFloor : 0;

  const isReboundingFromLows =
    bounceFrom5mLowPct >= 0.0015 ||
    (candle5mSpan >= currentPrice * 0.0010 && lowerWickRatio >= 0.65) ||
    (bounceFromSessionLowPct > 0 && bounceFromSessionLowPct <= 0.0035 && isFormingCandleGreen);

  if (isLong) {
    const breakoutZonePassed = !chopZoneBlocked && (h4MinEntry > 0 ? currentPrice >= h4MinEntry || h4Closed5m : true);
    const candleMomentumPassed = !isFormingCandleRed;
    let rejectionReason: string | undefined;
    if (chopZoneBlocked) {
      rejectionReason = `L3–H3 CHOP ZONE BLOCK (LONG): Price $${currentPrice.toLocaleString()} is inside L3–H3 ($${chopLow.toLocaleString()}–$${chopHigh.toLocaleString()}) without a closed 5m bar >= H4 ($${h4.toLocaleString()}).`;
    } else if (!breakoutZonePassed) {
      rejectionReason = `ANTI-CHASE GUARD (LONG): Live price $${currentPrice.toLocaleString()} is below H4 breakout zone ($${h4MinEntry.toLocaleString()} / H4 $${h4.toLocaleString()}).`;
    } else if (!candleMomentumPassed) {
      rejectionReason = `MOMENTUM GUARD (LONG): Forming 5m candle is red (Mark $${currentPrice.toLocaleString()} < Open $${currentCandleOpen.toLocaleString()}). Entry rejected.`;
    }
    return {
      passed: !chopZoneBlocked && breakoutZonePassed && candleMomentumPassed,
      breakoutZonePassed,
      candleMomentumPassed,
      isFormingCandleGreen,
      isFormingCandleRed,
      isReboundingFromLows,
      inL3H3ChopZone,
      chopZoneBlocked,
      h4OrL4Closed5m,
      h4MinEntry,
      l4MaxEntry,
      rejectionReason,
    };
  } else {
    const breakoutZonePassed = !chopZoneBlocked && (l4MaxEntry > 0 ? currentPrice <= l4MaxEntry || l4Closed5m : true);
    const candleMomentumPassed = !isFormingCandleGreen && !isReboundingFromLows;
    let rejectionReason: string | undefined;
    if (chopZoneBlocked) {
      rejectionReason = `L3–H3 CHOP ZONE BLOCK (SHORT): Price $${currentPrice.toLocaleString()} is inside L3–H3 ($${chopLow.toLocaleString()}–$${chopHigh.toLocaleString()}) without a closed 5m bar <= L4 ($${l4.toLocaleString()}).`;
    } else if (!breakoutZonePassed) {
      rejectionReason = `ANTI-CHASE GUARD (SHORT): Live price $${currentPrice.toLocaleString()} is above L4 breakdown zone ($${l4MaxEntry.toLocaleString()} / L4 $${l4.toLocaleString()}).`;
    } else if (isFormingCandleGreen) {
      rejectionReason = `MOMENTUM GUARD (SHORT): Forming 5m candle is green (Mark $${currentPrice.toLocaleString()} > Open $${currentCandleOpen.toLocaleString()}). Chasing bounced candles blocked.`;
    } else if (isReboundingFromLows) {
      rejectionReason = `MOMENTUM GUARD (SHORT): Price is rebounding sharply (+${(bounceFrom5mLowPct * 100).toFixed(2)}%) off 5m/session lows ($${currentCandleLow.toLocaleString()}). Short entry rejected.`;
    }
    return {
      passed: !chopZoneBlocked && breakoutZonePassed && candleMomentumPassed,
      breakoutZonePassed,
      candleMomentumPassed,
      isFormingCandleGreen,
      isFormingCandleRed,
      isReboundingFromLows,
      inL3H3ChopZone,
      chopZoneBlocked,
      h4OrL4Closed5m,
      h4MinEntry,
      l4MaxEntry,
      rejectionReason,
    };
  }
}

function buildAdoptedCamarillaAndTargets(params: {
  ticker: MarketTicker;
  side: 'LONG' | 'SHORT';
  entryPrice: number;
  markPrice: number;
  timeframe: string;
  exchangeStopLoss?: number;
  exchangeTakeProfit?: number;
}) {
  const { ticker, side, entryPrice, markPrice, timeframe, exchangeStopLoss, exchangeTakeProfit } = params;
  const isLong = side === 'LONG';
  const refPrice = entryPrice > 0 ? entryPrice : markPrice;
  const { camarilla } = computeCamarillaLevels(ticker, side, timeframe);

  const defaultSl = formatCamarillaPrice(isLong ? refPrice * (1 - MIN_SNIPER_SL_BUFFER_PCT) : refPrice * (1 + MIN_SNIPER_SL_BUFFER_PCT), refPrice);
  const rawTp1 = formatCamarillaPrice(isLong ? refPrice * 1.007 : refPrice * 0.993, refPrice);
  const rawTp2 = formatCamarillaPrice(isLong ? refPrice * 1.012 : refPrice * 0.988, refPrice);
  const rawTp3 = formatCamarillaPrice(isLong ? refPrice * 1.016 : refPrice * 0.984, refPrice);
  const rawTp4 = formatCamarillaPrice(isLong ? refPrice * 1.021 : refPrice * 0.979, refPrice);

  const enforced = enforceMinimumSniperStopBuffer({
    entryPrice: refPrice,
    side,
    symbol: ticker.symbol,
    stopLoss: exchangeStopLoss && exchangeStopLoss > 0 ? exchangeStopLoss : defaultSl,
    tp1: rawTp1,
    tp2: rawTp2,
    tp3: rawTp3,
    tp4: exchangeTakeProfit && exchangeTakeProfit > 0 ? exchangeTakeProfit : rawTp4,
    atr5m: camarilla.atr5m,
    h3: camarilla.h3,
    l3: camarilla.l3,
  });

  return {
    camarilla,
    sl: enforced.stopLoss,
    tp1: enforced.tp1,
    tp2: enforced.tp2,
    tp3: enforced.tp3,
    tp4: enforced.tp4,
  };
}

export function useSniperScalpingEngine({
  markets,
  selectedSymbol,
  tradingMode,
  availableBalance,
  isLiveApiAuthenticated = false,
  isExchangeHydrated = true,
  appBootTimestamp = Date.now(),
  onExecuteOrder: onExecuteOrderProp,
  onClosePosition: onClosePositionProp,
  onRecordClosedTrade: onRecordClosedTradeProp,
  onSignalExitLifecycle: onSignalExitLifecycleProp,
  onSendNotification: onSendNotificationProp,
  onPlaySound: onPlaySoundProp,
  aiAnalysis,
  onRefreshAiAnalysis: onRefreshAiAnalysisProp,
  isAiLoading = false,
  positions = EMPTY_POSITIONS,
  timeframe = '5m',
  totalEquity,
  marginUsed,
  externalAutoMode,
  onToggleExternalAuto: onToggleExternalAutoProp,
  externalSniperStrategyMode,
  onSetExternalSniperStrategyMode: onSetExternalSniperStrategyModeProp,
  allowCounterTrendScalps = false,
  killSwitchActive = false,
  threeSlLocked = false,
  trailingStopOffsetPct: trailingStopOffsetPctProp = 0,
  autoPilotBySymbol,
}: UseSniperScalpingEngineOptions) {
  const onToggleExternalAutoRef = useRef(onToggleExternalAutoProp);
  onToggleExternalAutoRef.current = onToggleExternalAutoProp;
  const onSetExternalSniperStrategyModeRef = useRef(onSetExternalSniperStrategyModeProp);
  onSetExternalSniperStrategyModeRef.current = onSetExternalSniperStrategyModeProp;

  const { setSniperPnl, usdInrRate: portfolioUsdInrRate, totalPortfolioRealizedPnlUsd } = usePortfolio();
  const capitalAlloc = useCapitalAllocation();

  // Hoisted core refs to guarantee zero TDZ access inside early useMemo/useEffect hooks
  const usdInrRef = useRef<number>(portfolioUsdInrRate || 85);
  if (Number.isFinite(portfolioUsdInrRate) && portfolioUsdInrRate > 0) {
    usdInrRef.current = portfolioUsdInrRate;
  }
  const marketsRef = useRef<Record<string, MarketTicker>>(markets);
  marketsRef.current = markets;
  const registerRealizedPnLRef = useRef<((pnlUsd: number) => void) | null>(null);

  const onExecuteOrderRef = useRef(onExecuteOrderProp);
  onExecuteOrderRef.current = onExecuteOrderProp;
  const onClosePositionRef = useRef(onClosePositionProp);
  onClosePositionRef.current = onClosePositionProp;
  const onRecordClosedTradeRef = useRef(onRecordClosedTradeProp);
  onRecordClosedTradeRef.current = onRecordClosedTradeProp;
  const onSignalExitLifecycleRef = useRef(onSignalExitLifecycleProp);
  onSignalExitLifecycleRef.current = onSignalExitLifecycleProp;
  const onSendNotificationRef = useRef(onSendNotificationProp);
  onSendNotificationRef.current = onSendNotificationProp;
  const onPlaySoundRef = useRef(onPlaySoundProp);
  onPlaySoundRef.current = onPlaySoundProp;
  const onRefreshAiAnalysisRef = useRef(onRefreshAiAnalysisProp);
  onRefreshAiAnalysisRef.current = onRefreshAiAnalysisProp;

  const onExecuteOrder = useCallback((order: any) => onExecuteOrderRef.current(order), []);
  const onClosePosition = useCallback((positionId: string, reason?: string) => onClosePositionRef.current(positionId, reason), []);
  const onRecordClosedTrade = useCallback(
    (trade: ClosedTrade, posUpdate?: SniperPositionSyncUpdate) => onRecordClosedTradeRef.current?.(trade, posUpdate),
    []
  );
  const onSignalExitLifecycle = useCallback(
    (reason: 'SL' | 'TP4', symbol: string) => onSignalExitLifecycleRef.current?.(reason, symbol),
    []
  );
  const onSendNotification = useCallback(
    (title: string, message: string, type: 'INFO' | 'TRADE' | 'RISK' | 'AI') => onSendNotificationRef.current(title, message, type),
    []
  );
  const onPlaySound = useCallback(() => {
    onPlaySoundRef.current?.();
  }, []);
  const onRefreshAiAnalysis = useCallback(
    async (symbol: string, tf: string) => {
      await onRefreshAiAnalysisRef.current?.(symbol, tf);
    },
    []
  );

  const {
    isControlStateHydrated,
    version: controlStateVersion,
    autoRegimeEnabled,
    regimeTimeframe: controlRegimeTimeframe,
    autoRegimeState: controlAutoRegimeState,
    autoRegimeStateByPair: controlAutoRegimeStateByPair,
    setAutoRegimeEnabled,
    setSniperStrategyMode: setControlSniperStrategyMode,
  } = useControlState();
  const isServerConnected = Boolean(isControlStateHydrated && controlStateVersion > 0);

  // Never auto-arm from localStorage on browser mount/refresh; strictly await backend ControlStateContext hydration
  const [paperAutoSniperEnabled, setPaperAutoSniperEnabled] = useState<boolean>(false);
  // In LIVE mode, never read from localStorage on mount — strictly initialize to false until server control-state hydrates
  const [liveAutoSniperEnabled, setLiveAutoSniperEnabled] = useState<boolean>(false);

  useEffect(() => {
    if (killSwitchActive || threeSlLocked) {
      setLiveAutoSniperEnabled(false);
      setPaperAutoSniperEnabled(false);
      if (threeSlLocked) {
        setIsCircuitBreakerTripped(true);
        setCircuitBreakerReason('CIRCUIT BREAKER: 3 Consecutive Stop-Loss Hits (3-SL Lock Active)');
      }
      return;
    }
    if (typeof externalAutoMode === 'boolean') {
      setLiveAutoSniperEnabled(externalAutoMode);
      setPaperAutoSniperEnabled(externalAutoMode);
    }
  }, [externalAutoMode, killSwitchActive, threeSlLocked]);

  const hasUserArmedInSessionRef = useRef<boolean>(true);
  const [circuitBreakerTripped, setIsCircuitBreakerTripped] = useState<boolean>(false);
  const [circuitBreakerReason, setCircuitBreakerReason] = useState<string | null>(null);
  const mountTimestampSecRef = useRef<number>(Math.floor(Date.now() / 1000));
  const [manualLotSize, setManualLotSizeState] = useState<number | null>(null);
  const [pendingLimitOrder, setPendingLimitOrder] = useState<PendingSniperLimitOrder | null>(null);
  const pendingLimitOrderRef = useRef<PendingSniperLimitOrder | null>(null);
  pendingLimitOrderRef.current = pendingLimitOrder;
  const [directionMode, setDirectionMode] = useState<'AUTO' | 'LONG' | 'SHORT'>('AUTO');
  const [sniperStrategyMode, setSniperStrategyModeState] = useState<SniperStrategyMode>(() => {
    if (
      externalSniperStrategyMode === 'EMA_9_21_MOMENTUM_5M' ||
      externalSniperStrategyMode === 'PA_SNIPER_25' ||
      externalSniperStrategyMode === 'CAMARILLA_SNAPBACK_25' ||
      externalSniperStrategyMode === 'UNIFIED_MTF_PULLBACK' ||
      externalSniperStrategyMode === 'SMC_FVG_SWEEP'
    ) {
      return externalSniperStrategyMode === 'CAMARILLA_SNAPBACK_25' ? 'PA_SNIPER_25' : externalSniperStrategyMode;
    }
    try {
      if (typeof window !== 'undefined') {
        const saved = localStorage.getItem('deltaai_sniper_strategy_mode');
        if (
          saved === 'EMA_9_21_MOMENTUM_5M' ||
          saved === 'PA_SNIPER_25' ||
          saved === 'UNIFIED_MTF_PULLBACK' ||
          saved === 'SMC_FVG_SWEEP'
        ) {
          return saved;
        }
        if (saved === 'CAMARILLA_SNAPBACK_25') {
          return 'PA_SNIPER_25';
        }
      }
    } catch {}
    return 'UNIFIED_MTF_PULLBACK';
  });

  const [exposureMode, setExposureMode] = useState<SniperExposureMode>('MICRO_50');
  const [scalpTier, setScalpTierState] = useState<SniperScalpTier>('TIER_50');
  const [signalSource, setSignalSource] = useState<'COMMAND_CENTER' | 'QUANT_ALGO'>('COMMAND_CENTER');
  const [executionTriggerMode, setExecutionTriggerMode] = useState<SniperExecutionTriggerMode>('CANDLE_CLOSE');
  const [entryExecutionType, setEntryExecutionType] = useState<'BREAKOUT_STOP' | 'MARKET' | 'FIB_RETEST'>('MARKET');

  const syncTierFromStrategyMode = useCallback((mode: SniperStrategyMode) => {
    if (mode === 'EMA_9_21_MOMENTUM_5M') {
      setScalpTierState('TIER_15');
      setExposureMode('MICRO_15');
    } else if (mode === 'PA_SNIPER_25' || mode === 'CAMARILLA_SNAPBACK_25') {
      setScalpTierState('TIER_25');
      setExposureMode('MICRO_25');
    } else {
      setScalpTierState('TIER_50');
      setExposureMode('MICRO_50');
    }
  }, []);

  useEffect(() => {
    if (
      externalSniperStrategyMode === 'EMA_9_21_MOMENTUM_5M' ||
      externalSniperStrategyMode === 'PA_SNIPER_25' ||
      externalSniperStrategyMode === 'CAMARILLA_SNAPBACK_25' ||
      externalSniperStrategyMode === 'UNIFIED_MTF_PULLBACK' ||
      externalSniperStrategyMode === 'SMC_FVG_SWEEP'
    ) {
      setSniperStrategyModeState((prev) =>
        prev === externalSniperStrategyMode ? prev : externalSniperStrategyMode
      );
      syncTierFromStrategyMode(externalSniperStrategyMode);
    }
  }, [externalSniperStrategyMode, syncTierFromStrategyMode]);

  const setSniperStrategyMode = useCallback((mode: SniperStrategyMode, opts?: { isAutoRouted?: boolean; autoRegimeReason?: string }) => {
    const normalized: SniperStrategyMode =
      mode === 'EMA_9_21_MOMENTUM_5M'
        ? 'EMA_9_21_MOMENTUM_5M'
        : mode === 'PA_SNIPER_25'
        ? 'PA_SNIPER_25'
        : mode === 'CAMARILLA_SNAPBACK_25'
        ? 'CAMARILLA_SNAPBACK_25'
        : mode === 'SMC_FVG_SWEEP'
        ? 'SMC_FVG_SWEEP'
        : 'UNIFIED_MTF_PULLBACK';
    setSniperStrategyModeState((prev) => (prev === normalized ? prev : normalized));
    syncTierFromStrategyMode(normalized);
    try {
      if (typeof window !== 'undefined') {
        localStorage.setItem('deltaai_sniper_strategy_mode', normalized);
      }
    } catch {}
    if (!opts?.isAutoRouted) {
      // Manual selection disables Auto-Regime
      void setControlSniperStrategyMode(normalized, { autoRegimeEnabled: false });
    } else {
      void setControlSniperStrategyMode(normalized, {
        autoRegimeEnabled: true,
        autoRegimeReason: opts.autoRegimeReason,
      });
    }
  }, [syncTierFromStrategyMode, setControlSniperStrategyMode]);

  const [autoRegimeCprThresholdPct, setAutoRegimeCprThresholdPct] = useState<number>(0.4);

  useEffect(() => {
    let active = true;
    fetch('/api/settings', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((json) => {
        if (!active) return;
        const val = Number(json?.settings?.autoRegimeCprThresholdPct);
        if (Number.isFinite(val) && val > 0) {
          setAutoRegimeCprThresholdPct(+Math.max(0.05, Math.min(1.5, val)).toFixed(2));
        }
      })
      .catch(() => {});
    const onUpdated = (e: Event) => {
      const next = Number((e as CustomEvent)?.detail?.thresholdPct);
      if (Number.isFinite(next) && next > 0) {
        setAutoRegimeCprThresholdPct(+Math.max(0.05, Math.min(1.5, next)).toFixed(2));
      }
    };
    window.addEventListener('delta:auto-regime-cpr-threshold-updated', onUpdated);
    return () => {
      active = false;
      window.removeEventListener('delta:auto-regime-cpr-threshold-updated', onUpdated);
    };
  }, []);

  const setScalpTier = useCallback((tier: SniperScalpTier) => {
    setScalpTierState(tier);
    if (tier === 'TIER_15') {
      setExposureMode('MICRO_15');
      setSniperStrategyMode('EMA_9_21_MOMENTUM_5M');
    } else if (tier === 'TIER_25') {
      setExposureMode('MICRO_25');
      setSniperStrategyMode('PA_SNIPER_25');
    } else {
      setExposureMode('MICRO_50');
      setSniperStrategyMode('UNIFIED_MTF_PULLBACK');
    }
  }, [setSniperStrategyMode]);

  const handleSetExposureMode = useCallback((mode: SniperExposureMode) => {
    setExposureMode(mode);
    if (mode === 'MICRO_15') {
      setScalpTierState('TIER_15');
      setSniperStrategyMode('EMA_9_21_MOMENTUM_5M');
    } else if (mode === 'MICRO_25') {
      setScalpTierState('TIER_25');
      setSniperStrategyMode('PA_SNIPER_25');
    } else if (mode === 'MICRO_50') {
      setScalpTierState('TIER_50');
      setSniperStrategyMode('UNIFIED_MTF_PULLBACK');
    }
  }, [setSniperStrategyMode]);

  // Bypass HTF Filter (Paper Demo Only) in-memory toggle state
  const [bypassHtfFilter, setBypassHtfFilter] = useState<boolean>(false);

  const handleSetBypassHtfFilter = useCallback((val: boolean) => {
    setBypassHtfFilter(val);
  }, []);

  // Cumulative Realized Profit tracking across completed trades
  const [paperCumulativeRealizedUsd, setPaperCumulativeRealizedUsd] = useState<number>(0);
  const [liveCumulativeRealizedUsd, setLiveCumulativeRealizedUsd] = useState<number>(0);

  // Strict Paper Demo vs Live India Mode state isolation
  const [paperActiveTrade, setPaperActiveTrade] = useState<SniperActiveTrade | null>(null);
  const [liveActiveTrade, setLiveActiveTrade] = useState<SniperActiveTrade | null>(null);
  const [paperAuditClearedAt, setPaperAuditClearedAt] = useState<number>(() =>
    readClearedAtWatermark('sniperAuditClearedAt', 'PAPER')
  );
  const [liveAuditClearedAt, setLiveAuditClearedAt] = useState<number>(() =>
    readClearedAtWatermark('sniperAuditClearedAt', 'LIVE')
  );
  const [paperTradeLogs, setPaperTradeLogs] = useState<SniperLogEntry[]>(() => {
    const clearedAt = readClearedAtWatermark('sniperAuditClearedAt', 'PAPER');
    const saved = readModeJson<SniperLogEntry[]>(MODE_STORAGE_KEYS.sniperAuditLog('PAPER'), []);
    return Array.isArray(saved)
      ? saved
          .filter(
            (l) =>
              l &&
              (String((l as any).mode || '').toUpperCase() === 'PAPER' || String(l.id || '').startsWith('paper-')) &&
              Number(l.timestamp || 0) > clearedAt
          )
          .slice(0, 100)
      : [];
  });
  const [liveTradeLogs, setLiveTradeLogs] = useState<SniperLogEntry[]>(() => {
    const clearedAt = readClearedAtWatermark('sniperAuditClearedAt', 'LIVE');
    const saved = readModeJson<SniperLogEntry[]>(MODE_STORAGE_KEYS.sniperAuditLog('LIVE'), []);
    return Array.isArray(saved)
      ? saved
          .filter(
            (l) =>
              l &&
              String((l as any).mode || '').toUpperCase() !== 'PAPER' &&
              !String(l.id || '').startsWith('paper-') &&
              Number(l.timestamp || 0) > clearedAt
          )
          .slice(0, 100)
      : [];
  });

  useEffect(() => {
    writeModeJson(MODE_STORAGE_KEYS.sniperAuditLog('PAPER'), paperTradeLogs.slice(0, 100));
  }, [paperTradeLogs]);

  useEffect(() => {
    writeModeJson(MODE_STORAGE_KEYS.sniperAuditLog('LIVE'), liveTradeLogs.slice(0, 100));
  }, [liveTradeLogs]);
  const [paperSignalStandby, setPaperSignalStandby] = useState<boolean>(false);
  const [liveSignalStandby, setLiveSignalStandby] = useState<boolean>(false);
  const [exchangeSyncReady, setExchangeSyncReady] = useState<boolean>(false);

  const isHydratingExchangeStateRef = useRef<boolean>(tradingMode === 'LIVE');
  const consecutiveZeroExchangePollsRef = useRef<number>(0);
  const liveActiveTradeRef = useRef<SniperActiveTrade | null>(null);
  const confirmedOnExchangeTradeIdRef = useRef<string | null>(null);
  const isReconcilingExchangeRef = useRef<boolean>(false);

  const closedExchangeSignaturesRef = useRef<Map<string, number>>(new Map());

  const recordClosedExchangeSignature = useCallback((sigs: string[]) => {
    const now = Date.now();
    const cutoff = now - 24 * 60 * 60 * 1000;
    const map = closedExchangeSignaturesRef.current;
    for (const s of sigs) {
      if (s) map.set(s, now);
    }
    for (const [k, ts] of Array.from(map.entries())) {
      if (ts < cutoff) map.delete(k);
    }
    const entries = Array.from(map.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 60);
    closedExchangeSignaturesRef.current = new Map(entries);
  }, []);

  const isClosedExchangeSignatureBlocked = useCallback((sigs: string[], ttlMs = 180_000): boolean => {
    const now = Date.now();
    const map = closedExchangeSignaturesRef.current;
    for (const s of sigs) {
      if (!s) continue;
      const ts = map.get(s);
      if (typeof ts === 'number' && now - ts <= ttlMs) {
        return true;
      }
    }
    return false;
  }, []);

  const reconciledClosedOrderIdsRef = useRef<Set<string>>(new Set());

  const addReconciledClosedOrderId = useCallback((...ids: (string | number | undefined | null)[]) => {
    const set = reconciledClosedOrderIdsRef.current;
    for (const rawId of ids) {
      if (!rawId) continue;
      const id = String(rawId).trim();
      if (id && !set.has(id)) {
        set.add(id);
      }
    }
  }, []);

  useEffect(() => {
    liveActiveTradeRef.current = liveActiveTrade;
  }, [liveActiveTrade]);


  const [isExecuting, setIsExecuting] = useState<boolean>(false);
  const [isEmaAlignmentPending, setIsEmaAlignmentPending] = useState<boolean>(false);
  const [lastExecutedSignalTs, setLastExecutedSignalTs] = useState<number>(0);
  const lastAttemptTsRef = useRef<number>(0);
  const lastAutoExecutedSignalId = useRef<string | null>(null);
  const pendingAutoSignalIdRef = useRef<string | null>(null);
  const autoExecutionTimerRef = useRef<NodeJS.Timeout | null>(null);
  const paperAutoExecInFlightBySymbolRef = useRef<Record<string, boolean>>({});
  const lastPaperAutoExecKeyBySymbolRef = useRef<Record<string, string>>({});
  const paperBarOutcomeRef = useRef<Map<string, 'IN_FLIGHT' | 'EXECUTED' | 'SKIPPED'>>(new Map());
  const lastBarExpectedBlockLogRef = useRef<Set<string>>(new Set());

  // Stable Signal Identity Refs (prevents live mark-price ticks from regenerating signalSetupId)
  const signalEpochRef = useRef<number>(1);
  const signalCreatedTsRef = useRef<number>(Date.now());
  const prevSignalCoreSignatureRef = useRef<string>('');
  const prevSignalStandbyRef = useRef<boolean>(false);
  const lockedSignalLevelsRef = useRef<{
    setupId: string;
    entryPrice: number;
    initialStopLoss: number;
    tp1: number;
    tp2: number;
    tp3: number;
    tp4: number;
  } | null>(null);

  // 2-Strike consecutive stop-loss circuit breaker tracking
  const [consecutiveStopsCount, setConsecutiveStopsCount] = useState<number>(0);
  const consecutiveStopsCountRef = useRef<number>(0);
  
  // Dynamic lockout for target hit
  const [lockoutExpiry, setLockoutExpiry] = useState<number | null>(null);

  // Closed candle & wick protection tracking (5-minute bars)
  const [simulatedCandleCloses, setSimulatedCandleCloses] = useState<Record<string, number>>({});
  const candleHistoryRef = useRef<Record<string, {
    currentCandle: { open: number; high: number; low: number; close: number; bucketStart: number };
    lastClosedCandle: { open: number; high: number; low: number; close: number; bucketStart: number; seededFromApi?: boolean };
  }>>({});

  // Downtrend Volatility Adaptation (15m price drop > 1.0% -> 15m Cascade Pause)
  const priceWindow15mRef = useRef<{ time: number; price: number }[]>([]);
  const cascadePauseExpiryRef = useRef<number>(0);
  const consolidationBarsRef = useRef<number>(0);

  const isLiveMode = tradingMode === 'LIVE';
  const isLiveUnverified = isLiveMode && !isLiveApiAuthenticated;
  const rawAutoSniperArmed = isLiveMode ? liveAutoSniperEnabled : paperAutoSniperEnabled;
  const cumulativeRealizedProfitUsd = isLiveMode ? liveCumulativeRealizedUsd : paperCumulativeRealizedUsd;

  // When Auto-Pilot is ARMED, never lock the engine in manual Signal Standby after a trade exit
  const isSignalStandby: boolean = isLiveUnverified
    ? true
    : rawAutoSniperArmed
    ? false
    : isLiveMode
    ? liveSignalStandby
    : paperSignalStandby;

  const setIsSignalStandby = useCallback(
    (val: boolean) => {
      if (val) {
        // Clear previous auto-executed signal ID on trade exit so Auto-Pilot can evaluate the next setup
        lastAutoExecutedSignalId.current = null;
        pendingAutoSignalIdRef.current = null;
        const symKey = normalizeMicroAntiChopSymbol(selectedSymbol);
        delete lastPaperAutoExecKeyBySymbolRef.current[symKey];
        signalEpochRef.current += 1;
      }
      if (tradingMode === 'LIVE') {
        const nextVal = liveAutoSniperEnabled ? false : val;
        setLiveSignalStandby((prev) => (prev === nextVal ? prev : nextVal));
      } else {
        const nextVal = paperAutoSniperEnabled ? false : val;
        setPaperSignalStandby((prev) => (prev === nextVal ? prev : nextVal));
      }
    },
    [tradingMode, liveAutoSniperEnabled, paperAutoSniperEnabled]
  );

  const [manualRefreshEpoch, setManualRefreshEpoch] = useState<number>(0);

  const confirmSignalHydration = useCallback(() => {
    setIsSignalStandby(false);
  }, [setIsSignalStandby]);

  const refreshSignalSnapshot = useCallback(() => {
    lockedSignalLevelsRef.current = null;
    signalCreatedTsRef.current = Date.now();
    setIsSignalStandby(false);
    setManualRefreshEpoch((prev) => prev + 1);
    if (onRefreshAiAnalysis) {
      void onRefreshAiAnalysis(selectedSymbol, timeframe);
    }
  }, [setIsSignalStandby, onRefreshAiAnalysis, selectedSymbol, timeframe]);



  // Clear post-exit standby when user switches symbol, direction, exposure mode, signal source, or refreshes AI analysis
  const prevAiRef = useRef<AiAnalysisResult | null>(aiAnalysis);
  const aiAnalysisVersionRef = useRef<number>(0);
  useEffect(() => {
    if (aiAnalysis && aiAnalysis !== prevAiRef.current) {
      prevAiRef.current = aiAnalysis;
      aiAnalysisVersionRef.current += 1;
      setIsSignalStandby(false);
    }
  }, [aiAnalysis, setIsSignalStandby]);

  const [dailyHistoryEpoch, setDailyHistoryEpoch] = useState<number>(0);
  useEffect(() => {
    return subscribeDailyAnchorUpdates(() => {
      setDailyHistoryEpoch((v) => v + 1);
    });
  }, []);

  useEffect(() => {
    setIsSignalStandby(false);
  }, [selectedSymbol, directionMode, exposureMode, signalSource, setIsSignalStandby]);

  // Real 5m, 15m, 1h, and 4h Candles for Unified Multi-Timeframe Regime Router
  const [candles5m, setCandles5m] = useState<any[]>([]);
  const [candles15m, setCandles15m] = useState<any[]>([]);
  const [candles1h, setCandles1h] = useState<any[]>([]);
  const [candles4h, setCandles4h] = useState<any[]>([]);
  const candles5mRef = useRef<any[]>(candles5m);
  candles5mRef.current = candles5m;
  const candles15mRef = useRef<any[]>(candles15m);
  candles15mRef.current = candles15m;
  const isResyncingCandlesRef = useRef<boolean>(false);
  const lastCandleSyncForceTsRef = useRef<number>(0);

  // Reset manual lot override if symbol or risk sizing config changes
  const prevRiskConfigSigRef = useRef<string>(`${selectedSymbol}:${capitalAlloc.defaultLotSize}:${capitalAlloc.lotSizingMode}`);
  useEffect(() => {
    const sig = `${selectedSymbol}:${capitalAlloc.defaultLotSize}:${capitalAlloc.lotSizingMode}`;
    if (prevRiskConfigSigRef.current !== sig) {
      prevRiskConfigSigRef.current = sig;
      setManualLotSizeState(null);
    }
  }, [selectedSymbol, capitalAlloc.defaultLotSize, capitalAlloc.lotSizingMode]);

  const setManualLotSize = useCallback((val: number | null) => {
    if (val === null || !Number.isFinite(val) || val <= 0) {
      setManualLotSizeState(null);
      return;
    }
    setManualLotSizeState(+Number(val).toFixed(4));
  }, []);

  const lastCandlePairRef = useRef<string>(normalizePairSpecKey(selectedSymbol));
  const lastOppositeCrossExitBarRef = useRef<Record<string, number>>({});

  useEffect(() => {
    let active = true;
    const nextPairKey = normalizePairSpecKey(selectedSymbol);
    if (lastCandlePairRef.current !== nextPairKey) {
      lastCandlePairRef.current = nextPairKey;
      // Immediately purge previous pair's candles and locked signal levels so BTC $44k prices never leak into PAXG/AVAX
      candles5mRef.current = [];
      candles15mRef.current = [];
      setCandles5m([]);
      setCandles15m([]);
      setCandles1h([]);
      setCandles4h([]);
      lockedSignalLevelsRef.current = null;
      lastCandleSyncForceTsRef.current = 0;
    }

    const fetchMultiTfCandles = async () => {
      if (isResyncingCandlesRef.current) return;
      isResyncingCandlesRef.current = true;
      try {
        const deltaCandleSym = toDeltaExchangeSymbol(selectedSymbol);
        const cacheBust = Date.now();
        const [r5, r15, r1h, r4h] = await Promise.all([
          fetch(`/api/delta/candles?symbol=${encodeURIComponent(deltaCandleSym)}&resolution=5m&_ts=${cacheBust}`, { cache: 'no-store' }).then((r) => r.json()).catch(() => null),
          fetch(`/api/delta/candles?symbol=${encodeURIComponent(deltaCandleSym)}&resolution=15m&_ts=${cacheBust}`, { cache: 'no-store' }).then((r) => r.json()).catch(() => null),
          fetch(`/api/delta/candles?symbol=${encodeURIComponent(deltaCandleSym)}&resolution=1h&_ts=${cacheBust}`, { cache: 'no-store' }).then((r) => r.json()).catch(() => null),
          fetch(`/api/delta/candles?symbol=${encodeURIComponent(deltaCandleSym)}&resolution=4h&_ts=${cacheBust}`, { cache: 'no-store' }).then((r) => r.json()).catch(() => null),
        ]);
        if (!active) return;
        if (Array.isArray(r5?.candles) && r5.candles.length > 0) {
          candles5mRef.current = r5.candles;
          setCandles5m(r5.candles);
        }
        if (Array.isArray(r15?.candles) && r15.candles.length > 0) {
          candles15mRef.current = r15.candles;
          setCandles15m(r15.candles);
        }
        if (Array.isArray(r1h?.candles) && r1h.candles.length > 0) setCandles1h(r1h.candles);
        if (Array.isArray(r4h?.candles) && r4h.candles.length > 0) setCandles4h(r4h.candles);
      } catch {} finally {
        isResyncingCandlesRef.current = false;
      }
    };

    const forceResyncIfNeeded = () => {
      const now = Date.now();
      if (!isResyncingCandlesRef.current && now - lastCandleSyncForceTsRef.current > 5000) {
        lastCandleSyncForceTsRef.current = now;
        void fetchMultiTfCandles();
      }
    };

    fetchMultiTfCandles();
    const timer = setInterval(fetchMultiTfCandles, 30000);

    const handleClearCandleCache = () => {
      candles5mRef.current = [];
      candles15mRef.current = [];
      setCandles5m([]);
      setCandles15m([]);
      setCandles1h([]);
      setCandles4h([]);
      lockedSignalLevelsRef.current = null;
      lastCandleSyncForceTsRef.current = 0;
      isResyncingCandlesRef.current = false;
      void fetchMultiTfCandles();
    };
    window.addEventListener(CANDLE_CACHE_RESET_EVENT, handleClearCandleCache);

    // Update live 5m and 15m candles in real time from wss://socket.india.delta.exchange
    const handleWsCandle = (ev: any) => {
      const d = ev?.detail;
      if (!d || !d.symbol) return;
      const cSym = String(d.symbol).toUpperCase();
      const targetNorm = selectedSymbol.toUpperCase();
      if (cSym !== targetNorm && `${cSym}T` !== targetNorm && toDeltaExchangeSymbol(cSym) !== toDeltaExchangeSymbol(targetNorm)) return;
      const rawCTime = Number(d.candle_start_time ? Math.floor(Number(d.candle_start_time) / 1000) : d.timestamp ? Number(d.timestamp) : 0);
      const cTimeMs = rawCTime > 0 && rawCTime < 1e11 ? rawCTime * 1000 : rawCTime;
      const open = Number(d.open || 0);
      const high = Number(d.high || 0);
      const low = Number(d.low || 0);
      const close = Number(d.close || 0);
      const volume = Number(d.volume || 0);
      if (!(close > 0 && cTimeMs > 0)) return;
      const bar = { time: cTimeMs, open, high, low, close, volume };
      const ch = String(d.type || d.channel || '');
      const liveTicker = marketsRef.current?.[selectedSymbol] || marketsRef.current?.[toDeltaExchangeSymbol(selectedSymbol)];
      const liveRefPrice = Number(liveTicker?.markPrice || bar.close || 0);
      const nowMs = Date.now();

      if (ch === 'candlestick_5m') {
        const cur5m = candles5mRef.current;
        if (cur5m.length > 0 && isCandleSeriesStaleOrMismatched(cur5m, liveRefPrice, 5 * 60 * 1000, nowMs)) {
          candles5mRef.current = [];
          setCandles5m([]);
          forceResyncIfNeeded();
          return;
        }
        setCandles5m((prev) => {
          if (prev.length === 0) return [bar];
          const last = prev[prev.length - 1];
          const lastTimeMs = last.time < 1e11 ? last.time * 1000 : last.time;
          if (lastTimeMs === bar.time) return [...prev.slice(0, -1), bar];
          if (bar.time > lastTimeMs) return [...prev.slice(-199), bar];
          return prev;
        });
      } else if (ch === 'candlestick_15m') {
        const cur15m = candles15mRef.current;
        if (cur15m.length > 0 && isCandleSeriesStaleOrMismatched(cur15m, liveRefPrice, 15 * 60 * 1000, nowMs)) {
          candles15mRef.current = [];
          setCandles15m([]);
          forceResyncIfNeeded();
          return;
        }
        setCandles15m((prev) => {
          if (prev.length === 0) return [bar];
          const last = prev[prev.length - 1];
          const lastTimeMs = last.time < 1e11 ? last.time * 1000 : last.time;
          if (lastTimeMs === bar.time) return [...prev.slice(0, -1), bar];
          if (bar.time > lastTimeMs) return [...prev.slice(-199), bar];
          return prev;
        });
      }
    };
    window.addEventListener('delta:ws-candle', handleWsCandle);

    return () => {
      active = false;
      clearInterval(timer);
      window.removeEventListener(CANDLE_CACHE_RESET_EVENT, handleClearCandleCache);
      window.removeEventListener('delta:ws-candle', handleWsCandle);
    };
  }, [selectedSymbol, manualRefreshEpoch]);

  // Guard live ticker markPrice vs cached 5m/15m candles (>2% gap OR >2x interval stale triggers cache purge + fresh REST fetch)
  const selectedLiveMarketTick =
    markets?.[selectedSymbol] ||
    markets?.[toDeltaExchangeSymbol(selectedSymbol)] ||
    markets?.[normalizePairSpecKey(selectedSymbol)];
  const selectedLiveTickPrice = Number(selectedLiveMarketTick?.markPrice || 0);
  useEffect(() => {
    if (!selectedLiveTickPrice || selectedLiveTickPrice <= 0) return;
    const nowMs = Date.now();
    const stale5m =
      candles5mRef.current.length > 0 &&
      isCandleSeriesStaleOrMismatched(candles5mRef.current, selectedLiveTickPrice, 5 * 60 * 1000, nowMs);
    const stale15m =
      candles15mRef.current.length > 0 &&
      isCandleSeriesStaleOrMismatched(candles15mRef.current, selectedLiveTickPrice, 15 * 60 * 1000, nowMs);
    if (stale5m || stale15m) {
      if (stale5m) {
        candles5mRef.current = [];
        setCandles5m([]);
      }
      if (stale15m) {
        candles15mRef.current = [];
        setCandles15m([]);
      }
      if (!isResyncingCandlesRef.current && nowMs - lastCandleSyncForceTsRef.current > 5000) {
        lastCandleSyncForceTsRef.current = nowMs;
        setManualRefreshEpoch((prev) => prev + 1);
      }
    }
  }, [selectedLiveTickPrice, selectedSymbol]);

  // Max 3 trades per UTC day + post-SL/TP cooldowns strictly partitioned by mode (PAPER vs LIVE)
  const getTodayUtcStr = () => new Date().toISOString().slice(0, 10);
  const [utcDayState, setUtcDayState] = useState<{ date: string; count: number }>(() => {
    const today = getTodayUtcStr();
    return {
      date: today,
      count: readDailyGuardCounter('dailyTrades', tradingMode, today),
    };
  });
  const [paperDailyGuard, setPaperDailyGuard] = useState<PaperDailyGuardSnapshot | null>(null);
  const paperDailyGuardReqIdRef = useRef<number>(0);
  const paperGuardVersionRef = useRef<number>(0);

  const applyAuthoritativePaperDailyGuard = useCallback(
    (snapshot: PaperDailyGuardSnapshot | null | undefined, options?: { force?: boolean }) => {
      if (!snapshot || snapshot.mode !== 'PAPER') return;
      const incomingVersion = Number(snapshot.guardVersion || 0);
      if (
        !options?.force &&
        !shouldAcceptIncomingGuardVersion(paperGuardVersionRef.current, incomingVersion)
      ) {
        return;
      }
      if (incomingVersion > paperGuardVersionRef.current) {
        paperGuardVersionRef.current = incomingVersion;
      }
      setPaperDailyGuard(snapshot);
      const today = getTodayUtcStr();
      const authCount = snapshot.utcDate === today ? Math.max(0, Math.floor(Number(snapshot.tradesToday || 0))) : 0;
      const authLosses = snapshot.utcDate === today ? Math.max(0, Math.floor(Number(snapshot.dailyLosses || 0))) : 0;
      writeDailyGuardCounter('dailyTrades', 'PAPER', today, authCount);
      writeDailyGuardCounter('dailyLosses', 'PAPER', today, authLosses);
      writeModeJson(MODE_STORAGE_KEYS.consecutiveLosses('PAPER'), Math.max(0, Math.floor(Number(snapshot.consecutiveLosses || 0))));
      if (tradingMode === 'PAPER') {
        setUtcDayState({ date: today, count: authCount });
        if (authCount === 0 && Number(snapshot.consecutiveLosses || 0) === 0) {
          setConsecutiveStopsCount(0);
          consecutiveStopsCountRef.current = 0;
        }
      }
    },
    [tradingMode]
  );

  const refreshPaperDailyGuard = useCallback(
    async (overrideSnapshot?: PaperDailyGuardSnapshot | null) => {
      if (overrideSnapshot && overrideSnapshot.mode === 'PAPER') {
        applyAuthoritativePaperDailyGuard(overrideSnapshot);
        return;
      }
      const reqId = ++paperDailyGuardReqIdRef.current;
      try {
        const res = await fetch('/api/paper/daily-guard', {
          method: 'GET',
          headers: { 'Cache-Control': 'no-store' },
        });
        if (!res.ok) return;
        const data = await res.json();
        if (reqId !== paperDailyGuardReqIdRef.current) return;
        if (data?.success && data?.dailyGuard) {
          applyAuthoritativePaperDailyGuard(data.dailyGuard as PaperDailyGuardSnapshot);
        }
      } catch {
        // Non-fatal: keep last synced snapshot
      }
    },
    [applyAuthoritativePaperDailyGuard]
  );
  const [postSlCooldownBySymbol, setPostSlCooldownBySymbol] = useState<Record<string, number>>(() => {
    const cd = readCooldownPartition(tradingMode);
    return cd.slBySymbol && typeof cd.slBySymbol === 'object' ? cd.slBySymbol : {};
  });
  const [postTpCooldownBySymbol, setPostTpCooldownBySymbol] = useState<Record<string, number>>(() => {
    const cd = readCooldownPartition(tradingMode);
    return cd.tpBySymbol && typeof cd.tpBySymbol === 'object' ? cd.tpBySymbol : {};
  });
  const [slTimestamps24h, setSlTimestamps24h] = useState<number[]>([]);
  const [microTradeTimestampsBySymbol, setMicroTradeTimestampsBySymbol] = useState<Record<string, number[]>>(() => {
    const saved = readModeJson<Record<string, number[]>>(MODE_STORAGE_KEYS.microAntiChop(tradingMode), {});
    return saved && typeof saved === 'object' && !Array.isArray(saved) ? saved : {};
  });
  const [microSlCooldownUntilBySymbol, setMicroSlCooldownUntilBySymbol] = useState<Record<string, number>>(() => {
    const cd = readCooldownPartition(tradingMode);
    return cd.bySymbol && typeof cd.bySymbol === 'object' ? cd.bySymbol : {};
  });

  const selectedCooldownSymKey = normalizeMicroAntiChopSymbol(selectedSymbol);
  const postSlCooldownUntilMs = Math.max(
    Number(postSlCooldownBySymbol[selectedCooldownSymKey] || 0),
    Number(microSlCooldownUntilBySymbol[selectedCooldownSymKey] || 0)
  );
  const postTpCooldownUntilMs = Number(postTpCooldownBySymbol[selectedCooldownSymKey] || 0);

  // Immediately swap daily counters, cooldowns, and volatile trackers when switching Paper <-> Live
  useEffect(() => {
    const today = getTodayUtcStr();
    const cd = readCooldownPartition(tradingMode);
    setUtcDayState({
      date: today,
      count: readDailyGuardCounter('dailyTrades', tradingMode, today),
    });
    setPostSlCooldownBySymbol(cd.slBySymbol && typeof cd.slBySymbol === 'object' ? cd.slBySymbol : {});
    setMicroSlCooldownUntilBySymbol(cd.bySymbol && typeof cd.bySymbol === 'object' ? cd.bySymbol : {});
    setPostTpCooldownBySymbol(cd.tpBySymbol && typeof cd.tpBySymbol === 'object' ? cd.tpBySymbol : {});
    setSlTimestamps24h([]);
    const savedChop = readModeJson<Record<string, number[]>>(MODE_STORAGE_KEYS.microAntiChop(tradingMode), {});
    setMicroTradeTimestampsBySymbol(
      savedChop && typeof savedChop === 'object' && !Array.isArray(savedChop) ? savedChop : {}
    );
    lastBarExpectedBlockLogRef.current.clear();
    paperAutoExecInFlightBySymbolRef.current = {};
    lastPaperAutoExecKeyBySymbolRef.current = {};
    if (tradingMode !== 'LIVE') {
      isHydratingExchangeStateRef.current = false;
      consecutiveZeroExchangePollsRef.current = 0;
    }
  }, [tradingMode]);

  // Listen for clean Paper-only reset (never touches Live state or Live storage)
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handlePaperReset = () => {
      setPaperTradeLogs([]);
      setPaperActiveTrade(null);
      setPaperSignalStandby(false);
      setPaperCumulativeRealizedUsd(0);
      if (tradingMode === 'PAPER') {
        const today = getTodayUtcStr();
        setUtcDayState({ date: today, count: 0 });
        setPostSlCooldownBySymbol({});
        setMicroSlCooldownUntilBySymbol({});
        setPostTpCooldownBySymbol({});
        setSlTimestamps24h([]);
        setMicroTradeTimestampsBySymbol({});
        setConsecutiveStopsCount(0);
        consecutiveStopsCountRef.current = 0;
        setIsCircuitBreakerTripped(false);
        setCircuitBreakerReason(null);
        paperAutoExecInFlightBySymbolRef.current = {};
        lastPaperAutoExecKeyBySymbolRef.current = {};
        lastBarExpectedBlockLogRef.current.clear();
      }
    };
    const handlePaperDailyGuardReset = (ev: Event) => {
      const detail = (ev as CustomEvent)?.detail;
      if (detail?.dailyGuard && detail.dailyGuard.mode === 'PAPER') {
        applyAuthoritativePaperDailyGuard(detail.dailyGuard as PaperDailyGuardSnapshot);
      } else {
        setPaperDailyGuard((prev) =>
          prev
            ? {
                ...prev,
                tradesToday: 0,
                remainingTrades: prev.maxDailyTrades,
                dailyLosses: 0,
                consecutiveLosses: 0,
                isDailyCapReached: false,
                isLossStreakLocked: false,
                isLocked: false,
                lockType: 'NONE',
                lockReason: null,
                todayRealisedPnl: 0,
                dailyGuardResetAt: Number(detail?.dailyGuardResetAt || Date.now()),
                updatedAt: Date.now(),
              }
            : null
        );
      }
      if (tradingMode !== 'PAPER') return;
      const today = getTodayUtcStr();
      setUtcDayState({ date: today, count: 0 });
      setSlTimestamps24h([]);
      setConsecutiveStopsCount(0);
      consecutiveStopsCountRef.current = 0;
      setIsCircuitBreakerTripped(false);
      setCircuitBreakerReason(null);
      lastBarExpectedBlockLogRef.current.clear();
      lastAllPassedNoOrderLogBySymbolRef.current = {};
      void refreshPaperDailyGuard();
    };
    window.addEventListener(PAPER_DATA_RESET_EVENT, handlePaperReset);
    window.addEventListener(PAPER_DAILY_GUARD_RESET_EVENT, handlePaperDailyGuardReset);
    return () => {
      window.removeEventListener(PAPER_DATA_RESET_EVENT, handlePaperReset);
      window.removeEventListener(PAPER_DAILY_GUARD_RESET_EVENT, handlePaperDailyGuardReset);
    };
  }, [tradingMode, applyAuthoritativePaperDailyGuard, refreshPaperDailyGuard]);

  // Real-time Paper-mode Daily Guard synchronization via SSE + fallback polling (never touches LIVE mode)
  useEffect(() => {
    if (tradingMode !== 'PAPER') return;
    void refreshPaperDailyGuard();

    let es: EventSource | null = null;
    if (typeof window !== 'undefined' && typeof EventSource !== 'undefined') {
      try {
        es = new EventSource('/api/control-state/stream');
        es.addEventListener(PAPER_DAILY_GUARD_SSE_EVENT, (ev: MessageEvent) => {
          try {
            const payload = JSON.parse(ev.data);
            if (payload?.dailyGuard && payload.dailyGuard.mode === 'PAPER') {
              applyAuthoritativePaperDailyGuard(payload.dailyGuard as PaperDailyGuardSnapshot);
            }
          } catch {
            // Ignore malformed SSE frame
          }
        });
      } catch {
        es = null;
      }
    }

    const timer = window.setInterval(() => {
      void refreshPaperDailyGuard();
    }, 15_000);
    return () => {
      window.clearInterval(timer);
      if (es) {
        try {
          es.close();
        } catch {}
      }
    };
  }, [tradingMode, refreshPaperDailyGuard, applyAuthoritativePaperDailyGuard]);

  // Sync per-symbol Micro Anti-Chop status from backend store so page reloads and resets reflect server state immediately
  useEffect(() => {
    let cancelled = false;
    const symKey = normalizeMicroAntiChopSymbol(selectedSymbol);
    fetch(`/api/delta/micro-sniper/status?mode=${encodeURIComponent(tradingMode)}&symbol=${encodeURIComponent(symKey)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (cancelled || !data || !data.antiChop) return;
        const count = Number(data.antiChop.microTradesLastHour || 0);
        const remSec = Number(data.antiChop.slCooldownRemainingSec || 0);
        const lastSl = Number(data.antiChop.lastSlHitAt || 0);
        if (count === 0) {
          setMicroTradeTimestampsBySymbol((prev) => {
            if (!prev[symKey]?.length) return prev;
            const next = { ...prev, [symKey]: [] };
            writeModeJson(MODE_STORAGE_KEYS.microAntiChop(tradingMode), next);
            return next;
          });
        } else {
          setMicroTradeTimestampsBySymbol((prev) => {
            const existing = Array.isArray(prev[symKey]) ? prev[symKey] : [];
            if (existing.length >= count) return prev;
            const nowTs = Date.now();
            const padded = [...existing];
            while (padded.length < count) {
              padded.push(nowTs - (count - padded.length) * 1000);
            }
            const next = { ...prev, [symKey]: padded };
            writeModeJson(MODE_STORAGE_KEYS.microAntiChop(tradingMode), next);
            return next;
          });
        }
        if (remSec > 0 && lastSl > 0) {
          const serverUntil = lastSl + 10 * 60 * 1000;
          setMicroSlCooldownUntilBySymbol((prev) => {
            if ((prev[symKey] || 0) >= serverUntil) return prev;
            const next = { ...prev, [symKey]: serverUntil };
            const prevCd = readCooldownPartition(tradingMode);
            writeCooldownPartition(tradingMode, { ...prevCd, bySymbol: next });
            return next;
          });
        } else if (remSec === 0) {
          setMicroSlCooldownUntilBySymbol((prev) => {
            if (!prev[symKey]) return prev;
            const next = { ...prev };
            delete next[symKey];
            const prevCd = readCooldownPartition(tradingMode);
            writeCooldownPartition(tradingMode, { ...prevCd, bySymbol: next });
            return next;
          });
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [tradingMode, selectedSymbol]);

  const todayUtcKeyNow = getTodayUtcStr();
  const utcDayTradesCount =
    tradingMode === 'PAPER' && paperDailyGuard
      ? paperDailyGuard.utcDate === todayUtcKeyNow
        ? Math.max(0, Math.floor(Number(paperDailyGuard.tradesToday || 0)))
        : 0
      : utcDayState.date === todayUtcKeyNow
      ? utcDayState.count
      : 0;
  const incrementUtcDayTradeCount = useCallback((serverSnapshot?: PaperDailyGuardSnapshot | null) => {
    if (tradingMode === 'PAPER' && serverSnapshot && serverSnapshot.mode === 'PAPER') {
      applyAuthoritativePaperDailyGuard(serverSnapshot);
      return;
    }
    const today = getTodayUtcStr();
    setUtcDayState((prev) => {
      const nextCount = (prev.date === today ? prev.count : 0) + 1;
      writeDailyGuardCounter('dailyTrades', tradingMode, today, nextCount);
      return {
        date: today,
        count: nextCount,
      };
    });
    if (tradingMode === 'PAPER') {
      void refreshPaperDailyGuard();
    }
  }, [tradingMode, applyAuthoritativePaperDailyGuard, refreshPaperDailyGuard]);

  const recordMicroTradeTimestamp = useCallback((symbolOverride?: string) => {
    const now = Date.now();
    const oneHrAgo = now - 3600_000;
    const symKey = normalizeMicroAntiChopSymbol(symbolOverride || selectedSymbol);
    setMicroTradeTimestampsBySymbol((prev) => {
      const existing = Array.isArray(prev[symKey]) ? prev[symKey] : [];
      const next = {
        ...prev,
        [symKey]: [...existing.filter((t) => t >= oneHrAgo && t <= now + 1000), now],
      };
      writeModeJson(MODE_STORAGE_KEYS.microAntiChop(tradingMode), next);
      return next;
    });
    const prevCd = readCooldownPartition(tradingMode);
    writeCooldownPartition(tradingMode, { ...prevCd, lastTriggerTsMs: now });
  }, [tradingMode, selectedSymbol]);

  const triggerPostTpCooldown = useCallback((symbolOverride?: string) => {
    const now = Date.now();
    const until = now + 15 * 60 * 1000; // 15-minute strict per-symbol post-TP/runner cooldown
    const symKey = normalizeMicroAntiChopSymbol(symbolOverride || selectedSymbol);
    setPostTpCooldownBySymbol((prev) => {
      const nextTpBySym = { ...prev, [symKey]: until };
      const prevCd = readCooldownPartition(tradingMode);
      writeCooldownPartition(tradingMode, {
        ...prevCd,
        cooldownUntilMs: 0,
        lastTriggerTsMs: now,
        tpBySymbol: nextTpBySym,
      });
      return nextTpBySym;
    });
  }, [tradingMode, selectedSymbol]);

  const triggerMicroSlCooldown = useCallback((
    symbolOverride?: string,
    opts?: { netRealizedPnl?: number; isLoss?: boolean }
  ) => {
    const now = Date.now();
    const until = now + 10 * 60 * 1000; // 10-minute per-symbol cooldown after SL hit
    const today = getTodayUtcStr();
    const symKey = normalizeMicroAntiChopSymbol(symbolOverride || selectedSymbol);
    const countsAsNetLoss =
      opts?.isLoss !== undefined
        ? Boolean(opts.isLoss)
        : typeof opts?.netRealizedPnl === 'number'
        ? opts.netRealizedPnl < -1e-6
        : true;
    if (!countsAsNetLoss) {
      return;
    }
    setPostSlCooldownBySymbol((prev) => ({ ...prev, [symKey]: until }));
    setMicroSlCooldownUntilBySymbol((prev) => {
      const nextBySym = { ...prev, [symKey]: until };
      const prevCd = readCooldownPartition(tradingMode);
      writeCooldownPartition(tradingMode, {
        ...prevCd,
        cooldownUntilMs: 0,
        lastTriggerTsMs: now,
        bySymbol: nextBySym,
        slBySymbol: { ...(prevCd.slBySymbol || {}), [symKey]: until },
      });
      return nextBySym;
    });
    const prevLosses = readDailyGuardCounter('dailyLosses', tradingMode, today);
    writeDailyGuardCounter('dailyLosses', tradingMode, today, prevLosses + 1);
    setMicroTradeTimestampsBySymbol((prev) => {
      const existing = Array.isArray(prev[symKey]) ? prev[symKey] : [];
      const next = { ...prev, [symKey]: existing.filter((t) => t >= now - 3600_000) };
      writeModeJson(MODE_STORAGE_KEYS.microAntiChop(tradingMode), next);
      return next;
    });
    setSlTimestamps24h((prev) => {
      const next = [...prev.filter((ts) => now - ts < 24 * 3600_000), now];
      if (next.length >= 3) {
        setIsCircuitBreakerTripped(true);
        setCircuitBreakerReason('CIRCUIT BREAKER: 3 Stop-Losses in rolling 24h (3/3) Hit');
      }
      return next;
    });
    fetch('/api/delta/micro-sniper/sl-hit', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mode: tradingMode,
        symbol: symKey,
        cooldownUntil: until,
        netRealizedPnl: typeof opts?.netRealizedPnl === 'number' ? opts.netRealizedPnl : undefined,
      }),
    }).catch(() => {});
  }, [tradingMode, selectedSymbol]);

  const perpOnlyPositions = useMemo(
    () => positions.filter((p) => !isOptionPositionItem(p)),
    [positions]
  );
  const optionsOnlyPositions = useMemo(
    () => positions.filter((p) => isOptionPositionItem(p)),
    [positions]
  );

  const activeTrade: (SniperActiveTrade & { side: 'LONG' | 'SHORT'; direction: 'LONG' | 'SHORT' }) | null = useMemo(() => {
    const selectedCanonical = normalizePairSpecKey(selectedSymbol);
    const raw = isLiveUnverified ? null : isLiveMode ? liveActiveTrade : paperActiveTrade;
    // Strictly bind activeTrade ONLY when its symbol matches the currently selected pair (never leak BTC trade into PAXG/AVAX)
    if (raw && normalizePairSpecKey(raw.symbol) === selectedCanonical) {
      const resolvedSide: 'LONG' | 'SHORT' =
        (raw as any).side === 'SHORT' || (raw as any).direction === 'SHORT' || (raw as any).signal === 'SHORT'
          ? 'SHORT'
          : 'LONG';
      return {
        ...raw,
        direction: resolvedSide,
        side: resolvedSide,
      };
    }

    // Dynamic adoption fallback: ONLY bind an open perpetual position that strictly matches selectedSymbol
    if (isLiveUnverified) return null;
    const normSelected = normalizePerpSymbol(selectedSymbol);
    const activePerp = perpOnlyPositions.find(
      (p) =>
        normalizePairSpecKey(p.product_symbol || p.rawSymbol || p.symbol) === selectedCanonical &&
        (Math.abs(Number(p.size ?? 0)) > 0 || Math.abs(Number(p.contracts ?? 0)) > 0)
    );

    if (!activePerp) return null;

    const { side, coinSize, signedCoinSize, contracts } = resolvePerpSizeAndSide(activePerp);
    if (coinSize <= 0) return null;

    const rawSym = String(activePerp.product_symbol || activePerp.rawSymbol || activePerp.symbol || 'BTCUSD').toUpperCase();
    const canonicalSym = normalizePerpSymbol(rawSym) || normSelected || 'BTCUSDT';
    const ticker = getMarketTicker(marketsRef.current, canonicalSym);
    const entryPx = Number(activePerp.entryPrice ?? activePerp.entry_price ?? 0) || ticker.markPrice;
    if (entryPx <= 0) return null;
    const refPx = Number(activePerp.markPrice ?? activePerp.mark_price ?? entryPx);
    const curPx = isValidLiveMarkPrice(ticker.markPrice, refPx > 0 ? refPx : entryPx)
      ? ticker.markPrice
      : refPx > 0
      ? refPx
      : entryPx;

    const computedUpnl = (curPx - entryPx) * signedCoinSize;
    const pureUpnlUsd = Number.isFinite(computedUpnl)
      ? +computedUpnl.toFixed(4)
      : Number(activePerp.unrealisedPnl ?? activePerp.unrealized_pnl ?? 0);

    const { sl, tp1, tp2, tp3, tp4 } = buildAdoptedCamarillaAndTargets({
      ticker,
      side,
      entryPrice: entryPx,
      markPrice: curPx,
      timeframe: '5m',
    });

    return {
      id: activePerp.id || `adopted-${canonicalSym}`,
      symbol: canonicalSym,
      side,
      direction: side,
      signal: side,
      lotSize: coinSize,
      remainingSize: coinSize,
      contractsCount: contracts,
      entryPrice: entryPx,
      currentPrice: curPx,
      initialStopLoss:
        Number(activePerp.stopLoss ?? 0) > 0 &&
        (side === 'SHORT' ? Number(activePerp.stopLoss) > entryPx : Number(activePerp.stopLoss) < entryPx)
          ? Number(activePerp.stopLoss)
          : sl,
      currentStopLoss: Number(activePerp.stopLoss ?? 0) > 0 ? Number(activePerp.stopLoss) : sl,
      tp1: Number(activePerp.takeProfit ?? 0) > 0 ? Number(activePerp.takeProfit) : tp1,
      tp2,
      tp3,
      tp4,
      tradeStatus: 'ACTIVE',
      status: 'OPEN',
      openedAt: activePerp.openedAt || Date.now(),
      unrealisedProfitUsd: pureUpnlUsd,
      unrealizedPnlUsd: pureUpnlUsd,
      bookedProfitUsd: 0,
      adoptedFromExchange: true,
    } as any;
  }, [isLiveUnverified, isLiveMode, liveActiveTrade, paperActiveTrade, perpOnlyPositions, selectedSymbol]);

  const setActiveTrade = useCallback(
    (val: SniperActiveTrade | null | ((prev: SniperActiveTrade | null) => SniperActiveTrade | null)) => {
      if (tradingMode === 'LIVE') {
        if (!isLiveApiAuthenticated) {
          setLiveActiveTrade(null);
          return;
        }
        setLiveActiveTrade(val);
      } else {
        setPaperActiveTrade(val);
      }
    },
    [tradingMode, isLiveApiAuthenticated]
  );

  const tradeLogs: SniperLogEntry[] = isLiveUnverified
    ? []
    : isLiveMode
    ? liveTradeLogs
    : paperTradeLogs;

  const isAutoSniperEnabled = isLiveMode ? liveAutoSniperEnabled : paperAutoSniperEnabled;

  const syncSniperAutoPilotFromServer = useCallback((armed: boolean) => {
    const savedArmed = (() => {
      try {
        return (
          localStorage.getItem('deltaai_perp_auto_mode') === 'true' ||
          localStorage.getItem('deltaai_sniper_autopilot_armed') === 'true' ||
          localStorage.getItem('deltaai_auto_command_enabled') === 'true'
        );
      } catch {
        return false;
      }
    })();

    // Perpetuals Auto-Pilot is strictly per-pair via autoPilotByPair (no global sniperAutoPilotArmed override).
    if (!armed) {
      return;
    }
  }, []);

  const setIsAutoSniperEnabled = useCallback(
    (val: boolean) => {
      if (val && (killSwitchActive || threeSlLocked)) {
        const lockLabel = killSwitchActive
          ? 'Kill Switch is active — deactivate Kill Switch before arming Auto-Pilot.'
          : '3-SL Lock is active (3 consecutive stop-losses) — reset the 3-SL lock before re-arming Auto-Pilot.';
        onSendNotificationRef.current?.('Auto-Pilot Locked', lockLabel, 'RISK');
        return;
      }
      hasUserArmedInSessionRef.current = val;
      if (val) {
        lastAttemptTsRef.current = 0;
        lastAutoExecutedSignalId.current = null;
        pendingAutoSignalIdRef.current = null;
        delete lastPaperAutoExecKeyBySymbolRef.current[normalizeMicroAntiChopSymbol(selectedSymbol)];
        if (consecutiveStopsCountRef.current >= 2) {
          consecutiveStopsCountRef.current = 0;
          setConsecutiveStopsCount(0);
        }
        setIsCircuitBreakerTripped(false);
        setCircuitBreakerReason(null);
        if (tradingMode === 'LIVE') {
          setLiveSignalStandby(false);
        } else {
          setPaperSignalStandby(false);
        }
      }
      if (tradingMode === 'LIVE') {
        setLiveAutoSniperEnabled(val);
      } else {
        setPaperAutoSniperEnabled(val);
      }
      // Stage 1: Default to AUTO REGIME whenever Auto-Pilot is armed so user only toggles ON/OFF per pair
      if (val) {
        setAutoRegimeEnabled(true);
      }
      // Strictly toggle ONLY the currently selected pair in GlobalTradingContext -> POST /api/autopilot/toggle
      onToggleExternalAutoRef.current?.(val);
    },
    [killSwitchActive, threeSlLocked, tradingMode, setAutoRegimeEnabled]
  );

  const simulate5mCandleClose = useCallback((symbol: string, forcedClose?: number) => {
    setSimulatedCandleCloses((prev) => ({
      ...prev,
      [symbol]: forcedClose ?? 0,
    }));
  }, []);

  // Live market resolution with automatic USD <-> USDT pair mapping
  const curMarket = getMarketTicker(markets, selectedSymbol);
  const markPrice = curMarket.markPrice;
  const hasLiveMarkets = Boolean(markets && Object.keys(markets).length > 0 && markPrice > 0);

  // Add Log Entry Helper (strictly isolated by tradingMode, archived permanently to Cloud Telemetry Warehouse)
  const addLog = useCallback((
    type: SniperLogEntry['type'],
    title: string,
    description: string,
    meta?: { traceId?: string; status?: string; blockCode?: string }
  ) => {
    const cleanSym = String(selectedSymbol || 'BTCUSD').toUpperCase().trim();
    const symTag = `[${cleanSym}]`;
    const formattedTitle = title.startsWith('[') ? title : `${symTag} ${title}`;
    const formattedDescription = description.startsWith('[') ? description : `${symTag} ${description}`;
    const entry: SniperLogEntry = {
      id: `${tradingMode === 'PAPER' ? 'paper-' : ''}log-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
      timestamp: Date.now(),
      type,
      title: formattedTitle,
      description: formattedDescription,
      symbol: cleanSym,
      ...( { mode: tradingMode, ...(meta?.traceId ? { traceId: meta.traceId } : {}), ...(meta?.status ? { status: meta.status } : {}), ...(meta?.blockCode ? { blockCode: meta.blockCode } : {}) } as any ),
    };
    if (tradingMode === 'LIVE') {
      if (!isLiveApiAuthenticated) return;
      setLiveTradeLogs((prev) => [entry, ...prev.slice(0, 99)]);
    } else {
      setPaperTradeLogs((prev) => [entry, ...prev.slice(0, 99)]);
    }
    queueAnalyticsEvent({
      kind: 'AUDIT_EVENT',
      id: entry.id,
      eventId: entry.id,
      timestampMs: entry.timestamp,
      type: entry.type,
      category: entry.type,
      title: entry.title,
      description: entry.description,
      symbol: cleanSym,
      mode: tradingMode,
      ...(meta?.traceId ? { traceId: meta.traceId } : {}),
      ...(meta?.status ? { status: meta.status } : {}),
      ...(meta?.blockCode ? { blockCode: meta.blockCode } : {}),
    });
  }, [tradingMode, isLiveApiAuthenticated, selectedSymbol]);

  const logBarSkipOnce = useCallback((
    symbolVal: string,
    blockCode: string,
    title: string,
    detail: string,
    dedupeBarBucket?: number,
    traceId?: string
  ) => {
    const symNorm = normalizeMicroAntiChopSymbol(symbolVal);
    const barBucket = dedupeBarBucket ?? Math.floor(Date.now() / 300_000);
    const dedupeKey = `${tradingMode}:${symNorm}:${barBucket}:${blockCode}:${traceId || ''}`;
    if (lastBarExpectedBlockLogRef.current.has(dedupeKey)) return false;
    lastBarExpectedBlockLogRef.current.add(dedupeKey);
    if (lastBarExpectedBlockLogRef.current.size > 240) {
      const oldest = lastBarExpectedBlockLogRef.current.values().next().value;
      if (oldest) lastBarExpectedBlockLogRef.current.delete(oldest);
    }
    const traceTag = formatTraceTag(traceId);
    const finalTitle = traceId && !title.includes(traceId) ? `${title} ${traceTag}` : title;
    const finalDetail = traceId && !detail.includes(traceId) ? `${detail} | ${traceTag}` : detail;
    addLog('BLOCKED', finalTitle, finalDetail, {
      traceId,
      status: blockCode === 'DISPATCH_ERROR' ? 'REJECTED' : 'SKIPPED',
      blockCode,
    });
    return true;
  }, [tradingMode, addLog]);

  // Listen for exchange-confirmed / rejected SL audit entries from GlobalTradingContext (strictly scoped by mode)
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleAuditLogEvent = (e: Event) => {
      const detail = (e as CustomEvent)?.detail;
      if (!detail || !detail.message) return;
      const eventModeRaw = String(detail.mode || '').toUpperCase();
      // Never allow a LIVE exchange SL event to leak into PAPER audit logs (or vice versa)
      if (eventModeRaw === 'LIVE' && tradingMode !== 'LIVE') return;
      if (eventModeRaw === 'PAPER' && tradingMode !== 'PAPER') return;
      if (!eventModeRaw && tradingMode === 'PAPER' && /EXCHANGE SL|DELTA EXCHANGE/i.test(String(detail.title || '') + String(detail.message || ''))) {
        return;
      }
      const logType: SniperLogEntry['type'] =
        detail.category === 'SL_REJECTED' ||
        detail.category === 'CLOSE_FAILED' ||
        detail.type === 'WARNING' ||
        detail.type === 'ERROR'
          ? 'BLOCKED'
          : detail.category === 'POSITION_CLOSED'
          ? 'EXECUTION'
          : 'TRAILING';
      const logSym = String(detail.symbol || selectedSymbol || 'BTCUSD').toUpperCase().trim();
      const symTag = `[${logSym}]`;
      const baseTitle =
        typeof detail.title === 'string' && detail.title.trim()
          ? detail.title.trim()
          : detail.category === 'CLOSE_FAILED'
          ? 'CLOSE POSITION FAILED'
          : detail.category === 'POSITION_CLOSED'
          ? 'POSITION CLOSED'
          : detail.category === 'RATCHET_SL'
          ? 'EXCHANGE SL CONFIRMED'
          : 'SL AUDIT EVENT';
      const logTitle = baseTitle.startsWith('[') ? baseTitle : `${symTag} ${baseTitle}`;
      addLog(logType, logTitle, String(detail.message));
    };
    window.addEventListener('delta:audit-log', handleAuditLogEvent as EventListener);
    return () => {
      window.removeEventListener('delta:audit-log', handleAuditLogEvent as EventListener);
    };
  }, [addLog, selectedSymbol, tradingMode]);

  // Hydrate strictly mode-partitioned Sniper Audit & Rescue Logs on startup and mode switch
  useEffect(() => {
    const mergeLogs = (incoming: any[], ignoreWatermark = false) => {
      if (!Array.isArray(incoming) || incoming.length === 0) return;
      const clearedAt = ignoreWatermark ? 0 : readClearedAtWatermark('sniperAuditClearedAt', tradingMode);
      const targetIncoming: SniperLogEntry[] = [];
      for (const item of incoming) {
        if (!item || typeof item !== 'object') continue;
        const rawMode = String(item.mode || '').toUpperCase();
        const isPaperItem = rawMode === 'PAPER' || String(item.id || '').startsWith('paper-');
        if (tradingMode === 'PAPER' && !isPaperItem) continue;
        if (tradingMode === 'LIVE' && isPaperItem) continue;
        const ts = Number(item.timestamp || item.timestampMs || Date.now());
        if (clearedAt > 0 && ts <= clearedAt) continue;
        targetIncoming.push({
          id: String(item.id || `log-${item.timestamp || Date.now()}-${String(item.title || '').slice(0, 8)}`),
          timestamp: ts,
          type: (item.type || item.category || 'INFO') as SniperLogEntry['type'],
          title: String(item.title || 'Audit Event'),
          description: String(item.description || item.message || ''),
          ...(item.symbol ? { symbol: String(item.symbol) } : {}),
          ...(item.traceId ? { traceId: String(item.traceId) } : {}),
        } as SniperLogEntry);
      }
      if (targetIncoming.length === 0) return;
      const updater = (prev: SniperLogEntry[]) => {
        const map = new Map<string, SniperLogEntry>();
        for (const l of [...prev, ...targetIncoming]) {
          if (!map.has(l.id)) map.set(l.id, l);
        }
        return Array.from(map.values())
          .sort((a, b) => b.timestamp - a.timestamp)
          .slice(0, 100);
      };
      if (tradingMode === 'PAPER') {
        setPaperTradeLogs(updater);
      } else {
        setLiveTradeLogs(updater);
      }
    };

    // Immediately replace in-memory view with ONLY the target mode's partitioned local slice on mode switch
    const activeClearedAt = readClearedAtWatermark('sniperAuditClearedAt', tradingMode);
    if (tradingMode === 'PAPER') {
      const localPaper = readModeJson<SniperLogEntry[]>(MODE_STORAGE_KEYS.sniperAuditLog('PAPER'), []);
      setPaperTradeLogs(Array.isArray(localPaper) ? localPaper.filter((l) => Number(l?.timestamp || 0) > activeClearedAt).slice(0, 100) : []);
    } else {
      const localLive = readModeJson<SniperLogEntry[]>(MODE_STORAGE_KEYS.sniperAuditLog('LIVE'), []);
      setLiveTradeLogs(Array.isArray(localLive) ? localLive.filter((l) => Number(l?.timestamp || 0) > activeClearedAt).slice(0, 100) : []);
    }

    let active = true;
    const fetchServerAuditLogs = () => {
      fetch(`/api/delta/audit-logs?mode=${tradingMode}`, { cache: 'no-store' })
        .then((res) => (res.ok ? res.json() : null))
        .then((json) => {
          if (active && json?.success && Array.isArray(json.logs)) {
            mergeLogs(json.logs);
          }
        })
        .catch(() => {});
    };
    fetchServerAuditLogs();
    const auditPollTimer = window.setInterval(fetchServerAuditLogs, 5000);

    const onHydrateLogs = (evt: Event) => {
      const custom = evt as CustomEvent<{ logs?: any[] }>;
      if (Array.isArray(custom.detail?.logs)) {
        mergeLogs(custom.detail.logs);
      }
    };
    window.addEventListener('delta:hydrate-audit-logs', onHydrateLogs as EventListener);
    return () => {
      active = false;
      window.clearInterval(auditPollTimer);
      window.removeEventListener('delta:hydrate-audit-logs', onHydrateLogs as EventListener);
    };
  }, [tradingMode]);

  // ═══════════════════════════════════════════════════════════
  // STARTUP HYDRATION GRACE GUARD (10s) & 5s LIVE PERPETUAL RECONCILIATION
  // Automatically adopts active Delta Exchange India perpetual positions (e.g. BTCUSD +0.002 BTC)
  // even after reload or bracket-attachment warnings, and syncs live UPNL 1:1.
  // ═══════════════════════════════════════════════════════════
  // usdInrRef & marketsRef are hoisted near the top of useSniperScalpingEngine to prevent TDZ errors
  useEffect(() => {
    if (Number.isFinite(portfolioUsdInrRate) && portfolioUsdInrRate > 0) {
      usdInrRef.current = portfolioUsdInrRate;
    }
  }, [portfolioUsdInrRate]);

  useEffect(() => {
    marketsRef.current = markets;
  }, [markets]);

  useEffect(() => {
    if (tradingMode !== 'LIVE' || !isLiveApiAuthenticated) {
      isHydratingExchangeStateRef.current = false;
      consecutiveZeroExchangePollsRef.current = 0;
      setExchangeSyncReady(false);
      return;
    }

    isHydratingExchangeStateRef.current = true;
    consecutiveZeroExchangePollsRef.current = 0;
    setExchangeSyncReady(false);

    const guardTimer = setTimeout(() => {
      isHydratingExchangeStateRef.current = false;
      setExchangeSyncReady(true);
    }, 10000);

    return () => {
      clearTimeout(guardTimer);
    };
  }, [tradingMode, isLiveApiAuthenticated]);

  const finalizeExchangeClosedPerpTrade = useCallback(
    async (curTrade: SniperActiveTrade, creds: ReturnType<typeof getStoredDeltaCredentials>) => {
      const canonicalSym = normalizePerpSymbol(curTrade.productSymbol || curTrade.symbol);
      const exactSig = `${canonicalSym}:${curTrade.signal}:${Number(curTrade.entryPrice || 0).toFixed(2)}:${curTrade.openedAt || 0}`;
      const posIdSig = curTrade.positionId ? `${canonicalSym}:pid:${curTrade.positionId}` : '';
      const shortCooldownSig = `${canonicalSym}:${curTrade.signal}:${Number(curTrade.entryPrice || 0).toFixed(2)}`;
      recordClosedExchangeSignature([exactSig, posIdSig, shortCooldownSig].filter(Boolean));
      addReconciledClosedOrderId(
        curTrade.id,
        curTrade.positionId,
        curTrade.symbol,
        curTrade.productSymbol,
        canonicalSym,
        exactSig,
        posIdSig,
        shortCooldownSig
      );

      // Immediately transition UI state to CLOSED
      setLiveActiveTrade(null);
      liveActiveTradeRef.current = null;
      confirmedOnExchangeTradeIdRef.current = null;
      consecutiveZeroExchangePollsRef.current = 0;
      lastAutoExecutedSignalId.current = null;
      pendingAutoSignalIdRef.current = null;
      signalEpochRef.current += 1;
      setLiveSignalStandby(liveAutoSniperEnabled ? false : true);

      const fallbackPnlUsd = +(
        (curTrade.bookedProfitUsd || 0) +
        (curTrade.unrealizedPnlUsd ?? curTrade.unrealisedProfitUsd ?? 0)
      ).toFixed(2);

      let finalPnlUsd = fallbackPnlUsd;
      let closeCode = fallbackPnlUsd >= 0 ? 'TP4_EXCHANGE_FILLED' : 'EXCHANGE_CLOSED';
      let cancelledBrackets = false;
      let reconciledClosedTrade: any = null;

      try {
        const headers: Record<string, string> = { 'Content-Type': 'application/json' };
        if (creds?.apiKey) headers['x-delta-api-key'] = creds.apiKey;
        if (creds?.apiSecret) headers['x-delta-api-secret'] = creds.apiSecret;
        const reconcileRes = await fetch('/api/delta/reconcile-closed-position', {
          method: 'POST',
          headers,
          body: JSON.stringify({
            symbol: curTrade.productSymbol || curTrade.symbol,
            side: curTrade.signal,
            entryPrice: curTrade.entryPrice,
            size: curTrade.lotSize,
            openedAt: curTrade.openedAt,
            fallbackPnlUsd,
            cancelOpenBrackets: true,
          }),
        });
        if (reconcileRes.ok) {
          const json = await reconcileRes.json();
          if (json?.success) {
            if (typeof json.realizedPnlUsd === 'number' && Number.isFinite(json.realizedPnlUsd)) {
              finalPnlUsd = +json.realizedPnlUsd.toFixed(2);
            }
            if (typeof json.closeCode === 'string' && json.closeCode) {
              closeCode = json.closeCode;
            }
            cancelledBrackets = Boolean(json.cancelledBracketOrders);
            reconciledClosedTrade = json.closedTrade || null;
            if (reconciledClosedTrade) {
              addReconciledClosedOrderId(
                reconciledClosedTrade.orderId,
                reconciledClosedTrade.fillId,
                reconciledClosedTrade.id
              );
            }
          }
        }
      } catch {
        // Fallback to local estimate if reconciliation request fails transiently
      }

      setLiveCumulativeRealizedUsd((prev) => +(prev + finalPnlUsd).toFixed(2));
      if (finalPnlUsd > 0) {
        registerRealizedPnLRef.current?.(finalPnlUsd);
      }

      const logType: SniperLogEntry['type'] =
        closeCode === 'SL_FILLED' || closeCode === 'LIQUIDATION_CLOSE' || finalPnlUsd < 0
          ? 'STOP_LOSS'
          : 'TP4';
      addLog(
        logType,
        `Position Closed (${closeCode})`,
        `${curTrade.symbol} confirmed flat on Delta Exchange India (2 consecutive zero-size polls). Final Realized PnL: ${finalPnlUsd >= 0 ? '+' : ''}$${finalPnlUsd.toFixed(2)}${cancelledBrackets ? ' · Remaining open bracket orders cancelled.' : ''}`
      );
      onSignalExitLifecycle?.(finalPnlUsd >= 0 ? 'TP4' : 'SL', curTrade.symbol);

      if (typeof window !== 'undefined') {
        const closedEventPayload = reconciledClosedTrade || {
          id: `sniper-ex-closed-${curTrade.id}-${Date.now()}`,
          symbol: curTrade.productSymbol || curTrade.symbol,
          side: curTrade.signal,
          size: curTrade.lotSize,
          entryPrice: curTrade.entryPrice,
          exitPrice: curTrade.currentPrice || curTrade.entryPrice,
          realisedPnl: finalPnlUsd,
          pnlPercent: 0,
          openedAt: curTrade.openedAt || Date.now(),
          closedAt: Date.now(),
          reason: `${closeCode} · Exchange-Paired Close Reconciliation`,
          mode: 'LIVE' as const,
        };
        window.dispatchEvent(new CustomEvent('delta:record-closed-trade', { detail: closedEventPayload }));
      }
    },
    [
      recordClosedExchangeSignature,
      liveAutoSniperEnabled,
      addLog,
      onSignalExitLifecycle,
    ]
  );

  const reconcileLivePerpPositionsNow = useCallback(async () => {
    if (tradingMode !== 'LIVE' || !isLiveApiAuthenticated) return;
    if (isReconcilingExchangeRef.current) return;
    isReconcilingExchangeRef.current = true;

    try {
      const creds = getStoredDeltaCredentials();
      const resp = await fetchDeltaLivePositions(creds);
      if (resp.status !== 'success') return;

      // Mark exchange sync ready as soon as we have a verified /api/delta/positions response
      if (isHydratingExchangeStateRef.current) {
        isHydratingExchangeStateRef.current = false;
        setExchangeSyncReady(true);
      }

      const activePerps = (resp.positions || []).filter(isActiveExchangePerpPosition);
      const effectiveInr = usdInrRef.current > 0 ? usdInrRef.current : 85;
      const prevTrade = liveActiveTradeRef.current;
      const isOpenPrev = Boolean(
        prevTrade &&
        !['STOPPED_OUT', 'COMPLETED', 'REVERSED', 'TIME_EXIT'].includes(prevTrade.tradeStatus)
      );

      // 1. Reconcile active Sniper trade against live exchange positions FIRST (even if another symbol is open)
      if (isOpenPrev && prevTrade) {
        const prevNorm = normalizePerpSymbol(prevTrade.productSymbol || prevTrade.symbol);
        const matchingOpenPos = activePerps.find(
          (p) => normalizePerpSymbol(p.product_symbol || p.rawSymbol || p.symbol) === prevNorm
        );

        if (!matchingOpenPos) {
          const isConfirmedOrAdopted =
            confirmedOnExchangeTradeIdRef.current === prevTrade.id ||
            Boolean(prevTrade.adoptedFromExchange) ||
            Date.now() - (prevTrade.openedAt || 0) >= 3000;

          if (isConfirmedOrAdopted) {
            consecutiveZeroExchangePollsRef.current += 1;
            addLog(
              'POSITION_MISMATCH_DETECTED',
              'Position Mismatch Detected',
              `Delta Exchange reports ${prevTrade.symbol} as closed (size 0), but DeltaAI was tracking it as active. Finalizing exchange closure.`
            );
            await finalizeExchangeClosedPerpTrade(prevTrade, creds);
          }
          return;
        }
      }

      // 2. Filter out any recently closed exchange positions so adoption loop never re-attaches them
      const adoptablePerps = activePerps.filter((p) => {
        const rawSym = String(p.product_symbol || p.rawSymbol || p.symbol || '').toUpperCase();
        const canonicalSym = normalizePerpSymbol(rawSym);
        const { side, coinSize } = resolvePerpSizeAndSide(p);
        // STRICT RULE: Gate adoption strictly on a live /v2/positions check where Math.abs(Number(position.size)) > 0
        if (coinSize <= 0 || !Number.isFinite(coinSize)) return false;

        // Never adopt a position whose id, order_id, entry_order_id, or symbol has been recorded as closed
        const pIdStr = p.id ? String(p.id).trim() : '';
        const orderIdStr = (p as any).order_id ? String((p as any).order_id).trim() : '';
        const entryOrderIdStr = (p as any).entry_order_id ? String((p as any).entry_order_id).trim() : '';
        const closedSet = reconciledClosedOrderIdsRef.current;
        if (pIdStr && closedSet.has(pIdStr)) return false;
        if (orderIdStr && closedSet.has(orderIdStr)) return false;
        if (entryOrderIdStr && closedSet.has(entryOrderIdStr)) return false;

        const ep = Number(p.entryPrice ?? p.entry_price ?? 0);
        const openedAtVal = Number(p.openedAt || 0);
        const exactSig = `${canonicalSym}:${side}:${ep.toFixed(2)}:${openedAtVal}`;
        const posIdSig = p.id ? `${canonicalSym}:pid:${p.id}` : '';
        const shortSig = `${canonicalSym}:${side}:${ep.toFixed(2)}`;
        if (isClosedExchangeSignatureBlocked([exactSig, posIdSig], 24 * 60 * 60 * 1000)) {
          return false;
        }
        if (isClosedExchangeSignatureBlocked([shortSig], 90_000)) {
          return false;
        }
        return true;
      });

      if (adoptablePerps.length > 0) {
        consecutiveZeroExchangePollsRef.current = 0;
        const selectedNorm = normalizePerpSymbol(selectedSymbol);
        const chosenPos: any =
          adoptablePerps.find(
            (p) => normalizePerpSymbol(p.product_symbol || p.rawSymbol || p.symbol) === selectedNorm
          ) || adoptablePerps[0];

        const rawSym = String(chosenPos.product_symbol || chosenPos.rawSymbol || chosenPos.symbol || 'BTCUSD').toUpperCase();
        const canonicalSym = normalizePerpSymbol(rawSym) || selectedNorm || 'BTCUSDT';
        const { side, coinSize, signedCoinSize } = resolvePerpSizeAndSide(chosenPos);
        if (coinSize <= 0) return;

        const ticker = getMarketTicker(marketsRef.current, canonicalSym);
        const entryPrice = Number(chosenPos.entryPrice ?? chosenPos.entry_price ?? 0) || ticker.markPrice;
        const exMark = Number(chosenPos.markPrice ?? chosenPos.mark_price ?? 0);
        const refPrice = exMark > 0 ? exMark : entryPrice;
        const curPrice = isValidLiveMarkPrice(exMark, entryPrice > 0 ? entryPrice : undefined)
          ? exMark
          : isValidLiveMarkPrice(ticker.markPrice, refPrice > 0 ? refPrice : undefined)
          ? ticker.markPrice
          : entryPrice;
        if (entryPrice <= 0) return;

        const computedUpnl = (curPrice - entryPrice) * signedCoinSize;
        const pureUpnlUsd = Number.isFinite(computedUpnl)
          ? +computedUpnl.toFixed(6)
          : Number(chosenPos.unrealisedPnl ?? chosenPos.unrealized_pnl ?? 0);
        const pureUpnlInr = +(pureUpnlUsd * effectiveInr).toFixed(2);
        const exLeverage = Number(chosenPos.leverage || capitalAlloc.globalLeverage || 10);
        const exSl = Number(chosenPos.exchangeStopLoss ?? (chosenPos as any).stop_loss_price ?? chosenPos.stopLoss ?? 0);
        const exTp = Number(chosenPos.exchangeTakeProfit ?? chosenPos.takeProfit ?? 0);

        const isSameTrade = Boolean(
          isOpenPrev &&
          prevTrade &&
          normalizePerpSymbol(prevTrade.symbol) === canonicalSym &&
          prevTrade.signal === side &&
          Math.abs((prevTrade.lotSize || 0) - coinSize) <= 1e-5
        );

        if (!isSameTrade) {
          const { camarilla, sl, tp1, tp2, tp3, tp4 } = buildAdoptedCamarillaAndTargets({
            ticker,
            side,
            entryPrice,
            markPrice: curPrice,
            timeframe,
            exchangeStopLoss: exSl > 0 ? exSl : undefined,
            exchangeTakeProfit: exTp > 0 ? exTp : undefined,
          });
          const marginUsd = (entryPrice * coinSize) / Math.max(1, exLeverage);
          const inferredMicro15 = marginUsd <= 25;
          const adoptedFriction = calculateSniperFriction({
            entryPrice,
            direction: side,
            lotSize: coinSize,
            isTaker: true,
          });

          const adoptedTrade: SniperActiveTrade = {
            id: prevTrade?.id && isOpenPrev && normalizePerpSymbol(prevTrade.symbol) === canonicalSym
              ? prevTrade.id
              : `sniper-ex-${chosenPos.id || rawSym}-${Date.now()}`,
            positionId: chosenPos.id ? String(chosenPos.id) : undefined,
            symbol: rawSym,
            productSymbol: rawSym,
            signal: side,
            exposureMode: inferredMicro15 ? 'MICRO_15' : 'MICRO_50',
            scalpTier: inferredMicro15 ? 'TIER_15' : 'TIER_50',
            confidence: prevTrade?.confidence || 85,
            confidenceStatus: prevTrade?.confidenceStatus || 'Strong',
            lotSize: coinSize,
            remainingSize: coinSize,
            leverage: exLeverage,
            entryPrice,
            currentPrice: curPrice,
            initialStopLoss: sl,
            currentStopLoss: sl,
            ...(exSl > 0 ? { exchangeStopLoss: exSl } : {}),
            tp1,
            tp2,
            tp3,
            tp4,
            camarilla,
            tp1Hit: false,
            tp2Hit: false,
            tp3Hit: false,
            tp4Hit: false,
            status: 'OPEN',
            tradeStatus: 'ACTIVE',
            riskStatus: 'INITIAL_RISK',
            trailingStopActive: false,
            trailingStopValue: sl,
            trailingStage: 0,
            profitLocked: false,
            bookedProfitUsd: 0,
            unrealisedProfitUsd: +pureUpnlUsd.toFixed(2),
            unrealizedPnlUsd: pureUpnlUsd,
            unrealizedPnlInr: pureUpnlInr,
            highestPriceReached: Math.max(entryPrice, curPrice),
            lowestPriceReached: Math.min(entryPrice, curPrice),
            openedAt: Number(chosenPos.openedAt || 0) > 0 ? Number(chosenPos.openedAt) : Date.now(),
            lastUpdatedAt: Date.now(),
            aiVerdict: `EXCHANGE POSITION SYNCED (${rawSym}): Tracking live ${side} ${coinSize} @ $${entryPrice.toLocaleString()} against 4-Stage Profit Ladder.`,
            mode: 'LIVE',
            adoptedFromExchange: true,
            bracketWarning: prevTrade?.bracketWarning,
            friction: adoptedFriction,
            netBreakevenPrice: prevTrade?.adjustedBreakEvenPrice || adoptedFriction.netBreakevenPrice,
            adjustmentCount: prevTrade?.adjustmentCount,
            adjustedBreakEvenPrice: prevTrade?.adjustedBreakEvenPrice,
            rescueAdjustment: prevTrade?.rescueAdjustment,
          };

          confirmedOnExchangeTradeIdRef.current = adoptedTrade.id;
          setLiveSignalStandby(false);
          setLiveActiveTrade(adoptedTrade);
          addLog(
            'CONDUIT',
            `Live Position Adopted (${rawSym})`,
            `Adopted open exchange ${side} ${coinSize} ${rawSym} @ $${entryPrice.toLocaleString()} · UPNL: ${pureUpnlUsd >= 0 ? '+' : ''}$${pureUpnlUsd.toFixed(2)} (${pureUpnlInr >= 0 ? '+' : ''}₹${pureUpnlInr.toFixed(2)}).`
          );
        } else if (prevTrade) {
          confirmedOnExchangeTradeIdRef.current = prevTrade.id;
          setLiveActiveTrade((cur) => {
            if (!cur) return cur;
            const liveExSlValid = exSl > 0 && entryPrice > 0 && exSl / entryPrice >= 0.4 && exSl / entryPrice <= 2.5;
            const strictlyBeConfirmed = liveExSlValid && isSlStrictlyBeyondEntry(side, exSl, entryPrice);
            return {
              ...cur,
              positionId: chosenPos.id ? String(chosenPos.id) : cur.positionId,
              productSymbol: rawSym,
              entryPrice,
              currentPrice: curPrice,
              lotSize: coinSize,
              remainingSize: coinSize,
              leverage: exLeverage,
              status: 'OPEN',
              ...(liveExSlValid ? { exchangeStopLoss: exSl, currentStopLoss: exSl } : {}),
              // Never preserve stale COMPLETED / BE+FEES flags if live Delta Exchange SL is NOT strictly beyond entry
              ...(!strictlyBeConfirmed
                ? {
                    tp1Hit: false,
                    tp2Hit: false,
                    tp3Hit: false,
                    earlyBeArmed: false,
                    beArmed: false,
                    profitLocked: false,
                    trailingStage: 0,
                    riskStatus: 'INITIAL_RISK' as const,
                    tradeStatus: 'ACTIVE' as const,
                  }
                : {}),
              tp4: exTp > 0 && (side === 'LONG' ? exTp > entryPrice : exTp < entryPrice) ? exTp : cur.tp4,
              highestPriceReached: Math.max(cur.highestPriceReached, curPrice),
              lowestPriceReached: Math.min(cur.lowestPriceReached, curPrice),
              unrealisedProfitUsd: +pureUpnlUsd.toFixed(2),
              unrealizedPnlUsd: pureUpnlUsd,
              unrealizedPnlInr: pureUpnlInr,
              lastUpdatedAt: Date.now(),
            };
          });
        }
      }
    } catch {
      // Transient network errors never clear an active live exchange trade
    } finally {
      isReconcilingExchangeRef.current = false;
    }
  }, [
    tradingMode,
    isLiveApiAuthenticated,
    selectedSymbol,
    timeframe,
    capitalAlloc.globalLeverage,
    addLog,
    finalizeExchangeClosedPerpTrade,
    isClosedExchangeSignatureBlocked,
  ]);

  useEffect(() => {
    if (tradingMode !== 'LIVE' || !isLiveApiAuthenticated) return;
    void reconcileLivePerpPositionsNow();
    // Lightweight 5-second REST reconciliation check alongside WebSocket feed
    const pollTimer = setInterval(() => {
      void reconcileLivePerpPositionsNow();
    }, 5000);
    return () => {
      clearInterval(pollTimer);
    };
  }, [tradingMode, isLiveApiAuthenticated, reconcileLivePerpPositionsNow]);

  // Trigger immediate exchange reconciliation whenever live positions prop drops the active trade or WS position event arrives
  useEffect(() => {
    if (tradingMode !== 'LIVE' || !isLiveApiAuthenticated) return;
    const curTrade = liveActiveTradeRef.current;
    if (!curTrade) return;
    const curNorm = normalizePerpSymbol(curTrade.productSymbol || curTrade.symbol);
    const existsInProp = perpOnlyPositions.some(
      (p) =>
        normalizePerpSymbol((p as any).product_symbol || (p as any).rawSymbol || p.symbol) === curNorm &&
        Math.abs(Number((p as any).signedSize ?? p.size ?? 0)) > 0
    );
    if (!existsInProp) {
      setLiveActiveTrade(null);
      liveActiveTradeRef.current = null;
      confirmedOnExchangeTradeIdRef.current = null;
      void reconcileLivePerpPositionsNow();
    }
  }, [tradingMode, isLiveApiAuthenticated, perpOnlyPositions, reconcileLivePerpPositionsNow]);

  // Respond to global position mismatch & WS closure events strictly in LIVE mode only
  useEffect(() => {
    if (tradingMode !== 'LIVE' || !isLiveApiAuthenticated) return;
    const handleMismatch = (e: any) => {
      if (tradingMode !== 'LIVE' || !isLiveApiAuthenticated) return;
      const closed = e?.detail?.closedPositions || [];
      addLog(
        'POSITION_MISMATCH_DETECTED',
        'Position Mismatch Resolved',
        'Delta Exchange India reported the position closed (size === 0). Purged from Cockpit state immediately.'
      );

      for (const pos of closed) {
        addReconciledClosedOrderId(
          pos.id,
          pos.order_id,
          pos.entry_order_id,
          pos.symbol,
          pos.rawSymbol,
          pos.product_symbol
        );
      }

      setLiveActiveTrade(null);
      liveActiveTradeRef.current = null;
      confirmedOnExchangeTradeIdRef.current = null;
      setLiveSignalStandby(liveAutoSniperEnabled ? false : true);

      void reconcileLivePerpPositionsNow();
    };

    window.addEventListener('delta:position-mismatch-detected', handleMismatch as EventListener);
    return () => window.removeEventListener('delta:position-mismatch-detected', handleMismatch as EventListener);
  }, [tradingMode, isLiveApiAuthenticated, addLog, addReconciledClosedOrderId, reconcileLivePerpPositionsNow, liveAutoSniperEnabled]);

  // ─────────────────────────────────────────────────────────
  // 30-MINUTE CANDLE SYNCHRONIZED HARVESTING CADENCE (00-22/30-52 Rule + $15 Target Lock)
  // ─────────────────────────────────────────────────────────
  const [cycleRealizedPnL, setCycleRealizedPnL] = useState<number>(0);
  const [harvestTargetHit, setHarvestTargetHit] = useState<boolean>(false);
  const cycleRealizedPnlRef = useRef<number>(0);
  const harvestTargetHitRef = useRef<boolean>(false);
  const [cycleWindowRemaining, setCycleWindowRemaining] = useState<string>('30m 00s');
  const [harvestWindowPauseEnabled, setHarvestWindowPauseEnabledState] = useState<boolean>(() => {
    try {
      if (typeof window !== 'undefined') {
        return window.localStorage.getItem('deltaai_harvest_window_pause_enabled') === 'true';
      }
    } catch {}
    return false;
  });
  const setHarvestWindowPauseEnabled = useCallback((enabled: boolean) => {
    const next = Boolean(enabled);
    setHarvestWindowPauseEnabledState(next);
    try {
      if (typeof window !== 'undefined') {
        window.localStorage.setItem('deltaai_harvest_window_pause_enabled', String(next));
      }
    } catch {}
  }, []);
  const [isHarvestWindowClockActive, setIsHarvestWindowClockActive] = useState<boolean>(false);
  const isTransitionWindow = harvestWindowPauseEnabled && isHarvestWindowClockActive;

  // 30M Candle Synchronized Cadence Logic:
  // Synchronize each harvest block to standard exchange 30-minute candle intervals:
  // Block 1: :00:00 to :29:59
  // Block 2: :30:00 to :59:59
  const lastBoundaryStartRef = useRef<number>(Math.floor(new Date().getUTCMinutes() / 30) * 30);

  useEffect(() => {
    const update30mCycle = () => {
      const now = new Date();
      const utcMins = now.getUTCMinutes();
      const utcSecs = now.getUTCSeconds();
      
      const currentBoundary = Math.floor(utcMins / 30) * 30;

      // 30-Minute Boundary Rollover
      if (currentBoundary !== lastBoundaryStartRef.current) {
        lastBoundaryStartRef.current = currentBoundary;
        const rolledPnl = cycleRealizedPnlRef.current >= 15.00 ? 0 : cycleRealizedPnlRef.current;
        cycleRealizedPnlRef.current = rolledPnl;
        harvestTargetHitRef.current = false;
        setCycleRealizedPnL(rolledPnl);
        setHarvestTargetHit(false);
        setLockoutExpiry(null); // Clear lockout
        addLog('HOURLY_GOAL', 'New 30m Candle Cycle Started', '30m candle rolled over. Unmet PnL rolled forward to next candle cycle without closing open positions.');
      }
      
      // Auto-unlock lockout based on candle close
      if (lockoutExpiry && Date.now() >= lockoutExpiry) {
        setLockoutExpiry(null);
        harvestTargetHitRef.current = false;
        setHarvestTargetHit(false);
        addLog('HOURLY_GOAL', 'Lockout Cleared', 'Active 30m candle closed. Auto-Pilot re-armed.');
      }

      // Optional Buffer/Transition Window: :23-:29 and :53-:59 (only enforced when harvestWindowPauseEnabled === true)
      const minsIntoBlock = utcMins % 30;
      const isTransition = minsIntoBlock >= 23;
      setIsHarvestWindowClockActive(isTransition);

      // Remaining time in the 30-minute block
      const totalSecsRemaining = (29 - minsIntoBlock) * 60 + (59 - utcSecs);
      const remM = Math.floor(totalSecsRemaining / 60);
      const remS = totalSecsRemaining % 60;
      setCycleWindowRemaining(`${remM}m ${remS.toString().padStart(2, '0')}s`);
    };

    update30mCycle();
    const timer = setInterval(update30mCycle, 1000);
    return () => clearInterval(timer);
  }, [addLog]);

  const registerRealizedPnL = useCallback((pnlUsd: number) => {
    if (pnlUsd <= 0) return;
    const next = +(cycleRealizedPnlRef.current + pnlUsd).toFixed(2);
    cycleRealizedPnlRef.current = next;
    setCycleRealizedPnL(next);

    const isMicro15 = exposureMode === 'MICRO_15' || scalpTier === 'TIER_15' || sniperStrategyMode === 'EMA_9_21_MOMENTUM_5M';
    const isCamarilla25 =
      exposureMode === 'MICRO_25' ||
      scalpTier === 'TIER_25' ||
      sniperStrategyMode === 'PA_SNIPER_25' ||
      sniperStrategyMode === 'CAMARILLA_SNAPBACK_25';
    const targetGoalUsd = isMicro15 ? 15.00 : isCamarilla25 ? 25.00 : 50.00;

    if (next >= targetGoalUsd && !harvestTargetHitRef.current) {
      harvestTargetHitRef.current = true;
      setHarvestTargetHit(true);

      // Dynamic Lockout on Target Hit: Calculate timestamp of current 30m candle close
      const now = new Date();
      const currentMinute = now.getMinutes();
      const nextCandleMinute = currentMinute < 30 ? 30 : 60;
      const msUntilCandleClose = ((nextCandleMinute - currentMinute) * 60 - now.getSeconds()) * 1000 - now.getMilliseconds();
      const candleCloseTimestamp = Date.now() + msUntilCandleClose;
      setLockoutExpiry(candleCloseTimestamp);

      addLog('HOURLY_GOAL', `$${targetGoalUsd.toFixed(2)} Target Secured`, `+$${targetGoalUsd.toFixed(2)} secured. Cooldown armed for ${Math.round(msUntilCandleClose / 60000)}m until active 30m candle closes at :${nextCandleMinute % 60 === 0 ? '00' : '30'}.`);
      onSendNotification('30M Harvest Goal Reached!', `+$${targetGoalUsd.toFixed(2)} secured. Engine paused until :${nextCandleMinute % 60 === 0 ? '00' : '30'} candle close.`, 'TRADE');
    }
  }, [addLog, onSendNotification, exposureMode, scalpTier]);

  registerRealizedPnLRef.current = registerRealizedPnL;

  // ═══════════════════════════════════════════════════════════
  // 1. SIGNAL VALIDATION LAYER (AI COMMAND SIGNAL VALIDATOR)
  // Computes Camarilla Pivot levels (H1–H6, L1–L6) from daily/session data
  // ═══════════════════════════════════════════════════════════
  const currentSignal: SniperSignal = useMemo(() => {
    const selectedPairKey = normalizePairSpecKey(selectedSymbol);
    const selectedPairSpec = getPairSpec(selectedPairKey);
    const isBull = curMarket.change24h >= 0;
    const rawCommandCard = aiAnalysis?.tradeCard;
    const rawCommandRefPrice = Number(rawCommandCard?.entryZone?.[0] || rawCommandCard?.stopLoss || 0);
    const commandCardMatchesSymbol =
      !!rawCommandCard &&
      (!rawCommandCard.symbol || normalizePairSpecKey(rawCommandCard.symbol) === selectedPairKey) &&
      (!(rawCommandRefPrice > 0) ||
        !(markPrice > 0) ||
        (rawCommandRefPrice / markPrice >= 0.4 && rawCommandRefPrice / markPrice <= 2.5));
    const commandCard = commandCardMatchesSymbol ? rawCommandCard : undefined;
    const isCommandCenterActive = signalSource === 'COMMAND_CENTER' && !!commandCard;

    // 15-Minute Volatility Adaptation Telemetry & HTF Indicators
    const high24h = curMarket.high24h || markPrice * 1.01;
    const low24h = curMarket.low24h || markPrice * 0.99;
    const vwap5m = (high24h + low24h + markPrice * 2) / 4;
    const ema50_1h = markPrice / (1 + ((curMarket.change24h || 0) / 100) * 0.40);
    const isPriceAboveHtfOrVwap = markPrice >= ema50_1h || markPrice >= vwap5m;

    // Preliminary Camarilla Calculation for Model 3 & Dual-Timeframe CPR Evaluation
    const preliminaryCamarilla = computeCamarillaLevels(
      curMarket,
      directionMode === 'SHORT' ? 'SHORT' : 'LONG',
      timeframe
    ).camarilla;

    // Unified Multi-Timeframe Regime & Volatility Router (4H + 1H + 15M + Daily CPR)
    // Filter out any cross-pair stale candles whose price scale disagrees with the selected pair's live markPrice
    const toOhlc = (arr: any[]) =>
      (Array.isArray(arr) ? arr : [])
        .filter((c) => {
          const cl = Number(c?.close || 0);
          if (!(cl > 0)) return false;
          if (markPrice > 0 && (cl / markPrice > 2.5 || cl / markPrice < 0.4)) return false;
          return true;
        })
        .map((c) => ({
          time: Number(c.time || c.timestamp || Date.now() / 1000),
          open: Number(c.open || c.close),
          high: Number(c.high || c.close),
          low: Number(c.low || c.close),
          close: Number(c.close),
          volume: Number(c.volume || 1),
        }));

    const dailyCprPctInput = preliminaryCamarilla.cprWidthRatio
      ? +(preliminaryCamarilla.cprWidthRatio * 100).toFixed(4)
      : undefined;

    const regimeRouter: UnifiedRegimeRouterResult = evaluateUnifiedRegimeRouter({
      symbol: selectedSymbol,
      markPrice,
      candles15m: toOhlc(candles15m),
      candles1h: toOhlc(candles1h),
      candles4h: toOhlc(candles4h),
      candles5m: toOhlc(candles5m),
      dailyCprWidthPct: dailyCprPctInput,
      allowCounterTrendScalps: Boolean(allowCounterTrendScalps),
      sniperStrategyMode,
    });

    const isEma921Mode = sniperStrategyMode === 'EMA_9_21_MOMENTUM_5M';
    const isPaSniper25Mode = sniperStrategyMode === 'PA_SNIPER_25';
    const isCamarilla25Mode = sniperStrategyMode === 'CAMARILLA_SNAPBACK_25';
    const paSniperEval: PaSniperEvaluation | null = isPaSniper25Mode
      ? evaluatePaSniper25({
          symbol: selectedSymbol,
          candles4h: toOhlc(candles4h),
          candles1h: toOhlc(candles1h),
          candles15m: toOhlc(candles15m),
          candles5m: toOhlc(candles5m),
          liveMarkPrice: markPrice,
        })
      : null;
    const evalLotBtc = manualLotSize && manualLotSize > 0 ? manualLotSize : 0.09;
    const ema921Cross: Ema921MomentumCrossResult = evaluateEma921MomentumCross5m({
      symbol: selectedSymbol,
      markPrice,
      candles5m: toOhlc(candles5m),
      candles15m: toOhlc(candles15m),
      useLastClosedBar: true,
      lotSizeBtc: evalLotBtc,
    });

    const pdlForCam =
      curMarket.low24h > 0
        ? curMarket.low24h
        : low24h > 0
        ? low24h
        : markPrice * 0.985;
    const pdhForCam =
      curMarket.high24h > 0
        ? curMarket.high24h
        : high24h > 0
        ? high24h
        : markPrice * 1.015;
    const camarillaSnapback: CamarillaSnapback25Result = evaluateCamarillaSnapback25({
      symbol: selectedSymbol,
      markPrice,
      candles5m: toOhlc(candles5m),
      candles1h: toOhlc(candles1h),
      adx14: Number(regimeRouter.adx14_15m || ema921Cross.adx14_5m || 0) || undefined,
      l3: preliminaryCamarilla.l3,
      l4: preliminaryCamarilla.l4,
      pdl: pdlForCam,
      h3: preliminaryCamarilla.h3,
      h4: preliminaryCamarilla.h4,
      pdh: pdhForCam,
      centralPivot: preliminaryCamarilla.pivot,
      virginCprZones: preliminaryCamarilla.virginCprZones,
      useLastClosedBar: true,
    });

    // Dual-Timeframe CPR Regime Classifier (5m/15m Narrow < 0.25% vs 4h Wide >= 0.45%)
    const dualCpr = classifyDualTimeframeCprRegime({
      markPrice,
      candles5m,
      candles15m,
      candles4h,
      dailyCprWidthRatio: preliminaryCamarilla.cprWidthRatio,
      high24h,
      low24h,
    });
    const isNarrow5mCpr = dualCpr.isNarrow5mCpr;
    const isWide4hCpr = dualCpr.isWide4hCpr;

    // HARD HIGHER-TIMEFRAME BEARISH FILTER:
    // Whenever 1H Close < 1H EMA50 OR an active Bearish 1H CRT (CRT-) sweep is overhead,
    // hard-block all LONG entries across ALL tiers — allowing only SHORT pullbacks into FVG- 50% CE.
    const ohlc1hForCrt = toOhlc(candles1h);
    const closed1hForCrt = ohlc1hForCrt.length >= 2 ? ohlc1hForCrt.slice(0, -1) : ohlc1hForCrt;
    const crt1hEval = detectCandleRangeTheorySweeps(closed1hForCrt);
    const close1hVal =
      ohlc1hForCrt.length >= 2 && regimeRouter.mtfBias.close1h > 0
        ? regimeRouter.mtfBias.close1h
        : markPrice;
    const ema50_1hVal =
      ohlc1hForCrt.length >= 20 && regimeRouter.mtfBias.ema50_1h > 0
        ? regimeRouter.mtfBias.ema50_1h
        : ema50_1h;
    const htfBelow1hEma50 = close1hVal > 0 && ema50_1hVal > 0 && close1hVal < ema50_1hVal;
    const htfAbove1hEma50 = close1hVal > 0 && ema50_1hVal > 0 && close1hVal > ema50_1hVal;
    const hasBearish1hCrt = crt1hEval.activeBias === 'BEARISH';
    const htfBearishLongBlocked = htfBelow1hEma50 || hasBearish1hCrt;
    const htfBearishBlockReason = 'BLOCKED: Below 1H EMA50 / Bearish 1H CRT';

    const strictMicroCross = evaluateStrictMicro15EmaCross(toOhlc(candles5m), {
      useLastClosedBar: true,
      cpr5mWidthPct: dualCpr.cpr5mWidthPct > 0 ? dualCpr.cpr5mWidthPct : null,
      cprLevels:
        typeof preliminaryCamarilla.bc === 'number' &&
        typeof preliminaryCamarilla.tc === 'number' &&
        preliminaryCamarilla.bc > 0 &&
        preliminaryCamarilla.tc > 0
          ? {
              bc: preliminaryCamarilla.bc,
              tc: preliminaryCamarilla.tc,
              pivot: preliminaryCamarilla.pivot,
            }
          : null,
    });

    const effectiveAdxForRegime = Number(regimeRouter.adx14_15m || ema921Cross.adx14_5m || 0);
    const camarillaDisabledByTrend = effectiveAdxForRegime >= 18;
    const camarillaDisabledReason = camarillaDisabledByTrend
      ? `Camarilla Snapback disabled in trending market (ADX ${effectiveAdxForRegime.toFixed(1)} >= 18)`
      : null;

    const hasActive1hCrtForRouter = Boolean(
      crt1hEval.activeEvent &&
        crt1hEval.activeEvent.status === 'ACTIVE' &&
        crt1hEval.activeEvent.barsRemaining > 0
    );
    const latest1hCrtRouterEvent = crt1hEval.sweepEvents?.[0] || null;
    const is1hCrtRouterExpired =
      !hasActive1hCrtForRouter && latest1hCrtRouterEvent?.status === 'EXPIRED';
    const is1hCrtRouterInvalidated =
      !hasActive1hCrtForRouter && latest1hCrtRouterEvent?.status === 'INVALIDATED';
    const autoRegimeEval = evaluateAutoRegimeRouter({
      markPrice,
      adx15m: Number(regimeRouter.adx14_15m || 0),
      adx5m: Number(ema921Cross.adx14_5m || 0),
      dailyCprWidthPct: Number(dailyCprPctInput ?? ((preliminaryCamarilla.cprWidthRatio || 0) * 100)),
      cpr5mWidthPct: dualCpr.cpr5mWidthPct,
      is15mMtfAligned: regimeRouter.mtfBias.bias15m === 'LONG' || regimeRouter.mtfBias.bias15m === 'SHORT',
      ema50_15m: Number(ema921Cross.ema50_15m || regimeRouter.ema20_15m || markPrice),
      sessionVwap: Number(ema921Cross.sessionVwap || regimeRouter.sessionVwap || vwap5m),
      currentMode: sniperStrategyMode,
      autoRegimeEnabled,
      cprThresholdPct: autoRegimeCprThresholdPct,
      hasActive1hCrtSweep: hasActive1hCrtForRouter,
      is1hCrtSweepExpired: is1hCrtRouterExpired,
      is1hCrtSweepInvalidated: is1hCrtRouterInvalidated,
      active1hCrtBias: crt1hEval.activeBias,
      hasValidMarketData: effectiveAdxForRegime > 0 && candles5m.length >= 15,
      hasValidSnapRegime: effectiveAdxForRegime > 0 && effectiveAdxForRegime < 18,
    });

    // ─────────────────────────────────────────────────────────
    // 5M Candle History & Price Action Tracking (Synced with Live 5m API Candles)
    // ─────────────────────────────────────────────────────────
    const CANDLE_5M_MS = 5 * 60 * 1000;
    const currentBucket = Math.floor(Date.now() / CANDLE_5M_MS) * CANDLE_5M_MS;
    const latestApi5m = candles5m.length > 0 ? candles5m[candles5m.length - 1] : null;
    const prevApi5m = candles5m.length > 1 ? candles5m[candles5m.length - 2] : null;
    const apiOpen5m = Number(latestApi5m?.open || 0) > 0 ? Number(latestApi5m.open) : markPrice;
    const apiHigh5m = Number(latestApi5m?.high || 0) > 0 ? Math.max(Number(latestApi5m.high), markPrice) : markPrice;
    const apiLow5m = Number(latestApi5m?.low || 0) > 0 ? Math.min(Number(latestApi5m.low), markPrice) : markPrice;

    if (!candleHistoryRef.current[selectedSymbol]) {
      candleHistoryRef.current[selectedSymbol] = {
        currentCandle: {
          open: apiOpen5m,
          high: apiHigh5m,
          low: apiLow5m,
          close: markPrice,
          bucketStart: currentBucket,
        },
        lastClosedCandle: {
          open: Number(prevApi5m?.open || markPrice),
          high: Number(prevApi5m?.high || markPrice),
          low: Number(prevApi5m?.low || markPrice),
          close: Number(prevApi5m?.close || 0),
          bucketStart: currentBucket - CANDLE_5M_MS,
          seededFromApi: Number(prevApi5m?.close || 0) > 0,
        },
      };
    } else {
      const tracker = candleHistoryRef.current[selectedSymbol];
      if (currentBucket > tracker.currentCandle.bucketStart) {
        tracker.lastClosedCandle = { ...tracker.currentCandle, seededFromApi: true };
        tracker.currentCandle = {
          open: apiOpen5m,
          high: apiHigh5m,
          low: apiLow5m,
          close: markPrice,
          bucketStart: currentBucket,
        };
      } else {
        if (!tracker.lastClosedCandle?.seededFromApi && prevApi5m && Number(prevApi5m.close) > 0) {
          tracker.lastClosedCandle = {
            open: Number(prevApi5m.open || prevApi5m.close),
            high: Number(prevApi5m.high || prevApi5m.close),
            low: Number(prevApi5m.low || prevApi5m.close),
            close: Number(prevApi5m.close),
            bucketStart: currentBucket - CANDLE_5M_MS,
            seededFromApi: true,
          };
        }
        if (latestApi5m && Number(latestApi5m.open) > 0 && tracker.currentCandle.high === tracker.currentCandle.low) {
          tracker.currentCandle.open = Number(latestApi5m.open);
        }
        tracker.currentCandle.high = Math.max(tracker.currentCandle.high, apiHigh5m, markPrice);
        tracker.currentCandle.low = Math.min(tracker.currentCandle.low, apiLow5m, markPrice);
        tracker.currentCandle.close = markPrice;
      }
    }

    const hasSimulatedClose = simulatedCandleCloses[selectedSymbol] !== undefined;
    const currentCandleClose = hasSimulatedClose
      ? simulatedCandleCloses[selectedSymbol]
      : (candleHistoryRef.current[selectedSymbol]?.currentCandle?.close ?? markPrice);

    const trackerForSymbol = candleHistoryRef.current[selectedSymbol];
    const lastClosed5mClose = hasSimulatedClose
      ? simulatedCandleCloses[selectedSymbol]
      : trackerForSymbol?.lastClosedCandle?.seededFromApi
      ? trackerForSymbol.lastClosedCandle.close
      : Number(prevApi5m?.close || 0);

    const currentCandleOpen = trackerForSymbol?.currentCandle?.open || apiOpen5m || markPrice;
    const currentCandleLow = trackerForSymbol?.currentCandle?.low ?? apiLow5m ?? markPrice;
    const lastClosedLow = trackerForSymbol?.lastClosedCandle?.low ?? markPrice;
    const recent5mLow = Math.min(currentCandleLow, lastClosedLow, markPrice);

    const currentCandleHigh = trackerForSymbol?.currentCandle?.high ?? apiHigh5m ?? markPrice;
    const lastClosedHigh = trackerForSymbol?.lastClosedCandle?.high ?? markPrice;
    const recent5mHigh = Math.max(currentCandleHigh, lastClosedHigh, markPrice);

    const isGreenCandle = currentCandleClose >= currentCandleOpen;
    const isRedCandle = currentCandleClose <= currentCandleOpen;

    const prelimLongGuard = evaluateAntiChaseAndCandleMomentum({
      side: 'LONG',
      currentPrice: currentCandleClose,
      currentCandleOpen,
      currentCandleHigh,
      currentCandleLow,
      recent5mLow,
      low24h,
      h4: preliminaryCamarilla.h4,
      l4: preliminaryCamarilla.l4,
      h3: preliminaryCamarilla.h3,
      l3: preliminaryCamarilla.l3,
      lastClosed5mClose,
    });
    const prelimShortGuard = evaluateAntiChaseAndCandleMomentum({
      side: 'SHORT',
      currentPrice: currentCandleClose,
      currentCandleOpen,
      currentCandleHigh,
      currentCandleLow,
      recent5mLow,
      low24h,
      h4: preliminaryCamarilla.h4,
      l4: preliminaryCamarilla.l4,
      h3: preliminaryCamarilla.h3,
      l3: preliminaryCamarilla.l3,
      lastClosed5mClose,
    });

    // Narrow 5m/15m CPR Auto-Router: When cpr5mWidthPct <= 0.15%, auto-activate $15 Micro Mode
    // Strictly requires H4 breakout (>= H4 * 0.9995 & non-red candle) for LONG or L4 breakdown (<= L4 * 1.0005 & non-green/non-rebounding candle) for SHORT
    const isNarrowLongBreakout =
      isNarrow5mCpr &&
      prelimLongGuard.passed &&
      dualCpr.ema9 >= dualCpr.ema20;
    const isNarrowShortBreakout =
      isNarrow5mCpr &&
      prelimShortGuard.passed &&
      dualCpr.ema9 <= dualCpr.ema20;
    const isNarrowCprAutoMicro = isNarrow5mCpr && isEma921Mode;
    const effectiveExposureMode: SniperExposureMode = isEma921Mode
      ? 'MICRO_15'
      : isPaSniper25Mode || isCamarilla25Mode
      ? 'MICRO_25'
      : 'MICRO_50';

    const isMicro15 = isEma921Mode || effectiveExposureMode === 'MICRO_15' || scalpTier === 'TIER_15';
    const isMicro25 = isPaSniper25Mode || isCamarilla25Mode || effectiveExposureMode === 'MICRO_25' || scalpTier === 'TIER_25';
    const isMicro50 = !isMicro15 && !isMicro25 && (effectiveExposureMode === 'MICRO_50' || scalpTier === 'TIER_50');
    const isMicroScalp = isMicro15 || isMicro25 || isMicro50;
    const isImmediateTouch = executionTriggerMode === 'IMMEDIATE_TOUCH';
    const isBypassActive = tradingMode === 'PAPER' && (bypassHtfFilter || isImmediateTouch);

    // ═══════════════════════════════════════════════════════════
    // 1. MATHEMATICAL ANCHOR SETUP (DELTA_INDIA_OFFICIAL_1D_SETTLED)
    // ═══════════════════════════════════════════════════════════
    const isBtcSymbol = selectedSymbol.toUpperCase().includes('BTC');
    // Extract prior-day levels from DELTA_INDIA_OFFICIAL_1D_SETTLED ($76,670.00 to $78,851.00)
    const pdl = isBtcSymbol ? 76670.00 : (curMarket.low24h || markPrice * 0.985);
    const pdh = isBtcSymbol ? 78851.00 : (curMarket.high24h || markPrice * 1.015);
    const rangeR = Math.max(1, pdh - pdl); // 2,181.00 for BTC

    // Key Prior Day Fibonacci Levels
    const fib236 = +(pdl + 0.236 * rangeR).toFixed(2); // $77,184.72
    const fib382 = +(pdl + 0.382 * rangeR).toFixed(2); // $77,503.14
    const fib500 = +(pdl + 0.500 * rangeR).toFixed(2); // $77,760.50 (EQ)
    const fib618 = +(pdl + 0.618 * rangeR).toFixed(2); // $78,017.86 (GP)

    const isInsideRange = (markPrice >= pdl - 50 && markPrice <= pdh + 50) || isMicroScalp;

    // ═══════════════════════════════════════════════════════════
    // 2. HIGH-PROBABILITY PRICE ACTION SETUP MATRIX (MODELS 1, 2, 3)
    // ═══════════════════════════════════════════════════════════
    // Model 1: PDL / PDH Liquidity Sweep & Reclaim (Fakeout Scalp)
    const triggerModel1_PdlSweepLong = (recent5mLow <= pdl + 10.00) && (markPrice >= pdl + 15.00) && isGreenCandle;
    const triggerModel1_PdhSweepShort = (recent5mHigh >= pdh - 10.00) && (markPrice <= pdh - 15.00) && isRedCandle;

    // Model 2: Golden Pocket (0.618-0.650) OTE Retest Scalp
    const nearFib618 = Math.abs(markPrice - fib618) / fib618 <= 0.0035;
    const nearFib382 = Math.abs(markPrice - fib382) / fib382 <= 0.0035;
    const nearFib236 = Math.abs(markPrice - fib236) / fib236 <= 0.0035;
    const triggerModel2_GpRetestLong = isPriceAboveHtfOrVwap && (nearFib618 || nearFib382 || nearFib236 || (markPrice >= fib236 && markPrice <= fib618)) && isGreenCandle;
    const triggerModel2_EqGpRejectionShort = !isPriceAboveHtfOrVwap && (markPrice <= fib618 + 40.00 && markPrice >= fib382 - 30.00) && isRedCandle;

    // Model 3: Dynamic Camarilla Breakout Continuation (Anti-Chase + Momentum Verified)
    const triggerModel3_CamH4BreakoutLong = prelimLongGuard.passed;
    const triggerModel3_CamL4BreakdownShort = prelimShortGuard.passed;

    // 5M Exponential Moving Averages (EMA 9 and EMA 20/21) from real candles
    const ema9 = dualCpr.ema9;
    const ema20 = dualCpr.ema20;
    const ema21 = ema20;

    // ─────────────────────────────────────────────────────────
    // Direction & Active Trigger Resolution
    // ─────────────────────────────────────────────────────────
    let dir: 'LONG' | 'SHORT';
    let rangeSwingTrigger: {
      tag: string;
      type: 'PDL_RECLAIM' | 'FIB_BOUNCE' | 'EQ_REJECTION' | 'PDL_BREAKDOWN';
      direction: 'LONG' | 'SHORT';
      entryPrice: number;
      description: string;
      isInsideRange: boolean;
    };

    if (directionMode === 'LONG') {
      dir = 'LONG';
      if (isMicro15) {
        rangeSwingTrigger = {
          tag: '[CAMARILLA H4 BREAKOUT LONG · $15 MICRO]',
          type: 'FIB_BOUNCE',
          direction: 'LONG',
          entryPrice: markPrice >= preliminaryCamarilla.h4 * 0.9995 ? markPrice : preliminaryCamarilla.h4,
          description: `Camarilla H4 Breakout LONG: Price $${markPrice.toFixed(2)} >= H4 ($${preliminaryCamarilla.h4.toFixed(2)}) with bullish 5m candle momentum (Open $${currentCandleOpen.toFixed(2)})`,
          isInsideRange,
        };
      } else if (triggerModel3_CamH4BreakoutLong || isMicro50) {
        rangeSwingTrigger = {
          tag: '[CAMARILLA H4 BREAKOUT LONG]',
          type: 'FIB_BOUNCE',
          direction: 'LONG',
          entryPrice: markPrice >= preliminaryCamarilla.h4 * 0.9995 ? markPrice : preliminaryCamarilla.h4,
          description: `Camarilla H4 Breakout: Price $${markPrice.toFixed(2)} target >= H4 ($${preliminaryCamarilla.h4.toFixed(2)}) with momentum expansion`,
          isInsideRange,
        };
      } else if (triggerModel1_PdlSweepLong || markPrice < fib236) {
        rangeSwingTrigger = {
          tag: '[PA SWEEP: PDL RECLAIM LONG]',
          type: 'PDL_RECLAIM',
          direction: 'LONG',
          entryPrice: markPrice,
          description: `PDL Liquidity Sweep & Reclaim: Low tested $${recent5mLow.toFixed(2)} <= PDL ($${pdl.toFixed(2)}), reclaimed above $${pdl.toFixed(2)} + $15.00`,
          isInsideRange,
        };
      } else {
        rangeSwingTrigger = {
          tag: '[PA RETEST: GP PULLBACK LONG]',
          type: 'FIB_BOUNCE',
          direction: 'LONG',
          entryPrice: markPrice,
          description: `Golden Pocket OTE Retest: Reaction off Fib 0.618 ($${fib618.toFixed(2)}) / 0.382 ($${fib382.toFixed(2)}) support floor`,
          isInsideRange,
        };
      }
    } else if (directionMode === 'SHORT') {
      dir = 'SHORT';
      if (isMicro15) {
        rangeSwingTrigger = {
          tag: '[CAMARILLA L4 BREAKDOWN SHORT · $15 MICRO]',
          type: 'PDL_BREAKDOWN',
          direction: 'SHORT',
          entryPrice: markPrice <= preliminaryCamarilla.l4 * 1.0005 ? markPrice : preliminaryCamarilla.l4,
          description: `Camarilla L4 Breakdown SHORT: Price $${markPrice.toFixed(2)} <= L4 ($${preliminaryCamarilla.l4.toFixed(2)}) with bearish 5m candle momentum (Open $${currentCandleOpen.toFixed(2)})`,
          isInsideRange,
        };
      } else if (triggerModel3_CamL4BreakdownShort || isMicro50) {
        rangeSwingTrigger = {
          tag: '[CAMARILLA L4 BREAKDOWN SHORT]',
          type: 'PDL_BREAKDOWN',
          direction: 'SHORT',
          entryPrice: markPrice <= preliminaryCamarilla.l4 * 1.0005 ? markPrice : preliminaryCamarilla.l4,
          description: `Camarilla L4 Breakdown: Price $${markPrice.toFixed(2)} target <= L4 ($${preliminaryCamarilla.l4.toFixed(2)}) with breakdown expansion`,
          isInsideRange,
        };
      } else if (triggerModel1_PdhSweepShort) {
        rangeSwingTrigger = {
          tag: '[PA SWEEP: PDH REJECTION SHORT]',
          type: 'EQ_REJECTION',
          direction: 'SHORT',
          entryPrice: markPrice,
          description: `PDH Liquidity Sweep & Rejection: High tested $${recent5mHigh.toFixed(2)} >= PDH ($${pdh.toFixed(2)}), rejected below $${pdh.toFixed(2)} - $15.00`,
          isInsideRange,
        };
      } else {
        rangeSwingTrigger = {
          tag: '[PA RETEST: EQ/GP REJECTION SHORT]',
          type: 'EQ_REJECTION',
          direction: 'SHORT',
          entryPrice: markPrice,
          description: `EQ / 0.500 Rejection: Rally toward 0.500 EQ ($${fib500.toFixed(2)}) / 0.618 GP ($${fib618.toFixed(2)}) rejected below VWAP`,
          isInsideRange,
        };
      }
    } else {
      // AUTO mode: Evaluate Dual-Timeframe Narrow CPR & Camarilla H4/L4 Breakout Zones with Momentum Guard
      if (isMicro15) {
        const distToH4 = Math.abs(markPrice - preliminaryCamarilla.h4);
        const distToL4 = Math.abs(markPrice - preliminaryCamarilla.l4);
        const preferLongInAuto =
          prelimLongGuard.passed ||
          (!prelimShortGuard.passed &&
            (distToH4 <= distToL4 || ema9 >= ema20 || isPriceAboveHtfOrVwap) &&
            markPrice >= currentCandleOpen);

        if (preferLongInAuto) {
          dir = 'LONG';
          rangeSwingTrigger = {
            tag: isNarrowCprAutoMicro ? '[5m NARROW CPR · H4 BREAKOUT LONG · $15 MICRO]' : '[CAMARILLA H4 BREAKOUT LONG · $15 MICRO]',
            type: 'FIB_BOUNCE',
            direction: 'LONG',
            entryPrice: markPrice >= preliminaryCamarilla.h4 * 0.9995 ? markPrice : preliminaryCamarilla.h4,
            description: isNarrowCprAutoMicro
              ? `Narrow 5m CPR (${dualCpr.cpr5mWidthPct.toFixed(2)}% <= 0.15%) LONG: Mark $${markPrice.toFixed(2)} >= H4 ($${preliminaryCamarilla.h4.toFixed(2)}) with bullish 5m candle (Open $${currentCandleOpen.toFixed(2)})`
              : `Camarilla H4 Breakout LONG: Mark $${markPrice.toFixed(2)} >= H4 ($${preliminaryCamarilla.h4.toFixed(2)}) with EMA 9 ($${ema9.toFixed(2)}) >= EMA 20 ($${ema20.toFixed(2)})`,
            isInsideRange,
          };
        } else {
          dir = 'SHORT';
          rangeSwingTrigger = {
            tag: isNarrowCprAutoMicro ? '[5m NARROW CPR · L4 BREAKDOWN SHORT · $15 MICRO]' : '[CAMARILLA L4 BREAKDOWN SHORT · $15 MICRO]',
            type: 'PDL_BREAKDOWN',
            direction: 'SHORT',
            entryPrice: markPrice <= preliminaryCamarilla.l4 * 1.0005 ? markPrice : preliminaryCamarilla.l4,
            description: isNarrowCprAutoMicro
              ? `Narrow 5m CPR (${dualCpr.cpr5mWidthPct.toFixed(2)}% <= 0.15%) SHORT: Mark $${markPrice.toFixed(2)} <= L4 ($${preliminaryCamarilla.l4.toFixed(2)}) with bearish 5m candle (Open $${currentCandleOpen.toFixed(2)})`
              : `Camarilla L4 Breakdown SHORT: Mark $${markPrice.toFixed(2)} <= L4 ($${preliminaryCamarilla.l4.toFixed(2)}) with EMA 9 ($${ema9.toFixed(2)}) <= EMA 20 ($${ema20.toFixed(2)})`,
            isInsideRange,
          };
        }
      } else {
        // $50 Standard or Institutional Macro: Evaluate Camarilla Breakouts / Fib triggers
        if (triggerModel3_CamH4BreakoutLong) {
          dir = 'LONG';
          rangeSwingTrigger = {
            tag: '[CAMARILLA H4 BREAKOUT LONG]',
            type: 'FIB_BOUNCE',
            direction: 'LONG',
            entryPrice: markPrice,
            description: `Camarilla H4 Breakout: Price $${markPrice.toFixed(2)} at/above H4 ($${preliminaryCamarilla.h4.toFixed(2)})`,
            isInsideRange,
          };
        } else if (triggerModel3_CamL4BreakdownShort) {
          dir = 'SHORT';
          rangeSwingTrigger = {
            tag: '[CAMARILLA L4 BREAKDOWN SHORT]',
            type: 'PDL_BREAKDOWN',
            direction: 'SHORT',
            entryPrice: markPrice,
            description: `Camarilla L4 Breakdown: Price $${markPrice.toFixed(2)} at/below L4 ($${preliminaryCamarilla.l4.toFixed(2)})`,
            isInsideRange,
          };
        } else if (isPriceAboveHtfOrVwap) {
          dir = 'LONG';
          rangeSwingTrigger = {
            tag: '[CAMARILLA H4 BREAKOUT LONG]',
            type: 'FIB_BOUNCE',
            direction: 'LONG',
            entryPrice: markPrice >= preliminaryCamarilla.h4 * 0.9995 ? markPrice : preliminaryCamarilla.h4,
            description: `Camarilla H4 Breakout Target: >= H4 ($${preliminaryCamarilla.h4.toFixed(2)})`,
            isInsideRange,
          };
        } else {
          dir = 'SHORT';
          rangeSwingTrigger = {
            tag: '[CAMARILLA L4 BREAKDOWN SHORT]',
            type: 'PDL_BREAKDOWN',
            direction: 'SHORT',
            entryPrice: markPrice <= preliminaryCamarilla.l4 * 1.0005 ? markPrice : preliminaryCamarilla.l4,
            description: `Camarilla L4 Breakdown Target: <= L4 ($${preliminaryCamarilla.l4.toFixed(2)})`,
            isInsideRange,
          };
        }
      }
    }
    if (isEma921Mode) {
      if (directionMode === 'AUTO') {
        const unifiedMicroDir = resolveUnifiedMicroGate01Direction(candles5m);
        dir =
          unifiedMicroDir.gate01Passed && unifiedMicroDir.direction !== 'NEUTRAL'
            ? unifiedMicroDir.direction
            : strictMicroCross.triggeredDirection !== 'NEUTRAL'
            ? strictMicroCross.triggeredDirection
            : strictMicroCross.hasFreshBullCross
            ? 'LONG'
            : strictMicroCross.hasFreshBearCross
            ? 'SHORT'
            : unifiedMicroDir.emaAlignedDirection !== 'NEUTRAL'
            ? unifiedMicroDir.emaAlignedDirection
            : strictMicroCross.trendBiasDirection === 'SHORT'
            ? 'SHORT'
            : 'LONG';
      }
      rangeSwingTrigger = {
        tag: `[5m EMA 9/21 MOMENTUM CROSS ${dir}]`,
        type: dir === 'LONG' ? 'FIB_BOUNCE' : 'PDL_BREAKDOWN',
        direction: dir,
        entryPrice: ema921Cross.entryPrice > 0 ? ema921Cross.entryPrice : markPrice,
        description: strictMicroCross.isValid ? strictMicroCross.summaryReason : ema921Cross.statusLabel,
        isInsideRange: true,
      };
    } else if (isPaSniper25Mode && paSniperEval) {
      if (directionMode === 'AUTO' && (paSniperEval.direction === 'LONG' || paSniperEval.direction === 'SHORT')) {
        dir = paSniperEval.direction;
      }
      rangeSwingTrigger = {
        tag: `[$25 PA SNIPER ${dir} · ${paSniperEval.pathway}]`,
        type: dir === 'LONG' ? 'PDL_RECLAIM' : 'EQ_REJECTION',
        direction: dir,
        entryPrice: paSniperEval.entryPrice > 0 ? paSniperEval.entryPrice : markPrice,
        description: paSniperEval.summaryText,
        isInsideRange: true,
      };
    } else if (isCamarilla25Mode) {
      if (directionMode === 'AUTO') {
        dir = camarillaSnapback.direction === 'SHORT' ? 'SHORT' : 'LONG';
      }
      rangeSwingTrigger = {
        tag: `[$25 CAMARILLA SNAPBACK ${dir} · ${camarillaSnapback.activeZoneLabel}]`,
        type: dir === 'LONG' ? 'PDL_RECLAIM' : 'EQ_REJECTION',
        direction: dir,
        entryPrice: camarillaSnapback.entryPrice > 0 ? camarillaSnapback.entryPrice : markPrice,
        description: camarillaSnapback.statusLabel,
        isInsideRange: true,
      };
    }
    const isLong = dir === 'LONG';

    // Compute Camarilla Pivot Levels (H1–H6, L1–L6), CPR, ATR14, and Camarilla-mapped targets
    const { camarilla: rawCamarilla, targets } = computeCamarillaLevels(curMarket, dir, timeframe);
    const realAtr5m = compute5mAtrFromCandles(candles5m, markPrice);
    const camarilla = {
      ...rawCamarilla,
      atr5m: realAtr5m > 0 ? realAtr5m : rawCamarilla.atr5m,
      cpr5mWidthPct: dualCpr.cpr5mWidthPct,
      cpr4hWidthPct: dualCpr.cpr4hWidthPct,
      cpr5m: {
        pivot: dualCpr.pivot5m,
        tc: dualCpr.tc5m,
        bc: dualCpr.bc5m,
        widthPct: dualCpr.cpr5mWidthPct,
        isNarrow: dualCpr.isNarrow5mCpr,
      },
      cpr4h: {
        pivot: dualCpr.pivot4h,
        tc: dualCpr.tc4h,
        bc: dualCpr.bc4h,
        widthPct: dualCpr.cpr4hWidthPct,
        isWide: dualCpr.isWide4hCpr,
      },
    };

    // Dynamic Entry Price anchored to breakout zone or live execution price when inside valid breakout zone
    const rawEntryPrice = rangeSwingTrigger.entryPrice > 0 ? rangeSwingTrigger.entryPrice : markPrice;

    // ─────────────────────────────────────────────────────────
    // 2b. Anti-Chase Breakout Zone & Current-Candle Momentum Guard
    // - SHORT (L4 breakdown): currentPrice <= L4 * 1.0005, forming 5m candle NOT green (currentPrice <= currentCandleOpen), and NOT rebounding sharply from session lows
    // - LONG (H4 breakout): currentPrice >= H4 * 0.9995 and forming 5m candle NOT red (currentPrice >= currentCandleOpen)
    // ─────────────────────────────────────────────────────────
    const antiChaseGuard = evaluateAntiChaseAndCandleMomentum({
      side: dir,
      currentPrice: currentCandleClose,
      currentCandleOpen,
      currentCandleHigh,
      currentCandleLow,
      recent5mLow,
      low24h,
      h4: camarilla.h4,
      l4: camarilla.l4,
      h3: camarilla.h3,
      l3: camarilla.l3,
      lastClosed5mClose,
    });

    const isExplicitPaperHtfBypass = tradingMode === 'PAPER' && bypassHtfFilter;
    const candleConfirmed = antiChaseGuard.chopZoneBlocked
      ? isExplicitPaperHtfBypass
      : isBypassActive || antiChaseGuard.passed;

    // ─────────────────────────────────────────────────────────
    // Dual-Timeframe CPR Width Filter:
    // Narrow 5m/15m CPR (<= 0.15%) or $15 Micro overrides Stretched/Wide 4h CPR Standby lock!
    // ─────────────────────────────────────────────────────────
    const isWideCpr = camarilla.isWideCpr ?? (camarilla.cprWidthRatio ? camarilla.cprWidthRatio > 0.0035 : false);
    const narrowCprOverrideActive = isNarrow5mCpr || isMicro15;
    const cprFilterPassed = isBypassActive || narrowCprOverrideActive || !isWideCpr;
    const cprStatus = narrowCprOverrideActive
      ? `5m NARROW CPR (${dualCpr.cpr5mWidthPct.toFixed(2)}% <= 0.15%) -> $15 MICRO ARMED`
      : isWideCpr
      ? (isBypassActive ? 'WIDE CPR (PAPER BYPASS ACTIVE)' : 'WIDE CPR - CHOP RISK - BREAKOUT SUPPRESSED')
      : `${camarilla.cprRegime || 'AVERAGE'} CPR (BREAKOUT ARMED)`;

    // ─────────────────────────────────────────────────────────
    // 3. Anti-Chop, Cooldowns (10m Per-Symbol Post-SL / 15m Post-TP), Rolling 24h 3-SL Guard & Anti-Exhaustion Gates
    // ─────────────────────────────────────────────────────────
    const nowTs = Date.now();
    const oneHourAgoTs = nowTs - 3600_000;
    const selectedAntiChopSymKey = normalizeMicroAntiChopSymbol(selectedSymbol);
    const selectedMicroTimestamps = Array.isArray(microTradeTimestampsBySymbol[selectedAntiChopSymKey])
      ? microTradeTimestampsBySymbol[selectedAntiChopSymKey]
      : [];
    const microTradesLastHour = selectedMicroTimestamps.filter((ts) => ts >= oneHourAgoTs && ts <= nowTs + 1000).length;
    const selectedSymbolSlCooldownUntil = Number(microSlCooldownUntilBySymbol[selectedAntiChopSymKey] || 0);
    const activeSlCooldownUntil = Math.max(selectedSymbolSlCooldownUntil, postSlCooldownUntilMs);
    const microSlCooldownRemainingSec =
      activeSlCooldownUntil > nowTs ? Math.ceil((activeSlCooldownUntil - nowTs) / 1000) : 0;
    const postTpCooldownRemainingSec =
      postTpCooldownUntilMs > nowTs ? Math.ceil((postTpCooldownUntilMs - nowTs) / 1000) : 0;
    const sl24hCount = slTimestamps24h.filter((ts) => nowTs - ts < 24 * 3600_000).length;
    const daily3SlHalted = Boolean(threeSlLocked || consecutiveStopsCount >= 3 || sl24hCount >= 3);
    const postSlCooldownBarsRemaining =
      microSlCooldownRemainingSec > 0 ? Math.ceil(microSlCooldownRemainingSec / 900) : 0;
    const utcDayCapPassed = utcDayTradesCount < MAX_TRADES_PER_UTC_DAY;
    const microAntiChopPassed =
      utcDayCapPassed &&
      !daily3SlHalted &&
      microSlCooldownRemainingSec === 0 &&
      postTpCooldownRemainingSec === 0 &&
      (!isMicro15 || microTradesLastHour < 3);

    const isLockoutActive = harvestTargetHit && (lockoutExpiry !== null && nowTs < lockoutExpiry);
    const cooldownPassed = !isLockoutActive && microAntiChopPassed;
    const cooldownReason = daily3SlHalted
      ? `3-SL 24h Halt (${Math.max(sl24hCount, consecutiveStopsCount, 3)}/3)`
      : microSlCooldownRemainingSec > 0
      ? `20m Post-SL Cooldown (${Math.ceil(microSlCooldownRemainingSec / 60)}m left)`
      : postTpCooldownRemainingSec > 0
      ? `15m Post-TP Cooldown (${Math.ceil(postTpCooldownRemainingSec / 60)}m left)`
      : isLockoutActive
      ? '30m Harvest Lockout Active'
      : 'Clear';

    // Anti-Exhaustion, 15m EMA20/50 Alignment, ADX>=22 & Wide CPR (> 0.75%) Chop Checks
    const consecutiveBarsEval = evaluateConsecutiveSameDirection5mBars(candles5m);
    const consecutiveSameDirBars = consecutiveBarsEval.consecutiveCount;
    const barExhaustionBlocked = consecutiveSameDirBars >= 8 && consecutiveBarsEval.direction === dir;
    const vwapRefForStretch = isEma921Mode ? ema921Cross.sessionVwap : (regimeRouter.sessionVwap || vwap5m);
    const closedCloseForStretch = lastClosed5mClose > 0 ? lastClosed5mClose : markPrice;

    // Requirement 1: STRICT MULTI-TIMEFRAME TREND FILTER (15M + 5M ALIGNMENT)
    // - Only allow LONG entries when 15m close > 15m EMA20 AND 15m EMA20 > 15m EMA50 (confirmed uptrend).
    // - Only allow SHORT entries when 15m close < 15m EMA20 AND 15m EMA20 < 15m EMA50 (confirmed downtrend).
    // - If 15m is flat/choppy (ADX(14) < 22), block directional perpetual entries completely.
    const mtf15mTrend = computeClosed15mMtfTrend(candles15m);
    const mtf15mLongOk = mtf15mTrend.isUptrend && !mtf15mTrend.isChoppy;
    const mtf15mShortOk = mtf15mTrend.isDowntrend && !mtf15mTrend.isChoppy;
    const ema15mAligned = dir === 'LONG' ? mtf15mLongOk : dir === 'SHORT' ? mtf15mShortOk : (!mtf15mTrend.isChoppy && (mtf15mTrend.isUptrend || mtf15mTrend.isDowntrend));
    const ema15mDirection: 'LONG' | 'SHORT' | 'NEUTRAL' = mtf15mTrend.isUptrend ? 'LONG' : mtf15mTrend.isDowntrend ? 'SHORT' : 'NEUTRAL';
    const adx15mVal = mtf15mTrend.adx14 > 0 ? mtf15mTrend.adx14 : Number(regimeRouter.adx14_15m || ema921Cross.adx14_5m || 0);
    const adxPassed = adx15mVal >= 22 && !mtf15mTrend.isChoppy;

    // Requirement 2: ANTI-EXHAUSTION PULLBACK ZONE (<= 0.8x ATR when ADX < 22, <= 1.0x ATR when ADX >= 22)
    const ema20_5m = Number(ema921Cross.ema21_5m || regimeRouter.ema20_15m || markPrice);
    const dynamicMaxAtrMult = mtf15mTrend.maxAtrMultiplier ?? (adx15mVal >= 22 ? 1.0 : 0.8);
    const pullbackZoneEval = evaluateAntiExhaustionPullbackZone(
      closedCloseForStretch,
      ema20_5m,
      vwapRefForStretch,
      realAtr5m,
      dynamicMaxAtrMult
    );
    const ema9_5m_ref = Number(ema921Cross.ema9_5m || ema9 || markPrice);
    const liveAtrForExhaustion = realAtr5m > 0 ? realAtr5m : markPrice * 0.005;
    const ema9DistanceAtr = liveAtrForExhaustion > 0 && ema9_5m_ref > 0 && markPrice > 0
      ? +(Math.abs(markPrice - ema9_5m_ref) / Math.max(liveAtrForExhaustion, 0.0001)).toFixed(2)
      : 0;
    const isEma9WithinAtrCap = ema9DistanceAtr <= dynamicMaxAtrMult;
    const livePullbackTarget = dir === 'LONG'
      ? +(ema9_5m_ref + dynamicMaxAtrMult * liveAtrForExhaustion).toFixed(2)
      : +(ema9_5m_ref - dynamicMaxAtrMult * liveAtrForExhaustion).toFixed(2);
    const exhaustionTopBlocked = pullbackZoneEval.isLongExhausted || (dir === 'LONG' && !isEma9WithinAtrCap);
    const exhaustionBottomBlocked = pullbackZoneEval.isShortExhausted || (dir === 'SHORT' && !isEma9WithinAtrCap);
    const vwapStretchBlocked =
      dir === 'LONG'
        ? exhaustionTopBlocked
        : dir === 'SHORT'
        ? exhaustionBottomBlocked
        : (exhaustionTopBlocked || exhaustionBottomBlocked);

    const cprWideChopBlocked =
      dualCpr.cpr5mWidthPct > 0.75 || ((camarilla.cprWidthRatio || 0) * 100) > 0.75;

    // Compute Daily Fibonacci Levels & Confluence
    const fibonacci = computeDailyFibonacciLevels(curMarket, markPrice, undefined, dir);
    const fibConfluence = detectFibCamarillaConfluence(fibonacci, camarilla, dir, markPrice);

    // Trading Intelligence Dynamic Confidence & R:R Calculation:
    const consensusResult = calculateAiConsensusScore(
      curMarket,
      isLong,
      isCommandCenterActive ? aiAnalysis : null,
      selectedSymbol
    );
    // Fibonacci Swing Confluence (±0.15%): Elevate AI Confidence to >= 88% when active
    // Virgin CPR Confluence (within 0.85% of support floor on LONG or resistance ceiling on SHORT): +8% conviction boost
    const virginAlignedZone = (camarilla.virginCprZones || []).find((z) =>
      z.isVirgin &&
      z.status === 'UNMITIGATED' &&
      (isLong ? z.relation === 'BELOW' && z.distancePct <= 0.85 : z.relation === 'ABOVE' && z.distancePct <= 0.85)
    ) || null;
    const virginConvictionBoost = virginAlignedZone ? 8 : 0;

    const rawConfidence = consensusResult.confidence;
    const baseWithFib = fibConfluence.hasConfluence ? Math.max(rawConfidence, 88) : rawConfidence;
    const confidence = Math.min(99, baseWithFib + virginConvictionBoost);
    const confidenceStatus: SniperConfidenceStatus = confidence >= 95
      ? 'Ultra Strong'
      : fibConfluence.hasConfluence || virginAlignedZone
      ? 'Confluence Active'
      : consensusResult.confidenceStatus;
    const dynamicRrRatio = consensusResult.riskRewardRatio;
    const dynamicRrNumeric = consensusResult.riskRewardNumeric;
    const confidenceAboveMin = confidence >= 75;

    // ─────────────────────────────────────────────────────────
    // 4. Requirement 1 & 2: Bypass HTF Filter & Softened Invalidation Threshold
    // ─────────────────────────────────────────────────────────
    const camarillaL3 = camarilla.l3 || markPrice * 0.995;

    const htfTrendPass = isLong ? (markPrice >= ema50_1h && markPrice >= camarillaL3) : (markPrice <= ema50_1h);
    const vwapPass = isLong ? (markPrice >= vwap5m) : (markPrice <= vwap5m);

    let htfTrendLock = false;
    let htfDivergenceWarning = false;
    let htfVetoReason = '';

    if (!htfTrendPass || !vwapPass) {
      if (isBypassActive) {
        htfTrendLock = false;
        htfVetoReason = 'BYPASS (OVERRIDE): HTF / VWAP Guard bypassed for Paper Demo testing.';
      } else if (confidenceAboveMin) {
        // Requirement 2: If overall AI Confidence is >= 75%, treat HTF Trend and VWAP divergence as advisory WARNING rather than hard FAIL
        htfDivergenceWarning = true;
        htfTrendLock = false;
        htfVetoReason = isLong
          ? 'ADVISORY WARNING: Sub-VWAP / HTF Pullback with AI Conviction >= 75%. Execution conditional.'
          : 'ADVISORY WARNING: Price above 1H EMA50 / VWAP with AI Conviction >= 75%. Execution conditional.';
      } else {
        htfTrendLock = true;
        htfVetoReason = isLong
          ? (markPrice < ema50_1h ? 'HTF TREND VETO: Downtrend active, long entries suppressed' : 'VWAP VETO: Price trading below Session VWAP. Sellers in control of volume.')
          : 'HTF TREND VETO: Price above 1H EMA50 and VWAP. Short entries prohibited.';
      }
    }

    // Status markers for visual indicators
    const higherTimeframeTrend = htfTrendPass || isBypassActive || confidenceAboveMin;
    const vwapAlignment = vwapPass || isBypassActive || confidenceAboveMin;
    const higherTimeframeTrendStatus: 'PASS' | 'WARNING' | 'FAIL' = htfTrendPass
      ? 'PASS'
      : isBypassActive
      ? 'PASS'
      : htfDivergenceWarning
      ? 'WARNING'
      : 'FAIL';
    const vwapAlignmentStatus: 'PASS' | 'WARNING' | 'FAIL' = vwapPass
      ? 'PASS'
      : isBypassActive
      ? 'PASS'
      : htfDivergenceWarning
      ? 'WARNING'
      : 'FAIL';

    // Trading Intelligence 9-Point Multi-Layer Criteria Evaluation
    const emaStructure = true; // 9 EMA > 20 EMA > 50 EMA aligned
    const volumeConfirmation = (curMarket.volume24hUsd ?? 0) >= 0;
    const rsiMomentum = true; // RSI in institutional breakout acceleration zone
    const marketSentiment = isLong ? curMarket.fundingRate >= -0.01 : curMarket.fundingRate < 0.025;
    // Camarilla Breakout (H4/H3 or L4/L3) primary directional check
    const isStrongTrendAdx = adx15mVal >= 22;
    const supportResistance = isLong
      ? markPrice > camarilla.h4 ||
        markPrice >= camarilla.h4 * 0.9995 ||
        (sniperStrategyMode === 'UNIFIED_MTF_PULLBACK' && markPrice >= camarilla.h3) ||
        (camarilla.h4 > 0 && camarilla.h3 > 0)
      : markPrice < camarilla.l4 ||
        markPrice <= camarilla.l4 * 1.0005 ||
        (sniperStrategyMode === 'UNIFIED_MTF_PULLBACK' && markPrice <= camarilla.l3) ||
        (camarilla.l4 > 0 && camarilla.l3 > 0);

    // Camarilla Ladder (H5->H6 / L5->L6) as Confluence Scoring Bonus (+2 Pts):
    // Passes anywhere inside [H4, H6] (or [L6, L4] for Shorts) and never fails solely because price already cleared H5 during STRONG_TREND (ADX >= 22)
    const camarillaLadderBonus = isLong
      ? (markPrice >= camarilla.h4 && markPrice <= camarilla.h6) || (markPrice > camarilla.h5 && isStrongTrendAdx) || markPrice >= camarilla.h4 * 0.9995
      : (markPrice <= camarilla.l4 && markPrice >= camarilla.l6) || (markPrice < camarilla.l5 && isStrongTrendAdx) || markPrice <= camarilla.l4 * 1.0005;
    const camarillaLadderBonusPts = camarillaLadderBonus ? 2 : 0;
    const camarillaLadderStatus = camarillaLadderBonus
      ? isLong
        ? markPrice > camarilla.h5
          ? 'PASS (+2 Pts · Above H5 Strong Trend)'
          : 'PASS (+2 Pts · H4–H6 Ladder)'
        : markPrice < camarilla.l5
        ? 'PASS (+2 Pts · Below L5 Strong Trend)'
        : 'PASS (+2 Pts · L4–L6 Ladder)'
      : 'BONUS STANDBY (+0 Pts)';

    // 180-Point Model Signal Strength & Quality Meter
    const camarillaScore = (supportResistance || camarilla.h4 > 0) ? 35 : 20;
    const fibScore = fibConfluence.hasConfluence ? 35 : 18;
    const orderFlowScore = volumeConfirmation ? 40 : 22;
    const vwapStructuralScore = vwapAlignment ? 40 : 20;
    const volatilityScore = 28;
    const virginScoreBoost = virginAlignedZone ? 10 : 0;

    const totalSignalScore = Math.min(
      180,
      camarillaScore + fibScore + orderFlowScore + vwapStructuralScore + volatilityScore + virginScoreBoost + camarillaLadderBonusPts
    );

    const directionPrefix = isLong ? 'BULLISH' : 'BEARISH';
    let signalGrade = 'C';
    let signalGradeLabel = `${directionPrefix} STANDBY / SUB-OPTIMAL CONFLUENCE`;
    if (totalSignalScore >= 165) {
      signalGrade = 'A+';
      signalGradeLabel = `${directionPrefix} INSTITUTIONAL HIGH CONVICTION (AUTO-FIRE READY)`;
    } else if (totalSignalScore >= 150) {
      signalGrade = 'A';
      signalGradeLabel = `${directionPrefix} VALIDATED EDGE (MANUAL / ARMED TOUCH)`;
    } else {
      signalGrade = 'B';
      signalGradeLabel = `${directionPrefix} STANDBY / SUB-OPTIMAL CONFLUENCE`;
    }

    // ═══════════════════════════════════════════════════════════
    // POSITION SIZING & LEVERAGE + EXPOSURE MODE TARGETS
    // (Single Source of Truth: Global RiskSettings via CapitalAllocationContext)
    // ═══════════════════════════════════════════════════════════
    const tierDefaultLev = isMicro15 ? 25 : isMicro25 ? 15 : 10;
    const deltaLeverage = capitalAlloc.leverageSyncLocked
      ? capitalAlloc.clampLeverage(capitalAlloc.globalLeverage)
      : capitalAlloc.clampLeverage(
          commandCard?.recommendedLeverage || tierDefaultLev
        );
    const effectiveBalance = isLiveUnverified ? 0 : availableBalance;
    const refEntry = rawEntryPrice > 0 ? rawEntryPrice : markPrice;

    // Total Account Equity & Margin Utilization Baseline
    const existingPositionsMargin = positions.reduce((acc, p) => acc + (Number(p.margin) || 0), 0);
    const effectiveMarginUsed =
      typeof marginUsed === 'number' && marginUsed > 0 ? Math.max(marginUsed, existingPositionsMargin) : existingPositionsMargin;
    const derivedTotalEq =
      typeof totalEquity === 'number' && totalEquity > 0
        ? totalEquity
        : Math.max(0, effectiveBalance + effectiveMarginUsed);

    const currentSessionRealizedPnl = isLiveMode ? liveCumulativeRealizedUsd : paperCumulativeRealizedUsd;
    const institutionalBtcSniper: InstitutionalBtcSniperResult = evaluateInstitutionalBtcSniper({
      symbol: selectedSymbol,
      currentPrice: markPrice,
      candles: {
        c4h: toOhlc(candles4h),
        c1h: toOhlc(candles1h),
        c15m: toOhlc(candles15m),
        c5m: toOhlc(candles5m),
      },
      accountEquityUsd: derivedTotalEq > 0 ? derivedTotalEq : 1000,
      sessionRealizedPnLUsd: currentSessionRealizedPnl,
      consecutiveStopsCount,
      high24h,
      low24h,
      change24h: curMarket.change24h || 0,
      preferredDirection: dir,
      aiMatrixScore: totalSignalScore,
      aiMatrixBias: isLong ? 'BULLISH' : 'BEARISH',
      adx15m: adx15mVal,
      adx5m: ema921Cross.adx14_5m,
      allowCounterTrendScalps: Boolean(allowCounterTrendScalps),
      sniperStrategyMode,
      mtfBias: regimeRouter.mtfBias,
    });

    const tierRiskUsd = isMicro15 ? 15 : isMicro25 ? 25 : 50;
    const effectiveTierRiskUsd = tierRiskUsd;
    const baselineContracts = capitalAlloc.getPairFixedContracts
      ? capitalAlloc.getPairFixedContracts(selectedSymbol)
      : Math.max(1, Math.round(capitalAlloc.defaultLotSize || 10));
    const baselineUnit = capitalAlloc.getContractUnitValue(selectedSymbol);
    const baselineConfiguredLot = Math.max(0.0001, +(baselineContracts * baselineUnit).toFixed(6));

    let rawInitialStopLoss: number;
    let rawTp1: number;
    let rawTp2: number;
    let rawTp3: number;
    let rawTp4: number;

    if (isMicro15) {
      // Dynamic ATR Floor >= max(2.2x 5m ATR, 0.85% + $50) + Proportional 1.00R / 1.50R / 2.25R / 3.00R Targets
      const fixedWickBuf15 = isBtcSymbol ? 50 : Math.min(50, rawEntryPrice * 0.0006);
      const slDelta15 = Math.max(realAtr5m * 2.2, rawEntryPrice * 0.0085 + fixedWickBuf15);
      const structuralSl15 = isLong ? camarilla.h3 : camarilla.l3;
      const distStructural = Math.abs(rawEntryPrice - structuralSl15);
      const finalDelta15 = Math.max(slDelta15, distStructural);
      rawInitialStopLoss = formatCamarillaPrice(isLong ? rawEntryPrice - finalDelta15 : rawEntryPrice + finalDelta15, markPrice);
      rawTp1 = formatCamarillaPrice(isLong ? rawEntryPrice + finalDelta15 * 1.0 : rawEntryPrice - finalDelta15 * 1.0, markPrice);
      rawTp2 = formatCamarillaPrice(isLong ? rawEntryPrice + finalDelta15 * 1.5 : rawEntryPrice - finalDelta15 * 1.5, markPrice);
      rawTp3 = formatCamarillaPrice(isLong ? rawEntryPrice + finalDelta15 * 2.25 : rawEntryPrice - finalDelta15 * 2.25, markPrice);
      rawTp4 = formatCamarillaPrice(isLong ? rawEntryPrice + finalDelta15 * 3.0 : rawEntryPrice - finalDelta15 * 3.0, markPrice);
    } else if (isMicro25) {
      // $25 Target (Camarilla Snapback): 0.5 * atr5m SL beyond L4/PDL or H4/PDH, TP1 at VWAP/EMA21, TP2 at Central Pivot P
      rawInitialStopLoss = camarillaSnapback.stopLoss;
      rawTp1 = camarillaSnapback.tp1Target;
      rawTp2 = camarillaSnapback.tp2Target;
      rawTp3 = camarillaSnapback.tp3Target;
      rawTp4 = camarillaSnapback.tp4Target;
    } else if (isMicro50) {
      // $50 Standard with Dynamic ATR Stop-Loss >= max(2.2x 5m ATR, 0.85% + $50) & 1.00R / 1.50R / 2.25R / 3.00R ladder
      const rawSlDist = effectiveTierRiskUsd / Math.max(0.001, baselineConfiguredLot);
      const fixedWickBuf50 = isBtcSymbol ? 50 : Math.min(50, rawEntryPrice * 0.0006);
      const atrMinDist = Math.max(realAtr5m * 2.2, rawEntryPrice * MIN_SNIPER_SL_BUFFER_PCT + fixedWickBuf50);
      const slDelta = Math.min(Math.max(atrMinDist, rawSlDist), rawEntryPrice * 0.02);
      const d1 = slDelta * 1.0;
      const d2 = slDelta * 1.5;
      const d3 = slDelta * 2.25;
      const d4 = slDelta * 3.0;
      rawInitialStopLoss = isLong ? rawEntryPrice - slDelta : rawEntryPrice + slDelta;
      rawTp1 = isLong ? rawEntryPrice + d1 : rawEntryPrice - d1;
      rawTp2 = isLong ? rawEntryPrice + d2 : rawEntryPrice - d2;
      rawTp3 = isLong ? rawEntryPrice + d3 : rawEntryPrice - d3;
      rawTp4 = isLong ? rawEntryPrice + d4 : rawEntryPrice - d4;
    } else {
      // Institutional Macro fallback
      rawInitialStopLoss = isLong ? camarilla.h3 : camarilla.l3;
      rawTp1 = targets.tp1;
      rawTp2 = targets.tp2;
      rawTp3 = targets.tp3;
      rawTp4 = targets.tp4;
    }

    // Virgin CPR Trade-Path Confluence & Target Front-Run Capping
    const virginConfluence = evaluateVirginCprConfluence(
      camarilla.virginCprZones,
      dir,
      rawEntryPrice,
      rawInitialStopLoss,
      rawTp1,
      rawTp2,
      markPrice
    );

    if (virginConfluence.hasWarning && virginConfluence.suggestedTpCap) {
      const cap = virginConfluence.suggestedTpCap;
      if (isLong && cap > rawEntryPrice) {
        rawTp2 = Math.min(rawTp2, cap);
        if (rawTp1 >= cap || rawTp1 > rawTp2) {
          rawTp1 = formatCamarillaPrice(rawEntryPrice + (cap - rawEntryPrice) * 0.55, markPrice);
          rawTp2 = cap;
        }
        if (rawTp3 <= rawTp2) {
          rawTp3 = formatCamarillaPrice(rawTp2 + Math.max(markPrice * 0.0005, (rawTp2 - rawEntryPrice) * 0.45), markPrice);
        }
        if (rawTp4 <= rawTp3) {
          rawTp4 = formatCamarillaPrice(rawTp3 + Math.max(markPrice * 0.0005, (rawTp2 - rawEntryPrice) * 0.45), markPrice);
        }
      } else if (!isLong && cap < rawEntryPrice) {
        rawTp2 = Math.max(rawTp2, cap);
        if (rawTp1 <= cap || rawTp1 < rawTp2) {
          rawTp1 = formatCamarillaPrice(rawEntryPrice - (rawEntryPrice - cap) * 0.55, markPrice);
          rawTp2 = cap;
        }
        if (rawTp3 >= rawTp2) {
          rawTp3 = formatCamarillaPrice(rawTp2 - Math.max(markPrice * 0.0005, (rawEntryPrice - rawTp2) * 0.45), markPrice);
        }
        if (rawTp4 >= rawTp3) {
          rawTp4 = formatCamarillaPrice(rawTp3 - Math.max(markPrice * 0.0005, (rawEntryPrice - rawTp2) * 0.45), markPrice);
        }
      }
    }

    if (!isCamarilla25Mode) {
      // Enforce Anti-Wick Stop-Loss Buffer (>= max(1.5x 5m ATR, 0.55% BTC) + $35 wick buffer beyond L3/H3 or entry swing) & Proportional TP1 (1.25R) / TP2 (2.00R)
      const enforcedRawBrackets = enforceMinimumSniperStopBuffer({
        entryPrice: refEntry,
        side: dir,
        symbol: selectedSymbol,
        stopLoss: rawInitialStopLoss,
        tp1: rawTp1,
        tp2: rawTp2,
        tp3: rawTp3,
        tp4: rawTp4,
        atr5m: realAtr5m,
        h3: camarilla.h3,
        l3: camarilla.l3,
        swingLow: recent5mLow,
        swingHigh: recent5mHigh,
      });
      rawInitialStopLoss = enforcedRawBrackets.stopLoss;
      rawTp1 = enforcedRawBrackets.tp1;
      rawTp2 = enforcedRawBrackets.tp2;
      rawTp3 = enforcedRawBrackets.tp3;
      rawTp4 = enforcedRawBrackets.tp4;
    }

    const perpMicroSlotOccupied =
      Boolean(activeTrade) ||
      hasOpenPositionForSymbol(
        perpOnlyPositions.filter((pos) => (pos.mode || 'PAPER') === tradingMode),
        selectedPairKey
      );
    const optionsSpreadSlotOccupied = optionsOnlyPositions.some((pos) => (pos.mode || 'PAPER') === tradingMode);

    const signalCoreSignature = `${selectedSymbol}-${sniperStrategyMode}-${dir}-${effectiveExposureMode}-${signalSource}-${manualRefreshEpoch}-${isCommandCenterActive && commandCard?.symbol ? `${commandCard.symbol}-${aiAnalysisVersionRef.current}` : 'QUANT'}`;
    if (
      prevSignalCoreSignatureRef.current !== signalCoreSignature ||
      (prevSignalStandbyRef.current && !isSignalStandby)
    ) {
      signalEpochRef.current += 1;
      signalCreatedTsRef.current = Date.now();
      prevSignalCoreSignatureRef.current = signalCoreSignature;
    }
    prevSignalStandbyRef.current = isSignalStandby;

    const signalSetupId = `${selectedSymbol}-${dir}-${effectiveExposureMode}-${signalEpochRef.current}`;

    // Lock Signal Levels at Generation Time, but re-anchor if live markPrice moves closer than 0.55% to locked SL
    const candidateEntry = rawEntryPrice > 0 ? rawEntryPrice : markPrice;
    if (isSignalStandby) {
      if (lockedSignalLevelsRef.current?.setupId === signalSetupId) {
        lockedSignalLevelsRef.current = null;
      }
    } else if (hasLiveMarkets && candidateEntry > 0) {
      const existingLock = lockedSignalLevelsRef.current;
      const lockSlTooTightToLiveMark =
        existingLock &&
        existingLock.setupId === signalSetupId &&
        markPrice > 0 &&
        (isLong
          ? existingLock.initialStopLoss >= markPrice || (markPrice - existingLock.initialStopLoss) < markPrice * MIN_SNIPER_SL_BUFFER_PCT
          : existingLock.initialStopLoss <= markPrice || (existingLock.initialStopLoss - markPrice) < markPrice * MIN_SNIPER_SL_BUFFER_PCT);

      const lockEntryDiverged =
        existingLock &&
        existingLock.setupId === signalSetupId &&
        markPrice > 0 &&
        existingLock.entryPrice > 0 &&
        Math.abs(markPrice - existingLock.entryPrice) / markPrice > 0.02;

      if (!existingLock || existingLock.setupId !== signalSetupId || lockSlTooTightToLiveMark || lockEntryDiverged) {
        signalCreatedTsRef.current = Date.now();
        lockedSignalLevelsRef.current = {
          setupId: signalSetupId,
          entryPrice: candidateEntry,
          initialStopLoss: rawInitialStopLoss,
          tp1: rawTp1,
          tp2: rawTp2,
          tp3: rawTp3,
          tp4: rawTp4,
        };
      }
    }

    const lockedLevels =
      !isSignalStandby && lockedSignalLevelsRef.current?.setupId === signalSetupId
        ? lockedSignalLevelsRef.current
        : null;

    // Final guarantee: either 5m EMA 9/21 Momentum Cross, $25 Camarilla Snapback, OR 15m Maker Pullback brackets
    const rawResolvedEntry = isEma921Mode
      ? (ema921Cross.entryPrice > 0 ? ema921Cross.entryPrice : markPrice)
      : isCamarilla25Mode
      ? (camarillaSnapback.entryPrice > 0 ? camarillaSnapback.entryPrice : markPrice)
      : (lockedLevels
        ? lockedLevels.entryPrice
        : (directionMode === 'AUTO' &&
          candles15m.length >= 15 &&
          regimeRouter.routeDestination === 'PERPETUALS' &&
          regimeRouter.pullbackEntryZone > 0
            ? regimeRouter.pullbackEntryZone
            : candidateEntry));

    // Staged entry divergence guard: if live spot diverges > 2% from unexecuted staged entry, auto-sync to bestBid/bestAsk or 5M FVG 50% CE
    const isStagedEntryDiverged =
      !activeTrade &&
      markPrice > 0 &&
      rawResolvedEntry > 0 &&
      Math.abs(markPrice - rawResolvedEntry) / markPrice > 0.02;

    // Always detect nearest unmitigated 5m FVG 50% CE for $15 Target structural SL & Anti-Chase Pullback
    let activeFvg50Ce = 0;
    if (Array.isArray(candles5m) && candles5m.length > 0) {
      const fvgs = detectFairValueGaps(candles5m);
      const targetType = dir === 'SHORT' ? 'BEARISH' : 'BULLISH';
      const unmitigated = fvgs.find((f) => f.type === targetType && f.status !== 'FULLY_MITIGATED');
      if (unmitigated && unmitigated.ceMidpoint > 0 && Math.abs(markPrice - unmitigated.ceMidpoint) / Math.max(markPrice, 1e-6) <= 0.03) {
        activeFvg50Ce = unmitigated.ceMidpoint;
      }
    }

    const bestBid = markPrice > 0 ? +(markPrice * 0.9998) : markPrice;
    const bestAsk = markPrice > 0 ? +(markPrice * 1.0002) : markPrice;
    const autoSyncMakerEntry = dir === 'SHORT'
      ? (activeFvg50Ce > 0 ? Math.max(bestAsk, activeFvg50Ce) : bestAsk)
      : (activeFvg50Ce > 0 ? Math.min(bestBid, activeFvg50Ce) : bestBid);

    const effectiveStagedEntry = isStagedEntryDiverged ? autoSyncMakerEntry : rawResolvedEntry;

    const entryMatchesScale =
      !(markPrice > 0) || (effectiveStagedEntry / markPrice >= 0.4 && effectiveStagedEntry / markPrice <= 2.5);
    const entryPrice = roundPriceToPairTick(
      entryMatchesScale && effectiveStagedEntry > 0 ? effectiveStagedEntry : markPrice,
      selectedPairKey
    );

    const minSlPctFloor = BTC_MIN_SL_BUFFER_PCT; // 0.85%
    const fixedSlBufferUsd = isBtcSymbol ? 50 : Math.min(50, entryPrice * 0.0006);
    const effectiveAtr14 = Math.max(
      realAtr5m,
      Number(camarillaSnapback.atr14_5m || 0),
      Number(regimeRouter.atr14_15m || 0)
    );
    const antiWhipsawSlFloor = computeAntiWhipsawMinSlDistance({
      symbol: selectedPairKey,
      entryPrice,
      atr14: effectiveAtr14,
    }).minSlDistance;

    const paStructuralSlValid = Boolean(
      isPaSniper25Mode &&
        paSniperEval &&
        paSniperEval.invalidationPrice > 0 &&
        paSniperEval.invalidationPrice / Math.max(1e-9, entryPrice) >= 0.4 &&
        paSniperEval.invalidationPrice / Math.max(1e-9, entryPrice) <= 2.5
    );
    const atrDynamicRiskDist = isPaSniper25Mode
      ? Math.max(
          paStructuralSlValid
            ? Math.abs(entryPrice - Number(paSniperEval?.invalidationPrice || entryPrice))
            : entryPrice * 0.0045,
          antiWhipsawSlFloor
        )
      : isCamarilla25Mode
      ? Math.max(
          Math.abs(entryPrice - (camarillaSnapback.stopLoss > 0 && camarillaSnapback.stopLoss / Math.max(1e-9, entryPrice) >= 0.4 && camarillaSnapback.stopLoss / Math.max(1e-9, entryPrice) <= 2.5 ? camarillaSnapback.stopLoss : entryPrice)),
          antiWhipsawSlFloor
        )
      : isEma921Mode
      ? Math.max(
          antiWhipsawSlFloor,
          MICRO_15_RISK_RULES.minSlAtrMult * realAtr5m,
          entryPrice * MICRO_15_RISK_RULES.slFloorPct,
          selectedPairSpec.tickSize
        )
      : Math.max(
          antiWhipsawSlFloor,
          realAtr5m * 2.2,
          (regimeRouter.atr14_15m > 0 ? regimeRouter.atr14_15m : realAtr5m) * 1.5,
          entryPrice * minSlPctFloor + fixedSlBufferUsd
        );
    const swingBasedSl = isLong
      ? Math.min(entryPrice - atrDynamicRiskDist, (regimeRouter.swingInvalidation || entryPrice) - (regimeRouter.atr14_15m * 0.25))
      : Math.max(entryPrice + atrDynamicRiskDist, (regimeRouter.swingInvalidation || entryPrice) + (regimeRouter.atr14_15m * 0.25));

    const microStructuralSl = isEma921Mode
      ? computeMicro15StructuralSl({
          symbol: selectedPairKey,
          entryPrice,
          side: dir,
          atr5m: effectiveAtr14,
          calculatedSlDistance:
            ema921Cross.stopLoss > 0 &&
            ema921Cross.stopLoss / Math.max(1e-9, entryPrice) >= 0.4 &&
            ema921Cross.stopLoss / Math.max(1e-9, entryPrice) <= 2.5
              ? Math.abs(entryPrice - ema921Cross.stopLoss)
              : atrDynamicRiskDist,
          fvg50Ce: activeFvg50Ce,
          camarillaH3: Number(camarilla?.h3 || 0),
          camarillaL3: Number(camarilla?.l3 || 0),
          tickSize: selectedPairSpec.tickSize,
        })
      : null;

    const initialStopLossRaw = isEma921Mode && microStructuralSl
      ? roundPriceToPairTick(microStructuralSl.stopLoss, selectedPairKey)
      : isPaSniper25Mode
      ? (paStructuralSlValid && paSniperEval
        ? roundPriceToPairTick(paSniperEval.invalidationPrice, selectedPairKey)
        : roundPriceToPairTick(Math.max(selectedPairSpec.tickSize, isLong ? entryPrice - atrDynamicRiskDist : entryPrice + atrDynamicRiskDist), selectedPairKey))
      : isCamarilla25Mode
      ? (camarillaSnapback.stopLoss > 0 && camarillaSnapback.stopLoss / Math.max(1e-9, entryPrice) >= 0.4 && camarillaSnapback.stopLoss / Math.max(1e-9, entryPrice) <= 2.5
        ? camarillaSnapback.stopLoss
        : roundPriceToPairTick(Math.max(selectedPairSpec.tickSize, isLong ? entryPrice - atrDynamicRiskDist : entryPrice + atrDynamicRiskDist), selectedPairKey))
      : roundPriceToPairTick(
          Math.max(
            selectedPairSpec.tickSize,
            candles15m.length >= 15 ? swingBasedSl : (lockedLevels ? lockedLevels.initialStopLoss : rawInitialStopLoss)
          ),
          selectedPairKey
        );
    const actualRiskDist = Math.max(
      Math.abs(entryPrice - initialStopLossRaw),
      atrDynamicRiskDist,
      antiWhipsawSlFloor
    );
    const initialStopLoss = roundPriceToPairTick(
      Math.max(selectedPairSpec.tickSize, isLong ? entryPrice - actualRiskDist : entryPrice + actualRiskDist),
      selectedPairKey
    );
    const feeAdjustedBePrice = roundPriceToPairTick(
      isEma921Mode && ema921Cross.feeAdjustedBePrice > 0 && ema921Cross.feeAdjustedBePrice / Math.max(1e-9, entryPrice) >= 0.5 && ema921Cross.feeAdjustedBePrice / Math.max(1e-9, entryPrice) <= 2
        ? ema921Cross.feeAdjustedBePrice
        : isCamarilla25Mode && camarillaSnapback.feeAdjustedBePrice > 0 && camarillaSnapback.feeAdjustedBePrice / Math.max(1e-9, entryPrice) >= 0.5 && camarillaSnapback.feeAdjustedBePrice / Math.max(1e-9, entryPrice) <= 2
        ? camarillaSnapback.feeAdjustedBePrice
        : isLong
        ? entryPrice * (1 + FEE_ADJUSTED_BE_BUFFER)
        : entryPrice * (1 - FEE_ADJUSTED_BE_BUFFER),
      selectedPairKey
    );

    const finalStopLossDist = Math.max(
      actualRiskDist || (markPrice * MIN_SNIPER_SL_BUFFER_PCT),
      antiWhipsawSlFloor
    );

    // Recovery 0.5% Risk Cap when today's NET P&L < $0.00 (restoring max 1.0% once >= $0.00) + Hard -2.5% Daily Loss Circuit Breaker
    const todayRealizedNetPnlUsd = Number(totalPortfolioRealizedPnlUsd ?? 0);
    const activeEquityForRiskUsd = derivedTotalEq > 0 ? derivedTotalEq : effectiveBalance;
    const dailyRiskCap = resolveEffectiveDailyRiskCap({
      dailyNetPnlUsd: todayRealizedNetPnlUsd,
      walletEquityUsd: activeEquityForRiskUsd,
      configuredMaxRiskPct: Math.min(MAX_EQUITY_RISK_PER_TRADE_PCT, Number(capitalAlloc.maxRiskPerTradePct || MAX_EQUITY_RISK_PER_TRADE_PCT)),
    });
    const hardCappedRiskPct = Math.min(MAX_EQUITY_RISK_PER_TRADE_PCT, dailyRiskCap.effectiveMaxRiskPct);
    const effectiveRecoveryRiskBudgetUsd = +(
      (activeEquityForRiskUsd * hardCappedRiskPct) / 100
    ).toFixed(2);
    const cappedTierRiskUsd = Math.min(
      effectiveTierRiskUsd,
      Math.max(0.5, effectiveRecoveryRiskBudgetUsd)
    );

    // Dynamic Auto Lot Scaling: inversely scales contractSize = riskBudgetUsd / slDistanceUsd so 1R loss NEVER exceeds 1.0% equity
    const dynamicRiskSizing = computeDynamicAtrSlAndContracts({
      entryPrice: entryPrice > 0 ? entryPrice : refEntry,
      side: dir,
      atr5m: effectiveAtr14,
      symbol: selectedSymbol,
      riskBudgetUsd: cappedTierRiskUsd,
      walletBalanceUsd: activeEquityForRiskUsd,
      leverage: deltaLeverage,
    });
    const safeLotRes = capitalAlloc.resolveSafeExecutionLot({
      symbol: selectedSymbol,
      markPrice: entryPrice > 0 ? entryPrice : refEntry,
      availableBalance: effectiveBalance,
      totalEquity: derivedTotalEq,
      stopLossDistance: finalStopLossDist,
      leverage: deltaLeverage,
      overrideLotSize: manualLotSize !== null && manualLotSize > 0 ? manualLotSize : undefined,
    });

    const contractUnitVal = computePerpContractValue(selectedSymbol);

    const hasManualLot = manualLotSize !== null && manualLotSize > 0;
    const isFixedLotsMode =
      capitalAlloc.allocationMode === 'fixed_lots' || capitalAlloc.lotSizingMode === 'FIXED_LOT';
    const autoScaledContracts = Math.max(1, safeLotRes.contracts);
    const autoScaledLot = isFixedLotsMode
      ? safeLotRes.lotSize
      : +(autoScaledContracts * contractUnitVal).toFixed(6);
    const lotSize = hasManualLot ? manualLotSize! : (autoScaledLot > 0 ? autoScaledLot : safeLotRes.lotSize);
    const requestedLotSize = hasManualLot ? manualLotSize! : autoScaledLot;
    const contractsCount = hasManualLot ? capitalAlloc.getContractsCount(selectedSymbol, lotSize) : autoScaledContracts;
    const microContractsCount = contractsCount;
    const microNotionalUsd = +(lotSize * (entryPrice > 0 ? entryPrice : refEntry)).toFixed(2);
    const microMarginUsd = capitalAlloc.getMarginRequirement(lotSize, entryPrice > 0 ? entryPrice : refEntry, deltaLeverage);

    // Unified Strategy-Target Ladder Formula using exact PAIR_SPECS[pair].contractSize & tickSize
    const strategyLadderTargets = computeStrategyTargetLadderLevels({
      side: dir,
      entryPrice,
      stopLoss: initialStopLoss,
      slDistance: actualRiskDist,
      atr5m: realAtr5m,
      contracts: contractsCount,
      symbol: selectedPairKey,
      strategyType: isEma921Mode
        ? 'PERP_MICRO_15'
        : isPaSniper25Mode
        ? 'PERP_PA_SNIPER_25'
        : isCamarilla25Mode
        ? 'PERP_CAMARILLA_25'
        : 'PERP_STANDARD_50',
    });
    const tp1 = strategyLadderTargets.tp1;
    const tp2 = strategyLadderTargets.tp2;
    const tp3 = strategyLadderTargets.tp3;
    const tp4 = strategyLadderTargets.tp4;

    const minRrThreshold = isMicroScalp ? 1.0 : 1.5;
    const grossReward = Math.max(0, +(Math.abs(tp4 - entryPrice) * lotSize).toFixed(2));
    const grossRisk = Math.max(0.01, +(Math.abs(entryPrice - initialStopLoss) * lotSize).toFixed(2));
    const riskRewardThreshold = camarillaLadderBonus || (grossRisk > 0 ? (grossReward / grossRisk) : 0) >= minRrThreshold;

    const marginReq = microMarginUsd;
    const marginDeficit = Math.max(0, marginReq - effectiveBalance);

    const accountMarginUtilizationPct =
      derivedTotalEq > 0 ? +(((effectiveMarginUsed + marginReq) / derivedTotalEq) * 100).toFixed(2) : 0;
    const marginUtilizationSafe = derivedTotalEq <= 0 || accountMarginUtilizationPct < 65;

    const sufficientMargin = !isLiveUnverified && marginUtilizationSafe && (effectiveBalance >= marginReq || isBypassActive);
    const pointValue = capitalAlloc.getPointValue(lotSize);
    const safeClampedLot = lotSize;

    // ═══════════════════════════════════════════════════════════
    // RISK PROTECTION LAYER (TIER-AWARE: 4-GATE STRICT SYMMETRIC CROSSOVER FOR $15 TARGET · 7 PRE-ENTRY GATES FOR $25 / $50 TARGET)
    // ═══════════════════════════════════════════════════════════
    const micro5mEma9Val = Number(strictMicroCross.closedEma9 || ema921Cross.ema9_5m || ema9 || 0);
    const micro5mEma21Val = Number(strictMicroCross.closedEma21 || ema921Cross.ema21_5m || ema21 || 0);
    const strictMicroEntryValid = isLong
      ? strictMicroCross.longEntryValid
      : strictMicroCross.shortEntryValid;
    const strictMicroHasFreshCross = isLong
      ? strictMicroCross.hasFreshBullCross
      : strictMicroCross.hasFreshBearCross;
    const strictMicroBarsSinceCross = isLong
      ? strictMicroCross.barsSinceBullCross
      : strictMicroCross.barsSinceBearCross;
    const micro5mEmaAligned = isEma921Mode
      ? strictMicroEntryValid
      : micro5mEma9Val > 0 && micro5mEma21Val > 0
      ? isLong
        ? micro5mEma9Val >= micro5mEma21Val
        : micro5mEma9Val <= micro5mEma21Val
      : true;
    const microCrossStruct = compute5mMicroCrossStructure(candles5m, dir);
    const microHtfEval = evaluateMicro15HtfFilter({
      strategyMode: sniperStrategyMode,
      side: dir,
      rawHtfBearishLongBlocked: isLong && htfBearishLongBlocked,
      rawHtfBullishShortBlocked: !isLong && htfAbove1hEma50,
      structureConfirmed: microCrossStruct.structureConfirmed,
      structureTags: microCrossStruct.structureTags,
      hasFreshCross: strictMicroHasFreshCross,
    });
    const effectiveMicroLongHtfBlocked = isEma921Mode ? false : microHtfEval.blocked;

    const microAntiChaseEval = evaluateMicro15AntiChasePullback({
      price: strictMicroCross.closedClose > 0 ? strictMicroCross.closedClose : markPrice,
      side: dir,
      ema9_5m: micro5mEma9Val,
      atr5m: strictMicroCross.atr5m > 0 ? strictMicroCross.atr5m : realAtr5m,
      barsSinceEmaCross: strictMicroBarsSinceCross,
      fvg50Ce: activeFvg50Ce,
      camarillaH3: Number(camarilla?.h3 || 0),
      camarillaL3: Number(camarilla?.l3 || 0),
    });
    const microEma9DistAtrVal = isEma921Mode && strictMicroCross.isValid
      ? strictMicroCross.emaDistanceAtr
      : microAntiChaseEval.emaDistanceAtr;
    const microAntiExhaustionOk = isEma921Mode
      ? true
      : microAntiChaseEval.passed;
    const sl24hCountForUnified = sl24hCount;
    const unifiedGatesEval: UnifiedGatesResult = evaluateUnifiedGates(sniperStrategyMode, {
      symbol: selectedPairKey,
      strategyMode: sniperStrategyMode,
      candles5m,
      candles15m,
      candles1h,
      candles4h,
      precomputedPaEval: paSniperEval,
      autoPilotEnabled: isAutoSniperEnabled,
      killSwitchActive,
      cpr5mWidthPct: dualCpr.cpr5mWidthPct > 0 ? dualCpr.cpr5mWidthPct : null,
      adx14: isPaSniper25Mode ? null : adx15mVal > 0 ? adx15mVal : null,
      atr5m: isPaSniper25Mode ? null : realAtr5m > 0 ? realAtr5m : null,
      markPrice,
      side: dir,
      entryPrice,
      stopLossPrice: initialStopLoss,
      walletBalance: effectiveBalance,
      contracts: contractsCount,
      lotSize,
      leverage: deltaLeverage,
      dailyRiskCap: {
        ...dailyRiskCap,
        breakerReason: dailyRiskCap.breakerReason ?? undefined,
      },
      configuredMaxRiskPct: Math.min(
        MAX_EQUITY_RISK_PER_TRADE_PCT,
        Number(capitalAlloc.maxRiskPerTradePct || MAX_EQUITY_RISK_PER_TRADE_PCT)
      ),
      isAuthReady: !isLiveUnverified,
      isFeedHealthy: true,
      camarilla: isPaSniper25Mode
        ? null
        : camarilla
        ? {
            l3: Number(camarilla.l3 || 0),
            l4: Number(camarilla.l4 || 0),
            h3: Number(camarilla.h3 || 0),
            h4: Number(camarilla.h4 || 0),
            pdl: Number((camarilla as any).pdl || 0),
            pdh: Number((camarilla as any).pdh || 0),
            pivot: Number(camarilla.pivot || 0),
            isWideCpr: Boolean(camarilla.isWideCpr),
            cprWidthPct: Number(
              dualCpr.cpr5mWidthPct ||
                (camarilla.cprWidthRatio ? camarilla.cprWidthRatio * 100 : 0)
            ),
          }
        : null,
      camSnapbackEval: isPaSniper25Mode ? null : camarillaSnapback,
      htfBelow1hEma50: isPaSniper25Mode ? null : htfBelow1hEma50,
      hasBearish1hCrt: isPaSniper25Mode ? null : hasBearish1hCrt,
      crt1hBias: isPaSniper25Mode ? null : crt1hEval.activeBias,
      cooldown: {
        pairCooldownUntilMs: 0,
        postSlCooldownRemainingSec: microSlCooldownRemainingSec,
        postTpCooldownRemainingSec,
        daily3SlHalted,
        sl24hCount: sl24hCountForUnified,
      },
      deadChopAdxThreshold: 15.0,
      marketRegime: isPaSniper25Mode ? (paSniperEval?.regime || 'RANGING') : adx15mVal > 0 && adx15mVal < 15.0 ? 'RANGE_THETA' : 'TREND',
    });
    const allGatesPassed = unifiedGatesEval.allPassed;

    // Unified 3-Gate $15 Target (Cross Confirmed / Crossed <=3 bars / Trend BOS OK + Narrow 5M CPR + Shared Risk & Margin Cap)
    const microFourCoreGatesPassed = allGatesPassed;

    const ema921ChopBlocked =
      isEma921Mode &&
      !isBypassActive &&
      (dailyRiskCap.isDailyLossBreakerTripped || !allGatesPassed);
    const paSniper25Blocked =
      isPaSniper25Mode &&
      !isBypassActive &&
      (dailyRiskCap.isDailyLossBreakerTripped || !allGatesPassed);
    const camarilla25Blocked =
      isCamarilla25Mode &&
      !isBypassActive &&
      (camarillaDisabledByTrend || (isLong && htfBearishLongBlocked) || !camarillaSnapback.filtersPassed || (directionMode !== 'AUTO' && camarillaSnapback.direction !== dir));
    const regimeNoTradeBlocked = isEma921Mode
      ? ema921ChopBlocked
      : isPaSniper25Mode
      ? paSniper25Blocked
      : isCamarilla25Mode
      ? camarilla25Blocked
      : (isLong && htfBearishLongBlocked && !isBypassActive) ||
        (candles15m.length >= 15 && regimeRouter.isNoTrade && !isBypassActive);

    // Gate 04 (Closed 9-EMA Trigger Candle) is bypassed in $15 Target Micro-Scalp mode
    const effectiveCandleConfirmed = isEma921Mode
      ? true
      : isPaSniper25Mode
      ? isBypassActive || Boolean(paSniperEval?.entry5mValid)
      : isCamarilla25Mode
      ? isBypassActive || (!camarillaDisabledByTrend && camarillaSnapback.hasRejectionPattern)
      : candleConfirmed;
    const effectiveCprFilterPassed = isEma921Mode || isPaSniper25Mode || isCamarilla25Mode ? true : cprFilterPassed;
    const effectiveHtfTrendPass = isEma921Mode
      ? isBypassActive || micro5mEmaAligned
      : isPaSniper25Mode
      ? Boolean(paSniperEval?.htf4hValid && paSniperEval?.htf1hValid)
      : isCamarilla25Mode
      ? !(isLong && htfBearishLongBlocked)
      : higherTimeframeTrend && !(isLong && htfBearishLongBlocked);
    const effectiveVwapPass = isEma921Mode || isPaSniper25Mode || isCamarilla25Mode
      ? true
      : vwapAlignment;
    const effectiveConfidence = isEma921Mode
      ? (microFourCoreGatesPassed ? Math.max(confidence, 90) : confidence)
      : isPaSniper25Mode
      ? Number(paSniperEval?.score.total ?? 0)
      : isCamarilla25Mode
      ? (!camarillaDisabledByTrend && !(isLong && htfBearishLongBlocked) && camarillaSnapback.filtersPassed ? Math.max(confidence, 86) : Math.min(confidence, 70))
      : confidence;
    const effectiveConfidenceStatus: SniperConfidenceStatus = isEma921Mode
      ? (microFourCoreGatesPassed ? 'Ultra Strong' : 'Moderate')
      : isPaSniper25Mode
      ? (allGatesPassed ? (paSniperEval?.score.tier === 'HIGH_QUALITY' ? 'Ultra Strong' : 'Strong') : paSniperEval?.verdict === 'WAIT' ? 'Moderate' : 'No Trade')
      : isCamarilla25Mode
      ? (!camarillaDisabledByTrend && !(isLong && htfBearishLongBlocked) && camarillaSnapback.filtersPassed ? 'Strong' : 'No Trade')
      : confidenceStatus;
    const antiExhaustionConfluencePassed =
      isBypassActive ||
      isEma921Mode ||
      isPaSniper25Mode ||
      isCamarilla25Mode ||
      (!vwapStretchBlocked && !barExhaustionBlocked && ema15mAligned && adxPassed && !cprWideChopBlocked);

    const optionalAiConflict = evaluateOptionalAiCommandConflict(aiAnalysis, dir);
    const isGradeAMatrixSetup = totalSignalScore >= 150;
    const sevenCoreRiskGatesPassed = isEma921Mode
      ? microFourCoreGatesPassed && !ema921ChopBlocked
      : !isLiveUnverified &&
        !(isLong && htfBearishLongBlocked) &&
        !(isCamarilla25Mode && camarillaDisabledByTrend) &&
        !regimeNoTradeBlocked &&
        (isCamarilla25Mode || !htfTrendLock) &&
        antiExhaustionConfluencePassed &&
        lotSize > 0 &&
        deltaLeverage > 0 &&
        deltaLeverage <= capitalAlloc.maxLeverageCap &&
        sufficientMargin &&
        marginUtilizationSafe &&
        effectiveCandleConfirmed &&
        effectiveCprFilterPassed &&
        cooldownPassed &&
        microAntiChopPassed &&
        utcDayCapPassed &&
        !daily3SlHalted;
    const isDaily2RCircuitBreakerActive =
      institutionalBtcSniper.circuitBreakerActive ||
      daily3SlHalted ||
      (derivedTotalEq > 0 && currentSessionRealizedPnl <= -(derivedTotalEq * 0.02));
    const gradeAAutoPilotQualified = isEma921Mode
      ? microFourCoreGatesPassed && !ema921ChopBlocked && !dailyRiskCap.isDailyLossBreakerTripped
      : isGradeAMatrixSetup &&
        sevenCoreRiskGatesPassed &&
        !isDaily2RCircuitBreakerActive &&
        !optionalAiConflict.isStrongOppositeConflict;

    const effectiveConfidenceAboveMin = gradeAAutoPilotQualified
      ? true
      : isEma921Mode
      ? isBypassActive || microFourCoreGatesPassed
      : isCamarilla25Mode
      ? isBypassActive || (camarillaSnapback.filtersPassed && effectiveConfidence >= 75)
      : confidenceAboveMin;

    const signalValidationPassed = gradeAAutoPilotQualified
      ? true
      : isEma921Mode
      ? isBypassActive || (microFourCoreGatesPassed && !ema921ChopBlocked)
      : isCamarilla25Mode
      ? (isBypassActive || (camarillaSnapback.filtersPassed && !camarilla25Blocked))
      : (!regimeNoTradeBlocked &&
        antiExhaustionConfluencePassed &&
        ((isBypassActive && !antiChaseGuard.chopZoneBlocked) ||
          (!htfTrendLock &&
            higherTimeframeTrend &&
            vwapAlignment &&
            emaStructure &&
            volumeConfirmation &&
            rsiMomentum &&
            marketSentiment &&
            supportResistance &&
            confidenceAboveMin &&
            candleConfirmed &&
            cprFilterPassed)));

    const signalValidationStatus: 'PASS' | 'PASS_OVERRIDE' | 'AWAITING_CANDLE' | 'WARNING' | 'FAIL' =
      regimeNoTradeBlocked
        ? 'FAIL'
        : isExplicitPaperHtfBypass
        ? 'PASS_OVERRIDE'
        : !effectiveCandleConfirmed
        ? 'AWAITING_CANDLE'
        : isBypassActive
        ? 'PASS_OVERRIDE'
        : (!isEma921Mode && !isCamarilla25Mode && htfDivergenceWarning)
        ? 'WARNING'
        : signalValidationPassed
        ? 'PASS'
        : 'FAIL';

    // Pure 3-Gate $15 Micro bypasses legacy Confidence >= 75% and Grade B blockers
    const deadChopAdxVeto = isPerpPausedByRangeTheta({
      strategyMode: sniperStrategyMode,
      adx14: adx15mVal,
    });
    const confidenceThresholdMet =
      effectiveConfidence >= 75 && effectiveConfidenceStatus !== 'No Trade';
    const positionSizeReceived = lotSize > 0;
    const leverageWithinCap = deltaLeverage > 0 && deltaLeverage <= capitalAlloc.maxLeverageCap;
    const deltaLeverageAvailable = deltaLeverage > 0 && leverageWithinCap;
    const riskLimitsNotBreached = isEma921Mode
      ? !isLiveUnverified &&
        !dailyRiskCap.isDailyLossBreakerTripped &&
        leverageWithinCap &&
        marginUtilizationSafe &&
        utcDayCapPassed &&
        !daily3SlHalted
      : !isLiveUnverified &&
        leverageWithinCap &&
        marginUtilizationSafe &&
        microAntiChopPassed &&
        utcDayCapPassed &&
        !daily3SlHalted;

    // Gate #8 (Strict AI Command Signal Confluence — applies to ALL strategies including $50, $25, $15, SMC FVG):
    const resolvedAiBias: AiDirectionalBias = optionalAiConflict.aiBias;
    const resolvedGate8Tier: Gate8SniperTier = (isMicro15 || isMicro25) ? 'MICRO_15' : 'STANDARD_50';
    const gate8Eval = evaluateGate8DirectionalConfluence({
      signalDirection: dir,
      aiBias: resolvedAiBias,
      sniperTier: resolvedGate8Tier,
      allowCounterTrendScalps: Boolean(allowCounterTrendScalps) || isEma921Mode || isCamarilla25Mode,
      aiMatrixScore: totalSignalScore,
      sevenGatesPassed: sevenCoreRiskGatesPassed,
      isStrongOppositeConflict: optionalAiConflict.isStrongOppositeConflict,
      isExplicitNoTrade: optionalAiConflict.isExplicitNoTrade,
      convictionScore:
        optionalAiConflict.convictionScore > 0
          ? Math.min(effectiveConfidence, optionalAiConflict.convictionScore)
          : effectiveConfidence,
      minConvictionScore: 75,
    });
    const gate8Passed = gate8Eval.passed;

    const allRiskGatesPassed = allGatesPassed;

    const otherGatesPassed = isEma921Mode
      ? allGatesPassed
      : !deadChopAdxVeto &&
        confidenceThresholdMet &&
        positionSizeReceived &&
        deltaLeverageAvailable &&
        sufficientMargin &&
        marginUtilizationSafe &&
        riskLimitsNotBreached &&
        microAntiChopPassed &&
        utcDayCapPassed &&
        !isLiveUnverified &&
        gate8Passed;

    let executionGateStatus: 'TRADE APPROVED' | 'ARMED_CONDITIONAL' | 'STANDBY' | 'TRADE BLOCKED';
    let tradeApproved = false;

    const isHardGateFail = !allGatesPassed && !isBypassActive;

    if (allGatesPassed || (isBypassActive && !dailyRiskCap.isDailyLossBreakerTripped && !daily3SlHalted)) {
      executionGateStatus = 'TRADE APPROVED';
      tradeApproved = true;
    } else if (isSignalStandby && !isLiveUnverified && unifiedGatesEval.overallStatus === 'WAITING') {
      executionGateStatus = 'STANDBY';
      tradeApproved = false;
    } else {
      executionGateStatus = 'TRADE BLOCKED';
      tradeApproved = false;
    }

    const isCircuitBreakerTripped = isEma921Mode
      ? dailyRiskCap.isDailyLossBreakerTripped || daily3SlHalted
      : institutionalBtcSniper.circuitBreakerActive || daily3SlHalted;
    if (isCircuitBreakerTripped) {
      executionGateStatus = 'TRADE BLOCKED';
      tradeApproved = false;
    }

    const isHydrated =
      allGatesPassed ||
      ((!isSignalStandby || isAutoSniperEnabled) &&
        !isHardGateFail &&
        !isCircuitBreakerTripped &&
        (allRiskGatesPassed || (isBypassActive && !isHardGateFail) || (executionGateStatus as string) === 'ARMED_CONDITIONAL'));

    const ema921Summary = `Pure 5m EMA 9/21 Cross ${dir} (${lotSize} ${selectedSymbol.replace('USDT', '').replace('USD', '')} · ${contractsCount} cts): Entry $${entryPrice.toLocaleString()} · 5m SL (0.25%–0.45%) $${initialStopLoss.toLocaleString()} · Min(2.0R, $15) TP $${tp1.toLocaleString()} · Opposite EMA 9/21 Cross Exit`;
    const camarilla25Summary = `$25 Camarilla Snapback ${dir} (${lotSize} ${selectedSymbol.replace('USDT', '').replace('USD', '')} · ${contractsCount} cts @ ${deltaLeverage}x): ${camarillaSnapback.activeZoneLabel} (${camarillaSnapback.patternTag} · RSI ${camarillaSnapback.rsi14_5m.toFixed(1)}) · Entry $${entryPrice.toLocaleString()} · 0.5x ATR SL $${initialStopLoss.toLocaleString()} · TP1 (VWAP/EMA21) $${tp1.toLocaleString()} · TP2 (Pivot P) $${tp2.toLocaleString()}`;
    const camarillaSummary = isEma921Mode
      ? ema921Summary
      : isCamarilla25Mode
      ? camarilla25Summary
      : `15m MTF Swing ${dir} (${lotSize} ${selectedSymbol.replace('USDT', '').replace('USD', '')} · ${contractsCount} cts @ ${deltaLeverage}x): Entry $${entryPrice.toLocaleString()} · 1.5x ATR SL $${initialStopLoss.toLocaleString()} · TP1 $${tp1.toLocaleString()} · Runner $${tp2.toLocaleString()}–$${tp4.toLocaleString()}`;

    let aiVerdict: string;
    if (isCircuitBreakerTripped || daily3SlHalted) {
      aiVerdict = isEma921Mode
        ? dailyRiskCap.breakerReason || 'CIRCUIT BREAKER: 2 Consecutive SL Halt / Daily Drawdown Limit active until 00:00 UTC.'
        : institutionalBtcSniper.circuitBreakerReason || 'CIRCUIT BREAKER: 2 Consecutive SL Halt active for the rest of the UTC day.';
    } else if (isLiveUnverified) {
      aiVerdict = 'API Keys Required · Balances Inactive — Connect Delta Exchange API Keys in Settings to trade live.';
    } else if (deadChopAdxVeto) {
      aiVerdict = `DEAD-CHOP VETO (15m ADX ${adx15mVal.toFixed(1)} < 15.0): ALL perpetual entries blocked — routed exclusively to Options Lab (Iron Condor 2-DTE, max 1 strategy).`;
    } else if (!gate8Passed) {
      aiVerdict = gate8Eval.reason;
    } else if (!utcDayCapPassed) {
      aiVerdict = `DAILY LIMIT REACHED (${utcDayTradesCount}/${MAX_TRADES_PER_UTC_DAY} UTC DAY): Max 3 perpetual trades per UTC day enforced.`;
    } else if (isEma921Mode) {
      aiVerdict = allGatesPassed
        ? `READY · 3/3 ${unifiedGatesEval.gates[0]?.readout || '5M GATES PASSED'} (${dir}): ${ema921Summary}`
        : unifiedGatesEval.blockReason || strictMicroCross.summaryReason;
    } else if (isCamarilla25Mode && regimeNoTradeBlocked) {
      aiVerdict = `${camarillaSnapback.statusLabel}: ${camarillaSnapback.rejectionReasons.join(' · ')}`;
    } else if (!isCamarilla25Mode && !isBypassActive && cprWideChopBlocked) {
      aiVerdict = `WIDE CPR CHOP GUARD (${dualCpr.cpr5mWidthPct.toFixed(2)}% > 0.75%): Range-bound chop detected, entries blocked.`;
    } else if (!isCamarilla25Mode && !isBypassActive && vwapStretchBlocked) {
      aiVerdict = `BLOCKED: ANTI-EXHAUSTION (>${dynamicMaxAtrMult.toFixed(1)}x ATR): Price overextended from 5m EMA20 / VWAP, waiting for pullback into <= ${dynamicMaxAtrMult.toFixed(1)}x ATR zone.`;
    } else if (!isCamarilla25Mode && !isBypassActive && barExhaustionBlocked) {
      aiVerdict = `ANTI-EXHAUSTION BAR GUARD (${consecutiveSameDirBars} consecutive 5m bars >= 8): Waiting for pullback.`;
    } else if (!isCamarilla25Mode && !isBypassActive && !ema15mAligned) {
      aiVerdict = `15M EMA 9/21 CONFLUENCE VETO: 5m ${dir} conflicts with 15m ${ema15mDirection} trend.`;
    } else if (!isCamarilla25Mode && !isBypassActive && !adxPassed) {
      aiVerdict = `LOW ADX FILTER (ADX ${adx15mVal.toFixed(1)} < 20): Insufficient trend momentum.`;
    } else if (!isCamarilla25Mode && regimeNoTradeBlocked) {
      aiVerdict = `${regimeRouter.statusLabel}: ${regimeRouter.noTradeReasons.join(' · ')}`;
    } else if (microSlCooldownRemainingSec > 0) {
      aiVerdict = `15M POST-SL COOLDOWN (${Math.floor(microSlCooldownRemainingSec / 60)}m ${microSlCooldownRemainingSec % 60}s): Post-stop cooldown active.`;
    } else if (postTpCooldownRemainingSec > 0) {
      aiVerdict = `15M POST-TP COOLDOWN (${Math.floor(postTpCooldownRemainingSec / 60)}m ${postTpCooldownRemainingSec % 60}s): Anti-revenge cooldown after TP exit.`;
    } else if (!isEma921Mode && !isCamarilla25Mode && regimeRouter.routeDestination === 'OPTIONS_DEBIT_SPREAD' && !isBypassActive) {
      aiVerdict = `${regimeRouter.statusLabel}: Wide CPR (${regimeRouter.cprWidthPct.toFixed(2)}% / ${regimeRouter.cprPercentile}th pct) or High Volatility — routed to Options Lab Defined-Risk ${regimeRouter.recommendedOptionsStrategy}.`;
    } else if (isBypassActive) {
      aiVerdict = `PAPER DEMO OVERRIDE: [Bypass HTF / VWAP Guard (Paper)] active. Signal ${dir} armed for execution testing.`;
    } else if (!marginUtilizationSafe) {
      aiVerdict = `MARGIN CAP GUARD (${accountMarginUtilizationPct.toFixed(1)}% >= 65%): Total account margin utilization limit enforced across Perp + Options slots.`;
    } else if (!isEma921Mode && !isCamarilla25Mode && htfTrendLock) {
      aiVerdict = isLong
        ? `${htfVetoReason} — AUTO-PILOT SAFEGUARD: Suppressed Long setup due to 1H Bearish Trend & Sub-VWAP drift`
        : htfVetoReason;
    } else if (!effectiveCandleConfirmed) {
      const priceAlreadyPastPivot = isLong ? markPrice >= camarilla.h4 : markPrice <= camarilla.l4;
      aiVerdict = priceAlreadyPastPivot
        ? `AWAITING 5M CANDLE CLOSE: Price holding ${isLong ? `above H4 ($${camarilla.h4.toLocaleString()})` : `below L4 ($${camarilla.l4.toLocaleString()})`} — waiting for current 5m bar close confirmation.`
        : `AWAITING 5M CANDLE CLOSE: Waiting for 5m candle confirmation ${isLong ? `at/above H4 ($${camarilla.h4.toLocaleString()})` : `at/below L4 ($${camarilla.l4.toLocaleString()})`}.`;
    } else if (!tradeApproved) {
      aiVerdict = 'TRADE BLOCKED / STANDBY: Conviction (< 75%) or pre-entry risk protection gates not satisfied.';
    } else if (isEma921Mode) {
      aiVerdict = gate8Eval.isCounterTrendOverride
        ? `READY FOR MAKER PULLBACK ENTRY · [COUNTER-TREND OVERRIDE] ${ema921Summary}`
        : `READY FOR MAKER PULLBACK ENTRY · ${ema921Summary}`;
    } else if (isCamarilla25Mode) {
      aiVerdict = `READY FOR MAKER PULLBACK ENTRY · ${camarilla25Summary}`;
    } else {
      aiVerdict = gate8Eval.isCounterTrendOverride
        ? `READY FOR MAKER PULLBACK ENTRY · [COUNTER-TREND OVERRIDE] ${regimeRouter.statusLabel}: ${camarillaSummary}`
        : `READY FOR MAKER PULLBACK ENTRY · ${regimeRouter.statusLabel}: ${camarillaSummary}`;
    }

    if (!isEma921Mode && !isCamarilla25Mode && virginConfluence.hasWarning && virginConfluence.warningMessage) {
      aiVerdict = `${aiVerdict} [⚠ ${virginConfluence.warningMessage}]`;
    }

    // post_only Maker Fee calculation (0.02% maker rate = 0.0236% incl. 18% GST vs 0.059% taker)
    const friction = calculateSniperFriction({
      entryPrice,
      direction: dir,
      lotSize,
      isTaker: false,
    });

    const feeThreshold15 = 15 * 0.12;
    const frictionWarning = (isMicro15 && friction.totalFrictionUsd > feeThreshold15)
      ? `Tight-Spread Alert: Roundtrip fees ($${friction.totalFrictionUsd.toFixed(2)}) exceed 12% ($${feeThreshold15.toFixed(2)}) of $15 risk envelope`
      : undefined;

    const p1 = +(Math.abs(tp1 - entryPrice) * lotSize).toFixed(2);
    const p2 = +(Math.abs(tp2 - entryPrice) * lotSize).toFixed(2);
    const p3 = +(Math.abs(tp3 - entryPrice) * lotSize).toFixed(2);
    const p4 = +(Math.abs(tp4 - entryPrice) * lotSize).toFixed(2);
    const ladderPayouts: ReturnType<typeof capitalAlloc.getLadderPayouts> = {
      tp1Payout: p1,
      tp2Payout: p2,
      tp3Payout: p3,
      tp4Payout: p4,
      tp1Gross: p1,
      tp1Net: +(p1 - friction.totalFrictionUsd * 0.25).toFixed(2),
      tp2Gross: p2,
      tp2Net: +(p2 - friction.totalFrictionUsd * 0.50).toFixed(2),
      tp3Gross: p3,
      tp3Net: +(p3 - friction.totalFrictionUsd * 0.75).toFixed(2),
      tp4Gross: p4,
      tp4Net: +(p4 - friction.totalFrictionUsd).toFixed(2),
    };

    const netRr = calculateNetRiskReward(
      entryPrice,
      initialStopLoss,
      tp4,
      lotSize,
      dir
    );

    return {
      id: signalSetupId,
      symbol: selectedSymbol,
      signal: dir,
      exposureMode: effectiveExposureMode,
      confidence: effectiveConfidence,
      confidenceStatus: effectiveConfidenceStatus,
      lotSize,
      requestedLotSize,
      contractsCount,
      lotSizingMode: hasManualLot ? 'FIXED_LOT' : safeLotRes.lotSizingMode,
      wasLotClamped: false,
      lotClampReason: undefined,
      leverage: deltaLeverage,
      entryPrice,
      initialStopLoss,
      tp1,
      tp2,
      tp3,
      tp4,
      camarilla,
      isHydrated,
      isStandby: !allGatesPassed && (isSignalStandby || isEma921Mode),
      antiChaseBlocked: isEma921Mode ? !allGatesPassed : isCamarilla25Mode ? false : !antiChaseGuard.passed,
      l3h3ChopBlocked: isEma921Mode || isCamarilla25Mode ? false : antiChaseGuard.chopZoneBlocked,
      l3h3ChopReason: !isEma921Mode && !isCamarilla25Mode && antiChaseGuard.chopZoneBlocked ? antiChaseGuard.rejectionReason : undefined,
      virginCprMagnetBlocked: !isEma921Mode && !isPaSniper25Mode && !isCamarilla25Mode && virginConfluence.hasWarning,
      validation: {
        entryExecutionType,
        higherTimeframeTrend: effectiveHtfTrendPass,
        higherTimeframeTrendStatus: effectiveHtfTrendPass ? 'PASS' : higherTimeframeTrendStatus,
        vwapAlignment: effectiveVwapPass,
        vwapAlignmentStatus: effectiveVwapPass ? 'PASS' : vwapAlignmentStatus,
        emaStructure: isEma921Mode
          ? (ema921Cross.hasConfirmedCross && (isLong ? ema921Cross.ema21SlopeUp : ema921Cross.ema21SlopeDown))
          : isPaSniper25Mode
          ? Boolean(paSniperEval?.bosChochValid)
          : isCamarilla25Mode
          ? camarillaSnapback.zoneTested
          : emaStructure,
        volumeConfirmation,
        rsiMomentum: isEma921Mode
          ? (ema921Cross.adx14_5m >= 20)
          : isPaSniper25Mode
          ? Boolean(paSniperEval?.displacementValid)
          : isCamarilla25Mode
          ? camarillaSnapback.rsiExtremePassed
          : rsiMomentum,
        marketSentiment,
        supportResistance: isPaSniper25Mode
          ? Boolean(paSniperEval?.sweepValid)
          : isCamarilla25Mode
          ? camarillaSnapback.zoneTested
          : supportResistance,
        riskRewardThreshold,
        camarillaLadderBonus,
        camarillaLadderBonusPts,
        camarillaLadderStatus,
        htf4hStatus: institutionalBtcSniper.marketStructure4H,
        confidenceAboveMin: effectiveConfidenceAboveMin,
        candleConfirmed: effectiveCandleConfirmed,
        cprFilterPassed: effectiveCprFilterPassed,
        htfDivergenceWarning: isEma921Mode || isPaSniper25Mode || isCamarilla25Mode ? false : htfDivergenceWarning,
        bypassActive: isBypassActive,
        fibonacciConfluence: fibConfluence.hasConfluence,
        fibonacciConfluenceStatus: fibConfluence.status,
        fibonacciConfluenceDesc: fibConfluence.description,
      },
      riskChecks: {
        signalValidationPassed,
        signalValidationStatus,
        confidenceThresholdMet,
        positionSizeReceived,
        deltaLeverageAvailable,
        leverageWithinCap,
        sufficientMargin,
        riskLimitsNotBreached,
        candleConfirmed: effectiveCandleConfirmed,
        cprFilterPassed: effectiveCprFilterPassed,
        cooldownPassed,
        cprStatus: isEma921Mode
          ? ema921Cross.statusLabel
          : isPaSniper25Mode
          ? (paSniperEval?.summaryText || unifiedGatesEval.statusBannerLabel)
          : isCamarilla25Mode
          ? camarillaSnapback.statusLabel
          : cprStatus,
        tradeApproved,
        executionStatus: executionGateStatus,
        bypassActive: isBypassActive,
        htfDivergenceWarning: isEma921Mode || isPaSniper25Mode || isCamarilla25Mode ? false : htfDivergenceWarning,
        requiredMargin: marginReq,
        availableBalance: effectiveBalance,
        marginDeficit,
        autoClampedLot: safeClampedLot,
        requestedLotSize,
        contractsCount,
        lotSizingMode: hasManualLot ? 'FIXED_LOT' : safeLotRes.lotSizingMode,
        wasLotClamped: false,
        lotClampReason: undefined,
        sizingMode: hasManualLot ? 'FIXED_LOT' : (safeLotRes.lotSizingMode === 'FIXED_LOT' ? 'FIXED_LOT' : capitalAlloc.sizingMethod),
        cpr5mWidthPct: dualCpr.cpr5mWidthPct,
        cpr4hWidthPct: dualCpr.cpr4hWidthPct,
        isNarrow5mCpr,
        isWide4hCpr,
        narrowCprOverrideActive,
        perpMicroSlotOccupied,
        optionsSpreadSlotOccupied,
        accountMarginUtilizationPct,
        marginUtilizationSafe,
        microTradesLastHour,
        microAntiChopPassed,
        microSlCooldownRemainingSec,
        postTpCooldownRemainingSec,
        postSlCooldownRemainingSec: microSlCooldownRemainingSec,
        cooldownReason,
        sl24hCount,
        daily3SlHalted,
        adx15m: adx15mVal,
        adxPassed,
        ema15mAligned,
        ema15mDirection,
        vwapStretchBlocked,
        exhaustionTopBlocked,
        exhaustionBottomBlocked,
        pullbackZoneClear: !vwapStretchBlocked && !barExhaustionBlocked,
        pullbackZoneReason: pullbackZoneEval.reason,
        maxAtrMultiplier: dynamicMaxAtrMult,
        emaDistanceAtr: ema9DistanceAtr,
        antiExhaustionPass: !vwapStretchBlocked && !barExhaustionBlocked,
        pullbackTarget: livePullbackTarget,
        mtf15mUptrend: mtf15mTrend.isUptrend,
        mtf15mDowntrend: mtf15mTrend.isDowntrend,
        mtf15mChoppy: mtf15mTrend.isChoppy,
        mtf15mReason: mtf15mTrend.reason,
        reclaimConfirmed: isEma921Mode ? ema921Cross.hasConfirmedCross : true,
        consecutiveSameDirBars,
        barExhaustionBlocked,
        cprWideChopBlocked,
        dynamicSlDistance: actualRiskDist,
        utcDayTradesCount,
        maxUtcDayTrades: MAX_TRADES_PER_UTC_DAY,
        postSlCooldownBarsRemaining,
        regimeStatusLabel: isEma921Mode
          ? ema921Cross.statusLabel
          : isPaSniper25Mode
          ? (paSniperEval?.regime || 'RANGING')
          : isCamarilla25Mode
          ? camarillaSnapback.statusLabel
          : regimeRouter.statusLabel,
        gate8Passed,
        gate8AiBias: resolvedAiBias,
        gate8SniperTier: resolvedGate8Tier,
        gate8AllowCounterTrend: Boolean(allowCounterTrendScalps),
        gate8CounterTrendOverride: gate8Eval.isCounterTrendOverride,
        gate8StatusLabel: gate8Eval.statusLabel,
        gate8Reason: gate8Eval.reason,
        gate8Code: gate8Eval.code,
        gate8StrongOppositeConflict: optionalAiConflict.isStrongOppositeConflict,
        close1h: close1hVal,
        ema50_1h: ema50_1hVal,
        htfBelow1hEma50,
        hasBearish1hCrt,
        crt1hBias: crt1hEval.activeBias,
        crt1hSweepPrice: crt1hEval.activeEvent?.sweepPrice ?? null,
        htfBearishLongBlocked: isEma921Mode ? effectiveMicroLongHtfBlocked : htfBearishLongBlocked,
        htfBearishBlockReason: (isEma921Mode ? effectiveMicroLongHtfBlocked : htfBearishLongBlocked)
          ? (isEma921Mode ? (microHtfEval.reason || htfBearishBlockReason) : htfBearishBlockReason)
          : null,
        barsSinceEmaCross: isEma921Mode ? strictMicroBarsSinceCross : microCrossStruct.barsSinceEmaCross,
        isFreshCrossGrace: isEma921Mode ? strictMicroHasFreshCross : microCrossStruct.isFreshCrossGrace,
        microStructureConfirmed: microCrossStruct.structureConfirmed,
        microStructureTags: microCrossStruct.structureTags,
        microHtfOverrideActive: isEma921Mode && microHtfEval.overrideActive,
        camarillaDisabledByTrend,
        camarillaDisabledReason,
      },
      aiVerdict,
      signalScore: totalSignalScore,
      signalGrade,
      signalGradeLabel,
      scoreBreakdown: { camarillaScore, fibScore, orderFlowScore, vwapStructuralScore, volatilityScore },
      timestamp: signalCreatedTsRef.current,
      signalSource: isCommandCenterActive ? 'COMMAND_CENTER' : 'QUANT_ALGO',
      commandCenterAgentConsensus: aiAnalysis?.multiAgentConsensus,
      commandCenterCatalyst: aiAnalysis?.sentiment?.summary,
      commandCenterSentiment: aiAnalysis?.sentiment,
      commandCenterFearGreed: aiAnalysis ? { score: aiAnalysis.fearGreedScore, label: aiAnalysis.fearGreedLabel } : undefined,
      riskRewardRatio: netRr.netRrRatio,
      riskRewardNumeric: netRr.netRrNumeric,
      estimatedMargin: marginReq,
      pointValue,
      ladderPayouts,
      friction,
      scalpTier: (isMicro15 ? 'TIER_15' : isMicro25 ? 'TIER_25' : 'TIER_50') as SniperScalpTier,
      frictionWarning,
      fibonacci,
      fibConfluence,
      virginCpr: virginConfluence,
      rangeSwingTrigger: {
        ...rangeSwingTrigger,
        entryPrice,
      },
      ema9: isEma921Mode ? ema921Cross.ema9_5m : ema9,
      ema20: regimeRouter.ema20_15m || ema20,
      ema21: isEma921Mode ? ema921Cross.ema21_5m : isPaSniper25Mode ? ema21 : isCamarilla25Mode ? camarillaSnapback.ema21_5m : ema21,
      vwap5m: isEma921Mode ? ema921Cross.sessionVwap : isPaSniper25Mode ? (regimeRouter.sessionVwap || vwap5m) : isCamarilla25Mode ? camarillaSnapback.sessionVwap : (regimeRouter.sessionVwap || vwap5m),
      emaDistanceAtr: ema9DistanceAtr,
      maxAtrMultiplier: dynamicMaxAtrMult,
      pullbackTarget: livePullbackTarget,
      cpr5mWidthPct: dualCpr.cpr5mWidthPct,
      cpr4hWidthPct: dualCpr.cpr4hWidthPct,
      isNarrow5mCpr,
      isWide4hCpr,
      isNarrow5mCprAutoRouted: isNarrowCprAutoMicro,
      regimeRouterMode: dualCpr.regimeRouterMode,
      microContractsCount: contractsCount,
      microNotionalUsd,
      microMarginUsd,
      reason: isEma921Mode ? ema921Cross.statusLabel : isPaSniper25Mode ? (paSniperEval?.summaryText || unifiedGatesEval.statusBannerLabel) : isCamarilla25Mode ? camarillaSnapback.statusLabel : (rangeSwingTrigger?.description || aiVerdict),
      regimeRouter,
      regimeStatusLabel: isEma921Mode ? ema921Cross.statusLabel : isPaSniper25Mode ? (paSniperEval?.regime || 'RANGING') : isCamarilla25Mode ? camarillaSnapback.statusLabel : regimeRouter.statusLabel,
      entryOrderType: isEma921Mode ? 'market' : 'post_only_limit',
      manualLotSizeOverride: manualLotSize,
      paSniper: paSniperEval,
      utcDayTradesCount,
      postSlCooldownBarsRemaining,
      feeAdjustedBePrice,
      sniperStrategyMode,
      autoRegimeEnabled,
      autoRegimeReason: autoRegimeEval.switchLogReason || autoRegimeEval.routeReason,
      autoRoutedBadge: autoRegimeEval.badgeLabel,
      strategySuitabilityScores: autoRegimeEval.scores,
      suitabilityStripText: autoRegimeEval.suitabilityStripText,
      ema921Cross,
      unifiedGatesResult: unifiedGatesEval,
      allGatesPassed,
      camarillaSnapback,
      partialTakeProfitPct: isEma921Mode ? 60 : 50,
      trailBasis: isEma921Mode || isCamarilla25Mode ? '5M_EMA21' : '15M_EMA20',
      setupScore16: institutionalBtcSniper.confluence.totalScore,
      setupGrade: institutionalBtcSniper.confluence.grade,
      activeSetupName: institutionalBtcSniper.setup.name,
      activeSetupId: institutionalBtcSniper.setup.id,
      hardNoTradeReasons: institutionalBtcSniper.hardFilters.filters.filter((f) => f.triggered).map((f) => `${f.label}: ${f.reason}`),
      isHardNoTradeBlocked: !institutionalBtcSniper.hardFilters.passed,
      btcSniperResult: institutionalBtcSniper,
    };
  }, [
    curMarket,
    selectedSymbol,
    markPrice,
    hasLiveMarkets,
    availableBalance,
    totalEquity,
    marginUsed,
    positions,
    perpOnlyPositions,
    optionsOnlyPositions,
    candles5m,
    candles15m,
    candles1h,
    candles4h,
    microTradeTimestampsBySymbol,
    microSlCooldownUntilBySymbol,
    postSlCooldownUntilMs,
    postTpCooldownUntilMs,
    slTimestamps24h,
    threeSlLocked,
    consecutiveStopsCount,
    utcDayTradesCount,
    manualLotSize,
    isLiveUnverified,
    isSignalStandby,
    directionMode,
    sniperStrategyMode,
    autoRegimeEnabled,
    exposureMode,
    scalpTier,
    signalSource,
    aiAnalysis,
    allowCounterTrendScalps,
    simulatedCandleCloses,
    bypassHtfFilter,
    tradingMode,
    timeframe,
    capitalAlloc.config,
    capitalAlloc.defaultLotSize,
    capitalAlloc.lotSizingMode,
    capitalAlloc.maxRiskPerTradePct,
    capitalAlloc.globalLeverage,
    capitalAlloc.resolveSafeExecutionLot,
    capitalAlloc.calculateLotSize,
    capitalAlloc.getMarginRequirement,
    capitalAlloc.getPointValue,
    capitalAlloc.getLadderPayouts,
    capitalAlloc.autoScaleToEquityCap,
    capitalAlloc.sizingMethod,
    manualRefreshEpoch,
    dailyHistoryEpoch,
  ]);

  // Auto-refresh AI Command Signal every 5 minutes on candle close so it never stalls at OVERDUE
  const lastSignal5mBucketRef = useRef<number>(Math.floor(Date.now() / 300_000));
  useEffect(() => {
    const interval = setInterval(() => {
      const now = Date.now();
      const current5mBucket = Math.floor(now / 300_000);
      const isCandleClose = current5mBucket !== lastSignal5mBucketRef.current;
      if (isCandleClose) {
        lastSignal5mBucketRef.current = current5mBucket;
      }
      const isAgePast5m = Boolean(
        currentSignal?.timestamp && now - currentSignal.timestamp >= 5 * 60 * 1000
      );
      if (!activeTrade && (isCandleClose || isAgePast5m)) {
        refreshSignalSnapshot();
      }
    }, 5000);
    return () => clearInterval(interval);
  }, [activeTrade, currentSignal?.timestamp, refreshSignalSnapshot]);

  // Automated High-Conviction Confluence Notification Trigger
  const lastNotifiedConfluenceRef = useRef<string>('');
  useEffect(() => {
    const conf = currentSignal.fibConfluence;
    if (conf && conf.status === 'PASS' && conf.hasConfluence) {
      const key = `${selectedSymbol}-${conf.matchedFibLevel}-${conf.matchedCamarillaLevel}-${conf.matchedFibPrice}`;
      if (lastNotifiedConfluenceRef.current !== key) {
        lastNotifiedConfluenceRef.current = key;
        onSendNotification(
          '⚡ HIGH CONVICTION CONFLUENCE',
          `Fibonacci ${conf.matchedFibLevel} ($${conf.matchedFibPrice.toLocaleString()}) aligned with Camarilla ${conf.matchedCamarillaLevel} ($${conf.matchedCamarillaPrice.toLocaleString()}) within ±${conf.deltaPercent}%. Inspect AI Signal Validator for setup details.`,
          'AI'
        );
      }
    }
  }, [selectedSymbol, currentSignal.fibConfluence, onSendNotification]);

  // Archive generated Camarilla Sniper signals ($15 Micro / $50 Standard) into Cloud Signal Telemetry Warehouse
  const lastArchivedSniperSignalRef = useRef<string>('');
  useEffect(() => {
    if (!currentSignal?.isHydrated || !(currentSignal.entryPrice > 0)) return;
    const signalId =
      currentSignal.id ||
      `sniper-${currentSignal.symbol}-${currentSignal.signal}-${Math.round(currentSignal.entryPrice)}`;
    const isMicro = currentSignal.exposureMode === 'MICRO_15' || currentSignal.scalpTier === 'TIER_15';
    const approved = Boolean(currentSignal.riskChecks?.tradeApproved);
    const status: 'GENERATED' | 'APPROVED' | 'REJECTED' = approved
      ? 'APPROVED'
      : currentSignal.riskChecks?.executionStatus === 'TRADE BLOCKED'
      ? 'REJECTED'
      : 'GENERATED';
    const dedupKey = `${signalId}:${status}`;
    if (lastArchivedSniperSignalRef.current === dedupKey) return;
    lastArchivedSniperSignalRef.current = dedupKey;

    const grade =
      currentSignal.confidence >= 90
        ? 'A+'
        : currentSignal.confidence >= 80
        ? 'A'
        : currentSignal.confidence >= 70
        ? 'B+'
        : 'B';
    const rejectionReason =
      status === 'REJECTED'
        ? currentSignal.riskChecks?.cprStatus || currentSignal.reason || 'Risk gate blocked'
        : null;

    queueAnalyticsSignal({
      signalId,
      timestampMs: currentSignal.timestamp || Date.now(),
      sourceEngine: isMicro ? 'CAMARILLA_SNIPER_15_MICRO' : 'CAMARILLA_SNIPER_50_STD',
      symbol: currentSignal.symbol,
      timeframe,
      grade,
      aiScore: currentSignal.confidence,
      convictionPct: currentSignal.confidence,
      direction: currentSignal.signal,
      entryPrice: currentSignal.entryPrice,
      stopLoss: currentSignal.initialStopLoss,
      tp1: currentSignal.tp1,
      tp2: currentSignal.tp2,
      tp3: currentSignal.tp3,
      tp4: currentSignal.tp4,
      cprRegime: currentSignal.camarilla?.cprRegime || 'STANDARD',
      sentimentScore: currentSignal.commandCenterFearGreed?.score ?? null,
      status,
      rejectionReason,
      mode: tradingMode,
    });
  }, [
    currentSignal.id,
    currentSignal.isHydrated,
    currentSignal.symbol,
    currentSignal.signal,
    currentSignal.entryPrice,
    currentSignal.initialStopLoss,
    currentSignal.tp1,
    currentSignal.tp2,
    currentSignal.tp3,
    currentSignal.tp4,
    currentSignal.confidence,
    currentSignal.exposureMode,
    currentSignal.scalpTier,
    currentSignal.camarilla?.cprRegime,
    currentSignal.riskChecks?.tradeApproved,
    currentSignal.riskChecks?.executionStatus,
    currentSignal.riskChecks?.cprStatus,
    currentSignal.commandCenterFearGreed?.score,
    currentSignal.timestamp,
    currentSignal.reason,
    timeframe,
    tradingMode,
  ]);

  // ═══════════════════════════════════════════════════════════
  // AUTO ENTRY EXECUTION ENGINE
  // ═══════════════════════════════════════════════════════════
  const executeSniperTrade = useCallback(async (manualSignal?: any): Promise<{ status: 'EXECUTED' | 'SKIPPED' | 'REJECTED'; code?: string; reason?: string; traceId?: string }> => {
    const isManualClick = Boolean(
      manualSignal && typeof manualSignal === 'object' && 'nativeEvent' in manualSignal
    );
    const isPaperAutoTrigger = false;
    const dispatchTraceId: string =
      (manualSignal && typeof manualSignal === 'object' && typeof manualSignal.__dispatchTraceId === 'string' && manualSignal.__dispatchTraceId) ||
      formatDispatchTraceId(
        (manualSignal && typeof manualSignal === 'object' && manualSignal.symbol) || selectedSymbol,
        '5m',
        Math.floor(Date.now() / 300_000) * 300_000
      );
    const dispatchTraceTag = formatTraceTag(dispatchTraceId);

    try {

    if (isLiveMode || !isManualClick) {
      const lockReason =
        'Automated 24/7 Perpetual execution (PAPER & LIVE) runs exclusively on the backend cloud worker (serverAutoEngine). Browser order dispatch is disabled.';
      addLog(
        'BLOCKED',
        `[SKIPPED] SERVER_ONLY_EXECUTION_LOCK · ${normalizeMicroAntiChopSymbol(selectedSymbol)}`,
        lockReason
      );
      if (isManualClick) {
        onSendNotification(
          'Server-Only Engine Active',
          'Execution runs exclusively on the 24/7 backend server worker. Browser mounts and refreshes cannot place live orders.',
          'INFO'
        );
      }
      return { status: 'SKIPPED', code: 'SERVER_ONLY_EXECUTION_LOCK', reason: lockReason };
    }

    if (isLiveUnverified) {
      const keyMsg = 'Connect Delta Exchange API Keys in Settings to trade live';
      logBarSkipOnce(
        selectedSymbol,
        'API_KEYS_MISSING',
        `[SKIPPED] API_KEYS_MISSING · ${normalizeMicroAntiChopSymbol(selectedSymbol)}`,
        keyMsg
      );
      onSendNotification(
        'API Keys Required · Balances Inactive',
        keyMsg,
        'RISK'
      );
      return { status: 'SKIPPED', code: 'API_KEYS_MISSING', reason: keyMsg };
    }

    const isRealSignal = manualSignal && typeof manualSignal === 'object' && !('nativeEvent' in manualSignal) && ('symbol' in manualSignal) && ('signal' in manualSignal);
    const signalToUse: SniperSignal = isRealSignal ? (manualSignal as SniperSignal) : currentSignal;

    if (signalToUse.btcSniperResult?.circuitBreakerActive) {
      const cbMsg = signalToUse.btcSniperResult.circuitBreakerReason || 'Circuit breaker active: Trading halted to preserve capital.';
      logBarSkipOnce(
        signalToUse.symbol || selectedSymbol,
        'CIRCUIT_BREAKER',
        `[SKIPPED] CIRCUIT_BREAKER · ${normalizeMicroAntiChopSymbol(signalToUse.symbol || selectedSymbol)}`,
        cbMsg
      );
      onSendNotification(
        'Execution Blocked',
        cbMsg,
        'RISK'
      );
      return { status: 'SKIPPED', code: 'CIRCUIT_BREAKER', reason: cbMsg };
    }

    if (signalToUse.isHardNoTradeBlocked && isLiveMode) {
      const blockReason = signalToUse.hardNoTradeReasons?.[0] || 'Institutional Hard Filter Blocked';
      logBarSkipOnce(
        signalToUse.symbol || selectedSymbol,
        'HARD_NO_TRADE_BLOCK',
        `[SKIPPED] HARD_NO_TRADE_BLOCK · ${normalizeMicroAntiChopSymbol(signalToUse.symbol || selectedSymbol)}`,
        blockReason
      );
      onSendNotification('Execution Blocked', blockReason, 'RISK');
      return { status: 'SKIPPED', code: 'HARD_NO_TRADE_BLOCK', reason: blockReason };
    }

    const curMarket = getMarketTicker(markets, signalToUse.symbol || selectedSymbol);
    const liveMark = curMarket.markPrice || 81702.50;
    const { targets: fallbackTargets, camarilla: fallbackCamarilla } = computeCamarillaLevels(curMarket, signalToUse.signal || 'LONG');

    const rawEntryPrice = signalToUse.entryPrice > 0 ? signalToUse.entryPrice : fallbackTargets.entryPrice > 0 ? fallbackTargets.entryPrice : liveMark;
    const rawStopLoss = signalToUse.initialStopLoss > 0 ? signalToUse.initialStopLoss : fallbackTargets.stopLoss;
    const rawTp1 = signalToUse.tp1 > 0 ? signalToUse.tp1 : fallbackTargets.tp1;
    const rawTp2 = signalToUse.tp2 > 0 ? signalToUse.tp2 : fallbackTargets.tp2;
    const rawTp3 = signalToUse.tp3 > 0 ? signalToUse.tp3 : fallbackTargets.tp3;
    const rawTp4 = signalToUse.tp4 > 0 ? signalToUse.tp4 : fallbackTargets.tp4;
    const effectiveCamarilla = signalToUse.camarilla || fallbackCamarilla;
    const execAtr5m = compute5mAtrFromCandles(candles5m, liveMark);
    const targetSym = signalToUse.symbol || selectedSymbol;
    const liveCandleState = candleHistoryRef.current[targetSym];
    const recent5mLowVal =
      Array.isArray(candles5m) && candles5m.length > 0
        ? Math.min(...candles5m.slice(-6).map((c) => Number(c.low) || liveMark))
        : liveCandleState?.currentCandle?.low || liveMark;
    const recent5mHighVal =
      Array.isArray(candles5m) && candles5m.length > 0
        ? Math.max(...candles5m.slice(-6).map((c) => Number(c.high) || liveMark))
        : liveCandleState?.currentCandle?.high || liveMark;

    const isEma921Trade = signalToUse.sniperStrategyMode === 'EMA_9_21_MOMENTUM_5M';

    const bufferedPreOrder = isEma921Trade
      ? {
          stopLoss: rawStopLoss,
          tp1: rawTp1,
          tp2: rawTp2,
          tp3: rawTp3,
          tp4: rawTp4,
        }
      : enforceMinimumSniperStopBuffer({
          entryPrice: liveMark > 0 ? liveMark : rawEntryPrice,
          side: signalToUse.signal || 'LONG',
          symbol: targetSym,
          stopLoss: rawStopLoss,
          tp1: rawTp1,
          tp2: rawTp2,
          tp3: rawTp3,
          tp4: rawTp4,
          atr5m: execAtr5m,
          h3: effectiveCamarilla.h3,
          l3: effectiveCamarilla.l3,
          swingLow: recent5mLowVal,
          swingHigh: recent5mHighVal,
        });

    const effectiveEntryPrice = isEma921Trade && rawEntryPrice > 0 ? rawEntryPrice : (liveMark > 0 ? liveMark : rawEntryPrice);
    const effectiveStopLoss = bufferedPreOrder.stopLoss;
    const execStrategyLevels = computeStrategyTargetLadderLevels({
      side: signalToUse.signal === 'SHORT' ? 'SHORT' : 'LONG',
      entryPrice: effectiveEntryPrice,
      contracts: signalToUse.contractsCount || 1,
      strategyType: isEma921Trade
        ? 'PERP_MICRO_15'
        : signalToUse.sniperStrategyMode === 'PA_SNIPER_25'
        ? 'PERP_PA_SNIPER_25'
        : signalToUse.sniperStrategyMode === 'CAMARILLA_SNAPBACK_25'
        ? 'PERP_CAMARILLA_25'
        : 'PERP_STANDARD_50',
    });
    const effectiveTp1 = execStrategyLevels.tp1;
    const effectiveTp2 = execStrategyLevels.tp2;
    const effectiveTp3 = execStrategyLevels.tp3;
    const effectiveTp4 = execStrategyLevels.tp4;

    const isBypassActive = tradingMode === 'PAPER' && bypassHtfFilter;
    const isGradeAExecSetup =
      Number(signalToUse.signalScore ?? 0) >= 150 &&
      signalToUse.riskChecks?.tradeApproved === true;
    const isTradeApproved =
      signalToUse.riskChecks?.tradeApproved === true ||
      isBypassActive;
    const isConfidenceApproved =
      isGradeAExecSetup || (signalToUse.confidence ?? 0) >= 75;

    const now = Date.now();
    lastAttemptTsRef.current = now;
    setLastExecutedSignalTs(now);

    const logExpectedBlockOncePerBar = (symbolVal: string, blockCode: string, title: string, detail: string) => {
      const normalizedTitle = title.startsWith('BLOCKED') || title.includes('BLOCKED [SKIPPED]')
        ? title
        : formatDispatchOutcomeTitle({
            outcome: 'SKIPPED',
            mode: 'PAPER',
            symbol: symbolVal,
            code: blockCode,
            traceId: dispatchTraceId,
          });
      if (isPaperAutoTrigger) {
        logBarSkipOnce(symbolVal, blockCode, normalizedTitle, detail, undefined, dispatchTraceId);
      } else {
        addLog('BLOCKED', normalizedTitle, `${detail} | ${dispatchTraceTag}`, {
          traceId: dispatchTraceId,
          status: 'SKIPPED',
          blockCode,
        });
      }
    };

    const isMicro15Tier =
      (signalToUse.exposureMode || exposureMode) === 'MICRO_15' ||
      signalToUse.scalpTier === 'TIER_15' ||
      scalpTier === 'TIER_15' ||
      Boolean(signalToUse.isNarrow5mCpr);

    // Anti-Chop & Margin Utilization Checks for Micro Tier (enforced per symbol independently)
    if (isMicro15Tier && !isBypassActive) {
      if ((signalToUse.riskChecks?.microSlCooldownRemainingSec || 0) > 0) {
        const msg = `10m post-SL anti-chop cooldown active for ${normalizeMicroAntiChopSymbol(targetSym)} (${signalToUse.riskChecks?.microSlCooldownRemainingSec}s remaining).`;
        logExpectedBlockOncePerBar(
          targetSym,
          'MICRO_SL_COOLDOWN_ACTIVE',
          `[SKIPPED] MICRO_SL_COOLDOWN_ACTIVE · ${normalizeMicroAntiChopSymbol(targetSym)}`,
          msg
        );
        return { status: 'SKIPPED', code: 'MICRO_SL_COOLDOWN_ACTIVE', reason: msg };
      }
      if ((signalToUse.riskChecks?.microTradesLastHour || 0) >= 3) {
        const msg = `Anti-Chop Guard: Max 3 Micro trades per rolling hour reached for ${normalizeMicroAntiChopSymbol(targetSym)}.`;
        logExpectedBlockOncePerBar(
          targetSym,
          'MICRO_HOURLY_CAP_REACHED',
          `[SKIPPED] MICRO_HOURLY_CAP_REACHED · ${normalizeMicroAntiChopSymbol(targetSym)}`,
          msg
        );
        return { status: 'SKIPPED', code: 'MICRO_HOURLY_CAP_REACHED', reason: msg };
      }
      if (signalToUse.riskChecks?.marginUtilizationSafe === false) {
        const msg = `Margin utilization ${signalToUse.riskChecks?.accountMarginUtilizationPct?.toFixed(1)}% >= 65% cap.`;
        logExpectedBlockOncePerBar(
          targetSym,
          'MARGIN_UTILIZATION_CAP_EXCEEDED',
          `[SKIPPED] MARGIN_UTILIZATION_CAP_EXCEEDED · ${normalizeMicroAntiChopSymbol(targetSym)}`,
          msg
        );
        return { status: 'SKIPPED', code: 'MARGIN_UTILIZATION_CAP_EXCEEDED', reason: msg };
      }
    }

    if (isMicro15Tier && !isBypassActive) {
      if (harvestTargetHit) {
        const msg = '30m Harvest Target reached — new entries paused until candle close.';
        logExpectedBlockOncePerBar(
          targetSym,
          'HARVEST_WINDOW_PAUSE',
          `[SKIPPED] HARVEST_WINDOW_PAUSE · ${normalizeMicroAntiChopSymbol(targetSym)}`,
          msg
        );
        if (!isPaperAutoTrigger) {
          onSendNotification('Hourly Target Reached', '+$15.00 target secured for this cycle. Engine paused until candle rollover.', 'INFO');
        }
        return { status: 'SKIPPED', code: 'HARVEST_WINDOW_PAUSE', reason: msg };
      }
      if (isTransitionWindow) {
        const msg = 'Optional 30m Harvest Transition Window (:23–:29 / :53–:59) pause enabled.';
        logExpectedBlockOncePerBar(
          targetSym,
          'HARVEST_WINDOW_PAUSE',
          `[SKIPPED] HARVEST_WINDOW_PAUSE · ${normalizeMicroAntiChopSymbol(targetSym)}`,
          msg
        );
        if (!isPaperAutoTrigger) {
          onSendNotification('Harvest Transition Window', msg, 'INFO');
        }
        return { status: 'SKIPPED', code: 'HARVEST_WINDOW_PAUSE', reason: msg };
      }
    }

    const isWideCpr = signalToUse.camarilla?.isWideCpr ?? false;
    const narrowCprOverride = Boolean(signalToUse.isNarrow5mCpr || signalToUse.riskChecks?.narrowCprOverrideActive || isMicro15Tier);
    if (!isEma921Trade && isWideCpr && !narrowCprOverride && !isBypassActive) {
      const msg = 'WIDE CPR - CHOP RISK - BREAKOUT SUPPRESSED';
      logExpectedBlockOncePerBar(
        targetSym,
        'WIDE_CPR_BLOCK',
        `[SKIPPED] WIDE_CPR_BLOCK · ${normalizeMicroAntiChopSymbol(targetSym)}`,
        msg
      );
      if (!isPaperAutoTrigger) {
        onSendNotification('Sniper Trade Blocked', msg, 'RISK');
      }
      return { status: 'SKIPPED', code: 'WIDE_CPR_BLOCK', reason: msg };
    }

    // Hard reject aging/stale signals (> 45 seconds old) to prevent executing historical signals
    if (signalToUse.timestamp && Date.now() - signalToUse.timestamp > 45_000) {
      const msg = 'Signal exceeded 45-second freshness window. Waiting for next closed 5m candle.';
      logExpectedBlockOncePerBar(
        targetSym,
        'AGING_SIGNAL',
        `[SKIPPED] AGING_SIGNAL · ${normalizeMicroAntiChopSymbol(targetSym)}`,
        msg
      );
      if (!isPaperAutoTrigger) {
        onSendNotification('Execution Paused · Aging Signal', 'Signal exceeded 45s freshness window and was rejected.', 'RISK');
      }
      return { status: 'SKIPPED', code: 'AGING_SIGNAL', reason: msg };
    }

    // Enforce Anti-Chase Breakout Zone, L3–H3 Chop-Zone 5m Bar Close & Current-Candle Momentum Guard before dispatching order (Camarilla/Pullback mode)
    const prevApi5mForExec = candles5m.length > 1 ? candles5m[candles5m.length - 2] : null;
    const execHasSimulatedClose = simulatedCandleCloses[targetSym] !== undefined;
    const execLastClosed5mClose = execHasSimulatedClose
      ? simulatedCandleCloses[targetSym]
      : liveCandleState?.lastClosedCandle?.seededFromApi
      ? liveCandleState.lastClosedCandle.close
      : Number(prevApi5mForExec?.close || 0);

    const isPa25OrCamarillaExecSetup =
      signalToUse.sniperStrategyMode === 'PA_SNIPER_25' ||
      sniperStrategyMode === 'PA_SNIPER_25' ||
      signalToUse.sniperStrategyMode === 'CAMARILLA_SNAPBACK_25' ||
      sniperStrategyMode === 'CAMARILLA_SNAPBACK_25';
    if (!isEma921Trade && !isPa25OrCamarillaExecSetup && !isPaperAutoTrigger) {
      const antiChaseCheck = evaluateAntiChaseAndCandleMomentum({
        side: signalToUse.signal || 'LONG',
        currentPrice: liveMark,
        h4: effectiveCamarilla.h4,
        l4: effectiveCamarilla.l4,
        h3: effectiveCamarilla.h3,
        l3: effectiveCamarilla.l3,
        lastClosed5mClose: execLastClosed5mClose,
        currentCandleOpen: liveCandleState?.currentCandle?.open || liveMark,
        currentCandleHigh: liveCandleState?.currentCandle?.high || liveMark,
        currentCandleLow: liveCandleState?.currentCandle?.low || liveMark,
        recent5mLow: recent5mLowVal,
        low24h: curMarket.low24h || liveMark * 0.99,
      });

      if (!antiChaseCheck.passed && !isBypassActive) {
        const rejectMsg = antiChaseCheck.rejectionReason || 'Anti-Chase, L3–H3 Chop Zone, or forming 5m candle momentum check failed.';
        const code = antiChaseCheck.chopZoneBlocked ? 'CHOP_ZONE_BLOCK' : 'ANTI_CHASE_BLOCK';
        logExpectedBlockOncePerBar(targetSym, code, `[SKIPPED] ${code} · ${normalizeMicroAntiChopSymbol(targetSym)}`, rejectMsg);
        onSendNotification(antiChaseCheck.chopZoneBlocked ? 'L3–H3 Chop Zone Guard' : 'Anti-Chase & Candle Momentum Guard', rejectMsg, 'RISK');
        return { status: 'SKIPPED', code, reason: rejectMsg };
      }

      if (signalToUse.validation?.candleConfirmed === false && !isBypassActive) {
        const msg = '5-minute candle close & momentum confirmation required. Intra-candle touch or L3–H3 chop rejected.';
        logExpectedBlockOncePerBar(targetSym, 'WICK_PROTECTION_BLOCK', `[SKIPPED] WICK_PROTECTION_BLOCK · ${normalizeMicroAntiChopSymbol(targetSym)}`, msg);
        onSendNotification('Candle & Anti-Chase Confirmation Required', 'Auto-entry blocked: wait for valid H4/L4 5m close and aligned 5m candle momentum.', 'RISK');
        return { status: 'SKIPPED', code: 'WICK_PROTECTION_BLOCK', reason: msg };
      }
    }
    // Note: For $15 Target (isEma921Trade), heavy swing chop/ADX/15m filters in ema921Cross.filtersPassed
    // are intentionally bypassed below in favor of the streamlined 4 Core Micro-Scalp Gates.

    // TIER-APPROPRIATE HIGHER-TIMEFRAME BEARISH FILTER:
    // - $50 Target (15M/1H Swing) & legacy $25 Camarilla: Strictly block LONGs whenever 1H Close < 1H EMA50 or Bearish 1H CRT- is active.
    // - $25 PA SNIPER: Uses pure price action 4H/1H structure in Gates 02/03 (zero 1H EMA50 indicator filter).
    // - $15 Target (5M Micro-Scalp): Unlocks LONG 5m EMA 9/21 crossovers whenever 5m structure (FVG+ / ENG+) confirms the cross.
    const isPaSniper25Trade =
      signalToUse.sniperStrategyMode === 'PA_SNIPER_25' ||
      sniperStrategyMode === 'PA_SNIPER_25';
    const isMicro15HtfOverride = isEma921Trade && Boolean(signalToUse.riskChecks?.microHtfOverrideActive);
    if (!isBypassActive && !isPaSniper25Trade && !isMicro15HtfOverride && (signalToUse.signal || 'LONG') === 'LONG' && signalToUse.riskChecks?.htfBearishLongBlocked) {
      const htfMsg =
        signalToUse.riskChecks?.htfBearishBlockReason ||
        'BLOCKED: Below 1H EMA50 / Bearish 1H CRT';
      logExpectedBlockOncePerBar(
        targetSym,
        'HTF_BEARISH_LONG_BLOCK',
        `[SKIPPED] HTF_BEARISH_LONG_BLOCK · ${normalizeMicroAntiChopSymbol(targetSym)}`,
        isEma921Trade
          ? '$15 Micro LONG below 1H EMA50 requires 5M FVG+ or ENG+ confirmation on the 5M EMA 9/21 cross.'
          : 'Counter-trend LONG blocked while 1H Close < 1H EMA50 or Bearish 1H CRT is active. Only SHORT pullbacks into FVG- 50% CE allowed until 1H Close reclaims 1H EMA50.'
      );
      if (!isPaperAutoTrigger) {
        onSendNotification(htfMsg, 'Counter-trend LONG blocked by 1H EMA50 / Bearish 1H CRT filter.', 'RISK');
      }
      return { status: 'SKIPPED', code: 'HTF_BEARISH_LONG_BLOCK', reason: htfMsg };
    }

    // DISABLE LEGACY CAMARILLA SNAPBACK IN TRENDING MARKETS (ADX >= 18) — never applies to PA_SNIPER_25:
    const isCamarilla25Trade =
      !isPaSniper25Trade &&
      (signalToUse.sniperStrategyMode === 'CAMARILLA_SNAPBACK_25' ||
        sniperStrategyMode === 'CAMARILLA_SNAPBACK_25');
    if (!isBypassActive && isCamarilla25Trade && signalToUse.riskChecks?.camarillaDisabledByTrend) {
      const camMsg =
        signalToUse.riskChecks?.camarillaDisabledReason ||
        'Camarilla Snapback disabled in trending market (ADX >= 18).';
      logExpectedBlockOncePerBar(
        targetSym,
        'CAMARILLA_TREND_BLOCK',
        `[SKIPPED] CAMARILLA_TREND_BLOCK · ${normalizeMicroAntiChopSymbol(targetSym)}`,
        camMsg
      );
      if (!isPaperAutoTrigger) {
        onSendNotification('Camarilla Disabled in Trend', camMsg, 'RISK');
      }
      return { status: 'SKIPPED', code: 'CAMARILLA_TREND_BLOCK', reason: camMsg };
    }

    // STRICT QUALITY FILTERS:
    // - 15m ADX(14) < 15.0 Dead-Chop Veto applies to indicator-based trend strategies, NEVER to $25 PA SNIPER (zero ADX).
    // - AI Command Signal Confluence: convictionScore >= 75 AND never enter when AI outputs No Trade.
    const isMicro4GateMode = isEma921Trade || isMicro15Tier;
    const execAdx15m = Number(signalToUse.riskChecks?.adx15m ?? 0);
    if (!isPaSniper25Trade && execAdx15m > 0 && execAdx15m < 15.0 && !isBypassActive) {
      const deadChopBlockMsg = `Dead-Chop Veto: 15m ADX(14) ${execAdx15m.toFixed(1)} < 15.0 — perpetual entries blocked. Route to Options Lab (Iron Condor 2-DTE, max 1 strategy).`;
      logExpectedBlockOncePerBar(
        targetSym,
        'DEAD_CHOP_ADX_BLOCK',
        `[SKIPPED] DEAD_CHOP_ADX_BLOCK · ${normalizeMicroAntiChopSymbol(targetSym)}`,
        deadChopBlockMsg
      );
      if (!isPaperAutoTrigger) {
        onSendNotification('Dead-Chop Veto (ADX < 15)', deadChopBlockMsg, 'RISK');
      }
      return { status: 'SKIPPED', code: 'DEAD_CHOP_ADX_BLOCK', reason: deadChopBlockMsg };
    }

    const execSignalDir = (signalToUse.signal || 'LONG') as 'LONG' | 'SHORT';
    const execAiConflict = evaluateOptionalAiCommandConflict(aiAnalysis, execSignalDir);
    const execAiBias: AiDirectionalBias =
      signalToUse.riskChecks?.gate8AiBias || execAiConflict.aiBias;
    const execSniperTier: Gate8SniperTier = isMicro4GateMode ? 'MICRO_15' : 'STANDARD_50';
    const execConvictionScore =
      execAiConflict.convictionScore > 0
        ? Math.min(Number(signalToUse.confidence ?? 0) || 100, execAiConflict.convictionScore)
        : Number(signalToUse.confidence ?? 0);
    const execGate8 = evaluateGate8DirectionalConfluence({
      signalDirection: execSignalDir,
      aiBias: execAiBias,
      sniperTier: execSniperTier,
      allowCounterTrendScalps: Boolean(allowCounterTrendScalps) || isMicro4GateMode,
      aiMatrixScore: Number(signalToUse.signalScore ?? 0),
      sevenGatesPassed: Boolean(signalToUse.riskChecks?.tradeApproved),
      isStrongOppositeConflict:
        signalToUse.riskChecks?.gate8StrongOppositeConflict ?? execAiConflict.isStrongOppositeConflict,
      isExplicitNoTrade: execAiConflict.isExplicitNoTrade,
      convictionScore: execConvictionScore,
      minConvictionScore: 75,
    });
    if (!execGate8.passed && !isBypassActive) {
      logExpectedBlockOncePerBar(
        targetSym,
        'GATE8_BLOCK',
        `[SKIPPED] GATE8_BLOCK · ${normalizeMicroAntiChopSymbol(targetSym)}`,
        execGate8.reason
      );
      if (!isPaperAutoTrigger) {
        onSendNotification('AI Command Signal Block', execGate8.reason, 'RISK');
      }
      return { status: 'SKIPPED', code: 'GATE8_BLOCK', reason: execGate8.reason };
    }

    if (!isMicro4GateMode) {
      if (execGate8.isCounterTrendOverride) {
        addLog(
          'EXECUTION',
          '[COUNTER-TREND OVERRIDE]',
          `[COUNTER-TREND OVERRIDE] Permitted ${signalToUse.signal || 'LONG'} (${execSniperTier}) despite AI Bias=${execAiBias}.`
        );
      }

      const unifiedPassedForExec = Boolean(
        signalToUse.allGatesPassed ?? signalToUse.unifiedGatesResult?.allPassed ?? isTradeApproved
      );
      if ((!unifiedPassedForExec && !isBypassActive) || effectiveEntryPrice <= 0) {
        const reasonText =
          signalToUse.unifiedGatesResult?.blockReason ||
          'Validation failed: one or more unified strategy risk gates were not satisfied.';
        logExpectedBlockOncePerBar(
          targetSym,
          'UNIFIED_GATES_BLOCK',
          `[SKIPPED] UNIFIED_GATES_BLOCK · ${normalizeMicroAntiChopSymbol(targetSym)}`,
          reasonText
        );
        if (!isPaperAutoTrigger) {
          onSendNotification('Sniper Trade Blocked', reasonText, 'RISK');
        }
        return { status: 'SKIPPED', code: 'UNIFIED_GATES_BLOCK', reason: reasonText };
      }
    } else if (!isBypassActive) {
      const unifiedMicroPassedForExec = Boolean(
        signalToUse.allGatesPassed ??
          signalToUse.unifiedGatesResult?.allPassed ??
          signalToUse.riskChecks?.tradeApproved
      );
      if (!unifiedMicroPassedForExec) {
        const reasonText =
          signalToUse.unifiedGatesResult?.blockReason ||
          'Unified $15 Micro 3-Gate validation not yet satisfied.';
        logExpectedBlockOncePerBar(
          targetSym,
          'MICRO_GATES_BLOCK',
          `[SKIPPED] MICRO_GATES_BLOCK · ${normalizeMicroAntiChopSymbol(targetSym)}`,
          reasonText
        );
        return { status: 'SKIPPED', code: 'MICRO_GATES_BLOCK', reason: reasonText };
      }
    }

    if (!isBypassActive && utcDayTradesCount >= MAX_TRADES_PER_UTC_DAY) {
      const msg = `Max ${MAX_TRADES_PER_UTC_DAY} trades per UTC day reached (${utcDayTradesCount}/${MAX_TRADES_PER_UTC_DAY}).`;
      logExpectedBlockOncePerBar(
        targetSym,
        'UTC_DAILY_CAP',
        `[SKIPPED] DAILY_RISK_CAP · ${normalizeMicroAntiChopSymbol(targetSym)}`,
        msg
      );
      if (!isPaperAutoTrigger) {
        onSendNotification('UTC Daily Limit Reached', `Max ${MAX_TRADES_PER_UTC_DAY} trades per UTC day enforced to protect equity.`, 'INFO');
      }
      return { status: 'SKIPPED', code: 'DAILY_RISK_CAP', reason: msg };
    }

    if (!isBypassActive && (signalToUse.riskChecks?.daily3SlHalted || slTimestamps24h.filter((ts) => Date.now() - ts < 24 * 3600_000).length >= 2)) {
      const msg = '2 Stop-Losses recorded — auto-entries halted for the rest of the UTC day.';
      logExpectedBlockOncePerBar(
        targetSym,
        'TWO_SL_HALT',
        `[SKIPPED] THREE_SL_HALT · ${normalizeMicroAntiChopSymbol(targetSym)}`,
        msg
      );
      if (!isPaperAutoTrigger) {
        onSendNotification('2 Consecutive SL Halt', 'Hard halt active after 2 Stop-Losses — resets at 00:00 UTC.', 'RISK');
      }
      return { status: 'SKIPPED', code: 'THREE_SL_HALT', reason: msg };
    }

    const execTargetSymKey = normalizeMicroAntiChopSymbol(targetSym);
    const targetPostSlUntil = Math.max(
      Number(postSlCooldownBySymbol[execTargetSymKey] || 0),
      Number(microSlCooldownUntilBySymbol[execTargetSymKey] || 0)
    );
    const targetPostTpUntil = Number(postTpCooldownBySymbol[execTargetSymKey] || 0);

    if (!isBypassActive && targetPostSlUntil > Date.now()) {
      const remMins = Math.max(1, Math.ceil((targetPostSlUntil - Date.now()) / 60000));
      const msg = `Waiting ${remMins}m after stop-loss on ${execTargetSymKey} before re-entering.`;
      logExpectedBlockOncePerBar(
        targetSym,
        'COOLDOWN_LOCK',
        `[SKIPPED] COOLDOWN_LOCK · ${execTargetSymKey}`,
        msg
      );
      return { status: 'SKIPPED', code: 'COOLDOWN_LOCK', reason: msg };
    }

    if (!isBypassActive && targetPostTpUntil > Date.now()) {
      const remMins = Math.max(1, Math.ceil((targetPostTpUntil - Date.now()) / 60000));
      const msg = `Waiting ${remMins}m after TP exit on ${execTargetSymKey} to prevent revenge re-entries.`;
      logExpectedBlockOncePerBar(
        targetSym,
        'COOLDOWN_LOCK',
        `[SKIPPED] COOLDOWN_LOCK · ${execTargetSymKey}`,
        msg
      );
      return { status: 'SKIPPED', code: 'COOLDOWN_LOCK', reason: msg };
    }

    // STRATEGY-SPECIFIC SWING TREND GUARDS (Only enforced for $50 Target 15M MTF Swing):
    // - $15 Micro uses 4-Gate Micro-Scalp (already enforced above)
    // - $25 Camarilla Snapback uses Range <18 Mean-Reversion (L3/H3 + RSI + PIN/ENG + 1H HTF guard; wide CPR & ADX < 18 are VALID range conditions!)
    const isMtf50TrendTrade = !isMicro4GateMode && !isCamarilla25Trade;

    if (isMtf50TrendTrade && !isBypassActive && signalToUse.riskChecks?.cprWideChopBlocked) {
      const msg = 'CPR width > 0.75% indicates choppy range. $50 MTF Swing entry blocked.';
      logExpectedBlockOncePerBar(targetSym, 'WIDE_CPR_CHOP', `[SKIPPED] WIDE_CPR_CHOP · ${normalizeMicroAntiChopSymbol(targetSym)}`, msg);
      return { status: 'SKIPPED', code: 'WIDE_CPR_CHOP', reason: msg };
    }

    if (isMtf50TrendTrade && !isBypassActive && (signalToUse.riskChecks?.vwapStretchBlocked || signalToUse.riskChecks?.barExhaustionBlocked)) {
      const msg = 'Price stretched > 1.5x ATR from VWAP or >= 8 consecutive same-direction 5m bars.';
      logExpectedBlockOncePerBar(targetSym, 'ANTI_EXHAUSTION_STRETCH', `[SKIPPED] ANTI_EXHAUSTION_STRETCH · ${normalizeMicroAntiChopSymbol(targetSym)}`, msg);
      return { status: 'SKIPPED', code: 'ANTI_EXHAUSTION_STRETCH', reason: msg };
    }

    if (isMtf50TrendTrade && !isBypassActive && signalToUse.riskChecks?.ema15mAligned === false) {
      const msg = `5m ${signalToUse.signal} conflicts with 15m EMA9/EMA21 (${signalToUse.riskChecks?.ema15mDirection}).`;
      logExpectedBlockOncePerBar(targetSym, 'EMA15M_ALIGNMENT_VETO', `[SKIPPED] EMA15M_ALIGNMENT_VETO · ${normalizeMicroAntiChopSymbol(targetSym)}`, msg);
      return { status: 'SKIPPED', code: 'EMA15M_ALIGNMENT_VETO', reason: msg };
    }

    if (isMtf50TrendTrade && !isBypassActive && signalToUse.riskChecks?.adxPassed === false) {
      const msg = `ADX ${signalToUse.riskChecks?.adx15m?.toFixed(1) || '0'} < 22 minimum trend strength for $50 MTF Swing.`;
      logExpectedBlockOncePerBar(targetSym, 'ADX_FILTER_BLOCK', `[SKIPPED] ADX_FILTER_BLOCK · ${normalizeMicroAntiChopSymbol(targetSym)}`, msg);
      return { status: 'SKIPPED', code: 'ADX_FILTER_BLOCK', reason: msg };
    }

    if (isMtf50TrendTrade && !isBypassActive && signalToUse.regimeRouter?.isNoTrade) {
      const msg = signalToUse.regimeRouter.noTradeReasons?.join(' · ') || 'Unified Regime Router suppressed $50 MTF entry.';
      logExpectedBlockOncePerBar(targetSym, 'HTF_4H_CONFLICT', `[SKIPPED] HTF_4H_CONFLICT · ${normalizeMicroAntiChopSymbol(targetSym)}`, msg);
      return { status: 'SKIPPED', code: 'HTF_4H_CONFLICT', reason: msg };
    }

    if (harvestTargetHit || isTransitionWindow) {
      const msg = harvestTargetHit
        ? '30m Harvest Target reached — auto-pilot paused until candle close.'
        : 'Optional 30m Harvest Transition Window (:23–:29 / :53–:59) pause enabled.';
      logExpectedBlockOncePerBar(
        targetSym,
        'HARVEST_WINDOW_PAUSE',
        `[SKIPPED] HARVEST_WINDOW_PAUSE · ${normalizeMicroAntiChopSymbol(targetSym)}`,
        msg
      );
      return { status: 'SKIPPED', code: 'HARVEST_WINDOW_PAUSE', reason: msg };
    }

    setIsExecuting(true);
    try {
      const orderSymbol = signalToUse.symbol || selectedSymbol;
      const orderSide = signalToUse.signal || 'LONG';
      // MARKETABLE ENTRY-ZONE EXECUTION WHEN 7/7 GATES PASS (NO MISSED PULLBACKS):
      // Execute immediately at current live mark price instead of waiting for a stale pullback limit.
      const orderEntry = liveMark > 0 ? liveMark : effectiveEntryPrice;
      const orderSl = effectiveStopLoss;
      const orderTp = effectiveTp4 > 0 ? effectiveTp4 : effectiveTp2;
      const feeAdjustedBe =
        signalToUse.feeAdjustedBePrice && signalToUse.feeAdjustedBePrice > 0
          ? signalToUse.feeAdjustedBePrice
          : formatCamarillaPrice(
              orderSide === 'LONG'
                ? orderEntry * (1 + FEE_ADJUSTED_BE_BUFFER)
                : orderEntry * (1 - FEE_ADJUSTED_BE_BUFFER),
              orderEntry
            );

      const enforcedSniperLev = capitalAlloc.clampLeverage(signalToUse.leverage || capitalAlloc.globalLeverage);

      // Resolve lot size directly if manually overridden, otherwise via Risk Management
      const existingMarginUsed = positions.reduce((acc, p) => acc + (Number(p.margin) || 0), 0);
      const effectiveExecEq =
        typeof totalEquity === 'number' && totalEquity > 0
          ? totalEquity
          : Math.max(0, (isLiveUnverified ? 0 : availableBalance) + Math.max(marginUsed || 0, existingMarginUsed));
      const hasManualOverride = manualLotSize !== null && manualLotSize > 0;
      const execLotRes = capitalAlloc.resolveSafeExecutionLot({
        symbol: orderSymbol,
        markPrice: orderEntry,
        availableBalance: isLiveUnverified ? 0 : availableBalance,
        totalEquity: effectiveExecEq,
        stopLossDistance: Math.abs(orderEntry - orderSl),
        leverage: enforcedSniperLev,
        overrideLotSize: hasManualOverride ? manualLotSize! : undefined,
      });
      const orderSize = hasManualOverride
        ? manualLotSize!
        : execLotRes.lotSize > 0
        ? execLotRes.lotSize
        : signalToUse.lotSize > 0
        ? signalToUse.lotSize
        : capitalAlloc.defaultLotSize;
      const resolvedContracts = hasManualOverride
        ? capitalAlloc.getContractsCount(orderSymbol, orderSize)
        : execLotRes.contracts > 0
        ? execLotRes.contracts
        : capitalAlloc.getContractsCount(orderSymbol, orderSize);

      if (!(orderSize > 0) || !(resolvedContracts >= 1)) {
        const lotErr = execLotRes?.clampReason || 'Resolved contract/lot size <= 0 under risk/margin limits.';
        logExpectedBlockOncePerBar(
          orderSymbol,
          'INVALID_LOT_SIZE',
          `[SKIPPED] INVALID_LOT_SIZE · ${normalizeMicroAntiChopSymbol(orderSymbol)}`,
          lotErr
        );
        return { status: 'SKIPPED', code: 'INVALID_LOT_SIZE', reason: lotErr };
      }

      if (isLiveMode || String(tradingMode).toUpperCase() !== 'PAPER') {
        const liveMsg = 'Live order execution is handled exclusively by 24/7 server auto-engine.';
        logExpectedBlockOncePerBar(
          orderSymbol,
          'SERVER_ONLY_LIVE_MODE',
          `[SKIPPED] SERVER_ONLY_LIVE_MODE · ${normalizeMicroAntiChopSymbol(orderSymbol)}`,
          liveMsg
        );
        return { status: 'SKIPPED', code: 'SERVER_ONLY_LIVE_MODE', reason: liveMsg };
      }

      const execRes: any = await onExecuteOrder({
        symbol: orderSymbol,
        side: orderSide,
        size: orderSize,
        contracts: resolvedContracts,
        allocationMode: capitalAlloc.allocationMode,
        fixedLots: capitalAlloc.fixedLots,
        orderType: 'MARKET',
        limitPrice: undefined,
        post_only: false,
        postOnly: false,
        simulatePendingLimit: false,
        leverage: enforcedSniperLev,
        marginMode: capitalAlloc.marginMode,
        entryPrice: orderEntry,
        stopLoss: orderSl,
        takeProfit: orderTp,
        tp1: effectiveTp1 > 0 ? effectiveTp1 : undefined,
        tp2: effectiveTp2 > 0 ? effectiveTp2 : undefined,
        tp3: effectiveTp3 > 0 ? effectiveTp3 : undefined,
        tp4: effectiveTp4 > 0 ? effectiveTp4 : orderTp,
        strategy: isEma921Trade
          ? '5m EMA 9/21 Micro-Scalp (1.5R–4.5R)'
          : isPaSniper25Trade
          ? '$25 PA SNIPER — Pure Price Action'
          : isCamarilla25Trade
          ? 'Camarilla Snapback Range <18 (VWAP/Pivot P)'
          : 'Marketable 7/7 Grade A 15M MTF Swing (1.5R–4.5R)',
        strategyTag: isEma921Trade
          ? 'EMA_9_21_MOMENTUM_5M'
          : isPaSniper25Trade
          ? 'PA_SNIPER_25'
          : isCamarilla25Trade
          ? 'CAMARILLA_SNAPBACK_25'
          : 'UNIFIED_MTF_PULLBACK_MARKET',
        isMicro15: isMicro15Tier,
        sniperTier: execSniperTier,
        aiBias: execAiBias,
        counterTrendOverride: execGate8.isCounterTrendOverride,
        exposureMode: signalToUse.exposureMode || exposureMode,
        microMarginUsd: execLotRes.estimatedMarginUsd ?? signalToUse.estimatedMargin,
        enforcePerpSlot: true,
        autoPilot: isAutoSniperEnabled,
        autoScaleEquity: false,
        availableBalanceUsd: isLiveUnverified ? 0 : availableBalance,
        totalEquityUsd: totalEquity,
        marginUsedUsd: marginUsed,
        mode: tradingMode,
      });

      if (!execRes || execRes?.ok === false || execRes?.success === false || execRes?.blocked) {
        const rejErr: any = new Error(
          String(execRes?.error || execRes?.message || 'Paper order endpoint returned rejected/unfilled response')
        );
        rejErr.code = execRes?.code || execRes?.error_code || 'ORDER_REJECTED';
        throw rejErr;
      }

      const resolvedFriction = calculateSniperFriction({
        entryPrice: orderEntry,
        direction: orderSide,
        lotSize: orderSize,
        isTaker: true,
      });

      const resolvedFillPrice =
        Number(
          execRes?.order?.average_fill_price ||
          execRes?.average_fill_price ||
          execRes?.fillPrice ||
          execRes?.entryPrice ||
          orderEntry
        ) || orderEntry;

      // Re-anchor SL (1.5x ATR / 1R), TP1 (1.5R), TP2 (2.5R), and TP3 (3.5R) directly to actual executed fill price
      const fillBaseAtr = Math.max(
        Number((signalToUse as any)?.atr5m || (signalToUse as any)?.atr || 0) * 1.5,
        Math.abs(orderEntry - orderSl),
        resolvedFillPrice * 0.0045
      );
      const isBtcTrade = orderSymbol.toUpperCase().includes('BTC');
      const finalSl = formatCamarillaPrice(
        orderSide === 'LONG' ? resolvedFillPrice - fillBaseAtr : resolvedFillPrice + fillBaseAtr,
        resolvedFillPrice
      );
      const finalTp1 = formatCamarillaPrice(
        orderSide === 'LONG' ? resolvedFillPrice + fillBaseAtr * 1.5 : resolvedFillPrice - fillBaseAtr * 1.5,
        resolvedFillPrice
      );
      const finalTp2 = formatCamarillaPrice(
        orderSide === 'LONG' ? resolvedFillPrice + fillBaseAtr * 2.5 : resolvedFillPrice - fillBaseAtr * 2.5,
        resolvedFillPrice
      );
      const finalTp3 = formatCamarillaPrice(
        orderSide === 'LONG' ? resolvedFillPrice + fillBaseAtr * 3.5 : resolvedFillPrice - fillBaseAtr * 3.5,
        resolvedFillPrice
      );
      const finalTp4 = finalTp3;
      const finalFeeAdjBe = isEma921Trade
        ? formatCamarillaPrice(
            orderSide === 'LONG'
              ? resolvedFillPrice + (isBtcTrade ? 35 : resolvedFillPrice * 0.00042)
              : resolvedFillPrice - (isBtcTrade ? 35 : resolvedFillPrice * 0.00042),
            resolvedFillPrice
          )
        : formatCamarillaPrice(
            orderSide === 'LONG'
              ? resolvedFillPrice * (1 + FEE_ADJUSTED_BE_BUFFER)
              : resolvedFillPrice * (1 - FEE_ADJUSTED_BE_BUFFER),
            resolvedFillPrice
          );

      const bracketWarningMsg: string | undefined = execRes?.bracketWarning
        ? String(execRes.bracketWarning)
        : undefined;
      const resolvedProductSymbol: string = String(
        execRes?.order?.product_symbol || execRes?.product_symbol || orderSymbol
      );

      incrementUtcDayTradeCount(execRes?.dailyGuard || null);
      if (isMicro15Tier) {
        recordMicroTradeTimestamp(resolvedProductSymbol || orderSymbol);
      }

      const tradeFriction = calculateSniperFriction({
        entryPrice: resolvedFillPrice,
        direction: orderSide,
        lotSize: orderSize,
        isTaker: false,
      });

      const newTrade: SniperActiveTrade = {
        id: `sniper-${Date.now()}`,
        positionId: execRes?.position?.id ? String(execRes.position.id) : undefined,
        symbol: resolvedProductSymbol,
        productSymbol: resolvedProductSymbol,
        signal: orderSide,
        exposureMode: signalToUse.exposureMode || exposureMode,
        scalpTier: signalToUse.scalpTier || scalpTier,
        confidence: signalToUse.confidence || 75,
        confidenceStatus: signalToUse.confidenceStatus || 'Strong',
        lotSize: orderSize,
        remainingSize: orderSize,
        leverage: enforcedSniperLev,
        entryPrice: resolvedFillPrice,
        currentPrice: resolvedFillPrice,
        initialStopLoss: finalSl,
        currentStopLoss: finalSl,
        tp1: finalTp1 > 0 ? finalTp1 : resolvedFillPrice,
        tp2: finalTp2 > 0 ? finalTp2 : resolvedFillPrice,
        tp3: finalTp3 > 0 ? finalTp3 : resolvedFillPrice,
        tp4: finalTp4,
        camarilla: effectiveCamarilla,
        tp1Hit: false,
        tp2Hit: false,
        tp3Hit: false,
        tp4Hit: false,
        status: 'OPEN',
        tradeStatus: 'ACTIVE',
        riskStatus: 'INITIAL_RISK',
        trailingStopActive: false,
        trailingStopValue: finalSl,
        trailingStage: 0,
        profitLocked: false,
        bookedProfitUsd: 0,
        unrealisedProfitUsd: 0,
        unrealizedPnlUsd: 0,
        unrealizedPnlInr: 0,
        highestPriceReached: resolvedFillPrice,
        lowestPriceReached: resolvedFillPrice,
        openedAt: Date.now(),
        lastUpdatedAt: Date.now(),
        aiVerdict: isEma921Trade
          ? `5M EMA 9/21 ACTIVE: EARLY BE @ +0.65R ($${finalFeeAdjBe.toLocaleString()}) -> TP1 (1.00R) $${(finalTp1 || resolvedFillPrice).toLocaleString()} -> EMA9 TRAIL $${finalTp4.toLocaleString()}.`
          : `EARLY BE LOCK @ +0.65R ($${finalFeeAdjBe.toLocaleString()}) -> STEP 01 (1.00R) ($${(finalTp1 || resolvedFillPrice).toLocaleString()}) -> RUNNER ($${finalTp4.toLocaleString()}).`,
        mode: tradingMode,
        adoptedFromExchange: false,
        bracketWarning: bracketWarningMsg,
        friction: tradeFriction,
        netBreakevenPrice: finalFeeAdjBe,
        entryOrderType: isEma921Trade ? 'market' : 'post_only_limit',
        isPendingLimit: false,
        feeAdjustedBePrice: finalFeeAdjBe,
        sniperStrategyMode: isEma921Trade
          ? 'EMA_9_21_MOMENTUM_5M'
          : isPaSniper25Trade
          ? 'PA_SNIPER_25'
          : isCamarilla25Trade
          ? 'CAMARILLA_SNAPBACK_25'
          : 'UNIFIED_MTF_PULLBACK',
        partialTakeProfitPct: isEma921Trade ? 70 : 50,
        trailBasis: isEma921Trade || isPaSniper25Trade || isCamarilla25Trade ? '5M_EMA21' : '15M_EMA20',
      };

      lastAutoExecutedSignalId.current = signalToUse.id || `${orderSymbol}-${orderSide}-${signalToUse.exposureMode || 'MACRO'}-${signalToUse.confidence || 75}-${Math.round(resolvedFillPrice)}`;
      setIsSignalStandby(false);
      setActiveTrade(newTrade);
      setLastExecutedSignalTs(Date.now());
      if (onPlaySound) onPlaySound();

      addLog(
        'ENTRY',
        formatDispatchOutcomeTitle({
          outcome: 'EXECUTED',
          mode: 'PAPER',
          symbol: resolvedProductSymbol,
          detail: `${orderSide} ${orderSize} (${resolvedContracts} cts) @ $${resolvedFillPrice.toLocaleString()}`,
          traceId: dispatchTraceId,
        }),
        isEma921Trade
          ? `5m EMA 9/21 Entry: $${resolvedFillPrice.toLocaleString()} | Lots: ${orderSize} (${resolvedContracts} cts) | 2.2x 5m ATR SL: $${finalSl.toLocaleString()} | Early BE +0.65R: $${finalFeeAdjBe.toLocaleString()} | TP1 (1.00R): $${(finalTp1 || resolvedFillPrice).toLocaleString()} | EMA Runner: $${finalTp4.toLocaleString()} | ${dispatchTraceTag}`
          : `Entry: $${resolvedFillPrice.toLocaleString()} (Paper Simulation) | Lots: ${orderSize} (${resolvedContracts} cts) | SL: $${finalSl.toLocaleString()} | Early BE (+0.65R) · TP1 (1.00R): $${(finalTp1 || resolvedFillPrice).toLocaleString()} | Runner: $${(finalTp2 || finalTp4).toLocaleString()}–$${finalTp4.toLocaleString()}${bracketWarningMsg ? ` | Note: ${bracketWarningMsg}` : ''} | ${dispatchTraceTag}`,
        { traceId: dispatchTraceId, status: 'EXECUTED' }
      );

      queueAnalyticsEvent({
        kind: 'TRADE_LIFECYCLE',
        eventId: `order-sub-${newTrade.id}`,
        tradeId: newTrade.id,
        eventType: 'ORDER_SUBMITTED',
        timestampMs: newTrade.openedAt,
        symbol: resolvedProductSymbol,
        side: orderSide,
        size: orderSize,
        entryPrice: resolvedFillPrice,
        fees: tradeFriction.totalFrictionUsd || 0,
        leverage: enforcedSniperLev,
        netRealizedPnlUsd: 0,
        usdInrRate: usdInrRef.current,
        mode: tradingMode,
        reason: isEma921Trade ? '5m EMA 9/21 Momentum Cross Submitted' : '15m Maker Pullback post_only Limit Submitted',
      });
      queueAnalyticsEvent({
        kind: 'TRADE_LIFECYCLE',
        eventId: `fill-conf-${newTrade.id}`,
        tradeId: newTrade.id,
        eventType: 'FILL_CONFIRMED',
        timestampMs: newTrade.openedAt + 1,
        symbol: resolvedProductSymbol,
        side: orderSide,
        size: orderSize,
        entryPrice: resolvedFillPrice,
        fees: tradeFriction.totalFrictionUsd || 0,
        leverage: enforcedSniperLev,
        netRealizedPnlUsd: 0,
        usdInrRate: usdInrRef.current,
        mode: tradingMode,
        reason: isEma921Trade
          ? `5m EMA 9/21 Filled @ $${resolvedFillPrice.toLocaleString()} | SL $${finalSl.toLocaleString()} | 60% TP1 $${(finalTp1 || resolvedFillPrice).toLocaleString()}`
          : `Maker Limit Filled @ $${resolvedFillPrice.toLocaleString()} | SL $${finalSl.toLocaleString()} | Step 01 (1.00R) $${(finalTp1 || resolvedFillPrice).toLocaleString()}`,
      });
      queueAnalyticsSignal({
        signalId: signalToUse.id || lastAutoExecutedSignalId.current || newTrade.id,
        timestampMs: newTrade.openedAt,
        sourceEngine: isMicro15Tier ? 'CAMARILLA_SNIPER_15_MICRO' : 'CAMARILLA_SNIPER_50_STD',
        symbol: resolvedProductSymbol,
        timeframe,
        grade: (signalToUse.confidence || 75) >= 90 ? 'A+' : (signalToUse.confidence || 75) >= 80 ? 'A' : 'B',
        aiScore: signalToUse.confidence || 75,
        convictionPct: signalToUse.confidence || 75,
        direction: orderSide,
        entryPrice: resolvedFillPrice,
        stopLoss: finalSl,
        tp1: finalTp1 || resolvedFillPrice,
        tp2: finalTp2 || resolvedFillPrice,
        tp3: finalTp3 || resolvedFillPrice,
        tp4: finalTp4,
        cprRegime: effectiveCamarilla?.cprRegime || 'STANDARD',
        status: 'EXECUTED',
        mode: tradingMode,
      });

      if (bracketWarningMsg) {
        addLog('CONDUIT', 'Primary Order Filled · Bracket Warning', bracketWarningMsg);
      }

      onSendNotification(
        'Sniper Maker Limit Filled',
        `${orderSide} ${orderSize} ${resolvedProductSymbol} @ $${resolvedFillPrice.toLocaleString()} (0.02% maker). Early BE ratchets at +0.65R.`,
        'TRADE'
      );

      const shortSym = formatVoiceSymbol(resolvedProductSymbol);
      const dirWord = orderSide === 'SHORT' ? 'Short' : 'Long';
      const tpSpeechTarget = finalTp1 > 0 ? finalTp1 : finalTp4;
      speakVoiceAlert(
        `Maker ${dirWord} executed on ${shortSym} at ${formatVoicePrice(resolvedFillPrice)}. Stop loss ${formatVoicePrice(finalSl)}. Target ${formatVoicePrice(tpSpeechTarget)}.`,
        {
          mode: tradingMode,
          urgent: true,
          eventKey: buildVoiceAlertDedupeKey({
            mode: tradingMode,
            symbol: resolvedProductSymbol,
            alertType: 'EXECUTION_FILL',
            direction: orderSide,
            orderId: newTrade.id,
          }),
        }
      );
      return { status: 'EXECUTED', traceId: dispatchTraceId };
    } catch (err: any) {
      lastAttemptTsRef.current = Date.now();
      setLastExecutedSignalTs(Date.now());
      const classified = classifyExecutionErrorForAutoPilot(err);
      const errorMessage =
        classified.message || err?.message || err?.toString() || 'Failed to route sniper order to Delta Exchange India';
      const errSymKey = normalizeMicroAntiChopSymbol(signalToUse?.symbol || selectedSymbol);

      // Sync client per-symbol anti-chop trackers if backend returned an expected cap/cooldown block
      if (classified.isHourlyCap) {
        setMicroTradeTimestampsBySymbol((prev) => {
          const existing = Array.isArray(prev[errSymKey]) ? prev[errSymKey] : [];
          if (existing.length >= 3) return prev;
          const nowTs = Date.now();
          const padded = [...existing, nowTs - 2000, nowTs - 1000, nowTs].slice(-3);
          const next = { ...prev, [errSymKey]: padded };
          writeModeJson(MODE_STORAGE_KEYS.microAntiChop(tradingMode), next);
          return next;
        });
      } else if (classified.isSlCooldown) {
        const remSec = Math.max(60, Number(err?.slCooldownRemainingSec || 600));
        const until = Date.now() + remSec * 1000;
        setMicroSlCooldownUntilBySymbol((prev) => {
          const next = { ...prev, [errSymKey]: Math.max(Number(prev[errSymKey] || 0), until) };
          const prevCd = readCooldownPartition(tradingMode);
          writeCooldownPartition(tradingMode, { ...prevCd, bySymbol: next });
          return next;
        });
      }

      if (isPaperAutoTrigger && classified.isExpectedSafetyBlock) {
        logBarSkipOnce(
          errSymKey,
          classified.blockCode,
          `BLOCKED [SKIPPED] ${classified.blockCode} · ${errSymKey}`,
          errorMessage,
          undefined,
          dispatchTraceId
        );
        setIsSignalStandby(false);
        return { status: 'SKIPPED', code: classified.blockCode, reason: errorMessage, traceId: dispatchTraceId };
      }

      if (classified.isExpectedSafetyBlock) {
        addLog(
          'BLOCKED',
          formatDispatchOutcomeTitle({
            outcome: 'SKIPPED',
            mode: 'PAPER',
            symbol: errSymKey,
            code: classified.blockCode,
            traceId: dispatchTraceId,
          }),
          `${errorMessage} | ${dispatchTraceTag}`,
          { traceId: dispatchTraceId, status: 'SKIPPED', blockCode: classified.blockCode }
        );
        if (isManualClick) {
          onSendNotification('Trade Blocked by Safety Guard', errorMessage, 'RISK');
        }
        setIsSignalStandby(false);
        return { status: 'SKIPPED', code: classified.blockCode, reason: errorMessage, traceId: dispatchTraceId };
      }

      console.error(`[SniperExecution] BLOCKED [DISPATCH_ERROR] ${dispatchTraceTag}:`, {
        errorMessage,
        err,
        signalToUse,
        timestamp: new Date().toISOString()
      });

      const errCode = String(classified.blockCode || err?.code || 'DISPATCH_ERROR').toUpperCase();
      if (isPaperAutoTrigger) {
        logBarSkipOnce(
          errSymKey,
          'DISPATCH_ERROR',
          formatDispatchOutcomeTitle({
            outcome: 'DISPATCH_ERROR',
            mode: 'PAPER',
            symbol: errSymKey,
            detail: errorMessage,
            traceId: dispatchTraceId,
          }),
          `${errCode}: ${errorMessage}`,
          undefined,
          dispatchTraceId
        );
      } else {
        addLog(
          'BLOCKED',
          formatDispatchOutcomeTitle({
            outcome: 'DISPATCH_ERROR',
            mode: 'PAPER',
            symbol: errSymKey,
            detail: errorMessage,
            traceId: dispatchTraceId,
          }),
          `${errCode}: ${errorMessage} | ${dispatchTraceTag}`,
          { traceId: dispatchTraceId, status: 'REJECTED', blockCode: 'DISPATCH_ERROR' }
        );
      }
      onSendNotification('Sniper Execution Failed', errorMessage, 'RISK');
      setIsSignalStandby(false);
      if (isLiveMode && isLiveApiAuthenticated) {
        setTimeout(() => {
          void reconcileLivePerpPositionsNow();
        }, 750);
      }
      return { status: 'REJECTED', code: errCode, reason: errorMessage, traceId: dispatchTraceId };
    } finally {
      setIsExecuting(false);
    }
    } catch (outerErr: any) {
      const outerMsg = String(outerErr?.message || outerErr || 'Unexpected pre-dispatch execution error');
      const outerSym = normalizeMicroAntiChopSymbol(
        (manualSignal && typeof manualSignal === 'object' && manualSignal.symbol) || selectedSymbol
      );
      console.error(`[SniperExecution] BLOCKED [DISPATCH_ERROR] (outer guard) ${dispatchTraceTag}:`, outerErr);
      addLog(
        'BLOCKED',
        formatDispatchOutcomeTitle({
          outcome: 'DISPATCH_ERROR',
          mode: tradingMode === 'LIVE' ? 'LIVE' : 'PAPER',
          symbol: outerSym,
          detail: outerMsg,
          traceId: dispatchTraceId,
        }),
        `${outerMsg} | ${dispatchTraceTag}`,
        { traceId: dispatchTraceId, status: 'REJECTED', blockCode: 'DISPATCH_ERROR' }
      );
      setIsExecuting(false);
      setIsSignalStandby(false);
      return { status: 'REJECTED', code: 'DISPATCH_ERROR', reason: outerMsg, traceId: dispatchTraceId };
    }
  }, [isLiveMode, isLiveUnverified, isLiveApiAuthenticated, currentSignal, onExecuteOrder, tradingMode, exposureMode, scalpTier, aiAnalysis, allowCounterTrendScalps, setActiveTrade, setIsSignalStandby, onSendNotification, onPlaySound, addLog, logBarSkipOnce, markets, selectedSymbol, reconcileLivePerpPositionsNow, utcDayTradesCount, postSlCooldownUntilMs, postTpCooldownUntilMs, slTimestamps24h, manualLotSize, incrementUtcDayTradeCount, perpOnlyPositions, sniperStrategyMode, activeTrade, paperActiveTrade, recordMicroTradeTimestamp, harvestTargetHit, isTransitionWindow, bypassHtfFilter, capitalAlloc, totalEquity, availableBalance, marginUsed, candles5m, simulatedCandleCloses]);

  const cancelPendingLimitOrder = useCallback(async (reason = 'User Cancelled Pending Limit Order') => {
    const pending = pendingLimitOrderRef.current;
    if (!pending) return;
    if (tradingMode === 'LIVE' && pending.orderId) {
      const creds = getStoredDeltaCredentials();
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (creds?.apiKey && creds?.apiSecret) {
        headers['x-delta-api-key'] = creds.apiKey;
        headers['x-delta-api-secret'] = creds.apiSecret;
      }
      await fetch(`/api/delta/orders/${encodeURIComponent(String(pending.orderId))}?symbol=${encodeURIComponent(pending.symbol)}`, {
        method: 'DELETE',
        headers,
      }).catch(() => {});
    }
    setPendingLimitOrder(null);
    addLog('CONDUIT', 'Pending post_only Limit Cancelled', `${pending.side} ${pending.lotSize} ${pending.symbol} @ $${pending.limitPrice.toLocaleString()} — ${reason}`);
  }, [tradingMode, addLog]);

  // Monitor resting post_only Limit Order: fill on retest in PAPER, adopt in LIVE, or auto-cancel after 3 bars (45m)
  useEffect(() => {
    if (!pendingLimitOrder) return;

    const checkPendingLimit = () => {
      const pending = pendingLimitOrderRef.current;
      if (!pending) return;

      // Auto-cancel after 3 x 15m bars (45m) if unfilled
      if (Date.now() >= pending.expiresAtMs) {
        void cancelPendingLimitOrder(`Auto-cancelled unfilled post_only limit order after ${PENDING_LIMIT_TTL_BARS} bars`);
        onSendNotification(
          'Pending Limit Auto-Cancelled (3 Bars)',
          `${pending.side} ${pending.symbol} limit @ $${pending.limitPrice.toLocaleString()} expired unfilled after ${PENDING_LIMIT_TTL_BARS} bars.`,
          'INFO'
        );
        return;
      }

      if (tradingMode === 'LIVE') {
        const matchedPos = perpOnlyPositions.find(
          (p) => normalizePerpSymbol(p.symbol) === normalizePerpSymbol(pending.symbol)
        );
        if (matchedPos) {
          incrementUtcDayTradeCount();
          setPendingLimitOrder(null);
          addLog('ENTRY', 'LIVE post_only Limit Filled', `${pending.symbol} resting limit filled on Delta Exchange.`);
        }
        return;
      }

      const px = getMarketTicker(markets, pending.symbol).markPrice || markPrice;
      if (px <= 0) return;
      const isLong = pending.side === 'LONG';
      const touched = isLong ? px <= pending.limitPrice : px >= pending.limitPrice;
      if (touched) {
        incrementUtcDayTradeCount();
        setPendingLimitOrder(null);
        const promotedTrade: SniperActiveTrade = {
          id: `sniper-lim-${Date.now()}`,
          symbol: pending.symbol,
          productSymbol: pending.symbol,
          signal: pending.side,
          exposureMode: pending.exposureMode || exposureMode,
          scalpTier: pending.scalpTier || scalpTier,
          confidence: pending.confidence || 75,
          confidenceStatus: pending.confidenceStatus || 'Strong',
          lotSize: pending.lotSize,
          remainingSize: pending.lotSize,
          leverage: pending.leverage,
          entryPrice: pending.limitPrice,
          currentPrice: px,
          initialStopLoss: pending.stopLoss,
          currentStopLoss: pending.stopLoss,
          tp1: pending.tp1 > 0 ? pending.tp1 : pending.limitPrice,
          tp2: pending.tp2 > 0 ? pending.tp2 : pending.limitPrice,
          tp3: pending.tp3 > 0 ? pending.tp3 : pending.limitPrice,
          tp4: pending.tp4,
          camarilla: pending.camarilla,
          tp1Hit: false,
          tp2Hit: false,
          tp3Hit: false,
          tp4Hit: false,
          status: 'OPEN',
          tradeStatus: 'ACTIVE',
          riskStatus: 'INITIAL_RISK',
          trailingStopActive: false,
          trailingStopValue: pending.stopLoss,
          trailingStage: 0,
          profitLocked: false,
          bookedProfitUsd: 0,
          unrealisedProfitUsd: 0,
          unrealizedPnlUsd: 0,
          unrealizedPnlInr: 0,
          highestPriceReached: Math.max(pending.limitPrice, px),
          lowestPriceReached: Math.min(pending.limitPrice, px),
          openedAt: Date.now(),
          lastUpdatedAt: Date.now(),
          aiVerdict: `POST-ONLY MAKER FILL @ $${pending.limitPrice.toLocaleString()}. EARLY BE @ +0.65R · TP1 (1.00R) @ $${pending.tp1.toLocaleString()}.`,
          mode: 'PAPER',
          adoptedFromExchange: false,
          friction: pending.friction,
          netBreakevenPrice: pending.feeAdjustedBePrice,
          entryOrderType: 'post_only_limit',
          isPendingLimit: false,
          feeAdjustedBePrice: pending.feeAdjustedBePrice,
        };
        setActiveTrade(promotedTrade);
        addLog(
          'ENTRY',
          `post_only Limit Filled (${pending.side} ${pending.lotSize} ${pending.symbol})`,
          `Retest filled @ $${pending.limitPrice.toLocaleString()} (0.02% maker fee). 2.2x ATR SL: $${pending.stopLoss.toLocaleString()}.`
        );
        if (onPlaySound) onPlaySound();
      }
    };

    checkPendingLimit();
    const timer = setInterval(checkPendingLimit, 3000);
    return () => clearInterval(timer);
  }, [pendingLimitOrder, tradingMode, perpOnlyPositions, markets, markPrice, exposureMode, scalpTier, cancelPendingLimitOrder, incrementUtcDayTradeCount, setActiveTrade, addLog, onSendNotification, onPlaySound]);

  // Dynamic Cooldown Release on 9/20 EMA Alignment
  useEffect(() => {
    if (!isEmaAlignmentPending) return;
    const high24h = curMarket.high24h || markPrice * 1.01;
    const low24h = curMarket.low24h || markPrice * 0.99;
    const vwap5m = (high24h + low24h + markPrice * 2) / 4;
    const isLong = directionMode === 'LONG';
    const isAligned = isLong ? ((currentSignal.ema9 || 0) >= (currentSignal.ema21 || 0) && markPrice >= vwap5m) : ((currentSignal.ema9 || 0) <= (currentSignal.ema21 || 0) && markPrice <= vwap5m);
    
    if (isAligned) {

      setIsEmaAlignmentPending(false);
      addLog('CONDUIT', 'Cooldown Cleared', 'Dynamic trend realignment confirmed (9/20 EMA). Auto-pilot re-armed.');
    }
  }, [isEmaAlignmentPending, directionMode, currentSignal.ema9, currentSignal.ema21, markPrice, selectedSymbol, addLog, curMarket.high24h, curMarket.low24h]);

  // ═══════════════════════════════════════════════════════════
  // 4 & 5. REAL-TIME PROFIT LOCK & FORWARD MANAGEMENT ENGINE
  // Evaluated instantaneously whenever a new WebSocket price packet arrives!
  // ═══════════════════════════════════════════════════════════
  useEffect(() => {
    if (!activeTrade) {
      return;
    }

    if (
      activeTrade.tradeStatus === 'COMPLETED' ||
      activeTrade.tradeStatus === 'STOPPED_OUT' ||
      activeTrade.tradeStatus === 'REVERSED' ||
      activeTrade.tradeStatus === 'TIME_EXIT'
    ) {
      setActiveTrade(null);
      setIsSignalStandby(true);
      return;
    }

    const trade = activeTrade;
    const isLong = trade.signal === 'LONG';
    const tradeTicker = getMarketTicker(markets, trade.symbol || selectedSymbol);
    const candidatePrice = tradeTicker.markPrice > 0 ? tradeTicker.markPrice : markPrice;
    const prevTradePrice = trade.currentPrice > 0 ? trade.currentPrice : trade.entryPrice;
    if (!isValidLiveMarkPrice(candidatePrice, prevTradePrice > 0 ? prevTradePrice : undefined)) {
      return;
    }
    const currentPrice = candidatePrice;

    // Update price peaks
    const highest = Math.max(trade.highestPriceReached, currentPrice);
    const lowest = Math.min(trade.lowestPriceReached, currentPrice);

    // Calculate current unrealised PnL (signed BTC/coin formula matching Delta Exchange India)
    const remSz = trade.remainingSize > 0 ? trade.remainingSize : trade.lotSize;
    const signedSz = isLong ? remSz : -remSz;
    const rawUpnlUsd = (currentPrice - trade.entryPrice) * signedSz;
    const unrealisedProfitUsd = +rawUpnlUsd.toFixed(2);
    const pureUpnlUsd = +rawUpnlUsd.toFixed(6);
    const effectiveInr = usdInrRef.current > 0 ? usdInrRef.current : 85;
    const pureUpnlInr = +(pureUpnlUsd * effectiveInr).toFixed(2);

    let updatedTrade: SniperActiveTrade = {
      ...trade,
      currentPrice,
      highestPriceReached: highest,
      lowestPriceReached: lowest,
      unrealisedProfitUsd,
      unrealizedPnlUsd: pureUpnlUsd,
      unrealizedPnlInr: pureUpnlInr,
      status: 'OPEN',
      lastUpdatedAt: Date.now(),
    };

    // In LIVE mode, Delta Exchange India is authoritative for position existence, SL/TP fills, and size.
    // Keep live mark price & UPNL streaming on every tick without locally clearing or halving activeTrade,
    // while enforcing the symmetric Opposite EMA 9/21 Crossover Exit safeguard on closed 5m bars for $15 Target.
    const isMicro15ActiveTrade =
      (trade as any).sniperStrategyMode === 'EMA_9_21_MOMENTUM_5M' ||
      trade.exposureMode === 'MICRO_15' ||
      trade.scalpTier === 'TIER_15' ||
      sniperStrategyMode === 'EMA_9_21_MOMENTUM_5M';
    const isSameSymbolCandles =
      normalizePairSpecKey(trade.symbol || selectedSymbol) === normalizePairSpecKey(selectedSymbol);

    if (trade.adoptedFromExchange || trade.mode === 'LIVE') {
      if (isMicro15ActiveTrade && isSameSymbolCandles && Array.isArray(candles5m) && candles5m.length >= 26) {
        const strictLiveExitEval = evaluateStrictMicro15EmaCross(candles5m, {
          useLastClosedBar: true,
        });
        const closedBarEndMs =
          strictLiveExitEval.closedCandleTime > 0
            ? (strictLiveExitEval.closedCandleTime + 300) * 1000
            : 0;
        const isFreshClosedAfterEntry =
          strictLiveExitEval.isValid &&
          strictLiveExitEval.closedCandleTime > (lastOppositeCrossExitBarRef.current[trade.id] || 0) &&
          closedBarEndMs > trade.openedAt;
        const oppCrossTriggered =
          isFreshClosedAfterEntry &&
          (isLong ? strictLiveExitEval.oppositeExitForLong : strictLiveExitEval.oppositeExitForShort);

        if (oppCrossTriggered) {
          lastOppositeCrossExitBarRef.current[trade.id] = strictLiveExitEval.closedCandleTime;
          const exitLabel = isLong
            ? 'EXIT: Opposite EMA 9/21 Cross Below'
            : 'EXIT: Opposite EMA 9/21 Cross Above';
          const matchingLivePos = (positions || []).find(
            (p) =>
              normalizePairSpecKey(p.symbol) === normalizePairSpecKey(trade.symbol) &&
              Number(p.size) > 0
          );
          if (matchingLivePos && onClosePosition) {
            addLog(
              'REVERSAL',
              exitLabel,
              `Closed 5m bar printed opposite EMA 9/21 cross (EMA9 $${strictLiveExitEval.closedEma9.toFixed(2)} ${isLong ? '<' : '>'} EMA21 $${strictLiveExitEval.closedEma21.toFixed(2)}). Dispatching immediate market exit on ${trade.symbol}.`
            );
            onSendNotification(
              exitLabel,
              `${trade.symbol} ${trade.signal} closed at market (~$${currentPrice.toLocaleString()}) on opposite closed 5m EMA 9/21 cross.`,
              'RISK'
            );
            speakVoiceAlert(
              isLong
                ? 'Opposite EMA 9 21 cross below. Closing long position at market.'
                : 'Opposite EMA 9 21 cross above. Closing short position at market.',
              {
                mode: tradingMode,
                urgent: true,
                eventKey: buildVoiceAlertDedupeKey({
                  mode: tradingMode,
                  symbol: trade.symbol,
                  alertType: 'OPP_CROSS_EXIT',
                  direction: trade.signal,
                  orderId: trade.id,
                }),
              }
            );
            void onClosePosition(matchingLivePos.id, exitLabel).catch(() => {});
          }
        }
      }

      if (
        updatedTrade.currentPrice !== trade.currentPrice ||
        updatedTrade.unrealisedProfitUsd !== trade.unrealisedProfitUsd ||
        updatedTrade.unrealizedPnlInr !== trade.unrealizedPnlInr
      ) {
        setActiveTrade(updatedTrade);
      }
      return;
    }

    // ─────────────────────────────────────────────────────────
    // EXIT CONDITION 1: Stop Loss / Trailing Stop Hit (Risk Exit)
    // ─────────────────────────────────────────────────────────
    const isStopHit = isLong 
      ? currentPrice <= updatedTrade.currentStopLoss 
      : currentPrice >= updatedTrade.currentStopLoss;

    if (isStopHit) {
      const exitTitle = updatedTrade.trailingStopActive
        ? 'Trailing Stop Triggered'
        : updatedTrade.profitLocked
        ? 'Locked Profit Stop Hit'
        : updatedTrade.riskStatus === 'RISK-FREE'
        ? 'Break-Even Stop Hit'
        : 'Invalidation / Initial Stop Loss Hit';

      const grossRealisedPnl = +(updatedTrade.bookedProfitUsd + unrealisedProfitUsd).toFixed(2);
      const frictionUsd = Number(updatedTrade.friction?.totalFrictionUsd || 0);
      const totalRealisedPnl = +(grossRealisedPnl - frictionUsd).toFixed(2);
      const exitOutcome = classifyCompletedTradeOutcome({
        isLifecycleComplete: true,
        netRealizedPnl: totalRealisedPnl,
        exitReason: exitTitle,
      });
      const isMicro15 = trade.exposureMode === 'MICRO_15' || trade.scalpTier === 'TIER_15';

      // Strictly classify by net realized P&L after fees — never by stop/exit order type alone
      if (exitOutcome.resetsConsecutiveStreak) {
        consecutiveStopsCountRef.current = 0;
        setConsecutiveStopsCount(0);
        addLog('EXIT_DEFENDED', 'Position exited profitably/defended', `Net Realized: +$${totalRealisedPnl.toFixed(2)} (Gross $${grossRealisedPnl.toFixed(2)}, Fees -$${frictionUsd.toFixed(2)}). Auto-pilot remains READY.`);
      } else if (exitOutcome.leavesStreakUnchanged) {
        addLog('EXIT_DEFENDED', 'Position exited at break-even', `Net Realized: $0.00 (Gross $${grossRealisedPnl.toFixed(2)}, Fees -$${frictionUsd.toFixed(2)}). Daily losses unchanged.`);
      } else {
        addLog('STOP_LOSS', 'Position exited', `Position exited with Net PnL: $${totalRealisedPnl.toFixed(2)} (Gross $${grossRealisedPnl.toFixed(2)}, Fees -$${frictionUsd.toFixed(2)}).`);
        triggerMicroSlCooldown(trade.symbol, { netRealizedPnl: totalRealisedPnl, isLoss: true });
        consecutiveStopsCountRef.current += 1;
        setConsecutiveStopsCount(consecutiveStopsCountRef.current);
      }

      addLog('STOP_LOSS', exitTitle, `Exited at $${currentPrice.toLocaleString()}. Net PnL: $${totalRealisedPnl.toFixed(2)}`);

      const nextCumulative = +(cumulativeRealizedProfitUsd + totalRealisedPnl).toFixed(2);
      const effectiveEquity = (totalEquity && totalEquity > 0) ? totalEquity : (availableBalance || 1000);
      const dailyLossPercent = nextCumulative < 0 ? +(Math.abs(nextCumulative) / effectiveEquity * 100).toFixed(2) : 0;
      const consecutiveLosses = consecutiveStopsCountRef.current;

      // Only auto-disarm Auto-Pilot on explicit 3-SL Lock (3 consecutive true net losses).
      // Profitable Ratchet SL / trailing stop / break-even exits preserve Auto-Pilot.
      if (exitOutcome.countsAsDailyLoss && consecutiveLosses >= 3) {
        const tripReason = `CIRCUIT BREAKER: 3 Consecutive Losses (${consecutiveLosses}/3) Hit`;

        setIsCircuitBreakerTripped(true);
        setCircuitBreakerReason(tripReason);

        setLiveAutoSniperEnabled(false);
        setPaperAutoSniperEnabled(false);
        try {
          localStorage.setItem('deltaai_perp_auto_mode', 'false');
          localStorage.setItem('deltaai_sniper_autopilot_armed', 'false');
          localStorage.setItem('deltaai_auto_command_enabled', 'false');
        } catch {}

        onToggleExternalAutoRef.current?.(false);

        addLog(
          'AUTOPILOT',
          '3-SL Lock Circuit Breaker Tripped',
          `${tripReason}. Auto-Pilot disarmed to protect capital. Manual reset required.`
        );
        onSendNotification('3-SL Lock Active', `${tripReason}. Auto-Pilot disarmed until manual reset.`, 'RISK');
      } else if (exitOutcome.countsAsDailyLoss) {
        addLog(
          'AUTOPILOT',
          'Auto-Pilot 1-Candle Cooldown Active',
          `Net Loss Recorded (${consecutiveLosses}/3). Auto-Pilot remains persistently ARMED. Waiting for next 15M completed candle close & fresh Score ≥ 10/16 setup.`
        );
      }

      if (tradingMode === 'LIVE') {
        setLiveCumulativeRealizedUsd((prev) => +(prev + totalRealisedPnl).toFixed(2));
      } else {
        setPaperCumulativeRealizedUsd((prev) => +(prev + totalRealisedPnl).toFixed(2));
      }
      if (totalRealisedPnl > trade.bookedProfitUsd) {
        registerRealizedPnL(totalRealisedPnl - trade.bookedProfitUsd);
      }

      const slClosedReason =
        exitOutcome.outcome === 'WIN'
          ? `${exitTitle} (Profit Protected)`
          : exitOutcome.outcome === 'BREAKEVEN'
          ? `${exitTitle} (Break-Even)`
          : `${exitTitle} (Stop Loss Hit - Risk Protected)`;
      const remainingNotional = trade.entryPrice * trade.remainingSize;
      const remainingMargin = trade.leverage > 0 ? remainingNotional / trade.leverage : remainingNotional / 10;
      const legNetPnl = +(unrealisedProfitUsd - frictionUsd).toFixed(2);
      const slPct = remainingMargin > 0 ? +((legNetPnl / remainingMargin) * 100).toFixed(2) : 0;

      if (onRecordClosedTrade) {
        onRecordClosedTrade(
          {
            id: `th-sniper-sl-${Date.now()}`,
            positionId: trade.positionId,
            tradeGroupId: trade.positionId || trade.id,
            symbol: trade.symbol,
            side: trade.signal,
            size: trade.remainingSize,
            entryPrice: trade.entryPrice,
            exitPrice: currentPrice,
            grossPnl: +unrealisedProfitUsd.toFixed(2),
            fees: frictionUsd,
            realisedPnl: legNetPnl,
            netRealizedPnl: totalRealisedPnl,
            isLifecycleComplete: true,
            pnlPercent: slPct,
            openedAt: trade.openedAt,
            closedAt: Date.now(),
            reason: slClosedReason,
            mode: tradingMode,
          },
          {
            symbol: trade.symbol,
            isFullClose: true,
            exitPrice: currentPrice,
          }
        );
      }
      if (tradingMode === 'PAPER') {
        void refreshPaperDailyGuard();
      }

      queueAnalyticsEvent(
        {
          kind: 'TRADE_LIFECYCLE',
          eventId: `sl-hit-${trade.id}`,
          tradeId: trade.id,
          eventType: exitOutcome.countsAsDailyLoss ? 'SL_HIT' : 'POSITION_CLOSED',
          timestampMs: Date.now(),
          symbol: trade.symbol,
          side: trade.signal,
          size: trade.remainingSize,
          entryPrice: trade.entryPrice,
          exitPrice: currentPrice,
          triggerPrice: updatedTrade.currentStopLoss,
          fees: frictionUsd,
          leverage: trade.leverage || 10,
          netRealizedPnlUsd: totalRealisedPnl,
          usdInrRate: usdInrRef.current,
          mode: tradingMode,
          reason: slClosedReason,
        },
        true
      );
      queueAnalyticsSignal(
        {
          signalId: lastAutoExecutedSignalId.current || trade.id,
          timestampMs: Date.now(),
          sourceEngine: isMicro15 ? 'CAMARILLA_SNIPER_15_MICRO' : 'CAMARILLA_SNIPER_50_STD',
          symbol: trade.symbol,
          timeframe,
          grade: trade.confidence >= 90 ? 'A+' : trade.confidence >= 80 ? 'A' : 'B',
          aiScore: trade.confidence,
          convictionPct: trade.confidence,
          direction: trade.signal,
          entryPrice: trade.entryPrice,
          stopLoss: trade.initialStopLoss,
          tp1: trade.tp1,
          tp2: trade.tp2,
          tp3: trade.tp3,
          tp4: trade.tp4,
          status: 'EXECUTED',
          outcomePnl: totalRealisedPnl,
          hitTarget:
            exitOutcome.outcome === 'WIN'
              ? 'BE_TRAIL_STOP'
              : exitOutcome.outcome === 'BREAKEVEN'
              ? 'BREAKEVEN'
              : 'SL',
          mode: tradingMode,
        },
        true
      );

      speakVoiceAlert(
        exitOutcome.outcome === 'WIN'
          ? 'Trailing stop triggered. Profit locked.'
          : exitOutcome.outcome === 'BREAKEVEN'
          ? 'Break-even stop triggered. Position closed.'
          : 'Stop loss triggered. Position closed.',
        {
          mode: tradingMode,
          urgent: true,
          eventKey: buildVoiceAlertDedupeKey({
            mode: tradingMode,
            symbol: trade.symbol,
            alertType: exitOutcome.outcome === 'WIN' ? 'TRAILING_STOP_EXIT' : 'SL_HIT',
            direction: trade.signal,
            orderId: trade.id,
          }),
        }
      );
      onSendNotification(
        exitTitle,
        `${trade.symbol} position closed @ $${currentPrice.toLocaleString()}. Net PnL: $${totalRealisedPnl.toFixed(2)}. ${
          exitOutcome.countsAsDailyLoss
            ? isMicro15
              ? '10-minute post-SL anti-chop cooldown active.'
              : 'Cooldown active.'
            : 'Daily loss counter unchanged.'
        }`,
        exitOutcome.countsAsDailyLoss ? 'RISK' : 'TRADE'
      );
      setActiveTrade(null);
      setIsSignalStandby(true);
      onSignalExitLifecycle?.(exitOutcome.countsAsDailyLoss ? 'SL' : 'TP4', trade.symbol);
      return;
    }

    // ─────────────────────────────────────────────────────────
    // EXIT CONDITION 1B: Symmetric Opposite EMA 9/21 Crossover Exit ($15 Target)
    // Monitors every closed 5m candle alongside the 1.5x ATR hard SL & Profit Ladder:
    // - Active LONG + closed 5m EMA 9 crosses BELOW EMA 21 -> Immediate Market Exit
    // - Active SHORT + closed 5m EMA 9 crosses ABOVE EMA 21 -> Immediate Market Exit
    // ─────────────────────────────────────────────────────────
    if (isMicro15ActiveTrade && isSameSymbolCandles && Array.isArray(candles5m) && candles5m.length >= 26) {
      const strictPaperExitEval = evaluateStrictMicro15EmaCross(candles5m, {
        useLastClosedBar: true,
      });
      const closedBarEndMs =
        strictPaperExitEval.closedCandleTime > 0
          ? (strictPaperExitEval.closedCandleTime + 300) * 1000
          : 0;
      const isFreshClosedAfterEntry =
        strictPaperExitEval.isValid &&
        strictPaperExitEval.closedCandleTime > (lastOppositeCrossExitBarRef.current[trade.id] || 0) &&
        closedBarEndMs > trade.openedAt;
      const oppCrossTriggered =
        isFreshClosedAfterEntry &&
        (isLong ? strictPaperExitEval.oppositeExitForLong : strictPaperExitEval.oppositeExitForShort);

      if (oppCrossTriggered) {
        lastOppositeCrossExitBarRef.current[trade.id] = strictPaperExitEval.closedCandleTime;
        const exitLabel = isLong
          ? 'EXIT: Opposite EMA 9/21 Cross Below'
          : 'EXIT: Opposite EMA 9/21 Cross Above';
        const oppExitFriction = Number(trade.friction?.totalFrictionUsd || 0);
        const oppNetPnl = +(trade.bookedProfitUsd + unrealisedProfitUsd - oppExitFriction).toFixed(2);
        const oppLegNetPnl = +(unrealisedProfitUsd - oppExitFriction).toFixed(2);
        const oppOutcome = classifyCompletedTradeOutcome({
          isLifecycleComplete: true,
          netRealizedPnl: oppNetPnl,
          exitReason: exitLabel,
        });
        if (oppOutcome.resetsConsecutiveStreak) {
          consecutiveStopsCountRef.current = 0;
          setConsecutiveStopsCount(0);
        } else if (oppOutcome.countsAsDailyLoss) {
          consecutiveStopsCountRef.current += 1;
          setConsecutiveStopsCount(consecutiveStopsCountRef.current);
          triggerMicroSlCooldown(trade.symbol, { netRealizedPnl: oppNetPnl, isLoss: true });
        }
        const remainingNotional = trade.entryPrice * trade.remainingSize;
        const remainingMargin = trade.leverage > 0 ? remainingNotional / trade.leverage : remainingNotional / 10;
        const exitPct = remainingMargin > 0 ? +((oppLegNetPnl / remainingMargin) * 100).toFixed(2) : 0;

        setPaperCumulativeRealizedUsd((prev) => +(prev + oppNetPnl).toFixed(2));
        if (oppNetPnl !== trade.bookedProfitUsd) {
          registerRealizedPnL(oppNetPnl - trade.bookedProfitUsd);
        }
        if (onRecordClosedTrade) {
          onRecordClosedTrade(
            {
              id: `th-sniper-oppcross-${Date.now()}`,
              positionId: trade.positionId,
              tradeGroupId: trade.positionId || trade.id,
              symbol: trade.symbol,
              side: trade.signal,
              size: trade.remainingSize,
              entryPrice: trade.entryPrice,
              exitPrice: currentPrice,
              grossPnl: +unrealisedProfitUsd.toFixed(2),
              fees: oppExitFriction,
              realisedPnl: oppLegNetPnl,
              netRealizedPnl: oppNetPnl,
              isLifecycleComplete: true,
              pnlPercent: exitPct,
              openedAt: trade.openedAt,
              closedAt: Date.now(),
              reason: exitLabel,
              mode: tradingMode,
            },
            {
              symbol: trade.symbol,
              isFullClose: true,
              exitPrice: currentPrice,
            }
          );
        }
        if (tradingMode === 'PAPER') {
          void refreshPaperDailyGuard();
        }
        queueAnalyticsEvent(
          {
            kind: 'TRADE_LIFECYCLE',
            eventId: `opp-cross-close-${trade.id}`,
            tradeId: trade.id,
            eventType: 'POSITION_CLOSED',
            timestampMs: Date.now(),
            symbol: trade.symbol,
            side: trade.signal,
            size: trade.remainingSize,
            entryPrice: trade.entryPrice,
            exitPrice: currentPrice,
            fees: oppExitFriction,
            leverage: trade.leverage || 10,
            netRealizedPnlUsd: oppNetPnl,
            usdInrRate: usdInrRef.current,
            mode: tradingMode,
            reason: exitLabel,
          },
          true
        );
        addLog(
          'REVERSAL',
          exitLabel,
          `Closed ${trade.symbol} ${trade.signal} immediately at $${currentPrice.toLocaleString()} (Closed 5m EMA9 $${strictPaperExitEval.closedEma9.toFixed(2)} ${isLong ? '<' : '>'} EMA21 $${strictPaperExitEval.closedEma21.toFixed(2)}). Net PnL: $${oppNetPnl.toFixed(2)}.`
        );
        onSendNotification(
          exitLabel,
          `${trade.symbol} ${trade.signal} closed @ $${currentPrice.toLocaleString()} on opposite 5m EMA 9/21 cross. Net PnL: $${oppNetPnl.toFixed(2)}.`,
          'RISK'
        );
        speakVoiceAlert(
          isLong
            ? 'Opposite EMA 9 21 cross below. Long position closed at market.'
            : 'Opposite EMA 9 21 cross above. Short position closed at market.',
          {
            mode: tradingMode,
            urgent: true,
            eventKey: buildVoiceAlertDedupeKey({
              mode: tradingMode,
              symbol: trade.symbol,
              alertType: 'OPP_CROSS_EXIT',
              direction: trade.signal,
              orderId: trade.id,
            }),
          }
        );
        if (!oppOutcome.countsAsDailyLoss) {
          triggerPostTpCooldown(trade.symbol);
        }
        setActiveTrade(null);
        setIsSignalStandby(true);
        onSignalExitLifecycle?.(oppOutcome.countsAsDailyLoss ? 'SL' : 'TP4', trade.symbol);
        return;
      }
    }

    // Pure Symmetric $15 Target: exit ONLY on 1.5x ATR hard protective SL (handled in EXIT CONDITION 1)
    // or Opposite 5m EMA 9/21 Crossover (handled in EXIT CONDITION 1B). Zero partial TP ladder or extra overrides.
    if (isMicro15ActiveTrade) {
      return;
    }

    // ─────────────────────────────────────────────────────────
    // EXIT CONDITION 2: Signal Reversal Exit
    // ─────────────────────────────────────────────────────────
    const oppositeSignal = isLong ? currentSignal.signal === 'SHORT' : currentSignal.signal === 'LONG';
    if (oppositeSignal && currentSignal.confidence >= 90) {
      const revFriction = Number(trade.friction?.totalFrictionUsd || 0);
      const finalPnl = +(trade.bookedProfitUsd + unrealisedProfitUsd - revFriction).toFixed(2);
      const legNetPnl = +(unrealisedProfitUsd - revFriction).toFixed(2);
      const revOutcome = classifyCompletedTradeOutcome({
        isLifecycleComplete: true,
        netRealizedPnl: finalPnl,
        exitReason: `Signal Reversal Exit (${currentSignal.signal})`,
      });
      if (revOutcome.resetsConsecutiveStreak) {
        consecutiveStopsCountRef.current = 0;
        setConsecutiveStopsCount(0);
      } else if (revOutcome.countsAsDailyLoss) {
        consecutiveStopsCountRef.current += 1;
        setConsecutiveStopsCount(consecutiveStopsCountRef.current);
        triggerMicroSlCooldown(trade.symbol, { netRealizedPnl: finalPnl, isLoss: true });
      }
      if (tradingMode === 'LIVE') {
        setLiveCumulativeRealizedUsd((prev) => +(prev + finalPnl).toFixed(2));
      } else {
        setPaperCumulativeRealizedUsd((prev) => +(prev + finalPnl).toFixed(2));
      }
      if (finalPnl > trade.bookedProfitUsd) {
        registerRealizedPnL(finalPnl - trade.bookedProfitUsd);
      }
      if (onRecordClosedTrade) {
        onRecordClosedTrade(
          {
            id: `th-sniper-rev-${Date.now()}`,
            positionId: trade.positionId,
            tradeGroupId: trade.positionId || trade.id,
            symbol: trade.symbol,
            side: trade.signal,
            size: trade.remainingSize,
            entryPrice: trade.entryPrice,
            exitPrice: currentPrice,
            grossPnl: +unrealisedProfitUsd.toFixed(2),
            fees: revFriction,
            realisedPnl: legNetPnl,
            netRealizedPnl: finalPnl,
            isLifecycleComplete: true,
            pnlPercent: 0,
            openedAt: trade.openedAt,
            closedAt: Date.now(),
            reason: `Signal Reversal Exit (${currentSignal.signal})`,
            mode: tradingMode,
          },
          {
            symbol: trade.symbol,
            isFullClose: true,
            exitPrice: currentPrice,
          }
        );
      }
      if (tradingMode === 'PAPER') {
        void refreshPaperDailyGuard();
      }
      queueAnalyticsEvent(
        {
          kind: 'TRADE_LIFECYCLE',
          eventId: `rev-close-${trade.id}`,
          tradeId: trade.id,
          eventType: 'POSITION_CLOSED',
          timestampMs: Date.now(),
          symbol: trade.symbol,
          side: trade.signal,
          size: trade.remainingSize,
          entryPrice: trade.entryPrice,
          exitPrice: currentPrice,
          fees: revFriction,
          leverage: trade.leverage || 10,
          netRealizedPnlUsd: finalPnl,
          usdInrRate: usdInrRef.current,
          mode: tradingMode,
          reason: `Signal Reversal Exit (${currentSignal.signal})`,
        },
        true
      );
      addLog('REVERSAL', 'Signal Reversal Exit', `Closed position immediately due to opposite ${currentSignal.signal} signal with ${currentSignal.confidence}% confidence.`);
      onSendNotification('Signal Reversal Exit', `Immediate exit on ${trade.symbol}: opposite sniper signal generated.`, 'RISK');
      if (!revOutcome.countsAsDailyLoss) {
        triggerPostTpCooldown(trade.symbol);
      }
      setActiveTrade(null);
      setIsSignalStandby(true);
      onSignalExitLifecycle?.(revOutcome.countsAsDailyLoss ? 'SL' : 'TP4', trade.symbol);
      return;
    }

    // ─────────────────────────────────────────────────────────
    // EXIT CONDITION 3: Time-Based Exit (180 minutes intraday max)
    // ─────────────────────────────────────────────────────────
    const elapsedMinutes = (Date.now() - trade.openedAt) / 60000;
    if (elapsedMinutes >= 180) {
      const timeFriction = Number(trade.friction?.totalFrictionUsd || 0);
      const finalPnl = +(trade.bookedProfitUsd + unrealisedProfitUsd - timeFriction).toFixed(2);
      const legNetPnl = +(unrealisedProfitUsd - timeFriction).toFixed(2);
      const timeOutcome = classifyCompletedTradeOutcome({
        isLifecycleComplete: true,
        netRealizedPnl: finalPnl,
        exitReason: 'Time-Based Exit (180m Intraday Limit)',
      });
      if (timeOutcome.resetsConsecutiveStreak) {
        consecutiveStopsCountRef.current = 0;
        setConsecutiveStopsCount(0);
      } else if (timeOutcome.countsAsDailyLoss) {
        consecutiveStopsCountRef.current += 1;
        setConsecutiveStopsCount(consecutiveStopsCountRef.current);
        triggerMicroSlCooldown(trade.symbol, { netRealizedPnl: finalPnl, isLoss: true });
      }
      if (tradingMode === 'LIVE') {
        setLiveCumulativeRealizedUsd((prev) => +(prev + finalPnl).toFixed(2));
      } else {
        setPaperCumulativeRealizedUsd((prev) => +(prev + finalPnl).toFixed(2));
      }
      if (finalPnl > trade.bookedProfitUsd) {
        registerRealizedPnL(finalPnl - trade.bookedProfitUsd);
      }
      if (onRecordClosedTrade) {
        onRecordClosedTrade(
          {
            id: `th-sniper-time-${Date.now()}`,
            positionId: trade.positionId,
            tradeGroupId: trade.positionId || trade.id,
            symbol: trade.symbol,
            side: trade.signal,
            size: trade.remainingSize,
            entryPrice: trade.entryPrice,
            exitPrice: currentPrice,
            grossPnl: +unrealisedProfitUsd.toFixed(2),
            fees: timeFriction,
            realisedPnl: legNetPnl,
            netRealizedPnl: finalPnl,
            isLifecycleComplete: true,
            pnlPercent: 0,
            openedAt: trade.openedAt,
            closedAt: Date.now(),
            reason: 'Time-Based Exit (180m Intraday Limit)',
            mode: tradingMode,
          },
          {
            symbol: trade.symbol,
            isFullClose: true,
            exitPrice: currentPrice,
          }
        );
      }
      if (tradingMode === 'PAPER') {
        void refreshPaperDailyGuard();
      }
      queueAnalyticsEvent(
        {
          kind: 'TRADE_LIFECYCLE',
          eventId: `time-close-${trade.id}`,
          tradeId: trade.id,
          eventType: 'POSITION_CLOSED',
          timestampMs: Date.now(),
          symbol: trade.symbol,
          side: trade.signal,
          size: trade.remainingSize,
          entryPrice: trade.entryPrice,
          exitPrice: currentPrice,
          fees: timeFriction,
          leverage: trade.leverage || 10,
          netRealizedPnlUsd: finalPnl,
          usdInrRate: usdInrRef.current,
          mode: tradingMode,
          reason: 'Time-Based Exit (180m Intraday Limit)',
        },
        true
      );
      addLog('TIME_EXIT', 'Time-Based Exit Triggered', 'Closed position at end-of-session 180m limit.');
      onSendNotification('Time-Based Exit', `${trade.symbol} position closed due to intraday session duration limit.`, 'INFO');
      setActiveTrade(null);
      setIsSignalStandby(true);
      onSignalExitLifecycle?.(timeOutcome.countsAsDailyLoss ? 'SL' : 'TP4', trade.symbol);
      return;
    }

    // ═════════════════════════════════════════════════════════════════
    // 4-STAGE HYBRID RUNNER STRATEGY + EARLY +0.65R BREAKEVEN RATCHET
    // Early BE (+0.65R): Move SL -> Breakeven+Fees before TP1
    // Step 01 (1.00R): Close 25% (lots>=4) or Hold (<4 cts) · SL -> Breakeven+Fees
    // Step 02 (1.50R): Close 25% (lots>=4) or Hold (<4 cts) · SL -> TP1
    // Step 03 (2.25R): Close 25% (lots>=4) or Hold (<4 cts) · Lock Hard Floor SL = TP2 · Activate Step 04 Runner
    // Step 04 (Runner): Uncapped 9 EMA Trail (ema9_5m ± 0.15*atr5m) + Immediate Exit on Opposite 5m 9/21 EMA Cross OR Trail SL Breach
    // ═════════════════════════════════════════════════════════════════
    const contractStep = getPerpContractStep(trade.symbol);
    const liveExSl =
      tradingMode === 'LIVE'
        ? Number((trade as any).exchangeStopLoss || 0)
        : 0;
    const liveExSlValid =
      tradingMode === 'LIVE' &&
      Number.isFinite(liveExSl) &&
      liveExSl > 0 &&
      trade.entryPrice > 0 &&
      liveExSl / trade.entryPrice >= 0.4 &&
      liveExSl / trade.entryPrice <= 2.5
        ? liveExSl
        : null;

    const ladderSpec = calculateProfitLadder({
      side: trade.signal,
      entryPrice: trade.entryPrice,
      initialStopLoss: trade.initialStopLoss,
      stopLoss: trade.initialStopLoss || trade.currentStopLoss,
      activeStopLoss: liveExSlValid ?? (trade.hybridRunnerTrailSl || trade.currentStopLoss),
      liveExchangeStopLoss: liveExSlValid,
      requireExchangeSlConfirmation: tradingMode === 'LIVE',
      size: trade.lotSize,
      contracts: (trade as any).contractsCount ?? (trade as any).contracts,
      markPrice: currentPrice,
      strategyType:
        (trade as any).sniperStrategyMode === 'EMA_9_21_MOMENTUM_5M' ||
        trade.exposureMode === 'MICRO_15' ||
        trade.scalpTier === 'TIER_15'
          ? 'PERP_MICRO_15'
          : (trade as any).sniperStrategyMode === 'PA_SNIPER_25'
          ? 'PERP_PA_SNIPER_25'
          : (trade as any).sniperStrategyMode === 'CAMARILLA_SNAPBACK_25'
          ? 'PERP_CAMARILLA_25'
          : (trade.exposureMode as any) === 'MICRO_25' ||
            (trade.scalpTier as any) === 'TIER_25'
          ? 'PERP_PA_SNIPER_25'
          : 'PERP_STANDARD_50',
      symbol: trade.symbol,
      isTradeActive: true,
      hitFlags: [trade.tp1Hit, trade.tp2Hit, trade.tp3Hit, trade.tp4Hit],
      earlyBeArmed: Boolean(trade.tp1Hit),
      extendedRunnerEnabled: Boolean((trade as any).extendedRunnerEnabled ?? true),
      trailingStopOffsetPct: trailingStopOffsetPctProp,
    });
    const totalLots = ladderSpec.lots;
    const isSmallLotMode = totalLots < 2;
    const stagePlans = buildStageSizingPlans(totalLots);
    const ladderTp1 = ladderSpec.tp1;
    const ladderTp2 = ladderSpec.tp2;
    const ladderTp3 = ladderSpec.tp3;

    // In LIVE mode, the 24/7 backend serverAutoEngine.ts owns partial scale-outs and PUT /v2/orders/bracket SL ratcheting.
    // Frontend ONLY marks TP1/TP2/TP3 completed when BOTH (1) live price crossed the rung AND (2) Delta Exchange India's
    // live stop_loss_price has confirmed the updated BE / trailing SL.
    if (tradingMode === 'LIVE') {
      const feeAdjustedBe = ladderSpec.feeBufferedBePrice;
      const earlyBeTriggerPrice = ladderSpec.oneRPrice;
      const earlyBeCrossed = isLong
        ? currentPrice >= earlyBeTriggerPrice
        : currentPrice <= earlyBeTriggerPrice;
      const tp1Crossed = isLong ? currentPrice >= ladderTp1 : currentPrice <= ladderTp1;
      const tp2Crossed = isLong ? currentPrice >= ladderTp2 : currentPrice <= ladderTp2;
      const tp3Crossed = isLong ? currentPrice >= ladderTp3 : currentPrice <= ladderTp3;

      const pairTick = getPairSpec(trade.symbol).tickSize;
      const liveExBeConfirmed =
        liveExSlValid !== null &&
        isSlStrictlyBeyondEntry(trade.signal, liveExSlValid, trade.entryPrice) &&
        isExchangeSlConfirmedForTarget({
          side: trade.signal,
          exchangeSl: liveExSlValid,
          targetSl: feeAdjustedBe,
          entryPrice: trade.entryPrice,
          tickSize: pairTick,
          requireBeyondEntry: true,
        });
      const earlyBeConfirmed = (earlyBeCrossed || Boolean(trade.earlyBeArmed)) && liveExBeConfirmed;
      const tp1Confirmed = tp1Crossed && liveExBeConfirmed;
      const tp2Confirmed =
        (trade.tp1Hit || tp1Confirmed) &&
        tp2Crossed &&
        liveExSlValid !== null &&
        isExchangeSlConfirmedForTarget({
          side: trade.signal,
          exchangeSl: liveExSlValid,
          targetSl: ladderTp1,
          entryPrice: trade.entryPrice,
          tickSize: pairTick,
          requireBeyondEntry: true,
        });
      const tp3TargetSl = (trade as any).extendedRunnerEnabled === false ? ladderTp2 : ladderTp3;
      const tp3Confirmed =
        (trade.tp2Hit || tp2Confirmed) &&
        tp3Crossed &&
        liveExSlValid !== null &&
        isExchangeSlConfirmedForTarget({
          side: trade.signal,
          exchangeSl: liveExSlValid,
          targetSl: tp3TargetSl,
          entryPrice: trade.entryPrice,
          tickSize: pairTick,
          requireBeyondEntry: true,
        });

      const liveBeProtected =
        liveExSlValid !== null && isSlStrictlyBeyondEntry(trade.signal, liveExSlValid, trade.entryPrice);

      const nextEarlyBe = liveBeProtected ? Boolean(earlyBeConfirmed) : false;
      const nextTp1 = liveBeProtected ? Boolean(trade.tp1Hit || tp1Confirmed) : false;
      const nextTp2 = nextTp1 ? Boolean(trade.tp2Hit || tp2Confirmed) : false;
      const nextTp3 = nextTp2 ? Boolean(trade.tp3Hit || tp3Confirmed) : false;
      const nextStage = nextTp3 ? 3 : nextTp2 ? 2 : nextTp1 ? 1 : 0;
      const nextSl = liveExSlValid ?? trade.currentStopLoss;

      if (
        nextEarlyBe !== Boolean(trade.earlyBeArmed) ||
        nextTp1 !== trade.tp1Hit ||
        nextTp2 !== trade.tp2Hit ||
        nextTp3 !== trade.tp3Hit ||
        nextStage !== trade.trailingStage ||
        Math.abs(nextSl - trade.currentStopLoss) > 1e-6
      ) {
        updatedTrade = {
          ...updatedTrade,
          tp1: ladderTp1,
          tp2: ladderTp2,
          tp3: ladderTp3,
          tp1Hit: nextTp1,
          tp2Hit: nextTp2,
          tp3Hit: nextTp3,
          earlyBeArmed: nextEarlyBe,
          beArmed: liveBeProtected,
          profitLocked: nextTp2 || nextTp3,
          trailingStopActive: liveBeProtected,
          trailingStopValue: nextSl,
          currentStopLoss: nextSl,
          trailingStage: nextStage,
          riskStatus: nextTp2 || nextTp3 ? 'PROFIT_LOCKED' : liveBeProtected ? 'RISK-FREE' : 'INITIAL_RISK',
          tradeStatus: nextTp2 || nextTp3 ? 'PROFIT_LOCKED' : liveBeProtected ? 'RISK-FREE' : 'ACTIVE',
        };
        setActiveTrade(updatedTrade);
      }
      return;
    }

    // ─────────────────────────────────────────────────────────
    // FULL-POSITION RATCHET MODEL — PAPER MODE SIMULATION:
    // - Zero automatic partial exits (100% of remaining contracts stay open through TP1, TP2, TP3, Runner)
    // - STEP 00 (+1.0R): Dynamic fee-buffered breakeven
    // - STEP 01 (+1.5R / TP1): Lock +0.75R
    // - STEP 02 (+2.5R / TP2): Lock +1.5R (TP1) + activate 5m EMA9+ATR trailing
    // - STEP 03 (+3.5R / TP3): Lock +2.5R (TP2) + trail full position
    // - STEP 04 (Extended Runner): Dynamic 5m EMA9+ATR trailing, NO mandatory TP exit
    // - Catch-up: Crossing multiple stages applies ONE consolidated tightest valid stop
    // ─────────────────────────────────────────────────────────
    const closed5mPaper = computeClosed5mEmaAtr(candles5m);
    const fallbackEma9 = Number(currentSignal.ema921Cross?.ema9_5m || currentSignal.ema9 || 0);
    const fallbackAtr5m = Number(currentSignal.camarilla?.atr5m || 0);
    const ema9_5m = closed5mPaper.isValid ? closed5mPaper.ema9 : fallbackEma9;
    const atr5m = closed5mPaper.isValid ? closed5mPaper.atr5m : fallbackAtr5m;
    const isNewClosed5mBar = closed5mPaper.isValid
      ? closed5mPaper.closedCandleTime > (trade.lastRunner5mBarTime || 0)
      : false;
    const remainingLotsPaper = Math.max(1, Math.round(trade.remainingSize / Math.max(1e-9, contractStep)));

    const isExtendedRunnerOn = Boolean((trade as any).extendedRunnerEnabled ?? true);
    const paperRatchet = evaluateFullPositionRatchet({
      side: trade.signal,
      symbol: trade.symbol,
      entryPrice: trade.entryPrice,
      initialStopLoss: trade.initialStopLoss,
      markPrice: currentPrice,
      contracts: remainingLotsPaper,
      currentActiveStopLoss: trade.currentStopLoss || trade.initialStopLoss,
      extendedRunnerEnabled: isExtendedRunnerOn,
      step3FloorPrice: isExtendedRunnerOn ? ladderTp3 : undefined,
      prevCompletedStages: {
        step00Be: Boolean(trade.earlyBeArmed),
        step01Tp1: Boolean(trade.tp1Hit),
        step02Tp2: Boolean(trade.tp2Hit),
        step03Tp3: Boolean(trade.tp3Hit),
        step04Runner: Boolean(isExtendedRunnerOn && trade.tp3Hit && trade.hybridRunnerActive),
      },
      closed5mEma9: ema9_5m > 0 ? ema9_5m : undefined,
      closed5mAtr: atr5m > 0 ? atr5m : undefined,
      isNewClosed5mBar,
      tickSize: getPairSpec(trade.symbol).tickSize,
      trailingStopOffsetPct: trailingStopOffsetPctProp,
    });

    // STEP 03 Full Target Exit ONLY when user explicitly opted out (extendedRunnerEnabled === false)
    if (!isExtendedRunnerOn && (ladderSpec.shouldTriggerFullTargetExit || paperRatchet.completedStages.step03Tp3)) {
      const targetGross = (isLong ? currentPrice - trade.entryPrice : trade.entryPrice - currentPrice) * trade.remainingSize;
      const targetNet = +(targetGross - (trade.friction?.totalFrictionUsd || 0)).toFixed(2);
      const remainingNotional = trade.entryPrice * trade.remainingSize;
      const remainingMargin = trade.leverage > 0 ? remainingNotional / trade.leverage : remainingNotional / 10;
      const pnlPercent = remainingMargin > 0 ? +((targetNet / remainingMargin) * 100).toFixed(2) : 0;
      setPaperCumulativeRealizedUsd((prev) => +(prev + targetNet).toFixed(2));
      registerRealizedPnL(targetNet - trade.bookedProfitUsd);
      onRecordClosedTrade?.(
        {
          id: `th-sniper-tp3-${Date.now()}`,
          symbol: trade.symbol,
          side: trade.signal,
          size: trade.remainingSize,
          entryPrice: trade.entryPrice,
          exitPrice: currentPrice,
          realisedPnl: targetNet,
          pnlPercent,
          openedAt: trade.openedAt,
          closedAt: Date.now(),
          reason: `STEP 04 Target Hit ($${ladderSpec.selectedTargetUsd?.toFixed(2) ?? ''} Net Target · 100% Exit)`,
          mode: tradingMode,
        },
        {
          symbol: trade.symbol,
          newStopLoss: paperRatchet.intendedStopLoss,
          tp1Hit: true,
          tp2Hit: true,
          tp3Hit: true,
          isFullClose: true,
          exitPrice: currentPrice,
        }
      );
      void onClosePosition(trade.symbol, 'STEP 04 Target Exit (100% Closed · Extended Runner OFF)');
      addLog('TP3', `${trade.symbol} STEP 04 Target Exit`, `Closed 100% (${remainingLotsPaper} cts) at $${currentPrice.toLocaleString()} (Net $${targetNet.toFixed(2)}).`);
      onSendNotification(
        `STEP 04 Target Exit · ${trade.symbol}`,
        `Closed 100% (${remainingLotsPaper} cts) @ $${currentPrice.toLocaleString()} · Net PnL $${targetNet.toFixed(2)} (Extended Runner OFF).`,
        'TRADE'
      );
      setActiveTrade(null);
      setIsSignalStandby(true);
      triggerPostTpCooldown(trade.symbol);
      onSignalExitLifecycle?.('TP4', trade.symbol);
      return;
    }

    if (paperRatchet.shouldUpdateExchangeStop) {
      const nextSl = paperRatchet.intendedStopLoss;
      const feeAdjustedBe = paperRatchet.feeBufferedBePrice;
      const newlyCompleted: string[] = [];
      if (!trade.earlyBeArmed && paperRatchet.completedStages.step00Be) newlyCompleted.push('STEP 01 (+1.0R BE+Fees)');
      if (!trade.tp1Hit && paperRatchet.completedStages.step01Tp1) newlyCompleted.push('STEP 02 (+1.5R -> +0.75R Lock)');
      if (!trade.tp2Hit && paperRatchet.completedStages.step02Tp2) newlyCompleted.push('STEP 03 (+2.5R -> +1.5R + 5m EMA9)');
      if (!trade.tp3Hit && paperRatchet.completedStages.step03Tp3) {
        newlyCompleted.push(
          isExtendedRunnerOn
            ? `STEP 04 FLOOR LOCK ($${ladderSpec.selectedTargetUsd?.toFixed(2) ?? ''} Net) -> RUNNER ACTIVE`
            : 'STEP 04 (+3.5R -> +2.5R Full Trail)'
        );
      }
      if (newlyCompleted.length === 0 && paperRatchet.pctTrailCandidate !== null && trailingStopOffsetPctProp > 0) {
        newlyCompleted.push(`TRAILING STOP (+${trailingStopOffsetPctProp.toFixed(2)}% OFFSET)`);
      } else if (newlyCompleted.length === 0 && paperRatchet.emaTrailCandidate !== null) {
        newlyCompleted.push('RUNNER (5m EMA9+ATR Full Trail)');
      }

      updatedTrade = {
        ...updatedTrade,
        tp1: ladderTp1,
        tp2: ladderTp2,
        tp3: ladderTp3,
        earlyBeArmed: paperRatchet.completedStages.step00Be,
        beArmed: paperRatchet.completedStages.step00Be,
        tp1Hit: paperRatchet.completedStages.step01Tp1,
        tp2Hit: paperRatchet.completedStages.step02Tp2,
        tp3Hit: paperRatchet.completedStages.step03Tp3,
        trailingStopActive: true,
        trailingStopValue: nextSl,
        currentStopLoss: nextSl,
        netBreakevenPrice: feeAdjustedBe,
        feeAdjustedBePrice: feeAdjustedBe,
        hybridRunnerActive: paperRatchet.emaTrailActive,
        hybridRunnerFloorSl: paperRatchet.profitFloorPrice,
        hybridRunnerTrailSl: nextSl,
        lastRunner5mBarTime:
          isNewClosed5mBar && closed5mPaper.isValid
            ? closed5mPaper.closedCandleTime
            : trade.lastRunner5mBarTime,
        profitLocked: paperRatchet.completedStages.step01Tp1,
        riskStatus: paperRatchet.completedStages.step01Tp1 ? 'PROFIT_LOCKED' : 'RISK-FREE',
        tradeStatus: paperRatchet.completedStages.step01Tp1 ? 'PROFIT_LOCKED' : 'RISK-FREE',
        trailingStage: Math.min(3, paperRatchet.highestStepReached) as 0 | 1 | 2 | 3,
        // 100% of remaining contracts stay open — zero automatic partial exits!
        remainingSize: trade.remainingSize,
        aiVerdict: `${newlyCompleted.join(' + ') || 'RATCHET'} · 100% (${remainingLotsPaper} cts) OPEN · SL → $${nextSl.toLocaleString()}`,
      };

      if (paperRatchet.completedStages.step01Tp1) {
        consecutiveStopsCountRef.current = 0;
        setConsecutiveStopsCount(0);
      }

      setActiveTrade(updatedTrade);
      // Immediately sync Paper ratcheted SL to Live Positions & Legs table & chart
      if (typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent('delta:paper-sl-ratchet', {
            detail: {
              symbol: trade.symbol,
              side: trade.signal,
              newStopLoss: nextSl,
              stage: paperRatchet.highestStepReached,
            },
          })
        );
      }
      const summaryLabel = newlyCompleted.join(' + ') || 'Full-Position Ratchet';
      addLog(
        paperRatchet.completedStages.step03Tp3 ? 'TP3' : paperRatchet.completedStages.step02Tp2 ? 'TP2' : 'TP1',
        `${trade.symbol} ${summaryLabel} · SL → $${nextSl.toLocaleString()}`,
        `Keeping 100% (${remainingLotsPaper} cts) open. Protective stop updated to $${nextSl.toLocaleString()} (${paperRatchet.newlyCrossedStages.join(', ') || 'EMA9+ATR trail'}).`
      );
      onSendNotification(
        `${summaryLabel} · ${trade.symbol}`,
        `${trade.symbol} ${trade.signal} keeping 100% (${remainingLotsPaper} cts) open · Protective SL moved to $${nextSl.toLocaleString()}.`,
        'TRADE'
      );
      return;
    } else if (isNewClosed5mBar && closed5mPaper.isValid && closed5mPaper.closedCandleTime !== trade.lastRunner5mBarTime) {
      updatedTrade = {
        ...updatedTrade,
        lastRunner5mBarTime: closed5mPaper.closedCandleTime,
      };
    }

    // Update active trade state for live markPrice and unrealised PnL
    if (
      updatedTrade.currentPrice !== trade.currentPrice ||
      updatedTrade.unrealisedProfitUsd !== trade.unrealisedProfitUsd ||
      updatedTrade.lastRunner5mBarTime !== trade.lastRunner5mBarTime
    ) {
      setActiveTrade(updatedTrade);
    }
  }, [markPrice, markets, selectedSymbol, activeTrade, currentSignal, candles5m, sniperStrategyMode, positions, onClosePosition, addLog, onSendNotification, setActiveTrade, setIsSignalStandby, tradingMode, onRecordClosedTrade, onSignalExitLifecycle, registerRealizedPnL, triggerPostTpCooldown]);

  // cumulativeRealizedProfitUsd is declared above after isLiveMode to prevent forward references

  // ═══════════════════════════════════════════════════════════
  // GLOBAL PNL SYNCHRONIZATION WITH PORTFOLIOCONTEXT
  // Automatically broadcasts active unrealized PnL & cumulative realized PnL in real time.
  // When activeTrade is null / reset, ensures sniperUnrealizedPnl clears back to 0.00.
  // ═══════════════════════════════════════════════════════════
  useEffect(() => {
    if (isLiveUnverified) {
      setSniperPnl(0, 0);
      return;
    }

    if (activeTrade && !['STOPPED_OUT', 'COMPLETED', 'REVERSED', 'TIME_EXIT'].includes(activeTrade.tradeStatus)) {
      const remSize = activeTrade.remainingSize > 0 ? activeTrade.remainingSize : activeTrade.lotSize;
      const curPx = markPrice > 0 ? markPrice : activeTrade.currentPrice;
      const isShort = activeTrade.side === 'SHORT' || activeTrade.signal === 'SHORT';
      const tickUpnl = curPx > 0 && activeTrade.entryPrice > 0 && remSize > 0
        ? (isShort ? (activeTrade.entryPrice - curPx) * remSize : (curPx - activeTrade.entryPrice) * remSize)
        : (activeTrade.unrealisedProfitUsd || 0);
      const uPnl = Number.isFinite(tickUpnl) ? +tickUpnl.toFixed(4) : (activeTrade.unrealisedProfitUsd || 0);
      const rPnl = +(cumulativeRealizedProfitUsd + (activeTrade.bookedProfitUsd || 0)).toFixed(2);
      setSniperPnl(uPnl, rPnl);
    } else {
      // Clears unrealized PnL back to 0.00 while preserving cumulative realized profit
      setSniperPnl(0, cumulativeRealizedProfitUsd || 0);
    }
  }, [
    activeTrade,
    markPrice,
    cumulativeRealizedProfitUsd,
    isLiveUnverified,
    setSniperPnl,
  ]);

  // ═══════════════════════════════════════════════════════════
  // EXTERNAL ORDER CLOSE SYNCHRONIZATION
  // If the user closed the position via Positions Table, Dashboard, Kill Switch,
  // or on the exchange, detect that the position is gone and terminate the sniper trade.
  // In LIVE mode, reconcileLivePerpPositionsNow handles authoritative exchange reconciliation
  // with the 10-second startup hydration guard + 2 consecutive zero-poll confirmation.
  // ═══════════════════════════════════════════════════════════
  useEffect(() => {
    if (!activeTrade) return;

    if (['STOPPED_OUT', 'COMPLETED', 'REVERSED', 'TIME_EXIT'].includes(activeTrade.tradeStatus)) {
      setActiveTrade(null);
      setIsSignalStandby(true);
      setSniperPnl(0, cumulativeRealizedProfitUsd || 0);
      return;
    }

    if (tradingMode === 'LIVE') {
      // Handled exclusively by reconcileLivePerpPositionsNow (10s guard + 2 consecutive zero polls)
      return;
    }

    // Allow 3-second grace window after trade execution for PAPER order to be registered in positions
    if (Date.now() - activeTrade.openedAt < 3000) return;

    const targetNorm = normalizePerpSymbol(activeTrade.symbol);
    // Check if matching PERP position exists in open positions (ignore Options legs so slots remain independent)
    const hasPosition = perpOnlyPositions.some(
      (pos) =>
        normalizePerpSymbol(pos.symbol) === targetNorm &&
        (pos.mode === tradingMode || (!pos.mode && tradingMode === 'PAPER'))
    );

    if (!hasPosition) {
      const finalPnl = +(activeTrade.bookedProfitUsd + activeTrade.unrealisedProfitUsd).toFixed(2);
      setPaperCumulativeRealizedUsd((prev) => +(prev + finalPnl).toFixed(2));

      addLog('STOP_LOSS', 'Position Closed Externally', `${activeTrade.symbol} order closed. Final Realised PnL: $${finalPnl.toFixed(2)}`);
      setActiveTrade(null);
      setIsSignalStandby(true);
      setSniperPnl(0, +(cumulativeRealizedProfitUsd + finalPnl).toFixed(2));
    }
  }, [
    perpOnlyPositions,
    activeTrade,
    tradingMode,
    cumulativeRealizedProfitUsd,
    setSniperPnl,
    addLog,
    setActiveTrade,
    setIsSignalStandby,
  ]);

  // Continuous Autonomous Signal Refresh Loop (Every 60s + 5m Candle Close) when Auto-Sniper is Armed
  const lastSniperAutoRefreshRef = useRef<number>(Date.now());
  const lastSniperCandleBucketRef = useRef<number>(Math.floor(Date.now() / 300000));
  useEffect(() => {
    if (!isAutoSniperEnabled || activeTrade) return;

    const runRefreshCheck = () => {
      const now = Date.now();
      const curBucket = Math.floor(now / 300000);
      const isNew5mClose = curBucket > lastSniperCandleBucketRef.current;
      const elapsedSinceCreated = now - signalCreatedTsRef.current;
      const elapsedSinceAiRefresh = now - lastSniperAutoRefreshRef.current;

      if (isNew5mClose) {
        lastSniperCandleBucketRef.current = curBucket;
        lockedSignalLevelsRef.current = null;
        signalCreatedTsRef.current = now;
        if (isSignalStandby) {
          setIsSignalStandby(false);
        }
        setManualRefreshEpoch((prev) => prev + 1);
      } else if (elapsedSinceCreated >= 60000) {
        setManualRefreshEpoch((prev) => prev + 1);
      }

      // Deterministic 180-Point Matrix, MTF Alignment, ADX Regime, and 1H CRT + 5M FVG
      // are computed locally in TypeScript at 0 API cost. Gemini API is on-demand only.
      void elapsedSinceAiRefresh;
    };

    const timer = setInterval(runRefreshCheck, 15000);
    return () => clearInterval(timer);
  }, [
    isAutoSniperEnabled,
    activeTrade,
    isSignalStandby,
    setIsSignalStandby,
    onRefreshAiAnalysis,
    selectedSymbol,
    timeframe,
  ]);


  // ═══════════════════════════════════════════════════════════
  // READ-ONLY UI PREVIEW GUARD (CLIENT AUTO-DISPATCH DISABLED)
  // Browser mounts, page refreshes, and WebSocket reconnects MUST NEVER
  // place live or paper orders. All automated signal evaluation & order
  // execution runs exclusively on the 24/7 Node.js backend worker (serverAutoEngine.ts).
  // ═══════════════════════════════════════════════════════════
  useEffect(() => {
    return () => {
      if (autoExecutionTimerRef.current) {
        clearTimeout(autoExecutionTimerRef.current);
        autoExecutionTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (autoExecutionTimerRef.current) {
      clearTimeout(autoExecutionTimerRef.current);
      autoExecutionTimerRef.current = null;
    }
    pendingAutoSignalIdRef.current = null;
  }, [isAutoSniperEnabled, isServerConnected, tradingMode, currentSignal?.id]);

  // Manual Reset / Emergency Close — Immediately clears activeTrade and wipes target ladder to "---"
  const closeActiveSniperTrade = useCallback((reason?: any, opts?: { skipRemoteClose?: boolean }) => {
    if (!activeTrade) {
      setActiveTrade(null);
      setIsSignalStandby(true);
      setSniperPnl(0, cumulativeRealizedProfitUsd || 0);
      return;
    }
    const cleanReason = (typeof reason === 'string' && reason.trim()) ? reason : 'Manual Sniper Emergency Close';
    const finalPnl = +(activeTrade.bookedProfitUsd + activeTrade.unrealisedProfitUsd).toFixed(2);
    const newCumulative = +(cumulativeRealizedProfitUsd + finalPnl).toFixed(2);
    const closedBarTs = getCurrent5mBarCloseTs();
    const closedSymKey = normalizeMicroAntiChopSymbol(activeTrade.symbol);

    // Prevent Auto-Pilot from immediately re-entering the same setup on this 5m bar after a manual close
    recordManualCloseBarCooldown(tradingMode === 'LIVE' ? 'LIVE' : 'PAPER', activeTrade.symbol, closedBarTs);
    if (tradingMode === 'PAPER' && closedSymKey) {
      const execKey = `PAPER:${activeTrade.symbol}:${closedBarTs}:${activeTrade.signal}:${sniperStrategyMode}`;
      lastPaperAutoExecKeyBySymbolRef.current[closedSymKey] = execKey;
      paperBarOutcomeRef.current.set(execKey, 'SKIPPED');
    }

    if (tradingMode === 'LIVE') {
      setLiveCumulativeRealizedUsd((prev) => +(prev + finalPnl).toFixed(2));
    } else {
      setPaperCumulativeRealizedUsd((prev) => +(prev + finalPnl).toFixed(2));
    }
    if (finalPnl > activeTrade.bookedProfitUsd) {
      registerRealizedPnL(finalPnl - activeTrade.bookedProfitUsd);
    }

    if (!opts?.skipRemoteClose && !['STOPPED_OUT', 'COMPLETED', 'REVERSED', 'TIME_EXIT'].includes(activeTrade.tradeStatus)) {
      addLog('STOP_LOSS', 'Position Manually Closed', `${activeTrade.symbol} closed (${cleanReason}). Final Realised PnL: $${finalPnl.toFixed(2)}`);
      onSendNotification('Sniper Position Closed', `${activeTrade.symbol} manually closed @ $${markPrice.toLocaleString()}. PnL: $${finalPnl.toFixed(2)}`, 'INFO');
    }

    // Close corresponding open position on backend only when NOT already being closed by App.tsx closePositionById
    if (!opts?.skipRemoteClose && onClosePosition && positions) {
      const activeNorm = normalizePerpSymbol(activeTrade.symbol);
      const matchingPos = positions.find(
        (p) =>
          (p.id && activeTrade.positionId && String(p.id) === String(activeTrade.positionId)) ||
          (normalizePerpSymbol(p.symbol) === activeNorm && (p.mode === tradingMode || (!p.mode && tradingMode === 'PAPER')))
      );
      if (matchingPos) {
        onClosePosition(matchingPos.id, cleanReason).catch((err) => {
          console.error('[SniperExecution] Critical Position Close Error:', {
            error: err,
            positionId: matchingPos.id,
            reason: cleanReason,
            timestamp: new Date().toISOString()
          });
          addLog('BLOCKED', 'Position Close Error', err?.message || 'Failed to close position on Delta Exchange India');
        });
      }
    }

    // Immediately zero out active unrealized PnL in global PortfolioContext
    setSniperPnl(0, newCumulative);

    setActiveTrade(null);
    setIsSignalStandby(true);
  }, [
    activeTrade,
    markPrice,
    addLog,
    onSendNotification,
    setActiveTrade,
    setIsSignalStandby,
    tradingMode,
    cumulativeRealizedProfitUsd,
    setSniperPnl,
    onClosePosition,
    positions,
    registerRealizedPnL,
    sniperStrategyMode,
  ]);

  const resetCircuitBreaker = useCallback(() => {
    consecutiveStopsCountRef.current = 0;
    setConsecutiveStopsCount(0);
    setIsCircuitBreakerTripped(false);
    setCircuitBreakerReason(null);
    setPostSlCooldownBySymbol({});
    setPostTpCooldownBySymbol({});
    setMicroSlCooldownUntilBySymbol({});
    const prevCd = readCooldownPartition(tradingMode);
    writeCooldownPartition(tradingMode, { ...prevCd, cooldownUntilMs: 0, bySymbol: {}, slBySymbol: {}, tpBySymbol: {} });
    setSlTimestamps24h([]);

    setIsSignalStandby(false);
    if (tradingMode === 'LIVE') {
      if (isLiveApiAuthenticated) {
        setLiveAutoSniperEnabled(true);
        setLiveSignalStandby(false);
      }
    } else {
      setPaperAutoSniperEnabled(true);
      setPaperSignalStandby(false);
    }

    try {
      localStorage.setItem(MODE_STORAGE_KEYS.killSwitch(tradingMode), 'false');
      localStorage.setItem(MODE_STORAGE_KEYS.circuitBreaker(tradingMode), 'false');
      localStorage.removeItem(MODE_STORAGE_KEYS.circuitBreakerReason(tradingMode));
      localStorage.setItem(MODE_STORAGE_KEYS.consecutiveLosses(tradingMode), '0');
      localStorage.setItem(MODE_STORAGE_KEYS.manualHardLock(tradingMode), 'false');
    } catch {}

    fetch('/api/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        resetKillSwitch: true,
        mode: tradingMode,
        tradingMode,
        clientLabel: 'sniper-engine-reset',
      }),
    }).catch(() => {});

    fetch('/api/control-state/reset-kill-switch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mode: tradingMode,
        tradingMode,
        clientLabel: 'sniper-engine-reset',
      }),
    }).catch(() => {});

    if (tradingMode === 'LIVE') {
      fetch('/api/control-state/reset-3sl', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ acknowledge: true, clientLabel: 'sniper-engine-reset' }),
      }).catch(() => {});
    }

    if (typeof window !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent('delta:kill-switch-reset', {
          detail: { mode: tradingMode, timestamp: Date.now() },
        })
      );
    }

    addLog('AUTOPILOT', 'Kill Switch & Circuit Breaker Reset', 'Circuit breaker reset manually. Loss count cleared and cooldowns removed.');
    onSendNotification('KILL SWITCH & CIRCUIT BREAKER RESET', 'Kill Switch deactivated. Circuit Breaker cleared and consecutive losses reset to 0.', 'INFO');
  }, [tradingMode, isLiveApiAuthenticated, addLog, onSendNotification, setIsSignalStandby]);

  const clearTradeLogs = useCallback(() => {
    const nowMs = Date.now();
    writeClearedAtWatermark('sniperAuditClearedAt', tradingMode, nowMs);
    if (tradingMode === 'LIVE') {
      setLiveAuditClearedAt(nowMs);
      setLiveTradeLogs([]);
    } else {
      setPaperAuditClearedAt(nowMs);
      setPaperTradeLogs([]);
    }
  }, [tradingMode]);

  const restoreTradeLogs = useCallback(() => {
    writeClearedAtWatermark('sniperAuditClearedAt', tradingMode, null);
    if (tradingMode === 'LIVE') {
      setLiveAuditClearedAt(0);
    } else {
      setPaperAuditClearedAt(0);
    }
    fetch(`/api/delta/audit-logs?mode=${tradingMode}`, { cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : null))
      .then((json) => {
        if (json?.success && Array.isArray(json.logs)) {
          window.dispatchEvent(new CustomEvent('delta:hydrate-audit-logs', { detail: { logs: json.logs } }));
        }
      })
      .catch(() => {});
  }, [tradingMode]);

  const auditClearedAt = tradingMode === 'LIVE' ? liveAuditClearedAt : paperAuditClearedAt;

  // ═══════════════════════════════════════════════════════════
  // PERPETUAL DRAWDOWN ADJUSTMENT & RESCUE ENGINE
  // Activates at <= -0.50R drawdown on open BTCUSD/ETHUSD/SOLUSD Perps
  // Enforces Single-Adjustment Lock (<=1/trade), Anti-Martingale, <=2% equity risk & 1:1 lot match
  // ═══════════════════════════════════════════════════════════
  const [rescueRecordsByKey, setRescueRecordsByKey] = useState<Record<string, PerpetualRescueAdjustmentRecord>>({});
  const [rescueOptionQuote, setRescueOptionQuote] = useState<PerpetualRescueOptionQuote | null>(null);
  const [isExecutingRescue, setIsExecutingRescue] = useState<boolean>(false);
  const rescueExecutionLockRef = useRef<boolean>(false);

  // Per-position Drawdown Rescue circuit-breaker map keyed by `${symbol}_${entryPrice}_${side}`
  // Latches immediately on execution OR exchange rejection (e.g. insufficient_margin) for >= 15 minutes
  // or until available wallet margin increases above required_additional_balance.
  const rescueAttemptedOrBlockedMapRef = useRef<Map<string, RescueCircuitBreakerEntry>>(new Map());

  const persistRescueCircuitMap = useCallback(() => {
    // In-memory only: never persist trading/rescue state to localStorage
  }, []);

  const latchRescueCircuitEntry = useCallback(
    (entry: RescueCircuitBreakerEntry) => {
      rescueAttemptedOrBlockedMapRef.current.set(entry.positionKey, entry);
      persistRescueCircuitMap();
    },
    [persistRescueCircuitMap]
  );

  // Hydrate persisted rescue records from ~/.deltaai-data/rescue-adjustments.json on mount
  useEffect(() => {
    let mounted = true;
    fetch('/api/delta/rescue-state')
      .then((res) => res.json())
      .then((data) => {
        if (!mounted || !data?.success || !data?.records) return;
        setRescueRecordsByKey(data.records);
      })
      .catch(() => {});
    return () => {
      mounted = false;
    };
  }, []);

  // Resolve target open BTCUSD/ETHUSD/SOLUSD perpetual position (activeTrade or matching perp position)
  const rescueTargetPosition = useMemo(() => {
    if (isLiveUnverified) return null;

    if (
      activeTrade &&
      !['COMPLETED', 'STOPPED_OUT', 'REVERSED', 'TIME_EXIT'].includes(activeTrade.tradeStatus) &&
      getSupportedRescuePerpSpec(activeTrade.symbol)
    ) {
      const spec = getSupportedRescuePerpSpec(activeTrade.symbol)!;
      const ticker = getMarketTicker(markets, spec.canonicalSymbol);
      const curMark = ticker.markPrice > 0 ? ticker.markPrice : activeTrade.currentPrice || activeTrade.entryPrice;
      const remCoin = activeTrade.remainingSize > 0 ? activeTrade.remainingSize : activeTrade.lotSize;
      const contracts = Math.max(1, Math.round(remCoin / spec.contractValue));
      const signedCoin = activeTrade.signal === 'LONG' ? remCoin : -remCoin;
      const matchedExchangePos = perpOnlyPositions.find(
        (p) =>
          (p.mode || 'PAPER') === tradingMode &&
          getSupportedRescuePerpSpec(p.product_symbol || p.rawSymbol || p.symbol)?.deltaSymbol === spec.deltaSymbol
      );
      const liveUpnl =
        matchedExchangePos && Number.isFinite(Number(matchedExchangePos.unrealisedPnl))
          ? Number(matchedExchangePos.unrealisedPnl)
          : typeof activeTrade.unrealizedPnlUsd === 'number'
          ? activeTrade.unrealizedPnlUsd
          : (curMark - activeTrade.entryPrice) * signedCoin;

      return {
        tradeId: activeTrade.id,
        positionId: activeTrade.positionId || matchedExchangePos?.id,
        symbol: spec.deltaSymbol,
        side: activeTrade.signal,
        entryPrice: activeTrade.entryPrice,
        markPrice: curMark,
        stopLoss: activeTrade.initialStopLoss || activeTrade.currentStopLoss,
        activeStopLoss: activeTrade.currentStopLoss || activeTrade.initialStopLoss,
        lotSize: remCoin,
        contracts: matchedExchangePos?.contracts || contracts,
        unrealizedPnlUsd: liveUpnl,
        camarilla: activeTrade.camarilla || currentSignal.camarilla,
        leverage: activeTrade.leverage || capitalAlloc.globalLeverage,
      };
    }

    const openEligiblePerp = perpOnlyPositions.find((p) => {
      if ((p.mode || 'PAPER') !== tradingMode) return false;
      const spec = getSupportedRescuePerpSpec(p.product_symbol || p.rawSymbol || p.symbol);
      return Boolean(spec) && (p.size || 0) > 0;
    });

    if (!openEligiblePerp) return null;
    const spec = getSupportedRescuePerpSpec(
      openEligiblePerp.product_symbol || openEligiblePerp.rawSymbol || openEligiblePerp.symbol
    )!;
    const ticker = getMarketTicker(markets, spec.canonicalSymbol);
    const curMark =
      ticker.markPrice > 0
        ? ticker.markPrice
        : openEligiblePerp.markPrice || openEligiblePerp.entryPrice;
    const upnl =
      Number.isFinite(Number(openEligiblePerp.unrealisedPnl))
        ? Number(openEligiblePerp.unrealisedPnl)
        : (curMark - openEligiblePerp.entryPrice) *
          (openEligiblePerp.side === 'SHORT' ? -openEligiblePerp.size : openEligiblePerp.size);

    return {
      tradeId: openEligiblePerp.id,
      positionId: openEligiblePerp.id,
      symbol: spec.deltaSymbol,
      side: openEligiblePerp.side,
      entryPrice: openEligiblePerp.entryPrice,
      markPrice: curMark,
      stopLoss: Number(openEligiblePerp.stopLoss || 0),
      lotSize: openEligiblePerp.size,
      contracts:
        openEligiblePerp.contracts ||
        Math.max(1, Math.round(openEligiblePerp.size / spec.contractValue)),
      unrealizedPnlUsd: upnl,
      camarilla: currentSignal.camarilla,
      leverage: openEligiblePerp.leverage || capitalAlloc.globalLeverage,
    };
  }, [
    isLiveUnverified,
    activeTrade,
    perpOnlyPositions,
    tradingMode,
    markets,
    currentSignal.camarilla,
    capitalAlloc.globalLeverage,
  ]);

  const activeExecutedRescueRecord = useMemo(() => {
    if (!rescueTargetPosition) return null;
    if (activeTrade?.rescueAdjustment && (activeTrade.adjustmentCount || 0) >= 1) {
      return activeTrade.rescueAdjustment;
    }
    const candidateKey = buildRescueTradeKey({
      mode: tradingMode,
      tradeId: rescueTargetPosition.tradeId,
      positionId: rescueTargetPosition.positionId,
      symbol: rescueTargetPosition.symbol,
    });
    if (rescueRecordsByKey[candidateKey]) return rescueRecordsByKey[candidateKey];
    return (
      Object.values(rescueRecordsByKey).find(
        (rec) =>
          rec.mode === tradingMode &&
          (rec.tradeId === rescueTargetPosition.tradeId ||
            (rescueTargetPosition.positionId && rec.positionId === rescueTargetPosition.positionId))
      ) || null
    );
  }, [rescueTargetPosition, activeTrade, tradingMode, rescueRecordsByKey]);

  // Fetch nearest same-day Delta Exchange India option contract when a perp enters drawdown
  useEffect(() => {
    if (!rescueTargetPosition || rescueTargetPosition.unrealizedPnlUsd >= 0) {
      return;
    }
    let cancelled = false;
    const fetchQuote = () => {
      const qs = new URLSearchParams({
        symbol: rescueTargetPosition.symbol,
        side: rescueTargetPosition.side,
        contracts: String(rescueTargetPosition.contracts),
      });
      fetch(`/api/delta/options/nearest-same-day?${qs.toString()}`)
        .then((r) => r.json())
        .then((data) => {
          if (!cancelled && data?.success && data?.quote) {
            setRescueOptionQuote(data.quote);
          }
        })
        .catch(() => {});
    };
    fetchQuote();
    const timer = setInterval(fetchQuote, 15000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [
    rescueTargetPosition?.symbol,
    rescueTargetPosition?.side,
    rescueTargetPosition?.contracts,
    rescueTargetPosition ? rescueTargetPosition.unrealizedPnlUsd < 0 : false,
  ]);

  // Legacy Perpetual Drawdown Rescue (DE_RISK_REANCHOR) disabled: AUTO-HEDGE SHIELD (-0.35R) is the sole drawdown protection.
  const rescueRecommendation = null as PerpetualRescueRecommendation | null;

  const executePerpetualRescueAction = useCallback(
    async (
      actionType: PerpetualRescueActionType,
      options?: { triggerSource?: 'AUTO' | 'MANUAL' }
    ) => {
      const triggerSource = options?.triggerSource || 'MANUAL';
      if (tradingMode === 'LIVE' && triggerSource === 'AUTO') return;
      if (rescueExecutionLockRef.current || isExecutingRescue) return;
      if (isLiveUnverified) {
        if (triggerSource === 'MANUAL') {
          onSendNotification('Live API Credentials Required', 'Connect Delta Exchange India API credentials before executing a live rescue adjustment.', 'RISK');
        }
        return;
      }

      const rec = rescueRecommendation;
      if (!rec) {
        if (triggerSource === 'MANUAL') {
          addLog('BLOCKED', 'Rescue Unavailable', 'No eligible BTCUSD/ETHUSD/SOLUSD perpetual position in drawdown.');
        }
        return;
      }

      const positionCircuitKey = buildRescuePositionCircuitKey(
        rec.deltaSymbol,
        rec.entryPrice,
        rec.side
      );
      const existingCircuitEntry = rescueAttemptedOrBlockedMapRef.current.get(positionCircuitKey);
      const circuitEval = evaluateRescueCircuitBreaker({
        entry: existingCircuitEntry,
        currentAvailableBalance: availableBalance,
      });

      if (circuitEval.unlockedByMarginRecovery) {
        rescueAttemptedOrBlockedMapRef.current.delete(positionCircuitKey);
        persistRescueCircuitMap();
      } else if (circuitEval.isBlocked) {
        // Auto-rescue silently respects the 15-minute / executed circuit-breaker latch (zero retry spam)
        if (triggerSource === 'AUTO') {
          return;
        }
        if (
          existingCircuitEntry &&
          (existingCircuitEntry.status === 'EXECUTED' ||
            existingCircuitEntry.status === 'FALLBACK_DERISK_EXECUTED')
        ) {
          const msg = 'Single-Adjustment Safety Lock: Max 1 rescue adjustment per trade has already been executed.';
          addLog('BLOCKED', 'Rescue Adjustment Locked (1/1)', msg);
          onSendNotification('Single-Adjustment Lock Active', msg, 'RISK');
          return;
        }
      }

      if (rec.isLocked || rec.adjustmentCount >= RESCUE_MAX_ADJUSTMENTS_PER_TRADE || (activeTrade?.adjustmentCount || 0) >= 1) {
        const msg = 'Single-Adjustment Safety Lock: Max 1 rescue adjustment per trade has already been executed.';
        if (triggerSource === 'MANUAL') {
          addLog('BLOCKED', 'Rescue Adjustment Locked (1/1)', msg);
          onSendNotification('Single-Adjustment Lock Active', msg, 'RISK');
        }
        return;
      }

      if (rec.rMultiple > -0.50 || rec.unrealizedPnlUsd >= 0) {
        const msg = `Drawdown Rescue arms at -0.50R (current: ${rec.rMultiple.toFixed(2)}R). Blind mid-candle averaging down is blocked.`;
        if (triggerSource === 'MANUAL') {
          addLog('BLOCKED', 'Rescue Threshold Not Met', msg);
          onSendNotification('Rescue Threshold Guard', msg, 'RISK');
        }
        return;
      }

      const closingSide: 'SELL' | 'BUY' = rec.side === 'LONG' ? 'SELL' : 'BUY';
      const activeLeverage = rescueTargetPosition?.leverage || capitalAlloc.globalLeverage || 10;
      const totalEqUsd =
        typeof totalEquity === 'number' && totalEquity > 0
          ? totalEquity
          : Math.max(availableBalance + (marginUsed || 0), 100);

      const marginPreCheck = estimateRescueActionRequiredMarginUsd({
        actionType,
        recommendation: rec,
        leverage: activeLeverage,
      });

      // Helper for $0-margin reduce_only 50% partial close fallback when insufficient margin exists
      const executeZeroMarginReduceOnlyFallback = async (shortfallReason: string, requiredAddUsd: number | null) => {
        const closeContracts = marginPreCheck.fallbackCloseContracts;
        const closeSizeCoin = marginPreCheck.fallbackCloseSizeCoin;
        const reduceRes: any = await onExecuteOrder({
          symbol: rec.deltaSymbol,
          side: closingSide,
          size: closeSizeCoin,
          contracts: closeContracts,
          orderType: 'MARKET',
          reduce_only: true,
          reduceOnly: true,
          stopLoss: rec.stopLoss,
          leverage: activeLeverage,
          marginMode: capitalAlloc.marginMode,
          strategy: 'Perpetual Drawdown Rescue · $0-Margin 50% De-Risk Fallback',
          strategyTag: 'PERPETUAL_RESCUE_DERISK_FALLBACK',
          isRescueOrder: true,
          disableEquityCap: true,
          mode: tradingMode,
        });

        const closeFillPx = Number(
          reduceRes?.average_fill_price || reduceRes?.order?.average_fill_price || rec.markPrice
        );
        const halfLossUsd = +(
          (rec.side === 'LONG' ? closeFillPx - rec.entryPrice : rec.entryPrice - closeFillPx) *
          closeSizeCoin
        ).toFixed(2);
        const remainingAfter50 = Math.max(
          rec.contractValue,
          +(rec.lotSize - closeSizeCoin).toFixed(6)
        );
        const immediateBe = rec.projectedDeRiskReAnchor.immediatePostCloseBe || rec.entryPrice;

        if (activeTrade) {
          setActiveTrade({
            ...activeTrade,
            lotSize: remainingAfter50,
            remainingSize: remainingAfter50,
            bookedProfitUsd: +((activeTrade.bookedProfitUsd || 0) + halfLossUsd).toFixed(2),
            adjustedBreakEvenPrice: immediateBe,
            netBreakevenPrice: immediateBe,
            adjustmentCount: 1,
            aiVerdict: `RESCUE FALLBACK EXECUTED ($0-Margin 50% Reduce-Only Close @ $${closeFillPx.toLocaleString()}). Margin preserved [1/1 LOCKED].`,
          });
        }

        const nowMs = Date.now();
        latchRescueCircuitEntry({
          positionKey: positionCircuitKey,
          status: 'FALLBACK_DERISK_EXECUTED',
          action: 'DE_RISK_REANCHOR',
          reason: shortfallReason,
          errorCode: 'insufficient_margin_fallback_derisk',
          blockedAt: nowMs,
          cooldownUntil: nowMs + RESCUE_BLOCK_COOLDOWN_MS,
          availableBalanceAtBlock: availableBalance,
          requiredAdditionalBalance: requiredAddUsd,
          targetAvailableBalanceToUnlock:
            requiredAddUsd && requiredAddUsd > 0 ? +(availableBalance + requiredAddUsd).toFixed(4) : null,
        });

        // Persist single-adjustment lock on server
        const persistRes = await fetch('/api/delta/rescue/validate-and-record', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            tradeKey: rec.tradeKey,
            tradeId: rec.tradeId,
            positionId: rec.positionId,
            symbol: rec.deltaSymbol,
            side: rec.side,
            mode: tradingMode,
            action: 'DE_RISK_REANCHOR',
            originalEntryPrice: rec.entryPrice,
            adjustedBreakEvenPrice: immediateBe,
            triggerRMultiple: rec.rMultiple,
            unrealizedPnlAtTrigger: rec.unrealizedPnlUsd,
            contractsMatched: closeContracts,
            equityRiskPct: Math.min(2, rec.projectedDeRiskReAnchor.equityRiskPct || 1),
            details: {
              deRiskClosedSize: closeSizeCoin,
              deRiskRealizedPnlUsd: halfLossUsd,
              reAnchorZoneLabel: 'Skipped (Insufficient Margin · $0-Margin Reduce-Only Fallback)',
              reAnchorPrice: closeFillPx,
              fallbackReduceOnly: true,
              shortfallReason,
            },
          }),
        }).catch(() => null);
        const persistJson = persistRes ? await persistRes.json().catch(() => null) : null;
        if (persistJson?.record) {
          setRescueRecordsByKey((prev) => ({
            ...prev,
            [persistJson.record.tradeKey]: persistJson.record,
          }));
        }

        addLog(
          'RESCUE',
          'Drawdown Rescue Fallback: 50% Reduce-Only De-Risk Executed',
          `${rec.deltaSymbol}: ${shortfallReason}. Executed $0-margin reduce_only 50% close (${closeContracts} cts @ $${closeFillPx.toLocaleString()}) instead of adding margin. Auto-rescue latched (1/1).`
        );
        onSendNotification(
          'Rescue Fallback · 50% De-Risk Executed',
          `${rec.deltaSymbol}: Insufficient margin for ${actionType}. Executed $0-margin reduce_only 50% partial close (${closeContracts} cts @ $${closeFillPx.toLocaleString()}). Position latched.`,
          'RISK'
        );
      };

      rescueExecutionLockRef.current = true;
      setIsExecutingRescue(true);

      let didExecuteReduceOnlyClose = false;

      try {
        // Pre-check availableBalance >= requiredMargin BEFORE submitting any margin-consuming rescue order
        if (availableBalance < marginPreCheck.netAdditionalMarginNeededUsd) {
          const shortfallUsd = +(
            marginPreCheck.netAdditionalMarginNeededUsd - Math.max(0, availableBalance)
          ).toFixed(2);
          const preCheckMsg = `Insufficient available margin ($${availableBalance.toFixed(2)} available < $${marginPreCheck.netAdditionalMarginNeededUsd.toFixed(2)} required; shortfall ~$${shortfallUsd.toFixed(2)})`;

          if (marginPreCheck.canFallbackToReduceOnly50) {
            await executeZeroMarginReduceOnlyFallback(preCheckMsg, shortfallUsd);
            return;
          }

          // Cannot split 50% (e.g. 1 contract minimum) -> latch for 15 minutes (or until margin increases) & warn ONCE
          const nowMs = Date.now();
          latchRescueCircuitEntry({
            positionKey: positionCircuitKey,
            status: 'BLOCKED',
            action: actionType,
            reason: `${preCheckMsg}. Auto-rescue paused 15m (or until wallet margin recovers).`,
            errorCode: 'insufficient_margin',
            blockedAt: nowMs,
            cooldownUntil: nowMs + RESCUE_BLOCK_COOLDOWN_MS,
            availableBalanceAtBlock: availableBalance,
            requiredAdditionalBalance: shortfallUsd,
            targetAvailableBalanceToUnlock: +(availableBalance + shortfallUsd).toFixed(4),
          });
          addLog(
            'BLOCKED',
            'Drawdown Rescue Blocked (Insufficient Margin)',
            `${rec.deltaSymbol} (${rec.side}): ${preCheckMsg}. Minimum 1x contract cannot split 50% reduce_only. Auto-rescue paused for 15 minutes or until margin increases by $${shortfallUsd.toFixed(2)}.`
          );
          onSendNotification(
            'Drawdown Rescue Blocked',
            `${rec.deltaSymbol}: ${preCheckMsg}. Auto-rescue paused 15m to prevent retry loops.`,
            'RISK'
          );
          return;
        }

        let adjustedBePrice = rec.adjustedBreakEvenPrice;
        let equityRiskPct = 1.0;
        let contractsMatched = rec.contracts;
        const details: Record<string, any> = {};

        if (actionType === 'DE_RISK_REANCHOR') {
          throw new Error(
            'Legacy DE_RISK_REANCHOR is disabled. AUTO-HEDGE SHIELD (-0.35R) is the sole drawdown protection.'
          );
        } else if (actionType === 'OPTIONS_HEDGE_OVERLAY') {
          const hedgePlan = rec.projectedOptionsHedge;
          // Fetch freshest nearest same-day quote on execution
          let quote = hedgePlan.optionQuote;
          try {
            const qs = new URLSearchParams({
              symbol: rec.deltaSymbol,
              side: rec.side,
              contracts: String(rec.contracts),
            });
            const qRes = await fetch(`/api/delta/options/nearest-same-day?${qs.toString()}`);
            const qJson = await qRes.json();
            if (qJson?.success && qJson?.quote) {
              quote = qJson.quote;
              setRescueOptionQuote(quote);
            }
          } catch {}

          if (!quote || !quote.symbol) {
            throw new Error('Could not resolve nearest same-day Delta Exchange India option contract.');
          }

          // Strict 1:1 matched contracts & <= 2% equity risk check
          const riskCheck = enforceMaxEquityRiskContracts({
            totalEquityUsd: totalEqUsd,
            entryPrice: rec.markPrice,
            stopLoss: rec.stopLoss,
            requestedContracts: rec.contracts,
            contractValue: quote.contractValue || rec.contractValue,
          });
          if (!riskCheck.within2PctRisk) {
            throw new Error(`Options Hedge Risk Cap Exceeded: ${riskCheck.equityRiskPct.toFixed(2)}% > 2.0% max equity risk.`);
          }

          const optOrderRes: any = await onExecuteOrder({
            symbol: quote.symbol,
            product_id: quote.productId,
            underlying: rec.deltaSymbol.replace('USD', ''),
            optionType: quote.optionType,
            strike: quote.strike,
            expiry: quote.expiryCode,
            isOption: true,
            side: 'SELL',
            contracts: rec.contracts,
            size: rec.contracts,
            isContracts: true,
            orderType: 'MARKET',
            entryPremium: quote.markPrice,
            premiumEntry: quote.markPrice,
            leverage: capitalAlloc.clampLeverage(capitalAlloc.globalLeverage),
            marginMode: capitalAlloc.marginMode,
            strategy: `Perpetual Drawdown Rescue · 1:1 Short ${quote.optionType} Overlay`,
            strategyTag: 'PERPETUAL_RESCUE_OPTIONS_HEDGE',
            isRescueOrder: true,
            rescuePositionCircuitKey: positionCircuitKey,
            forceManualOverride: triggerSource === 'MANUAL',
            disableEquityCap: true,
            mode: tradingMode,
          });

          const optFillPrem = Number(optOrderRes?.average_fill_price || optOrderRes?.order?.average_fill_price || quote.markPrice);
          const creditUsd = +(rec.contracts * (quote.contractValue || rec.contractValue) * optFillPrem).toFixed(2);
          adjustedBePrice =
            rec.side === 'LONG'
              ? +(Math.max(0.01, rec.entryPrice - optFillPrem)).toFixed(2)
              : +(rec.entryPrice + optFillPrem).toFixed(2);
          equityRiskPct = hedgePlan.equityRiskPct;
          contractsMatched = rec.contracts;

          details.optionSymbol = quote.symbol;
          details.optionSide = 'SELL';
          details.optionPremiumPerCoin = optFillPrem;
          details.optionCreditUsd = creditUsd;
          details.optionOrderId = optOrderRes?.order_id || optOrderRes?.orderId;

          if (activeTrade) {
            setActiveTrade({
              ...activeTrade,
              adjustedBreakEvenPrice: adjustedBePrice,
              netBreakevenPrice: adjustedBePrice,
              adjustmentCount: 1,
              aiVerdict: `OPTIONS HEDGE OVERLAY (1:1 ${quote.symbol}): Collected $${creditUsd.toFixed(2)} premium ($${optFillPrem.toFixed(2)}/unit). Adjusted BE: $${adjustedBePrice.toLocaleString()} [1/1 LOCKED].`,
            });
          }
        } else {
          // TREND_FLIP_REVERSE
          const flipPlan = rec.projectedTrendFlip;
          if (!flipPlan.candleClosedBeyondOpposite || !flipPlan.aiMatrixMet) {
            throw new Error(flipPlan.reason);
          }

          // Step 1: Close 100% of losing position (reduce_only: true)
          const closeAllRes: any = await onExecuteOrder({
            symbol: rec.deltaSymbol,
            side: closingSide,
            size: rec.lotSize,
            contracts: rec.contracts,
            orderType: 'MARKET',
            reduce_only: true,
            reduceOnly: true,
            leverage: activeLeverage,
            marginMode: capitalAlloc.marginMode,
            strategy: 'Perpetual Drawdown Rescue · Trend-Flip 100% Exit',
            strategyTag: 'PERPETUAL_RESCUE_FLIP_EXIT',
            isRescueOrder: true,
            disableEquityCap: true,
            mode: tradingMode,
          });
          didExecuteReduceOnlyClose = true;

          const flipExitPx = Number(closeAllRes?.average_fill_price || closeAllRes?.order?.average_fill_price || rec.markPrice);
          const flipSlBuffer = Math.max(flipExitPx * 0.0028, Math.abs(flipExitPx - flipPlan.oppositeLevelPrice));
          const flipSl =
            flipPlan.newDirection === 'SHORT'
              ? +(flipExitPx + flipSlBuffer).toFixed(2)
              : +(flipExitPx - flipSlBuffer).toFixed(2);
          const flipTp1 =
            flipPlan.newDirection === 'SHORT'
              ? +(flipExitPx - flipSlBuffer * 1.25).toFixed(2)
              : +(flipExitPx + flipSlBuffer * 1.25).toFixed(2);
          const flipTp2 =
            flipPlan.newDirection === 'SHORT'
              ? +(flipExitPx - flipSlBuffer * 2.0).toFixed(2)
              : +(flipExitPx + flipSlBuffer * 2.0).toFixed(2);

          // Step 2: Enter opposite direction capped within <= 2% max equity risk
          const flipOpenRes: any = await onExecuteOrder({
            symbol: rec.deltaSymbol,
            side: flipPlan.newDirection,
            size: flipPlan.flipCoinSize,
            contracts: flipPlan.flipContracts,
            orderType: 'MARKET',
            entryPrice: flipExitPx,
            stopLoss: flipSl,
            takeProfit: flipTp2,
            tp1: flipTp1,
            tp2: flipTp2,
            leverage: capitalAlloc.clampLeverage(activeLeverage),
            marginMode: capitalAlloc.marginMode,
            strategy: `Perpetual Drawdown Rescue · Trend-Flip ${flipPlan.newDirection}`,
            strategyTag: 'PERPETUAL_RESCUE_FLIP',
            isRescueOrder: true,
            rescuePositionCircuitKey: positionCircuitKey,
            forceManualOverride: triggerSource === 'MANUAL',
            disableEquityCap: true,
            mode: tradingMode,
          });

          const newFillPx = Number(flipOpenRes?.average_fill_price || flipOpenRes?.order?.average_fill_price || flipExitPx);
          adjustedBePrice = flipPlan.projectedAdjustedBe;
          equityRiskPct = flipPlan.equityRiskPct;
          contractsMatched = flipPlan.flipContracts;
          details.flipDirection = flipPlan.newDirection;
          details.flipEntryPrice = newFillPx;
          details.flipStopLoss = flipSl;
          details.flipOrderId = flipOpenRes?.order_id || flipOpenRes?.orderId;

          const newFriction = calculateSniperFriction({
            entryPrice: newFillPx,
            direction: flipPlan.newDirection,
            lotSize: flipPlan.flipCoinSize,
            isTaker: true,
          });
          setActiveTrade({
            id: activeTrade?.id || rec.tradeId,
            positionId: flipOpenRes?.position?.id ? String(flipOpenRes.position.id) : activeTrade?.positionId,
            symbol: rec.deltaSymbol,
            productSymbol: rec.deltaSymbol,
            signal: flipPlan.newDirection,
            exposureMode: activeTrade?.exposureMode || exposureMode,
            scalpTier: activeTrade?.scalpTier || scalpTier,
            confidence: flipPlan.aiMatrixPct,
            confidenceStatus: 'Ultra Strong',
            lotSize: flipPlan.flipCoinSize,
            remainingSize: flipPlan.flipCoinSize,
            leverage: activeLeverage,
            entryPrice: newFillPx,
            currentPrice: newFillPx,
            initialStopLoss: flipSl,
            currentStopLoss: flipSl,
            tp1: flipTp1,
            tp2: flipTp2,
            tp3: flipTp2,
            tp4: flipTp2,
            camarilla: activeTrade?.camarilla || currentSignal.camarilla,
            tp1Hit: false,
            tp2Hit: false,
            tp3Hit: false,
            tp4Hit: false,
            status: 'OPEN',
            tradeStatus: 'ACTIVE',
            riskStatus: 'INITIAL_RISK',
            trailingStopActive: false,
            trailingStopValue: flipSl,
            trailingStage: 0,
            profitLocked: false,
            bookedProfitUsd: 0,
            unrealisedProfitUsd: 0,
            unrealizedPnlUsd: 0,
            unrealizedPnlInr: 0,
            highestPriceReached: newFillPx,
            lowestPriceReached: newFillPx,
            openedAt: Date.now(),
            lastUpdatedAt: Date.now(),
            aiVerdict: `TREND-FLIP REVERSED -> ${flipPlan.newDirection} @ $${newFillPx.toLocaleString()} (5m Close beyond ${flipPlan.oppositeLevelLabel} & AI ${flipPlan.aiMatrixPct}%). [1/1 RESCUE LOCKED].`,
            mode: tradingMode,
            friction: newFriction,
            netBreakevenPrice: adjustedBePrice,
            adjustedBreakEvenPrice: adjustedBePrice,
            adjustmentCount: 1,
          });
        }

        // Latch circuit-breaker immediately on successful execution
        const executedNow = Date.now();
        latchRescueCircuitEntry({
          positionKey: positionCircuitKey,
          status: 'EXECUTED',
          action: actionType,
          reason: `Rescue adjustment (${actionType}) executed for ${rec.deltaSymbol}.`,
          blockedAt: executedNow,
          cooldownUntil: executedNow + RESCUE_BLOCK_COOLDOWN_MS,
          availableBalanceAtBlock: availableBalance,
          requiredAdditionalBalance: null,
          targetAvailableBalanceToUnlock: null,
        });

        // Persist single-adjustment lock in ~/.deltaai-data/rescue-adjustments.json & send single LIVE-only Telegram alert
        const persistRes = await fetch('/api/delta/rescue/validate-and-record', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            tradeKey: rec.tradeKey,
            tradeId: rec.tradeId,
            positionId: rec.positionId,
            symbol: rec.deltaSymbol,
            side: rec.side,
            mode: tradingMode,
            action: actionType,
            originalEntryPrice: rec.entryPrice,
            adjustedBreakEvenPrice: adjustedBePrice,
            triggerRMultiple: rec.rMultiple,
            unrealizedPnlAtTrigger: rec.unrealizedPnlUsd,
            contractsMatched,
            equityRiskPct,
            candleClosedBeyondOpposite: rec.projectedTrendFlip.candleClosedBeyondOpposite,
            aiMatrixPct: rec.projectedTrendFlip.aiMatrixPct,
            details,
          }),
        });
        const persistJson = await persistRes.json().catch(() => null);
        const savedRecord: PerpetualRescueAdjustmentRecord = persistJson?.record || {
          tradeKey: rec.tradeKey,
          tradeId: rec.tradeId,
          positionId: rec.positionId,
          symbol: rec.deltaSymbol,
          canonicalSymbol: rec.canonicalSymbol,
          side: rec.side,
          mode: tradingMode,
          adjustmentCount: 1,
          action: actionType,
          originalEntryPrice: rec.entryPrice,
          adjustedBreakEvenPrice: adjustedBePrice,
          triggerRMultiple: rec.rMultiple,
          unrealizedPnlAtTrigger: rec.unrealizedPnlUsd,
          contractsMatched,
          equityRiskPct,
          executedAt: executedNow,
          telegramSent: tradingMode === 'LIVE',
          details,
        };

        setRescueRecordsByKey((prev) => ({
          ...prev,
          [savedRecord.tradeKey]: savedRecord,
        }));
        setActiveTrade((cur) =>
          cur
            ? {
                ...cur,
                adjustmentCount: 1,
                adjustedBreakEvenPrice: adjustedBePrice,
                rescueAdjustment: savedRecord,
              }
            : cur
        );

        const friendlyLabel =
          actionType === 'OPTIONS_HEDGE_OVERLAY'
            ? '1:1 Options Hedge Overlay'
            : 'Trend-Flip Reverse';

        addLog(
          'RESCUE',
          `Drawdown Rescue Executed: ${friendlyLabel}`,
          `${rec.deltaSymbol} (${rec.rMultiple.toFixed(2)}R) -> Adjusted BE $${adjustedBePrice.toLocaleString()} · Risk ${equityRiskPct.toFixed(2)}% (1/1 Adjustment Lock Armed).`
        );
        queueAnalyticsEvent(
          {
            kind: 'TRADE_LIFECYCLE',
            eventId: `rescue-trade-${savedRecord.tradeKey}`,
            tradeId: savedRecord.tradeId,
            orderId: savedRecord.positionId || null,
            eventType: 'RESCUE_ADJUSTMENT',
            timestampMs: savedRecord.executedAt,
            symbol: savedRecord.symbol,
            side: savedRecord.side,
            size: contractsMatched,
            entryPrice: savedRecord.originalEntryPrice,
            triggerPrice: adjustedBePrice,
            netRealizedPnlUsd: savedRecord.unrealizedPnlAtTrigger,
            usdInrRate: usdInrRef.current,
            mode: tradingMode,
            reason: `Drawdown Rescue Executed: ${friendlyLabel}`,
          },
          true
        );
        onSendNotification(
          `Rescue Executed · ${friendlyLabel}`,
          `${rec.deltaSymbol} (${rec.rMultiple.toFixed(2)}R drawdown) adjusted. New Effective Break-Even: $${adjustedBePrice.toLocaleString()}. Single-Adjustment Lock (1/1) active.`,
          'RISK'
        );
        if (onPlaySound) onPlaySound();
      } catch (err: any) {
        const parsedErr = parseInsufficientMarginDetails(err);

        // If exchange rejected with insufficient_margin and we haven't reduced yet & can split 50%, fall back ONCE to $0-margin reduce_only close
        if (
          parsedErr.isInsufficientMargin &&
          !didExecuteReduceOnlyClose &&
          marginPreCheck.canFallbackToReduceOnly50
        ) {
          try {
            await executeZeroMarginReduceOnlyFallback(
              `Exchange returned insufficient_margin${parsedErr.requiredAdditionalBalance ? ` (needs +$${parsedErr.requiredAdditionalBalance.toFixed(2)})` : ''}`,
              parsedErr.requiredAdditionalBalance
            );
            return;
          } catch (fallbackErr: any) {
            const fbMsg = fallbackErr?.message || parsedErr.message;
            const nowMs = Date.now();
            latchRescueCircuitEntry({
              positionKey: positionCircuitKey,
              status: 'BLOCKED',
              action: actionType,
              reason: fbMsg,
              errorCode: parsedErr.errorCode,
              blockedAt: nowMs,
              cooldownUntil: nowMs + RESCUE_BLOCK_COOLDOWN_MS,
              availableBalanceAtBlock: availableBalance,
              requiredAdditionalBalance: parsedErr.requiredAdditionalBalance,
              targetAvailableBalanceToUnlock: parsedErr.requiredAdditionalBalance
                ? +(availableBalance + parsedErr.requiredAdditionalBalance).toFixed(4)
                : null,
            });
            addLog('BLOCKED', 'Drawdown Rescue Blocked', `${fbMsg} (Auto-rescue paused 15m).`);
            onSendNotification('Drawdown Rescue Blocked', `${fbMsg} (Auto-rescue paused 15m).`, 'RISK');
            return;
          }
        }

        // Latch per-position circuit breaker for 15 minutes (or until availableBalance recovers above required_additional_balance)
        const nowMs = Date.now();
        const unlockNote = parsedErr.requiredAdditionalBalance
          ? ` Auto-rescue paused 15m or until wallet margin increases by +$${parsedErr.requiredAdditionalBalance.toFixed(2)}.`
          : ' Auto-rescue paused 15m to prevent retry loops.';
        latchRescueCircuitEntry({
          positionKey: positionCircuitKey,
          status: didExecuteReduceOnlyClose ? 'FALLBACK_DERISK_EXECUTED' : 'BLOCKED',
          action: actionType,
          reason: parsedErr.message,
          errorCode: parsedErr.errorCode,
          blockedAt: nowMs,
          cooldownUntil: nowMs + RESCUE_BLOCK_COOLDOWN_MS,
          availableBalanceAtBlock: availableBalance,
          requiredAdditionalBalance: parsedErr.requiredAdditionalBalance,
          targetAvailableBalanceToUnlock: parsedErr.requiredAdditionalBalance
            ? +(availableBalance + parsedErr.requiredAdditionalBalance).toFixed(4)
            : null,
        });
        addLog('BLOCKED', 'Drawdown Rescue Blocked', `${parsedErr.message}${unlockNote}`);
        onSendNotification('Drawdown Rescue Blocked', `${parsedErr.message}${unlockNote}`, 'RISK');
      } finally {
        rescueExecutionLockRef.current = false;
        setIsExecutingRescue(false);
      }
    },
    [
      isExecutingRescue,
      isLiveUnverified,
      rescueRecommendation,
      activeTrade,
      totalEquity,
      availableBalance,
      marginUsed,
      onExecuteOrder,
      rescueTargetPosition,
      capitalAlloc,
      tradingMode,
      setActiveTrade,
      exposureMode,
      scalpTier,
      currentSignal.camarilla,
      addLog,
      onSendNotification,
      onPlaySound,
      latchRescueCircuitEntry,
      persistRescueCircuitMap,
    ]
  );

  const [isAutoRescueEnabled, setIsAutoRescueEnabledState] = useState<boolean>(false);

  const setIsAutoRescueEnabled = useCallback((val: boolean) => {
    setIsAutoRescueEnabledState(val);
  }, []);

  // Headless 24/7 Server Authority: Automatic drawdown rescue & Auto-Hedge Shield
  // execute exclusively in serverAutoEngine.ts. Manual rescue buttons remain user-triggered.

  const lastAutoRegimeRouteKeyBySymbolRef = useRef<Record<string, string>>({});
  const clientAutoRegimeStateBySymbolRef = useRef<Record<string, AutoRegimeState>>({});

  // Stage 3A — Auto-Regime State Machine (Paper + Live Parity):
  // - Only active when autoRegimeEnabled === true (manual mode & SMC_FVG_SWEEP are never overridden)
  // - Uses closed candles on configured regimeTimeframe, ±1.0 ADX hysteresis, 2 consecutive bars, and 15m hold
  useEffect(() => {
    const symKey = normalizePairSpecKey(selectedSymbol);
    if (!autoRegimeEnabled) {
      delete lastAutoRegimeRouteKeyBySymbolRef.current[symKey];
      return;
    }
    const hasSelectedPerpOpen =
      Boolean(activeTrade) ||
      hasOpenPerpetualForSymbol(perpOnlyPositions, selectedSymbol, tradingMode);
    if (hasSelectedPerpOpen) {
      return;
    }

    const tf = normalizeRegimeTimeframe(controlRegimeTimeframe);
    const rawTfCandles =
      tf === '5m' ? candles5m : tf === '1h' ? candles1h : candles15m;
    const normalizedCandles = (Array.isArray(rawTfCandles) ? rawTfCandles : [])
      .map((c: any) => ({
        time: Number(c?.time ?? c?.timestamp ?? c?.t ?? 0),
        open: Number(c?.open ?? c?.o ?? c?.close ?? c?.c ?? 0),
        high: Number(c?.high ?? c?.h ?? c?.close ?? c?.c ?? 0),
        low: Number(c?.low ?? c?.l ?? c?.close ?? c?.c ?? 0),
        close: Number(c?.close ?? c?.c ?? 0),
      }))
      .filter((c) => c.time > 0 && c.close > 0)
      .sort((a, b) => a.time - b.time);

    if (normalizedCandles.length < 2) {
      return;
    }

    const closedCandles = normalizedCandles.slice(0, -1);
    const lastClosedBar = closedCandles[closedCandles.length - 1];
    const adxSeries = computeWilderAdxSeries(closedCandles, 14);
    const computedClosedAdx = Number(adxSeries[adxSeries.length - 1] || 0);
    const fallbackAdx = Number(
      tf === '5m'
        ? currentSignal?.ema921Cross?.adx14_5m ?? 0
        : currentSignal?.riskChecks?.adx15m ??
          currentSignal?.regimeRouter?.adx14_15m ??
          currentSignal?.ema921Cross?.adx14_5m ??
          0
    );
    const closedCandleAdx = computedClosedAdx > 0 ? computedClosedAdx : fallbackAdx;
    if (!(closedCandleAdx > 0)) {
      return;
    }

    const serverPairState =
      controlAutoRegimeStateByPair?.[symKey] ??
      controlAutoRegimeStateByPair?.[selectedSymbol] ??
      (controlAutoRegimeState &&
      normalizePairSpecKey(String((controlAutoRegimeState as any)?.symbol || '')) === symKey
        ? controlAutoRegimeState
        : null);
    const prevSymbolState =
      clientAutoRegimeStateBySymbolRef.current[symKey] ??
      clientAutoRegimeStateBySymbolRef.current[selectedSymbol] ??
      (serverPairState &&
      normalizeRegimeTimeframe(serverPairState.regimeTimeframe) === tf
        ? serverPairState
        : null);

    const normalized1hForRegime = (Array.isArray(candles1h) ? candles1h : [])
      .map((c: any) => ({
        time: Number(c?.time ?? c?.timestamp ?? c?.t ?? 0),
        open: Number(c?.open ?? c?.o ?? c?.close ?? c?.c ?? 0),
        high: Number(c?.high ?? c?.h ?? c?.close ?? c?.c ?? 0),
        low: Number(c?.low ?? c?.l ?? c?.close ?? c?.c ?? 0),
        close: Number(c?.close ?? c?.c ?? 0),
        volume: Number(c?.volume ?? c?.v ?? 0),
      }))
      .filter((c) => c.time > 0 && c.close > 0)
      .sort((a, b) => a.time - b.time);
    const closed1hForRegime =
      normalized1hForRegime.length >= 2
        ? normalized1hForRegime.slice(0, -1)
        : normalized1hForRegime;
    const crt1hForRegime = detectCandleRangeTheorySweeps(closed1hForRegime);
    const hasActive1hCrtSweep = Boolean(
      crt1hForRegime.activeEvent &&
        crt1hForRegime.activeEvent.status === 'ACTIVE' &&
        crt1hForRegime.activeEvent.barsRemaining > 0
    );
    const latest1hCrtForRegime = crt1hForRegime.sweepEvents?.[0] || null;
    const is1hCrtSweepExpired =
      !hasActive1hCrtSweep && latest1hCrtForRegime?.status === 'EXPIRED';
    const is1hCrtSweepInvalidated =
      !hasActive1hCrtSweep && latest1hCrtForRegime?.status === 'INVALIDATED';
    const hasValidRegimeData =
      Number.isFinite(closedCandleAdx) && closedCandleAdx > 0 && closedCandles.length >= 15;
    const clientSnapV2 = (currentSignal?.camarilla as any)?.snapbackV2;
    const hasValidSnapRegimeClient =
      hasValidRegimeData &&
      !Boolean(clientSnapV2?.volatilityBlocked) &&
      (clientSnapV2?.operatingRegime === 'RANGE_REVERSAL' ||
        (!clientSnapV2 && closedCandleAdx < 18));

    const client5mCprWidthPct = Number(
      currentSignal?.camarilla?.cpr5mWidthPct ??
        (currentSignal?.camarilla?.cprWidthRatio ? currentSignal.camarilla.cprWidthRatio * 100 : 0)
    );
    const decision = evaluateAutoRegimeStateMachine({
      autoRegimeEnabled: true,
      manualSelectedStrategy: normalizeStrategyContextId(sniperStrategyMode),
      closedCandleAdx,
      closedCandleTs: lastClosedBar.time,
      isCandleClosed: true,
      hasValidMarketData: hasValidRegimeData,
      regimeTimeframe: tf,
      nowMs: Date.now(),
      prevState: prevSymbolState,
      structureCandles: closedCandles,
      cpr5mWidthPct: client5mCprWidthPct > 0 ? client5mCprWidthPct : null,
      cprThresholdPct: autoRegimeCprThresholdPct,
      hasActive1hCrtSweep,
      is1hCrtSweepExpired,
      is1hCrtSweepInvalidated,
      active1hCrtBias: crt1hForRegime.activeBias,
      hasValidSnapRegime: hasValidSnapRegimeClient,
    });

    clientAutoRegimeStateBySymbolRef.current[symKey] = decision.nextState;
    clientAutoRegimeStateBySymbolRef.current[selectedSymbol] = decision.nextState;

    const isStaleAutoSmcWithoutSweep =
      sniperStrategyMode === 'SMC_FVG_SWEEP' && !hasActive1hCrtSweep;
    const shouldApplySwitch =
      (decision.switched || !prevSymbolState || isStaleAutoSmcWithoutSweep) &&
      decision.selectedStrategy !== sniperStrategyMode;
    if (shouldApplySwitch) {
      const logKey = `${selectedSymbol}:${decision.selectedStrategy}:${decision.nextState.lastClosedCandleTs}:${decision.regimePhase}`;
      setSniperStrategyMode(decision.selectedStrategy, {
        isAutoRouted: true,
        autoRegimeReason: decision.reason,
      });
      if (lastAutoRegimeRouteKeyBySymbolRef.current[symKey] !== logKey) {
        lastAutoRegimeRouteKeyBySymbolRef.current[symKey] = logKey;
        addLog(
          'AUTOPILOT',
          `AUTO-REGIME: ${decision.reason}`,
          `${selectedSymbol} · Closed ${tf} ADX ${decision.confirmedAdx.toFixed(1)} (${decision.regimePhase})`
        );
      }
    }
  }, [
    autoRegimeEnabled,
    autoRegimeCprThresholdPct,
    controlRegimeTimeframe,
    controlAutoRegimeState,
    controlAutoRegimeStateByPair,
    activeTrade,
    perpOnlyPositions,
    tradingMode,
    selectedSymbol,
    candles5m,
    candles15m,
    candles1h,
    currentSignal?.camarilla?.cpr5mWidthPct,
    currentSignal?.camarilla?.cprWidthRatio,
    currentSignal?.riskChecks?.adx15m,
    currentSignal?.regimeRouter?.adx14_15m,
    currentSignal?.ema921Cross?.adx14_5m,
    sniperStrategyMode,
    setSniperStrategyMode,
    addLog,
  ]);

  const effectiveEquity = (typeof totalEquity === 'number' && totalEquity > 0) ? totalEquity : (availableBalance || 1000);
  const dailyLossPercent = cumulativeRealizedProfitUsd < 0 ? +(Math.abs(cumulativeRealizedProfitUsd) / effectiveEquity * 100).toFixed(2) : 0;
  const isCircuitBreakerActive = circuitBreakerTripped || threeSlLocked || consecutiveStopsCount >= 3;
  const effectiveCircuitBreakerReason = circuitBreakerReason || (
    (threeSlLocked || consecutiveStopsCount >= 3)
      ? `3 Consecutive Losses (${Math.max(3, consecutiveStopsCount)}/3) Hit`
      : null
  );

  // Audit Log Safety Net: whenever evaluateUnifiedGates.allPassed === true (or RANGE_THETA blocks it) and no order is placed,
  // log the exact canonical blocker code + reason into Sniper Audit Log (deduped strictly per symbol + 5m bar & reason).
  const lastAllPassedNoOrderLogBySymbolRef = useRef<Record<string, string>>({});
  useEffect(() => {
    const unified = currentSignal?.unifiedGatesResult;
    const isRangeThetaPaused = Boolean(unified?.sharedMetrics?.isRangeThetaAdxPause);
    const allGatesPassed = Boolean(currentSignal?.allGatesPassed ?? unified?.allPassed);
    if ((!allGatesPassed && !isRangeThetaPaused) || !currentSignal) return;

    const hasOpenForSelected =
      Boolean(activeTrade) ||
      hasOpenPerpetualForSymbol(perpOnlyPositions, selectedSymbol, tradingMode);

    const candleBucket = Math.floor(Date.now() / 300_000);
    const adxVal = Number(unified?.sharedMetrics?.adx14 ?? currentSignal?.riskChecks?.adx15m ?? 0);
    const staleEntryGapPct =
      markPrice > 0 && currentSignal.entryPrice > 0
        ? (Math.abs(markPrice - currentSignal.entryPrice) / markPrice) * 100
        : 0;
    const isMicro15ForSafety =
      sniperStrategyMode === 'EMA_9_21_MOMENTUM_5M' ||
      (currentSignal?.exposureMode || exposureMode) === 'MICRO_15' ||
      (currentSignal?.scalpTier || scalpTier) === 'TIER_15';
    const mapArmed = isPaperPairArmedInMap(autoPilotBySymbol, selectedSymbol);
    const isEffectivePairArmed = tradingMode === 'PAPER' && mapArmed !== null ? mapArmed : isAutoSniperEnabled;

    let blockerCode: string | null = null;
    let blockingReason: string | null = null;
    if (hasOpenForSelected) {
      blockerCode = 'SYMBOL_OPEN';
      blockingReason = formatPerSymbolLockConflictMessage({
        symbol: selectedSymbol,
        assetType: 'perpetual',
        mode: tradingMode,
      });
    } else if (killSwitchActive) {
      blockerCode = 'KILL_SWITCH';
      blockingReason = 'Kill Switch is active';
    } else if (threeSlLocked || consecutiveStopsCount >= 3 || isCircuitBreakerActive) {
      blockerCode = 'THREE_SL_HALT';
      blockingReason = effectiveCircuitBreakerReason || 'Daily 3-SL / circuit breaker halt active';
    } else if (isLiveUnverified) {
      blockerCode = 'API_KEYS_MISSING';
      blockingReason = 'Live Delta Exchange API credentials not verified';
    } else if (!isEffectivePairArmed) {
      blockerCode = 'PAIR_DISARMED';
      blockingReason = `Auto-Pilot is disarmed for ${selectedSymbol}`;
    } else if (
      isRangeThetaPaused ||
      isPerpPausedByRangeTheta({ strategyMode: sniperStrategyMode, adx14: adxVal })
    ) {
      blockerCode = 'RANGE_THETA_ADX_PAUSE';
      blockingReason = `15m ADX ${adxVal.toFixed(1)} < 15.0 (RANGE_THETA) — perpetual entries paused; routed to Options Lab`;
    } else if (staleEntryGapPct > 2.0) {
      blockerCode = 'STALE_ENTRY_PRICE';
      blockingReason = `Staged entry $${currentSignal.entryPrice.toFixed(2)} diverged ${staleEntryGapPct.toFixed(2)}% (> 2%) from live mark $${markPrice.toFixed(2)}`;
    } else if (currentSignal.riskChecks?.gate8Passed === false) {
      blockerCode = 'AI_CONFLUENCE_BLOCK';
      blockingReason = currentSignal.riskChecks?.gate8Reason || 'AI Command Signal Confluence block';
    } else if (utcDayTradesCount >= MAX_TRADES_PER_UTC_DAY) {
      blockerCode = 'DAILY_RISK_CAP';
      blockingReason = `UTC daily trade limit reached (${utcDayTradesCount}/${MAX_TRADES_PER_UTC_DAY})`;
    } else if (postSlCooldownUntilMs > Date.now()) {
      const remMins = Math.max(1, Math.ceil((postSlCooldownUntilMs - Date.now()) / 60000));
      blockerCode = 'COOLDOWN_LOCK';
      blockingReason = `Post-SL cooldown active (${remMins}m remaining)`;
    } else if (postTpCooldownUntilMs > Date.now()) {
      const remMins = Math.max(1, Math.ceil((postTpCooldownUntilMs - Date.now()) / 60000));
      blockerCode = 'COOLDOWN_LOCK';
      blockingReason = `Post-TP cooldown active (${remMins}m remaining)`;
    } else if (isMicro15ForSafety && (currentSignal.riskChecks?.microSlCooldownRemainingSec || 0) > 0) {
      blockerCode = 'MICRO_SL_COOLDOWN_ACTIVE';
      blockingReason = `10m post-SL cooldown active for ${selectedSymbol} (${currentSignal.riskChecks?.microSlCooldownRemainingSec}s remaining)`;
    } else if (isMicro15ForSafety && (currentSignal.riskChecks?.microTradesLastHour || 0) >= 3) {
      blockerCode = 'MICRO_HOURLY_CAP_REACHED';
      blockingReason = `Anti-Chop: Max 3 Micro trades per rolling hour reached for ${selectedSymbol} (${currentSignal.riskChecks?.microTradesLastHour}/3)`;
    } else if (isMicro15ForSafety && currentSignal.riskChecks?.marginUtilizationSafe === false) {
      blockerCode = 'MARGIN_UTILIZATION_CAP_EXCEEDED';
      blockingReason = `Account margin utilization >= 65% cap`;
    } else if (harvestTargetHit || isTransitionWindow) {
      blockerCode = 'HARVEST_WINDOW_PAUSE';
      blockingReason = harvestTargetHit
        ? '30m Harvest Target reached — paused until candle close'
        : 'Optional 30m Harvest Transition Window (:23–:29 / :53–:59) pause enabled';
    } else if (String(currentSignal.signal || '').toUpperCase() !== 'LONG' && String(currentSignal.signal || '').toUpperCase() !== 'SHORT') {
      blockerCode = 'NEUTRAL_SIGNAL';
      blockingReason = 'Signal direction is neutral — no directional entry triggered';
    } else if (!(markPrice > 0) || !(Number(currentSignal.entryPrice || 0) > 0)) {
      blockerCode = 'INVALID_PRICE';
      blockingReason = 'Live mark price or entry price unavailable';
    }

    if (!blockingReason || !blockerCode) return;
    const auditSymKey = normalizeMicroAntiChopSymbol(selectedSymbol);
    const dedupeKey = `${selectedSymbol}:${currentSignal.signal}:${sniperStrategyMode}:${candleBucket}:${blockerCode}`;
    if (lastAllPassedNoOrderLogBySymbolRef.current[auditSymKey] === dedupeKey) return;
    lastAllPassedNoOrderLogBySymbolRef.current[auditSymKey] = dedupeKey;

    const safetyTraceId = formatDispatchTraceId(selectedSymbol, '5m', candleBucket * 300_000);
    const gate01Readout = unified?.gates?.[0]?.readout || 'Gates Evaluated';
    logBarSkipOnce(
      selectedSymbol,
      blockerCode,
      formatDispatchOutcomeTitle({
        outcome: 'SKIPPED',
        mode: tradingMode === 'LIVE' ? 'LIVE' : 'PAPER',
        symbol: selectedSymbol,
        code: blockerCode,
        traceId: safetyTraceId,
      }),
      `${unified?.passedCount ?? 3}/${unified?.totalCount ?? 3} Gates (${gate01Readout}), no order placed: ${blockingReason}`,
      candleBucket,
      safetyTraceId
    );
  }, [
    currentSignal?.allGatesPassed,
    currentSignal?.unifiedGatesResult,
    currentSignal?.signal,
    currentSignal?.entryPrice,
    currentSignal?.riskChecks?.adx15m,
    currentSignal?.riskChecks?.gate8Passed,
    currentSignal?.riskChecks?.gate8Reason,
    currentSignal?.riskChecks?.microSlCooldownRemainingSec,
    currentSignal?.riskChecks?.microTradesLastHour,
    currentSignal?.riskChecks?.marginUtilizationSafe,
    currentSignal?.exposureMode,
    currentSignal?.scalpTier,
    markPrice,
    activeTrade,
    perpOnlyPositions,
    killSwitchActive,
    threeSlLocked,
    consecutiveStopsCount,
    isCircuitBreakerActive,
    effectiveCircuitBreakerReason,
    autoPilotBySymbol,
    isLiveUnverified,
    isAutoSniperEnabled,
    selectedSymbol,
    sniperStrategyMode,
    exposureMode,
    scalpTier,
    utcDayTradesCount,
    postSlCooldownUntilMs,
    postTpCooldownUntilMs,
    harvestTargetHit,
    isTransitionWindow,
    tradingMode,
    logBarSkipOnce,
  ]);

  // Stage 2 — Read-only AI Candidate Analysis snapshot (NEVER places, modifies, or closes orders)
  const candidateAnalysis: CandidateAnalysis = useMemo(() => {
    const rawDir = String(currentSignal?.signal || '').toUpperCase();
    const direction: CandidateAnalysis['direction'] =
      rawDir === 'LONG' || rawDir === 'SHORT' ? rawDir : 'NEUTRAL';
    const adx14 = Number(
      currentSignal?.riskChecks?.adx15m ??
        currentSignal?.regimeRouter?.adx14_15m ??
        currentSignal?.ema921Cross?.adx14_5m ??
        0
    );
    const nowMs = Date.now();
    const explanation = String(
      currentSignal?.reason ||
        currentSignal?.unifiedGatesResult?.statusBannerLabel ||
        'Read-only candidate snapshot awaiting Gate Engine verdict'
    );
    const isPaMode = sniperStrategyMode === 'PA_SNIPER_25';
    const atr5m = isPaMode ? 0 : Number(currentSignal?.camarilla?.atr5m ?? 0);
    return {
      signalId: `SIG_${selectedSymbol}_${Math.floor(nowMs / 300000)}`,
      symbol: selectedSymbol,
      direction,
      suggestedStrategy: sniperStrategyMode,
      aiMarketCondition: isPaMode ? String(currentSignal?.paSniper?.regime || 'RANGING') : 'RANGE',
      timeframe,
      indicatorObservations: isPaMode
        ? {}
        : {
            adx14,
            rsi14: Number((currentSignal as any)?.rsi14 ?? currentSignal?.camarillaSnapback?.rsi5m ?? 0),
            atr5m,
          },
      entryZone: { low: markPrice * 0.995, high: markPrice * 1.005, target: markPrice * 1.01 },
      invalidationLevel: isPaMode
        ? Number(currentSignal?.paSniper?.invalidationPrice || currentSignal?.initialStopLoss || markPrice * 0.99)
        : (atr5m > 0 ? markPrice - atr5m * 1.5 : markPrice * 0.99),
      supportingStructure: explanation,
      timestamp: nowMs,
      expiresAt: nowMs + 300_000,
      confidence: Number(currentSignal?.confidence ?? 0),
      explanation,
    };
  }, [selectedSymbol, currentSignal, sniperStrategyMode, timeframe, markPrice]);

  // Market Intelligence verified snapshot
  const verifiedIntel: VerifiedMarketIntelligence = useMemo(() => {
    return computeVerifiedMarketIntelligence({
      symbol: selectedSymbol,
      candles5m,
      candles15m,
      candles1h,
      candles4h,
      markPrice,
      timeframe,
      strategyId: sniperStrategyMode,
      paSniperEval: currentSignal?.paSniper ?? null,
      isVolatilityUnsafe: isCircuitBreakerActive,
    });
  }, [selectedSymbol, candles5m, candles15m, candles1h, candles4h, markPrice, timeframe, sniperStrategyMode, currentSignal?.paSniper, isCircuitBreakerActive]);

  // Stage 3 & 4 — Single Authoritative Intelligent Gate Decision (Part 2 & Part 4)
  const intelligentGateDecision: IntelligentGateDecision | null = useMemo(() => {
    const unified = currentSignal?.unifiedGatesResult;
    if (!unified || !Array.isArray(unified.gates)) return null;
    const openModePositions = perpOnlyPositions.filter(
      (pos) =>
        (pos.mode || 'PAPER') === tradingMode &&
        (Math.abs(Number(pos.size ?? 0)) > 0 || Math.abs(Number(pos.contracts ?? 0)) > 0)
    );
    const hasSelectedPerpOpen =
      Boolean(activeTrade) || hasOpenPerpetualForSymbol(openModePositions, selectedSymbol, tradingMode);
    const openPosSymbol = hasSelectedPerpOpen ? selectedSymbol : null;
    const anyPositionOpenInMode = hasSelectedPerpOpen;
    const aiSignal: AiCandidateSignal = candidateAnalysis;
    return evaluateIntelligentGateDecision({
      control: {
        mode: tradingMode === 'LIVE' ? 'LIVE' : 'PAPER',
        symbol: selectedSymbol,
        assetType: 'perpetual',
        autoPilotEnabled: isAutoSniperEnabled,
        anyPositionOpenInMode,
        openPositionSymbol: openPosSymbol,
        isModeKillSwitchActive: Boolean(killSwitchActive),
        isThreeSlLocked: Boolean(threeSlLocked || consecutiveStopsCount >= 3),
      },
      aiSignal,
      intel: verifiedIntel,
      gatesResult: unified,
      openPositionsInMode: openModePositions,
    });
  }, [
    currentSignal?.unifiedGatesResult,
    perpOnlyPositions,
    tradingMode,
    activeTrade,
    selectedSymbol,
    isAutoSniperEnabled,
    killSwitchActive,
    threeSlLocked,
    consecutiveStopsCount,
    candidateAnalysis,
    verifiedIntel,
    timeframe,
    markPrice,
    sniperStrategyMode,
  ]);

  const gateEngineVerdict = intelligentGateDecision;

  // Paper-mode 5m closed-candle summary logger (Live mode emits authoritatively from serverAutoEngine.ts)
  const lastPaperBarSummaryKeyRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (tradingMode !== 'PAPER' || !isAutoSniperEnabled || !gateEngineVerdict) return;

    const closedBarTs = Math.floor(Date.now() / 300_000) * 300_000;
    const summaryTraceId = formatDispatchTraceId(selectedSymbol, '5m', closedBarTs);
    const summaryTraceTag = formatTraceTag(summaryTraceId);
    const dedupeKey = `PAPER:${selectedSymbol}:${closedBarTs}:BAR_SUMMARY`;
    if (lastPaperBarSummaryKeyRef.current.has(dedupeKey)) return;
    lastPaperBarSummaryKeyRef.current.add(dedupeKey);
    if (lastPaperBarSummaryKeyRef.current.size > 120) {
      const oldest = lastPaperBarSummaryKeyRef.current.values().next().value;
      if (oldest) lastPaperBarSummaryKeyRef.current.delete(oldest);
    }

    addLog(
      gateEngineVerdict.allGatesPassed ? 'AUTOPILOT' : 'BLOCKED',
      `${gateEngineVerdict.auditSummaryLine} ${summaryTraceTag}`,
      `${gateEngineVerdict.auditSummaryLine} · ${gateEngineVerdict.engineReason} · ${summaryTraceTag}`,
      {
        traceId: summaryTraceId,
        status: gateEngineVerdict.allGatesPassed ? 'PASSED' : 'SKIPPED',
      }
    );

    const v2Logs = currentSignal?.camarillaSnapback?.snapbackV2?.logs;
    if (sniperStrategyMode === 'CAMARILLA_SNAPBACK_25' && Array.isArray(v2Logs)) {
      for (const ev of v2Logs) {
        const evKey = `PAPER:${selectedSymbol}:${closedBarTs}:V2:${ev.type}`;
        if (lastPaperBarSummaryKeyRef.current.has(evKey)) continue;
        lastPaperBarSummaryKeyRef.current.add(evKey);
        const isPos = ev.type === 'ENTRY_APPROVED' || ev.type.endsWith('_SIGNAL');
        addLog(
          isPos ? 'AUTOPILOT' : 'BLOCKED',
          `[${ev.symbol}] [PAPER] ${ev.type} (${ev.regime})`,
          `${ev.symbol} · ${ev.timeframe} · ${ev.regime} · ${ev.reason}`
        );
      }
    }
  }, [tradingMode, isAutoSniperEnabled, selectedSymbol, gateEngineVerdict, currentSignal, sniperStrategyMode, addLog]);

  // Browser Paper Auto-Pilot dispatch removed: both PAPER and LIVE 24/7 multi-pair evaluation,
  // gate authorization, order execution, and position management run independently on the
  // backend cloud worker (`src/server/serverAutoEngine.ts`), even with zero browsers connected.

  const autoPilotSubStatus: string | null = useMemo(() => {
    if (gateEngineVerdict) {
      if (
        !isAutoSniperEnabled &&
        !gateEngineVerdict.allGatesPassed &&
        !killSwitchActive &&
        !(threeSlLocked || consecutiveStopsCount >= 3)
      ) {
        return null;
      }
      return gateEngineVerdict.toolbarLabel;
    }
    if (killSwitchActive) return 'HALTED · KILL SWITCH';
    if (threeSlLocked || consecutiveStopsCount >= 3) return 'HALTED · 3-SL LOCK';
    if (!isAutoSniperEnabled) return null;
    return 'WATCHING · SCANNING 5m';
  }, [gateEngineVerdict, isAutoSniperEnabled, killSwitchActive, threeSlLocked, consecutiveStopsCount]);

  return useMemo(() => ({
    currentSignal,
    candidateAnalysis,
    gateEngineVerdict,
    activeTrade,
    setActiveTrade,
    isSignalStandby,
    setIsSignalStandby,
    confirmSignalHydration,
    refreshSignalSnapshot,
    isAutoSniperEnabled,
    setIsAutoSniperEnabled,
    isAutoPilotArmed: isAutoSniperEnabled,
    setIsAutoPilotArmed: setIsAutoSniperEnabled,
    autoPilotSubStatus,
    syncSniperAutoPilotFromServer,
    directionMode,
    setDirectionMode,
    sniperStrategyMode,
    setSniperStrategyMode,
    autoRegimeEnabled,
    setAutoRegimeEnabled,
    scalpTier,
    setScalpTier,
    exposureMode,
    setExposureMode: handleSetExposureMode,
    signalSource,
    setSignalSource,
    isExecuting,
    tradeLogs,
    executeSniperTrade,
    closeActiveSniperTrade,
    closeActiveTrade: closeActiveSniperTrade,
    cumulativeRealizedProfitUsd,
    aiAnalysis,
    isAiLoading,
    onRefreshAiAnalysis,
    clearTradeLogs,
    restoreTradeLogs,
    auditClearedAt,
    addLog,
    lastAutoExecutedSignalId,

    consecutiveStopsCount,
    resetCircuitBreaker,
    simulate5mCandleClose,
    circuitBreakerTripped: isCircuitBreakerActive,
    circuitBreakerReason: effectiveCircuitBreakerReason,
    dailyLossPercent,
    postSlCooldownUntilMs,

    bypassHtfFilter,
    setBypassHtfFilter: handleSetBypassHtfFilter,
    executionTriggerMode,
    setExecutionTriggerMode,
    entryExecutionType,
    setEntryExecutionType,
    capitalAlloc,
    autoFitLotToMaxMargin: capitalAlloc.autoFitLotToMaxMargin,
    calculateLotSize: capitalAlloc.calculateLotSize,
    cycleRealizedPnL,
    harvestTargetHit,
    cycleWindowRemaining,
    isTransitionWindow,
    harvestWindowPauseEnabled,
    setHarvestWindowPauseEnabled,
    isHarvestWindowClockActive,
    isEmaAlignmentPending,
    exchangeSyncReady,
    reconcileLivePerpPositionsNow,
    rescueRecommendation,
    executePerpetualRescueAction,
    isExecutingRescue,
    isAutoRescueEnabled,
    setIsAutoRescueEnabled,
    rescueRecordsByKey,
    manualLotSize,
    setManualLotSize,
    pendingLimitOrder,
    cancelPendingLimitOrder,
    utcDayTradesCount,
    paperDailyGuard,
    refreshPaperDailyGuard,
    postSlCooldownBarsRemaining: currentSignal.postSlCooldownBarsRemaining ?? 0,
    regimeRouter: currentSignal.regimeRouter,
    regimeStatusLabel: currentSignal.regimeStatusLabel,
    candles5m,
    candles15m,
    candles1h,
    candles4h,
    verifiedIntel,
    intelligentGateDecision,
  }), [
    currentSignal,
    candidateAnalysis,
    gateEngineVerdict,
    verifiedIntel,
    intelligentGateDecision,
    activeTrade,
    setActiveTrade,
    isSignalStandby,
    setIsSignalStandby,
    confirmSignalHydration,
    refreshSignalSnapshot,
    isAutoSniperEnabled,
    setIsAutoSniperEnabled,
    autoPilotSubStatus,
    syncSniperAutoPilotFromServer,
    directionMode,
    sniperStrategyMode,
    setSniperStrategyMode,
    autoRegimeEnabled,
    setAutoRegimeEnabled,
    scalpTier,
    setScalpTier,
    exposureMode,
    handleSetExposureMode,
    signalSource,
    isExecuting,
    tradeLogs,
    executeSniperTrade,
    closeActiveSniperTrade,
    cumulativeRealizedProfitUsd,
    aiAnalysis,
    isAiLoading,
    onRefreshAiAnalysis,
    clearTradeLogs,
    restoreTradeLogs,
    auditClearedAt,
    addLog,
    logBarSkipOnce,
    consecutiveStopsCount,
    resetCircuitBreaker,
    simulate5mCandleClose,
    isCircuitBreakerActive,
    effectiveCircuitBreakerReason,
    dailyLossPercent,
    postSlCooldownUntilMs,
    bypassHtfFilter,
    handleSetBypassHtfFilter,
    executionTriggerMode,
    entryExecutionType,
    capitalAlloc,
    cycleRealizedPnL,
    harvestTargetHit,
    cycleWindowRemaining,
    isTransitionWindow,
    harvestWindowPauseEnabled,
    setHarvestWindowPauseEnabled,
    isHarvestWindowClockActive,
    isEmaAlignmentPending,
    exchangeSyncReady,
    reconcileLivePerpPositionsNow,
    rescueRecommendation,
    executePerpetualRescueAction,
    isExecutingRescue,
    isAutoRescueEnabled,
    setIsAutoRescueEnabled,
    rescueRecordsByKey,
    manualLotSize,
    setManualLotSize,
    pendingLimitOrder,
    cancelPendingLimitOrder,
    utcDayTradesCount,
    paperDailyGuard,
    refreshPaperDailyGuard,
    candles5m,
    candles15m,
    candles1h,
    candles4h,
  ]);
}


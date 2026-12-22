import {
  formatLadderPriceValue,
  isSlStrictlyBeyondEntry,
  type ProfitLadderResult,
  type ProfitLadderSide,
  type ProfitLadderStrategyType,
  type StopLossSyncStatus,
} from './profitLadder.ts';
import {
  getPairSpec,
  normalizePairSpecKey,
  roundPriceToPairTick,
} from './pairSpecs.ts';

export type ProfitLadderStageKey = 'INITIAL' | 'TP1_BE' | 'TP2_LOCK' | 'RUNNER_9EMA';

export function formatDurationMMSS(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

/**
 * Validates that a candidate price is within a sane ratio band (0.4x..2.5x)
 * relative to the live mark price so stale cross-pair prices never leak in.
 */
export function isPriceInScale(px: number, rawMarkRef: number): boolean {
  if (!Number.isFinite(px) || px <= 0) return false;
  if (!(rawMarkRef > 0)) return true;
  const ratio = px / rawMarkRef;
  return ratio >= 0.4 && ratio <= 2.5;
}

/**
 * Validates that a candidate Stop Loss lies strictly on the risk side of Entry
 * and within a sane scale ratio relative to Entry.
 */
export function isValidRiskSideSl(
  px: number,
  entryPrice: number,
  side: ProfitLadderSide
): boolean {
  return (
    Number.isFinite(px) &&
    px > 0 &&
    entryPrice > 0 &&
    px / entryPrice >= 0.4 &&
    px / entryPrice <= 2.5 &&
    (side === 'SHORT' ? px > entryPrice : px < entryPrice)
  );
}

export function resolveEffectiveEntryPrice(params: {
  limitEntryPrice?: number;
  entryPrice: number;
  positionEntryPrice?: number;
  safePairMarkPrice: number;
  rawMarkRef: number;
  canonicalSymbol: string;
}): { effectiveEntryPrice: number; hasExplicitCockpitEntry: boolean } {
  const {
    limitEntryPrice,
    entryPrice,
    positionEntryPrice = 0,
    safePairMarkPrice,
    rawMarkRef,
    canonicalSymbol,
  } = params;

  const hasExplicitCockpitEntry =
    typeof limitEntryPrice === 'number' && isPriceInScale(limitEntryPrice, rawMarkRef);

  if (hasExplicitCockpitEntry) {
    return {
      effectiveEntryPrice: roundPriceToPairTick(limitEntryPrice!, canonicalSymbol),
      hasExplicitCockpitEntry: true,
    };
  }
  if (isPriceInScale(entryPrice, rawMarkRef)) {
    return {
      effectiveEntryPrice: roundPriceToPairTick(entryPrice, canonicalSymbol),
      hasExplicitCockpitEntry: false,
    };
  }
  if (positionEntryPrice > 0 && isPriceInScale(positionEntryPrice, rawMarkRef)) {
    return {
      effectiveEntryPrice: roundPriceToPairTick(positionEntryPrice, canonicalSymbol),
      hasExplicitCockpitEntry: false,
    };
  }
  return {
    effectiveEntryPrice:
      safePairMarkPrice > 0
        ? safePairMarkPrice
        : roundPriceToPairTick(
            Number.isFinite(entryPrice) && entryPrice > 0 ? entryPrice : 1,
            canonicalSymbol
          ),
    hasExplicitCockpitEntry: false,
  };
}

export function resolveEffectiveInitialStopLoss(params: {
  effectiveIsTradeActive: boolean;
  persistedInitialSl?: number | null;
  initialStopLoss?: number;
  stopLoss: number;
  stopLossPrice?: number;
  hasExplicitCockpitSl: boolean;
  positionStopLoss?: number;
  effectiveEntryPrice: number;
  side: ProfitLadderSide;
  canonicalSymbol: string;
}): number {
  const {
    effectiveIsTradeActive,
    persistedInitialSl,
    initialStopLoss,
    stopLoss,
    stopLossPrice,
    hasExplicitCockpitSl,
    positionStopLoss = 0,
    effectiveEntryPrice,
    side,
    canonicalSymbol,
  } = params;
  const pairSpec = getPairSpec(canonicalSymbol);

  if (
    effectiveIsTradeActive &&
    persistedInitialSl &&
    isValidRiskSideSl(persistedInitialSl, effectiveEntryPrice, side)
  ) {
    return roundPriceToPairTick(persistedInitialSl, canonicalSymbol);
  }
  if (
    typeof initialStopLoss === 'number' &&
    isValidRiskSideSl(initialStopLoss, effectiveEntryPrice, side)
  ) {
    return roundPriceToPairTick(initialStopLoss, canonicalSymbol);
  }
  if (isValidRiskSideSl(Number(stopLoss || 0), effectiveEntryPrice, side)) {
    return roundPriceToPairTick(Number(stopLoss), canonicalSymbol);
  }
  if (
    hasExplicitCockpitSl &&
    typeof stopLossPrice === 'number' &&
    isValidRiskSideSl(stopLossPrice, effectiveEntryPrice, side)
  ) {
    return roundPriceToPairTick(stopLossPrice, canonicalSymbol);
  }
  if (effectiveIsTradeActive && isValidRiskSideSl(positionStopLoss, effectiveEntryPrice, side)) {
    return roundPriceToPairTick(positionStopLoss, canonicalSymbol);
  }

  const defaultDist = Math.max(effectiveEntryPrice * 0.0045, pairSpec.tickSize);
  return roundPriceToPairTick(
    Math.max(
      pairSpec.tickSize,
      side === 'SHORT'
        ? effectiveEntryPrice + defaultDist
        : effectiveEntryPrice - defaultDist
    ),
    canonicalSymbol
  );
}

export function resolveLiveExchangeSl(params: {
  effectiveIsTradeActive: boolean;
  strategyType: ProfitLadderStrategyType;
  serverConfirmedSl?: number | null;
  positionExchangeSl?: number | null;
  confirmedSlForSymbol?: number | null;
  rawMarkRef: number;
  canonicalSymbol: string;
}): number | null {
  const {
    effectiveIsTradeActive,
    strategyType,
    serverConfirmedSl = 0,
    positionExchangeSl = 0,
    confirmedSlForSymbol = 0,
    rawMarkRef,
    canonicalSymbol,
  } = params;

  if (!effectiveIsTradeActive || strategyType === 'OPTIONS') return null;

  const srv = Number(serverConfirmedSl || 0);
  if (isPriceInScale(srv, rawMarkRef)) {
    return roundPriceToPairTick(srv, canonicalSymbol);
  }
  const posEx = Number(positionExchangeSl || 0);
  if (isPriceInScale(posEx, rawMarkRef)) {
    return roundPriceToPairTick(posEx, canonicalSymbol);
  }
  const symEx = Number(confirmedSlForSymbol || 0);
  if (symEx > 0 && isPriceInScale(symEx, rawMarkRef)) {
    return roundPriceToPairTick(symEx, canonicalSymbol);
  }
  return null;
}

export function resolveStopLossSyncStatus(params: {
  effectiveIsTradeActive: boolean;
  executionMode: string;
  serverSyncStatus?: string | null;
  liveExchangeSl: number | null;
}): StopLossSyncStatus {
  const { effectiveIsTradeActive, executionMode, serverSyncStatus, liveExchangeSl } = params;
  if (!effectiveIsTradeActive || executionMode !== 'LIVE') return 'SYNCED';
  if (
    serverSyncStatus === 'SYNCED' ||
    serverSyncStatus === 'SYNCING' ||
    serverSyncStatus === 'RETRYING' ||
    serverSyncStatus === 'FAILED' ||
    serverSyncStatus === 'RECONCILING'
  ) {
    return serverSyncStatus;
  }
  return liveExchangeSl && liveExchangeSl > 0 ? 'SYNCED' : 'SYNCING';
}

export function resolveEffectiveMonotonicActiveSl(params: {
  effectiveIsTradeActive: boolean;
  executionMode: string;
  liveExchangeSl: number | null;
  activeStopLoss?: number;
  hasExplicitCockpitSl: boolean;
  stopLossPrice?: number;
  effectiveInitialStopLoss: number;
  effectiveEntryPrice: number;
  persistedLockedStopLoss?: number | null;
  side: ProfitLadderSide;
  canonicalSymbol: string;
}): number {
  const {
    effectiveIsTradeActive,
    executionMode,
    liveExchangeSl,
    activeStopLoss,
    hasExplicitCockpitSl,
    stopLossPrice,
    effectiveInitialStopLoss,
    effectiveEntryPrice,
    persistedLockedStopLoss = 0,
    side,
    canonicalSymbol,
  } = params;

  if (!effectiveIsTradeActive) return effectiveInitialStopLoss;
  if (executionMode === 'LIVE' && liveExchangeSl && liveExchangeSl > 0) {
    return liveExchangeSl;
  }

  const rawIncoming = Number(
    typeof activeStopLoss === 'number' && activeStopLoss > 0
      ? activeStopLoss
      : hasExplicitCockpitSl
      ? stopLossPrice
      : effectiveInitialStopLoss || 0
  );
  const incomingValid =
    Number.isFinite(rawIncoming) &&
    rawIncoming > 0 &&
    effectiveEntryPrice > 0 &&
    rawIncoming / effectiveEntryPrice >= 0.4 &&
    rawIncoming / effectiveEntryPrice <= 2.5;
  const incomingSl = incomingValid
    ? roundPriceToPairTick(rawIncoming, canonicalSymbol)
    : effectiveInitialStopLoss;

  const lockedSl = Number(persistedLockedStopLoss || 0);
  const lockedValid =
    lockedSl > 0 &&
    effectiveEntryPrice > 0 &&
    lockedSl / effectiveEntryPrice >= 0.4 &&
    lockedSl / effectiveEntryPrice <= 2.5;

  if (lockedValid && incomingSl > 0) {
    return side === 'LONG' ? Math.max(lockedSl, incomingSl) : Math.min(lockedSl, incomingSl);
  }
  return lockedValid ? lockedSl : incomingSl;
}

export function resolveCurrentLadderStage(highestAchievedStep: number): ProfitLadderStageKey {
  if (highestAchievedStep >= 3) return 'RUNNER_9EMA';
  if (highestAchievedStep === 2) return 'TP2_LOCK';
  if (highestAchievedStep === 1) return 'TP1_BE';
  return 'INITIAL';
}

export function shouldAttemptLiveCatchUpSlSync(params: {
  targetSl: number;
  currentConfirmedSl: number;
  side: ProfitLadderSide;
  tickSize: number;
  markPrice: number;
  highestAchievedStep: number;
  highestStageReached: number;
  stopLossSyncStatus: StopLossSyncStatus;
  pctTrailActive?: boolean;
  isRunnerActive?: boolean;
}): boolean {
  const {
    targetSl,
    currentConfirmedSl,
    side,
    tickSize,
    markPrice,
    highestAchievedStep,
    highestStageReached,
    stopLossSyncStatus,
    pctTrailActive = false,
    isRunnerActive = false,
  } = params;

  const isTighterThanConfirmed =
    side === 'LONG'
      ? targetSl > currentConfirmedSl + tickSize * 0.5
      : targetSl < currentConfirmedSl - tickSize * 0.5;
  const isProtectiveSideOfMark =
    markPrice > 0
      ? side === 'LONG'
        ? targetSl < markPrice
        : targetSl > markPrice
      : true;

  const stageAdvanced = highestAchievedStep > highestStageReached;
  const trailMeaningfulTighten =
    (pctTrailActive || isRunnerActive) &&
    (side === 'LONG'
      ? targetSl > currentConfirmedSl + Math.max(tickSize, markPrice * 0.0003)
      : targetSl < currentConfirmedSl - Math.max(tickSize, markPrice * 0.0003));

  return Boolean(
    isTighterThanConfirmed &&
      isProtectiveSideOfMark &&
      (stageAdvanced || trailMeaningfulTighten) &&
      stopLossSyncStatus !== 'SYNCING' &&
      stopLossSyncStatus !== 'RETRYING'
  );
}

export function shouldPushPaperSlToPosition(
  existingPosSl: number,
  syncedSl: number,
  side: ProfitLadderSide,
  tickSize: number
): boolean {
  if (!(syncedSl > 0)) return false;
  if (!(existingPosSl > 0)) return true;
  return side === 'LONG'
    ? syncedSl > existingPosSl + tickSize * 0.5
    : syncedSl < existingPosSl - tickSize * 0.5;
}

export function resolveUnifiedDisplaySl(params: {
  effectiveIsTradeActive: boolean;
  executionMode: string;
  liveExchangeSl: number | null;
  hasExplicitCockpitSl: boolean;
  effectiveInitialStopLoss: number;
  confirmedSlForSymbol: number | null;
  ladderActiveOrStopSl: number;
  canonicalSymbol: string;
}): number {
  const {
    effectiveIsTradeActive,
    executionMode,
    liveExchangeSl,
    hasExplicitCockpitSl,
    effectiveInitialStopLoss,
    confirmedSlForSymbol,
    ladderActiveOrStopSl,
    canonicalSymbol,
  } = params;

  if (effectiveIsTradeActive && executionMode === 'LIVE' && liveExchangeSl && liveExchangeSl > 0) {
    return liveExchangeSl;
  }
  if (hasExplicitCockpitSl && !effectiveIsTradeActive) {
    return effectiveInitialStopLoss;
  }
  if (effectiveIsTradeActive && confirmedSlForSymbol && confirmedSlForSymbol > 0) {
    return roundPriceToPairTick(confirmedSlForSymbol, canonicalSymbol);
  }
  return roundPriceToPairTick(ladderActiveOrStopSl, canonicalSymbol);
}

export function resolveUnifiedProtectedSlLabel(params: {
  effectiveIsTradeActive: boolean;
  ladder: Pick<ProfitLadderResult, 'protectedSlLabel' | 'isRunnerActive' | 'highestStageReached' | 'pctTrailActive' | 'trailingStopOffsetPct'>;
  isStrictlyBeProtected: boolean;
  currentStage: ProfitLadderStageKey;
  executionMode: string;
  liveExchangeSl: number | null;
  unifiedDisplaySl: number;
  canonicalSymbol: string;
}): string {
  const {
    effectiveIsTradeActive,
    ladder,
    isStrictlyBeProtected,
    currentStage,
    executionMode,
    liveExchangeSl,
    unifiedDisplaySl,
    canonicalSymbol,
  } = params;

  if (!effectiveIsTradeActive) return ladder.protectedSlLabel;
  if (isStrictlyBeProtected) {
    const pctTag =
      ladder.pctTrailActive && (ladder.trailingStopOffsetPct ?? 0) > 0
        ? `${Number(ladder.trailingStopOffsetPct).toFixed(2)}% TRAIL · `
        : '';
    if (ladder.isRunnerActive || ladder.highestStageReached >= 3) {
      return `PROTECTED BY ${pctTag}9-EMA TRAIL SL · $${formatLadderPriceValue(unifiedDisplaySl, canonicalSymbol)}`;
    }
    if (currentStage === 'TP2_LOCK') {
      return `PROTECTED BY ${pctTag}TP1 LOCKED SL · $${formatLadderPriceValue(unifiedDisplaySl, canonicalSymbol)}`;
    }
    if (ladder.pctTrailActive && (ladder.trailingStopOffsetPct ?? 0) > 0) {
      return `PROTECTED BY ${Number(ladder.trailingStopOffsetPct).toFixed(2)}% TRAIL SL · $${formatLadderPriceValue(unifiedDisplaySl, canonicalSymbol)}`;
    }
    return `PROTECTED BY BE+FEES SL · $${formatLadderPriceValue(unifiedDisplaySl, canonicalSymbol)}`;
  }
  if (executionMode === 'LIVE' && liveExchangeSl && liveExchangeSl > 0) {
    return `EXCHANGE SL ACTIVE · $${formatLadderPriceValue(liveExchangeSl, canonicalSymbol)}`;
  }
  if (executionMode === 'LIVE') {
    return `AWAITING EXCHANGE SL SYNC · $${formatLadderPriceValue(unifiedDisplaySl, canonicalSymbol)}`;
  }
  return `PROTECTED BY INITIAL SL · $${formatLadderPriceValue(unifiedDisplaySl, canonicalSymbol)}`;
}

export function computeContinuumGeometry(
  continuumPositionPct: number,
  isDrawdown: boolean
): {
  entryAnchorPct: number;
  markerLeftPct: number;
  fillLeftPct: number;
  fillWidthPct: number;
} {
  const entryAnchorPct = 25;
  const markerLeftPct = continuumPositionPct;
  const fillLeftPct = isDrawdown ? markerLeftPct : entryAnchorPct;
  const fillWidthPct = isDrawdown
    ? Math.max(0, entryAnchorPct - markerLeftPct)
    : Math.max(0, markerLeftPct - entryAnchorPct);
  return { entryAnchorPct, markerLeftPct, fillLeftPct, fillWidthPct };
}

export function matchesCanonicalPositionSymbol(
  rawSym: string | undefined | null,
  canonicalSymbol: string
): boolean {
  const upper = String(rawSym || '').toUpperCase();
  if (!upper || upper.startsWith('C-') || upper.startsWith('P-')) return false;
  return normalizePairSpecKey(upper) === canonicalSymbol;
}

export { isSlStrictlyBeyondEntry };

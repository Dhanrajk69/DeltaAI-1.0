import { useEffect, useMemo, useRef, useState } from 'react';
import type { OptionStrategyPosition } from '../types';
import { useControlState } from '../context/ControlStateContext';
import {
  calculateProfitLadder,
  isSlStrictlyBeyondEntry,
  type ProfitLadderResult,
  type ProfitLadderSide,
  type ProfitLadderStrategyType,
  type StopLossSyncStatus,
} from '../utils/profitLadder';
import {
  computeContinuumGeometry,
  isPriceInScale,
  matchesCanonicalPositionSymbol,
  resolveCurrentLadderStage,
  resolveEffectiveEntryPrice,
  resolveEffectiveInitialStopLoss,
  resolveEffectiveMonotonicActiveSl,
  resolveLiveExchangeSl,
  resolveStopLossSyncStatus,
  resolveUnifiedDisplaySl,
  resolveUnifiedProtectedSlLabel,
  shouldAttemptLiveCatchUpSlSync,
  shouldPushPaperSlToPosition,
  type ProfitLadderStageKey,
} from '../utils/profitLadderHelpers';
import { deriveDualCurrencyPnl } from '../utils/formatters';
import {
  useGlobalTrading,
  roundToDeltaTickSize,
  normalizePairKey,
  getPairSpec,
  roundPriceToPairTick,
  getSideColorClasses,
} from '../context/GlobalTradingContext';
import { usePortfolio } from '../context/PortfolioContext';
import {
  clampStrategyAutoHedgeTriggerR,
  normalizeStrategyContextId,
} from '../utils/strategyContext';

/**
 * Throttles high-frequency WebSocket tick props (e.g. 31ms markPrice / UPNL)
 * to a calm 250ms cadence so the Profit Ladder never jitters or thrashes layout.
 * Immediately flushes without delay whenever `resetKey` (e.g. selected pair) changes.
 */
export function useThrottledValue<T>(value: T, intervalMs = 250, resetKey?: string): T {
  const [throttled, setThrottled] = useState<T>(value);
  const lastUpdatedRef = useRef<number>(Date.now());
  const latestValueRef = useRef<T>(value);
  const prevResetKeyRef = useRef<string | undefined>(resetKey);
  latestValueRef.current = value;

  useEffect(() => {
    if (prevResetKeyRef.current !== resetKey) {
      prevResetKeyRef.current = resetKey;
      lastUpdatedRef.current = Date.now();
      setThrottled(value);
      return;
    }
    const now = Date.now();
    const elapsed = now - lastUpdatedRef.current;
    if (elapsed >= intervalMs) {
      lastUpdatedRef.current = now;
      setThrottled(value);
      return;
    }
    const timer = window.setTimeout(() => {
      lastUpdatedRef.current = Date.now();
      setThrottled(latestValueRef.current);
    }, intervalMs - elapsed);
    return () => window.clearTimeout(timer);
  }, [value, intervalMs, resetKey]);

  if (prevResetKeyRef.current !== resetKey) {
    return value;
  }

  return throttled;
}

export interface UseProfitLadderSyncParams {
  side: ProfitLadderSide;
  entryPrice: number;
  initialStopLoss?: number;
  stopLoss: number;
  limitEntryPrice?: number;
  stopLossPrice?: number;
  activeStopLoss?: number;
  markPrice: number;
  size: number;
  contracts?: number;
  strategyType: ProfitLadderStrategyType;
  symbol?: string;
  activePositionSymbol?: string;
  isTradeActive?: boolean;
  unrealizedPnlUsd?: number;
  optionPosition?: OptionStrategyPosition | null;
  maxProfitUsd?: number;
  maxRiskUsd?: number;
  hitFlags?: [boolean, boolean, boolean, boolean];
  usdInrRate?: number;
  currencyPrefix?: string;
  netBreakevenPrice?: number;
  totalFrictionUsd?: number;
  ema9_5m?: number;
  ema21_5m?: number;
  atr5m?: number;
  earlyBeArmed?: boolean;
  strategyTargetUsd?: number;
  extendedRunnerEnabled?: boolean;
  collapsibleSteps?: boolean;
  defaultStepsExpanded?: boolean;
}

export interface ProfitLadderSyncViewModel {
  ladder: ProfitLadderResult;
  canonicalSymbol: string;
  pairSpec: ReturnType<typeof getPairSpec>;
  isMicro15Strategy: boolean;
  effectiveAutoHedgeTriggerR: number;
  setAutoHedgeTriggerR: (val: number) => void;
  trailingStopOffsetPct: number;
  setTrailingStopOffsetPct: (val: number) => Promise<boolean>;
  autoHedgeShieldArmed: boolean;
  executionMode: string;
  effectiveIsTradeActive: boolean;
  effectiveEntryPrice: number;
  effectiveInitialStopLoss: number;
  safePairMarkPrice: number;
  throttledMarkPrice: number;
  liveExchangeSl: number | null;
  intendedStopLossFromServer: number | null;
  stopLossSyncStatus: StopLossSyncStatus;
  stopLossSyncError: string | null;
  unifiedDisplaySl: number;
  unifiedProtectedSlLabel: string;
  isStrictlyBeProtected: boolean;
  currentActiveSl: number;
  currentStage: ProfitLadderStageKey;
  elapsedSeconds: number;
  isShort: boolean;
  liveDualPnl: ReturnType<typeof deriveDualCurrencyPnl>;
  sideColors: ReturnType<typeof getSideColorClasses>;
  sizingModeText: string;
  entryAnchorPct: number;
  markerLeftPct: number;
  fillLeftPct: number;
  fillWidthPct: number;
  stepsExpanded: boolean;
  setStepsExpanded: React.Dispatch<React.SetStateAction<boolean>>;
}

export function useProfitLadderSync(params: UseProfitLadderSyncParams): ProfitLadderSyncViewModel {
  const {
    side,
    entryPrice,
    initialStopLoss,
    stopLoss,
    limitEntryPrice,
    stopLossPrice,
    activeStopLoss,
    markPrice,
    size,
    contracts,
    strategyType,
    symbol,
    activePositionSymbol,
    isTradeActive = false,
    unrealizedPnlUsd,
    optionPosition = null,
    maxProfitUsd,
    maxRiskUsd,
    hitFlags,
    usdInrRate = 85.0,
    currencyPrefix = '$',
    netBreakevenPrice,
    totalFrictionUsd,
    ema9_5m,
    ema21_5m,
    atr5m,
    earlyBeArmed = false,
    strategyTargetUsd,
    extendedRunnerEnabled,
    collapsibleSteps = false,
    defaultStepsExpanded = true,
  } = params;

  const [stepsExpanded, setStepsExpanded] = useState<boolean>(
    collapsibleSteps ? defaultStepsExpanded : true
  );
  useEffect(() => {
    if (!collapsibleSteps) {
      setStepsExpanded(true);
    }
  }, [collapsibleSteps]);

  const { autoHedgeShieldArmed, sniperStrategyMode, strategyTargets } = useControlState();
  const { positions, updatePositionStopLoss } = usePortfolio();
  const {
    modifyLiveStopLoss,
    executionMode,
    setActiveStopLoss,
    getConfirmedStopLossForSymbol,
    getLockedLadderState,
    updateLockedLadderState,
    autoHedgeTriggerR,
    setAutoHedgeTriggerR,
    trailingStopOffsetPct,
    setTrailingStopOffsetPct,
    serverProfitLadderState,
  } = useGlobalTrading();

  const isMicro15Strategy =
    strategyType === 'PERP_MICRO_15' ||
    normalizeStrategyContextId(sniperStrategyMode) === 'EMA_9_21_MOMENTUM_5M';
  const effectiveAutoHedgeTriggerR = clampStrategyAutoHedgeTriggerR(
    autoHedgeTriggerR,
    isMicro15Strategy ? 'EMA_9_21_MOMENTUM_5M' : sniperStrategyMode
  );

  const canonicalSymbol = normalizePairKey(symbol || 'BTCUSD');
  const pairSpec = getPairSpec(canonicalSymbol);

  const matchingOpenPerpPosition = useMemo(() => {
    if (strategyType === 'OPTIONS') return null;
    return (
      (Array.isArray(positions) ? positions : []).find((p) => {
        const rawSym = String(p.product_symbol || p.rawSymbol || p.symbol || '');
        const hasQty = Math.abs(Number(p.size ?? 0)) > 0 || Math.abs(Number(p.contracts ?? 0)) > 0;
        return hasQty && matchesCanonicalPositionSymbol(rawSym, canonicalSymbol);
      }) || null
    );
  }, [positions, canonicalSymbol, strategyType]);

  const activePositionSymbolMatches =
    !activePositionSymbol || normalizePairKey(activePositionSymbol) === canonicalSymbol;

  const effectiveIsTradeActive = useMemo(() => {
    if (!isTradeActive) return false;
    if (strategyType === 'OPTIONS') return true;
    if (!activePositionSymbolMatches) return false;
    if (executionMode === 'LIVE' && Array.isArray(positions) && !matchingOpenPerpPosition) {
      return false;
    }
    return true;
  }, [isTradeActive, strategyType, activePositionSymbolMatches, executionMode, positions, matchingOpenPerpPosition]);

  const hit0 = Boolean(effectiveIsTradeActive && hitFlags?.[0]);
  const hit1 = Boolean(effectiveIsTradeActive && hitFlags?.[1]);
  const hit2 = Boolean(effectiveIsTradeActive && hitFlags?.[2]);
  const hit3 = Boolean(effectiveIsTradeActive && hitFlags?.[3]);

  const throttledMarkPrice = useThrottledValue(markPrice, 250, canonicalSymbol);
  const throttledUnrealizedPnlUsd = useThrottledValue(
    effectiveIsTradeActive ? unrealizedPnlUsd : 0,
    250,
    canonicalSymbol
  );

  const rawMarkRef =
    Number.isFinite(markPrice) && markPrice > 0
      ? markPrice
      : Number(matchingOpenPerpPosition?.markPrice || 0);
  const safePairMarkPrice =
    Number.isFinite(throttledMarkPrice) && throttledMarkPrice > 0
      ? roundPriceToPairTick(throttledMarkPrice, canonicalSymbol)
      : roundPriceToPairTick(Number(matchingOpenPerpPosition?.markPrice || 0), canonicalSymbol);

  const { effectiveEntryPrice } = useMemo(
    () =>
      resolveEffectiveEntryPrice({
        limitEntryPrice,
        entryPrice,
        positionEntryPrice: effectiveIsTradeActive
          ? Number(matchingOpenPerpPosition?.entryPrice ?? matchingOpenPerpPosition?.entry_price ?? 0)
          : 0,
        safePairMarkPrice,
        rawMarkRef,
        canonicalSymbol,
      }),
    [limitEntryPrice, entryPrice, effectiveIsTradeActive, matchingOpenPerpPosition, safePairMarkPrice, rawMarkRef, canonicalSymbol]
  );

  const persistedLockedState =
    effectiveIsTradeActive && symbol && effectiveEntryPrice > 0
      ? getLockedLadderState(canonicalSymbol, side, effectiveEntryPrice)
      : null;

  const hasExplicitCockpitSl =
    typeof stopLossPrice === 'number' && isPriceInScale(stopLossPrice, rawMarkRef);

  const effectiveInitialStopLoss = useMemo(
    () =>
      resolveEffectiveInitialStopLoss({
        effectiveIsTradeActive,
        persistedInitialSl: persistedLockedState?.initialStopLoss,
        initialStopLoss,
        stopLoss,
        stopLossPrice,
        hasExplicitCockpitSl,
        positionStopLoss: Number(matchingOpenPerpPosition?.stopLoss || 0),
        effectiveEntryPrice,
        side,
        canonicalSymbol,
      }),
    [
      effectiveIsTradeActive,
      persistedLockedState?.initialStopLoss,
      initialStopLoss,
      stopLoss,
      stopLossPrice,
      hasExplicitCockpitSl,
      matchingOpenPerpPosition,
      effectiveEntryPrice,
      side,
      canonicalSymbol,
    ]
  );

  const confirmedSlForSymbol =
    effectiveIsTradeActive && canonicalSymbol ? getConfirmedStopLossForSymbol(canonicalSymbol) : null;

  const matchingServerLadder = useMemo(() => {
    if (!effectiveIsTradeActive || strategyType === 'OPTIONS' || !serverProfitLadderState?.symbol) {
      return null;
    }
    return normalizePairKey(String(serverProfitLadderState.symbol)) === canonicalSymbol
      ? serverProfitLadderState
      : null;
  }, [effectiveIsTradeActive, strategyType, serverProfitLadderState, canonicalSymbol]);

  const liveExchangeSl = useMemo(
    () =>
      resolveLiveExchangeSl({
        effectiveIsTradeActive,
        strategyType,
        serverConfirmedSl: matchingServerLadder?.liveExchangeStopLoss,
        positionExchangeSl:
          matchingOpenPerpPosition?.exchangeStopLoss ??
          (matchingOpenPerpPosition as any)?.stop_loss_price,
        confirmedSlForSymbol,
        rawMarkRef,
        canonicalSymbol,
      }),
    [
      effectiveIsTradeActive,
      strategyType,
      matchingServerLadder,
      matchingOpenPerpPosition,
      confirmedSlForSymbol,
      rawMarkRef,
      canonicalSymbol,
    ]
  );

  const intendedStopLossFromServer = useMemo(() => {
    const raw = Number(matchingServerLadder?.intendedStopLoss || 0);
    return isPriceInScale(raw, rawMarkRef) ? roundPriceToPairTick(raw, canonicalSymbol) : null;
  }, [matchingServerLadder, canonicalSymbol, rawMarkRef]);

  const stopLossSyncStatus = useMemo(
    () =>
      resolveStopLossSyncStatus({
        effectiveIsTradeActive,
        executionMode,
        serverSyncStatus: matchingServerLadder?.stopLossSyncStatus,
        liveExchangeSl,
      }),
    [effectiveIsTradeActive, executionMode, matchingServerLadder, liveExchangeSl]
  );

  const stopLossSyncError: string | null =
    effectiveIsTradeActive && executionMode === 'LIVE'
      ? (matchingServerLadder?.stopLossSyncError ?? null)
      : null;

  const effectiveMonotonicActiveSl = useMemo(
    () =>
      resolveEffectiveMonotonicActiveSl({
        effectiveIsTradeActive,
        executionMode,
        liveExchangeSl,
        activeStopLoss,
        hasExplicitCockpitSl,
        stopLossPrice,
        effectiveInitialStopLoss,
        effectiveEntryPrice,
        persistedLockedStopLoss: persistedLockedState?.lockedStopLoss,
        side,
        canonicalSymbol,
      }),
    [
      effectiveIsTradeActive,
      executionMode,
      liveExchangeSl,
      activeStopLoss,
      hasExplicitCockpitSl,
      stopLossPrice,
      effectiveInitialStopLoss,
      effectiveEntryPrice,
      persistedLockedState?.lockedStopLoss,
      side,
      canonicalSymbol,
    ]
  );

  const verifiedPersistedStage = useMemo(() => {
    if (!effectiveIsTradeActive) return 0;
    const rawStage = persistedLockedState?.highestStepReached ?? 0;
    if (
      executionMode === 'LIVE' &&
      (!liveExchangeSl || !isSlStrictlyBeyondEntry(side, liveExchangeSl, effectiveEntryPrice))
    ) {
      return 0;
    }
    return rawStage;
  }, [
    effectiveIsTradeActive,
    persistedLockedState?.highestStepReached,
    executionMode,
    liveExchangeSl,
    side,
    effectiveEntryPrice,
  ]);

  const ladder = useMemo(
    () =>
      calculateProfitLadder({
        side,
        entryPrice: effectiveEntryPrice,
        initialStopLoss: effectiveInitialStopLoss,
        initialRiskDistance: effectiveIsTradeActive ? persistedLockedState?.initialRiskDistance : undefined,
        stopLoss: effectiveInitialStopLoss,
        activeStopLoss: effectiveMonotonicActiveSl,
        intendedStopLoss: intendedStopLossFromServer,
        liveExchangeStopLoss: executionMode === 'LIVE' ? liveExchangeSl : null,
        stopLossSyncStatus,
        stopLossSyncError,
        requireExchangeSlConfirmation: executionMode === 'LIVE',
        size,
        contracts,
        markPrice: safePairMarkPrice,
        strategyType,
        symbol: canonicalSymbol,
        isTradeActive: effectiveIsTradeActive,
        unrealizedPnlUsd: effectiveIsTradeActive ? throttledUnrealizedPnlUsd : 0,
        optionPosition,
        maxProfitUsd,
        maxRiskUsd,
        hitFlags: [hit0, hit1, hit2, hit3],
        highestStageReached: verifiedPersistedStage,
        usdInrRate,
        currencyPrefix,
        netBreakevenPrice:
          netBreakevenPrice &&
          effectiveEntryPrice > 0 &&
          netBreakevenPrice / effectiveEntryPrice >= 0.5 &&
          netBreakevenPrice / effectiveEntryPrice <= 2.0
            ? netBreakevenPrice
            : undefined,
        totalFrictionUsd,
        ema9_5m,
        ema21_5m,
        atr5m,
        earlyBeArmed: Boolean(
          effectiveIsTradeActive &&
            earlyBeArmed &&
            (executionMode !== 'LIVE' || isSlStrictlyBeyondEntry(side, liveExchangeSl, effectiveEntryPrice))
        ),
        strategyTargetUsd,
        strategyTargetsConfig: strategyTargets,
        extendedRunnerEnabled:
          extendedRunnerEnabled ?? strategyTargets?.extendedRunnerEnabled ?? true,
        autoHedgeArmed: Boolean(autoHedgeShieldArmed),
        autoHedgeTriggerR: effectiveAutoHedgeTriggerR,
        trailingStopOffsetPct,
      }),
    [
      side,
      effectiveEntryPrice,
      effectiveInitialStopLoss,
      persistedLockedState?.initialRiskDistance,
      effectiveMonotonicActiveSl,
      executionMode,
      liveExchangeSl,
      size,
      contracts,
      safePairMarkPrice,
      strategyType,
      canonicalSymbol,
      effectiveIsTradeActive,
      throttledUnrealizedPnlUsd,
      optionPosition,
      maxProfitUsd,
      maxRiskUsd,
      hit0,
      hit1,
      hit2,
      hit3,
      verifiedPersistedStage,
      usdInrRate,
      currencyPrefix,
      netBreakevenPrice,
      totalFrictionUsd,
      ema9_5m,
      ema21_5m,
      atr5m,
      earlyBeArmed,
      strategyTargetUsd,
      extendedRunnerEnabled,
      strategyTargets,
      autoHedgeShieldArmed,
      effectiveAutoHedgeTriggerR,
      trailingStopOffsetPct,
      intendedStopLossFromServer,
      stopLossSyncStatus,
      stopLossSyncError,
    ]
  );

  const currentIntendedSl = ladder.intendedStopLoss || ladder.activeStopLoss || ladder.stopLoss;
  const currentActiveSl = executionMode === 'PAPER' ? currentIntendedSl : (ladder.activeStopLoss || ladder.stopLoss);
  const currentStage = resolveCurrentLadderStage(ladder.highestAchievedStep);

  const liveSlSyncAttemptsRef = useRef<{
    targetKey: string;
    attempts: number;
    lastAttemptAt: number;
    alerted: boolean;
  }>({
    targetKey: '',
    attempts: 0,
    lastAttemptAt: 0,
    alerted: false,
  });

  useEffect(() => {
    if (!effectiveIsTradeActive || !canonicalSymbol || !(effectiveEntryPrice > 0) || !(currentIntendedSl > 0)) return;
    if (strategyType === 'OPTIONS') return;

    if (executionMode === 'LIVE') {
      if (liveExchangeSl && liveExchangeSl > 0) {
        const verifiedStep = isSlStrictlyBeyondEntry(side, liveExchangeSl, effectiveEntryPrice)
          ? ladder.highestStageReached
          : 0;
        updateLockedLadderState({
          symbol: canonicalSymbol,
          side,
          entryPrice: effectiveEntryPrice,
          initialStopLoss: ladder.initialStopLoss,
          initialRiskDistance: ladder.initialRiskDistance,
          newlyReachedStep: verifiedStep,
          candidateStopLoss: roundToDeltaTickSize(liveExchangeSl, canonicalSymbol),
        });
      }

      const targetSl = roundToDeltaTickSize(currentIntendedSl, canonicalSymbol);
      const currentConfirmed = liveExchangeSl && liveExchangeSl > 0 ? liveExchangeSl : effectiveInitialStopLoss;

      if (
        shouldAttemptLiveCatchUpSlSync({
          targetSl,
          currentConfirmedSl: currentConfirmed,
          side,
          tickSize: pairSpec.tickSize,
          markPrice: safePairMarkPrice,
          highestAchievedStep: ladder.highestAchievedStep,
          highestStageReached: ladder.highestStageReached,
          stopLossSyncStatus,
          pctTrailActive: Boolean(ladder.pctTrailActive),
          isRunnerActive: Boolean(ladder.isRunnerActive),
        })
      ) {
        const targetKey = `${canonicalSymbol}:${side}:${targetSl}`;
        const tracker = liveSlSyncAttemptsRef.current;
        if (tracker.targetKey !== targetKey) {
          tracker.targetKey = targetKey;
          tracker.attempts = 0;
          tracker.lastAttemptAt = 0;
          tracker.alerted = false;
        }
        const now = Date.now();
        if (tracker.attempts < 2 && now - tracker.lastAttemptAt >= 2500) {
          tracker.attempts += 1;
          tracker.lastAttemptAt = now;
          void modifyLiveStopLoss(targetSl, currentStage, side, {
            symbol: canonicalSymbol,
            contracts: ladder.lots,
            productId: matchingOpenPerpPosition?.product_id,
            positionKey: `${canonicalSymbol}_${side}`,
            forceSync: true,
          }).then((ok) => {
            if (!ok && tracker.attempts >= 2 && !tracker.alerted) {
              tracker.alerted = true;
              console.warn(
                `[ProfitLadder][LIVE SL SYNC RETRY ALERT] ${canonicalSymbol} ${side} catch-up SL $${targetSl} (${ladder.highestAchievedStep >= 4 ? 'RUNNER' : `STEP 0${Math.min(4, Math.max(1, ladder.highestAchievedStep + 1))}`}) unconfirmed after ${tracker.attempts} attempts. Existing confirmed SL $${currentConfirmed} preserved.`
              );
            }
          });
        } else if (tracker.attempts >= 2 && !tracker.alerted) {
          tracker.alerted = true;
          console.warn(
            `[ProfitLadder][LIVE SL SYNC RETRY ALERT] ${canonicalSymbol} ${side} catch-up SL $${targetSl} (${ladder.highestAchievedStep >= 4 ? 'RUNNER' : `STEP 0${Math.min(4, Math.max(1, ladder.highestAchievedStep + 1))}`}) unconfirmed after 2 attempts. Existing confirmed SL $${currentConfirmed} preserved.`
          );
        }
      }
      return;
    }

    // PAPER mode: immediately confirm intended SL and sync Positions Table + Chart
    const roundedCandidateSl = roundToDeltaTickSize(currentIntendedSl, canonicalSymbol);
    if (roundedCandidateSl <= 0) return;

    const locked = updateLockedLadderState({
      symbol: canonicalSymbol,
      side,
      entryPrice: effectiveEntryPrice,
      initialStopLoss: ladder.initialStopLoss,
      initialRiskDistance: ladder.initialRiskDistance,
      newlyReachedStep: ladder.highestAchievedStep,
      candidateStopLoss: roundedCandidateSl,
    });
    const syncedSl = roundToDeltaTickSize(
      locked.lockedStopLoss > 0 ? locked.lockedStopLoss : roundedCandidateSl,
      canonicalSymbol
    );
    setActiveStopLoss(syncedSl);

    const existingPosSl = Number(matchingOpenPerpPosition?.stopLoss || 0);
    if (shouldPushPaperSlToPosition(existingPosSl, syncedSl, side, pairSpec.tickSize)) {
      updatePositionStopLoss(canonicalSymbol, syncedSl);
      if (typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent('delta:paper-sl-ratchet', {
            detail: {
              symbol: canonicalSymbol,
              side,
              newStopLoss: syncedSl,
              stage: ladder.highestAchievedStep,
            },
          })
        );
      }
    }
  }, [
    effectiveIsTradeActive,
    canonicalSymbol,
    effectiveEntryPrice,
    effectiveInitialStopLoss,
    side,
    ladder.initialStopLoss,
    ladder.initialRiskDistance,
    ladder.highestStageReached,
    ladder.highestAchievedStep,
    ladder.lots,
    ladder.pctTrailActive,
    ladder.isRunnerActive,
    currentIntendedSl,
    currentActiveSl,
    currentStage,
    executionMode,
    liveExchangeSl,
    stopLossSyncStatus,
    safePairMarkPrice,
    matchingOpenPerpPosition,
    pairSpec.tickSize,
    strategyType,
    updateLockedLadderState,
    updatePositionStopLoss,
    modifyLiveStopLoss,
    setActiveStopLoss,
  ]);

  const unifiedDisplaySl = resolveUnifiedDisplaySl({
    effectiveIsTradeActive,
    executionMode,
    liveExchangeSl,
    hasExplicitCockpitSl,
    effectiveInitialStopLoss,
    confirmedSlForSymbol,
    ladderActiveOrStopSl: ladder.activeStopLoss || ladder.stopLoss,
    canonicalSymbol,
  });

  const isStrictlyBeProtected = Boolean(
    effectiveIsTradeActive &&
      (executionMode === 'LIVE'
        ? isSlStrictlyBeyondEntry(side, liveExchangeSl, effectiveEntryPrice)
        : isSlStrictlyBeyondEntry(side, unifiedDisplaySl, effectiveEntryPrice))
  );

  const unifiedProtectedSlLabel = resolveUnifiedProtectedSlLabel({
    effectiveIsTradeActive,
    ladder,
    isStrictlyBeProtected,
    currentStage,
    executionMode,
    liveExchangeSl,
    unifiedDisplaySl,
    canonicalSymbol,
  });

  const [elapsedSeconds, setElapsedSeconds] = useState<number>(0);
  const stageKeyRef = useRef<string>(`${ladder.activeStepIndex}-${ladder.isDrawdown ? 'DD' : 'P'}`);

  useEffect(() => {
    const nextKey = `${ladder.activeStepIndex}-${ladder.isDrawdown ? 'DD' : 'P'}`;
    if (!ladder.isTradeActive) {
      stageKeyRef.current = nextKey;
      setElapsedSeconds(0);
      return;
    }
    if (stageKeyRef.current !== nextKey) {
      stageKeyRef.current = nextKey;
      setElapsedSeconds(0);
    }
    const timer = window.setInterval(() => {
      setElapsedSeconds((prev) => prev + 1);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [ladder.isTradeActive, ladder.activeStepIndex, ladder.isDrawdown]);

  const isShort = ladder.side === 'SHORT';
  const liveDualPnl = deriveDualCurrencyPnl(ladder.livePnlUsd, usdInrRate || 85);
  const sideColors = getSideColorClasses(ladder.side);
  const sizingModeText =
    ladder.strategyType === 'OPTIONS'
      ? `${ladder.lots} ${ladder.lots === 1 ? 'ct' : 'cts'} · 25% / 50% / 70% / 85% Max Profit`
      : `${ladder.lots} ${ladder.lots === 1 ? 'ct' : 'cts'} · 100% Full-Position Ratchet`;

  const { entryAnchorPct, markerLeftPct, fillLeftPct, fillWidthPct } = computeContinuumGeometry(
    ladder.continuumPositionPct,
    ladder.isDrawdown
  );

  return {
    ladder,
    canonicalSymbol,
    pairSpec,
    isMicro15Strategy,
    effectiveAutoHedgeTriggerR,
    setAutoHedgeTriggerR,
    trailingStopOffsetPct,
    setTrailingStopOffsetPct,
    autoHedgeShieldArmed: Boolean(autoHedgeShieldArmed),
    executionMode,
    effectiveIsTradeActive,
    effectiveEntryPrice,
    effectiveInitialStopLoss,
    safePairMarkPrice,
    throttledMarkPrice,
    liveExchangeSl,
    intendedStopLossFromServer,
    stopLossSyncStatus,
    stopLossSyncError,
    unifiedDisplaySl,
    unifiedProtectedSlLabel,
    isStrictlyBeProtected,
    currentActiveSl,
    currentStage,
    elapsedSeconds,
    isShort,
    liveDualPnl,
    sideColors,
    sizingModeText,
    entryAnchorPct,
    markerLeftPct,
    fillLeftPct,
    fillWidthPct,
    stepsExpanded,
    setStepsExpanded,
  };
}

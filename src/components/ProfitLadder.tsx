import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  Clock,
  Lock,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Target,
  TrendingDown,
  TrendingUp,
} from 'lucide-react';
import type { OptionStrategyPosition } from '../types';
import { useControlState } from '../context/ControlStateContext';
import {
  calculateProfitLadder,
  formatLadderPriceValue,
  formatSignedInr,
  formatSignedUsd,
  type ProfitLadderSide,
  type ProfitLadderStep,
  type ProfitLadderStrategyType,
} from '../utils/profitLadder';
import { getPnlColorClass, deriveDualCurrencyPnl } from '../utils/formatters';
import {
  useGlobalTrading,
  roundToDeltaTickSize,
  AUTO_HEDGE_TRIGGER_PRESETS,
  normalizePairKey,
  getPairSpec,
  roundPriceToPairTick,
  getSideColorClasses,
} from '../context/GlobalTradingContext';
import { usePortfolio } from '../context/PortfolioContext';

/**
 * Throttles high-frequency WebSocket tick props (e.g. 31ms markPrice / UPNL)
 * to a calm 250ms cadence so the Profit Ladder never jitters or thrashes layout.
 * Immediately flushes without delay whenever `resetKey` (e.g. selected pair) changes.
 */
function useThrottledValue<T>(value: T, intervalMs = 250, resetKey?: string): T {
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

  // Synchronous bypass on the exact render frame `resetKey` changes so old pair prices never flash
  if (prevResetKeyRef.current !== resetKey) {
    return value;
  }

  return throttled;
}

export interface CircularProgressProps {
  percentage: number;
  size?: number;
  strokeWidth?: number;
  color: string;
  trackColor?: string;
  label?: string;
  sublabel?: string;
  glowColor?: string;
  isReversing?: boolean;
  isCompleted?: boolean;
  isLocked?: boolean;
}

/**
 * Lightweight 60fps SVG circular progress ring using pure CSS transitions on
 * `stroke-dashoffset`. Supports clockwise progression (profit) and strict
 * anticlockwise progression from 12 o'clock (`scaleX(-1) rotate(-90deg)`)
 * for Step 01 drawdown.
 */
export const CircularProgress: React.FC<CircularProgressProps> = React.memo(({
  percentage,
  size = 64,
  strokeWidth = 5,
  color,
  trackColor = 'rgba(148, 163, 184, 0.14)',
  label,
  sublabel,
  glowColor,
  isReversing = false,
  isCompleted = false,
  isLocked = false,
}) => {
  const clamped = Number.isFinite(percentage) ? Math.min(100, Math.max(0, percentage)) : 0;
  const radius = (size - strokeWidth) / 2;
  const circumference = 2 * Math.PI * radius;
  const offset = circumference - (clamped / 100) * circumference;
  const centerText = label ?? `${Math.round(clamped)}%`;

  return (
    <div
      className="relative inline-flex items-center justify-center shrink-0 select-none"
      style={{ width: size, height: size }}
    >
      <svg
        width={size}
        height={size}
        viewBox={`0 0 ${size} ${size}`}
        className="overflow-visible"
        style={{
          transform: isReversing ? 'scaleX(-1) rotate(-90deg)' : 'rotate(-90deg)',
        }}
        aria-hidden="true"
      >
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke={trackColor}
          strokeWidth={strokeWidth}
        />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke={color}
          strokeWidth={strokeWidth}
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={offset}
          style={{
            transition: 'stroke-dashoffset 150ms linear, stroke 150ms ease',
          }}
        />
      </svg>

      <div className="absolute inset-0 flex flex-col items-center justify-center text-center pointer-events-none">
        {isCompleted ? (
          <CheckCircle2 className="w-5 h-5 text-emerald-400" />
        ) : isLocked ? (
          <span className="font-mono tabular-nums text-[11px] font-semibold text-slate-500 leading-none">
            0%
          </span>
        ) : (
          <div className="flex flex-col items-center justify-center h-[26px]">
            <span
              className="font-mono tabular-nums text-[12px] font-bold leading-none whitespace-nowrap"
              style={{ color: isReversing ? '#FDA4AF' : '#F8FAFC' }}
            >
              {centerText}
            </span>
            <span className="text-[8.5px] font-semibold uppercase tracking-wider text-slate-400 mt-0.5 leading-none h-[10px] whitespace-nowrap">
              {sublabel || '\u00A0'}
            </span>
          </div>
        )}
      </div>
    </div>
  );
});

CircularProgress.displayName = 'CircularProgress';

export interface ProfitLadderProps {
  side: ProfitLadderSide;
  entryPrice: number;
  stopLoss: number;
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
  compact?: boolean;
}

function formatDurationMMSS(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

interface LadderStepCardProps {
  step: ProfitLadderStep;
  strategyType: ProfitLadderStrategyType;
  currencyPrefix: string;
  isTradeActive: boolean;
  elapsedSeconds: number;
  symbol?: string;
}

const LadderStepCard: React.FC<LadderStepCardProps> = React.memo(({
  step,
  strategyType,
  currencyPrefix,
  isTradeActive,
  elapsedSeconds,
  symbol,
}) => {
  const isCompleted = step.status === 'COMPLETED';
  const isActive = step.status === 'ACTIVE';
  const isLocked = step.status === 'LOCKED';
  const isDrawdownStep = isActive && step.isReversing;
  const isRunnerCard = Boolean(step.isRunnerStep && strategyType !== 'OPTIONS');

  const isPositiveStep = isActive && !isDrawdownStep && step.currentProfitUsd > 0;

  const surfaceClass = isCompleted
    ? 'bg-emerald-950/20 border-emerald-500/40'
    : isDrawdownStep
    ? 'bg-rose-950/25 border-rose-500/50'
    : isActive && (isRunnerCard || isPositiveStep)
    ? 'bg-emerald-950/20 border-emerald-500/45'
    : isActive
    ? 'bg-[#0F172A] border-slate-700/70'
    : 'bg-[#0B101D] border-slate-800/80 opacity-85';

  const statusTextClass = isCompleted
    ? 'text-emerald-400'
    : isDrawdownStep
    ? 'text-rose-400'
    : isActive && (isRunnerCard || isPositiveStep)
    ? 'text-emerald-400'
    : isActive
    ? 'text-slate-300'
    : 'text-slate-500';

  const milestoneMeta =
    strategyType === 'OPTIONS'
      ? `${step.milestonePct}% Max`
      : isRunnerCard
      ? 'UNCAPPED'
      : `TP${step.stepNumber} · ${step.rMultiple.toFixed(1)}R`;

  if (isRunnerCard) {
    const floorPrice = step.guaranteedFloorPrice ?? step.targetPrice;
    const trailSlPrice = step.activeRunnerTrailSl ?? floorPrice;
    const runnerTitle = step.runnerTitle || 'STEP 04 · TREND RUNNER (25% QTY)';
    const runnerModeLabel = step.runnerModeLabel || '9 EMA TRAIL · OPPOSITE CROSS EXIT';

    return (
      <div
        className={`h-[188px] min-h-[188px] rounded-xl border p-3 flex flex-col justify-between min-w-0 overflow-hidden transition-colors duration-150 ${surfaceClass}`}
        data-testid="profit-ladder-step4-runner"
      >
        {/* Top Row: Step 04 Trend Runner Title & Status (locked single-line height) */}
        <div className="h-5 flex items-center justify-between gap-1.5 min-w-0 overflow-hidden">
          <div className="min-w-0 flex-1">
            <div className="text-[10.5px] font-mono font-bold text-slate-100 leading-none truncate whitespace-nowrap" title={runnerTitle}>
              {runnerTitle}
            </div>
          </div>

          <div className={`flex items-center gap-1 text-[10px] font-mono tabular-nums font-bold whitespace-nowrap shrink-0 transition-colors duration-150 ${statusTextClass}`}>
            {isCompleted ? (
              <>
                <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                <span>EXITED</span>
              </>
            ) : isActive ? (
              <span>RUNNER LIVE</span>
            ) : (
              <>
                <Lock className="w-3 h-3 shrink-0" />
                <span>ARMED</span>
              </>
            )}
          </div>
        </div>

        {/* Center Row: Ring + Live Guaranteed Floor & Active 9-EMA Trail SL (locked height) */}
        <div className="h-[68px] flex items-center gap-2.5 min-w-0 overflow-hidden">
          <CircularProgress
            percentage={isActive || isCompleted ? 100 : 0}
            size={54}
            strokeWidth={5}
            color={step.palette.stroke}
            trackColor={step.palette.track}
            glowColor={step.palette.glow}
            label={step.displayLabel}
            sublabel={isActive ? 'TRAIL' : undefined}
            isReversing={false}
            isCompleted={isCompleted}
            isLocked={isLocked}
          />

          <div className="min-w-0 flex-1 space-y-1 font-mono tabular-nums">
            <div className="h-[31px] flex flex-col justify-center rounded-md bg-slate-950/90 border border-slate-800/90 px-2 min-w-0 overflow-hidden">
              <div className="text-[8.5px] uppercase tracking-wider text-slate-400 leading-none whitespace-nowrap truncate">
                GUARANTEED FLOOR: TP3 (3.5R)
              </div>
              <div className="text-[11px] font-bold text-teal-300 mt-0.5 leading-none truncate whitespace-nowrap">
                ${formatLadderPriceValue(floorPrice, symbol)}
              </div>
            </div>

            <div className={`h-[31px] flex flex-col justify-center rounded-md border px-2 min-w-0 overflow-hidden transition-colors duration-150 ${isActive ? 'bg-emerald-950/40 border-emerald-500/40' : 'bg-slate-950/70 border-slate-800/80'}`}>
              <div className="text-[8.5px] uppercase tracking-wider text-slate-400 leading-none whitespace-nowrap truncate">
                ACTIVE 9-EMA TRAIL SL
              </div>
              <div className={`text-[11px] font-bold mt-0.5 leading-none truncate whitespace-nowrap ${isActive ? 'text-emerald-300' : 'text-slate-300'}`}>
                ${formatLadderPriceValue(trailSlPrice, symbol)}
              </div>
            </div>
          </div>
        </div>

        {/* Thin Horizontal Step Progress Track */}
        <div className="w-full h-1.5 rounded-full bg-slate-950 border border-slate-800/90 overflow-hidden shrink-0">
          <div
            className="h-full rounded-full"
            style={{
              width: `${isActive || isCompleted ? 100 : 0}%`,
              background: step.palette.barGradient,
              transition: 'width 150ms linear',
            }}
          />
        </div>

        {/* Footer: Lot Allocation + Live Timer / Status (locked height) */}
        <div className="h-[36px] flex flex-col justify-between pt-1 border-t border-slate-800/70 min-w-0 overflow-hidden">
          <div
            className="text-[10px] font-medium text-slate-200 truncate whitespace-nowrap leading-tight"
            title={step.actionLabel}
          >
            {step.actionLabel}
          </div>
          <div className="flex items-center justify-between gap-2 text-[10px] font-mono tabular-nums text-slate-400 min-w-0 whitespace-nowrap leading-tight">
            <span className="truncate">{step.lotBadge}</span>
            {isActive && isTradeActive ? (
              <span className="inline-flex items-center gap-1 shrink-0 text-emerald-300 font-semibold">
                <Clock className="w-3 h-3 text-emerald-400" />
                {formatDurationMMSS(elapsedSeconds)}
              </span>
            ) : isCompleted ? (
              <span className="text-emerald-400 font-semibold shrink-0">Closed</span>
            ) : (
              <span className="shrink-0 text-slate-400">After TP3</span>
            )}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      className={`h-[188px] min-h-[188px] rounded-xl border p-3 flex flex-col justify-between min-w-0 overflow-hidden transition-colors duration-150 ${surfaceClass}`}
    >
      {/* Top Row: Step Index & Status Label (locked single-line height) */}
      <div className="h-5 flex items-center justify-between gap-1.5 min-w-0 overflow-hidden">
        <div className="flex items-center gap-1.5 min-w-0 text-[11px] font-mono tabular-nums whitespace-nowrap overflow-hidden">
          <span className="font-bold text-slate-100 whitespace-nowrap shrink-0">{step.stepLabel}</span>
          <span className="text-slate-600 shrink-0" aria-hidden="true">·</span>
          <span className="text-slate-400 truncate">{milestoneMeta}</span>
        </div>

        <div className={`flex items-center gap-1 text-[10px] font-mono tabular-nums font-bold whitespace-nowrap shrink-0 transition-colors duration-150 ${statusTextClass}`}>
          {isCompleted ? (
            <>
              <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
              <span>COMPLETED</span>
            </>
          ) : isDrawdownStep ? (
            <>
              <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
              <span>DRAWDOWN</span>
            </>
          ) : isActive ? (
            <span>ACTIVE · {step.displayLabel}</span>
          ) : (
            <>
              <Lock className="w-3 h-3 shrink-0" />
              <span>LOCKED</span>
            </>
          )}
        </div>
      </div>

      {/* Center Row: SVG Progress Ring + Target Price & Payout (locked height) */}
      <div className="h-[68px] flex items-center gap-3 min-w-0 overflow-hidden">
        <CircularProgress
          percentage={step.progressPct}
          size={58}
          strokeWidth={5}
          color={step.palette.stroke}
          trackColor={step.palette.track}
          glowColor={step.palette.glow}
          label={step.displayLabel}
          sublabel={isDrawdownStep ? 'DD' : isActive ? 'LIVE' : undefined}
          isReversing={step.isReversing}
          isCompleted={isCompleted}
          isLocked={isLocked}
        />

        <div className="min-w-0 flex-1 space-y-1">
          <div className="text-[10px] text-slate-400 font-medium leading-none whitespace-nowrap">
            {strategyType === 'OPTIONS' ? 'Target Payout' : 'Target Price'}
          </div>
          <div className="font-mono tabular-nums text-sm font-bold text-slate-50 truncate whitespace-nowrap leading-tight">
            {strategyType === 'OPTIONS'
              ? `${formatSignedInr(step.targetProfitInr)}`
              : `$${formatLadderPriceValue(step.targetPrice, symbol)}`}
          </div>
          <div className="font-mono tabular-nums text-[10.5px] text-slate-300 truncate whitespace-nowrap leading-tight">
            {strategyType === 'OPTIONS' ? (
              <>
                <span>{formatSignedInr(step.targetProfitInr)}</span>
                {step.targetOptionPremium !== undefined && (
                  <span className="text-slate-500"> · Prem ${step.targetOptionPremium.toFixed(2)}</span>
                )}
              </>
            ) : (
              <span className="text-emerald-400 font-semibold">
                {formatSignedUsd(step.targetProfitUsd, currencyPrefix)} ({formatSignedInr(step.targetProfitInr)})
              </span>
            )}
          </div>
        </div>
      </div>

      {/* Thin Horizontal Step Progress Track */}
      <div className="w-full h-1.5 rounded-full bg-slate-950 border border-slate-800/90 overflow-hidden shrink-0">
        <div
          className="h-full rounded-full"
          style={{
            width: `${step.progressPct}%`,
            marginLeft: step.isReversing ? 'auto' : undefined,
            background: step.palette.barGradient,
            transition: 'width 150ms linear',
          }}
        />
      </div>

      {/* Footer: Dynamic Lot Action + Remaining Distance / Timer (locked height) */}
      <div className="h-[36px] flex flex-col justify-between pt-1 border-t border-slate-800/70 min-w-0 overflow-hidden">
        <div
          className="text-[10.5px] font-medium text-slate-200 truncate whitespace-nowrap leading-tight"
          title={step.actionLabel}
        >
          {step.actionLabel}
        </div>
        <div className="flex items-center justify-between gap-2 text-[10px] font-mono tabular-nums text-slate-400 min-w-0 whitespace-nowrap leading-tight">
          <span className="truncate">{step.lotBadge}</span>
          {isActive && isTradeActive ? (
            <span className="inline-flex items-center gap-1 shrink-0 text-slate-300">
              <Clock className="w-3 h-3 text-slate-400" />
              {formatDurationMMSS(elapsedSeconds)}
            </span>
          ) : isCompleted ? (
            <span className="text-emerald-400 font-semibold shrink-0">Hit</span>
          ) : (
            <span className="shrink-0">
              {strategyType === 'OPTIONS'
                ? `${step.milestonePct}%`
                : `${step.remainingDistancePct.toFixed(2)}%`}
            </span>
          )}
        </div>
      </div>
    </div>
  );
});

LadderStepCard.displayName = 'LadderStepCard';

export const ProfitLadder: React.FC<ProfitLadderProps> = React.memo(({
  side,
  entryPrice,
  stopLoss,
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
  compact = false,
}) => {
  const { autoHedgeShieldArmed } = useControlState();
  const { positions } = usePortfolio();
  const {
    modifyLiveStopLoss,
    executionMode,
    setActiveStopLoss,
    getConfirmedStopLossForSymbol,
    getLockedLadderState,
    updateLockedLadderState,
    autoHedgeTriggerR,
    setAutoHedgeTriggerR,
  } = useGlobalTrading();

  const canonicalSymbol = normalizePairKey(symbol || 'BTCUSD');
  const pairSpec = getPairSpec(canonicalSymbol);

  // Strictly match an open perpetual position to the currently selected pair so cross-pair BTC entry/SL never leaks into PAXG/AVAX
  const matchingOpenPerpPosition = useMemo(() => {
    if (strategyType === 'OPTIONS') return null;
    return (Array.isArray(positions) ? positions : []).find((p) => {
      const rawSym = String(p.product_symbol || p.rawSymbol || p.symbol || '').toUpperCase();
      if (!rawSym || rawSym.startsWith('C-') || rawSym.startsWith('P-')) return false;
      const hasQty = Math.abs(Number(p.size ?? 0)) > 0 || Math.abs(Number(p.contracts ?? 0)) > 0;
      return hasQty && normalizePairKey(rawSym) === canonicalSymbol;
    }) || null;
  }, [positions, canonicalSymbol, strategyType]);

  const activePositionSymbolMatches =
    !activePositionSymbol || normalizePairKey(activePositionSymbol) === canonicalSymbol;

  // Only treat trade as active if the position strictly matches normalizePairKey(selectedPair)
  const effectiveIsTradeActive = useMemo(() => {
    if (!isTradeActive) return false;
    if (strategyType === 'OPTIONS') return true;
    if (!activePositionSymbolMatches) return false;
    // In LIVE mode, if PortfolioContext has positions loaded for other pairs (or 0 positions) and none match this pair, force STANDBY
    if (executionMode === 'LIVE' && Array.isArray(positions) && !matchingOpenPerpPosition) {
      return false;
    }
    return true;
  }, [isTradeActive, strategyType, activePositionSymbolMatches, executionMode, positions, matchingOpenPerpPosition]);

  const hit0 = Boolean(effectiveIsTradeActive && hitFlags?.[0]);
  const hit1 = Boolean(effectiveIsTradeActive && hitFlags?.[1]);
  const hit2 = Boolean(effectiveIsTradeActive && hitFlags?.[2]);
  const hit3 = Boolean(effectiveIsTradeActive && hitFlags?.[3]);

  // Throttle high-frequency tick inputs to 250ms, but flush IMMEDIATELY when canonicalSymbol changes
  const throttledMarkPrice = useThrottledValue(markPrice, 250, canonicalSymbol);
  const throttledUnrealizedPnlUsd = useThrottledValue(
    effectiveIsTradeActive ? unrealizedPnlUsd : 0,
    250,
    canonicalSymbol
  );

  // When selectedPair has 0 open positions (STANDBY), anchor strictly to the selected pair's live mark price
  const safePairMarkPrice =
    Number.isFinite(throttledMarkPrice) && throttledMarkPrice > 0
      ? roundPriceToPairTick(throttledMarkPrice, canonicalSymbol)
      : roundPriceToPairTick(Number(matchingOpenPerpPosition?.markPrice || 0), canonicalSymbol);

  const effectiveEntryPrice = useMemo(() => {
    if (effectiveIsTradeActive) {
      const posEntry = Number(matchingOpenPerpPosition?.entryPrice ?? matchingOpenPerpPosition?.entry_price ?? 0);
      if (posEntry > 0) return roundPriceToPairTick(posEntry, canonicalSymbol);
      if (Number.isFinite(entryPrice) && entryPrice > 0) {
        if (!(safePairMarkPrice > 0) || (entryPrice / safePairMarkPrice >= 0.4 && entryPrice / safePairMarkPrice <= 2.5)) {
          return roundPriceToPairTick(entryPrice, canonicalSymbol);
        }
      }
    }
    return safePairMarkPrice > 0
      ? safePairMarkPrice
      : roundPriceToPairTick(Number.isFinite(entryPrice) && entryPrice > 0 ? entryPrice : 1, canonicalSymbol);
  }, [effectiveIsTradeActive, matchingOpenPerpPosition, entryPrice, safePairMarkPrice, canonicalSymbol]);

  const effectiveInitialStopLoss = useMemo(() => {
    const candidateSl = effectiveIsTradeActive
      ? Number(matchingOpenPerpPosition?.exchangeStopLoss || matchingOpenPerpPosition?.stopLoss || stopLoss || 0)
      : Number(stopLoss || 0);
    if (
      Number.isFinite(candidateSl) &&
      candidateSl > 0 &&
      effectiveEntryPrice > 0 &&
      candidateSl / effectiveEntryPrice >= 0.4 &&
      candidateSl / effectiveEntryPrice <= 2.5
    ) {
      return roundPriceToPairTick(candidateSl, canonicalSymbol);
    }
    const defaultDist = Math.max(effectiveEntryPrice * 0.0085, pairSpec.tickSize);
    return roundPriceToPairTick(
      Math.max(pairSpec.tickSize, side === 'SHORT' ? effectiveEntryPrice + defaultDist : effectiveEntryPrice - defaultDist),
      canonicalSymbol
    );
  }, [effectiveIsTradeActive, matchingOpenPerpPosition, stopLoss, effectiveEntryPrice, side, canonicalSymbol, pairSpec.tickSize]);

  // Hydrate persisted monotonic high-water mark & locked SL for this open position (keyed by symbol_side_entryPrice)
  const persistedLockedState =
    effectiveIsTradeActive && symbol && effectiveEntryPrice > 0
      ? getLockedLadderState(canonicalSymbol, side, effectiveEntryPrice)
      : null;

  const effectiveMonotonicActiveSl = useMemo(() => {
    if (!effectiveIsTradeActive) return effectiveInitialStopLoss;
    const rawIncoming = Number(activeStopLoss || effectiveInitialStopLoss || 0);
    const incomingValid =
      Number.isFinite(rawIncoming) &&
      rawIncoming > 0 &&
      effectiveEntryPrice > 0 &&
      rawIncoming / effectiveEntryPrice >= 0.4 &&
      rawIncoming / effectiveEntryPrice <= 2.5;
    const incomingSl = incomingValid ? roundPriceToPairTick(rawIncoming, canonicalSymbol) : effectiveInitialStopLoss;
    const lockedSl = persistedLockedState?.lockedStopLoss || 0;
    const lockedValid =
      lockedSl > 0 &&
      effectiveEntryPrice > 0 &&
      lockedSl / effectiveEntryPrice >= 0.4 &&
      lockedSl / effectiveEntryPrice <= 2.5;
    if (lockedValid && incomingSl > 0) {
      return side === 'LONG' ? Math.max(lockedSl, incomingSl) : Math.min(lockedSl, incomingSl);
    }
    return lockedValid ? lockedSl : incomingSl;
  }, [
    effectiveIsTradeActive,
    activeStopLoss,
    effectiveInitialStopLoss,
    effectiveEntryPrice,
    persistedLockedState?.lockedStopLoss,
    side,
    canonicalSymbol,
  ]);

  const ladder = useMemo(
    () =>
      calculateProfitLadder({
        side,
        entryPrice: effectiveEntryPrice,
        stopLoss: effectiveInitialStopLoss,
        activeStopLoss: effectiveMonotonicActiveSl,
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
        highestStageReached: effectiveIsTradeActive ? (persistedLockedState?.highestStepReached ?? 0) : 0,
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
        earlyBeArmed: effectiveIsTradeActive && earlyBeArmed,
        autoHedgeArmed: Boolean(autoHedgeShieldArmed),
        autoHedgeTriggerR,
      }),
    [
      side,
      effectiveEntryPrice,
      effectiveInitialStopLoss,
      effectiveMonotonicActiveSl,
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
      persistedLockedState?.highestStepReached,
      usdInrRate,
      currencyPrefix,
      netBreakevenPrice,
      totalFrictionUsd,
      ema9_5m,
      ema21_5m,
      atr5m,
      earlyBeArmed,
      autoHedgeShieldArmed,
      autoHedgeTriggerR,
    ]
  );

  const currentActiveSl = ladder.activeStopLoss || ladder.stopLoss;
  const currentStage: 'INITIAL' | 'TP1_BE' | 'TP2_LOCK' | 'RUNNER_9EMA' =
    ladder.highestStageReached >= 3
      ? 'RUNNER_9EMA'
      : ladder.highestStageReached === 2
      ? 'TP2_LOCK'
      : ladder.highestStageReached === 1
      ? 'TP1_BE'
      : 'INITIAL';

  const confirmedSlForSymbol =
    effectiveIsTradeActive && canonicalSymbol ? getConfirmedStopLossForSymbol(canonicalSymbol) : null;

  useEffect(() => {
    if (!effectiveIsTradeActive || !canonicalSymbol || !(effectiveEntryPrice > 0) || !(currentActiveSl > 0)) return;
    const roundedCandidateSl = roundToDeltaTickSize(currentActiveSl, canonicalSymbol);
    if (roundedCandidateSl <= 0) return;

    // Persist strictly monotonic step progression into GlobalTradingContext + localStorage
    const locked = updateLockedLadderState({
      symbol: canonicalSymbol,
      side,
      entryPrice: effectiveEntryPrice,
      newlyReachedStep: ladder.highestStageReached,
      candidateStopLoss: roundedCandidateSl,
    });
    const syncedSl = roundToDeltaTickSize(
      locked.lockedStopLoss > 0 ? locked.lockedStopLoss : roundedCandidateSl,
      canonicalSymbol
    );

    // 24/7 LIVE Stop-Loss ratcheting runs headlessly on the backend Node.js worker.
    // Frontend operates strictly as a passive telemetry viewer for live orders.
    if (executionMode === 'PAPER') {
      setActiveStopLoss(syncedSl);
    }
  }, [
    effectiveIsTradeActive,
    canonicalSymbol,
    effectiveEntryPrice,
    side,
    ladder.highestStageReached,
    ladder.lots,
    currentActiveSl,
    currentStage,
    executionMode,
    strategyType,
    updateLockedLadderState,
    modifyLiveStopLoss,
    setActiveStopLoss,
  ]);

  // Unified single confirmed stop-loss displayed identically across Profit Ladder, Cockpit, and Positions
  const unifiedDisplaySl =
    effectiveIsTradeActive && confirmedSlForSymbol && confirmedSlForSymbol > 0
      ? confirmedSlForSymbol
      : roundToDeltaTickSize(ladder.activeStopLoss || ladder.stopLoss, canonicalSymbol);

  const unifiedProtectedSlLabel =
    effectiveIsTradeActive && confirmedSlForSymbol && confirmedSlForSymbol > 0
      ? ladder.isRunnerActive
        ? `PROTECTED BY 9-EMA TRAIL SL · $${formatLadderPriceValue(unifiedDisplaySl, canonicalSymbol)}`
        : currentStage === 'TP2_LOCK'
        ? `PROTECTED BY TP1 LOCKED SL · $${formatLadderPriceValue(unifiedDisplaySl, canonicalSymbol)}`
        : currentStage === 'TP1_BE'
        ? `PROTECTED BY BE+FEES SL · $${formatLadderPriceValue(unifiedDisplaySl, canonicalSymbol)}`
        : `EXCHANGE SL CONFIRMED · $${formatLadderPriceValue(unifiedDisplaySl, canonicalSymbol)}`
      : ladder.protectedSlLabel;

  // Active stage duration timer (updates only when position is active; does not re-compute math)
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
  // Canonical global directional color standard: LONG = Green, SHORT = Red (independent of PnL)
  const sideColors = getSideColorClasses(ladder.side);

  const sizingModeText =
    ladder.strategyType === 'OPTIONS'
      ? `${ladder.lots} ${ladder.lots === 1 ? 'ct' : 'cts'} · 25% / 50% / 70% / 85% Max Profit`
      : ladder.isSmallLotTrailMode
      ? `${ladder.lots} ${ladder.lots === 1 ? 'ct' : 'cts'} · 1% Risk (Wallet Governed)`
      : `${ladder.lots} cts · 1% Risk (Wallet Governed)`;

  // Continuum fill geometry relative to Entry anchor at 25%
  const entryAnchorPct = 25;
  const markerLeftPct = ladder.continuumPositionPct;
  const fillLeftPct = ladder.isDrawdown ? markerLeftPct : entryAnchorPct;
  const fillWidthPct = ladder.isDrawdown
    ? Math.max(0, entryAnchorPct - markerLeftPct)
    : Math.max(0, markerLeftPct - entryAnchorPct);

  return (
    <section
      className={`rounded-2xl border border-slate-800/90 bg-[#0D121F] ${
        compact ? 'p-3.5 space-y-3' : 'p-4 space-y-3.5'
      } min-w-0 max-w-full`}
      aria-label="4-Stage Profit Ladder"
    >
      {/* ═══════════════════════════════════════════════════════════
          HEADER: FIXED HEIGHT, ZERO-WRAP TITLE, DIRECTION & LIVE PNL
          ═══════════════════════════════════════════════════════════ */}
      <div className="min-h-[52px] flex items-center justify-between gap-2 pb-2.5 border-b border-slate-800/80 min-w-0 overflow-hidden">
        <div className="space-y-1 min-w-0 flex-1 overflow-hidden">
          <div className="h-5 flex items-center gap-2 min-w-0 overflow-hidden whitespace-nowrap">
            <Target className="w-4 h-4 shrink-0 text-cyan-400" />
            <h3 className="text-xs sm:text-[13px] font-bold tracking-wide text-slate-100 whitespace-nowrap shrink-0">
              4-Stage Profit Ladder
            </h3>
            <span className="text-slate-600 shrink-0" aria-hidden="true">·</span>
            {/* Explicit Direction + Status Label (LONG always Green, SHORT always Red) */}
            <span
              className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded font-mono tabular-nums text-[11px] font-bold whitespace-nowrap truncate transition-colors duration-150 ${sideColors.badge}`}
              data-testid="profit-ladder-direction-status"
            >
              {isShort ? (
                <TrendingDown className="w-3.5 h-3.5 shrink-0" />
              ) : (
                <TrendingUp className="w-3.5 h-3.5 shrink-0" />
              )}
              <span className="truncate">{ladder.directionBadgeText}</span>
            </span>
          </div>

          <div className="h-4 flex items-center gap-x-2 text-[11px] text-slate-400 font-mono tabular-nums whitespace-nowrap overflow-hidden">
            <span className="text-slate-300 font-medium shrink-0">{ladder.strategyLabel}</span>
            {symbol && (
              <>
                <span className="shrink-0" aria-hidden="true">·</span>
                <span className="shrink-0">{symbol}</span>
              </>
            )}
            <span className="shrink-0" aria-hidden="true">·</span>
            <span className="truncate">{sizingModeText}</span>
          </div>
        </div>

        {/* Authoritative Live PnL Readout (fixed min-width & locked 2-line height to prevent shift) */}
        <div className="min-w-[116px] min-h-[38px] flex flex-col justify-center items-end text-right font-mono tabular-nums shrink-0 whitespace-nowrap">
          <div className={`text-sm font-bold leading-tight transition-colors duration-150 ${ladder.isTradeActive ? getPnlColorClass(liveDualPnl.rawPnlUsd) : 'text-slate-400 font-medium'}`}>
            {liveDualPnl.inrText}
          </div>
          <div className="h-4 text-[10.5px] text-slate-400 leading-tight whitespace-nowrap">
            {ladder.isTradeActive
              ? ladder.isDrawdown
                ? `-${ladder.drawdownPct}% to SL`
                : ladder.isRunnerActive
                ? 'Runner Active'
                : `Stage ${ladder.highestStageReached}/4`
              : 'Standby'}
          </div>
        </div>
      </div>

      {/* Protected Stop-Loss Floor Status Pill (locked single-line height) */}
      <div className="h-8 min-h-[32px] flex items-center justify-between px-3 rounded-lg bg-slate-950/85 border border-slate-800 text-[11px] font-mono tabular-nums text-emerald-300 min-w-0 whitespace-nowrap overflow-hidden">
        <span className="flex items-center gap-1.5 min-w-0 truncate">
          <ShieldCheck className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
          <span className="font-bold tracking-wide truncate">{unifiedProtectedSlLabel}</span>
        </span>
        <span className="text-slate-400 font-semibold shrink-0 ml-2">
          {ladder.isTradeActive ? `Stage ${ladder.highestStageReached}/4 Locked` : 'Standby'}
        </span>
      </div>

      {/* Auto-Hedge Shield Telemetry Strip (live drawdown progress + quick presets) */}
      {ladder.autoHedgeArmed && (
        <div
          data-testid="auto-hedge-telemetry"
          className={`flex flex-col gap-1.5 px-3 py-1.5 rounded-lg border text-[11px] font-mono tabular-nums min-w-0 transition-colors duration-150 ${
            ladder.hedgeFiring || ladder.hedgeStatus?.includes('HEDGED') || ladder.hedgeStatus?.includes('REDUCE-ONLY')
              ? 'bg-amber-950/45 border-amber-500/80 text-amber-200'
              : ladder.hedgeStatus?.includes('UNWOUND')
              ? 'bg-emerald-950/40 border-emerald-600/70 text-emerald-300'
              : 'bg-slate-950/85 border-slate-800 text-cyan-300'
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2 min-w-0">
            <span className="flex items-center gap-1.5 min-w-0 truncate">
              <Shield
                className={`w-3.5 h-3.5 shrink-0 ${
                  ladder.hedgeFiring || ladder.hedgeStatus?.includes('HEDGED')
                    ? 'text-amber-400'
                    : ladder.hedgeStatus?.includes('UNWOUND')
                    ? 'text-emerald-400'
                    : 'text-cyan-400'
                }`}
              />
              <span className="font-bold tracking-wide truncate">
                AUTO-HEDGE SHIELD · Current:{' '}
                <span className={(ladder.currentDrawdownR ?? 0) < 0 ? 'text-rose-300' : 'text-emerald-300'}>
                  {(ladder.currentDrawdownR ?? 0) >= 0 ? '+' : ''}
                  {(ladder.currentDrawdownR ?? 0).toFixed(2)}R
                </span>{' '}
                / Trigger: <span className="text-white">{autoHedgeTriggerR.toFixed(2)}R</span>
                {ladder.hedgeFiring ? (
                  <span className="text-amber-300 font-extrabold"> → FIRING</span>
                ) : ladder.hedgeStatus && ladder.hedgeStatus !== 'STANDBY' && ladder.hedgeStatus !== 'OFF' ? (
                  <span className="text-amber-300"> · {ladder.hedgeStatus}</span>
                ) : null}
              </span>
            </span>
            <span className="text-slate-400 font-semibold shrink-0 text-[10px]">
              @ <span className="text-slate-100 font-bold">${formatLadderPriceValue(ladder.hedgeTriggerPrice ?? 0, canonicalSymbol)}</span>
            </span>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-1.5 pt-0.5 border-t border-slate-800/70 text-[10px]">
            <span className="text-slate-400">Trigger Preset (Bypasses Entry Gates · 0-Margin Fallback):</span>
            <div className="flex items-center gap-1">
              {AUTO_HEDGE_TRIGGER_PRESETS.map((preset) => {
                const isSelected = Math.abs(autoHedgeTriggerR - preset) < 0.005;
                return (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => void setAutoHedgeTriggerR(preset)}
                    className={`px-1.5 py-0.5 rounded font-bold border transition cursor-pointer ${
                      isSelected
                        ? 'bg-cyan-500/25 border-cyan-400 text-cyan-200'
                        : 'bg-slate-900 border-slate-700 text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {preset.toFixed(2)}R
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* ═══════════════════════════════════════════════════════════
          MONOTONIC CONTINUUM BAR: SL → ENTRY → TP1 → TP2 → TP3 → RUNNER
          ═══════════════════════════════════════════════════════════ */}
      <div className="space-y-1.5 min-w-0">
        <div className="grid grid-cols-3 sm:grid-cols-6 gap-1.5 text-[10px] font-mono tabular-nums">
          <div className="min-w-0">
            <div className="text-rose-400 font-semibold">
              {ladder.isRunnerActive ? 'Trail SL' : 'Active SL'}
            </div>
            <div className="text-slate-200 font-bold truncate">
              ${formatLadderPriceValue(unifiedDisplaySl, canonicalSymbol)}
            </div>
          </div>
          <div className="min-w-0">
            <div className="text-slate-400 font-semibold">Entry</div>
            <div className="text-slate-100 font-bold truncate">
              ${formatLadderPriceValue(ladder.entryPrice, canonicalSymbol)}
            </div>
          </div>
          <div className="min-w-0">
            <div className="text-cyan-300 font-semibold">
              {ladder.strategyType === 'OPTIONS' ? 'TP1 (25%)' : 'TP1 (50%)'}
            </div>
            <div className="text-slate-200 font-bold truncate">
              ${formatLadderPriceValue(ladder.tp1, canonicalSymbol)}
            </div>
          </div>
          <div className="min-w-0">
            <div className="text-teal-300 font-semibold">
              {ladder.strategyType === 'OPTIONS' ? 'TP2 (50%)' : 'TP2 (75%)'}
            </div>
            <div className="text-slate-200 font-bold truncate">
              ${formatLadderPriceValue(ladder.tp2, canonicalSymbol)}
            </div>
          </div>
          <div className="min-w-0">
            <div className="text-emerald-300 font-semibold">
              {ladder.strategyType === 'OPTIONS' ? 'TP3 (70%)' : 'TP3 (100%)'}
            </div>
            <div className="text-slate-200 font-bold truncate">
              ${formatLadderPriceValue(ladder.tp3, canonicalSymbol)}
            </div>
          </div>
          <div className="min-w-0 sm:text-right">
            <div className="text-emerald-400 font-semibold">
              {ladder.strategyType === 'OPTIONS' ? 'TP4 (85%)' : 'STEP 04 RUNNER'}
            </div>
            <div className="text-slate-100 font-bold truncate">
              {ladder.strategyType === 'OPTIONS'
                ? `$${formatLadderPriceValue(ladder.tp4, canonicalSymbol)}`
                : '9 EMA Trail'}
            </div>
          </div>
        </div>

        {/* 60fps Track */}
        <div className="relative h-2.5 w-full rounded-full bg-slate-950 border border-slate-800 overflow-hidden">
          {/* Entry Anchor Line at 25% */}
          <div
            className="absolute top-0 bottom-0 w-px bg-slate-500/70 z-10"
            style={{ left: `${entryAnchorPct}%` }}
            aria-hidden="true"
          />
          {/* Dynamic Fill Segment */}
          {ladder.isTradeActive && fillWidthPct > 0 && (
            <div
              className="absolute top-0 bottom-0 rounded-full"
              style={{
                left: `${fillLeftPct}%`,
                width: `${fillWidthPct}%`,
                background: ladder.overallPalette.barGradient,
                transition: 'left 150ms linear, width 150ms linear',
              }}
            />
          )}
          {/* Live Mark Pointer */}
          <div
            className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-2.5 h-2.5 rounded-full border border-slate-950 z-20"
            style={{
              left: `${markerLeftPct}%`,
              backgroundColor: ladder.isTradeActive ? ladder.overallPalette.solid : '#94A3B8',
              transition: 'left 150ms linear',
            }}
            title={`Mark: $${formatLadderPriceValue(ladder.markPrice, canonicalSymbol)}`}
          />
        </div>

        <div className="min-h-[18px] flex items-center justify-between gap-2 text-[10px] font-mono tabular-nums text-slate-400 whitespace-nowrap overflow-hidden">
          <span className="shrink-0">
            Mark:{' '}
            <strong className="text-slate-100">
              ${formatLadderPriceValue(ladder.markPrice, canonicalSymbol)}
            </strong>
          </span>
          <span className="truncate">
            1R Distance:{' '}
            <strong className="text-slate-200">
              ${formatLadderPriceValue(ladder.riskDistance, canonicalSymbol)}
            </strong>
            {netBreakevenPrice &&
            netBreakevenPrice > 0 &&
            ladder.entryPrice > 0 &&
            netBreakevenPrice / ladder.entryPrice >= 0.5 &&
            netBreakevenPrice / ladder.entryPrice <= 2.0 ? (
              <span>
                {' '}· Net BE: <strong className="text-slate-200">${formatLadderPriceValue(netBreakevenPrice, canonicalSymbol)}</strong>
              </span>
            ) : null}
          </span>
          <span className="inline-flex items-center gap-1 text-slate-300 shrink-0">
            <ShieldCheck className="w-3 h-3 text-emerald-400 shrink-0" />
            <span>
              {ladder.isTradeActive
                ? ladder.isDrawdown
                  ? 'Stop-Loss Guard Active'
                  : ladder.isRunnerActive
                  ? 'Hybrid Runner · 9 EMA Trail Active'
                  : 'Hybrid Runner Ladder Armed'
                : 'Awaiting Open Position'}
            </span>
          </span>
        </div>
      </div>

      {/* ═══════════════════════════════════════════════════════════
          4-STAGE PROGRESS CARDS (COMPACT 2x2 GRID)
          ═══════════════════════════════════════════════════════════ */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 min-w-0">
        {ladder.steps.map((step) => (
          <LadderStepCard
            key={step.stepNumber}
            step={step}
            strategyType={ladder.strategyType}
            currencyPrefix={currencyPrefix}
            isTradeActive={ladder.isTradeActive}
            elapsedSeconds={elapsedSeconds}
            symbol={canonicalSymbol}
          />
        ))}
      </div>
    </section>
  );
});

ProfitLadder.displayName = 'ProfitLadder';

import React from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronUp,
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
import {
  formatLadderPriceValue,
  formatSignedInr,
  formatSignedUsd,
  type ProfitLadderSide,
  type ProfitLadderStep,
  type ProfitLadderStrategyType,
} from '../utils/profitLadder';
import { formatDurationMMSS } from '../utils/profitLadderHelpers';
import { computePairCoinQty } from '../utils/pairSpecs';
import { useProfitLadderSync } from '../hooks/useProfitLadderSync';
import { getPnlColorClass } from '../utils/formatters';
import {
  AUTO_HEDGE_TRIGGER_PRESETS,
  TRAILING_STOP_OFFSET_PRESETS,
  clampTrailingStopOffsetPct,
} from '../context/GlobalTradingContext';
import { MICRO_15_RISK_RULES } from '../utils/strategyContext';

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
          <CheckCircle2 className="w-5 h-5 text-[#10B981]" />
        ) : isLocked ? (
          <span className="font-mono tabular-nums text-[11px] font-semibold text-[#64748B] leading-none">
            0%
          </span>
        ) : (
          <div className="flex flex-col items-center justify-center h-[26px]">
            <span
              className="font-mono tabular-nums text-[12px] font-bold leading-none whitespace-nowrap"
              style={{ color: isReversing ? '#FCA5A5' : '#E2E8F0' }}
            >
              {centerText}
            </span>
            <span className="text-[8.5px] font-semibold uppercase tracking-wider text-[#94A3B8] mt-0.5 leading-none h-[10px] whitespace-nowrap">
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
  /** Immutable initial stop loss set at entry (NEVER overwritten by trailed/active SL) */
  initialStopLoss?: number;
  stopLoss: number;
  /** Live ExecutionCockpit entry price — takes direct precedence so Profit Ladder & Cockpit always display identical Entry, 1R Distance & TP1-TP3 */
  limitEntryPrice?: number;
  /** Live ExecutionCockpit stop-loss price — used for standby preview and active SL display when not superseded by exchange SL */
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
  compact?: boolean;
  compactGrid?: boolean;
  collapsibleSteps?: boolean;
  defaultStepsExpanded?: boolean;
}

interface LadderStepCardProps {
  step: ProfitLadderStep;
  strategyType: ProfitLadderStrategyType;
  currencyPrefix: string;
  isTradeActive: boolean;
  elapsedSeconds: number;
  symbol?: string;
  compactGrid?: boolean;
}

const LadderStepCard: React.FC<LadderStepCardProps> = React.memo(({
  step,
  strategyType,
  currencyPrefix,
  isTradeActive,
  elapsedSeconds,
  symbol,
  compactGrid = false,
}) => {
  const isCompleted = step.status === 'COMPLETED';
  const isActive = step.status === 'ACTIVE';
  const isLocked = step.status === 'LOCKED';
  const isDrawdownStep = isActive && step.isReversing;
  const isRunnerCard = Boolean(step.isRunnerStep && strategyType !== 'OPTIONS');

  const isPositiveStep = isActive && !isDrawdownStep && step.currentProfitUsd > 0;

  const surfaceClass = isLocked
    ? 'bg-[#0E1626] border-[#23324B] opacity-85'
    : 'bg-[#141E30] border-[#23324B]';

  const statusTextClass = isCompleted
    ? 'text-[#10B981]'
    : isDrawdownStep
    ? 'text-[#F87171]'
    : isActive && (isRunnerCard || isPositiveStep)
    ? 'text-[#10B981]'
    : isActive
    ? 'text-[#E2E8F0]'
    : 'text-[#64748B]';

  const milestoneMeta =
    strategyType === 'OPTIONS'
      ? `${step.milestonePct}% Max`
      : isRunnerCard
      ? 'EXTENDED RUNNER (100% · 5m EMA9)'
      : step.shortTitle || `TP${step.stepNumber} · ${step.rMultiple.toFixed(1)}R`;

  if (isRunnerCard) {
    const floorPrice = step.referenceFloorPrice ?? step.guaranteedFloorPrice ?? step.targetPrice;
    const trailSlPrice = step.activeRunnerTrailSl ?? floorPrice;
    const runnerTitle = step.runnerTitle || 'RUNNER — EXTENDED RUNNER';

    return (
      <div
        className={`${compactGrid ? 'min-h-[126px] p-2.5 gap-1.5' : 'min-h-[188px] p-3.5 gap-2.5'} h-auto rounded-lg border flex flex-col justify-between min-w-0 trading-subcard ${surfaceClass}`}
        data-testid="profit-ladder-step4-runner"
      >
        {/* Top Row: Step 04 Extended Runner Title & Status */}
        <div className="flex flex-wrap items-center justify-between gap-1.5 min-w-0">
          <div className="min-w-0 flex-1">
            <div className="text-[11px] font-mono font-bold text-[#E2E8F0] leading-snug break-words" title={runnerTitle}>
              {runnerTitle}
            </div>
          </div>

          <div className={`flex items-center gap-1 text-[10px] font-mono tabular-nums font-bold whitespace-nowrap shrink-0 transition-colors duration-150 ${step.extendedRunnerEnabled === false ? 'text-[#64748B]' : statusTextClass}`}>
            {step.extendedRunnerEnabled === false ? (
              <>
                <Lock className="w-3 h-3 shrink-0" />
                <span>OFF</span>
              </>
            ) : isCompleted ? (
              <>
                <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                <span>EXITED</span>
              </>
            ) : isActive ? (
              <span>TRAILING LIVE</span>
            ) : (
              <>
                <Lock className="w-3 h-3 shrink-0" />
                <span>AUTO @ STEP 04</span>
              </>
            )}
          </div>
        </div>

        {/* Center Row: Ring + TP3 Reference Floor & Active 5m EMA9 Trail SL */}
        <div className="flex items-center gap-3 min-w-0">
          <CircularProgress
            percentage={isActive || isCompleted ? 100 : 0}
            size={compactGrid ? 46 : 54}
            strokeWidth={compactGrid ? 4 : 5}
            color={step.palette.stroke}
            trackColor={step.palette.track}
            glowColor={step.palette.glow}
            label={step.displayLabel}
            sublabel={isActive ? 'TRAIL' : undefined}
            isReversing={false}
            isCompleted={isCompleted}
            isLocked={isLocked}
          />

          <div className="min-w-0 flex-1 space-y-1.5 font-mono tabular-nums">
            <div className="rounded-md bg-[#060B14] border border-[#23324B] px-2.5 py-1.5 min-w-0">
              <div className="text-[9px] uppercase tracking-wider text-[#94A3B8] leading-tight whitespace-normal break-words">
                PROTECTED FLOOR: STEP 04 (100% NET)
              </div>
              <div className="text-xs font-bold text-[#10B981] mt-0.5 leading-tight whitespace-normal">
                ${formatLadderPriceValue(floorPrice, symbol)}
              </div>
            </div>

            <div className="rounded-md bg-[#0E1626] border border-[#23324B] px-2.5 py-1.5 min-w-0 transition-colors duration-150">
              <div className="text-[9px] uppercase tracking-wider text-[#94A3B8] leading-tight whitespace-normal break-words">
                ACTIVE 5m EMA9 TRAIL SL
              </div>
              <div className={`text-xs font-bold mt-0.5 leading-tight whitespace-normal ${isActive ? 'text-[#10B981]' : 'text-[#94A3B8]'}`}>
                ${formatLadderPriceValue(trailSlPrice, symbol)}
              </div>
            </div>
          </div>
        </div>

        {/* Thin Horizontal Step Progress Track */}
        <div className="w-full h-1.5 rounded-full bg-[#060B14] border border-[#23324B] overflow-hidden shrink-0">
          <div
            className="h-full rounded-full"
            style={{
              width: `${isActive || isCompleted ? 100 : 0}%`,
              background: step.palette.barGradient,
              transition: 'width 150ms linear',
            }}
          />
        </div>

        {/* Footer: Lot Allocation + Live Timer / Status */}
        <div className="flex flex-col justify-between gap-1 pt-1.5 border-t border-[#23324B] min-w-0">
          <div
            className="text-[10.5px] font-medium text-[#E2E8F0] whitespace-normal break-words leading-snug"
            title={step.actionLabel}
          >
            {step.actionLabel}
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] font-mono tabular-nums text-[#94A3B8] min-w-0 leading-tight">
            <span className="break-words">{step.lotBadge}</span>
            {isActive && isTradeActive ? (
              <span className="inline-flex items-center gap-1 shrink-0 text-[#10B981] font-semibold">
                <Clock className="w-3 h-3 text-[#10B981]" />
                {formatDurationMMSS(elapsedSeconds)}
              </span>
            ) : isCompleted ? (
              <span className="text-[#10B981] font-semibold shrink-0">Closed</span>
            ) : step.extendedRunnerEnabled === false ? (
              <span className="shrink-0 text-[#94A3B8]">STEP 04 Closes 100%</span>
            ) : (
              <span className="shrink-0 text-[#94A3B8]">Floor: STEP 04</span>
            )}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      className={`${compactGrid ? 'min-h-[126px] p-2.5 gap-1.5' : 'min-h-[188px] p-3.5 gap-2.5'} h-auto rounded-lg border flex flex-col justify-between min-w-0 trading-subcard ${surfaceClass}`}
    >
      {/* Top Row: Step Index & Status Label */}
      <div className="flex flex-wrap items-center justify-between gap-1.5 min-w-0">
        <div className="flex flex-wrap items-center gap-1.5 min-w-0 text-[11px] font-mono tabular-nums">
          <span className="font-bold text-[#E2E8F0] whitespace-nowrap shrink-0">{step.stepLabel}</span>
          <span className="text-[#64748B] shrink-0" aria-hidden="true">·</span>
          <span className="text-[#94A3B8] break-words">{milestoneMeta}</span>
        </div>

        <div className={`flex items-center gap-1 text-[10px] font-mono tabular-nums font-bold whitespace-nowrap shrink-0 transition-colors duration-150 ${step.displayLabel === 'SYNC SL' ? 'text-[#F59E0B]' : statusTextClass}`}>
          {isCompleted ? (
            <>
              <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
              <span>COMPLETED</span>
            </>
          ) : step.displayLabel === 'SYNC SL' ? (
            <>
              <Clock className="w-3.5 h-3.5 shrink-0 text-[#F59E0B]" />
              <span>SYNCING EXCH SL</span>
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

      {/* Center Row: SVG Progress Ring + Target Price & Payout */}
      <div className="flex items-center gap-3 min-w-0">
        <CircularProgress
          percentage={step.progressPct}
          size={compactGrid ? 46 : 58}
          strokeWidth={compactGrid ? 4 : 5}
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
          <div className="text-[10.5px] text-[#94A3B8] font-medium leading-tight">
            {strategyType === 'OPTIONS' ? 'Target Payout' : 'Target Price'}
          </div>
          <div className="font-mono tabular-nums text-sm font-bold text-[#F8FAFC] whitespace-normal break-words leading-tight">
            {strategyType === 'OPTIONS'
              ? `${formatSignedInr(step.targetProfitInr)}`
              : `$${formatLadderPriceValue(step.targetPrice, symbol)}`}
          </div>
          <div className="font-mono tabular-nums text-[11px] text-[#E2E8F0] whitespace-normal break-words leading-snug">
            {strategyType === 'OPTIONS' ? (
              <>
                <span>{formatSignedInr(step.targetProfitInr)}</span>
                {step.targetOptionPremium !== undefined && (
                  <span className="text-[#64748B]"> · Prem ${step.targetOptionPremium.toFixed(2)}</span>
                )}
              </>
            ) : (
              <span className="text-[#10B981] font-semibold">
                {formatSignedUsd(step.targetProfitUsd, '$')} ({formatSignedInr(step.targetProfitInr)})
              </span>
            )}
          </div>
        </div>
      </div>

      {/* Thin Horizontal Step Progress Track */}
      <div className="w-full h-1.5 rounded-full bg-[#060B14] border border-[#23324B] overflow-hidden shrink-0">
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

      {/* Footer: Dynamic Lot Action + Remaining Distance / Timer */}
      <div className="flex flex-col justify-between gap-1 pt-1.5 border-t border-[#23324B] min-w-0">
        <div
          className="text-[10.5px] font-medium text-[#E2E8F0] whitespace-normal break-words leading-snug"
          title={step.actionLabel}
        >
          {step.actionLabel}
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] font-mono tabular-nums text-[#94A3B8] min-w-0 leading-tight">
          <span className="break-words">{step.lotBadge}</span>
          {isActive && isTradeActive ? (
            <span className="inline-flex items-center gap-1 shrink-0 text-[#E2E8F0]">
              <Clock className="w-3 h-3 text-[#94A3B8]" />
              {formatDurationMMSS(elapsedSeconds)}
            </span>
          ) : isCompleted ? (
            <span className="text-[#10B981] font-semibold shrink-0">Hit</span>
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

export const ProfitLadder: React.FC<ProfitLadderProps> = React.memo((props) => {
  const {
    symbol,
    currencyPrefix = '$',
    compact = false,
    compactGrid = false,
    collapsibleSteps = false,
  } = props;

  const {
    ladder,
    canonicalSymbol,
    pairSpec,
    isMicro15Strategy,
    effectiveAutoHedgeTriggerR,
    setAutoHedgeTriggerR,
    trailingStopOffsetPct,
    setTrailingStopOffsetPct,
    autoHedgeShieldArmed,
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
  } = useProfitLadderSync(props);

  const [offsetDraft, setOffsetDraft] = React.useState<string>(() =>
    trailingStopOffsetPct > 0 ? trailingStopOffsetPct.toFixed(2) : '0'
  );
  const [isEditingOffset, setIsEditingOffset] = React.useState(false);

  React.useEffect(() => {
    if (!isEditingOffset) {
      setOffsetDraft(trailingStopOffsetPct > 0 ? trailingStopOffsetPct.toFixed(2) : '0');
    }
  }, [trailingStopOffsetPct, isEditingOffset]);

  const commitOffsetDraft = React.useCallback(
    (rawVal: string) => {
      const clamped = clampTrailingStopOffsetPct(rawVal);
      setOffsetDraft(clamped > 0 ? clamped.toFixed(2) : '0');
      setIsEditingOffset(false);
      void setTrailingStopOffsetPct(clamped);
    },
    [setTrailingStopOffsetPct]
  );

  // Compact 1-Line Summary Bar with [Expand Steps] Accordion for Desktop Right Execution Rail
  if (collapsibleSteps && !stepsExpanded) {
    return (
      <section
        id="profit-ladder-card"
        className="rounded-lg border border-[#23324B] bg-[#141E30] trading-card p-3 min-w-0 max-w-full space-y-2"
        aria-label="Profit Ladder Summary"
      >
        <div className="space-y-1.5 min-w-0">
          <div className="flex flex-wrap items-center justify-between gap-1.5 min-w-0">
            <div className="flex items-center gap-2 min-w-0">
              <span className="text-[12px] font-semibold text-[#E2E8F0] whitespace-nowrap shrink-0">
                Profit Ladder
              </span>
              <span
                className={`inline-flex items-center px-1.5 py-0.5 rounded border border-[#23324B] bg-[#1B283E] font-mono tabular-nums text-[9.5px] font-bold uppercase whitespace-nowrap shrink-0 ${
                  isShort ? 'text-[#F87171]' : 'text-[#10B981]'
                }`}
              >
                {ladder.side}
              </span>
            </div>

            <button
              type="button"
              onClick={() => setStepsExpanded(true)}
              aria-expanded={false}
              className="min-h-[44px] min-w-[44px] px-2 py-1 text-xs sm:text-[11px] font-medium text-[#38BDF8] hover:underline inline-flex items-center justify-center gap-1 transition cursor-pointer whitespace-nowrap shrink-0"
            >
              <span>Expand Steps</span>
            </button>
          </div>

          <div className="text-[11px] font-mono tabular-nums text-[#94A3B8] leading-snug break-words">
            {ladder.isTradeActive
              ? `${ladder.isRunnerActive || ladder.highestStageReached >= 4 ? 'RUNNER' : `STEP 0${Math.min(4, Math.max(1, ladder.highestStageReached + 1))}/04`} · ${liveDualPnl.inrText}`
              : `STEP 02 $${formatLadderPriceValue(ladder.tp1, canonicalSymbol)} · STEP 03 $${formatLadderPriceValue(ladder.tp2, canonicalSymbol)} · STEP 04 $${formatLadderPriceValue(ladder.tp3, canonicalSymbol)}`}
          </div>
        </div>

        {/* Ultra-slim 1-line continuum progress bar */}
        <div className="relative h-1 w-full rounded-full bg-[#060B14] border border-[#23324B]/70 overflow-hidden">
          <div
            className="absolute top-0 bottom-0 w-px bg-[#64748B] z-10"
            style={{ left: `${entryAnchorPct}%` }}
            aria-hidden="true"
          />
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
          <div
            className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-2 h-2 rounded-full border border-[#060B14] z-20"
            style={{
              left: `${markerLeftPct}%`,
              backgroundColor: ladder.isTradeActive ? ladder.overallPalette.solid : '#94A3B8',
              transition: 'left 150ms linear',
            }}
          />
        </div>
      </section>
    );
  }

  return (
    <section
      id="profit-ladder-card"
      className={`rounded-lg border border-[#23324B] bg-[#141E30] trading-card ${
        compact ? 'p-3 space-y-2.5' : 'p-4 space-y-3.5'
      } min-w-0 max-w-full`}
      aria-label="Profit Ladder"
    >
      {/* ═══════════════════════════════════════════════════════════
          HEADER: FIXED HEIGHT, ZERO-WRAP TITLE, DIRECTION & LIVE PNL
          ═══════════════════════════════════════════════════════════ */}
      <div className="min-h-[48px] flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-[#23324B] min-w-0">
        <div className="space-y-1 min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5 min-w-0">
            <Target className="w-4 h-4 shrink-0 text-[#38BDF8]" />
            <h3 className="text-xs sm:text-[13px] font-bold tracking-wide text-[#E2E8F0] whitespace-nowrap shrink-0">
              Profit Ladder
            </h3>
            <span className="text-[#64748B] shrink-0" aria-hidden="true">·</span>
            {/* Explicit Direction + Status Label (LONG always Green, SHORT always Red) */}
            <span
              className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded font-mono tabular-nums text-[11px] font-bold whitespace-nowrap transition-colors duration-150 ${sideColors.badge}`}
              data-testid="profit-ladder-direction-status"
            >
              {isShort ? (
                <TrendingDown className="w-3.5 h-3.5 shrink-0" />
              ) : (
                <TrendingUp className="w-3.5 h-3.5 shrink-0" />
              )}
              <span>{ladder.directionBadgeText}</span>
            </span>
            <button
              type="button"
              onClick={() => {
                if (typeof window !== 'undefined') {
                  window.dispatchEvent(new CustomEvent('delta:open-risk-ladder-tab'));
                }
              }}
              className="ml-auto sm:ml-1 px-1.5 py-0.5 rounded bg-[#0E1626] hover:bg-[#1B283E] border border-[#23324B] hover:border-[#38BDF8]/50 text-[10px] font-mono font-medium text-[#38BDF8] transition cursor-pointer whitespace-nowrap shrink-0"
              title="Open Risk Settings → Ladder Management"
            >
              Manage Ladder Rules →
            </button>
          </div>

          <div className="h-4 flex items-center gap-x-2 text-[11px] text-[#94A3B8] font-mono tabular-nums whitespace-nowrap overflow-hidden">
            <span className="text-[#E2E8F0] font-medium shrink-0">{ladder.strategyLabel}</span>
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

        {/* Authoritative Live PnL Readout + Optional Collapse Accordion Button */}
        <div className="flex items-center gap-2 shrink-0">
          <div className="min-w-[96px] min-h-[36px] flex flex-col justify-center items-end text-right font-mono tabular-nums shrink-0 whitespace-nowrap">
            <div className={`text-sm font-bold leading-tight transition-colors duration-150 ${ladder.isTradeActive ? getPnlColorClass(liveDualPnl.rawPnlUsd) : 'text-[#94A3B8] font-medium'}`}>
              {liveDualPnl.inrText}
            </div>
            <div className="h-4 text-[10.5px] text-[#94A3B8] leading-tight whitespace-nowrap">
              {ladder.isTradeActive
                ? ladder.isDrawdown
                  ? `-${ladder.drawdownPct}% to SL`
                  : ladder.isRunnerActive
                  ? 'Runner Active'
                  : `STEP 0${Math.min(4, Math.max(1, ladder.highestStageReached + 1))}/04`
                : 'Standby'}
            </div>
          </div>
          {collapsibleSteps && (
            <button
              type="button"
              onClick={() => setStepsExpanded(false)}
              aria-expanded={true}
              className="min-h-[44px] sm:min-h-0 px-3 py-2 sm:px-2 sm:py-1 rounded-md bg-[#0E1626] hover:bg-[#1B283E] border border-[#23324B] text-xs sm:text-[10px] font-mono font-semibold text-[#94A3B8] hover:text-[#38BDF8] inline-flex items-center justify-center gap-1 transition cursor-pointer whitespace-nowrap shrink-0"
              title="Collapse Profit Ladder to 1-line summary"
            >
              <span>Collapse</span>
              <ChevronUp className="w-3.5 h-3.5 sm:w-3 sm:h-3 shrink-0" />
            </button>
          )}
        </div>
      </div>

      {/* Protected Stop-Loss Floor Status Pill + Exchange Sync Status (non-blocking) */}
      <div
        className={`min-h-[32px] flex flex-wrap items-center justify-between gap-2 px-3 py-1 rounded-lg border border-[#23324B] bg-[#0E1626] text-[11px] font-mono tabular-nums min-w-0 ${
          stopLossSyncStatus === 'FAILED'
            ? 'text-[#F87171]'
            : stopLossSyncStatus === 'SYNCING' || stopLossSyncStatus === 'RETRYING' || stopLossSyncStatus === 'RECONCILING'
            ? 'text-[#F59E0B]'
            : isStrictlyBeProtected
            ? 'text-[#10B981]'
            : 'text-[#E2E8F0]'
        }`}
        data-testid="profit-ladder-sl-sync-strip"
      >
        <span className="flex items-center gap-1.5 min-w-0 truncate">
          {stopLossSyncStatus === 'FAILED' ? (
            <ShieldAlert className="w-3.5 h-3.5 text-[#F87171] shrink-0" />
          ) : stopLossSyncStatus === 'SYNCING' || stopLossSyncStatus === 'RETRYING' || stopLossSyncStatus === 'RECONCILING' ? (
            <Clock className="w-3.5 h-3.5 text-[#F59E0B] shrink-0" />
          ) : isStrictlyBeProtected ? (
            <ShieldCheck className="w-3.5 h-3.5 text-[#10B981] shrink-0" />
          ) : (
            <Shield className="w-3.5 h-3.5 text-[#94A3B8] shrink-0" />
          )}
          <span className="font-bold tracking-wide truncate">{unifiedProtectedSlLabel}</span>
        </span>
        <div className="flex items-center gap-2 shrink-0">
          {effectiveIsTradeActive && executionMode === 'LIVE' && (
            <span
              className={`px-1.5 py-0.5 rounded bg-[#1B283E] text-[9.5px] font-bold uppercase tracking-wider ${
                stopLossSyncStatus === 'SYNCED'
                  ? 'text-[#10B981]'
                  : stopLossSyncStatus === 'FAILED'
                  ? 'text-[#F87171]'
                  : 'text-[#F59E0B]'
              }`}
              title={stopLossSyncError || `Exchange protective stop status: ${stopLossSyncStatus}`}
              data-testid="profit-ladder-sync-badge"
            >
              {stopLossSyncStatus}
            </span>
          )}
          <span className="text-[#94A3B8] font-semibold">
            {ladder.isTradeActive ? `Stage ${ladder.highestStageReached}/4` : 'Standby'}
          </span>
        </div>
      </div>

      {/* Intended vs Exchange-Confirmed Stop comparison strip whenever they diverge or sync fails */}
      {effectiveIsTradeActive &&
        executionMode === 'LIVE' &&
        (stopLossSyncStatus !== 'SYNCED' ||
          (liveExchangeSl !== null &&
            Math.abs(ladder.intendedStopLoss - liveExchangeSl) >= pairSpec.tickSize * 0.5) ||
          (intendedStopLossFromServer !== null &&
            liveExchangeSl !== null &&
            Math.abs(intendedStopLossFromServer - liveExchangeSl) >= pairSpec.tickSize * 0.5)) && (
          <div
            className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 rounded-lg border border-[#23324B] bg-[#060B14] text-[10.5px] font-mono tabular-nums text-[#94A3B8]"
            data-testid="profit-ladder-intended-vs-confirmed"
          >
            <span>
              Intended SL:{' '}
              <strong className="text-[#38BDF8]">
                ${formatLadderPriceValue(ladder.intendedStopLoss, canonicalSymbol)}
              </strong>
            </span>
            <span>
              Exchange-Confirmed SL:{' '}
              <strong className={liveExchangeSl ? 'text-[#10B981]' : 'text-[#F59E0B]'}>
                {liveExchangeSl ? `$${formatLadderPriceValue(liveExchangeSl, canonicalSymbol)}` : 'Unconfirmed'}
              </strong>
            </span>
            {stopLossSyncError && (
              <span className="text-[#F87171] truncate max-w-full" title={stopLossSyncError}>
                {stopLossSyncError}
              </span>
            )}
          </div>
        )}

      {/* Unified Net Profit Engine Breakdown ($15 / $25 / $50 Strategy Priority) */}
      {ladder.strategyType !== 'OPTIONS' && ladder.netProfitBreakdown && (
        <div
          data-testid="profit-ladder-net-breakdown"
          className="px-3 py-2 rounded-lg border border-[#23324B] bg-[#0E1626] text-[10.5px] font-mono tabular-nums space-y-1"
        >
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
            <span>
              3.0R Target:{' '}
              <strong className="text-[#10B981]">
                +${ladder.netProfitBreakdown.selectedTargetUsd.toFixed(2)} EST
              </strong>{' '}
              <span className="text-[#64748B]">
                (@ ${formatLadderPriceValue(ladder.tp3, canonicalSymbol)})
              </span>
            </span>
            <span>
              Gross PnL:{' '}
              <strong className={ladder.netProfitBreakdown.grossPnlUsd >= 0 ? 'text-[#10B981]' : 'text-[#F87171]'}>
                {formatSignedUsd(ladder.netProfitBreakdown.grossPnlUsd)}
              </strong>
            </span>
            <span className="text-[#94A3B8]">
              Fees+GST:{' '}
              <strong className="text-[#E2E8F0]">
                -${(
                  ladder.netProfitBreakdown.entryFeeUsd +
                  ladder.netProfitBreakdown.estimatedExitFeeUsd +
                  ladder.netProfitBreakdown.gstUsd
                ).toFixed(2)}
              </strong>
              {' · '}Fund:{' '}
              <strong className="text-[#E2E8F0]">
                ${ladder.netProfitBreakdown.fundingUsd.toFixed(2)}
              </strong>
              {' · '}Slip:{' '}
              <strong className="text-[#E2E8F0]">
                -${ladder.netProfitBreakdown.slippageUsd.toFixed(2)}
              </strong>
            </span>
            <span>
              Est. Net:{' '}
              <strong className={ladder.netProfitBreakdown.estimatedNetPnlUsd >= 0 ? 'text-[#10B981]' : 'text-[#F87171]'}>
                {formatSignedUsd(ladder.netProfitBreakdown.estimatedNetPnlUsd)}
              </strong>{' '}
              <span className="text-[#38BDF8]">({ladder.netProfitBreakdown.targetProgressPct}%)</span>
            </span>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 pt-1 border-t border-[#23324B] text-[10px] text-[#94A3B8]">
            <span>
              Position State: <strong className="text-[#E2E8F0]">100% Full Position ({ladder.lots} cts) — No Partial Exits</strong>
            </span>
            <span>
              Trailing Mechanism:{' '}
              <strong className="text-[#38BDF8]">
                {trailingStopOffsetPct > 0
                  ? `${trailingStopOffsetPct.toFixed(2)}% Offset + ${ladder.isRunnerActive ? '5m EMA9+ATR' : 'Ladder Floors'}`
                  : ladder.isRunnerActive
                  ? '5m EMA9+ATR Trailing Stop'
                  : 'Protected Net Floor SL'}
              </strong>
            </span>
            <span>
              Exit Condition: <strong className="text-[#E2E8F0]">Strategy Target / Trailing SL / Kill Switch</strong>
            </span>
          </div>

          {/* Trailing Stop Offset % Input (Synchronized with Profit Ladder Floors) */}
          <div
            data-testid="profit-ladder-trailing-offset-bar"
            className="flex flex-wrap items-center justify-between gap-2 pt-1.5 border-t border-[#23324B] text-[10px]"
          >
            <div className="flex flex-wrap items-center gap-1.5 min-w-0">
              <label
                htmlFor="profit-ladder-trailing-offset-input"
                className="text-[#94A3B8] font-semibold whitespace-nowrap"
              >
                Trailing Stop Offset %
              </label>
              <div className="inline-flex items-center rounded border border-[#23324B] bg-[#060B14] focus-within:border-[#38BDF8] px-1.5 py-0.5">
                <input
                  id="profit-ladder-trailing-offset-input"
                  data-testid="trailing-stop-offset-pct-input"
                  type="number"
                  min={0}
                  max={5}
                  step={0.05}
                  value={offsetDraft}
                  onFocus={() => setIsEditingOffset(true)}
                  onChange={(e) => setOffsetDraft(e.target.value)}
                  onBlur={(e) => commitOffsetDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.currentTarget.blur();
                    }
                  }}
                  aria-label="Trailing stop offset percentage"
                  className="w-12 bg-transparent text-[10.5px] font-bold text-[#E2E8F0] focus:outline-none tabular-nums text-right"
                />
                <span className="text-[#64748B] font-bold ml-0.5">%</span>
              </div>
              <div className="flex items-center gap-1">
                {TRAILING_STOP_OFFSET_PRESETS.map((preset) => {
                  const selected = Math.abs(trailingStopOffsetPct - preset) < 0.005;
                  return (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => {
                        setOffsetDraft(preset > 0 ? preset.toFixed(2) : '0');
                        setIsEditingOffset(false);
                        void setTrailingStopOffsetPct(preset);
                      }}
                      className={`px-1.5 py-0.5 rounded font-bold border transition cursor-pointer ${
                        selected
                          ? 'bg-[#38BDF8] border-[#38BDF8] text-[#082F49]'
                          : 'bg-[#141E30] border-[#23324B] text-[#94A3B8] hover:text-[#E2E8F0]'
                      }`}
                    >
                      {preset === 0 ? 'Off' : `${preset.toFixed(2)}%`}
                    </button>
                  );
                })}
              </div>
            </div>

            <span className="text-[#94A3B8] font-mono tabular-nums truncate">
              {trailingStopOffsetPct <= 0 ? (
                <span>Ladder Floors Only (Offset Off)</span>
              ) : effectiveIsTradeActive ? (
                ladder.pctTrailActive && ladder.pctTrailCandidate ? (
                  <span className="text-[#10B981] font-semibold">
                    Sync Lock: ${formatLadderPriceValue(ladder.intendedStopLoss, canonicalSymbol)} (Trail ${formatLadderPriceValue(ladder.pctTrailCandidate, canonicalSymbol)})
                  </span>
                ) : (
                  <span className="text-[#38BDF8]">
                    Arms past BE+Fees (${formatLadderPriceValue(ladder.feeBufferedBePrice, canonicalSymbol)})
                  </span>
                )
              ) : (
                <span className="text-[#38BDF8]">
                  Active @ {trailingStopOffsetPct.toFixed(2)}% behind mark (BE+Fees guarded)
                </span>
              )}
            </span>
          </div>
        </div>
      )}

      {/* Auto-Hedge Shield Telemetry Strip (live drawdown progress + quick presets) */}
      {ladder.autoHedgeArmed && (
        <div
          data-testid="auto-hedge-telemetry"
          className={`flex flex-col gap-1.5 px-3 py-1.5 rounded-lg border border-[#23324B] bg-[#0E1626] text-[11px] font-mono tabular-nums min-w-0 transition-colors duration-150 ${
            ladder.hedgeFiring || ladder.hedgeStatus?.includes('HEDGED') || ladder.hedgeStatus?.includes('REDUCE-ONLY')
              ? 'text-[#F59E0B]'
              : ladder.hedgeStatus?.includes('UNWOUND')
              ? 'text-[#10B981]'
              : 'text-[#38BDF8]'
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2 min-w-0">
            <span className="flex items-center gap-1.5 min-w-0 truncate">
              <Shield
                className={`w-3.5 h-3.5 shrink-0 ${
                  ladder.hedgeFiring || ladder.hedgeStatus?.includes('HEDGED')
                    ? 'text-[#F59E0B]'
                    : ladder.hedgeStatus?.includes('UNWOUND')
                    ? 'text-[#10B981]'
                    : 'text-[#38BDF8]'
                }`}
              />
              <span className="font-bold tracking-wide truncate">
                AUTO-HEDGE SHIELD · Current:{' '}
                <span className={(ladder.currentDrawdownR ?? 0) < 0 ? 'text-[#F87171]' : 'text-[#10B981]'}>
                  {(ladder.currentDrawdownR ?? 0) >= 0 ? '+' : ''}
                  {(ladder.currentDrawdownR ?? 0).toFixed(2)}R
                </span>{' '}
                / Trigger: <span className="text-[#E2E8F0]">{effectiveAutoHedgeTriggerR.toFixed(2)}R</span>
                {isMicro15Strategy && (
                  <span className="ml-1 text-[9.5px] text-[#F59E0B] font-semibold">($15 Floor &le; -0.65R)</span>
                )}
                {ladder.hedgeFiring ? (
                  <span className="text-[#F59E0B] font-extrabold"> → FIRING</span>
                ) : ladder.hedgeStatus && ladder.hedgeStatus !== 'STANDBY' && ladder.hedgeStatus !== 'OFF' ? (
                  <span className="text-[#F59E0B]"> · {ladder.hedgeStatus}</span>
                ) : null}
              </span>
            </span>
            <span className="text-[#94A3B8] font-semibold shrink-0 text-[10px]">
              @ <span className="text-[#E2E8F0] font-bold">${formatLadderPriceValue(ladder.hedgeTriggerPrice ?? 0, canonicalSymbol)}</span>
            </span>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-1.5 pt-0.5 border-t border-[#23324B] text-[10px]">
            <span className="text-[#94A3B8]">
              {isMicro15Strategy
                ? 'Trigger Preset ($15 Target Floor: -0.65R min · avoids FVG CE noise):'
                : 'Trigger Preset (Bypasses Entry Gates · 0-Margin Fallback):'}
            </span>
            <div className="flex items-center gap-1">
              {AUTO_HEDGE_TRIGGER_PRESETS.map((preset) => {
                const isBlockedForMicro15 =
                  isMicro15Strategy && preset > MICRO_15_RISK_RULES.minAutoHedgeTriggerR + 0.001;
                const isSelected = Math.abs(effectiveAutoHedgeTriggerR - preset) < 0.005;
                return (
                  <button
                    key={preset}
                    type="button"
                    disabled={isBlockedForMicro15}
                    title={
                      isBlockedForMicro15
                        ? 'Disabled on $15 Target: minimum Auto-Hedge trigger is floored at -0.65R'
                        : `Set Auto-Hedge trigger to ${preset.toFixed(2)}R`
                    }
                    onClick={() => {
                      if (isBlockedForMicro15) return;
                      void setAutoHedgeTriggerR(preset);
                    }}
                    className={`px-1.5 py-0.5 rounded font-bold border transition ${
                      isBlockedForMicro15
                        ? 'bg-[#060B14] border-[#23324B] text-[#64748B] cursor-not-allowed line-through'
                        : isSelected
                        ? 'bg-[#38BDF8] border-[#38BDF8] text-[#082F49] cursor-pointer'
                        : 'bg-[#141E30] border-[#23324B] text-[#94A3B8] hover:text-[#E2E8F0] cursor-pointer'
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
      <div className="space-y-2 min-w-0">
        <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-6 gap-2 text-[10.5px] font-mono tabular-nums">
          <div className="min-w-0">
            <div className="text-[#94A3B8] font-semibold">Entry</div>
            <div className="text-[#E2E8F0] font-bold truncate">
              ${formatLadderPriceValue(ladder.entryPrice, canonicalSymbol)}
            </div>
          </div>
          <div className="min-w-0">
            <div className="text-[#F87171] font-semibold">Initial SL</div>
            <div
              className="text-[#E2E8F0] font-bold truncate"
              title={`Immutable Initial SL (1R = $${formatLadderPriceValue(ladder.initialRiskDistance, canonicalSymbol)})`}
            >
              ${formatLadderPriceValue(ladder.initialStopLoss, canonicalSymbol)}
            </div>
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-1 font-semibold">
              <span className={isStrictlyBeProtected ? 'text-[#10B981]' : 'text-[#F87171]'}>
                {ladder.isRunnerActive ? 'Trail SL' : 'Active SL'}
              </span>
              {effectiveIsTradeActive && executionMode === 'LIVE' && (
                <span
                  className={`text-[9px] font-bold px-1 rounded bg-[#1B283E] ${
                    stopLossSyncStatus === 'FAILED'
                      ? 'text-[#F87171]'
                      : stopLossSyncStatus === 'SYNCED' && liveExchangeSl && liveExchangeSl > 0
                      ? isStrictlyBeProtected
                        ? 'text-[#10B981]'
                        : 'text-[#38BDF8]'
                      : 'text-[#F59E0B]'
                  }`}
                  title={
                    liveExchangeSl && liveExchangeSl > 0
                      ? `Exchange-confirmed Delta India stop: $${formatLadderPriceValue(liveExchangeSl, canonicalSymbol)} (${stopLossSyncStatus})`
                      : `Protective stop status: ${stopLossSyncStatus}`
                  }
                >
                  {stopLossSyncStatus === 'SYNCED' && liveExchangeSl && liveExchangeSl > 0
                    ? isStrictlyBeProtected
                      ? 'SYNCED · BE+'
                      : 'SYNCED'
                    : stopLossSyncStatus}
                </span>
              )}
            </div>
            <div
              className={`font-bold truncate ${isStrictlyBeProtected ? 'text-[#10B981]' : 'text-[#E2E8F0]'}`}
              title={
                effectiveIsTradeActive && executionMode === 'LIVE' && liveExchangeSl
                  ? `Exchange-confirmed stop: $${formatLadderPriceValue(liveExchangeSl, canonicalSymbol)}`
                  : `Active Protective SL: $${formatLadderPriceValue(unifiedDisplaySl, canonicalSymbol)}`
              }
            >
              {effectiveIsTradeActive && executionMode === 'LIVE' && liveExchangeSl && liveExchangeSl > 0
                ? `$${formatLadderPriceValue(liveExchangeSl, canonicalSymbol)}`
                : `$${formatLadderPriceValue(unifiedDisplaySl, canonicalSymbol)}`}
            </div>
          </div>
          <div className="min-w-0">
            <div className="text-[#38BDF8] font-semibold">
              {ladder.strategyType === 'OPTIONS'
                ? 'TP1 (25%)'
                : '3.0R Target'}
            </div>
            <div className="text-[#E2E8F0] font-bold truncate">
              ${formatLadderPriceValue(ladder.tp3, canonicalSymbol)}
            </div>
          </div>
          <div className="min-w-0">
            <div className="text-[#10B981] font-semibold">
              {ladder.strategyType === 'OPTIONS'
                ? 'TP2 (50%)'
                : 'Protected Floor'}
            </div>
            <div className="text-[#E2E8F0] font-bold truncate">
              ${formatLadderPriceValue(ladder.protectedProfitFloorPrice, canonicalSymbol)}
            </div>
          </div>
          <div className="min-w-0 sm:text-right">
            <div className="text-[#34D399] font-semibold">
              {ladder.strategyType === 'OPTIONS'
                ? 'TP3 (70%)'
                : '100% Full Position'}
            </div>
            <div className="text-[#E2E8F0] font-bold truncate">
              {ladder.lots} cts (Full Hold)
            </div>
          </div>
        </div>

        {/* 60fps Track */}
        <div className="relative h-2.5 w-full rounded-full bg-[#060B14] border border-[#23324B] overflow-hidden">
          {/* Entry Anchor Line at 25% */}
          <div
            className="absolute top-0 bottom-0 w-px bg-[#64748B] z-10"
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
            className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-2.5 h-2.5 rounded-full border border-[#060B14] z-20"
            style={{
              left: `${markerLeftPct}%`,
              backgroundColor: ladder.isTradeActive ? ladder.overallPalette.solid : '#94A3B8',
              transition: 'left 150ms linear',
            }}
            title={`Mark: $${formatLadderPriceValue(ladder.markPrice, canonicalSymbol)}`}
          />
        </div>

        <div className="min-h-[18px] flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-[10.5px] font-mono tabular-nums text-[#94A3B8]">
          <span className="shrink-0">
            Mark:{' '}
            <strong className="text-[#E2E8F0]">
              ${formatLadderPriceValue(ladder.markPrice, canonicalSymbol)}
            </strong>
          </span>
          <span className="shrink-0">
            1R:{' '}
            <strong className="text-[#E2E8F0]">
              ${formatLadderPriceValue(ladder.initialRiskDistance, canonicalSymbol)}
            </strong>
          </span>
          <span className="shrink-0">
            Stage:{' '}
            <strong className="text-[#38BDF8]">{ladder.currentStageLabel}</strong>
          </span>
          <span
            className="shrink-0"
            title="Estimated P&L at current protective stop price (subject to market execution slippage — not guaranteed)"
          >
            Est. Stop Level P&amp;L:{' '}
            <strong className={ladder.protectedProfitFloorUsd >= 0 ? 'text-[#10B981]' : 'text-[#F87171]'}>
              ${formatLadderPriceValue(ladder.protectedProfitFloorPrice, canonicalSymbol)} (
              {formatSignedUsd(ladder.protectedProfitFloorUsd)} ·{' '}
              {ladder.protectedProfitFloorR >= 0 ? '+' : ''}
              {ladder.protectedProfitFloorR.toFixed(2)}R)
            </strong>
          </span>
        </div>
      </div>

      {/* ═══════════════════════════════════════════════════════════
          EARLY +1.0R BREAKEVEN LOCK MILESTONE (ABOVE STEP 01 · TP1)
          ═══════════════════════════════════════════════════════════ */}
      {!compactGrid && ladder.strategyType !== 'OPTIONS' && (
        <div
          data-testid="profit-ladder-be-lock-1r"
          className="rounded-lg border border-[#23324B] bg-[#0E1626] px-3 py-2 flex flex-col gap-1.5 min-w-0 transition-colors duration-150"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 min-w-0 text-[11px] font-mono tabular-nums">
            <div className="flex items-center gap-1.5 min-w-0 overflow-hidden">
              {ladder.earlyBeStatus === 'COMPLETED' ? (
                <CheckCircle2 className="w-3.5 h-3.5 text-[#10B981] shrink-0" />
              ) : ladder.earlyBeStatus === 'SYNCING_SL' ? (
                <Clock className="w-3.5 h-3.5 text-[#F59E0B] shrink-0" />
              ) : (
                <Shield className="w-3.5 h-3.5 text-[#38BDF8] shrink-0" />
              )}
              <span className="font-bold text-[#E2E8F0] whitespace-nowrap shrink-0">
                STEP 01 — FEE-BUFFERED BE / ARM (+1.0R)
              </span>
              <span className="text-[#64748B] shrink-0" aria-hidden="true">·</span>
              <span className="text-[#E2E8F0] truncate">
                Trigger{' '}
                <strong className="text-[#38BDF8]">
                  ${formatLadderPriceValue(ladder.oneRPrice, canonicalSymbol)}
                </strong>{' '}
                <span className="text-[#10B981] font-semibold">
                  (+${(Math.abs(ladder.oneRPrice - ladder.entryPrice) * computePairCoinQty(ladder.lots, canonicalSymbol)).toFixed(2)})
                </span>
                {' '}→ Dynamic BE+Fees{' '}
                <strong className="text-[#10B981]">
                  ${formatLadderPriceValue(ladder.feeBufferedBePrice, canonicalSymbol)}
                </strong>{' '}
                <span className="text-[#94A3B8]">
                  ({ladder.breakevenBreakdown.totalBufferPct.toFixed(2)}%)
                </span>
              </span>
            </div>

            <div
              className={`flex items-center gap-1 text-[10px] font-bold whitespace-nowrap shrink-0 ${
                ladder.earlyBeStatus === 'COMPLETED'
                  ? 'text-[#10B981]'
                  : ladder.earlyBeStatus === 'SYNCING_SL'
                  ? 'text-[#F59E0B]'
                  : ladder.earlyBeStatus === 'ACTIVE'
                  ? 'text-[#38BDF8]'
                  : 'text-[#94A3B8]'
              }`}
            >
              {ladder.earlyBeStatus === 'COMPLETED' ? (
                <>
                  <CheckCircle2 className="w-3 h-3 shrink-0" />
                  <span>COMPLETED</span>
                </>
              ) : ladder.earlyBeStatus === 'SYNCING_SL' ? (
                <>
                  <Clock className="w-3 h-3 shrink-0" />
                  <span>SYNCING EXCH SL</span>
                </>
              ) : ladder.earlyBeStatus === 'ACTIVE' ? (
                <span>ACTIVE · {ladder.earlyBeProgressPct}%</span>
              ) : (
                <>
                  <Lock className="w-3 h-3 shrink-0" />
                  <span>LOCKED</span>
                </>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2 min-w-0">
            <div className="flex-1 h-1.5 rounded-full bg-[#060B14] border border-[#23324B] overflow-hidden">
              <div
                className="h-full rounded-full"
                style={{
                  width: `${ladder.earlyBeStatus === 'COMPLETED' ? 100 : ladder.earlyBeProgressPct}%`,
                  background:
                    ladder.earlyBeStatus === 'COMPLETED'
                      ? 'linear-gradient(90deg, #059669 0%, #10B981 100%)'
                      : ladder.earlyBeStatus === 'SYNCING_SL'
                      ? 'linear-gradient(90deg, #D97706 0%, #F59E0B 100%)'
                      : 'linear-gradient(90deg, #0284C7 0%, #38BDF8 100%)',
                  transition: 'width 150ms linear',
                }}
              />
            </div>
            <span className="text-[10px] font-mono text-[#94A3B8] whitespace-nowrap shrink-0">
              {ladder.earlyBeStatus === 'COMPLETED'
                ? '100% Open · BE+Fees Verified'
                : ladder.earlyBeStatus === 'SYNCING_SL'
                ? 'Awaiting Bracket SL Confirm'
                : '100% Open for TP1 (+1.5R)'}
            </span>
          </div>
        </div>
      )}

      {/* ═══════════════════════════════════════════════════════════
          STEP 01–04 + RUNNER PROGRESS CARDS (2-COLUMN SUB-GRID)
          ═══════════════════════════════════════════════════════════ */}
      {compactGrid ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 min-w-0">
          {ladder.strategyType !== 'OPTIONS' && (
            <div
              data-testid="profit-ladder-be-lock-1r"
              className="sm:col-span-2 rounded-lg border border-[#23324B] bg-[#0E1626] px-2.5 py-2 flex flex-col gap-1 min-w-0 transition-colors duration-150"
            >
              <div className="flex flex-wrap items-center justify-between gap-1.5 min-w-0 text-[10.5px] font-mono tabular-nums">
                <div className="flex items-center gap-1.5 min-w-0 overflow-hidden">
                  {ladder.earlyBeStatus === 'COMPLETED' ? (
                    <CheckCircle2 className="w-3.5 h-3.5 text-[#10B981] shrink-0" />
                  ) : ladder.earlyBeStatus === 'SYNCING_SL' ? (
                    <Clock className="w-3.5 h-3.5 text-[#F59E0B] shrink-0" />
                  ) : (
                    <Shield className="w-3.5 h-3.5 text-[#38BDF8] shrink-0" />
                  )}
                  <span className="font-bold text-[#E2E8F0] whitespace-nowrap shrink-0">
                    STEP 01 · +1.0R BE+FEES
                  </span>
                  <span className="text-[#64748B] shrink-0" aria-hidden="true">·</span>
                  <span className="text-[#E2E8F0] truncate">
                    <strong className="text-[#38BDF8]">${formatLadderPriceValue(ladder.oneRPrice, canonicalSymbol)}</strong>
                    {' '}→ <strong className="text-[#10B981]">${formatLadderPriceValue(ladder.feeBufferedBePrice, canonicalSymbol)}</strong>
                  </span>
                </div>
                <span className={`text-[10px] font-bold shrink-0 ${ladder.earlyBeStatus === 'COMPLETED' ? 'text-[#10B981]' : ladder.earlyBeStatus === 'SYNCING_SL' ? 'text-[#F59E0B]' : ladder.earlyBeStatus === 'ACTIVE' ? 'text-[#38BDF8]' : 'text-[#94A3B8]'}`}>
                  {ladder.earlyBeStatus === 'COMPLETED' ? 'COMPLETED' : ladder.earlyBeStatus === 'SYNCING_SL' ? 'SYNCING' : ladder.earlyBeStatus === 'ACTIVE' ? `${ladder.earlyBeProgressPct}%` : 'LOCKED'}
                </span>
              </div>
              <div className="flex items-center gap-2 min-w-0">
                <div className="flex-1 h-1.5 rounded-full bg-[#060B14] border border-[#23324B] overflow-hidden">
                  <div
                    className="h-full rounded-full"
                    style={{
                      width: `${ladder.earlyBeStatus === 'COMPLETED' ? 100 : ladder.earlyBeProgressPct}%`,
                      background:
                        ladder.earlyBeStatus === 'COMPLETED'
                          ? 'linear-gradient(90deg, #059669 0%, #10B981 100%)'
                          : ladder.earlyBeStatus === 'SYNCING_SL'
                          ? 'linear-gradient(90deg, #D97706 0%, #F59E0B 100%)'
                          : 'linear-gradient(90deg, #0284C7 0%, #38BDF8 100%)',
                    }}
                  />
                </div>
                <span className="text-[9.5px] font-mono text-[#94A3B8] whitespace-nowrap shrink-0">
                  {ladder.breakevenBreakdown.totalBufferPct.toFixed(2)}% buf
                </span>
              </div>
            </div>
          )}
          {ladder.steps.map((step) => (
            <LadderStepCard
              key={step.stepNumber}
              step={step}
              strategyType={ladder.strategyType}
              currencyPrefix={currencyPrefix}
              isTradeActive={ladder.isTradeActive}
              elapsedSeconds={elapsedSeconds}
              symbol={canonicalSymbol}
              compactGrid
            />
          ))}
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 min-w-0">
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
      )}
    </section>
  );
});

ProfitLadder.displayName = 'ProfitLadder';

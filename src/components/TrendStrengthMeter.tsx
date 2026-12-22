import React, { useMemo, useRef, useState } from 'react';
import { motion, useReducedMotion } from 'framer-motion';
import { ChevronDown, Minus, TrendingDown, TrendingUp } from 'lucide-react';
import type { MaSlopeData } from '../types';
import { useAiMatrixCorrelation } from '../context/AiMatrixCorrelationContext';
import { PortalPopover } from './PortalPopover';

export type TrendStrengthTier = 'Strong' | 'Moderate' | 'Weak';

export interface TrendStrengthSnapshot {
  score: number;
  tier: TrendStrengthTier;
  matrixScore: number;
  slopeScore: number;
  alignmentAdjustment: number;
  alignmentStatus: 'Aligned' | 'Divergent' | 'Flat';
  activeSegments: number;
  directionLabel: 'Bullish' | 'Bearish' | 'Neutral';
  summary: string;
}

function clamp(val: number, min: number, max: number): number {
  if (!Number.isFinite(val)) return min;
  return Math.max(min, Math.min(max, val));
}

/**
 * Computes combined Trend Strength (0-100 -> Strong / Moderate / Weak)
 * from AI Matrix convictionPct (55% weight) and 15m MA Slope momentum (45% weight),
 * adjusted for directional confluence or divergence.
 */
export function computeTrendStrength(
  convictionPct: number,
  maSlopeData?: MaSlopeData | null,
  directionalBias: 'BULLISH' | 'BEARISH' | 'NEUTRAL' = 'NEUTRAL'
): TrendStrengthSnapshot {
  const matrixScore = clamp(Math.round(Number.isFinite(convictionPct) ? convictionPct : 0), 0, 100);

  const rawSlopePct = typeof maSlopeData?.slopePct === 'number' && Number.isFinite(maSlopeData.slopePct)
    ? maSlopeData.slopePct
    : 0;
  const absSlopePct = Math.abs(rawSlopePct);
  const absAngleDeg = Math.abs(
    typeof maSlopeData?.angleDeg === 'number' && Number.isFinite(maSlopeData.angleDeg)
      ? maSlopeData.angleDeg
      : 0
  );
  const streakCandles = Math.max(1, Number(maSlopeData?.streakCandles || 1));
  const slopeDir = maSlopeData?.direction ?? (rawSlopePct >= 0.02 ? 'UP' : rawSlopePct <= -0.02 ? 'DOWN' : 'FLAT');

  // 15m MA Slope momentum sub-score (0-100)
  const slopeScore =
    slopeDir === 'FLAT'
      ? clamp(Math.round(14 + absSlopePct * 850), 10, 34)
      : clamp(
          Math.round(
            Math.min(1, absSlopePct / 0.14) * 55 +
              Math.min(1, absAngleDeg / 50) * 25 +
              Math.min(1, streakCandles / 5) * 20
          ),
          25,
          100
        );

  // Confluence adjustment between AI Matrix directional bias & 15m MA Slope direction
  let alignmentStatus: 'Aligned' | 'Divergent' | 'Flat' = 'Flat';
  let alignmentAdjustment = 0;

  if (slopeDir === 'FLAT' || directionalBias === 'NEUTRAL') {
    alignmentStatus = 'Flat';
    alignmentAdjustment = slopeDir === 'FLAT' ? -6 : 0;
  } else if (
    (slopeDir === 'UP' && directionalBias === 'BULLISH') ||
    (slopeDir === 'DOWN' && directionalBias === 'BEARISH')
  ) {
    alignmentStatus = 'Aligned';
    alignmentAdjustment = 5;
  } else {
    alignmentStatus = 'Divergent';
    alignmentAdjustment = -15;
  }

  const combinedScore = clamp(
    Math.round(matrixScore * 0.55 + slopeScore * 0.45 + alignmentAdjustment),
    0,
    100
  );

  let tier: TrendStrengthTier;
  if (combinedScore >= 72 && slopeDir !== 'FLAT' && alignmentStatus !== 'Divergent') {
    tier = 'Strong';
  } else if (combinedScore >= 46) {
    tier = 'Moderate';
  } else {
    tier = 'Weak';
  }

  const activeSegments =
    combinedScore >= 85 ? 5 : combinedScore >= 72 ? 4 : combinedScore >= 56 ? 3 : combinedScore >= 36 ? 2 : 1;

  const directionLabel: 'Bullish' | 'Bearish' | 'Neutral' =
    directionalBias === 'BULLISH'
      ? 'Bullish'
      : directionalBias === 'BEARISH'
      ? 'Bearish'
      : slopeDir === 'UP'
      ? 'Bullish'
      : slopeDir === 'DOWN'
      ? 'Bearish'
      : 'Neutral';

  const summary =
    tier === 'Strong'
      ? `${directionLabel} trend backed by ${matrixScore}% AI Matrix conviction and aligned 15m MA slope.`
      : tier === 'Moderate'
      ? alignmentStatus === 'Divergent'
        ? `Developing ${directionLabel.toLowerCase()} bias tempered by counter-trend 15m MA slope.`
        : `Steady ${directionLabel.toLowerCase()} structure with moderate 15m slope velocity.`
      : slopeDir === 'FLAT'
      ? 'Flat 15m MA slope signals range consolidation; directional conviction is muted.'
      : 'Low combined trend momentum; wait for stronger 15m slope confirmation.';

  return {
    score: combinedScore,
    tier,
    matrixScore,
    slopeScore,
    alignmentAdjustment,
    alignmentStatus,
    activeSegments,
    directionLabel,
    summary,
  };
}

export interface TrendStrengthMeterProps {
  /** Optional explicit AI Matrix convictionPct override; defaults to live AiMatrixCorrelationContext */
  convictionPct?: number;
  /** Optional explicit 15m MA Slope payload override; defaults to live AiMatrixCorrelationContext */
  maSlopeData?: MaSlopeData | null;
  /** Optional explicit directional bias override; defaults to live AiMatrixCorrelationContext */
  directionalBias?: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  /** Layout variant: 'cell' fills a telemetry grid cell; 'compact' renders as a compact inline button */
  variant?: 'cell' | 'compact';
  className?: string;
}

const SEGMENT_HEIGHTS = ['h-1.5', 'h-2', 'h-2.5', 'h-3', 'h-3.5'] as const;

export const TrendStrengthMeter: React.FC<TrendStrengthMeterProps> = React.memo(({
  convictionPct: propConvictionPct,
  maSlopeData: propMaSlopeData,
  directionalBias: propDirectionalBias,
  variant = 'cell',
  className = '',
}) => {
  const ctx = useAiMatrixCorrelation();
  const shouldReduceMotion = useReducedMotion();
  const [isOpen, setIsOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);

  const convictionPct =
    typeof propConvictionPct === 'number' && Number.isFinite(propConvictionPct)
      ? propConvictionPct
      : ctx.convictionPct ?? ctx.aiMatrixScore?.convictionPct ?? 0;
  const maSlopeData = propMaSlopeData !== undefined ? propMaSlopeData : ctx.maSlopeData;
  const directionalBias = propDirectionalBias ?? ctx.directionalBias;

  const strength = useMemo(
    () => computeTrendStrength(convictionPct, maSlopeData, directionalBias),
    [convictionPct, maSlopeData, directionalBias]
  );

  const tone = useMemo(() => {
    if (strength.tier === 'Weak' || strength.directionLabel === 'Neutral') {
      return {
        surface: 'bg-[#141E30] border-[#23324B] text-[#E2E8F0] hover:border-[#38BDF8]/50',
        tierText: 'text-[#F59E0B]',
        barActive: 'bg-[#F59E0B]',
        progressFill: 'bg-[#F59E0B]',
        iconClass: 'text-[#F59E0B]',
      };
    }
    if (strength.directionLabel === 'Bearish') {
      return {
        surface:
          strength.tier === 'Strong'
            ? 'bg-[#0E1626] border-[#23324B] text-[#F87171] hover:border-[#23324B]'
            : 'bg-[#141E30] border-[#23324B] text-[#F87171] hover:border-[#F87171]/70',
        tierText: 'text-[#F87171]',
        barActive: 'bg-[#F87171]',
        progressFill: 'bg-[#F87171]',
        iconClass: 'text-[#F87171]',
      };
    }
    return {
      surface:
        strength.tier === 'Strong'
          ? 'bg-[#0E1626] border-[#23324B] text-[#10B981] hover:border-[#23324B]'
          : 'bg-[#141E30] border-[#23324B] text-[#10B981] hover:border-[#10B981]/50',
      tierText: 'text-[#10B981]',
      barActive: 'bg-[#10B981]',
      progressFill: 'bg-[#10B981]',
      iconClass: 'text-[#10B981]',
    };
  }, [strength.tier, strength.directionLabel]);

  const DirectionIcon =
    strength.directionLabel === 'Bullish'
      ? TrendingUp
      : strength.directionLabel === 'Bearish'
      ? TrendingDown
      : Minus;

  const slopeFormatted = maSlopeData?.slopeFormatted || '0.00%';
  const angleDeg = typeof maSlopeData?.angleDeg === 'number' ? maSlopeData.angleDeg : 0;
  const streakCandles = Math.max(1, Number(maSlopeData?.streakCandles || 1));

  const ariaLabel = `Trend Strength: ${strength.tier} (${strength.score} out of 100, ${strength.directionLabel}) from AI Matrix ${strength.matrixScore}% and 15m MA Slope ${slopeFormatted}`;

  const renderStrengthBars = () => (
    <span className="inline-flex items-end gap-[2px] h-3.5 shrink-0" aria-hidden="true">
      {SEGMENT_HEIGHTS.map((heightClass, idx) => {
        const isActive = idx < strength.activeSegments;
        return (
          <motion.span
            key={heightClass}
            initial={false}
            animate={{
              opacity: isActive ? 1 : 0.25,
              scaleY: isActive ? 1 : 0.85,
            }}
            transition={shouldReduceMotion ? { duration: 0 } : { duration: 0.18, ease: 'easeOut' }}
            className={`w-[3px] rounded-[1px] origin-bottom ${heightClass} ${
              isActive ? tone.barActive : 'bg-[#23324B]'
            }`}
          />
        );
      })}
    </span>
  );

  return (
    <div className={`relative min-w-0 ${variant === 'cell' ? 'w-full' : 'inline-flex'} ${className}`}>
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setIsOpen((prev) => !prev)}
        aria-expanded={isOpen}
        aria-haspopup="dialog"
        aria-label={ariaLabel}
        title={`${strength.tier} ${strength.directionLabel} Trend (${strength.score}/100) · AI Matrix ${strength.matrixScore}% + 15m MA Slope ${slopeFormatted}`}
        className={
          variant === 'cell'
            ? `w-full grid grid-cols-[auto_1fr] items-center gap-2 px-2.5 py-1.5 rounded-md border font-mono tabular-nums text-[11px] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#38BDF8]/70 min-w-0 text-left trading-subcard ${tone.surface}`
            : `inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border font-mono tabular-nums text-[11px] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#38BDF8]/70 whitespace-nowrap shrink-0 trading-subcard ${tone.surface}`
        }
      >
        <span className="inline-flex items-center gap-1.5 whitespace-nowrap shrink-0">
          <DirectionIcon className={`w-3.5 h-3.5 shrink-0 ${tone.iconClass}`} aria-hidden="true" />
          <span className="text-[10px] font-sans font-semibold tracking-wide text-[#94A3B8]">
            Trend
          </span>
        </span>

        <span className="flex items-center justify-end gap-1.5 min-w-0">
          {renderStrengthBars()}
          <span className={`font-bold whitespace-nowrap truncate ${tone.tierText}`}>
            {strength.tier}
          </span>
          <span className="text-[#64748B] shrink-0" aria-hidden="true">·</span>
          <span className="font-semibold text-[#E2E8F0] whitespace-nowrap shrink-0">
            {strength.score}
          </span>
          <ChevronDown
            className={`w-3 h-3 text-[#94A3B8] shrink-0 transition-transform duration-150 ${
              isOpen ? 'rotate-180' : ''
            }`}
            aria-hidden="true"
          />
        </span>
      </button>

      <PortalPopover
        isOpen={isOpen}
        onClose={() => setIsOpen(false)}
        triggerRef={triggerRef}
        align="right"
        role="dialog"
        ariaLabel="Trend Strength Breakdown"
        className="w-72 rounded-md bg-[#0E1626] border border-[#23324B] p-3.5 text-xs text-[#E2E8F0] space-y-3"
      >
            {/* Header */}
            <div className="flex items-baseline justify-between gap-2 pb-2 border-b border-[#23324B]">
              <div className="min-w-0">
                <div className="text-[12px] font-semibold text-[#E2E8F0] leading-tight">
                  Combined Trend Strength
                </div>
                <div className="text-[11px] text-[#94A3B8] mt-0.5">
                  {strength.directionLabel} bias · {strength.alignmentStatus}
                </div>
              </div>
              <div className="text-right font-mono tabular-nums shrink-0">
                <span className={`text-sm font-bold ${tone.tierText}`}>{strength.tier}</span>
                <span className="text-[#64748B] mx-1" aria-hidden="true">/</span>
                <span className="text-sm font-bold text-[#E2E8F0]">{strength.score}</span>
              </div>
            </div>

            {/* Component Breakdown */}
            <div className="space-y-2.5 font-mono tabular-nums">
              {/* 1. AI Matrix Conviction */}
              <div className="space-y-1">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="font-sans text-[#94A3B8]">AI Matrix Conviction (55%)</span>
                  <span className="font-semibold text-[#E2E8F0]">{strength.matrixScore}%</span>
                </div>
                <div className="h-1.5 w-full rounded-full bg-[#060B14] overflow-hidden">
                  <div
                    className={`h-full rounded-full transition-all duration-200 ${tone.progressFill}`}
                    style={{ width: `${Math.max(4, strength.matrixScore)}%` }}
                  />
                </div>
              </div>

              {/* 2. 15m MA Slope Momentum */}
              <div className="space-y-1">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="font-sans text-[#94A3B8]">15m MA Slope (45%)</span>
                  <span className="font-semibold text-[#E2E8F0]">
                    {slopeFormatted} ({angleDeg >= 0 ? `+${angleDeg}°` : `${angleDeg}°`})
                  </span>
                </div>
                <div className="h-1.5 w-full rounded-full bg-[#060B14] overflow-hidden">
                  <div
                    className={`h-full rounded-full transition-all duration-200 ${tone.progressFill}`}
                    style={{ width: `${Math.max(4, strength.slopeScore)}%` }}
                  />
                </div>
                <div className="flex items-center justify-between text-[10px] text-[#94A3B8] font-sans">
                  <span>Momentum score: <span className="font-mono text-[#E2E8F0]">{strength.slopeScore}/100</span></span>
                  <span>Streak: <span className="font-mono text-[#E2E8F0]">{streakCandles} bars</span></span>
                </div>
              </div>
            </div>

            {/* Footer Confluence Summary */}
            <div className="pt-2 border-t border-[#23324B] space-y-1">
              <div className="flex items-center justify-between text-[10.5px]">
                <span className="text-[#94A3B8]">Confluence Modifier</span>
                <span
                  className={`font-mono font-semibold tabular-nums ${
                    strength.alignmentAdjustment > 0
                      ? 'text-[#10B981]'
                      : strength.alignmentAdjustment < 0
                      ? 'text-[#F59E0B]'
                      : 'text-[#E2E8F0]'
                  }`}
                >
                  {strength.alignmentStatus} ({strength.alignmentAdjustment >= 0 ? `+${strength.alignmentAdjustment}` : strength.alignmentAdjustment})
                </span>
              </div>
              <p className="text-[11px] leading-relaxed text-[#94A3B8]">
                {strength.summary}
              </p>
            </div>
      </PortalPopover>
    </div>
  );
});

TrendStrengthMeter.displayName = 'TrendStrengthMeter';

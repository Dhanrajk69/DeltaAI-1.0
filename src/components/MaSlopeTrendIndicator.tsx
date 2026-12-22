import React, { useRef, useState } from 'react';
import { ArrowUpRight, ArrowDownRight, MoveRight, TrendingUp, TrendingDown, Activity, Info } from 'lucide-react';
import { MaSlopeData } from '../types';
import { PortalPopover } from './PortalPopover';

interface MaSlopeTrendIndicatorProps {
  slopeData: MaSlopeData;
  symbol?: string;
  signalSide?: 'LONG' | 'SHORT';
  compact?: boolean;
  className?: string;
}

export const MaSlopeTrendIndicator: React.FC<MaSlopeTrendIndicatorProps> = ({
  slopeData,
  symbol,
  signalSide,
  compact = false,
  className = '',
}) => {
  const [showTooltip, setShowTooltip] = useState<boolean>(false);
  const triggerRef = useRef<HTMLDivElement | null>(null);

  const activeSymbol = symbol || slopeData.symbol || 'BTCUSDT';
  const { direction, slopeFormatted, slopePct, angleDeg, currentMa, prevMa, signalAlignment, contextNote, isLoading } = slopeData;

  // Visual style definitions
  const theme = direction === 'UP'
    ? {
        border: 'border-[#23324B]',
        bg: 'bg-[#0E1626]',
        text: 'text-[#10B981]',
        label: 'BULLISH',
        arrowIcon: ArrowUpRight,
        trendIcon: TrendingUp,
      }
    : direction === 'DOWN'
    ? {
        border: 'border-[#23324B]',
        bg: 'bg-[#0E1626]',
        text: 'text-[#F87171]',
        label: 'BEARISH',
        arrowIcon: ArrowDownRight,
        trendIcon: TrendingDown,
      }
    : {
        border: 'border-[#23324B]',
        bg: 'bg-[#1B283E]',
        text: 'text-[#E2E8F0]',
        label: 'FLAT',
        arrowIcon: MoveRight,
        trendIcon: Activity,
      };

  const ArrowIcon = theme.arrowIcon;

  return (
    <div
      ref={triggerRef}
      className={`relative inline-flex items-center ${className}`}
      onMouseEnter={() => setShowTooltip(true)}
      onMouseLeave={() => setShowTooltip(false)}
    >
      {/* Visual Badge next to AI Matrix */}
      <div
        className={`badge-delta cursor-pointer transition-all duration-150 select-none ${
          direction === 'UP' ? 'badge-delta-live' : direction === 'DOWN' ? 'badge-delta-danger' : 'badge-delta-standby'
        }`}
        title={`15m MA Slope for ${activeSymbol}: ${slopeFormatted} (${theme.label}) • ${contextNote}`}
      >
        {/* Animated Directional Arrow */}
        <span className="flex items-center justify-center">
          <ArrowIcon
            className={`w-3 h-3 ${
              direction === 'UP' ? 'text-[#10B981]' : direction === 'DOWN' ? 'text-[#F87171]' : 'text-[#94A3B8]'
            }`}
          />
        </span>

        {/* Slope Telemetry Text */}
        <span className="tracking-tight font-mono-numbers">
          {!compact && (
            <span className="text-[#94A3B8] font-sans font-semibold text-[9px] mr-1 hidden xs:inline">15m MA</span>
          )}
          {compact && (
            <span className="text-[#94A3B8] font-sans font-semibold text-[9px] mr-1">15m</span>
          )}
          <span className="font-extrabold">{slopeFormatted}</span>
        </span>

        {/* Dynamic AI Alignment Indicator Dot */}
        {signalAlignment === 'ALIGNED' ? (
          <span className="w-1.5 h-1.5 rounded-full bg-[#10B981]" title="Slope aligns with AI Signal" />
        ) : signalAlignment === 'DIVERGENT' ? (
          <span className="w-1.5 h-1.5 rounded-full bg-[#F59E0B]" title="Slope diverges from AI Signal (Counter-Trend)" />
        ) : null}
      </div>

      {/* Floating Institutional Context Tooltip */}
      <PortalPopover
        isOpen={showTooltip}
        onClose={() => setShowTooltip(false)}
        triggerRef={triggerRef}
        align="center"
        role="tooltip"
        ariaLabel="15m MA Slope Radar"
        pointerEventsNone
        closeOnOutsideClick={false}
        className="w-64 p-3 rounded-md bg-[#0E1626] border border-[#23324B] text-[11px] font-sans"
      >
          <div className="flex items-center justify-between pb-2 border-b border-[#23324B]">
            <div className="flex items-center gap-1.5">
              <Activity className="w-3.5 h-3.5 text-[#38BDF8]" />
              <span className="panel-delta-title text-[#E2E8F0]">
                15m MA Slope Radar
              </span>
            </div>
            <span className={`badge-delta ${direction === 'UP' ? 'badge-delta-live' : direction === 'DOWN' ? 'badge-delta-danger' : 'badge-delta-standby'}`}>
              {theme.label}
            </span>
          </div>

          <div className="space-y-1.5 py-2 font-mono-numbers text-[10px]">
            <div className="flex items-center justify-between text-[#94A3B8]">
              <span>Selected Asset:</span>
              <span className="font-bold text-[#E2E8F0] font-sans">{activeSymbol}</span>
            </div>
            <div className="flex items-center justify-between text-[#94A3B8]">
              <span>15m MA (EMA 20):</span>
              <span className="font-bold text-[#38BDF8]">
                ${currentMa > 0 ? currentMa.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '--'}
              </span>
            </div>
            <div className="flex items-center justify-between text-[#94A3B8]">
              <span>Slope Velocity:</span>
              <span className={`font-bold ${theme.text}`}>
                {slopeFormatted} ({angleDeg >= 0 ? `+${angleDeg}` : angleDeg}°)
              </span>
            </div>
            {prevMa > 0 && (
              <div className="flex items-center justify-between text-[#94A3B8]">
                <span>Prior 15m Baseline:</span>
                <span className="text-[#E2E8F0]">${prevMa.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
              </div>
            )}
          </div>

          {/* AI Signal Correlation Context Box */}
          <div className={`mt-1 p-2 rounded-md border text-[10px] font-sans leading-tight ${
            signalAlignment === 'ALIGNED'
              ? 'bg-[#0E1626] border-[#23324B] text-[#10B981]'
              : signalAlignment === 'DIVERGENT'
              ? 'bg-[#0E1626] border-[#23324B] text-[#F59E0B]'
              : 'bg-[#060B14] border-[#23324B] text-[#E2E8F0]'
          }`}>
            <div className="font-bold flex items-center gap-1 mb-0.5">
              <span className="text-[9px] uppercase tracking-wider">
                AI Signal Synergy: {signalAlignment}
              </span>
            </div>
            <div className="text-[9.5px] opacity-90">
              {contextNote}
            </div>
          </div>
      </PortalPopover>
    </div>
  );
};

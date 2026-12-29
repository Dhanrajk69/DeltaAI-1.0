import React, { useState } from 'react';
import { ChevronDown, ChevronUp, Target, ShieldCheck, ShieldAlert } from 'lucide-react';
import {
  SMART_TARGET_STRATEGY_ORDER,
  type AdaptiveStrategySizingResult,
  type SmartTargetStrategyKey,
  type SmartTargetValidationResult,
  type TargetFeasibilityStatus,
} from '../utils/smartTargetValidator';

export interface TargetFeasibilityIndicatorProps {
  activeResult: SmartTargetValidationResult;
  allResults?: Record<SmartTargetStrategyKey, SmartTargetValidationResult>;
  activeAdaptiveSizing?: AdaptiveStrategySizingResult;
  allAdaptiveSizing?: Record<SmartTargetStrategyKey, AdaptiveStrategySizingResult>;
  defaultExpanded?: boolean;
  compact?: boolean;
}

export function getTargetFeasibilityTone(status: TargetFeasibilityStatus): {
  dot: string;
  text: string;
  badgeBg: string;
  border: string;
  emoji: string;
} {
  switch (status) {
    case 'FEASIBLE':
      return {
        dot: 'bg-[#10B981]',
        text: 'text-[#10B981]',
        badgeBg: 'bg-[#10B981]/10',
        border: 'border-[#10B981]/40',
        emoji: '🟢',
      };
    case 'EXTENDED':
      return {
        dot: 'bg-[#F59E0B]',
        text: 'text-[#F59E0B]',
        badgeBg: 'bg-[#F59E0B]/10',
        border: 'border-[#F59E0B]/40',
        emoji: '🟡',
      };
    case 'INFEASIBLE':
    default:
      return {
        dot: 'bg-[#F87171]',
        text: 'text-[#F87171]',
        badgeBg: 'bg-[#F87171]/10',
        border: 'border-[#F87171]/40',
        emoji: '🔴',
      };
  }
}

export const TargetFeasibilityBadge: React.FC<{
  result: SmartTargetValidationResult;
  compact?: boolean;
}> = ({ result, compact = false }) => {
  const tone = getTargetFeasibilityTone(result.status);
  return (
    <span
      className={`inline-flex items-center gap-1 rounded border font-mono font-semibold uppercase tracking-wide whitespace-nowrap ${
        compact ? 'px-1.5 py-0.5 text-[9px]' : 'px-2 py-0.5 text-[10px]'
      } ${tone.badgeBg} ${tone.border} ${tone.text}`}
      title={`${result.strategyLabel} (${result.mode}): ${result.feasibilityLabel} — ${result.reason}`}
      data-testid={`target-feasibility-badge-${result.strategyKey}`}
    >
      <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${tone.dot}`} />
      <span>{result.status}</span>
    </span>
  );
};

export const TargetFeasibilityIndicator: React.FC<TargetFeasibilityIndicatorProps> = ({
  activeResult,
  allResults,
  activeAdaptiveSizing,
  allAdaptiveSizing,
  defaultExpanded = false,
  compact = false,
}) => {
  const [expanded, setExpanded] = useState(defaultExpanded);
  const tone = getTargetFeasibilityTone(activeResult.status);
  const atrText =
    activeResult.targetAtrRatio !== null
      ? `${activeResult.targetAtrRatio.toFixed(2)}× ATR`
      : 'N/A';

  return (
    <section
      className="rounded-lg border border-[#23324B] bg-[#0E1626] p-2.5 space-y-2 font-mono text-[10px] min-w-0 max-w-full"
      aria-label="Target Feasibility Diagnostics"
      data-testid="target-feasibility-panel"
      data-mode={activeResult.mode}
    >
      {/* Compact Header Row */}
      <button
        type="button"
        onClick={() => setExpanded((prev) => !prev)}
        className="w-full flex items-center justify-between gap-2 text-left cursor-pointer min-w-0"
        aria-expanded={expanded}
      >
        <div className="flex items-center gap-1.5 min-w-0">
          <Target className="w-3.5 h-3.5 text-[#38BDF8] shrink-0" />
          <span className="font-sans text-[11px] font-semibold text-slate-200 truncate">
            Adaptive Sizing &amp; Target
          </span>
          <span className="text-[9.5px] text-slate-500 uppercase shrink-0">
            · {activeResult.mode}
          </span>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {!compact && (
            <span className="hidden sm:inline text-[9.5px] text-slate-400 tabular-nums">
              {atrText} · {activeResult.targetDistancePct.toFixed(2)}%
            </span>
          )}
          <TargetFeasibilityBadge result={activeResult} compact />
          {expanded ? (
            <ChevronUp className="w-3.5 h-3.5 text-slate-400 shrink-0" />
          ) : (
            <ChevronDown className="w-3.5 h-3.5 text-slate-400 shrink-0" />
          )}
        </div>
      </button>

      {/* 4-Strategy Feasibility & Adaptive Size Strip */}
      {allResults && (
        <div
          className="grid grid-cols-2 sm:grid-cols-4 gap-1"
          data-testid="target-feasibility-strategy-grid"
        >
          {SMART_TARGET_STRATEGY_ORDER.map((key) => {
            const item = allResults[key];
            const adaptiveItem = allAdaptiveSizing?.[key];
            const itemTone = getTargetFeasibilityTone(item.status);
            const isSelected = item.strategyKey === activeResult.strategyKey;
            return (
              <div
                key={key}
                className={`flex flex-col gap-0.5 rounded px-1.5 py-1 border min-w-0 ${
                  isSelected
                    ? 'bg-[#141E30] border-[#38BDF8]/50'
                    : 'bg-[#141E30]/60 border-[#23324B]'
                }`}
                title={`${item.strategyLabel}: ${
                  adaptiveItem ? `${adaptiveItem.sizing.effectiveContracts} ct (${adaptiveItem.sizing.limitingFactor}) | ` : ''
                }$${item.targetProfitUsd.toFixed(2)} target | Move $${item.requiredMovementPoints} (${item.targetDistancePct.toFixed(2)}%) | ${item.reason}`}
              >
                <div className="flex items-center justify-between gap-1 min-w-0">
                  <span className="text-[9px] font-semibold text-slate-200 truncate">
                    {item.strategyLabel}
                  </span>
                  <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${itemTone.dot}`} />
                </div>
                <div className="flex items-center justify-between gap-1 text-[8.5px] tabular-nums">
                  <span className={itemTone.text}>
                    {adaptiveItem ? `${adaptiveItem.sizing.effectiveContracts} ct` : item.status}
                  </span>
                  <span className="text-slate-400">
                    {item.targetAtrRatio !== null
                      ? `${item.targetAtrRatio.toFixed(1)}×`
                      : `${item.targetDistancePct.toFixed(1)}%`}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Expandable Phase 4 Diagnostics Readout */}
      {expanded && (
        <div
          className="pt-2 border-t border-[#23324B] space-y-1.5 text-[9.5px]"
          data-testid="target-feasibility-diagnostics"
        >
          <div className="grid grid-cols-2 gap-x-3 gap-y-1 tabular-nums">
            <div className="text-slate-400">
              Strategy:{' '}
              <span className="text-slate-100 font-semibold">{activeResult.strategyLabel}</span>
            </div>
            <div className="text-slate-400">
              Target Profit:{' '}
              <span className="text-slate-100 font-semibold">
                ${activeResult.targetProfitUsd.toFixed(2)}
              </span>
            </div>
            <div className="text-slate-400">
              Required Move:{' '}
              <span className="text-slate-100">
                ${activeResult.requiredMovementPoints} ({activeResult.targetDistancePct.toFixed(2)}%)
              </span>
            </div>
            <div className="text-slate-400">
              Target / ATR:{' '}
              <span className={tone.text}>{atrText}</span>
            </div>
            <div className="text-slate-400">
              Target Feasibility:{' '}
              <span className={`font-semibold ${tone.text}`}>
                {activeResult.feasibilityLabel}
              </span>
            </div>
            <div className="text-slate-400">
              Action:{' '}
              <span className={`font-semibold ${tone.text}`}>
                {activeResult.action}
              </span>
            </div>
            {activeAdaptiveSizing && (
              <>
                <div className="text-slate-400">
                  Adaptive Size:{' '}
                  <span className="text-slate-100 font-semibold">
                    {activeAdaptiveSizing.sizing.effectiveContracts} ct ({activeAdaptiveSizing.sizing.limitingFactor})
                  </span>
                </div>
                <div className="text-slate-400">
                  Risk / Vol:{' '}
                  <span className="text-slate-100">
                    {(activeAdaptiveSizing.sizing.effectiveRiskPct ?? 0).toFixed(2)}% · {activeAdaptiveSizing.volatilityScale.toFixed(2)}×
                  </span>
                </div>
              </>
            )}
          </div>

          <div className="text-slate-300 font-sans text-[10px] leading-snug bg-[#141E30] border border-[#23324B] rounded px-2 py-1.5">
            <span className="text-slate-400 font-mono uppercase text-[9px] mr-1">Reason:</span>
            {activeAdaptiveSizing?.skipReason || activeResult.reason}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-[9px] text-slate-400 tabular-nums">
            <span>
              Size: <strong className="text-slate-200">{activeResult.contracts} ct</strong> ({activeResult.coinQty})
            </span>
            <span>
              Costs: Fees ${activeResult.feesUsd.toFixed(2)} · GST ${activeResult.gstUsd.toFixed(2)} · Slip ${activeResult.slippageUsd.toFixed(2)}
            </span>
            <span className="inline-flex items-center gap-1">
              {activeResult.runnerProtected ? (
                <>
                  <ShieldCheck className="w-3 h-3 text-[#10B981]" />
                  <span className="text-[#10B981]">Runner Protected</span>
                </>
              ) : (
                <>
                  <ShieldAlert className="w-3 h-3 text-[#F59E0B]" />
                  <span className="text-[#F59E0B]">Check SL/TP Order</span>
                </>
              )}
            </span>
          </div>
        </div>
      )}
    </section>
  );
};

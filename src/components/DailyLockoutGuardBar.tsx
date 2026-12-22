import React from 'react';
import { Lock, ShieldCheck, Unlock } from 'lucide-react';
import type { DailyRiskLockoutResult } from '../utils/dailyRiskLockout';

interface DailyLockoutGuardBarProps {
  lockout: DailyRiskLockoutResult;
  overrideActive: boolean;
  onToggleOverride: () => void;
}

export const DailyLockoutGuardBar: React.FC<DailyLockoutGuardBarProps> = ({
  lockout,
  overrideActive,
  onToggleOverride,
}) => {
  const isEffectivelyLocked = lockout.isLocked && !overrideActive;

  return (
    <div
      className={`rounded-lg border px-2.5 py-2 space-y-1.5 min-w-0 ${
        isEffectivelyLocked
          ? 'bg-[#7F1D1D]/20 border-[#F87171]/60'
          : lockout.isLocked && overrideActive
          ? 'bg-[#78350F]/20 border-[#F59E0B]/50'
          : 'bg-[#141E30] border-[#23324B]'
      }`}
    >
      <div className="flex items-center justify-between gap-2 text-[10.5px] font-mono tabular-nums min-w-0">
        <span className="inline-flex items-center gap-1.5 min-w-0">
          {isEffectivelyLocked ? (
            <Lock className="w-3.5 h-3.5 text-[#F87171] shrink-0" />
          ) : (
            <ShieldCheck className="w-3.5 h-3.5 text-[#10B981] shrink-0" />
          )}
          <span className="font-sans font-semibold text-[#E2E8F0] truncate">
            Daily Guard
          </span>
        </span>

        <span className="inline-flex items-center gap-2 shrink-0 text-[#94A3B8]">
          <span className={lockout.isDailyCapReached ? 'text-[#F87171] font-semibold' : 'text-[#E2E8F0]'}>
            {lockout.tradesToday}/{lockout.maxDailyTrades}T
          </span>
          <span className="text-[#475569]">·</span>
          <span className={lockout.isLossStreakLocked ? 'text-[#F87171] font-semibold' : 'text-[#E2E8F0]'}>
            {lockout.consecutiveLosses}/{lockout.maxConsecutiveLosses}L
          </span>
          <span className="text-[#64748B] hidden sm:inline">({lockout.resetsInLabel})</span>
        </span>
      </div>

      {lockout.isLocked && (
        <div className="flex items-center justify-between gap-2 text-[10px] font-mono pt-0.5">
          <span className={`truncate ${overrideActive ? 'text-[#FCD34D]' : 'text-[#FCA5A5]'}`}>
            {overrideActive ? 'Session override active' : lockout.lockReason}
          </span>
          <button
            type="button"
            onClick={onToggleOverride}
            className="px-2 py-0.5 rounded border border-[#23324B] bg-[#0E1626] hover:bg-[#1B283E] text-[#E2E8F0] inline-flex items-center gap-1 shrink-0 cursor-pointer"
          >
            {overrideActive ? (
              <>
                <Lock className="w-2.5 h-2.5 text-[#F87171]" />
                <span>Re-Lock</span>
              </>
            ) : (
              <>
                <Unlock className="w-2.5 h-2.5 text-[#F59E0B]" />
                <span>Override</span>
              </>
            )}
          </button>
        </div>
      )}
    </div>
  );
};

import React, { useState } from 'react';
import { ChevronDown, ChevronUp, Info, Lock, ShieldCheck, Unlock } from 'lucide-react';
import type { DailyRiskLockoutResult } from '../utils/dailyRiskLockout';
import type { PaperDailyGuardSnapshot } from '../utils/paperDailyGuard';

interface DailyLockoutGuardBarProps {
  lockout: DailyRiskLockoutResult;
  overrideActive: boolean;
  onToggleOverride: () => void;
  paperDiagnostics?: PaperDailyGuardSnapshot | null;
}

export const DailyLockoutGuardBar: React.FC<DailyLockoutGuardBarProps> = ({
  lockout,
  overrideActive,
  onToggleOverride,
  paperDiagnostics,
}) => {
  const [showDiagnostics, setShowDiagnostics] = useState(false);
  const isEffectivelyLocked = lockout.isLocked && !overrideActive;
  const diag = paperDiagnostics && paperDiagnostics.mode === 'PAPER' ? paperDiagnostics : null;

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
            {lockout.lossesToday ?? lockout.dailyLosses ?? lockout.consecutiveLosses}/{lockout.maxDailyLosses ?? lockout.maxConsecutiveLosses}L
          </span>
          <span className="text-[#64748B] hidden sm:inline">({lockout.resetsInLabel})</span>
          {diag && (
            <button
              type="button"
              onClick={() => setShowDiagnostics((prev) => !prev)}
              className="text-[#64748B] hover:text-[#CBD5E1] inline-flex items-center gap-0.5 cursor-pointer"
              title="Toggle Paper Daily Guard diagnostics"
              aria-expanded={showDiagnostics}
            >
              <Info className="w-3 h-3" />
              {showDiagnostics ? <ChevronUp className="w-2.5 h-2.5" /> : <ChevronDown className="w-2.5 h-2.5" />}
            </button>
          )}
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

      {diag && showDiagnostics && (
        <div className="rounded border border-[#23324B] bg-[#0B1220] px-2 py-1.5 text-[10px] font-mono text-[#94A3B8] space-y-1">
          <div className="grid grid-cols-2 gap-x-3 gap-y-0.5 tabular-nums">
            <span>Status</span>
            <span className={diag.status === 'READY' ? 'text-[#10B981] text-right' : 'text-[#F87171] text-right'}>
              {diag.status}
            </span>
            <span>Trades</span>
            <span className="text-[#E2E8F0] text-right">{diag.tradesToday} / {diag.maxDailyTrades}</span>
            <span>Losses</span>
            <span className="text-[#E2E8F0] text-right">{diag.lossesToday} / {diag.maxDailyLosses}</span>
            <span>UTC Day</span>
            <span className="text-[#E2E8F0] text-right">{diag.utcDate}</span>
            <span>Last Reset</span>
            <span className="text-[#E2E8F0] text-right truncate">
              {diag.dailyGuardResetAtIso ? new Date(diag.dailyGuardResetAtIso).toISOString().slice(11, 19) + 'Z' : 'None'}
            </span>
            <span>Guard Version</span>
            <span className="text-[#E2E8F0] text-right">v{diag.guardVersion}</span>
            <span>Source</span>
            <span className="text-[#CBD5E1] text-right truncate">{diag.source}</span>
          </div>
          {diag.blockingReason && (
            <div className="pt-1 border-t border-[#1E293B] text-[#FCA5A5]">
              {diag.lockType === 'DAILY_TRADE_CAP' ? 'DAILY_RISK_CAP · ' : ''}{diag.blockingReason}
            </div>
          )}
          {diag.qualifyingTradeIds.length > 0 && (
            <div className="pt-1 border-t border-[#1E293B] text-[9.5px] text-[#64748B] break-all">
              IDs: {diag.qualifyingTradeIds.join(', ')}
            </div>
          )}
        </div>
      )}
    </div>
  );
};

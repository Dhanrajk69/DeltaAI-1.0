import React from 'react';
import { CheckCircle2, Clock, ShieldCheck, XCircle } from 'lucide-react';
import { OPTIONS_NO_SL_LABEL } from '../utils/optionsExpiryUtils';

interface OptionsLabRiskGateItem {
  id: string;
  index: string;
  label: string;
  status: 'PASSED' | 'WARNING' | 'BLOCKED';
  readout: string;
  detail: string;
}

export interface OptionsLabRiskGatesCompactProps {
  cprWidthPct: number;
  allowCprAutoPilot: boolean;
  isLiveUnverified: boolean;
  isHardNoTradeBlocked: boolean;
  hardNoTradeReasons?: string[];
  tradingMode: 'PAPER' | 'LIVE';
  legsCount: number;
  basketLots: number;
  expiryLabel: string;
  rolledTo2Dte: boolean;
  marginRequiredUsd: number;
  availableMarginUsd: number;
  accountMarginUtilPct: number;
  marginExhaustionCeilingPct: number;
  emergencySeverity: 'NORMAL' | 'WARNING' | 'EMERGENCY' | string;
  emergencyTriggered: boolean;
  emergencyReasons?: string[];
  lockLifecycleState?: string;
  isSingleLeg?: boolean;
  singleLegDirectionalApproved?: boolean;
  riskCapPct?: number;
  spreadGuardBlocked?: boolean;
  maxLegSpreadPct?: number | null;
  gate1PassedOverride?: boolean;
  gate2PassedOverride?: boolean;
  gate1DetailOverride?: string;
  gate2DetailOverride?: string;
}

export const OptionsLabRiskGatesCompact: React.FC<OptionsLabRiskGatesCompactProps> = React.memo(({
  cprWidthPct,
  allowCprAutoPilot,
  isLiveUnverified,
  isHardNoTradeBlocked,
  hardNoTradeReasons = [],
  tradingMode,
  legsCount,
  basketLots,
  expiryLabel,
  rolledTo2Dte,
  marginRequiredUsd,
  availableMarginUsd,
  accountMarginUtilPct,
  marginExhaustionCeilingPct,
  emergencySeverity,
  emergencyTriggered,
  emergencyReasons = [],
  lockLifecycleState = 'IDLE',
  isSingleLeg = false,
  singleLegDirectionalApproved = false,
  riskCapPct = 1,
  spreadGuardBlocked = false,
  maxLegSpreadPct = null,
  gate1PassedOverride,
  gate2PassedOverride,
  gate1DetailOverride,
  gate2DetailOverride,
}) => {
  const safeCprWidth = Number.isFinite(cprWidthPct) ? cprWidthPct : 0;
  const isNarrowCpr = safeCprWidth > 0 && safeCprWidth < 0.25;
  const isWideCpr = safeCprWidth >= 0.45;
  const gate1Pass =
    typeof gate1PassedOverride === 'boolean'
      ? gate1PassedOverride
      : Boolean(
          isSingleLeg
            ? singleLegDirectionalApproved
            : allowCprAutoPilot
        );

  const minRequiredLegs = isSingleLeg ? 1 : 2;
  const gate2Pass =
    typeof gate2PassedOverride === 'boolean'
      ? gate2PassedOverride
      : Boolean(
          !isLiveUnverified &&
            !isHardNoTradeBlocked &&
            !spreadGuardBlocked &&
            basketLots >= 1 &&
            legsCount >= minRequiredLegs
        );

  const modeAuthPass = tradingMode === 'PAPER' || !isLiveUnverified;
  const marginOk =
    Number.isFinite(accountMarginUtilPct) &&
    accountMarginUtilPct < marginExhaustionCeilingPct &&
    (marginRequiredUsd <= 0 || availableMarginUsd >= marginRequiredUsd);

  const isLockBusy = Boolean(lockLifecycleState && lockLifecycleState !== 'IDLE');
  const isEmergency = emergencySeverity === 'EMERGENCY' || emergencyTriggered;

  const gates: OptionsLabRiskGateItem[] = [
    {
      id: 'cpr-regime',
      index: '01',
      label: isSingleLeg ? 'Directional / CPR' : 'CPR Width Regime',
      status: gate1Pass ? 'PASSED' : 'WARNING',
      readout: isSingleLeg
        ? gate1Pass
          ? 'Dir Setup OK'
          : `Dir Standby (${safeCprWidth.toFixed(2)}%)`
        : isNarrowCpr && gate1Pass
        ? `${safeCprWidth.toFixed(2)}% Spread`
        : isWideCpr && gate1Pass
        ? `${safeCprWidth.toFixed(2)}% Condor`
        : `Neutral ${safeCprWidth.toFixed(2)}%`,
      detail:
        gate1DetailOverride ||
        (isSingleLeg
          ? 'Evaluates bullish/bearish directional setup for defined-risk Long Call / Long Put'
          : 'Narrow < 0.25% Debit Spread vs Wide >= 0.45% Iron Condor'),
    },
    {
      id: 'all-leg-cap',
      index: '02',
      label: isSingleLeg ? `Defined Risk (${riskCapPct}% Cap)` : 'All-Leg & 1% Cap',
      status: gate2Pass ? 'PASSED' : 'BLOCKED',
      readout: gate2Pass
        ? `${legsCount}L · ${basketLots} Lot${typeof maxLegSpreadPct === 'number' ? ` · ${maxLegSpreadPct.toFixed(1)}% Spd` : ''}`
        : spreadGuardBlocked
        ? `Spread >1.5%${typeof maxLegSpreadPct === 'number' ? ` (${maxLegSpreadPct.toFixed(1)}%)` : ''}`
        : isLiveUnverified
        ? 'API Keys Req'
        : isHardNoTradeBlocked
        ? 'Blocked'
        : 'Risk Hold',
      detail:
        gate2DetailOverride ||
        (isSingleLeg
          ? `Defined-risk single-leg sizing strictly capped at ${riskCapPct}% equity (max loss = premium paid)`
          : 'Simultaneous all-leg dispatch with Spread Guard <= 1.5% and 1% risk cap'),
    },
    {
      id: 'mode-auth',
      index: '03',
      label: `${tradingMode} Auth Gate`,
      status: modeAuthPass ? 'PASSED' : 'BLOCKED',
      readout: tradingMode === 'PAPER' ? 'Paper Isolated' : modeAuthPass ? 'Live Verified' : 'Keys Req',
      detail:
        tradingMode === 'PAPER'
          ? 'Simulated execution isolated from Live account'
          : modeAuthPass
          ? 'Live Delta Exchange credentials verified'
          : 'Connect Live API credentials in Settings',
    },
    {
      id: 'expiry-policy',
      index: '04',
      label: 'Expiry / DTE Policy',
      status: rolledTo2Dte ? 'WARNING' : 'PASSED',
      readout: expiryLabel || (rolledTo2Dte ? '2-DTE Roll' : '0-DTE'),
      detail: rolledTo2Dte
        ? 'Auto-rolled to next safe >= 2-DTE cycle'
        : 'Eligible target expiry window active',
    },
    {
      id: 'margin-guard',
      index: '05',
      label: 'Margin & Util Guard',
      status: isEmergency ? 'BLOCKED' : marginOk ? 'PASSED' : 'WARNING',
      readout: `${accountMarginUtilPct.toFixed(1)}% / ${marginExhaustionCeilingPct}%`,
      detail: `Req $${marginRequiredUsd.toFixed(2)} vs Avail $${availableMarginUsd.toFixed(2)}`,
    },
    {
      id: 'strategy-lock',
      index: '06',
      label: 'Single-Strategy Lock',
      status: isEmergency ? 'BLOCKED' : isLockBusy ? 'WARNING' : 'PASSED',
      readout: lockLifecycleState || 'IDLE',
      detail: 'One active Options Lab strategy group permitted at a time',
    },
  ];

  const passedCount = gates.filter((g) => g.status === 'PASSED').length;
  const blockedCount = gates.filter((g) => g.status === 'BLOCKED').length;
  const allNotes = [
    ...(emergencyTriggered ? emergencyReasons : []),
    ...(isHardNoTradeBlocked ? hardNoTradeReasons : []),
  ].filter(Boolean);

  return (
    <section
      id="options-sidebar-risk-gates"
      aria-label="Options Lab Risk Gates"
      className="bg-[#141E30] border border-[#23324B] rounded-md p-2.5 space-y-2 min-w-0 max-w-full overflow-hidden font-mono-numbers"
    >
      {/* Header */}
      <div className="flex items-start justify-between gap-2 pb-2 border-b border-[#23324B] min-w-0">
        <div className="flex items-center gap-2 min-w-0">
          <div className="flex h-6 w-6 items-center justify-center rounded bg-[#1B283E] border border-[#38BDF8]/40 text-[#38BDF8] shrink-0">
            <ShieldCheck className="w-3.5 h-3.5" />
          </div>
          <div className="min-w-0">
            <h3 className="text-[11px] font-bold uppercase tracking-wider text-[#E2E8F0] leading-tight truncate">
              Options Lab Risk Gates
            </h3>
            <p className="text-[9.5px] text-[#94A3B8] font-sans truncate">
              {OPTIONS_NO_SL_LABEL} · Deterministic guard
            </p>
          </div>
        </div>

        <span
          className={`px-1.5 py-0.5 rounded text-[9.5px] font-bold border tabular-nums shrink-0 whitespace-nowrap ${
            isEmergency || blockedCount > 0
              ? 'bg-[#2A0E14] border-[#F87171]/60 text-[#F87171]'
              : passedCount === gates.length
              ? 'bg-[#0E1626] border-[#10B981]/50 text-[#10B981]'
              : 'bg-[#0E1626] border-[#F59E0B]/50 text-[#F59E0B]'
          }`}
        >
          {passedCount}/{gates.length} PASS
        </span>
      </div>

      {/* Compact Pass/Block Checklist */}
      <div className="divide-y divide-[#23324B] min-w-0">
        {gates.map((gate) => (
          <div key={gate.id} className="py-1.5 first:pt-0.5 last:pb-0.5 min-w-0">
            <div className="flex items-center justify-between gap-2 min-w-0">
              <div className="flex items-center gap-1.5 min-w-0">
                <span className="text-[9.5px] text-slate-500 tabular-nums shrink-0">
                  {gate.index}·
                </span>
                {gate.status === 'PASSED' ? (
                  <CheckCircle2 className="w-3.5 h-3.5 text-[#10B981] shrink-0" />
                ) : gate.status === 'BLOCKED' ? (
                  <XCircle className="w-3.5 h-3.5 text-[#F87171] shrink-0" />
                ) : (
                  <Clock className="w-3.5 h-3.5 text-[#F59E0B] shrink-0" />
                )}
                <span
                  className="text-[10.5px] font-sans font-medium text-slate-200 truncate"
                  title={`${gate.index} · ${gate.label}: ${gate.detail}`}
                >
                  {gate.label}
                </span>
              </div>

              <span
                className={`text-[9.5px] font-bold tabular-nums px-1.5 py-0.5 rounded border shrink-0 max-w-[46%] truncate ${
                  gate.status === 'PASSED'
                    ? 'bg-[#0E1626] border-[#23324B] text-[#10B981]'
                    : gate.status === 'BLOCKED'
                    ? 'bg-[#0E1626] border-[#F87171]/40 text-[#F87171]'
                    : 'bg-[#0E1626] border-[#F59E0B]/40 text-[#F59E0B]'
                }`}
                title={gate.detail}
              >
                {gate.readout}
              </span>
            </div>
          </div>
        ))}
      </div>

      {/* Compact Margin Snapshot */}
      <div className="grid grid-cols-3 gap-1.5 pt-1.5 border-t border-[#23324B] min-w-0">
        <div className="rounded bg-[#060B14] border border-[#23324B] px-2 py-1.5 min-w-0">
          <div className="text-[8.5px] text-[#94A3B8] uppercase truncate">Mgn Req</div>
          <div className="text-[11px] font-bold text-[#38BDF8] tabular-nums truncate">
            ${marginRequiredUsd.toFixed(2)}
          </div>
        </div>
        <div className="rounded bg-[#060B14] border border-[#23324B] px-2 py-1.5 min-w-0">
          <div className="text-[8.5px] text-[#94A3B8] uppercase truncate">Avail</div>
          <div className="text-[11px] font-bold text-[#10B981] tabular-nums truncate">
            ${availableMarginUsd.toFixed(0)}
          </div>
        </div>
        <div className="rounded bg-[#060B14] border border-[#23324B] px-2 py-1.5 min-w-0">
          <div className="text-[8.5px] text-[#94A3B8] uppercase truncate">Severity</div>
          <div
            className={`text-[10.5px] font-bold uppercase truncate ${
              isEmergency
                ? 'text-[#F87171]'
                : emergencySeverity === 'WARNING'
                ? 'text-[#F59E0B]'
                : 'text-[#10B981]'
            }`}
          >
            {emergencySeverity || 'NORMAL'}
          </div>
        </div>
      </div>

      {allNotes.length > 0 && (
        <div className="rounded bg-[#2A0E14]/70 border border-[#F87171]/40 px-2 py-1.5 text-[9.5px] text-[#FCA5A5] font-sans leading-snug break-words">
          {allNotes.slice(0, 2).join(' · ')}
        </div>
      )}
    </section>
  );
});

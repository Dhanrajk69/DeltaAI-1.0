import React, { useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import type { OhlcCandle } from '../utils/aiMatrixEngine';
import type { TradingMode } from '../types';
import {
  DEFAULT_MICRO_UPGRADE_FLAGS,
  MicroSignalCoordinator,
  readMicroUpgradeFlags,
  type MicroCandidateRecord,
  type MicroUpgradeFlags,
} from '../micro';

interface MicroQualityPanelProps {
  symbol: string;
  tradingMode: TradingMode;
  candles4h?: OhlcCandle[];
  candles1h?: OhlcCandle[];
  candles15m?: OhlcCandle[];
  candles5m?: OhlcCandle[];
  hasConflictingPosition?: boolean;
  existingPositionSide?: 'LONG' | 'SHORT' | null;
  externalGateOutcome?: { evaluated: boolean; passed: boolean; reason?: string | null };
  externalRiskOutcome?: { evaluated: boolean; passed: boolean; reason?: string | null };
  externalCandidate?: MicroCandidateRecord | null;
}

/**
 * Dedicated MICRO_15 Quality & SQS 2.0 Panel.
 * Read-only intelligence panel: NEVER exposes controls that bypass Gate, Risk, or Execution.
 */
export const MicroQualityPanel: React.FC<MicroQualityPanelProps> = React.memo(({
  symbol,
  tradingMode,
  candles4h,
  candles1h,
  candles15m,
  candles5m,
  hasConflictingPosition = false,
  existingPositionSide = null,
  externalGateOutcome,
  externalRiskOutcome,
  externalCandidate,
}) => {
  const [expanded, setExpanded] = useState<boolean>(false);
  const flags: MicroUpgradeFlags = useMemo(() => {
    const stored = readMicroUpgradeFlags(tradingMode);
    return stored || DEFAULT_MICRO_UPGRADE_FLAGS;
  }, [tradingMode]);

  const coordinator = useMemo(() => new MicroSignalCoordinator({ mode: tradingMode }), [tradingMode]);

  const candidate: MicroCandidateRecord | null = useMemo(() => {
    if (externalCandidate) return externalCandidate;
    if (!flags.microUpgradeEnabled || !flags.microSQSEnabled) return null;
    return coordinator.evaluateCandidate(
      {
        symbol,
        mode: tradingMode,
        candles4h,
        candles1h,
        candles15m,
        candles5m,
        hasConflictingPosition,
        existingPositionSide,
      },
      flags,
      { externalGateOutcome, externalRiskOutcome }
    );
  }, [
    externalCandidate,
    flags,
    coordinator,
    symbol,
    tradingMode,
    candles4h,
    candles1h,
    candles15m,
    candles5m,
    hasConflictingPosition,
    existingPositionSide,
    externalGateOutcome,
    externalRiskOutcome,
  ]);

  const sqs = candidate?.qualityScore;
  const overallLabel =
    !flags.microUpgradeEnabled
      ? 'BASELINE (v2 OFF)'
      : sqs?.overallScore === null || sqs?.overallScore === undefined
      ? 'UNAVAILABLE'
      : `${sqs.overallScore}/100`;

  const statusTone =
    !flags.microUpgradeEnabled
      ? 'text-[#94A3B8] border-[#23324B] bg-[#0E1626]'
      : sqs?.tier === 'HIGH_QUALITY' || sqs?.tier === 'QUALIFIED'
      ? 'text-[#10B981] border-[#10B981]/40 bg-[#10B981]/10'
      : sqs?.tier === 'WAIT'
      ? 'text-[#F59E0B] border-[#F59E0B]/40 bg-[#F59E0B]/10'
      : 'text-[#F87171] border-[#F87171]/40 bg-[#F87171]/10';

  const renderCompScore = (label: string, score: number | null | undefined, max: number) => (
    <div className="p-2 rounded bg-[#060B14] border border-[#23324B] text-center">
      <div className="text-[9.5px] text-[#94A3B8] uppercase">{label}</div>
      <div className="text-xs font-bold text-[#E2E8F0] tabular-nums mt-0.5">
        {score === null || score === undefined ? 'N/A' : `${score}/${max}`}
      </div>
    </div>
  );

  return (
    <div className="panel-delta font-mono-numbers">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="w-full px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-left hover:bg-[#141E30]/50 transition cursor-pointer"
      >
        <div className="flex items-center gap-2 min-w-0">
          <Activity className="w-4 h-4 text-[#38BDF8] shrink-0" />
          <span className="text-xs font-bold text-[#E2E8F0] truncate">
            MICRO_15 Quality &amp; SQS 2.0 ({symbol})
          </span>
          <span className="px-1.5 py-0.5 rounded text-[9.5px] font-bold border border-[#23324B] bg-[#060B14] text-[#94A3B8]">
            {flags.microUpgradeEnabled ? (flags.microShadowMode ? 'SHADOW ONLY' : 'v2 ACTIVE') : 'FLAG DISABLED'}
          </span>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <span className={`px-2 py-0.5 rounded text-[10px] font-bold border tabular-nums ${statusTone}`}>
            SQS {overallLabel}
          </span>
          {candidate && (
            <span className="px-1.5 py-0.5 rounded text-[10px] font-bold border border-[#23324B] bg-[#060B14] text-[#38BDF8]">
              {candidate.state}
            </span>
          )}
          {expanded ? <ChevronUp className="w-3.5 h-3.5 text-[#94A3B8]" /> : <ChevronDown className="w-3.5 h-3.5 text-[#94A3B8]" />}
        </div>
      </button>

      {expanded && (
        <div className="p-4 pt-3 border-t border-[#23324B] space-y-3 text-xs">
          {!flags.microUpgradeEnabled || !candidate || !sqs ? (
            <div className="p-3 rounded bg-[#060B14] border border-[#23324B] text-[#94A3B8] text-[11px] leading-relaxed">
              Micro Scalper 2.0 (`microUpgradeEnabled`) is currently <strong className="text-[#E2E8F0]">DISABLED</strong>.
              Baseline $15 MICRO strategy rules, Gate 01-03 validator, Risk Engine, Execution Engine, and Profit Ladder remain unchanged.
            </div>
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[#94A3B8]">
                    Dir:{' '}
                    <strong className={candidate.direction === 'LONG' ? 'text-[#10B981]' : candidate.direction === 'SHORT' ? 'text-[#F87171]' : 'text-[#F59E0B]'}>
                      {candidate.direction}
                    </strong>
                  </span>
                  <span className="text-[#64748B]">·</span>
                  <span className="text-[#94A3B8]">
                    Status: <strong className="text-[#E2E8F0]">{candidate.qualificationStatus}</strong>
                  </span>
                  <span className="text-[#64748B]">·</span>
                  <span className="text-[#94A3B8]">
                    Candidate FSM: <strong className="text-[#38BDF8]">{candidate.state}</strong>
                  </span>
                </div>
                <span className="text-[10px] text-[#64748B]">
                  {candidate.configurationVersion} · {new Date(candidate.analysisTimestamp).toLocaleTimeString()}
                </span>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
                {renderCompScore('4H Align', sqs.components.tf4h.score, 25)}
                {renderCompScore('1H Struct', sqs.components.tf1h.score, 25)}
                {renderCompScore('15M Setup', sqs.components.tf15m.score, 20)}
                {renderCompScore('5M Entry', sqs.components.tf5m.score, 20)}
                {renderCompScore('Vol & Liq', sqs.components.volumeLiquidity.score, 10)}
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-2 text-[10.5px]">
                <div className="p-2.5 rounded bg-[#060B14] border border-[#23324B] space-y-1">
                  <div className="text-[#94A3B8] font-bold uppercase text-[9.5px] flex items-center gap-1">
                    <Clock className="w-3 h-3 text-[#38BDF8]" />
                    <span>Data Freshness &amp; Eligibility</span>
                  </div>
                  <div className="text-[#E2E8F0]">
                    Freshness: <strong className={sqs.dataValidity.valid ? 'text-[#10B981]' : 'text-[#F87171]'}>{sqs.dataValidity.freshnessSummary}</strong>
                  </div>
                  <div className="text-[#94A3B8]">
                    4H: {candidate.marketBias4H} · 1H: {candidate.marketStructure1H} · 15M: {candidate.setup15M} · 5M: {candidate.confirmation5M}
                  </div>
                  {(sqs.externalGateOutcome?.evaluated || sqs.externalRiskOutcome?.evaluated) && (
                    <div className="text-[#94A3B8] pt-1 border-t border-[#23324B]">
                      {sqs.externalGateOutcome?.evaluated && (
                        <span>Gate: {sqs.externalGateOutcome.passed ? 'PASSED' : `REJECTED (${sqs.externalGateOutcome.reason || 'Blocked'})`} </span>
                      )}
                      {sqs.externalRiskOutcome?.evaluated && (
                        <span>· Risk: {sqs.externalRiskOutcome.passed ? 'PASSED' : `REJECTED (${sqs.externalRiskOutcome.reason || 'Blocked'})`}</span>
                      )}
                    </div>
                  )}
                </div>

                <div className="p-2.5 rounded bg-[#060B14] border border-[#23324B] space-y-1">
                  <div className="text-[#94A3B8] font-bold uppercase text-[9.5px] flex items-center gap-1">
                    {sqs.hardRejectionReasons.length > 0 ? (
                      <XCircle className="w-3 h-3 text-[#F87171]" />
                    ) : (
                      <ShieldCheck className="w-3 h-3 text-[#10B981]" />
                    )}
                    <span>Deductions &amp; Hard Rejections</span>
                  </div>
                  {sqs.hardRejectionReasons.length > 0 ? (
                    <ul className="space-y-0.5 text-[#F87171]">
                      {sqs.hardRejectionReasons.map((r, idx) => (
                        <li key={idx}>• {r}</li>
                      ))}
                    </ul>
                  ) : (
                    <div className="text-[#10B981] flex items-center gap-1">
                      <CheckCircle2 className="w-3 h-3" />
                      <span>Zero hard rejections (Read-only Gate authority preserved)</span>
                    </div>
                  )}
                  {sqs.deductionReasons.slice(0, 3).map((d, idx) => (
                    <div key={idx} className="text-[#F59E0B] truncate" title={d}>
                      − {d}
                    </div>
                  ))}
                </div>
              </div>

              {sqs.awardReasons.length > 0 && (
                <div className="p-2.5 rounded bg-[#060B14] border border-[#23324B] space-y-1 text-[10.5px]">
                  <div className="text-[#94A3B8] font-bold uppercase text-[9.5px]">Verified Scoring Evidence</div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-3 gap-y-0.5 text-[#E2E8F0]">
                    {sqs.awardReasons.slice(0, 6).map((a, idx) => (
                      <div key={idx} className="truncate" title={a}>+ {a}</div>
                    ))}
                  </div>
                </div>
              )}

              {candidate.shadowOnly && (
                <div className="flex items-center gap-1.5 text-[10px] text-[#F59E0B]">
                  <AlertTriangle className="w-3 h-3 shrink-0" />
                  <span>Shadow Mode active — candidate diagnostics only; zero executable orders submitted.</span>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
});

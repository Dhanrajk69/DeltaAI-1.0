import React, { useEffect, useMemo, useState } from 'react';
import { OptionStrategyPosition, OptionsPayoffMetrics } from '../types';
import { formatInrFirstPnl } from '../utils/marketUtils';
import { getPnlTextClass } from '../utils/formatters';
import {
  buildOptionsProfitLadder,
  formatLadderPrice,
  formatProfitCounterUsd,
  formatProfitCounterInr,
} from '../utils/optionsProfitLadder';
import {
  Compass,
  Target,
  CheckCircle2,
  Activity,
  ShieldCheck,
  Clock,
} from 'lucide-react';
import { CircularProgress } from './ProfitLadderDashdark';

interface OptionsLivePriceTrackerProps {
  position: OptionStrategyPosition;
  currentSpot: number;
  currencyPrefix?: string;
  usdInrRate?: number;
  isPositionActive?: boolean;
  onUpdateProfitTargetPct?: (pct: number) => void;
  payoffMetrics?: OptionsPayoffMetrics | null;
  compact?: boolean;
}

const PROFIT_TARGET_PRESETS: Array<{ value: number; label: string }> = [
  { value: 25, label: '25%' },
  { value: 50, label: '50%' },
  { value: 75, label: '75%' },
  { value: 100, label: '100% / Expiry' },
];

export const OptionsLivePriceTracker: React.FC<OptionsLivePriceTrackerProps> = ({
  position,
  currentSpot,
  currencyPrefix = '$',
  usdInrRate = 85.0,
  isPositionActive = false,
  onUpdateProfitTargetPct,
  payoffMetrics = null,
  compact = false,
}) => {
  const {
    strategyName,
    strategyGroupId,
    legs,
    marketOutlook,
  } = position;

  const ladder = useMemo(
    () => buildOptionsProfitLadder(position, currentSpot, usdInrRate, isPositionActive, payoffMetrics),
    [position, currentSpot, usdInrRate, isPositionActive, payoffMetrics]
  );

  const {
    steps,
    liveProfitUsd,
    liveProfitInr,
    profitTargetPct,
    profitTargetUsd,
    profitTargetInr,
    netStrategyPnlPct,
    isProfitTargetReached,
    stopLossLabel,
    overallSentiment,
    isDirectionalBullish,
    isRangeBound,
    safeEntrySpot,
    safeCurrentSpot,
    lowerBreakeven,
    upperBreakeven,
    minStrike,
    maxStrike,
  } = ladder;

  const [targetDraft, setTargetDraft] = useState<string>(() => String(Math.round(profitTargetPct)));

  useEffect(() => {
    setTargetDraft(String(Math.round(profitTargetPct)));
  }, [profitTargetPct]);

  const commitTargetDraft = () => {
    if (!onUpdateProfitTargetPct) return;
    const parsed = Number(targetDraft);
    if (Number.isFinite(parsed) && parsed > 0) {
      const clamped = Math.round(Math.max(10, Math.min(100, parsed)));
      setTargetDraft(String(clamped));
      onUpdateProfitTargetPct(clamped);
    } else {
      setTargetDraft(String(Math.round(profitTargetPct)));
    }
  };

  const executedStrikesBadge =
    legs.length > 0
      ? `(${legs.map((l) => `${currencyPrefix}${Number(l.strike || 0).toLocaleString()}${l.type === 'PUT' ? 'P' : 'C'}`).join(' / ')})`
      : '';

  const unifiedTargetStep = steps[0];
  const progressPct = unifiedTargetStep?.progressPct ?? 0;
  const remainingToTargetUsd = +Math.max(0, profitTargetUsd - liveProfitUsd).toFixed(2);
  const remainingToTargetPct = Math.max(0, 100 - progressPct);

  const distToLowerBe = +(safeCurrentSpot - lowerBreakeven).toFixed(2);

  let locationDescription = 'Underlying trading within defined-risk profit parameters';
  if (isRangeBound) {
    if (safeCurrentSpot < lowerBreakeven) {
      locationDescription = 'Spot below lower breakeven — holding defined-risk spread until target or expiry';
    } else if (safeCurrentSpot > upperBreakeven) {
      locationDescription = 'Spot above upper breakeven — holding defined-risk spread until target or expiry';
    } else if (safeCurrentSpot >= minStrike && safeCurrentSpot <= maxStrike) {
      locationDescription = 'Spot centered inside theta decay profit corridor';
    } else {
      locationDescription = 'Spot inside outer wing buffer between short strike and breakeven';
    }
  } else if (isDirectionalBullish) {
    if (safeCurrentSpot > maxStrike) {
      locationDescription = 'Spot above upper strike — approaching combined Net Strategy Profit Target';
    } else if (safeCurrentSpot < lowerBreakeven) {
      locationDescription = 'Spot below breakeven — defined-risk structure held (NO SL)';
    } else {
      locationDescription = 'Spot advancing toward combined bullish profit target';
    }
  } else {
    if (safeCurrentSpot < minStrike) {
      locationDescription = 'Spot below lower strike — approaching combined Net Strategy Profit Target';
    } else if (safeCurrentSpot > upperBreakeven) {
      locationDescription = 'Spot above breakeven — defined-risk structure held (NO SL)';
    } else {
      locationDescription = 'Spot declining toward combined bearish profit target';
    }
  }

  let continuumPct = 50;
  if (isRangeBound) {
    const totalCorridor = upperBreakeven - lowerBreakeven;
    if (totalCorridor > 0) {
      continuumPct = Math.min(100, Math.max(0, Math.round(((safeCurrentSpot - lowerBreakeven) / totalCorridor) * 100)));
    }
  } else if (isDirectionalBullish) {
    const totalCorridor = maxStrike - lowerBreakeven;
    if (totalCorridor > 0) {
      continuumPct = Math.min(100, Math.max(0, Math.round(((safeCurrentSpot - lowerBreakeven) / totalCorridor) * 100)));
    }
  } else {
    const totalCorridor = upperBreakeven - minStrike;
    if (totalCorridor > 0) {
      continuumPct = Math.min(100, Math.max(0, Math.round(((upperBreakeven - safeCurrentSpot) / totalCorridor) * 100)));
    }
  }

  const isLoss = overallSentiment === 'LOSS';
  const targetPalette = unifiedTargetStep?.palette || ladder.overallPalette;

  return (
    <div
      className={`@container bg-[#141E30] border border-[#23324B] rounded-md font-sans min-w-0 max-w-full overflow-hidden ${
        compact ? 'p-2.5 space-y-2.5' : 'p-3.5 space-y-3'
      }`}
    >
      {/* HEADER: LIVE PRICE & TAKE PROFIT TRACKER */}
      <div className={`flex flex-col border-b border-[#23324B] min-w-0 ${compact ? 'gap-2 pb-2.5' : 'gap-2.5 pb-3'}`}>
        <div className="flex items-start gap-2 min-w-0">
          <div className={`flex items-center justify-center rounded-md bg-[#1B283E] border border-[#38BDF8]/45 text-[#38BDF8] shrink-0 ${compact ? 'h-6 w-6' : 'h-7 w-7'}`}>
            <Compass className="h-3.5 w-3.5" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center justify-between gap-1.5 flex-wrap min-w-0">
              <span className={`${compact ? 'text-[10.5px]' : 'text-[11px]'} font-bold uppercase tracking-wider text-[#E2E8F0] leading-snug`}>
                LIVE PRICE &amp; TAKE PROFIT TRACKER
              </span>
              <span
                className={`badge-delta text-[9px] whitespace-normal break-words ${
                  isRangeBound
                    ? 'badge-delta-armed'
                    : isDirectionalBullish
                    ? 'badge-delta-paper'
                    : 'badge-delta-danger'
                }`}
              >
                {isRangeBound
                  ? 'RANGE-BOUND NEUTRAL'
                  : isDirectionalBullish
                  ? 'BULLISH TRAJECTORY'
                  : 'BEARISH TRAJECTORY'}
              </span>
            </div>
            <div className="text-[10px] text-[#94A3B8] mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 min-w-0">
              <span>
                Spot: <strong className="text-[#E2E8F0]">{currencyPrefix}{formatLadderPrice(safeCurrentSpot)}</strong>
              </span>
              <span>·</span>
              <span className="break-words">
                Strategy: <strong className="text-[#38BDF8] font-semibold">{strategyName} {executedStrikesBadge}</strong>
              </span>
              <span>·</span>
              <span>
                Outlook: <strong className="text-[#E2E8F0]">{marketOutlook}</strong>
              </span>
              {strategyGroupId && (
                <>
                  <span>·</span>
                  <span className="text-[#64748B] font-mono text-[9.5px]">Group: {strategyGroupId}</span>
                </>
              )}
            </div>
          </div>
        </div>

        {/* 2-Column Summary: Combined Net Strategy PnL & Unified All-Leg Profit Target */}
        <div className={`grid grid-cols-2 gap-2 bg-[#060B14] border border-[#23324B] rounded-md font-mono-numbers min-w-0 ${compact ? 'p-2' : 'p-2.5'}`}>
          <div className="space-y-0.5 min-w-0">
            <div className={`${compact ? 'text-[9px]' : 'text-[10px]'} text-[#94A3B8] uppercase truncate`}>Net Strategy PnL ({legs.length} Legs)</div>
            <div
              className={`font-extrabold text-xs sm:text-sm truncate transition-colors duration-300 ${getPnlTextClass(liveProfitUsd)}`}
              title={`${formatProfitCounterUsd(liveProfitUsd, currencyPrefix)} (${formatProfitCounterInr(liveProfitInr)})`}
            >
              {formatProfitCounterUsd(liveProfitUsd, currencyPrefix)}
            </div>
            <div className={`text-[9.5px] truncate ${getPnlTextClass(liveProfitInr)} opacity-85`}>
              {formatProfitCounterInr(liveProfitInr)} ({netStrategyPnlPct >= 0 ? '+' : ''}{netStrategyPnlPct.toFixed(1)}%)
            </div>
            {isPositionActive && (
              <div className="text-[9px] text-[#F59E0B] font-sans font-medium leading-tight">
                Open (not in Trade History until closed) · incl. est. fees
              </div>
            )}
          </div>

          <div className={`space-y-0.5 min-w-0 ${compact ? 'text-right' : 'text-right sm:text-left'}`}>
            <div className={`${compact ? 'text-[9px]' : 'text-[10px]'} text-[#94A3B8] uppercase truncate`}>All-Leg Profit Target</div>
            <div className="font-extrabold text-[11px] text-[#10B981] leading-snug break-words">
              +{profitTargetPct}% = +{currencyPrefix}{profitTargetUsd.toFixed(2)} / +₹{Math.round(profitTargetInr).toLocaleString('en-IN')}
            </div>
            <div className={`text-[9.5px] font-bold inline-flex items-center gap-1 flex-wrap ${
              isProfitTargetReached ? 'text-[#10B981]' : isPositionActive ? 'text-[#38BDF8]' : 'text-[#94A3B8]'
            }`}>
              {isProfitTargetReached ? (
                <>
                  <CheckCircle2 className="w-3 h-3 shrink-0" />
                  <span>Target Hit · Close All Legs</span>
                </>
              ) : isPositionActive ? (
                <span>
                  {profitTargetPct >= 100
                    ? `Hold to 100% / Expiry (${currencyPrefix}${remainingToTargetUsd.toFixed(2)} left)`
                    : `${remainingToTargetPct}% (${currencyPrefix}${remainingToTargetUsd.toFixed(2)}) to Target`}
                </span>
              ) : (
                <span>{profitTargetPct >= 100 ? '100% / Hold to Expiry' : 'Standby · Close All at Target'}</span>
              )}
            </div>
          </div>
        </div>

        {/* Editable All-Leg Profit Target Controls (Live-Editable Even While Open · Persisted to config.json) */}
        {onUpdateProfitTargetPct && (
          <div className="flex flex-wrap items-center justify-between gap-2 px-2.5 py-2 rounded-md bg-[#060B14] border border-[#23324B] font-mono-numbers min-w-0">
            <div className="flex items-center gap-2 min-w-0">
              <span className="text-[10px] font-bold uppercase tracking-wider text-[#E2E8F0] whitespace-nowrap">
                Target %:
              </span>
              <div className="inline-flex items-center rounded-md bg-[#0E1626] border border-[#23324B] px-1.5 py-0.5 focus-within:border-[#10B981]">
                <input
                  type="number"
                  min={10}
                  max={100}
                  step={5}
                  aria-label="Simultaneous All-Leg Profit Target Percent"
                  value={targetDraft}
                  onChange={(e) => {
                    const nextVal = e.target.value;
                    setTargetDraft(nextVal);
                    const parsed = Number(nextVal);
                    if (Number.isFinite(parsed) && parsed >= 10 && parsed <= 100) {
                      onUpdateProfitTargetPct(Math.round(parsed));
                    }
                  }}
                  onBlur={commitTargetDraft}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.currentTarget.blur();
                    }
                  }}
                  className="w-11 bg-transparent text-center text-xs font-extrabold text-[#10B981] tabular-nums focus:outline-none"
                />
                <span className="text-[10px] font-bold text-[#94A3B8]">%</span>
              </div>
              <span className="text-[10px] text-[#10B981] font-semibold">
                {!ladder.payoffMetrics.pctOfMaxProfitApplicable && ladder.payoffMetrics.targetBasis === 'PCT_OF_MAX_PROFIT'
                  ? '(% of Max Profit N/A — Unbounded)'
                  : `(+${profitTargetPct}% = +${currencyPrefix}${profitTargetUsd.toFixed(2)} / +₹${Math.round(profitTargetInr).toLocaleString('en-IN')})`}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-1">
              {PROFIT_TARGET_PRESETS.map((preset) => {
                const isSelected = Math.round(profitTargetPct) === preset.value;
                return (
                  <button
                    key={preset.value}
                    type="button"
                    onClick={() => onUpdateProfitTargetPct(preset.value)}
                    className={`px-2 py-1 rounded-md text-[10px] font-bold border transition cursor-pointer whitespace-nowrap ${
                      isSelected
                        ? 'bg-[#0E1626] border-[#23324B] text-[#10B981]'
                        : 'bg-[#0E1626] border-[#23324B] text-[#94A3B8] hover:bg-[#1B283E] hover:text-[#E2E8F0]'
                    }`}
                  >
                    {preset.label}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Separated 8-Metric P&L Accounting & Profit Target Breakdown */}
        {(() => {
          const pm = ladder.payoffMetrics;
          const grossFmt = formatInrFirstPnl(isPositionActive ? pm.grossPnlUsd : 0, usdInrRate, { showPlusSign: true });
          const entryFeeFmt = formatInrFirstPnl(-Math.abs(pm.entryFeesUsd), usdInrRate, { showPlusSign: true });
          const exitFeeFmt = formatInrFirstPnl(-Math.abs(pm.estimatedExitFeesUsd), usdInrRate, { showPlusSign: true });
          const estNetUsd = isPositionActive ? pm.estimatedNetPnlUsd : 0;
          const estNetFmt = formatInrFirstPnl(estNetUsd, usdInrRate, { showPlusSign: true });
          const realizedBookedUsd = Number(position.realisedPnlUsd ?? pm.realizedNetPnlUsd ?? 0);
          const realizedFmt = formatInrFirstPnl(realizedBookedUsd, usdInrRate, { showPlusSign: true });
          const remUsd = Math.max(0, ladder.remainingToTargetUsd);
          const remFmt = formatInrFirstPnl(remUsd, usdInrRate, { showPlusSign: false });
          const maxNetFmt =
            pm.pctOfMaxProfitApplicable && pm.maxPossibleNetProfitUsd !== null
              ? formatInrFirstPnl(pm.maxPossibleNetProfitUsd, usdInrRate, { showPlusSign: true })
              : null;

          return (
            <div className={`grid grid-cols-2 ${compact ? '' : '@[520px]:grid-cols-4'} gap-1.5 bg-[#060B14] border border-[#23324B] p-2 rounded-md text-[10px] font-mono-numbers tabular-nums min-w-0`}>
              <div className="p-1.5 rounded bg-[#0E1626] border border-[#23324B]/80">
                <div className="text-[#94A3B8] text-[9px] uppercase">1. Gross P&amp;L</div>
                <div className={`font-bold ${getPnlTextClass(isPositionActive ? pm.grossPnlUsd : 0)}`}>{grossFmt.inrText}</div>
                <div className="text-[9px] text-[#64748B]">{grossFmt.usdText}</div>
              </div>
              <div className="p-1.5 rounded bg-[#0E1626] border border-[#23324B]/80">
                <div className="text-[#94A3B8] text-[9px] uppercase">2. Entry Fees</div>
                <div className="font-bold text-[#F87171]">{entryFeeFmt.inrText}</div>
                <div className="text-[9px] text-[#64748B]">{entryFeeFmt.usdText}</div>
              </div>
              <div className="p-1.5 rounded bg-[#0E1626] border border-[#23324B]/80">
                <div className="text-[#94A3B8] text-[9px] uppercase">3. Est. Exit Fees + GST</div>
                <div className="font-bold text-[#F59E0B]">{exitFeeFmt.inrText}</div>
                <div className="text-[9px] text-[#64748B]">{exitFeeFmt.usdText}</div>
              </div>
              <div className="p-1.5 rounded bg-[#0E1626] border border-[#23324B]/80">
                <div className="text-[#94A3B8] text-[9px] uppercase">4. Est. Net (Unrealized)</div>
                <div className={`font-bold ${getPnlTextClass(estNetUsd)}`}>{estNetFmt.inrText}</div>
                <div className="text-[9px] text-[#64748B]">{estNetFmt.usdText}</div>
              </div>
              <div className="p-1.5 rounded bg-[#0E1626] border border-[#23324B]/80">
                <div className="text-[#94A3B8] text-[9px] uppercase">5. Realized Booked</div>
                <div className={`font-bold ${getPnlTextClass(realizedBookedUsd)}`}>{realizedFmt.inrText}</div>
                <div className="text-[9px] text-[#64748B]">{realizedFmt.usdText}</div>
              </div>
              <div className="p-1.5 rounded bg-[#0E1626] border border-[#23324B]/80">
                <div className="text-[#94A3B8] text-[9px] uppercase">6. Max Net Profit</div>
                {maxNetFmt ? (
                  <>
                    <div className="font-bold text-[#10B981]">{maxNetFmt.inrText}</div>
                    <div className="text-[9px] text-[#64748B]">{maxNetFmt.usdText}</div>
                  </>
                ) : (
                  <div className="font-bold text-[#F59E0B]">NOT APPLICABLE</div>
                )}
              </div>
              <div className="p-1.5 rounded bg-[#0E1626] border border-[#23324B]/80">
                <div className="text-[#94A3B8] text-[9px] uppercase">7. Target Progress</div>
                <div className="font-bold text-[#38BDF8]">{ladder.overallProgressPct}%</div>
                <div className="text-[9px] text-[#64748B] truncate">{pm.targetBasis}</div>
              </div>
              <div className="p-1.5 rounded bg-[#0E1626] border border-[#23324B]/80">
                <div className="text-[#94A3B8] text-[9px] uppercase">8. Remaining to Target</div>
                <div className="font-bold text-[#E2E8F0]">{remFmt.inrText}</div>
                <div className="text-[9px] text-[#64748B]">{remFmt.usdText}</div>
              </div>
            </div>
          );
        })()}

        {isPositionActive && position.totalFeesAndCashflowsUsd !== undefined && (() => {
          const cfFmt = formatInrFirstPnl(position.totalFeesAndCashflowsUsd, usdInrRate, {
            showPlusSign: true,
            showApproxSymbol: false,
          });
          return (
            <div className="text-[10px] text-[#94A3B8] px-1">
              Cashflows &amp; Fees (incl. GST):{' '}
              <span className={`${getPnlTextClass(position.totalFeesAndCashflowsUsd)} font-semibold`}>
                {cfFmt.usdText} / {cfFmt.inrText}
              </span>
            </div>
          );
        })()}
      </div>

      {/* VISUAL CORRIDOR TRACK */}
      <div className="space-y-2 min-w-0">
        <div className={`grid grid-cols-3 ${compact ? '' : 'sm:grid-cols-5'} gap-1 text-[10px] text-[#94A3B8] font-semibold font-mono-numbers px-0.5 text-center min-w-0`}>
          <div className="p-1 rounded bg-[#060B14] border border-[#23324B] truncate min-w-0">
            <div className="text-[#F87171] uppercase text-[9px]">Lower BE</div>
            <div className="text-[#E2E8F0] font-bold truncate">{currencyPrefix}{formatLadderPrice(lowerBreakeven)}</div>
          </div>
          {!compact && (
            <div className="p-1 rounded bg-[#060B14] border border-[#23324B] truncate hidden sm:block min-w-0">
              <div className="text-[#94A3B8] uppercase text-[9px]">Entry</div>
              <div className="text-[#E2E8F0] font-bold truncate">{currencyPrefix}{formatLadderPrice(safeEntrySpot)}</div>
            </div>
          )}
          <div className="p-1 rounded bg-[#060B14] border border-[#23324B] truncate min-w-0">
            <div className="text-[#38BDF8] uppercase text-[9px]">Sweet Spot</div>
            <div className="text-[#E2E8F0] font-bold truncate">{currencyPrefix}{formatLadderPrice((minStrike + maxStrike) / 2)}</div>
          </div>
          {!compact && (
            <div className="p-1 rounded bg-[#060B14] border border-[#23324B] truncate hidden sm:block min-w-0">
              <div className="text-[#F59E0B] uppercase text-[9px]">Target Spot</div>
              <div className="text-[#E2E8F0] font-bold truncate">{currencyPrefix}{formatLadderPrice(maxStrike)}</div>
            </div>
          )}
          <div className="p-1 rounded bg-[#060B14] border border-[#23324B] truncate min-w-0">
            <div className="text-[#38BDF8] uppercase text-[9px]">Upper BE</div>
            <div className="text-[#E2E8F0] font-bold truncate">{currencyPrefix}{formatLadderPrice(upperBreakeven)}</div>
          </div>
        </div>

        <div className="relative w-full bg-[#060B14] h-3 rounded-full border border-[#23324B] overflow-hidden">
          <div
            className="h-full rounded-full transition-all duration-500"
            style={{
              width: isPositionActive
                ? isLoss
                  ? `${Math.min(100, Math.max(8, ladder.overallDrawdownPct))}%`
                  : `${Math.min(Math.max(continuumPct, 5), 100)}%`
                : '0%',
              background: isLoss
                ? ladder.overallPalette.barGradient
                : targetPalette.barGradient,
            }}
          />
        </div>

        <div className="flex flex-col @[480px]:flex-row @[480px]:items-center justify-between gap-1 text-[10px] text-[#94A3B8] pt-0.5 font-mono-numbers min-w-0">
          <div className="flex items-center gap-1.5 min-w-0">
            <Activity
              className="w-3 h-3 shrink-0 transition-colors duration-300"
              style={{ color: targetPalette.solid }}
            />
            <span className="font-semibold text-[#E2E8F0] shrink-0">Status:</span>
            <span className="text-[#E2E8F0] truncate min-w-0" title={locationDescription}>
              {isPositionActive ? locationDescription : 'Staged Strategy (Unfilled)'}
            </span>
          </div>
          <div className="flex items-center gap-2 shrink-0 text-[9.5px] whitespace-nowrap">
            <span className="text-[#94A3B8]">
              Buffer: <strong className="text-[#E2E8F0]">±{currencyPrefix}{Math.abs(distToLowerBe).toFixed(0)}</strong>
            </span>
          </div>
        </div>
      </div>

      {/* UNIFIED ALL-LEG PROFIT TARGET CARD (NO PARTIAL LEG SCALING · NO STOP LOSS · HOLD TO EXPIRY) */}
      <div
        className={`rounded-md border p-3 transition-colors duration-200 font-mono-numbers space-y-2.5 min-w-0 max-w-full ${
          isProfitTargetReached
            ? 'bg-[#0E1626] border-[#23324B]'
            : isPositionActive
            ? isLoss
              ? 'bg-[#0E1626] border-[#23324B]'
              : 'bg-[#0E1626] border-[#23324B]'
            : 'bg-[#0E1626] border-[#23324B]'
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2 min-w-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 shrink-0 flex items-center justify-center">
              <div className="scale-75 origin-center">
                <CircularProgress
                  progress={progressPct}
                  displayLabel={unifiedTargetStep?.displayLabel || '0%'}
                  palette={targetPalette}
                  isHit={isProfitTargetReached}
                  isActive={isPositionActive && !isProfitTargetReached}
                  isDormant={!isPositionActive}
                  isReversing={isLoss}
                />
              </div>
            </div>
            <div className="min-w-0">
              <div className={`${compact ? 'text-[10.5px]' : 'text-xs'} font-extrabold uppercase tracking-wide text-[#E2E8F0] break-words`}>
                {compact ? `ALL-LEG TARGET (+${profitTargetPct}%)` : `SIMULTANEOUS ALL-LEG PROFIT TARGET (+${profitTargetPct}%)`}
              </div>
              <div className={`${compact ? 'text-[9.5px]' : 'text-[10px]'} text-[#94A3B8]`}>
                Close 100% of all {legs.length} legs together at target · Otherwise hold to expiry
              </div>
            </div>
          </div>

          {isProfitTargetReached ? (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded border text-[9.5px] font-bold uppercase tracking-wider bg-[#1B283E] border-[#23324B] text-[#10B981] shrink-0">
              <CheckCircle2 className="w-3 h-3 shrink-0" />
              <span>TARGET HIT · CLOSING ALL LEGS</span>
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded border text-[9.5px] font-bold uppercase tracking-wider bg-[#1B283E] border-[#38BDF8]/45 text-[#38BDF8] shrink-0">
              <Target className="w-3 h-3 shrink-0" />
              <span>{isPositionActive ? 'TRACKING NET PNL' : 'ARMED ON FILL'}</span>
            </span>
          )}
        </div>

        {/* Combined Target Telemetry Bar */}
        <div className="rounded-md bg-[#060B14] border border-[#23324B] px-2.5 py-2 space-y-1.5 min-w-0">
          <div className="flex flex-wrap items-baseline justify-between gap-2 text-xs">
            <span className={`font-extrabold tabular-nums ${getPnlTextClass(liveProfitUsd)}`}>
              {formatProfitCounterUsd(liveProfitUsd, currencyPrefix)}{' '}
              <span className="text-[10px] opacity-80">({formatProfitCounterInr(liveProfitInr)})</span>
            </span>
            <span className="font-extrabold tabular-nums text-[#10B981]">
              +{profitTargetPct}% = +{currencyPrefix}{profitTargetUsd.toFixed(2)} / +₹{Math.round(profitTargetInr).toLocaleString('en-IN')}
            </span>
          </div>
          <div className="w-full bg-[#0E1626] h-2 rounded-full border border-[#23324B] overflow-hidden">
            <div
              className="h-full rounded-full transition-all duration-500"
              style={{
                width: `${progressPct}%`,
                background: isLoss
                  ? 'linear-gradient(90deg, #FECACA 0%, #F87171 50%, #7F1D1D 100%)'
                  : targetPalette.barGradient,
              }}
            />
          </div>
        </div>

        {/* Grouped Legs Live Contribution Breakdown */}
        {legs.length > 0 && (
          <div className={`grid grid-cols-1 ${compact ? '' : '@[520px]:grid-cols-2'} gap-1.5 min-w-0`}>
            {legs.map((leg, idx) => {
              const legPnlUsd = Number(leg.pnlUsd ?? leg.unrealisedPnlUsd ?? 0);
              const isSell = leg.action === 'SELL';
              return (
                <div
                  key={leg.id || `${leg.symbol}-${idx}`}
                  className="flex items-center justify-between gap-2 px-2 py-1.5 rounded-md bg-[#060B14] border border-[#23324B] text-[10px]"
                >
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span
                      className={`px-1 py-0.5 rounded text-[9px] font-bold uppercase shrink-0 border ${
                        isSell
                          ? 'bg-[#0E1626] border-[#23324B] text-[#F87171]'
                          : 'bg-[#0E1626] border-[#23324B] text-[#10B981]'
                      }`}
                    >
                      {leg.action} {leg.type}
                    </span>
                    <span className="font-bold text-[#E2E8F0] truncate">
                      {currencyPrefix}{Number(leg.strike || 0).toLocaleString()}
                    </span>
                  </div>
                  <span className={`font-bold tabular-nums shrink-0 ${getPnlTextClass(legPnlUsd)}`}>
                    {formatProfitCounterUsd(legPnlUsd, currencyPrefix)}
                  </span>
                </div>
              );
            })}
          </div>
        )}

        {/* Strict Policy Footer */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-1.5 border-t border-[#23324B] text-[9.5px] text-[#94A3B8]">
          <span className="inline-flex items-center gap-1 text-[#10B981] font-bold">
            <ShieldCheck className="w-3 h-3 shrink-0" />
            <span>{stopLossLabel}</span>
          </span>
          <span className="inline-flex items-center gap-1 text-[#38BDF8] font-semibold">
            <Clock className="w-3 h-3 shrink-0" />
            <span>No Partial Scaling · Hold Until Target or Expiry Settlement</span>
          </span>
        </div>
      </div>
    </div>
  );
};

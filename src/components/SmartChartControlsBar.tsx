import React from 'react';
import {
  Crosshair,
  Eye,
  EyeOff,
  Lock,
  Unlock,
  SkipForward,
  RotateCcw,
  Layers,
  ShieldCheck,
  Sparkles,
  Link2,
} from 'lucide-react';
import type { AnnotationDensity } from '../utils/chartEnhancements';

export type ChartExperienceMode = 'ANALYSIS' | 'EXECUTION' | 'CLEAN';

export interface ActiveExecutionSummary {
  symbol: string;
  side: 'LONG' | 'SHORT';
  contracts: number;
  entryPrice: number;
  initialStopLoss?: number | null;
  stopLoss: number;
  tp1?: number | null;
  tp2?: number | null;
  takeProfit?: number | null;
  unrealisedPnl: number;
}

interface SmartChartControlsBarProps {
  experience: ChartExperienceMode;
  onChangeExperience: (mode: ChartExperienceMode) => void;
  annotationDensity: AnnotationDensity;
  onCycleDensity: () => void;
  hideMitigatedFvgs: boolean;
  onToggleHideMitigatedFvgs: () => void;
  priceScaleLocked: boolean;
  onTogglePriceScaleLock: () => void;
  showPriceScale: boolean;
  onToggleShowPriceScale: () => void;
  canJumpToLatest: boolean;
  onJumpToLatest: () => void;
  onResetScale: () => void;
  mtfSyncEnabled: boolean;
  onToggleMtfSync: () => void;
  observedTrendLabel?: 'BULLISH' | 'BEARISH' | 'RANGE' | 'N/A';
  executionSummary?: ActiveExecutionSummary | null;
  currencyPrefix?: string;
}

const fmtPx = (v: number | null | undefined): string => {
  if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) return '—';
  return v >= 100 ? v.toFixed(1) : v >= 1 ? v.toFixed(3) : v.toFixed(5);
};

export const SmartChartControlsBar: React.FC<SmartChartControlsBarProps> = ({
  experience,
  onChangeExperience,
  annotationDensity,
  onCycleDensity,
  hideMitigatedFvgs,
  onToggleHideMitigatedFvgs,
  priceScaleLocked,
  onTogglePriceScaleLock,
  showPriceScale,
  onToggleShowPriceScale,
  canJumpToLatest,
  onJumpToLatest,
  onResetScale,
  mtfSyncEnabled,
  onToggleMtfSync,
  observedTrendLabel = 'N/A',
  executionSummary,
  currencyPrefix = '$',
}) => {
  const isTrailed = Boolean(
    executionSummary &&
      executionSummary.stopLoss > 0 &&
      (executionSummary.side === 'LONG'
        ? executionSummary.stopLoss > executionSummary.entryPrice
        : executionSummary.stopLoss < executionSummary.entryPrice)
  );

  return (
    <div
      data-testid="smart-chart-controls-bar"
      className="bg-[#080E18] border-b border-[#233244] px-2 sm:px-2.5 py-1 flex flex-nowrap sm:flex-wrap items-center justify-between gap-1.5 text-[11px] sm:text-[10px] font-mono shrink-0 select-none overflow-x-auto no-scrollbar sm:overflow-visible"
    >
      {/* Left: Experience Mode (Analysis / Execution / Clean) + Smart Visual Density */}
      <div className="flex items-center gap-1.5 shrink-0 sm:shrink sm:overflow-x-auto sm:no-scrollbar max-w-none sm:max-w-full">
        <div
          className="inline-flex items-center rounded border border-[#233244] bg-[#101925] p-0.5 shrink-0"
          role="group"
          aria-label="Chart Experience Mode"
        >
          {(
            [
              { id: 'ANALYSIS', label: 'Analysis', icon: Layers, title: 'Full technical analysis & price action overlays' },
              { id: 'EXECUTION', label: 'Execution', icon: ShieldCheck, title: 'Prioritize actual fills, Initial SL, Trail SL & TP1-TP3 ladder' },
              { id: 'CLEAN', label: 'Clean', icon: Sparkles, title: 'Clean chart — hides analytical overlays while preserving execution levels' },
            ] as const
          ).map((item) => {
            const Icon = item.icon;
            const active = experience === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onChangeExperience(item.id)}
                title={item.title}
                className={`chip-compact inline-flex items-center gap-1 px-2 py-1 sm:py-0.5 rounded text-[11px] sm:text-[10px] font-semibold transition cursor-pointer whitespace-nowrap sm:h-5 ${
                  active
                    ? item.id === 'EXECUTION'
                      ? 'bg-[#20C997]/20 text-[#20C997]'
                      : 'bg-[#38BDF8]/15 text-[#38BDF8]'
                    : 'text-[#94A3B8] hover:text-[#E2E8F0]'
                }`}
              >
                <Icon className="w-2.5 h-2.5 shrink-0" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>

        {/* Hide Mitigated FVGs */}
        <button
          type="button"
          onClick={onToggleHideMitigatedFvgs}
          title="Hide fully mitigated Fair Value Gaps without changing underlying calculations"
          className={`chip-compact inline-flex items-center gap-1 px-2 py-1 sm:py-0.5 rounded border transition cursor-pointer whitespace-nowrap shrink-0 text-[11px] sm:text-[10px] sm:h-6 ${
            hideMitigatedFvgs
              ? 'bg-[#38BDF8]/15 border-[#38BDF8]/50 text-[#38BDF8]'
              : 'bg-[#101925] border-[#233244] text-[#94A3B8] hover:text-[#E2E8F0]'
          }`}
        >
          <span>{hideMitigatedFvgs ? 'Active FVGs Only' : 'All FVGs'}</span>
        </button>

        {/* Quick Annotation Density Cycle */}
        <button
          type="button"
          onClick={onCycleDensity}
          title="Cycle overlay annotation density (COMPACT → STANDARD → FULL)"
          className="chip-compact inline-flex items-center gap-1 px-2 py-1 sm:py-0.5 rounded border border-[#233244] bg-[#101925] text-[#CBD5E1] hover:border-[#38BDF8]/40 transition cursor-pointer whitespace-nowrap shrink-0 text-[11px] sm:text-[10px] sm:h-6"
        >
          <span className="text-[#64748B]">Density:</span>
          <span className="text-[#38BDF8] font-semibold">{annotationDensity}</span>
        </button>

        {/* Observed Structure Bias Readout (timeframe switcher lives once in top chart bar) */}
        <span
          className={`hidden md:inline-flex items-center px-1.5 py-0.5 rounded border text-[9.5px] font-semibold whitespace-nowrap shrink-0 ${
            observedTrendLabel === 'BULLISH'
              ? 'bg-[#20C997]/10 border-[#20C997]/40 text-[#20C997]'
              : observedTrendLabel === 'BEARISH'
              ? 'bg-[#F05B65]/10 border-[#F05B65]/40 text-[#F05B65]'
              : 'bg-[#101925] border-[#233244] text-[#94A3B8]'
          }`}
          title="Observed structure bias from currently loaded candles (never synthetic)"
        >
          {observedTrendLabel === 'N/A' ? 'BIAS: N/A' : `BIAS: ${observedTrendLabel}`}
        </span>
      </div>

      {/* Right: Scale Lock, Hide Price Scale, Jump to Latest, Crosshair Sync, Reset */}
      <div className="flex items-center gap-1 shrink-0">
        {executionSummary && (
          <div
            className="hidden xl:inline-flex items-center gap-2 px-2 py-0.5 mr-1 rounded border border-[#233244] bg-[#101925] text-[9.5px] whitespace-nowrap"
            title="Active position execution truth — Initial SL preserved separately from active trailed SL"
          >
            <span className={executionSummary.side === 'LONG' ? 'text-[#20C997] font-bold' : 'text-[#F05B65] font-bold'}>
              {executionSummary.side} {executionSummary.contracts}c @ {fmtPx(executionSummary.entryPrice)}
            </span>
            {typeof executionSummary.initialStopLoss === 'number' &&
              executionSummary.initialStopLoss > 0 &&
              Math.abs(executionSummary.initialStopLoss - executionSummary.stopLoss) > 1e-6 && (
                <span className="text-[#94A3B8]">INIT SL {fmtPx(executionSummary.initialStopLoss)}</span>
              )}
            <span className={isTrailed ? 'text-[#20C997]' : 'text-[#F05B65]'}>
              {isTrailed ? 'TRAIL' : 'SL'} {fmtPx(executionSummary.stopLoss)}
            </span>
            <span
              className={`font-bold ${
                executionSummary.unrealisedPnl >= 0 ? 'text-[#20C997]' : 'text-[#F05B65]'
              }`}
            >
              {executionSummary.unrealisedPnl >= 0 ? '+' : '-'}
              {currencyPrefix}
              {Math.abs(executionSummary.unrealisedPnl).toFixed(2)}
            </span>
          </div>
        )}

        <button
          type="button"
          onClick={onToggleMtfSync}
          title="Toggle Multi-Timeframe crosshair synchronization across split panes"
          className={`chip-compact inline-flex items-center justify-center min-h-[28px] min-w-[28px] sm:min-h-0 sm:min-w-0 h-6 w-6 rounded border transition cursor-pointer ${
            mtfSyncEnabled
              ? 'bg-[#20C997]/15 border-[#20C997]/50 text-[#20C997]'
              : 'bg-[#101925] border-[#233244] text-[#94A3B8] hover:text-[#E2E8F0]'
          }`}
          aria-label="Toggle Multi-TF Crosshair Sync"
        >
          <Link2 className="w-3 h-3" />
        </button>

        <button
          type="button"
          onClick={onTogglePriceScaleLock}
          title={priceScaleLocked ? 'Unlock Price Scale (resume auto-fit)' : 'Lock Price Scale (freeze Y-axis range)'}
          className={`chip-compact inline-flex items-center justify-center min-h-[28px] min-w-[28px] sm:min-h-0 sm:min-w-0 h-6 w-6 rounded border transition cursor-pointer ${
            priceScaleLocked
              ? 'bg-amber-500/20 border-amber-500/50 text-amber-300'
              : 'bg-[#101925] border-[#233244] text-[#94A3B8] hover:text-[#E2E8F0]'
          }`}
          aria-label={priceScaleLocked ? 'Unlock Price Scale' : 'Lock Price Scale'}
        >
          {priceScaleLocked ? <Lock className="w-3 h-3" /> : <Unlock className="w-3 h-3" />}
        </button>

        <button
          type="button"
          onClick={onToggleShowPriceScale}
          title={showPriceScale ? 'Hide Price Scale Labels' : 'Show Price Scale Labels'}
          className={`chip-compact inline-flex items-center justify-center min-h-[28px] min-w-[28px] sm:min-h-0 sm:min-w-0 h-6 w-6 rounded border transition cursor-pointer ${
            !showPriceScale
              ? 'bg-[#38BDF8]/15 border-[#38BDF8]/50 text-[#38BDF8]'
              : 'bg-[#101925] border-[#233244] text-[#94A3B8] hover:text-[#E2E8F0]'
          }`}
          aria-label={showPriceScale ? 'Hide Price Scale' : 'Show Price Scale'}
        >
          {showPriceScale ? <Eye className="w-3 h-3" /> : <EyeOff className="w-3 h-3" />}
        </button>

        {canJumpToLatest && (
          <button
            type="button"
            onClick={onJumpToLatest}
            title="Jump to latest live candle"
            className="chip-compact inline-flex items-center gap-1 px-2 py-0.5 rounded border border-[#38BDF8]/50 bg-[#38BDF8]/15 text-[#38BDF8] hover:bg-[#38BDF8]/25 font-semibold transition cursor-pointer whitespace-nowrap min-h-[28px] sm:min-h-0 sm:h-6"
          >
            <SkipForward className="w-3 h-3" />
            <span className="hidden sm:inline">Latest</span>
          </button>
        )}

        <button
          type="button"
          onClick={onResetScale}
          title="Reset chart zoom and price scale (R / double-click)"
          className="chip-compact inline-flex items-center justify-center min-h-[28px] min-w-[28px] sm:min-h-0 sm:min-w-0 h-6 w-6 rounded border border-[#233244] bg-[#101925] text-[#94A3B8] hover:text-[#E2E8F0] transition cursor-pointer"
          aria-label="Reset Scale"
        >
          <RotateCcw className="w-3 h-3" />
        </button>
        <span className="hidden 2xl:inline-flex items-center gap-1 pl-1 text-[9px] text-[#64748B]">
          <Crosshair className="w-2.5 h-2.5" />
          Dbl-click reset
        </span>
      </div>
    </div>
  );
};

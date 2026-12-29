import React from 'react';
import {
  TrendingUp,
  TrendingDown,
  Minus,
  RefreshCw,
  Bell,
  ChevronDown,
  ChevronUp,
} from 'lucide-react';
import type { WeeklyOutlookSnapshot, ScenarioCard } from '../utils/weeklyOutlookPresetEngine';

interface WeeklyOutlookPanelProps {
  snapshot: WeeklyOutlookSnapshot | null;
  loading?: boolean;
  onRefresh?: () => void;
  toggles: {
    showAutoTrendlines: boolean;
    showSrZones: boolean;
    showSupplyDemandZones: boolean;
    showWeeklyPivots: boolean;
    showPrevWeekExtremes: boolean;
    showBreakoutRetest: boolean;
    showStructureSwings: boolean;
    showWeeklyPriceAlerts: boolean;
    showWeeklyOutlook: boolean;
  };
  onToggle: (
    key:
      | 'showAutoTrendlines'
      | 'showSrZones'
      | 'showSupplyDemandZones'
      | 'showWeeklyPivots'
      | 'showPrevWeekExtremes'
      | 'showBreakoutRetest'
      | 'showStructureSwings'
      | 'showWeeklyPriceAlerts'
      | 'showWeeklyOutlook'
  ) => void;
  compact?: boolean;
  revealNonce?: number;
}

function fmtPrice(val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(val) || val <= 0) return '—';
  const maxFrac = val >= 100 ? 2 : val >= 1 ? 4 : 5;
  return `$${val.toLocaleString(undefined, { minimumFractionDigits: val >= 100 ? 2 : 2, maximumFractionDigits: maxFrac })}`;
}

const ScenarioBox: React.FC<{ card: ScenarioCard }> = ({ card }) => {
  const isBull = card.id === 'BULLISH';
  const isBear = card.id === 'BEARISH';
  const accent = isBull ? '#10B981' : isBear ? '#F87171' : '#F59E0B';
  const borderCls = isBull
    ? 'border-[#10B981]/35'
    : isBear
    ? 'border-[#F87171]/35'
    : 'border-[#F59E0B]/35';

  return (
    <div className={`p-2.5 rounded-lg bg-[#060B14] border ${borderCls} flex flex-col justify-between gap-2 min-w-0 font-mono`}>
      <div className="space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1 text-[11px] font-extrabold" style={{ color: accent }}>
            {isBull ? (
              <TrendingUp className="w-3.5 h-3.5 shrink-0" />
            ) : isBear ? (
              <TrendingDown className="w-3.5 h-3.5 shrink-0" />
            ) : (
              <Minus className="w-3.5 h-3.5 shrink-0" />
            )}
            <span className="truncate">{card.title}</span>
          </span>
          <span className="px-1.5 py-0.5 rounded bg-[#0E1626] border border-[#23324B] text-[9px] text-[#CBD5E1] shrink-0">
            {card.evidenceStrength}
          </span>
        </div>

        {/* Key Trigger / Target / Invalidation or Range */}
        {card.id === 'SIDEWAYS' ? (
          <div className="grid grid-cols-2 gap-1.5 text-[10px] tabular-nums bg-[#0E1626] rounded p-1.5 border border-[#23324B]">
            <div>
              <div className="text-[#64748B]">Range Low</div>
              <div className="text-[#E2E8F0] font-bold">{fmtPrice(card.rangeLow)}</div>
            </div>
            <div>
              <div className="text-[#64748B]">Range High</div>
              <div className="text-[#E2E8F0] font-bold">{fmtPrice(card.rangeHigh)}</div>
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-3 gap-1 text-[9.5px] tabular-nums bg-[#0E1626] rounded p-1.5 border border-[#23324B]">
            <div className="min-w-0">
              <div className="text-[#64748B]">Trigger</div>
              <div className="text-[#E2E8F0] font-bold truncate">{fmtPrice(card.triggerLevel)}</div>
            </div>
            <div className="min-w-0">
              <div className="text-[#64748B]">Target</div>
              <div className="font-bold truncate" style={{ color: accent }}>
                {fmtPrice(card.targetLevel)}
              </div>
            </div>
            <div className="min-w-0">
              <div className="text-[#64748B]">Invalid</div>
              <div className="text-[#94A3B8] font-bold truncate">{fmtPrice(card.invalidationLevel)}</div>
            </div>
          </div>
        )}

        {/* Supporting Evidence */}
        <ul className="space-y-0.5 text-[9.5px] text-[#CBD5E1] leading-snug">
          {card.evidence.slice(0, 3).map((ev, i) => (
            <li key={i} className="flex items-start gap-1">
              <span className="mt-[2px]" style={{ color: accent }}>•</span>
              <span className="min-w-0 break-words">{ev}</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
};

export const WeeklyOutlookPanel: React.FC<WeeklyOutlookPanelProps> = ({
  snapshot,
  loading = false,
  onRefresh,
  toggles,
  onToggle,
  revealNonce = 0,
}) => {
  const [expanded, setExpanded] = React.useState<boolean>(true);
  const panelRef = React.useRef<HTMLDivElement | null>(null);

  const scrollPanelIntoView = React.useCallback(() => {
    if (typeof window === 'undefined') return;
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        panelRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      });
    });
  }, []);

  React.useEffect(() => {
    if (revealNonce > 0) {
      setExpanded(true);
      scrollPanelIntoView();
    }
  }, [revealNonce, scrollPanelIntoView]);

  const handleToggleExpanded = React.useCallback(() => {
    setExpanded((prev) => {
      const next = !prev;
      if (next) {
        scrollPanelIntoView();
      }
      return next;
    });
  }, [scrollPanelIntoView]);

  const toggleItems: Array<{
    key: keyof WeeklyOutlookPanelProps['toggles'];
    label: string;
    color: string;
  }> = [
    { key: 'showAutoTrendlines', label: 'Trendlines', color: '#10B981' },
    { key: 'showSrZones', label: 'S/R Zones', color: '#F59E0B' },
    { key: 'showSupplyDemandZones', label: 'S&D', color: '#A78BFA' },
    { key: 'showWeeklyPivots', label: 'Weekly Pivots', color: '#38BDF8' },
    { key: 'showPrevWeekExtremes', label: 'PWH/PWL', color: '#60A5FA' },
    { key: 'showStructureSwings', label: 'HH/HL/LH/LL', color: '#CBD5E1' },
    { key: 'showBreakoutRetest', label: 'Breakout/Retest', color: '#34D399' },
    { key: 'showWeeklyPriceAlerts', label: 'Alerts', color: '#FBBF24' },
    { key: 'showWeeklyOutlook', label: 'Outlook', color: '#38BDF8' },
  ];

  return (
    <div
      ref={panelRef}
      data-testid="weekly-outlook-panel"
      className="shrink-0 bg-[#0E1626] border-t border-[#23324B] px-3 py-2 space-y-2 min-w-0 font-mono"
    >
      {/* Top Bar: Clickable Header + Trend Bias + Actions */}
      <div
        role="button"
        tabIndex={0}
        aria-expanded={expanded}
        onClick={handleToggleExpanded}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            handleToggleExpanded();
          }
        }}
        className="flex flex-wrap items-center justify-between gap-2 cursor-pointer rounded px-1 -mx-1 py-0.5 hover:bg-[#141E30]/60 transition-colors"
      >
        <div className="flex items-center gap-2 min-w-0 flex-wrap">
          <span className="text-[11px] font-extrabold text-[#F8FAFC] whitespace-nowrap">
            Trend &amp; S/R | Next Week Outlook
          </span>
          {snapshot && (
            <span
              className={`px-1.5 py-0.5 rounded border text-[9.5px] font-bold ${
                snapshot.trendBias === 'BULLISH'
                  ? 'bg-[#064E3B]/25 border-[#10B981]/40 text-[#10B981]'
                  : snapshot.trendBias === 'BEARISH'
                  ? 'bg-[#7F1D1D]/25 border-[#F87171]/40 text-[#F87171]'
                  : 'bg-[#141E30] border-[#23324B] text-[#F59E0B]'
              }`}
            >
              {snapshot.trendBias} · {snapshot.primaryTimeframe}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {onRefresh && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onRefresh();
              }}
              disabled={loading}
              className="px-2 py-0.5 rounded bg-[#141E30] hover:bg-[#1B283E] border border-[#23324B] text-[10px] text-[#CBD5E1] inline-flex items-center gap-1 cursor-pointer"
              title="Refresh completed 1D/4H/1H candles"
            >
              <RefreshCw className={`w-3 h-3 ${loading ? 'animate-spin' : ''}`} />
              <span className="hidden sm:inline">Refresh</span>
            </button>
          )}
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              handleToggleExpanded();
            }}
            aria-expanded={expanded}
            className="px-2 py-0.5 rounded bg-[#141E30] hover:bg-[#1B283E] border border-[#23324B] text-[10px] text-[#CBD5E1] inline-flex items-center gap-1 cursor-pointer"
          >
            <span>{expanded ? 'Hide' : 'Show'}</span>
            {expanded ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
          </button>
        </div>
      </div>

      {/* Independent Layer Toggles */}
      <div className="flex flex-wrap items-center gap-1">
        {toggleItems.map((it) => {
          const active = toggles[it.key];
          return (
            <button
              key={it.key}
              type="button"
              onClick={() => onToggle(it.key)}
              className={`px-1.5 py-0.5 rounded text-[9.5px] border transition-colors cursor-pointer whitespace-nowrap ${
                active
                  ? 'bg-[#141E30] border-[#38BDF8]/45 text-[#F8FAFC] font-semibold'
                  : 'bg-[#060B14] border-[#23324B] text-[#64748B]'
              }`}
            >
              <span
                className="inline-block w-1.5 h-1.5 rounded-full mr-1 align-middle"
                style={{ backgroundColor: active ? it.color : '#334155' }}
              />
              {it.label}
            </button>
          );
        })}
      </div>

      {expanded && (
        <>
          {loading && !snapshot ? (
            <div className="text-[11px] text-[#94A3B8] py-2">
              Loading completed 1D / 4H / 1H candles for Weekly Outlook…
            </div>
          ) : !snapshot ? (
            <div className="text-[11px] text-[#94A3B8] py-2">
              Insufficient completed candle history yet to compute Next Week Outlook.
            </div>
          ) : (
            <div className="space-y-2">
              {/* Price Alerts Strip */}
              {toggles.showWeeklyPriceAlerts && snapshot.alerts.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5 p-1.5 rounded bg-[#060B14] border border-[#F59E0B]/35 text-[10px]">
                  <Bell className="w-3 h-3 text-[#F59E0B] shrink-0" />
                  {snapshot.alerts.slice(0, 3).map((al) => (
                    <span
                      key={al.id}
                      className={`px-1.5 py-0.5 rounded border ${
                        al.severity === 'BROKEN_ABOVE'
                          ? 'border-[#10B981]/40 text-[#10B981]'
                          : al.severity === 'BROKEN_BELOW'
                          ? 'border-[#F87171]/40 text-[#F87171]'
                          : 'border-[#F59E0B]/40 text-[#FBBF24]'
                      }`}
                    >
                      {al.message}
                    </span>
                  ))}
                </div>
              )}

              {/* Weekly Pivot Strip */}
              {toggles.showWeeklyPivots && snapshot.weeklyPivots && (
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[9.5px] tabular-nums px-2 py-1 rounded bg-[#060B14] border border-[#23324B] text-[#94A3B8]">
                  <span className="text-[#38BDF8] font-bold">
                    Weekly ({snapshot.weeklyPivots.weekStartIso}→{snapshot.weeklyPivots.weekEndIso}):
                  </span>
                  <span>S3 <strong className="text-[#CBD5E1]">{fmtPrice(snapshot.weeklyPivots.s3)}</strong></span>
                  <span>S2 <strong className="text-[#CBD5E1]">{fmtPrice(snapshot.weeklyPivots.s2)}</strong></span>
                  <span>S1 <strong className="text-[#10B981]">{fmtPrice(snapshot.weeklyPivots.s1)}</strong></span>
                  <span>PP <strong className="text-[#38BDF8]">{fmtPrice(snapshot.weeklyPivots.pp)}</strong></span>
                  <span>R1 <strong className="text-[#F87171]">{fmtPrice(snapshot.weeklyPivots.r1)}</strong></span>
                  <span>R2 <strong className="text-[#CBD5E1]">{fmtPrice(snapshot.weeklyPivots.r2)}</strong></span>
                  <span>R3 <strong className="text-[#CBD5E1]">{fmtPrice(snapshot.weeklyPivots.r3)}</strong></span>
                  {toggles.showPrevWeekExtremes && (
                    <>
                      <span className="text-[#60A5FA]">
                        PWH <strong>{fmtPrice(snapshot.weeklyPivots.pwh)}</strong>
                      </span>
                      <span className="text-[#60A5FA]">
                        PWL <strong>{fmtPrice(snapshot.weeklyPivots.pwl)}</strong>
                      </span>
                    </>
                  )}
                </div>
              )}

              {/* Next Week 3-Scenario Outlook Grid (Probability-Free) */}
              {toggles.showWeeklyOutlook && (
                <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
                  <ScenarioBox card={snapshot.scenarios.bullish} />
                  <ScenarioBox card={snapshot.scenarios.sideways} />
                  <ScenarioBox card={snapshot.scenarios.bearish} />
                </div>
              )}

              {/* Confirmed Breakouts / Retests Strip */}
              {toggles.showBreakoutRetest && snapshot.breakoutsAndRetests.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5 text-[9.5px]">
                  <span className="text-[#64748B] font-bold">Confirmed Events:</span>
                  {snapshot.breakoutsAndRetests.slice(0, 4).map((ev) => (
                    <span
                      key={ev.id}
                      className={`px-1.5 py-0.5 rounded border ${
                        ev.kind === 'BREAKOUT_UP' || ev.kind === 'RETEST_SUPPORT_HOLD'
                          ? 'bg-[#064E3B]/20 border-[#10B981]/35 text-[#10B981]'
                          : 'bg-[#7F1D1D]/20 border-[#F87171]/35 text-[#F87171]'
                      }`}
                    >
                      {ev.description}
                    </span>
                  ))}
                </div>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
};

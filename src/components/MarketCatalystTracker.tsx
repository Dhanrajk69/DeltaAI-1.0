import React, { useEffect, useMemo, useState, useCallback } from 'react';
import {
  CalendarClock,
  RefreshCw,
  ShieldAlert,
  Unlock,
  Landmark,
  Cpu,
  Mic,
  AlertTriangle,
  Clock,
  CheckCircle2,
  Filter,
} from 'lucide-react';
import { useGlobalTrading } from '../context/GlobalTradingContext';

export type CatalystCategory = 'MACRO' | 'UNLOCK' | 'PROTOCOL' | 'CONFERENCE';
export type CatalystImpact = 'HIGH' | 'MEDIUM' | 'LOW';

export interface MarketCatalystEvent {
  id: string;
  title: string;
  category: CatalystCategory;
  impact: CatalystImpact;
  timestampMs: number;
  pairs: string[];
  summary: string;
  source: string;
  unlockPctSupply?: number;
  unlockUsdValue?: number;
  speakerWindow?: string;
}

interface MacroBlackoutStatus {
  inBlackout: boolean;
  event: MarketCatalystEvent | null;
  minutesUntilEvent: number | null;
  reason: string | null;
}

interface MarketCatalystTrackerProps {
  onSelectSymbol?: (symbol: string) => void;
  compact?: boolean;
}

type FilterCategory = 'ALL' | CatalystCategory;

const CATEGORY_TABS: Array<{ id: FilterCategory; label: string }> = [
  { id: 'ALL', label: 'All' },
  { id: 'MACRO', label: 'Macro (FOMC/CPI)' },
  { id: 'UNLOCK', label: 'Token Unlocks' },
  { id: 'PROTOCOL', label: 'Protocol' },
  { id: 'CONFERENCE', label: 'Conferences' },
];

function formatIstTimestamp(tsMs: number): string {
  try {
    return new Intl.DateTimeFormat('en-IN', {
      timeZone: 'Asia/Kolkata',
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    }).format(new Date(tsMs)) + ' IST';
  } catch {
    return new Date(tsMs).toISOString();
  }
}

function formatCountdown(targetMs: number, nowMs: number): { label: string; isLive: boolean; isImminent2h: boolean } {
  const diffMs = targetMs - nowMs;
  if (diffMs <= 0 && diffMs >= -15 * 60 * 1000) {
    return { label: 'LIVE NOW', isLive: true, isImminent2h: true };
  }
  if (diffMs < -15 * 60 * 1000) {
    return { label: 'COMPLETED', isLive: false, isImminent2h: false };
  }

  const totalSec = Math.floor(diffMs / 1000);
  const days = Math.floor(totalSec / 86400);
  const hours = Math.floor((totalSec % 86400) / 3600);
  const minutes = Math.floor((totalSec % 3600) / 60);
  const seconds = totalSec % 60;

  const pad = (n: number) => String(n).padStart(2, '0');
  const isImminent2h = diffMs <= 2 * 60 * 60 * 1000;

  if (days > 0) {
    return {
      label: `T-${days}d ${pad(hours)}h ${pad(minutes)}m ${pad(seconds)}s`,
      isLive: false,
      isImminent2h,
    };
  }
  return {
    label: `T-${pad(hours)}h ${pad(minutes)}m ${pad(seconds)}s`,
    isLive: false,
    isImminent2h,
  };
}

function formatCompactUsd(val?: number): string {
  if (!val || !Number.isFinite(val)) return '';
  if (val >= 1e9) return `$${(val / 1e9).toFixed(2)}B`;
  if (val >= 1e6) return `$${(val / 1e6).toFixed(1)}M`;
  if (val >= 1e3) return `$${(val / 1e3).toFixed(0)}K`;
  return `$${val.toFixed(0)}`;
}

function getCategoryStyle(category: CatalystCategory): {
  badge: string;
  icon: React.ReactNode;
} {
  switch (category) {
    case 'MACRO':
      return {
        badge: 'bg-indigo-500/15 text-indigo-300 border-indigo-500/40',
        icon: <Landmark className="w-3 h-3" />,
      };
    case 'UNLOCK':
      return {
        badge: 'bg-amber-500/15 text-amber-300 border-amber-500/40',
        icon: <Unlock className="w-3 h-3" />,
      };
    case 'PROTOCOL':
      return {
        badge: 'bg-cyan-500/15 text-cyan-300 border-cyan-500/40',
        icon: <Cpu className="w-3 h-3" />,
      };
    case 'CONFERENCE':
      return {
        badge: 'bg-violet-500/15 text-violet-300 border-violet-500/40',
        icon: <Mic className="w-3 h-3" />,
      };
  }
}

function getImpactStyle(impact: CatalystImpact): { label: string; className: string } {
  switch (impact) {
    case 'HIGH':
      return {
        label: 'HIGH IMPACT',
        className: 'bg-rose-500/15 text-rose-400 border-rose-500/40',
      };
    case 'MEDIUM':
      return {
        label: 'MEDIUM',
        className: 'bg-amber-500/15 text-amber-300 border-amber-500/40',
      };
    default:
      return {
        label: 'LOW',
        className: 'bg-slate-500/10 text-slate-400 border-slate-500/30',
      };
  }
}

export const MarketCatalystTracker: React.FC<MarketCatalystTrackerProps> = ({
  onSelectSymbol,
  compact = false,
}) => {
  const { newsMacroBlackoutGuard, setNewsMacroBlackoutGuard } = useGlobalTrading();

  const [events, setEvents] = useState<MarketCatalystEvent[]>([]);
  const [activeBlackout, setActiveBlackout] = useState<MacroBlackoutStatus | null>(null);
  const [cachedAt, setCachedAt] = useState<number | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  const [activeCategory, setActiveCategory] = useState<FilterCategory>('ALL');
  const [highImpactOnly, setHighImpactOnly] = useState<boolean>(false);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  const fetchEvents = useCallback(async (force = false) => {
    try {
      if (force) setRefreshing(true);
      const res = await fetch(`/api/market/events${force ? '?refresh=1' : ''}`, {
        cache: 'no-store',
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (data?.success && Array.isArray(data.events)) {
        setEvents(data.events);
        setActiveBlackout(data.activeBlackout || null);
        setCachedAt(typeof data.cachedAt === 'number' ? data.cachedAt : Date.now());
        setError(null);
      }
    } catch (err: any) {
      setError(err?.message || 'Unable to load upcoming market events');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void fetchEvents(false);
    const poll = setInterval(() => void fetchEvents(false), 5 * 60 * 1000);
    return () => clearInterval(poll);
  }, [fetchEvents]);

  // 1-second live ticking countdown clock
  useEffect(() => {
    const ticker = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(ticker);
  }, []);

  const filteredEvents = useMemo(() => {
    return events.filter((ev) => {
      if (activeCategory !== 'ALL' && ev.category !== activeCategory) return false;
      if (highImpactOnly && ev.impact !== 'HIGH') return false;
      return true;
    });
  }, [events, activeCategory, highImpactOnly]);

  const displayedEvents = compact ? filteredEvents.slice(0, 8) : filteredEvents;

  const highImpactCount = useMemo(
    () => events.filter((e) => e.impact === 'HIGH').length,
    [events]
  );
  const imminentCount = useMemo(
    () =>
      events.filter(
        (e) =>
          e.impact === 'HIGH' &&
          e.timestampMs - nowMs <= 2 * 60 * 60 * 1000 &&
          e.timestampMs - nowMs >= -15 * 60 * 1000
      ).length,
    [events, nowMs]
  );

  return (
    <div className="panel-delta p-4 space-y-3.5">
      {/* Header Row */}
      <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-800/80">
        <div className="flex items-center gap-2.5">
          <div className="w-8 h-8 rounded-lg bg-rose-500/15 border border-rose-500/35 flex items-center justify-center shrink-0">
            <CalendarClock className="w-4 h-4 text-rose-400" />
          </div>
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h3 className="text-sm font-extrabold text-white tracking-tight">
                Upcoming Crypto Market Events
              </h3>
              <span className="px-2 py-0.5 rounded text-[10px] font-bold font-mono-numbers bg-rose-500/15 text-rose-400 border border-rose-500/40">
                {highImpactCount} HIGH IMPACT
              </span>
              {imminentCount > 0 && (
                <span className="px-2 py-0.5 rounded text-[10px] font-bold font-mono-numbers bg-rose-600 text-white animate-pulse">
                  {imminentCount} WITHIN 2H
                </span>
              )}
            </div>
            <p className="text-[11px] text-slate-400 mt-0.5">
              Live IST catalyst radar across Macro (FOMC/CPI/NFP), Token Unlocks, Protocol Upgrades &amp; Global Conferences
            </p>
          </div>
        </div>

        {/* Right Controls: Blackout Guard Quick Toggle + Refresh */}
        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            onClick={() => void setNewsMacroBlackoutGuard(!newsMacroBlackoutGuard)}
            title="When ON, pauses new Auto-Pilot entries 15m before/after HIGH IMPACT FOMC/CPI/MACRO events while keeping protective SL ratcheting and Auto-Hedge active."
            className={`px-2.5 py-1.5 rounded-lg border text-[11px] font-bold flex items-center gap-1.5 transition cursor-pointer ${
              newsMacroBlackoutGuard
                ? 'bg-amber-500/15 border-amber-500/50 text-amber-300'
                : 'bg-slate-900 border-slate-700/80 text-slate-400 hover:text-white'
            }`}
          >
            <ShieldAlert className="w-3.5 h-3.5" />
            <span>Macro Blackout Guard: {newsMacroBlackoutGuard ? 'ON' : 'OFF'}</span>
          </button>

          <button
            type="button"
            onClick={() => void fetchEvents(true)}
            disabled={refreshing}
            className="btn-delta-sm btn-secondary"
            title="Refresh server catalyst cache"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {/* Active Macro Blackout Alert Banner */}
      {activeBlackout?.inBlackout && (
        <div className="p-3 rounded-lg bg-rose-950/50 border border-rose-500/50 flex items-center justify-between gap-3 text-xs">
          <div className="flex items-center gap-2 text-rose-300 font-semibold">
            <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0 animate-pulse" />
            <span>{activeBlackout.reason}</span>
          </div>
          <span className="px-2 py-0.5 rounded font-mono-numbers text-[10px] font-extrabold bg-rose-500/20 border border-rose-400/50 text-rose-200 shrink-0">
            {newsMacroBlackoutGuard ? 'ENTRIES PAUSED (±15M)' : 'GUARD OFF'}
          </span>
        </div>
      )}

      {/* Filter Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          {CATEGORY_TABS.map((tab) => {
            const isActive = activeCategory === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveCategory(tab.id)}
                className={`px-2.5 py-1 rounded-md text-[11px] font-semibold border transition cursor-pointer ${
                  isActive
                    ? 'bg-cyan-500/15 border-cyan-500/50 text-cyan-200'
                    : 'bg-slate-900/80 border-slate-800 text-slate-400 hover:text-white hover:border-slate-700'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        <button
          type="button"
          onClick={() => setHighImpactOnly((prev) => !prev)}
          className={`px-2.5 py-1 rounded-md text-[11px] font-bold border flex items-center gap-1.5 transition cursor-pointer ${
            highImpactOnly
              ? 'bg-rose-500/20 border-rose-500/50 text-rose-300'
              : 'bg-slate-900/80 border-slate-800 text-slate-400 hover:text-white'
          }`}
        >
          <Filter className="w-3 h-3" />
          <span>High Impact Only</span>
        </button>
      </div>

      {/* Events List */}
      {loading ? (
        <div className="py-8 text-center text-xs text-slate-400 font-mono-numbers">
          Loading upcoming crypto &amp; macro catalysts...
        </div>
      ) : error ? (
        <div className="py-6 text-center text-xs text-rose-400 font-mono-numbers">
          {error}
        </div>
      ) : displayedEvents.length === 0 ? (
        <div className="py-8 text-center text-xs text-slate-500 font-mono-numbers">
          No catalysts match the selected filter criteria.
        </div>
      ) : (
        <div className="grid grid-cols-1 xl:grid-cols-2 gap-2.5">
          {displayedEvents.map((ev) => {
            const catStyle = getCategoryStyle(ev.category);
            const impStyle = getImpactStyle(ev.impact);
            const countdown = formatCountdown(ev.timestampMs, nowMs);

            return (
              <div
                key={ev.id}
                className={`p-3 rounded-lg border transition-colors flex flex-col justify-between gap-2.5 ${
                  countdown.isImminent2h && ev.impact === 'HIGH'
                    ? 'bg-rose-950/25 border-rose-500/50'
                    : 'bg-slate-950/75 border-slate-800/80 hover:border-slate-700'
                }`}
              >
                {/* Top Row: Category + Impact + Live Countdown */}
                <div className="flex items-start justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded border text-[10px] font-extrabold tracking-wide ${catStyle.badge}`}
                    >
                      {catStyle.icon}
                      <span>{ev.category}</span>
                    </span>
                    <span
                      className={`px-2 py-0.5 rounded border text-[10px] font-extrabold tracking-wide ${impStyle.className}`}
                    >
                      {impStyle.label}
                    </span>
                  </div>

                  <div
                    className={`inline-flex items-center gap-1 px-2 py-0.5 rounded border font-mono-numbers text-[11px] font-extrabold ${
                      countdown.isLive
                        ? 'bg-rose-600 text-white border-rose-400 animate-pulse'
                        : countdown.isImminent2h
                        ? 'bg-rose-500/20 text-rose-300 border-rose-500/50'
                        : 'bg-slate-900 text-cyan-300 border-slate-700/80'
                    }`}
                  >
                    <Clock className="w-3 h-3" />
                    <span>{countdown.label}</span>
                  </div>
                </div>

                {/* Title & Summary */}
                <div>
                  <h4 className="text-xs sm:text-[13px] font-bold text-white leading-snug">
                    {ev.title}
                  </h4>
                  <p className="text-[11px] text-slate-400 mt-1 leading-relaxed">
                    {ev.summary}
                  </p>
                </div>

                {/* Category-Specific Metadata (Unlock Size / Conference Window) */}
                {(ev.unlockPctSupply !== undefined || ev.unlockUsdValue !== undefined || ev.speakerWindow) && (
                  <div className="flex flex-wrap items-center gap-2 text-[10.5px] font-mono-numbers">
                    {ev.unlockPctSupply !== undefined && (
                      <span className="px-2 py-0.5 rounded bg-amber-500/10 border border-amber-500/30 text-amber-300 font-semibold">
                        Supply Unlock: {ev.unlockPctSupply.toFixed(2)}%
                      </span>
                    )}
                    {ev.unlockUsdValue !== undefined && (
                      <span className="px-2 py-0.5 rounded bg-amber-500/10 border border-amber-500/30 text-amber-200 font-semibold">
                        Est. Value: {formatCompactUsd(ev.unlockUsdValue)}
                      </span>
                    )}
                    {ev.speakerWindow && (
                      <span className="px-2 py-0.5 rounded bg-violet-500/10 border border-violet-500/30 text-violet-300 font-semibold">
                        {ev.speakerWindow}
                      </span>
                    )}
                  </div>
                )}

                {/* Bottom Row: IST Timestamp + Affected Pair Tags */}
                <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-800/70">
                  <div className="text-[10.5px] font-mono-numbers text-slate-300 flex items-center gap-1.5">
                    <span className="text-slate-500">IST:</span>
                    <span className="font-semibold text-slate-200">{formatIstTimestamp(ev.timestampMs)}</span>
                    <span className="text-slate-600">·</span>
                    <span className="text-slate-500">{ev.source}</span>
                  </div>

                  <div className="flex flex-wrap items-center gap-1">
                    {ev.pairs.map((pair) => (
                      <button
                        key={`${ev.id}-${pair}`}
                        type="button"
                        onClick={() => onSelectSymbol?.(pair)}
                        className="px-1.5 py-0.5 rounded bg-slate-900 hover:bg-slate-800 border border-slate-700/80 hover:border-cyan-500/50 text-[10px] font-mono-numbers font-bold text-slate-200 transition cursor-pointer"
                        title={`Switch active pair to ${pair}`}
                      >
                        {pair}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Footer Note */}
      <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-800/60 text-[10.5px] text-slate-500 font-mono-numbers">
        <div className="flex items-center gap-1.5">
          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
          <span>
            Server-cached every 15m · HIGH IMPACT catalysts within 2h automatically surface in LIVE PULSE
          </span>
        </div>
        {cachedAt && (
          <span>Last synced: {new Date(cachedAt).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata' })} IST</span>
        )}
      </div>
    </div>
  );
};

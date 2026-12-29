import React, { useState } from 'react';
import {
  Calendar,
  ExternalLink,
  RefreshCw,
  Bell,
  AlertTriangle,
  Newspaper,
  SlidersHorizontal,
} from 'lucide-react';
import type {
  CopilotCryptoEvent,
  CopilotEconomicEvent,
  CopilotEventNotificationPrefs,
  CopilotEventsIntelligencePayload,
  ExternalVerificationStatus,
} from '../types/copilotIntelligence';

interface CopilotEventsIntelligenceViewProps {
  eventsData: CopilotEventsIntelligencePayload | null;
  isLoading: boolean;
  error: string | null;
  activeUiMode: 'PAPER' | 'LIVE';
  onRefresh: (forceRefresh?: boolean) => void;
  onUpdatePreferences: (prefs: Partial<CopilotEventNotificationPrefs>) => Promise<void>;
}

function verificationTone(v: ExternalVerificationStatus): string {
  switch (v) {
    case 'CONFIRMED':
      return 'text-[#10B981]';
    case 'PROVIDER_FORECAST':
      return 'text-[#38BDF8]';
    case 'MARKET_INTERPRETATION':
    case 'AI_ANALYSIS':
      return 'text-[#F59E0B]';
    default:
      return 'text-[#94A3B8]';
  }
}

function importanceTone(imp: 'HIGH' | 'MEDIUM' | 'LOW'): string {
  switch (imp) {
    case 'HIGH':
      return 'text-[#F87171]';
    case 'MEDIUM':
      return 'text-[#F59E0B]';
    default:
      return 'text-[#94A3B8]';
  }
}

export const CopilotEventsIntelligenceView: React.FC<CopilotEventsIntelligenceViewProps> = ({
  eventsData,
  isLoading,
  error,
  activeUiMode,
  onRefresh,
  onUpdatePreferences,
}) => {
  const [subView, setSubView] = useState<'CALENDAR' | 'CRYPTO' | 'ALERTS'>('CALENDAR');
  const [showPrefs, setShowPrefs] = useState(false);

  const prefs = eventsData?.preferences;

  return (
    <div className="flex-1 overflow-y-auto px-3.5 py-3 space-y-3 scrollbar-thin">
      {/* Top Toolbar */}
      <div className="flex items-center justify-between gap-2 rounded-md border border-[#23324B] bg-[#141E30] px-3 py-2">
        <div className="min-w-0">
          <div className="text-[12px] font-display font-semibold text-[#E2E8F0] truncate">
            Macro Calendar &amp; Market Events
          </div>
          <div className="text-[10.5px] text-[#94A3B8] truncate">
            IST &amp; origin TZ · Verified sources only · Advisory only ({activeUiMode})
          </div>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => setShowPrefs((v) => !v)}
            title="Notification Preferences"
            className={`flex items-center gap-1 rounded-md border px-2 py-1.5 text-[11px] font-medium transition cursor-pointer whitespace-nowrap ${
              showPrefs
                ? 'border-[#38BDF8]/50 bg-[#1B283E] text-[#38BDF8]'
                : 'border-[#23324B] bg-[#0E1626] text-[#94A3B8] hover:text-[#E2E8F0]'
            }`}
          >
            <SlidersHorizontal className="w-3 h-3" />
            <span>Prefs</span>
          </button>
          <button
            type="button"
            onClick={() => onRefresh(true)}
            disabled={isLoading}
            className="flex items-center gap-1 rounded-md border border-[#23324B] bg-[#0E1626] hover:border-[#38BDF8]/50 px-2.5 py-1.5 text-[11px] font-medium text-[#E2E8F0] transition cursor-pointer disabled:opacity-50 whitespace-nowrap"
          >
            <RefreshCw className={`w-3 h-3 ${isLoading ? 'animate-spin text-[#38BDF8]' : 'text-[#94A3B8]'}`} />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {/* Collapsible Event Alert Preferences */}
      {showPrefs && prefs && (
        <div className="rounded-md border border-[#23324B] bg-[#0E1626] p-3 space-y-2 text-[11px]">
          <div className="flex items-center justify-between">
            <span className="font-semibold text-[#E2E8F0]">Event Alert Preferences</span>
            <span className="text-[10px] text-[#94A3B8]">Advisory alerts only</span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
            {(
              [
                ['upcomingEventsEnabled', 'Upcoming macro reminders'],
                ['highImpactWarningsEnabled', 'High-impact event warnings'],
                ['eventTimeRemindersEnabled', 'Event-time reminders'],
                ['positionExposureAlertsEnabled', 'Open position exposure alerts'],
                ['postEventVolatilityEnabled', 'Post-event volatility notes'],
              ] as Array<[keyof CopilotEventNotificationPrefs, string]>
            ).map(([key, label]) => (
              <label
                key={key}
                className="flex items-center justify-between gap-2 rounded border border-[#23324B] bg-[#141E30] px-2.5 py-1.5 cursor-pointer"
              >
                <span className="text-[#E2E8F0] truncate">{label}</span>
                <input
                  type="checkbox"
                  checked={Boolean(prefs[key])}
                  onChange={(e) => void onUpdatePreferences({ [key]: e.target.checked })}
                  className="accent-[#38BDF8] cursor-pointer"
                />
              </label>
            ))}
          </div>
          <div className="flex items-center justify-between gap-2 pt-1">
            <span className="text-[#94A3B8]">Reminder lead time before release</span>
            <div className="flex items-center gap-1">
              {[15, 30, 60, 120].map((mins) => (
                <button
                  key={mins}
                  type="button"
                  onClick={() => void onUpdatePreferences({ reminderLeadMinutes: mins })}
                  className={`px-2 py-1 rounded text-[10px] font-mono tabular-nums cursor-pointer ${
                    prefs.reminderLeadMinutes === mins
                      ? 'bg-[#1B283E] text-[#38BDF8] border border-[#38BDF8]/40'
                      : 'bg-[#141E30] text-[#94A3B8] border border-[#23324B]'
                  }`}
                >
                  {mins}m
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Sub-Navigation */}
      <div className="flex items-center gap-1 p-1 rounded-md bg-[#0A101D] border border-[#23324B]">
        <button
          type="button"
          onClick={() => setSubView('CALENDAR')}
          className={`flex-1 py-1.5 px-2 rounded text-[11px] font-medium transition cursor-pointer whitespace-nowrap ${
            subView === 'CALENDAR'
              ? 'bg-[#141E30] text-[#38BDF8] border border-[#23324B]'
              : 'text-[#94A3B8] hover:text-[#E2E8F0] border border-transparent'
          }`}
        >
          Economic ({eventsData?.economicCalendar.length ?? 0})
        </button>
        <button
          type="button"
          onClick={() => setSubView('CRYPTO')}
          className={`flex-1 py-1.5 px-2 rounded text-[11px] font-medium transition cursor-pointer whitespace-nowrap ${
            subView === 'CRYPTO'
              ? 'bg-[#141E30] text-[#38BDF8] border border-[#23324B]'
              : 'text-[#94A3B8] hover:text-[#E2E8F0] border border-transparent'
          }`}
        >
          Crypto &amp; News ({eventsData?.cryptoEvents.length ?? 0})
        </button>
        <button
          type="button"
          onClick={() => setSubView('ALERTS')}
          className={`flex-1 py-1.5 px-2 rounded text-[11px] font-medium transition cursor-pointer whitespace-nowrap ${
            subView === 'ALERTS'
              ? 'bg-[#141E30] text-[#38BDF8] border border-[#23324B]'
              : 'text-[#94A3B8] hover:text-[#E2E8F0] border border-transparent'
          }`}
        >
          Alerts ({eventsData?.alerts.length ?? 0})
        </button>
      </div>

      {/* Disagreements Banner */}
      {eventsData && eventsData.disagreements.length > 0 && (
        <div className="rounded-md border border-[#23324B] bg-[#141E30] p-2.5 space-y-1 text-[10.5px]">
          <div className="flex items-center gap-1.5 text-[#F59E0B] font-medium">
            <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
            <span>Source / Positioning Disagreements Reported</span>
          </div>
          {eventsData.disagreements.map((d, i) => (
            <div key={i} className="text-[#E2E8F0]">· {d}</div>
          ))}
        </div>
      )}

      {error && (
        <div className="rounded-md border border-[#23324B] bg-[#141E30] p-3 text-[11.5px] text-[#F87171]">
          {error}
        </div>
      )}

      {isLoading && !eventsData ? (
        <div className="space-y-2">
          <div className="h-24 rounded-md border border-[#23324B] bg-[#141E30] animate-pulse" />
          <div className="h-24 rounded-md border border-[#23324B] bg-[#141E30] animate-pulse" />
        </div>
      ) : subView === 'CALENDAR' ? (
        <div className="space-y-2.5">
          {eventsData?.economicCalendar.map((ev: CopilotEconomicEvent) => (
            <div
              key={ev.id}
              className="rounded-md border border-[#23324B] bg-[#141E30] p-3 space-y-1.5 text-[11px]"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="font-semibold text-[#E2E8F0]">{ev.title}</div>
                  <div className="text-[10px] text-[#94A3B8]">
                    {ev.countryOrRegion} · {ev.category} ·{' '}
                    <span className={verificationTone(ev.verificationStatus)}>{ev.verificationStatus}</span>
                  </div>
                </div>
                <span className={`font-mono text-[10.5px] font-semibold shrink-0 ${importanceTone(ev.importance)}`}>
                  {ev.importance}
                </span>
              </div>

              <div className="grid grid-cols-2 gap-2 pt-1 border-t border-[#23324B] text-[10.5px] font-mono tabular-nums">
                <div>
                  <span className="text-[#94A3B8] block font-sans">Scheduled (IST)</span>
                  <span className="text-[#38BDF8]">{ev.scheduledIst}</span>
                </div>
                <div>
                  <span className="text-[#94A3B8] block font-sans">Origin ({ev.originalTimezone})</span>
                  <span className="text-[#E2E8F0]">{ev.scheduledOriginalTz}</span>
                </div>
              </div>

              <div className="grid grid-cols-3 gap-2 text-[10.5px] font-mono tabular-nums pt-0.5">
                <div>
                  <span className="text-[#94A3B8] block font-sans">Forecast</span>
                  <span className="text-[#E2E8F0]">{ev.forecast ?? 'Unverified'}</span>
                </div>
                <div>
                  <span className="text-[#94A3B8] block font-sans">Previous</span>
                  <span className="text-[#E2E8F0]">{ev.previous ?? 'Unverified'}</span>
                </div>
                <div>
                  <span className="text-[#94A3B8] block font-sans">Actual</span>
                  <span className="text-[#10B981]">{ev.actual ?? 'Pending'}</span>
                </div>
              </div>

              {ev.exposedOpenPositions.length > 0 && (
                <div className="rounded border border-[#23324B] bg-[#0E1626] px-2 py-1.5 text-[10.5px] text-[#F87171]">
                  Position Exposure: {ev.exposedOpenPositions.map((p) => `${p.symbol} (${p.mode} ${p.side})`).join(', ')}
                </div>
              )}

              <div className="text-[10.5px] text-[#E2E8F0]">{ev.impactSummary}</div>
              <div className="text-[10px] text-[#94A3B8]">
                Affected: {ev.affectedInstruments.join(', ')} · Exposed Strategies: {ev.exposedStrategies.join(', ')}
              </div>
              <div className="text-[10px] text-[#94A3B8]">
                Monitor: {ev.whatToMonitor.join(' · ')}
              </div>

              <div className="flex items-center justify-between gap-2 pt-1 border-t border-[#23324B] text-[10px] text-[#94A3B8]">
                <span className="truncate">
                  Source: {ev.providerName}
                </span>
                {ev.sourceUrl && (
                  <a
                    href={ev.sourceUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex items-center gap-1 text-[#38BDF8] hover:underline shrink-0"
                  >
                    <span>Verify</span>
                    <ExternalLink className="w-2.5 h-2.5" />
                  </a>
                )}
              </div>
            </div>
          ))}
        </div>
      ) : subView === 'CRYPTO' ? (
        <div className="space-y-2.5">
          {eventsData?.cryptoEvents.map((ce: CopilotCryptoEvent) => (
            <div
              key={ce.id}
              className="rounded-md border border-[#23324B] bg-[#141E30] p-3 space-y-1.5 text-[11px]"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="font-semibold text-[#E2E8F0]">{ce.title}</div>
                  <div className="text-[10px] text-[#94A3B8]">
                    {ce.category} · {ce.sentiment} ·{' '}
                    <span className={verificationTone(ce.verificationStatus)}>{ce.verificationStatus}</span>
                  </div>
                </div>
                <span className={`font-mono text-[10.5px] font-semibold shrink-0 ${importanceTone(ce.importance)}`}>
                  {ce.importance}
                </span>
              </div>

              {ce.exposedOpenPositions.length > 0 && (
                <div className="rounded border border-[#23324B] bg-[#0E1626] px-2 py-1 text-[10.5px] text-[#F87171]">
                  Affects Open {activeUiMode} Position: {ce.exposedOpenPositions.map((p) => p.symbol).join(', ')}
                </div>
              )}

              <div className="text-[10.5px] text-[#E2E8F0]">{ce.impactAnalysis}</div>
              <div className="text-[10px] text-[#94A3B8]">{ce.uncertaintyNote}</div>

              <div className="flex items-center justify-between gap-2 pt-1 border-t border-[#23324B] text-[10px] text-[#94A3B8] font-mono tabular-nums">
                <span className="truncate font-sans">
                  {ce.sourceName} · {ce.scheduledIst || 'Undated'}
                </span>
                {ce.sourceUrl && (
                  <a
                    href={ce.sourceUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex items-center gap-1 text-[#38BDF8] hover:underline shrink-0 font-sans"
                  >
                    <span>Source</span>
                    <ExternalLink className="w-2.5 h-2.5" />
                  </a>
                )}
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="space-y-2.5">
          {!eventsData || eventsData.alerts.length === 0 ? (
            <div className="rounded-md border border-[#23324B] bg-[#141E30] p-4 text-center text-[11px] text-[#94A3B8]">
              No active event alerts match your current reminder lead time ({prefs?.reminderLeadMinutes ?? 30}m) or exposure filters.
            </div>
          ) : (
            eventsData.alerts.map((al) => (
              <div
                key={al.id}
                className="rounded-md border border-[#23324B] bg-[#141E30] p-3 space-y-1 text-[11px]"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-[#E2E8F0] flex items-center gap-1.5">
                    <Bell className="w-3.5 h-3.5 text-[#38BDF8] shrink-0" />
                    <span>{al.title}</span>
                  </span>
                  <span className={`font-mono text-[10.5px] font-semibold ${
                    al.severity === 'CRITICAL' || al.severity === 'HIGH' ? 'text-[#F87171]' : 'text-[#F59E0B]'
                  }`}>
                    {al.severity}
                  </span>
                </div>
                <div className="text-[10.5px] text-[#E2E8F0]">{al.message}</div>
                <div className="text-[10px] font-mono text-[#94A3B8] tabular-nums">{al.istTime}</div>
              </div>
            ))
          )}
        </div>
      )}

      {/* Provider Reliability Ledger */}
      {eventsData && (
        <div className="rounded-md border border-[#23324B] bg-[#0E1626] p-2.5 space-y-1 text-[10px]">
          <div className="text-[#94A3B8] font-medium flex items-center gap-1.5">
            <Newspaper className="w-3 h-3 text-[#38BDF8]" />
            <span>External Provider Reliability</span>
          </div>
          {eventsData.providersStatus.map((p, idx) => (
            <div key={idx} className="flex items-center justify-between gap-2">
              <span className="text-[#E2E8F0] truncate">{p.provider}</span>
              <span className={`font-mono shrink-0 ${
                p.status === 'AVAILABLE'
                  ? 'text-[#10B981]'
                  : p.status === 'DEGRADED'
                  ? 'text-[#F59E0B]'
                  : 'text-[#F87171]'
              }`}>
                {p.status}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { BellRing, BellOff, Volume2, VolumeX, Award, Play, ChevronDown } from 'lucide-react';
import { PortalPopover } from './PortalPopover';
import { useSoundEffects } from '../hooks/useSoundEffects';

export interface GradeAAlertPrefs {
  soundEnabled: boolean;
  toastEnabled: boolean;
  minGrade: 'A' | 'A_PLUS';
}

export const GRADE_A_ALERT_PREFS_STORAGE_KEY = 'delta_grade_a_alert_prefs_v1';
const GRADE_A_ALERT_PREFS_EVENT = 'delta-grade-a-alert-prefs-changed';

export const DEFAULT_GRADE_A_ALERT_PREFS: GradeAAlertPrefs = {
  soundEnabled: true,
  toastEnabled: true,
  minGrade: 'A',
};

export function readGradeAAlertPrefs(): GradeAAlertPrefs {
  if (typeof window === 'undefined') return DEFAULT_GRADE_A_ALERT_PREFS;
  try {
    const raw = window.localStorage.getItem(GRADE_A_ALERT_PREFS_STORAGE_KEY);
    if (!raw) return DEFAULT_GRADE_A_ALERT_PREFS;
    const parsed = JSON.parse(raw);
    return {
      soundEnabled: typeof parsed?.soundEnabled === 'boolean' ? parsed.soundEnabled : true,
      toastEnabled: typeof parsed?.toastEnabled === 'boolean' ? parsed.toastEnabled : true,
      minGrade: parsed?.minGrade === 'A_PLUS' ? 'A_PLUS' : 'A',
    };
  } catch {
    return DEFAULT_GRADE_A_ALERT_PREFS;
  }
}

export function saveGradeAAlertPrefs(next: GradeAAlertPrefs): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(GRADE_A_ALERT_PREFS_STORAGE_KEY, JSON.stringify(next));
    window.dispatchEvent(new CustomEvent(GRADE_A_ALERT_PREFS_EVENT, { detail: next }));
  } catch {
    // Ignore storage quota errors
  }
}

export function useGradeAAlertPrefs() {
  const [prefs, setPrefs] = useState<GradeAAlertPrefs>(() => readGradeAAlertPrefs());

  useEffect(() => {
    const handleSync = (evt: Event) => {
      const custom = evt as CustomEvent<GradeAAlertPrefs>;
      if (custom?.detail && typeof custom.detail.soundEnabled === 'boolean') {
        setPrefs(custom.detail);
      } else {
        setPrefs(readGradeAAlertPrefs());
      }
    };
    window.addEventListener(GRADE_A_ALERT_PREFS_EVENT, handleSync);
    return () => window.removeEventListener(GRADE_A_ALERT_PREFS_EVENT, handleSync);
  }, []);

  const updatePrefs = useCallback((updater: (prev: GradeAAlertPrefs) => GradeAAlertPrefs) => {
    setPrefs((prev) => {
      const next = updater(prev);
      saveGradeAAlertPrefs(next);
      return next;
    });
  }, []);

  return { prefs, updatePrefs };
}

export interface GradeAAlertMenuProps {
  onTestAlert?: (prefs: GradeAAlertPrefs) => void;
  compact?: boolean;
  align?: 'left' | 'right';
}

export const GradeAAlertMenu: React.FC<GradeAAlertMenuProps> = React.memo(
  ({ onTestAlert, compact = false, align = 'right' }) => {
    const { prefs, updatePrefs } = useGradeAAlertPrefs();
    const { previewGradeASignalAlert } = useSoundEffects();
    const [isOpen, setIsOpen] = useState(false);
    const triggerRef = useRef<HTMLButtonElement>(null);

    const anyEnabled = prefs.soundEnabled || prefs.toastEnabled;

    const statusTag =
      prefs.soundEnabled && prefs.toastEnabled
        ? 'ON'
        : prefs.soundEnabled
        ? 'SND'
        : prefs.toastEnabled
        ? 'TST'
        : 'OFF';

    return (
      <div className="relative inline-flex shrink-0">
        <button
          ref={triggerRef}
          type="button"
          onClick={() => setIsOpen((prev) => !prev)}
          aria-expanded={isOpen}
          aria-haspopup="dialog"
          aria-label={`Grade A signal alert settings (${statusTag})`}
          title={`Configure Grade A AI signal sound & toast alerts (distinct from trade fills) · Currently ${statusTag}`}
          className={`inline-flex items-center gap-1.5 rounded-md border font-semibold font-mono transition cursor-pointer whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F59E0B]/60 ${
            compact ? 'px-2 py-1 text-[10.5px]' : 'h-7 px-2.5 text-[10px]'
          } ${
            anyEnabled
              ? 'bg-[#0E1626] border-[#23324B] text-[#F59E0B] hover:bg-[#1B283E]'
              : 'bg-[#141E30] border-[#23324B] text-[#94A3B8] hover:text-[#E2E8F0] hover:border-[#38BDF8]/40'
          }`}
        >
          {anyEnabled ? (
            <BellRing className="w-3.5 h-3.5 text-[#F59E0B] shrink-0" aria-hidden="true" />
          ) : (
            <BellOff className="w-3.5 h-3.5 text-[#64748B] shrink-0" aria-hidden="true" />
          )}
          <span>Grade A Alert</span>
          <span
            className={`px-1 py-0.2 rounded text-[9px] font-bold tracking-wider ${
              anyEnabled
                ? 'bg-[#1B283E] text-[#F59E0B] border border-[#23324B]'
                : 'bg-[#1B283E] text-[#94A3B8] border border-[#23324B]'
            }`}
          >
            {statusTag}
          </span>
          <ChevronDown
            className={`w-3 h-3 text-[#94A3B8] transition-transform duration-150 ${
              isOpen ? 'rotate-180 text-[#F59E0B]' : ''
            }`}
            aria-hidden="true"
          />
        </button>

        <PortalPopover
          isOpen={isOpen}
          onClose={() => setIsOpen(false)}
          triggerRef={triggerRef}
          align={align}
          role="dialog"
          ariaLabel="Grade A Signal Alert Preferences"
          className="w-[288px] rounded-lg bg-[#0E1626] border border-[#23324B] p-3 text-left shadow-none"
        >
              {/* Header */}
              <div className="flex items-start justify-between gap-2 pb-2 mb-2.5 border-b border-[#23324B]">
                <div>
                  <div className="flex items-center gap-1.5 text-[10.5px] font-bold uppercase tracking-wider text-[#F59E0B]">
                    <Award className="w-3.5 h-3.5 text-[#F59E0B] shrink-0" aria-hidden="true" />
                    <span>Grade A Signal Alerts</span>
                  </div>
                  <p className="text-[10px] text-[#94A3B8] mt-0.5 leading-snug">
                    Distinct crystal chime &amp; gold crest toast, separate from standard trade fills.
                  </p>
                </div>
              </div>

              {/* Channel Toggles */}
              <div className="space-y-2 mb-3">
                {/* Sound Chime Toggle */}
                <div className="flex items-center justify-between gap-2 px-2.5 py-2 rounded-md bg-[#141E30] border border-[#23324B]">
                  <div className="flex items-center gap-2 min-w-0">
                    {prefs.soundEnabled ? (
                      <Volume2 className="w-3.5 h-3.5 text-[#F59E0B] shrink-0" aria-hidden="true" />
                    ) : (
                      <VolumeX className="w-3.5 h-3.5 text-[#64748B] shrink-0" aria-hidden="true" />
                    )}
                    <div className="min-w-0">
                      <div className="text-[11px] font-semibold text-[#E2E8F0] leading-tight">
                        Crystal Chime Sound
                      </div>
                      <div className="text-[9.5px] text-[#94A3B8] truncate">
                        3-note ascending chime (F#5–B5–E6)
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={prefs.soundEnabled}
                    aria-label="Toggle Grade A signal sound chime"
                    onClick={() =>
                      updatePrefs((prev) => ({ ...prev, soundEnabled: !prev.soundEnabled }))
                    }
                    className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F59E0B]/60 ${
                      prefs.soundEnabled
                        ? 'bg-[#0E1626] border-[#23324B]'
                        : 'bg-[#060B14] border-[#23324B]'
                    }`}
                  >
                    <span
                      className={`inline-block h-3.5 w-3.5 rounded-full transition-transform ${
                        prefs.soundEnabled
                          ? 'translate-x-4 bg-[#F59E0B]'
                          : 'translate-x-0.5 bg-[#64748B]'
                      }`}
                    />
                  </button>
                </div>

                {/* Toast Notification Toggle */}
                <div className="flex items-center justify-between gap-2 px-2.5 py-2 rounded-md bg-[#141E30] border border-[#23324B]">
                  <div className="flex items-center gap-2 min-w-0">
                    <Award
                      className={`w-3.5 h-3.5 shrink-0 ${
                        prefs.toastEnabled ? 'text-[#F59E0B]' : 'text-[#64748B]'
                      }`}
                      aria-hidden="true"
                    />
                    <div className="min-w-0">
                      <div className="text-[11px] font-semibold text-[#E2E8F0] leading-tight">
                        Gold Toast Banner
                      </div>
                      <div className="text-[9.5px] text-[#94A3B8] truncate">
                        High-contrast amber signal card
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={prefs.toastEnabled}
                    aria-label="Toggle Grade A signal toast notification"
                    onClick={() =>
                      updatePrefs((prev) => ({ ...prev, toastEnabled: !prev.toastEnabled }))
                    }
                    className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F59E0B]/60 ${
                      prefs.toastEnabled
                        ? 'bg-[#0E1626] border-[#23324B]'
                        : 'bg-[#060B14] border-[#23324B]'
                    }`}
                  >
                    <span
                      className={`inline-block h-3.5 w-3.5 rounded-full transition-transform ${
                        prefs.toastEnabled
                          ? 'translate-x-4 bg-[#F59E0B]'
                          : 'translate-x-0.5 bg-[#64748B]'
                      }`}
                    />
                  </button>
                </div>
              </div>

              {/* Minimum Grade Selector */}
              <div className="mb-3">
                <div className="text-[9.5px] font-bold uppercase tracking-wider text-[#94A3B8] mb-1.5">
                  Trigger Threshold
                </div>
                <div className="grid grid-cols-2 gap-1 p-1 rounded-md bg-[#060B14] border border-[#23324B] font-mono text-[10px]">
                  <button
                    type="button"
                    onClick={() => updatePrefs((prev) => ({ ...prev, minGrade: 'A' }))}
                    className={`py-1 px-2 rounded border font-semibold transition cursor-pointer ${
                      prefs.minGrade === 'A'
                        ? 'bg-[#0E1626] border-[#23324B] text-[#F59E0B]'
                        : 'border-transparent text-[#94A3B8] hover:text-[#E2E8F0]'
                    }`}
                  >
                    A &amp; A+ (≥78%)
                  </button>
                  <button
                    type="button"
                    onClick={() => updatePrefs((prev) => ({ ...prev, minGrade: 'A_PLUS' }))}
                    className={`py-1 px-2 rounded border font-semibold transition cursor-pointer ${
                      prefs.minGrade === 'A_PLUS'
                        ? 'bg-[#0E1626] border-[#23324B] text-[#F59E0B]'
                        : 'border-transparent text-[#94A3B8] hover:text-[#E2E8F0]'
                    }`}
                  >
                    A+ Only (≥88%)
                  </button>
                </div>
              </div>

              {/* Preview / Test Action */}
              <div className="flex items-center justify-between gap-2 pt-2 border-t border-[#23324B]">
                <span className="text-[9.5px] text-[#94A3B8] font-mono">
                  {anyEnabled ? 'Armed for new AI signals' : 'All Grade A alerts paused'}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    if (onTestAlert) {
                      onTestAlert(prefs);
                    } else if (prefs.soundEnabled) {
                      previewGradeASignalAlert();
                    }
                  }}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-[#1B283E] hover:bg-[#23324B] border border-[#23324B] text-[#F59E0B] text-[10px] font-semibold font-mono transition cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F59E0B]/60"
                >
                  <Play className="w-2.5 h-2.5 fill-current" aria-hidden="true" />
                  <span>Test Alert</span>
                </button>
              </div>
        </PortalPopover>
      </div>
    );
  }
);

GradeAAlertMenu.displayName = 'GradeAAlertMenu';

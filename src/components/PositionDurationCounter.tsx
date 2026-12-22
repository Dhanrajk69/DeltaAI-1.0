import React, { useEffect, useState } from 'react';
import { Clock } from 'lucide-react';

/**
 * Matches the live signal age formatting used in the Trading Intelligence header:
 * - < 1 hour:  "4m 09s" / "0m 42s"
 * - >= 1 hour: "1h 12m 05s"
 * - >= 24 hrs: "1d 4h 12m"
 */
export function formatPositionDuration(
  openedAt: number | undefined,
  now: number
): { label: string; toneClass: string; openedClock: string | null } {
  if (!openedAt || !Number.isFinite(openedAt) || openedAt <= 0) {
    return { label: '—', toneClass: 'text-[#64748B]', openedClock: null };
  }

  const elapsedSec = Math.max(0, Math.floor((now - openedAt) / 1000));
  const toneClass =
    elapsedSec < 300
      ? 'text-[#10B981]'
      : elapsedSec < 900
      ? 'text-[#F59E0B]'
      : 'text-[#38BDF8]';

  const openedClock = new Date(openedAt).toLocaleTimeString('en-GB', {
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });

  if (elapsedSec >= 86400) {
    const days = Math.floor(elapsedSec / 86400);
    const hrs = Math.floor((elapsedSec % 86400) / 3600);
    const mins = Math.floor((elapsedSec % 3600) / 60);
    return { label: `${days}d ${hrs}h ${String(mins).padStart(2, '0')}m`, toneClass, openedClock };
  }

  const hrs = Math.floor(elapsedSec / 3600);
  const mins = Math.floor((elapsedSec % 3600) / 60);
  const secs = elapsedSec % 60;

  if (hrs > 0) {
    return {
      label: `${hrs}h ${mins}m ${String(secs).padStart(2, '0')}s`,
      toneClass,
      openedClock,
    };
  }

  return {
    label: `${mins}m ${String(secs).padStart(2, '0')}s`,
    toneClass,
    openedClock,
  };
}

export interface PositionDurationCounterProps {
  openedAt?: number;
  compact?: boolean;
  showOpenedTime?: boolean;
}

export const PositionDurationCounter: React.FC<PositionDurationCounterProps> = React.memo(
  ({ openedAt, compact = false, showOpenedTime = false }) => {
    const [now, setNow] = useState<number>(() => Date.now());

    useEffect(() => {
      if (!openedAt || !Number.isFinite(openedAt) || openedAt <= 0) return;
      setNow(Date.now());
      const timerId = window.setInterval(() => {
        setNow(Date.now());
      }, 1000);
      return () => window.clearInterval(timerId);
    }, [openedAt]);

    const { label, toneClass, openedClock } = formatPositionDuration(openedAt, now);

    return (
      <div
        className={`inline-flex flex-col ${compact ? 'items-start' : 'items-end'} font-mono tabular-nums`}
        title={openedClock ? `Position opened at ${openedClock}` : 'Open timestamp unavailable'}
      >
        <span
          className={`inline-flex items-center gap-1 whitespace-nowrap font-semibold ${
            compact ? 'text-[10.5px]' : 'text-xs'
          } ${toneClass}`}
        >
          <Clock className="w-3 h-3 shrink-0 opacity-85" aria-hidden="true" />
          <span>{label}</span>
        </span>
        {showOpenedTime && openedClock && (
          <span className="text-[10px] text-[#94A3B8] whitespace-nowrap">
            {openedClock}
          </span>
        )}
      </div>
    );
  }
);

PositionDurationCounter.displayName = 'PositionDurationCounter';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  HardDrive,
  Trash2,
  RefreshCw,
  AlertTriangle,
  CheckCircle2,
  ShieldCheck,
  X,
} from 'lucide-react';

interface DirectoryStorageEntry {
  path: string;
  label: string;
  sizeKB: number;
  sizeMB: number;
  sizeGB: number;
}

interface AutoClearStatus {
  enabled: boolean;
  thresholdPct: number;
  cooldownMinutes: number;
  lastTriggeredAt: string | null;
  lastFreedMB: number | null;
  lastUsedPctBefore: number | null;
  lastUsedPctAfter: number | null;
  totalRuns: number;
  triggeredNow?: boolean;
}

interface SystemStorageSnapshot {
  ok: true;
  totalGB: number;
  usedGB: number;
  availGB: number;
  usedPct: number;
  mount: string;
  device?: string;
  directories?: {
    varLog: DirectoryStorageEntry;
    npmCache: DirectoryStorageEntry;
    userCache: DirectoryStorageEntry;
    tmp: DirectoryStorageEntry;
  };
  autoClear?: AutoClearStatus;
  updatedAt?: string;
}

interface CloudVmStorageCardProps {
  onSendNotification?: (
    title: string,
    message: string,
    type: 'INFO' | 'TRADE' | 'RISK' | 'AI'
  ) => void;
  className?: string;
}

function formatDirSize(entry?: DirectoryStorageEntry): string {
  if (!entry) return '—';
  if (entry.sizeMB >= 1024) {
    return `${entry.sizeGB.toFixed(2)} GB`;
  }
  return `${entry.sizeMB.toFixed(1)} MB`;
}

function formatShortTime(iso?: string | null): string {
  if (!iso) return '';
  try {
    const dt = new Date(iso);
    if (Number.isNaN(dt.getTime())) return '';
    return dt.toLocaleTimeString('en-IN', {
      timeZone: 'Asia/Kolkata',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }) + ' IST';
  } catch {
    return '';
  }
}

export const CloudVmStorageCard: React.FC<CloudVmStorageCardProps> = ({
  onSendNotification,
  className = '',
}) => {
  const [storage, setStorage] = useState<SystemStorageSnapshot | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [isRefreshing, setIsRefreshing] = useState<boolean>(false);
  const [isClearing, setIsClearing] = useState<boolean>(false);
  const [isTogglingAutoClear, setIsTogglingAutoClear] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [toast, setToast] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastAnnouncedAutoClearRef = useRef<string | null>(null);

  const showToast = useCallback((kind: 'success' | 'error', text: string) => {
    setToast({ kind, text });
    if (toastTimerRef.current) {
      clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = setTimeout(() => {
      setToast(null);
      toastTimerRef.current = null;
    }, 6000);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) {
        clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  const announceAutoClearIfTriggered = useCallback(
    (snap: SystemStorageSnapshot) => {
      const ac = snap.autoClear;
      if (!ac?.triggeredNow) return;
      const runKey = ac.lastTriggeredAt || snap.updatedAt || String(Date.now());
      if (lastAnnouncedAutoClearRef.current === runKey) return;
      lastAnnouncedAutoClearRef.current = runKey;

      const freedVal = Number(ac.lastFreedMB ?? 0);
      const freedStr = Number.isInteger(freedVal) ? String(freedVal) : freedVal.toFixed(1);
      const summary = `Auto-cleared at >=${ac.thresholdPct}% · Freed ${freedStr} MB · ${snap.availGB.toFixed(2)} GB Free`;
      showToast('success', summary);
      onSendNotification?.('Cloud VM Auto-Clear Triggered', summary, 'INFO');
    },
    [onSendNotification, showToast]
  );

  const fetchStorage = useCallback(
    async (manual = false) => {
      if (manual) setIsRefreshing(true);
      try {
        const res = await fetch('/api/system/storage', {
          method: 'GET',
          headers: { Accept: 'application/json' },
        });
        const data = await res.json().catch(() => null);
        if (!res.ok || !data?.ok) {
          throw new Error(data?.error || 'Failed to read Cloud VM storage');
        }
        const snap = data as SystemStorageSnapshot;
        setStorage(snap);
        setErrorMessage(null);
        announceAutoClearIfTriggered(snap);
      } catch (err: any) {
        setErrorMessage(err?.message || 'Unable to load VM storage metrics');
      } finally {
        setIsLoading(false);
        if (manual) setIsRefreshing(false);
      }
    },
    [announceAutoClearIfTriggered]
  );

  useEffect(() => {
    void fetchStorage(false);
    const interval = setInterval(() => {
      if (typeof document === 'undefined' || !document.hidden) {
        void fetchStorage(false);
      }
    }, 60000);
    return () => clearInterval(interval);
  }, [fetchStorage]);

  const handleToggleAutoClear = useCallback(async () => {
    if (isTogglingAutoClear) return;
    const nextEnabled = !(storage?.autoClear?.enabled ?? true);
    setIsTogglingAutoClear(true);
    try {
      const res = await fetch('/api/system/storage/auto-clear', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'x-admin-email': 'dhanrajk69@gmail.com',
        },
        body: JSON.stringify({ enabled: nextEnabled }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.ok) {
        throw new Error(data?.error || 'Unable to update auto-clear setting');
      }
      if (data.storage) {
        const snap = data.storage as SystemStorageSnapshot;
        setStorage(snap);
        announceAutoClearIfTriggered(snap);
      }
      showToast(
        'success',
        nextEnabled
          ? 'Auto-clear enabled at >= 85% disk usage'
          : 'Auto-clear paused (manual clear remains available)'
      );
    } catch (err: any) {
      showToast('error', err?.message || 'Unable to update auto-clear setting');
    } finally {
      setIsTogglingAutoClear(false);
    }
  }, [announceAutoClearIfTriggered, isTogglingAutoClear, showToast, storage?.autoClear?.enabled]);

  const handleClearTemp = useCallback(async () => {
    if (isClearing) return;
    setIsClearing(true);
    setErrorMessage(null);
    try {
      const res = await fetch('/api/system/clear-temp', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'x-admin-email': 'dhanrajk69@gmail.com',
        },
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.ok) {
        throw new Error(data?.error || 'Cleanup request failed');
      }
      if (data.storage) {
        setStorage(data.storage as SystemStorageSnapshot);
      } else {
        await fetchStorage(false);
      }
      const freedVal = Number(data.freedMB ?? 0);
      const freedStr = Number.isInteger(freedVal) ? String(freedVal) : freedVal.toFixed(1);
      const freeGbVal = Number(data.storage?.availGB ?? storage?.availGB ?? 0);
      const summary = `Freed ${freedStr} MB · ${freeGbVal.toFixed(2)} GB Free`;
      showToast('success', summary);
      onSendNotification?.('Cloud VM Storage Cleaned', summary, 'INFO');
    } catch (err: any) {
      const msg = err?.message || 'Unable to clear temp & logs';
      setErrorMessage(msg);
      showToast('error', msg);
    } finally {
      setIsClearing(false);
    }
  }, [isClearing, fetchStorage, onSendNotification, showToast, storage?.availGB]);

  const usedPct = storage ? Math.max(0, Math.min(100, storage.usedPct)) : 0;
  const isCritical = usedPct >= 85;
  const isWarning = usedPct >= 70 && usedPct < 85;
  const autoClearEnabled = storage?.autoClear?.enabled ?? true;
  const autoClearThreshold = storage?.autoClear?.thresholdPct ?? 85;

  const barColorClass = isCritical
    ? 'bg-[#F87171]'
    : isWarning
    ? 'bg-[#F59E0B]'
    : 'bg-[#10B981]';

  const statusTextClass = isCritical
    ? 'text-[#F87171]'
    : isWarning
    ? 'text-[#F59E0B]'
    : 'text-[#10B981]';

  const borderAccentClass = isCritical
    ? 'border-[#23324B]'
    : isWarning
    ? 'border-[#23324B]'
    : 'border-[#23324B]';

  const dirs = storage?.directories;
  const lastAutoClearTime = formatShortTime(storage?.autoClear?.lastTriggeredAt);

  return (
    <div
      className={`panel-delta px-3.5 sm:px-4 py-3 min-w-0 max-w-full overflow-hidden border ${borderAccentClass} ${className}`}
    >
      {/* Header Row */}
      <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-[#23324B] min-w-0">
        <div className="flex items-center gap-2.5 min-w-0 max-w-full">
          <div
            className={`w-7 h-7 rounded-md border flex items-center justify-center shrink-0 ${
              isCritical
                ? 'bg-[#0E1626] border-[#23324B] text-[#F87171]'
                : isWarning
                ? 'bg-[#0E1626] border-[#23324B] text-[#F59E0B]'
                : 'bg-[#0E1626] border-[#23324B] text-[#10B981]'
            }`}
          >
            <HardDrive className="w-3.5 h-3.5" />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2 min-w-0">
              <h2 className="panel-delta-title !whitespace-normal whitespace-normal overflow-visible text-clip break-words leading-snug text-[#E2E8F0]">
                Cloud VM Storage (/dev/root)
              </h2>
              {isCritical && (
                <span className="inline-flex items-center gap-1 text-[10.5px] font-mono font-bold text-[#F87171] whitespace-nowrap">
                  <AlertTriangle className="w-3 h-3 shrink-0" />
                  <span>LOW DISK WARNING</span>
                </span>
              )}
            </div>
            <div className="text-[11px] text-[#94A3B8] font-mono tabular-nums flex flex-wrap items-center gap-1.5">
              <span>Mount {storage?.mount || '/'}</span>
              <span aria-hidden="true">·</span>
              <span className={statusTextClass}>
                {isLoading ? 'Measuring...' : isCritical ? 'Critical usage' : isWarning ? 'Elevated usage' : 'Healthy'}
              </span>
              {lastAutoClearTime && storage?.autoClear?.lastFreedMB != null && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="text-[#94A3B8]">
                    Auto-cleared {storage.autoClear.lastFreedMB} MB at {lastAutoClearTime}
                  </span>
                </>
              )}
            </div>
          </div>
        </div>

        {/* Actions */}
        <div className="flex flex-wrap items-center gap-2 min-w-0 max-w-full w-full sm:w-auto">
          <button
            type="button"
            onClick={() => void handleToggleAutoClear()}
            disabled={isTogglingAutoClear || isLoading}
            aria-pressed={autoClearEnabled}
            title={`Automatically clean temp files and logs when root disk reaches ${autoClearThreshold}%`}
            className={`btn-delta-sm flex-1 sm:flex-none justify-center font-mono text-[10.5px] font-semibold whitespace-nowrap min-w-0 inline-flex items-center gap-1.5 transition-colors ${
              autoClearEnabled
                ? 'bg-[#0E1626] border border-[#23324B] text-[#10B981] hover:bg-[#1B283E]'
                : 'btn-secondary text-[#94A3B8] hover:text-[#E2E8F0]'
            }`}
          >
            <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
            <span>Auto-Clear {autoClearThreshold}%: {autoClearEnabled ? 'ON' : 'OFF'}</span>
          </button>

          <button
            type="button"
            onClick={() => void fetchStorage(true)}
            disabled={isRefreshing || isClearing}
            aria-label="Refresh VM storage metrics"
            title="Refresh VM storage metrics"
            className="btn-delta-sm btn-secondary px-2 whitespace-nowrap shrink-0"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 text-[#E2E8F0] ${isRefreshing ? 'animate-spin' : ''}`}
            />
          </button>

          <button
            type="button"
            onClick={() => void handleClearTemp()}
            disabled={isClearing || isLoading}
            className={`btn-delta-sm w-full sm:w-auto justify-center font-mono text-[11px] font-semibold whitespace-nowrap inline-flex items-center gap-1.5 transition-colors ${
              isCritical
                ? 'btn-danger'
                : 'btn-primary'
            } ${isClearing ? 'opacity-80 cursor-wait' : ''}`}
          >
            {isClearing ? (
              <RefreshCw className="w-3.5 h-3.5 animate-spin shrink-0" />
            ) : (
              <Trash2 className="w-3.5 h-3.5 shrink-0" />
            )}
            <span>{isClearing ? 'Clearing...' : 'Clear Temp & Logs'}</span>
          </button>
        </div>
      </div>

      {/* Confirmation / Error Toast */}
      {toast && (
        <div
          role="status"
          aria-live="polite"
          className={`mt-2.5 px-3 py-2 rounded-md border flex items-center justify-between gap-2 text-xs font-mono tabular-nums ${
            toast.kind === 'success'
              ? 'bg-[#0E1626] border-[#23324B] text-[#10B981]'
              : 'bg-[#0E1626] border-[#23324B] text-[#F87171]'
          }`}
        >
          <div className="flex items-center gap-2 min-w-0">
            {toast.kind === 'success' ? (
              <CheckCircle2 className="w-3.5 h-3.5 text-[#10B981] shrink-0" />
            ) : (
              <AlertTriangle className="w-3.5 h-3.5 text-[#F87171] shrink-0" />
            )}
            <span className="truncate">{toast.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setToast(null)}
            aria-label="Dismiss storage notice"
            className="text-[#94A3B8] hover:text-[#E2E8F0] shrink-0"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Body: Usage Bar + Key Figures + Directory Breakdown */}
      {isLoading ? (
        <div className="pt-3 space-y-2.5">
          <div className="flex items-center justify-between">
            <div className="h-4 w-44 rounded bg-[#1B283E]" />
            <div className="h-4 w-28 rounded bg-[#1B283E]" />
          </div>
          <div className="h-2 w-full rounded-full bg-[#1B283E]" />
          <div className="h-3.5 w-64 rounded bg-[#1B283E]" />
        </div>
      ) : errorMessage && !storage ? (
        <div className="pt-3 flex flex-wrap items-center justify-between gap-2 text-xs font-mono text-[#F87171]">
          <span className="flex items-center gap-1.5">
            <AlertTriangle className="w-3.5 h-3.5 text-[#F87171] shrink-0" />
            <span>{errorMessage}</span>
          </span>
          <button
            type="button"
            onClick={() => void fetchStorage(true)}
            className="btn-delta-sm btn-secondary text-[11px] whitespace-nowrap"
          >
            Retry
          </button>
        </div>
      ) : storage ? (
        <div className="pt-3 space-y-2.5">
          {/* Primary Used / Total & Free GB Row */}
          <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 font-mono tabular-nums">
            <div className="flex flex-wrap items-baseline gap-2">
              <span className="text-sm sm:text-base font-bold text-[#E2E8F0]">
                {storage.usedGB.toFixed(2)} GB
                <span className="text-[#94A3B8] font-normal"> / {storage.totalGB.toFixed(2)} GB</span>
              </span>
              <span className={`text-xs font-bold ${statusTextClass}`}>
                {usedPct}% used
              </span>
            </div>

            <div className="text-xs text-[#E2E8F0]">
              <strong className="text-[#E2E8F0]">{storage.availGB.toFixed(2)} GB</strong> Free
            </div>
          </div>

          {/* Color-Coded Progress Bar with 85% Auto-Clear Marker */}
          <div
            className="relative w-full h-2 bg-[#060B14] border border-[#23324B] rounded-full overflow-hidden"
            role="progressbar"
            aria-valuenow={usedPct}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-label="Cloud VM root disk utilization"
          >
            <div
              className={`h-full rounded-full transition-all duration-300 ${barColorClass}`}
              style={{ width: `${usedPct}%` }}
            />
            {autoClearEnabled && (
              <div
                className="absolute top-0 bottom-0 w-px bg-[#FECACA]"
                style={{ left: `${autoClearThreshold}%` }}
                title={`Auto-clear trigger at ${autoClearThreshold}%`}
              />
            )}
          </div>

          {/* Clean Unboxed Directory Footprints Metadata Line */}
          {dirs && (
            <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 pt-0.5 text-[11px] font-mono tabular-nums text-[#94A3B8]">
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                <span>
                  /var/log <strong className="text-[#E2E8F0]">{formatDirSize(dirs.varLog)}</strong>
                </span>
                <span aria-hidden="true" className="text-[#64748B]">·</span>
                <span>
                  ~/.npm <strong className="text-[#E2E8F0]">{formatDirSize(dirs.npmCache)}</strong>
                </span>
                <span aria-hidden="true" className="text-[#64748B]">·</span>
                <span>
                  ~/.cache <strong className="text-[#E2E8F0]">{formatDirSize(dirs.userCache)}</strong>
                </span>
                <span aria-hidden="true" className="text-[#64748B]">·</span>
                <span>
                  /tmp <strong className="text-[#E2E8F0]">{formatDirSize(dirs.tmp)}</strong>
                </span>
              </div>

              <span className="text-[10.5px] text-[#64748B]">
                Preserves .env &amp; ~/.deltaai-data
              </span>
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
};

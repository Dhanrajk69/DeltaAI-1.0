import React, { useEffect, useState, useCallback, useRef } from 'react';
import {
  KeyRound,
  Activity,
  ExternalLink,
  RefreshCw,
  ShieldCheck,
  AlertTriangle,
  Gauge,
  Coins,
  Cloud,
  Sparkles,
} from 'lucide-react';

export interface AiStatusTelemetry {
  success?: boolean;
  status: 'active' | 'fallback_local_matrix';
  keyConfigured: boolean;
  maskedKeyPrefix: string;
  projectId: string;
  modelName: string;
  configuredModels: string[];
  tierMode: 'pay_as_you_go' | 'free_quota' | 'fallback_local_matrix';
  tierLabel: string;
  quotaHealth: 'healthy' | 'exhausted_429' | 'no_key';
  quotaDiagnosis: string;
  isRateLimitedNow: boolean;
  cooldownRemainingSec: number;
  dayKey: string;
  totalCallsToday: number;
  successfulCalls: number;
  failedCalls: number;
  quota429Errors: number;
  successRatePct: number;
  avgLatencyMs: number;
  lastLatencyMs: number | null;
  lastCallTimestamp: string | null;
  lastCallAtMs: number | null;
  lastSource: string | null;
  lastErrorCode: string | null;
  lastErrorMessage: string | null;
  tokenUsage: {
    promptTokensToday: number;
    outputTokensToday: number;
    totalTokensToday: number;
  };
  estimatedCost: {
    usd: number;
    inr: number;
    fxRateInr: number;
  };
  links: {
    aiStudioQuota: string;
    cloudBilling: string;
  };
  updatedAt: string;
}

interface AiApiTelemetryCardProps {
  isScanning?: boolean;
  className?: string;
}

function formatIstClock(iso?: string | null): string {
  if (!iso) return 'No calls yet';
  try {
    const dt = new Date(iso);
    if (Number.isNaN(dt.getTime())) return '—';
    return dt.toLocaleTimeString('en-IN', {
      timeZone: 'Asia/Kolkata',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }) + ' IST';
  } catch {
    return '—';
  }
}

export const AiApiTelemetryCard: React.FC<AiApiTelemetryCardProps> = ({
  isScanning = false,
  className = '',
}) => {
  const [telemetry, setTelemetry] = useState<AiStatusTelemetry | null>(null);
  const [isRefreshing, setIsRefreshing] = useState<boolean>(false);
  const prevScanningRef = useRef<boolean>(isScanning);

  const fetchStatus = useCallback(async (manual = false) => {
    if (manual) setIsRefreshing(true);
    try {
      const res = await fetch('/api/ai/status', {
        method: 'GET',
        headers: { Accept: 'application/json' },
      });
      if (res.ok) {
        const data: AiStatusTelemetry = await res.json();
        setTelemetry(data);
      }
    } catch {
      // Keep last known snapshot on transient network error
    } finally {
      if (manual) setIsRefreshing(false);
    }
  }, []);

  // Poll /api/ai/status on mount and every 15s while tab is visible
  useEffect(() => {
    fetchStatus(false);
    const interval = setInterval(() => {
      if (typeof document === 'undefined' || !document.hidden) {
        fetchStatus(false);
      }
    }, 15000);
    return () => clearInterval(interval);
  }, [fetchStatus]);

  // Immediately refresh telemetry right after an AI Command scan finishes
  useEffect(() => {
    if (prevScanningRef.current && !isScanning) {
      fetchStatus(false);
    }
    prevScanningRef.current = isScanning;
  }, [isScanning, fetchStatus]);

  const isActive = telemetry?.status === 'active';
  const isExhausted429 = telemetry?.quotaHealth === 'exhausted_429' || (telemetry?.quota429Errors ?? 0) > 0;
  const projectId = telemetry?.projectId || 'deltaai69';
  const aiStudioQuotaUrl = telemetry?.links?.aiStudioQuota || 'https://aistudio.google.com/app/apikey';
  const cloudBillingUrl =
    telemetry?.links?.cloudBilling || `https://console.cloud.google.com/billing?project=${encodeURIComponent(projectId)}`;

  const totalCalls = telemetry?.totalCallsToday ?? 0;
  const successRate = telemetry?.successRatePct ?? (isActive ? 100 : 0);
  const avgLatency = telemetry?.avgLatencyMs ?? 0;
  const quota429Count = telemetry?.quota429Errors ?? 0;
  const costUsd = telemetry?.estimatedCost?.usd ?? 0;
  const costInr = telemetry?.estimatedCost?.inr ?? 0;
  const totalTokens = telemetry?.tokenUsage?.totalTokensToday ?? 0;

  return (
    <div
      className={`panel-delta px-3 sm:px-4 py-2.5 min-w-0 max-w-full border ${
        isExhausted429
          ? 'border-amber-500/50 bg-gradient-to-r from-[#0b101d] via-[#13111c] to-[#0b101d]'
          : isActive
          ? 'border-cyan-500/30 bg-gradient-to-r from-[#090f1d] via-[#0d1424] to-[#090f1d]'
          : 'border-slate-700/80 bg-[#0b101b]'
      } ${className}`}
    >
      {/* Top Row: Title + Status Badges + Quick Links */}
      <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-800/80">
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <div
            className={`w-7 h-7 rounded-lg border flex items-center justify-center shrink-0 ${
              isExhausted429
                ? 'bg-amber-500/10 border-amber-500/40 text-amber-400'
                : isActive
                ? 'bg-cyan-500/10 border-cyan-500/35 text-cyan-400'
                : 'bg-slate-800/80 border-slate-700 text-slate-400'
            }`}
          >
            <KeyRound className="w-3.5 h-3.5" />
          </div>

          <div className="flex flex-wrap items-center gap-1.5 min-w-0">
            <span className="text-xs font-bold uppercase tracking-wider text-white">
              AI Command API Key Activity &amp; Quota Telemetry
            </span>

            <span
              className={`badge-delta font-mono text-[10px] ${
                isActive ? 'badge-delta-live' : 'badge-delta-paper'
              }`}
            >
              <span
                className={`w-1.5 h-1.5 rounded-full ${
                  isActive ? 'bg-emerald-400 animate-pulse' : 'bg-amber-400'
                }`}
              />
              <span>
                {isActive
                  ? `ACTIVE · ${telemetry?.maskedKeyPrefix || 'AIza...'}`
                  : 'FALLBACK LOCAL MATRIX'}
              </span>
            </span>

            <span className="badge-delta badge-delta-standby font-mono text-[10px]">
              <Sparkles className="w-3 h-3 text-cyan-400" />
              <span>{telemetry?.modelName || 'gemini-4-hydrogen'}</span>
            </span>
          </div>
        </div>

        {/* Direct Quick Links + Refresh */}
        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
          <a
            href={aiStudioQuotaUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="btn-delta-sm btn-secondary text-[10px] font-mono inline-flex items-center gap-1 hover:border-cyan-500/60 hover:text-cyan-300"
            title="Open Google AI Studio API Key & Quota Dashboard"
          >
            <span>AI Studio Quota</span>
            <ExternalLink className="w-3 h-3" />
          </a>

          <a
            href={cloudBillingUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="btn-delta-sm btn-secondary text-[10px] font-mono inline-flex items-center gap-1 hover:border-emerald-500/60 hover:text-emerald-300"
            title={`Open Google Cloud Billing for project ${projectId}`}
          >
            <Cloud className="w-3 h-3 text-cyan-400" />
            <span>Cloud Billing ({projectId})</span>
            <ExternalLink className="w-3 h-3" />
          </a>

          <button
            type="button"
            onClick={() => fetchStatus(true)}
            disabled={isRefreshing}
            className="btn-delta-sm btn-secondary px-2"
            title="Refresh AI API telemetry"
            aria-label="Refresh AI API telemetry"
          >
            <RefreshCw className={`w-3 h-3 text-slate-300 ${isRefreshing ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* Compact Telemetry Metrics Grid */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2 pt-2 font-mono-numbers">
        {/* 1. Linked Project */}
        <div className="px-2.5 py-1.5 rounded-lg bg-slate-950/80 border border-slate-800/80 min-w-0">
          <div className="text-[9.5px] uppercase tracking-wider text-slate-400 flex items-center gap-1">
            <Cloud className="w-3 h-3 text-cyan-400 shrink-0" />
            <span className="truncate">Linked Project</span>
          </div>
          <div className="text-xs font-bold text-cyan-300 mt-0.5 truncate">{projectId}</div>
        </div>

        {/* 2. Tier Mode */}
        <div
          className={`px-2.5 py-1.5 rounded-lg bg-slate-950/80 border min-w-0 ${
            isExhausted429
              ? 'border-amber-500/50'
              : isActive
              ? 'border-emerald-500/30'
              : 'border-slate-800/80'
          }`}
        >
          <div className="text-[9.5px] uppercase tracking-wider text-slate-400 flex items-center gap-1">
            {isExhausted429 ? (
              <AlertTriangle className="w-3 h-3 text-amber-400 shrink-0" />
            ) : (
              <ShieldCheck className="w-3 h-3 text-emerald-400 shrink-0" />
            )}
            <span className="truncate">Tier Mode</span>
          </div>
          <div
            className={`text-xs font-bold mt-0.5 truncate ${
              isExhausted429 ? 'text-amber-300' : isActive ? 'text-emerald-400' : 'text-slate-300'
            }`}
          >
            {telemetry?.tierLabel || (isActive ? 'Pay-as-you-go' : 'Fallback Matrix')}
          </div>
        </div>

        {/* 3. Calls Today */}
        <div className="px-2.5 py-1.5 rounded-lg bg-slate-950/80 border border-slate-800/80 min-w-0">
          <div className="text-[9.5px] uppercase tracking-wider text-slate-400 flex items-center gap-1">
            <Activity className="w-3 h-3 text-indigo-400 shrink-0" />
            <span className="truncate">Calls Today</span>
          </div>
          <div className="text-xs font-bold text-white mt-0.5 flex items-baseline gap-1.5">
            <span>{totalCalls}</span>
            <span className={`text-[10px] font-semibold ${quota429Count > 0 ? 'text-rose-400' : 'text-slate-400'}`}>
              ({quota429Count} 429s)
            </span>
          </div>
        </div>

        {/* 4. Success Rate % */}
        <div className="px-2.5 py-1.5 rounded-lg bg-slate-950/80 border border-slate-800/80 min-w-0">
          <div className="text-[9.5px] uppercase tracking-wider text-slate-400 truncate">
            Success Rate
          </div>
          <div
            className={`text-xs font-bold mt-0.5 ${
              totalCalls === 0
                ? 'text-slate-300'
                : successRate >= 90
                ? 'text-emerald-400'
                : successRate >= 60
                ? 'text-amber-400'
                : 'text-rose-400'
            }`}
          >
            {totalCalls > 0 ? `${successRate.toFixed(1)}%` : isActive ? '100.0%' : '—'}
          </div>
        </div>

        {/* 5. Avg Latency (ms) */}
        <div className="px-2.5 py-1.5 rounded-lg bg-slate-950/80 border border-slate-800/80 min-w-0">
          <div className="text-[9.5px] uppercase tracking-wider text-slate-400 flex items-center gap-1">
            <Gauge className="w-3 h-3 text-cyan-400 shrink-0" />
            <span className="truncate">Avg Latency</span>
          </div>
          <div className="text-xs font-bold text-white mt-0.5">
            {avgLatency > 0 ? `${avgLatency.toLocaleString()} ms` : '—'}
          </div>
        </div>

        {/* 6. Est. Token Cost (INR / USD) */}
        <div
          className="px-2.5 py-1.5 rounded-lg bg-slate-950/80 border border-slate-800/80 min-w-0"
          title={`${totalTokens.toLocaleString()} tokens today (FX: 1 USD = ₹${telemetry?.estimatedCost?.fxRateInr ?? 85})`}
        >
          <div className="text-[9.5px] uppercase tracking-wider text-slate-400 flex items-center gap-1">
            <Coins className="w-3 h-3 text-amber-400 shrink-0" />
            <span className="truncate">Est. Token Cost</span>
          </div>
          <div className="text-xs font-bold text-emerald-300 mt-0.5 truncate">
            ₹{costInr.toFixed(2)}{' '}
            <span className="text-[10px] text-slate-400 font-normal">(${costUsd.toFixed(4)})</span>
          </div>
        </div>
      </div>

      {/* Bottom Compact Quota Diagnosis & Last Call Timestamp */}
      <div className="mt-2 pt-1.5 border-t border-slate-800/60 flex flex-wrap items-center justify-between gap-2 text-[10.5px] font-mono">
        <div
          className={`flex items-center gap-1.5 min-w-0 ${
            isExhausted429 ? 'text-amber-300' : isActive ? 'text-slate-300' : 'text-amber-200/90'
          }`}
        >
          {isExhausted429 ? (
            <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0" />
          ) : (
            <ShieldCheck className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
          )}
          <span className="truncate">
            {telemetry?.quotaDiagnosis || 'Connecting to /api/ai/status telemetry feed...'}
          </span>
        </div>

        <div className="flex items-center gap-3 text-[10px] text-slate-400 shrink-0">
          <span>
            Tokens: <strong className="text-slate-200">{totalTokens.toLocaleString()}</strong>
          </span>
          <span>
            Last Call: <strong className="text-slate-200">{formatIstClock(telemetry?.lastCallTimestamp)}</strong>
          </span>
        </div>
      </div>
    </div>
  );
};

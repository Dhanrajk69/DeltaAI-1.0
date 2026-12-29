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
import { authFetch } from '../services/firebaseClient';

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
      const res = await authFetch('/api/ai/status', {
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
      className={`panel-delta px-3 sm:px-4 py-2.5 min-w-0 max-w-full overflow-hidden border bg-[#141E30] ${
        isExhausted429
          ? 'border-[#23324B]'
          : isActive
          ? 'border-[#38BDF8]/40'
          : 'border-[#23324B]'
      } ${className}`}
    >
      {/* Top Row: Title + Status Badges + Quick Links */}
      <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-[#23324B] min-w-0">
        <div className="flex flex-wrap items-center gap-2 min-w-0 max-w-full">
          <div
            className={`w-7 h-7 rounded-md border flex items-center justify-center shrink-0 ${
              isExhausted429
                ? 'bg-[#0E1626] border-[#23324B] text-[#F59E0B]'
                : isActive
                ? 'bg-[#1B283E] border-[#38BDF8]/50 text-[#38BDF8]'
                : 'bg-[#0E1626] border-[#23324B] text-[#94A3B8]'
            }`}
          >
            <KeyRound className="w-3.5 h-3.5" />
          </div>

          <div className="flex flex-wrap items-center gap-1.5 min-w-0 max-w-full flex-1">
            <span className="font-display text-xs font-bold uppercase tracking-wider text-[#E2E8F0] break-words leading-snug">
              AI Command API Key Activity &amp; Quota Telemetry
            </span>

            <span
              className={`badge-delta font-mono text-[10px] flex-wrap !whitespace-normal whitespace-normal break-words shrink min-w-0 max-w-full ${
                isActive ? 'badge-delta-live' : 'badge-delta-paper'
              }`}
            >
              <span
                className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                  isActive ? 'bg-[#10B981]' : 'bg-[#F59E0B]'
                }`}
              />
              <span className="min-w-0 break-words whitespace-normal">
                {isActive
                  ? `ACTIVE · ${telemetry?.maskedKeyPrefix || 'AIza...'}`
                  : 'FALLBACK LOCAL MATRIX'}
              </span>
            </span>

            <span className="badge-delta badge-delta-standby font-mono text-[10px] flex-wrap !whitespace-normal whitespace-normal break-words shrink min-w-0 max-w-full">
              <Sparkles className="w-3 h-3 text-[#38BDF8] shrink-0" />
              <span className="min-w-0 break-words whitespace-normal">{telemetry?.modelName || 'gemini-2.5-flash'}</span>
            </span>
          </div>
        </div>

        {/* Direct Quick Links + Refresh */}
        <div className="flex flex-wrap items-center gap-1.5 min-w-0 max-w-full w-full sm:w-auto">
          <a
            href={aiStudioQuotaUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="btn-delta-sm btn-secondary min-h-7 h-auto py-1 text-[10px] font-mono inline-flex flex-wrap items-center gap-1 !whitespace-normal whitespace-normal break-words leading-snug max-w-full min-w-0 hover:border-[#38BDF8]/60 hover:text-[#38BDF8]"
            title="Open Google AI Studio API Key & Quota Dashboard"
          >
            <span className="break-words whitespace-normal">AI Studio Quota</span>
            <ExternalLink className="w-3 h-3 shrink-0" />
          </a>

          <a
            href={cloudBillingUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="btn-delta-sm btn-secondary min-h-7 h-auto py-1 text-[10px] font-mono inline-flex flex-wrap items-center gap-1 !whitespace-normal whitespace-normal break-words leading-snug max-w-full min-w-0 hover:border-[#10B981]/30 hover:text-[#10B981]"
            title={`Open Google Cloud Billing for project ${projectId}`}
          >
            <Cloud className="w-3 h-3 text-[#38BDF8] shrink-0" />
            <span className="break-words whitespace-normal">Cloud Billing ({projectId})</span>
            <ExternalLink className="w-3 h-3 shrink-0" />
          </a>

          <button
            type="button"
            onClick={() => fetchStatus(true)}
            disabled={isRefreshing}
            className="btn-delta-sm btn-secondary px-2 shrink-0"
            title="Refresh AI API telemetry"
            aria-label="Refresh AI API telemetry"
          >
            <RefreshCw className={`w-3 h-3 text-[#94A3B8] ${isRefreshing ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* Compact Telemetry Metrics Grid */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2 pt-2 font-mono-numbers">
        {/* 1. Linked Project */}
        <div className="px-2.5 py-1.5 rounded-md bg-[#060B14] border border-[#23324B] min-w-0">
          <div className="text-[9.5px] uppercase tracking-wider text-[#94A3B8] flex items-center gap-1">
            <Cloud className="w-3 h-3 text-[#38BDF8] shrink-0" />
            <span className="truncate">Linked Project</span>
          </div>
          <div className="text-xs font-bold text-[#38BDF8] mt-0.5 truncate">{projectId}</div>
        </div>

        {/* 2. Tier Mode */}
        <div
          className={`px-2.5 py-1.5 rounded-md bg-[#060B14] border min-w-0 ${
            isExhausted429
              ? 'border-[#23324B]'
              : isActive
              ? 'border-[#23324B]'
              : 'border-[#23324B]'
          }`}
        >
          <div className="text-[9.5px] uppercase tracking-wider text-[#94A3B8] flex items-center gap-1">
            {isExhausted429 ? (
              <AlertTriangle className="w-3 h-3 text-[#F59E0B] shrink-0" />
            ) : (
              <ShieldCheck className="w-3 h-3 text-[#10B981] shrink-0" />
            )}
            <span className="truncate">Tier Mode</span>
          </div>
          <div
            className={`text-xs font-bold mt-0.5 truncate ${
              isExhausted429 ? 'text-[#F59E0B]' : isActive ? 'text-[#10B981]' : 'text-[#94A3B8]'
            }`}
          >
            {telemetry?.tierLabel || (isActive ? 'Pay-as-you-go' : 'Fallback Matrix')}
          </div>
        </div>

        {/* 3. Calls Today */}
        <div className="px-2.5 py-1.5 rounded-md bg-[#060B14] border border-[#23324B] min-w-0">
          <div className="text-[9.5px] uppercase tracking-wider text-[#94A3B8] flex items-center gap-1">
            <Activity className="w-3 h-3 text-[#38BDF8] shrink-0" />
            <span className="truncate">Calls Today</span>
          </div>
          <div className="text-xs font-bold text-[#E2E8F0] mt-0.5 flex items-baseline gap-1.5">
            <span>{totalCalls}</span>
            <span className={`text-[10px] font-semibold ${quota429Count > 0 ? 'text-[#F87171]' : 'text-[#94A3B8]'}`}>
              ({quota429Count} 429s)
            </span>
          </div>
        </div>

        {/* 4. Success Rate % */}
        <div className="px-2.5 py-1.5 rounded-md bg-[#060B14] border border-[#23324B] min-w-0">
          <div className="text-[9.5px] uppercase tracking-wider text-[#94A3B8] truncate">
            Success Rate
          </div>
          <div
            className={`text-xs font-bold mt-0.5 ${
              totalCalls === 0
                ? 'text-[#E2E8F0]'
                : successRate >= 90
                ? 'text-[#10B981]'
                : successRate >= 60
                ? 'text-[#F59E0B]'
                : 'text-[#F87171]'
            }`}
          >
            {totalCalls > 0 ? `${successRate.toFixed(1)}%` : isActive ? '100.0%' : '—'}
          </div>
        </div>

        {/* 5. Avg Latency (ms) */}
        <div className="px-2.5 py-1.5 rounded-md bg-[#060B14] border border-[#23324B] min-w-0">
          <div className="text-[9.5px] uppercase tracking-wider text-[#94A3B8] flex items-center gap-1">
            <Gauge className="w-3 h-3 text-[#38BDF8] shrink-0" />
            <span className="truncate">Avg Latency</span>
          </div>
          <div className="text-xs font-bold text-[#E2E8F0] mt-0.5">
            {avgLatency > 0 ? `${avgLatency.toLocaleString()} ms` : '—'}
          </div>
        </div>

        {/* 6. Est. Token Cost (INR / USD) */}
        <div
          className="px-2.5 py-1.5 rounded-md bg-[#060B14] border border-[#23324B] min-w-0"
          title={`${totalTokens.toLocaleString()} tokens today (FX: 1 USD = ₹${telemetry?.estimatedCost?.fxRateInr ?? 85})`}
        >
          <div className="text-[9.5px] uppercase tracking-wider text-[#94A3B8] flex items-center gap-1">
            <Coins className="w-3 h-3 text-[#F59E0B] shrink-0" />
            <span className="truncate">Est. Token Cost</span>
          </div>
          <div className="text-xs font-bold text-[#10B981] mt-0.5 truncate">
            ₹{costInr.toFixed(2)}{' '}
            <span className="text-[10px] text-[#94A3B8] font-normal">(${costUsd.toFixed(4)})</span>
          </div>
        </div>
      </div>

      {/* Bottom Compact Quota Diagnosis & Last Call Timestamp */}
      <div className="mt-2 pt-1.5 border-t border-[#23324B] flex flex-wrap items-center justify-between gap-2 text-[10.5px] font-mono">
        <div
          className={`flex items-center gap-1.5 min-w-0 ${
            isExhausted429 ? 'text-[#F59E0B]' : isActive ? 'text-[#E2E8F0]' : 'text-[#F59E0B]'
          }`}
        >
          {isExhausted429 ? (
            <AlertTriangle className="w-3.5 h-3.5 text-[#F59E0B] shrink-0" />
          ) : (
            <ShieldCheck className="w-3.5 h-3.5 text-[#10B981] shrink-0" />
          )}
          <span className="truncate">
            {telemetry?.quotaDiagnosis || 'Connecting to /api/ai/status telemetry feed...'}
          </span>
        </div>

        <div className="flex items-center gap-3 text-[10px] text-[#94A3B8] shrink-0">
          <span>
            Tokens: <strong className="text-[#E2E8F0]">{totalTokens.toLocaleString()}</strong>
          </span>
          <span>
            Last Call: <strong className="text-[#E2E8F0]">{formatIstClock(telemetry?.lastCallTimestamp)}</strong>
          </span>
        </div>
      </div>
    </div>
  );
};

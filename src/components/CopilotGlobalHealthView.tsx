import React, { useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Clock,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  ChevronDown,
  ChevronUp,
} from 'lucide-react';
import type {
  CopilotHealthIssue,
  GlobalApplicationHealthSnapshot,
  HealthIssueStatus,
  ModeIsolatedHealthSummary,
  SubsystemCheckStatus,
} from '../types/copilotHealth';

interface CopilotGlobalHealthViewProps {
  health: GlobalApplicationHealthSnapshot | null;
  isLoading: boolean;
  error: string | null;
  activeUiMode: 'PAPER' | 'LIVE';
  onRefresh: () => void;
  onUpdateIssueStatus: (issueId: string, status: HealthIssueStatus) => Promise<void>;
}

function statusColorText(status: SubsystemCheckStatus | 'PASS' | 'WARNING' | 'FAIL' | 'UNKNOWN'): string {
  switch (status) {
    case 'HEALTHY':
    case 'PASS':
      return 'text-[#10B981]';
    case 'WARNING':
      return 'text-[#F59E0B]';
    case 'DEGRADED':
    case 'OFFLINE':
    case 'FAIL':
      return 'text-[#F87171]';
    default:
      return 'text-[#94A3B8]';
  }
}

function severityColorText(sev: CopilotHealthIssue['severity']): string {
  switch (sev) {
    case 'CRITICAL':
    case 'HIGH':
      return 'text-[#F87171]';
    case 'MEDIUM':
    case 'LOW':
      return 'text-[#F59E0B]';
    default:
      return 'text-[#94A3B8]';
  }
}

function formatAge(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return 'Not observed';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const sec = Math.round(ms / 1000);
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  const rem = sec % 60;
  return `${min}m ${rem}s`;
}

function formatClock(ms: number | null | undefined): string {
  if (!ms || !Number.isFinite(ms)) return '—';
  return new Date(ms).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function ModeHealthCard({
  summary,
  isCurrentUiMode,
}: {
  summary: ModeIsolatedHealthSummary;
  isCurrentUiMode: boolean;
}) {
  return (
    <div className="rounded-md border border-[#23324B] bg-[#141E30] p-3 space-y-2">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <span className="text-[12px] font-display font-semibold text-[#E2E8F0]">
            {summary.mode} Runtime
          </span>
          {isCurrentUiMode && (
            <span className="text-[10px] font-mono text-[#38BDF8]">· Active UI</span>
          )}
        </div>
        <span className={`font-mono text-[11px] font-semibold tabular-nums ${statusColorText(summary.overallStatus)}`}>
          {summary.overallStatus}
        </span>
      </div>

      <div className="grid grid-cols-2 gap-x-3 gap-y-1.5 text-[11px] border-t border-[#23324B] pt-2">
        <div className="flex items-center justify-between gap-1">
          <span className="text-[#94A3B8]">Worker Loop</span>
          <span className={`font-mono tabular-nums ${summary.worker.isStale ? 'text-[#F87171]' : 'text-[#E2E8F0]'}`}>
            {summary.worker.engineStatus}
          </span>
        </div>
        <div className="flex items-center justify-between gap-1">
          <span className="text-[#94A3B8]">Heartbeat Age</span>
          <span className={`font-mono tabular-nums ${summary.worker.isStale ? 'text-[#F87171]' : 'text-[#E2E8F0]'}`}>
            {formatAge(summary.worker.heartbeatAgeMs)} / {Math.round(summary.worker.maxPermittedHeartbeatAgeMs / 1000)}s
          </span>
        </div>
        <div className="flex items-center justify-between gap-1">
          <span className="text-[#94A3B8]">Open Positions</span>
          <span className="font-mono tabular-nums text-[#E2E8F0]">{summary.positions.openCount}</span>
        </div>
        <div className="flex items-center justify-between gap-1">
          <span className="text-[#94A3B8]">Stop-Loss Sync</span>
          <span className={`font-mono tabular-nums ${summary.positions.protectiveStopsVerified ? 'text-[#10B981]' : 'text-[#F87171]'}`}>
            {summary.positions.protectiveStopsVerified
              ? 'VERIFIED'
              : `${summary.positions.missingStopCount} MISSING`}
          </span>
        </div>
        <div className="flex items-center justify-between gap-1">
          <span className="text-[#94A3B8]">Reconciliation</span>
          <span className={`font-mono tabular-nums ${summary.positions.newEntriesPaused ? 'text-[#F87171]' : 'text-[#E2E8F0]'}`}>
            {summary.positions.reconciliationStatus}
          </span>
        </div>
        <div className="flex items-center justify-between gap-1">
          <span className="text-[#94A3B8]">Isolation Check</span>
          <span className={`font-mono tabular-nums ${summary.records.crossContaminationCount > 0 ? 'text-[#F87171]' : 'text-[#10B981]'}`}>
            {summary.records.crossContaminationCount === 0
              ? 'CLEAN'
              : `${summary.records.crossContaminationCount} CONTAM`}
          </span>
        </div>
        <div className="flex items-center justify-between gap-1">
          <span className="text-[#94A3B8]">History / Audit</span>
          <span className="font-mono tabular-nums text-[#E2E8F0]">
            {summary.records.tradeHistoryCount} / {summary.records.auditLogCount}
          </span>
        </div>
        <div className="flex items-center justify-between gap-1">
          <span className="text-[#94A3B8]">Mode Issues</span>
          <span className={`font-mono tabular-nums ${summary.openIssueCount > 0 ? 'text-[#F59E0B]' : 'text-[#E2E8F0]'}`}>
            {summary.openIssueCount} open
          </span>
        </div>
      </div>

      {summary.dailyGuard && (
        <div className="flex items-center justify-between gap-2 text-[11px] border-t border-[#23324B] pt-1.5 text-[#94A3B8]">
          <span>Paper Daily Guard</span>
          <span className={`font-mono tabular-nums ${summary.dailyGuard.blocked ? 'text-[#F59E0B]' : 'text-[#E2E8F0]'}`}>
            {summary.dailyGuard.tradesToday ?? 0}/{summary.dailyGuard.maxTradesPerDay ?? 3} T · {summary.dailyGuard.dailyLosses ?? 0} L
          </span>
        </div>
      )}

      {summary.worker.lastError && (
        <div className="text-[10.5px] font-mono text-[#F87171] border-t border-[#23324B] pt-1.5 break-words">
          Last worker error: {summary.worker.lastError}
        </div>
      )}
    </div>
  );
}

export const CopilotGlobalHealthView: React.FC<CopilotGlobalHealthViewProps> = ({
  health,
  isLoading,
  error,
  activeUiMode,
  onRefresh,
  onUpdateIssueStatus,
}) => {
  const [issueFilter, setIssueFilter] = useState<'PRIORITY' | 'ALL' | 'RESOLVED'>('PRIORITY');
  const [expandedIssueId, setExpandedIssueId] = useState<string | null>(null);
  const [updatingIssueId, setUpdatingIssueId] = useState<string | null>(null);

  const filteredIssues = useMemo(() => {
    if (!health) return [];
    if (issueFilter === 'RESOLVED') {
      return health.issues.filter((i) => i.status === 'RESOLVED' || i.status === 'DISMISSED');
    }
    const active = health.issues.filter((i) => i.status === 'OPEN' || i.status === 'INVESTIGATING');
    if (issueFilter === 'PRIORITY') {
      return active.filter((i) => i.severity === 'CRITICAL' || i.severity === 'HIGH');
    }
    return active;
  }, [health, issueFilter]);

  const healthyServices = useMemo(
    () => (health?.subsystems || []).filter((s) => s.status === 'HEALTHY'),
    [health]
  );

  const degradedOrUnknownServices = useMemo(
    () => (health?.subsystems || []).filter((s) => s.status !== 'HEALTHY'),
    [health]
  );

  const handleStatusChange = async (issueId: string, nextStatus: HealthIssueStatus) => {
    setUpdatingIssueId(issueId);
    try {
      await onUpdateIssueStatus(issueId, nextStatus);
    } finally {
      setUpdatingIssueId(null);
    }
  };

  if (isLoading && !health) {
    return (
      <div className="flex-1 overflow-y-auto px-3.5 py-4 space-y-3">
        <div className="rounded-md border border-[#23324B] bg-[#141E30] p-4 text-[12px] text-[#94A3B8] flex items-center gap-2">
          <RefreshCw className="w-3.5 h-3.5 animate-spin text-[#38BDF8]" />
          <span>Collecting verified telemetry across backend, frontend, market feeds, and Live/Paper workers…</span>
        </div>
      </div>
    );
  }

  if (error && !health) {
    return (
      <div className="flex-1 overflow-y-auto px-3.5 py-4 space-y-3">
        <div className="rounded-md border border-[#23324B] bg-[#141E30] p-4 space-y-2.5">
          <div className="flex items-center gap-2 text-[#F87171] text-[12px] font-semibold">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>Unable to load Global Health snapshot</span>
          </div>
          <p className="text-[11.5px] text-[#94A3B8]">{error}</p>
          <button
            type="button"
            onClick={onRefresh}
            className="px-3 py-1.5 rounded-md bg-[#38BDF8] text-[#082F49] text-[11px] font-semibold cursor-pointer whitespace-nowrap"
          >
            Retry Health Check
          </button>
        </div>
      </div>
    );
  }

  if (!health) return null;

  return (
    <div className="flex-1 overflow-y-auto px-3.5 py-3 space-y-3.5 scrollbar-thin">
      {/* Overall System Status Summary */}
      <div className="rounded-md border border-[#23324B] bg-[#141E30] p-3 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            {health.overallStatus === 'HEALTHY' ? (
              <ShieldCheck className="w-4 h-4 text-[#10B981] shrink-0" />
            ) : (
              <ShieldAlert className={`w-4 h-4 shrink-0 ${statusColorText(health.overallStatus)}`} />
            )}
            <span className="text-[13px] font-display font-bold text-[#E2E8F0]">
              Overall Status:{' '}
              <span className={statusColorText(health.overallStatus)}>{health.overallStatus}</span>
            </span>
          </div>

          <button
            type="button"
            onClick={onRefresh}
            disabled={isLoading}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-[#23324B] bg-[#0E1626] hover:bg-[#1B283E] text-[11px] font-medium text-[#E2E8F0] transition cursor-pointer disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`w-3 h-3 text-[#38BDF8] ${isLoading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-[#94A3B8] font-mono tabular-nums">
          <span className="inline-flex items-center gap-1">
            <Clock className="w-3 h-3" />
            Last monitor: {formatClock(health.lastSuccessfulMonitorAtMs)}
          </span>
          <span aria-hidden="true">·</span>
          <span>Healthy: {health.healthyServicesCount}</span>
          <span aria-hidden="true">·</span>
          <span className={health.degradedServicesCount > 0 ? 'text-[#F59E0B]' : ''}>
            Degraded: {health.degradedServicesCount}
          </span>
          {health.unknownServicesCount > 0 && (
            <>
              <span aria-hidden="true">·</span>
              <span>Unobserved: {health.unknownServicesCount}</span>
            </>
          )}
        </div>

        <div className="grid grid-cols-3 gap-2 pt-2 border-t border-[#23324B] text-[11px] font-mono tabular-nums">
          <div>
            <div className="text-[10px] text-[#94A3B8]">Critical / High</div>
            <div className={health.issueCounts.critical + health.issueCounts.high > 0 ? 'text-[#F87171] font-semibold' : 'text-[#10B981]'}>
              {health.issueCounts.critical} Crit / {health.issueCounts.high} High
            </div>
          </div>
          <div>
            <div className="text-[10px] text-[#94A3B8]">Event Loop P95</div>
            <div className="text-[#E2E8F0]">
              {health.backendProcess.eventLoopLagP95Ms !== null
                ? `${health.backendProcess.eventLoopLagP95Ms}ms`
                : 'N/A'}
            </div>
          </div>
          <div>
            <div className="text-[10px] text-[#94A3B8]">API Avg / Err</div>
            <div className="text-[#E2E8F0]">
              {health.backendProcess.apiAvgLatencyMs !== null
                ? `${health.backendProcess.apiAvgLatencyMs}ms · ${health.backendProcess.apiErrorRatePct ?? 0}%`
                : 'No calls yet'}
            </div>
          </div>
        </div>
      </div>

      {/* Live & Paper Isolated Runtime Status */}
      <div className="space-y-2">
        <div className="flex items-center justify-between text-[11px] text-[#94A3B8] px-0.5">
          <span className="font-semibold text-[#E2E8F0]">Isolated Runtime Health</span>
          <span>Live and Paper reported separately</span>
        </div>
        <div className="space-y-2">
          <ModeHealthCard summary={health.liveSummary} isCurrentUiMode={activeUiMode === 'LIVE'} />
          <ModeHealthCard summary={health.paperSummary} isCurrentUiMode={activeUiMode === 'PAPER'} />
        </div>
      </div>

      {/* Critical & Priority Issues */}
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2 px-0.5">
          <span className="text-[12px] font-semibold text-[#E2E8F0]">
            Detected Issues ({health.issueCounts.openTotal} open)
          </span>
          <div className="flex items-center gap-1 p-0.5 bg-[#060B14] border border-[#23324B] rounded-md">
            {(['PRIORITY', 'ALL', 'RESOLVED'] as const).map((tab) => (
              <button
                key={tab}
                type="button"
                onClick={() => setIssueFilter(tab)}
                className={`px-2 py-0.5 text-[10px] font-medium rounded transition cursor-pointer whitespace-nowrap ${
                  issueFilter === tab
                    ? 'bg-[#1B283E] text-[#38BDF8]'
                    : 'text-[#94A3B8] hover:text-[#E2E8F0]'
                }`}
              >
                {tab === 'PRIORITY' ? 'Crit/High' : tab === 'ALL' ? 'All Open' : 'Closed'}
              </button>
            ))}
          </div>
        </div>

        {filteredIssues.length === 0 ? (
          <div className="rounded-md border border-[#23324B] bg-[#141E30] p-3 text-[11.5px] text-[#94A3B8] flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-[#10B981] shrink-0" />
            <span>
              {issueFilter === 'PRIORITY'
                ? 'No open critical or high-priority issues detected.'
                : issueFilter === 'RESOLVED'
                ? 'No resolved or dismissed issues in current session.'
                : 'No open issues detected across monitored subsystems.'}
            </span>
          </div>
        ) : (
          <div className="space-y-2">
            {filteredIssues.map((issue) => {
              const isExpanded = expandedIssueId === issue.id;
              return (
                <div
                  key={issue.id}
                  className="rounded-md border border-[#23324B] bg-[#141E30] p-2.5 space-y-1.5"
                >
                  <button
                    type="button"
                    onClick={() => setExpandedIssueId(isExpanded ? null : issue.id)}
                    className="w-full text-left flex items-start justify-between gap-2 cursor-pointer"
                  >
                    <div className="min-w-0 space-y-0.5">
                      <div className="text-[11px] font-mono text-[#94A3B8] flex flex-wrap items-center gap-1.5">
                        <span className={`font-semibold ${severityColorText(issue.severity)}`}>
                          {issue.severity}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>{issue.mode}</span>
                        <span aria-hidden="true">·</span>
                        <span>{issue.status}</span>
                        <span aria-hidden="true">·</span>
                        <span className="tabular-nums">{issue.frequency}x</span>
                      </div>
                      <div className="text-[12px] font-medium text-[#E2E8F0] break-words">
                        {issue.affectedTarget}
                      </div>
                      <div className="text-[11px] text-[#94A3B8] break-words">
                        {issue.description}
                      </div>
                    </div>
                    {isExpanded ? (
                      <ChevronUp className="w-3.5 h-3.5 text-[#94A3B8] shrink-0 mt-0.5" />
                    ) : (
                      <ChevronDown className="w-3.5 h-3.5 text-[#94A3B8] shrink-0 mt-0.5" />
                    )}
                  </button>

                  {isExpanded && (
                    <div className="border-t border-[#23324B] pt-2 space-y-1.5 text-[11px]">
                      <div className="font-mono text-[10px] text-[#94A3B8] tabular-nums">
                        ID: {issue.id} · First: {formatClock(issue.firstOccurredAtMs)} · Last:{' '}
                        {formatClock(issue.lastOccurredAtMs)} ·{' '}
                        {issue.confirmedFault ? 'Confirmed fault' : 'Suspected observation'}
                      </div>
                      <div className="font-mono text-[10.5px] text-[#F87171] break-words">
                        Error: {issue.errorDetails}
                      </div>
                      <div className="text-[11px] text-[#E2E8F0]">
                        Suggested fix: <span className="text-[#94A3B8]">{issue.suggestedFix}</span>
                      </div>
                      {Object.keys(issue.evidence || {}).length > 0 && (
                        <div className="font-mono text-[10px] text-[#94A3B8] bg-[#060B14] border border-[#23324B] rounded p-1.5 break-all">
                          {JSON.stringify(issue.evidence)}
                        </div>
                      )}
                      <div className="flex flex-wrap items-center gap-1.5 pt-1">
                        {issue.status !== 'INVESTIGATING' && (
                          <button
                            type="button"
                            disabled={updatingIssueId === issue.id}
                            onClick={() => handleStatusChange(issue.id, 'INVESTIGATING')}
                            className="px-2 py-1 rounded border border-[#23324B] bg-[#0E1626] hover:bg-[#1B283E] text-[10.5px] text-[#38BDF8] cursor-pointer disabled:opacity-50"
                          >
                            Investigate
                          </button>
                        )}
                        {issue.status !== 'RESOLVED' && (
                          <button
                            type="button"
                            disabled={updatingIssueId === issue.id}
                            onClick={() => handleStatusChange(issue.id, 'RESOLVED')}
                            className="px-2 py-1 rounded border border-[#23324B] bg-[#0E1626] hover:bg-[#1B283E] text-[10.5px] text-[#10B981] cursor-pointer disabled:opacity-50"
                          >
                            Mark Resolved
                          </button>
                        )}
                        {issue.status !== 'DISMISSED' && (
                          <button
                            type="button"
                            disabled={updatingIssueId === issue.id}
                            onClick={() => handleStatusChange(issue.id, 'DISMISSED')}
                            className="px-2 py-1 rounded border border-[#23324B] bg-[#0E1626] hover:bg-[#1B283E] text-[10.5px] text-[#94A3B8] cursor-pointer disabled:opacity-50"
                          >
                            Dismiss
                          </button>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Degraded / Unobserved & Healthy Services Breakdown */}
      <div className="space-y-2">
        <div className="text-[12px] font-semibold text-[#E2E8F0] px-0.5">
          Services Status ({healthyServices.length} Healthy · {degradedOrUnknownServices.length} Degraded/Other)
        </div>

        <div className="rounded-md border border-[#23324B] bg-[#141E30] divide-y divide-[#23324B]">
          {[...degradedOrUnknownServices, ...healthyServices].map((svc) => (
            <div key={svc.id} className="px-3 py-2 space-y-0.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11.5px] font-medium text-[#E2E8F0] truncate">
                  {svc.name}
                </span>
                <span className={`font-mono text-[10.5px] font-semibold tabular-nums shrink-0 ${statusColorText(svc.status)}`}>
                  {svc.status}
                </span>
              </div>
              <div className="text-[10.5px] text-[#94A3B8] font-mono tabular-nums break-words">
                {svc.mode} · Age: {formatAge(svc.freshnessMs)}
                {svc.latencyMs !== null ? ` · ${svc.latencyMs}ms` : ''} — {svc.detail}
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Per-Instrument Market Data Freshness */}
      {health.marketDataBySymbol.length > 0 && (
        <div className="space-y-2">
          <div className="text-[12px] font-semibold text-[#E2E8F0] px-0.5">
            Market Data Freshness by Instrument
          </div>
          <div className="rounded-md border border-[#23324B] bg-[#141E30] divide-y divide-[#23324B]">
            {health.marketDataBySymbol.slice(0, 10).map((m) => (
              <div key={m.symbol} className="px-3 py-1.5 flex items-center justify-between gap-2 text-[11px] font-mono tabular-nums">
                <div className="min-w-0">
                  <span className="text-[#E2E8F0] font-semibold">{m.symbol}</span>
                  <span className="text-[#94A3B8]">
                    {' '}
                    · {m.markPrice ? `$${m.markPrice.toLocaleString()}` : '—'}
                    {m.spreadPct !== null ? ` · ${m.spreadPct}% spr` : ''}
                  </span>
                </div>
                <div className={`shrink-0 ${statusColorText(m.status)}`}>
                  {m.status} · {formatAge(m.tickAgeMs)}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Data Integrity Verification */}
      <div className="space-y-2">
        <div className="text-[12px] font-semibold text-[#E2E8F0] px-0.5">
          Data Integrity Checks
        </div>
        <div className="rounded-md border border-[#23324B] bg-[#141E30] divide-y divide-[#23324B]">
          {health.integrityChecks.map((chk) => (
            <div key={chk.id} className="px-3 py-2 space-y-0.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11.5px] text-[#E2E8F0]">{chk.label}</span>
                <span className={`font-mono text-[10.5px] font-semibold shrink-0 ${statusColorText(chk.status)}`}>
                  {chk.status} ({chk.mode})
                </span>
              </div>
              <div className="text-[10.5px] text-[#94A3B8] font-mono tabular-nums break-words">
                {chk.detail} · Verified {formatClock(chk.checkedAtMs)}
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Footer note strictly about no trading mutation */}
      <div className="text-[10px] text-[#94A3B8] font-mono flex items-center gap-1.5 px-0.5 pb-1">
        <Activity className="w-3 h-3 shrink-0" />
        <span>Read-only diagnostics · Does not alter trading engine or orders</span>
      </div>
    </div>
  );
};

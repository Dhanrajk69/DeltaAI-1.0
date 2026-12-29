import React, { useState } from 'react';
import {
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  AlertTriangle,
  Lock,
  CheckCircle2,
  XCircle,
} from 'lucide-react';
import type {
  CopilotArchitectureSnapshot,
  CopilotSchedulerConfig,
  Part6RecommendationsPayload,
  PermittedGatewayToolId,
} from '../types/copilotGovernance';

interface CopilotGovernanceViewProps {
  recommendations: Part6RecommendationsPayload | null;
  architecture: CopilotArchitectureSnapshot | null;
  isLoading: boolean;
  error: string | null;
  activeUiMode: 'PAPER' | 'LIVE';
  onRefresh: () => void;
  onProposeAction: (toolId: PermittedGatewayToolId, reason: string, params?: Record<string, unknown>) => Promise<void>;
  onExecuteAction: (approvalId: string) => Promise<void>;
  onRejectAction: (approvalId: string) => Promise<void>;
  onSaveSchedulerConfig: (patch: Partial<CopilotSchedulerConfig>) => Promise<void>;
}

export const CopilotGovernanceView: React.FC<CopilotGovernanceViewProps> = ({
  recommendations,
  architecture,
  isLoading,
  error,
  activeUiMode,
  onRefresh,
  onProposeAction,
  onExecuteAction,
  onRejectAction,
  onSaveSchedulerConfig,
}) => {
  const [subTab, setSubTab] = useState<'OPTIMIZE' | 'ACTIONS' | 'SYSTEM'>('OPTIMIZE');
  const [selectedTool, setSelectedTool] = useState<PermittedGatewayToolId>('RUN_DIAGNOSTIC_CHECK');
  const [actionBusyId, setActionBusyId] = useState<string | null>(null);
  const [syncMinutes, setSyncMinutes] = useState<number>(1);
  const [diagMinutes, setDiagMinutes] = useState<number>(15);
  const [schedulerMsg, setSchedulerMsg] = useState<string | null>(null);

  const handlePropose = async () => {
    setActionBusyId('propose');
    try {
      await onProposeAction(selectedTool, `Operator requested ${selectedTool} from Copilot Control panel`);
    } finally {
      setActionBusyId(null);
    }
  };

  const handleExecute = async (approvalId: string) => {
    setActionBusyId(approvalId);
    try {
      await onExecuteAction(approvalId);
    } finally {
      setActionBusyId(null);
    }
  };

  const handleReject = async (approvalId: string) => {
    setActionBusyId(approvalId);
    try {
      await onRejectAction(approvalId);
    } finally {
      setActionBusyId(null);
    }
  };

  const handleSaveSchedule = async () => {
    setSchedulerMsg(null);
    setActionBusyId('sched');
    try {
      await onSaveSchedulerConfig({
        syncHealthIntervalMs: Math.max(30_000, Math.min(600_000, Math.round(syncMinutes * 60_000))),
        appDiagnosticsIntervalMs: Math.max(300_000, Math.min(3_600_000, Math.round(diagMinutes * 60_000))),
      });
      setSchedulerMsg('Monitoring intervals saved.');
    } finally {
      setActionBusyId(null);
    }
  };

  return (
    <div className="flex-1 overflow-y-auto px-3.5 py-3 space-y-3 scrollbar-thin">
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="text-[12px] font-semibold text-[#E2E8F0]">Recommendations, Actions &amp; Architecture</div>
          <div className="text-[10.5px] text-[#94A3B8]">
            {activeUiMode} mode · Level 1–4 controlled gateway · Observer-only
          </div>
        </div>
        <button
          type="button"
          onClick={onRefresh}
          disabled={isLoading}
          className="inline-flex items-center gap-1.5 rounded-md border border-[#23324B] bg-[#141E30] hover:bg-[#1B283E] px-2.5 py-1.5 text-[11px] font-medium text-[#E2E8F0] transition cursor-pointer disabled:opacity-50 whitespace-nowrap shrink-0"
        >
          <RefreshCw className={`w-3 h-3 ${isLoading ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      </div>

      {error && (
        <div className="rounded-md border border-[#23324B] bg-[#141E30] px-3 py-2 text-[11px] text-[#F87171] flex items-start gap-2">
          <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      <div className="flex items-center gap-1 p-1 rounded-md bg-[#0A101D] border border-[#23324B]">
        {([
          ['OPTIMIZE', 'Optimize'],
          ['ACTIONS', `Actions (${recommendations?.pendingApprovals.filter((a) => a.status === 'PENDING_APPROVAL').length || 0})`],
          ['SYSTEM', 'Architecture'],
        ] as const).map(([key, label]) => (
          <button
            key={key}
            type="button"
            onClick={() => setSubTab(key)}
            className={`flex-1 py-1 px-2 rounded text-[10.5px] font-medium whitespace-nowrap shrink-0 cursor-pointer transition ${
              subTab === key ? 'bg-[#141E30] text-[#38BDF8]' : 'text-[#94A3B8] hover:text-[#E2E8F0]'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {subTab === 'OPTIMIZE' && recommendations && (
        <div className="space-y-3">
          {/* System Optimization Metrics */}
          <div className="rounded-md border border-[#23324B] bg-[#141E30] p-3 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11.5px] font-semibold text-[#E2E8F0]">System Optimization Metrics</span>
              <span className="font-mono text-[10px] text-[#94A3B8]">
                Polling: {recommendations.systemOptimization.pollingPressure}
              </span>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-x-3 gap-y-1.5 text-[11px] border-t border-[#23324B] pt-2">
              <div className="flex justify-between gap-1">
                <span className="text-[#94A3B8]">API P95</span>
                <span className="font-mono tabular-nums text-[#E2E8F0]">
                  {recommendations.systemOptimization.apiP95LatencyMs ?? '—'}ms
                </span>
              </div>
              <div className="flex justify-between gap-1">
                <span className="text-[#94A3B8]">Errors</span>
                <span className="font-mono tabular-nums text-[#E2E8F0]">
                  {recommendations.systemOptimization.apiErrorRatePct ?? 0}%
                </span>
              </div>
              <div className="flex justify-between gap-1">
                <span className="text-[#94A3B8]">429 Hits</span>
                <span className="font-mono tabular-nums text-[#E2E8F0]">
                  {recommendations.systemOptimization.apiRateLimitedCount}
                </span>
              </div>
              <div className="flex justify-between gap-1">
                <span className="text-[#94A3B8]">Heap</span>
                <span className="font-mono tabular-nums text-[#E2E8F0]">
                  {recommendations.systemOptimization.heapUtilizationPct}%
                </span>
              </div>
              <div className="flex justify-between gap-1">
                <span className="text-[#94A3B8]">Event Loop</span>
                <span className="font-mono tabular-nums text-[#E2E8F0]">
                  {recommendations.systemOptimization.eventLoopLagP95Ms ?? '—'}ms
                </span>
              </div>
              <div className="flex justify-between gap-1">
                <span className="text-[#94A3B8]">WS Clients</span>
                <span className="font-mono tabular-nums text-[#E2E8F0]">
                  {recommendations.systemOptimization.wsClientCount}
                </span>
              </div>
            </div>
            <div className="text-[10.5px] text-[#94A3B8] border-t border-[#23324B] pt-1.5">
              {recommendations.systemOptimization.observations.join(' ')}
            </div>
          </div>

          {/* Mode-Isolated Strategy Performance */}
          <div className="rounded-md border border-[#23324B] bg-[#141E30] p-3 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11.5px] font-semibold text-[#E2E8F0]">
                Strategy Performance ({recommendations.strategyPerformance.mode} Only)
              </span>
              <span className="font-mono text-[10px] text-[#94A3B8] tabular-nums">
                {recommendations.strategyPerformance.totalClosedTrades} closed
              </span>
            </div>
            {recommendations.strategyPerformance.strategies.length === 0 ? (
              <div className="text-[10.5px] text-[#94A3B8] border-t border-[#23324B] pt-2">
                No closed {recommendations.strategyPerformance.mode} trades recorded yet. Paper and Live metrics are never combined.
              </div>
            ) : (
              <div className="divide-y divide-[#23324B] border-t border-[#23324B]">
                {recommendations.strategyPerformance.strategies.map((s) => (
                  <div key={s.strategyKey} className="py-2 space-y-1 text-[10.5px]">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium text-[#E2E8F0]">{s.strategyLabel}</span>
                      <span className={`font-mono tabular-nums font-semibold ${s.netPnlAfterFeesUsd >= 0 ? 'text-[#10B981]' : 'text-[#F87171]'}`}>
                        ${s.netPnlAfterFeesUsd.toFixed(2)}
                      </span>
                    </div>
                    <div className="font-mono tabular-nums text-[10px] text-[#94A3B8]">
                      {s.closedTrades}T · WR {s.winRatePct ?? '—'}% · PF {s.profitFactor ?? '—'} · DD ${s.maxDrawdownUsd} · Fees ${s.totalFeesUsd}
                    </div>
                    {s.sampleWarning && (
                      <div className="text-[10px] text-[#F59E0B]">{s.sampleWarning}</div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* 9-Field Recommendations */}
          <div className="space-y-2">
            <div className="text-[11px] font-semibold text-[#E2E8F0] px-0.5">
              Evidence-Based Recommendations ({recommendations.recommendations.length})
            </div>
            {recommendations.recommendations.map((r) => (
              <div key={r.id} className="rounded-md border border-[#23324B] bg-[#141E30] p-3 space-y-1 text-[10.5px] text-[#94A3B8]">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-[10px] text-[#38BDF8]">{r.priority} · {r.domain} · {r.mode}</span>
                  {r.insufficientSampleFlag && (
                    <span className="font-mono text-[10px] text-[#F59E0B]">Low sample</span>
                  )}
                </div>
                <div className="text-[11.5px] font-medium text-[#E2E8F0]">{r.identifiedIssue}</div>
                <div><span className="text-[#E2E8F0]">Evidence:</span> {r.supportingEvidence}</div>
                <div><span className="text-[#E2E8F0]">Why it matters:</span> {r.whyItMatters}</div>
                <div><span className="text-[#E2E8F0]">Proposal:</span> {r.proposedImprovement}</div>
                <div><span className="text-[#E2E8F0]">Expected benefit:</span> {r.expectedBenefit}</div>
                <div><span className="text-[#E2E8F0]">Risk / side effect:</span> {r.potentialRiskOrSideEffect}</div>
                <div><span className="text-[#E2E8F0]">Files &amp; tests:</span> {r.modulesAndFilesAffected.join(', ')} ({r.testsRequired.join(', ')})</div>
                <div className="text-[10px] text-[#F59E0B]">{r.approvalRequirement}</div>
              </div>
            ))}
          </div>
        </div>
      )}

      {subTab === 'ACTIONS' && recommendations && (
        <div className="space-y-3">
          {/* Propose Level 4 Action */}
          <div className="rounded-md border border-[#23324B] bg-[#141E30] p-3 space-y-2">
            <div className="flex items-center gap-1.5 text-[11.5px] font-semibold text-[#E2E8F0]">
              <ShieldCheck className="w-3.5 h-3.5 text-[#38BDF8]" />
              <span>Level 4 — Controlled Action Gateway</span>
            </div>
            <select
              value={selectedTool}
              onChange={(e) => setSelectedTool(e.target.value as PermittedGatewayToolId)}
              className="w-full rounded-md border border-[#23324B] bg-[#060B14] px-2.5 py-2 text-[11px] text-[#E2E8F0] focus:outline-none focus:border-[#38BDF8]"
            >
              {recommendations.gatewayTools.map((t) => (
                <option key={t.toolId} value={t.toolId}>
                  {t.title} — {t.description.slice(0, 60)}…
                </option>
              ))}
            </select>
            <div className="text-[10.5px] text-[#94A3B8]">
              {recommendations.gatewayTools.find((t) => t.toolId === selectedTool)?.expectedImpact}
            </div>
            <button
              type="button"
              onClick={handlePropose}
              disabled={actionBusyId === 'propose'}
              className="w-full rounded-md bg-[#38BDF8] hover:bg-[#7DD3FC] disabled:opacity-50 text-[#082F49] py-1.5 text-[11px] font-semibold cursor-pointer transition"
            >
              {actionBusyId === 'propose' ? 'Creating proposal…' : 'Propose Action (Requires Approval)'}
            </button>
          </div>

          {/* Pending / Recent Approvals */}
          {recommendations.pendingApprovals.length > 0 && (
            <div className="space-y-2">
              <div className="text-[11px] font-semibold text-[#E2E8F0] px-0.5">Approval Queue</div>
              {recommendations.pendingApprovals.slice(0, 6).map((a) => (
                <div key={a.approvalId} className="rounded-md border border-[#23324B] bg-[#141E30] p-3 space-y-1.5 text-[10.5px]">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-[#38BDF8]">{a.toolId}</span>
                    <span className={`font-mono font-semibold ${
                      a.status === 'EXECUTED' ? 'text-[#10B981]' : a.status === 'PENDING_APPROVAL' ? 'text-[#F59E0B]' : 'text-[#F87171]'
                    }`}>
                      {a.status}
                    </span>
                  </div>
                  <div className="text-[#E2E8F0]">{a.exactActionDescription}</div>
                  <div className="text-[#94A3B8]">Expected impact: {a.expectedImpact}</div>
                  {a.status === 'PENDING_APPROVAL' && (
                    <div className="flex items-center gap-2 pt-1">
                      <button
                        type="button"
                        disabled={actionBusyId === a.approvalId}
                        onClick={() => handleExecute(a.approvalId)}
                        className="flex-1 inline-flex items-center justify-center gap-1 rounded bg-[#10B981]/20 hover:bg-[#10B981]/30 border border-[#10B981]/40 text-[#10B981] py-1 text-[10.5px] font-semibold cursor-pointer disabled:opacity-50"
                      >
                        <CheckCircle2 className="w-3 h-3" /> Confirm &amp; Run
                      </button>
                      <button
                        type="button"
                        disabled={actionBusyId === a.approvalId}
                        onClick={() => handleReject(a.approvalId)}
                        className="flex-1 inline-flex items-center justify-center gap-1 rounded bg-[#F87171]/15 hover:bg-[#F87171]/25 border border-[#F87171]/40 text-[#F87171] py-1 text-[10.5px] font-semibold cursor-pointer disabled:opacity-50"
                      >
                        <XCircle className="w-3 h-3" /> Reject
                      </button>
                    </div>
                  )}
                  {a.errorMessage && <div className="text-[#F87171]">{a.errorMessage}</div>}
                </div>
              ))}
            </div>
          )}

          {/* Hard Restricted Operations */}
          <div className="rounded-md border border-[#23324B] bg-[#141E30] p-3 space-y-2">
            <div className="flex items-center gap-1.5 text-[11.5px] font-semibold text-[#E2E8F0]">
              <Lock className="w-3.5 h-3.5 text-[#F87171]" />
              <span>Permanently Blocked Operations</span>
            </div>
            <div className="space-y-1 text-[10px] text-[#94A3B8]">
              {recommendations.restrictedOperations.map((op) => (
                <div key={op.id} className="flex items-start justify-between gap-2">
                  <span className="font-mono text-[#E2E8F0]">{op.id}</span>
                  <span className="text-[#F87171] shrink-0">BLOCKED</span>
                </div>
              ))}
            </div>
          </div>

          {/* Action Audit Trail */}
          <div className="rounded-md border border-[#23324B] bg-[#141E30] p-3 space-y-1.5">
            <div className="text-[11.5px] font-semibold text-[#E2E8F0]">Action Audit Trail</div>
            {recommendations.actionAuditTrail.length === 0 ? (
              <div className="text-[10.5px] text-[#94A3B8]">No gateway actions recorded yet.</div>
            ) : (
              <div className="divide-y divide-[#23324B] max-h-48 overflow-y-auto">
                {recommendations.actionAuditTrail.slice(0, 10).map((e) => (
                  <div key={e.auditId} className="py-1.5 text-[10px] text-[#94A3B8] space-y-0.5">
                    <div className="flex justify-between gap-2">
                      <span className="font-mono text-[#E2E8F0] truncate">{e.toolId}</span>
                      <span className={e.outcome === 'SUCCEEDED' ? 'text-[#10B981]' : e.outcome === 'DENIED' || e.outcome === 'FAILED' ? 'text-[#F87171]' : 'text-[#F59E0B]'}>
                        {e.outcome}
                      </span>
                    </div>
                    <div>{e.resultSummary}</div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {subTab === 'SYSTEM' && architecture && (
        <div className="space-y-3">
          {/* Architecture Failure Isolation */}
          <div className="rounded-md border border-[#23324B] bg-[#141E30] p-3 space-y-1.5 text-[10.5px]">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11.5px] font-semibold text-[#E2E8F0]">Backend Service Architecture</span>
              <span className={`font-mono font-semibold ${architecture.overallCopilotStatus === 'AVAILABLE' ? 'text-[#10B981]' : 'text-[#F59E0B]'}`}>
                {architecture.overallCopilotStatus}
              </span>
            </div>
            <div className="text-[#94A3B8]">
              Trading coupling: <span className="font-mono text-[#E2E8F0]">{architecture.tradingEngineCoupling}</span> · Failure isolation verified. If Copilot degrades or stops, trading engines and protective stops continue normally.
            </div>
            <div className="divide-y divide-[#23324B] border-t border-[#23324B] pt-1">
              {architecture.components.map((c) => (
                <div key={c.id} className="py-1.5 flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="font-mono text-[10.5px] text-[#E2E8F0] truncate">{c.id}</div>
                    <div className="text-[10px] text-[#94A3B8] truncate">{c.detail}</div>
                  </div>
                  <span className={`font-mono text-[10px] shrink-0 ${c.status === 'AVAILABLE' ? 'text-[#10B981]' : 'text-[#F59E0B]'}`}>
                    {c.status}
                  </span>
                </div>
              ))}
            </div>
          </div>

          {/* Proactive Monitoring Scheduler */}
          <div className="rounded-md border border-[#23324B] bg-[#141E30] p-3 space-y-2 text-[10.5px]">
            <div className="text-[11.5px] font-semibold text-[#E2E8F0]">Proactive Monitoring Scheduler</div>
            <div className="grid grid-cols-2 gap-2">
              <label className="space-y-1">
                <span className="text-[#94A3B8] block">Sync health (min)</span>
                <input
                  type="number"
                  min={0.5}
                  max={10}
                  step={0.5}
                  value={syncMinutes}
                  onChange={(e) => setSyncMinutes(Number(e.target.value))}
                  className="w-full rounded border border-[#23324B] bg-[#060B14] px-2 py-1 text-[#E2E8F0] font-mono tabular-nums"
                />
              </label>
              <label className="space-y-1">
                <span className="text-[#94A3B8] block">QA cycle (min)</span>
                <input
                  type="number"
                  min={5}
                  max={60}
                  step={5}
                  value={diagMinutes}
                  onChange={(e) => setDiagMinutes(Number(e.target.value))}
                  className="w-full rounded border border-[#23324B] bg-[#060B14] px-2 py-1 text-[#E2E8F0] font-mono tabular-nums"
                />
              </label>
            </div>
            <button
              type="button"
              disabled={actionBusyId === 'sched'}
              onClick={handleSaveSchedule}
              className="rounded border border-[#23324B] bg-[#0A101D] hover:bg-[#1B283E] px-3 py-1 text-[10.5px] font-medium text-[#38BDF8] cursor-pointer disabled:opacity-50"
            >
              Save Intervals
            </button>
            {schedulerMsg && <div className="text-[#10B981] text-[10px]">{schedulerMsg}</div>}

            <div className="divide-y divide-[#23324B] border-t border-[#23324B] pt-1">
              {architecture.scheduler.jobs.map((j) => (
                <div key={j.id} className="py-1.5 flex items-center justify-between gap-2">
                  <span className="text-[#E2E8F0] truncate">{j.label}</span>
                  <span className={`font-mono text-[10px] shrink-0 ${
                    j.lastStatus === 'SUCCEEDED' ? 'text-[#10B981]' : j.lastStatus === 'FAILED' || j.lastStatus === 'TIMED_OUT' ? 'text-[#F87171]' : 'text-[#94A3B8]'
                  }`}>
                    {j.lastStatus}
                  </span>
                </div>
              ))}
            </div>
          </div>

          {/* Authoritative Knowledge Base */}
          <div className="rounded-md border border-[#23324B] bg-[#141E30] p-3 space-y-1.5 text-[10.5px]">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11.5px] font-semibold text-[#E2E8F0]">
                Knowledge Base v{architecture.knowledgeBase.version}
              </span>
              <span className="font-mono text-[10px] text-[#10B981]">AI overwrite blocked</span>
            </div>
            <div className="divide-y divide-[#23324B] max-h-56 overflow-y-auto">
              {architecture.knowledgeBase.entries.map((kb) => (
                <div key={kb.id} className="py-1.5 space-y-0.5">
                  <div className="text-[#E2E8F0] font-medium">{kb.title}</div>
                  <div className="text-[#94A3B8] leading-snug">{kb.summary}</div>
                  <div className="font-mono text-[9.5px] text-[#38BDF8]">{kb.category} · {kb.source}</div>
                </div>
              ))}
            </div>
          </div>

          {/* Urgent Alerts Banner */}
          {architecture.scheduler.recentAlerts.length > 0 && (
            <div className="rounded-md border border-[#23324B] bg-[#141E30] p-3 space-y-1.5 text-[10.5px]">
              <div className="flex items-center gap-1.5 text-[#F59E0B] font-semibold">
                <ShieldAlert className="w-3.5 h-3.5" />
                <span>Deduplicated Urgent Alerts ({architecture.scheduler.activeAlertsCount})</span>
              </div>
              {architecture.scheduler.recentAlerts.map((a) => (
                <div key={a.key} className="text-[#E2E8F0]">
                  <span className="font-mono text-[#F87171]">{a.severity}</span> · {a.mode}: {a.message}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};

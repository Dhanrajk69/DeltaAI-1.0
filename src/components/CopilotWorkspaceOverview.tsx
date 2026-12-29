import React, { useMemo, useState } from 'react';
import {
  RefreshCw,
  ChevronDown,
  ChevronUp,
  AlertTriangle,
  CheckCircle2,
  Activity,
  ArrowUpRight,
  SlidersHorizontal,
} from 'lucide-react';
import type { GlobalApplicationHealthSnapshot, HealthSeverity, HealthSubsystemCategory } from '../types/copilotHealth';
import type {
  CopilotEventsIntelligencePayload,
  GlobalMarketScannerResult,
  PositionValidationBatchResponse,
} from '../types/copilotIntelligence';
import type {
  ApplicationQAReport,
  CopilotOrchestratorResponse,
  Part6RecommendationsPayload,
} from '../types/copilotGovernance';

export type WorkspaceTabTarget = 'CHAT' | 'HEALTH' | 'POSITIONS' | 'EVENTS' | 'QA' | 'CONTROL';

export interface CopilotWorkspaceOverviewProps {
  workspaceMode: 'LIVE' | 'PAPER';
  onWorkspaceModeChange: (mode: 'LIVE' | 'PAPER') => void;
  health: GlobalApplicationHealthSnapshot | null;
  positionValidation: PositionValidationBatchResponse | null;
  marketScanner: GlobalMarketScannerResult | null;
  eventsData: CopilotEventsIntelligencePayload | null;
  qaReport: ApplicationQAReport | null;
  recommendations: Part6RecommendationsPayload | null;
  isLoading: boolean;
  error: string | null;
  onRefreshAll: () => void;
  onNavigateTab: (tab: WorkspaceTabTarget) => void;
  onRunQuickAction: (query: string, label: string) => Promise<CopilotOrchestratorResponse | null>;
}

const QUICK_ACTIONS = [
  { id: 'audit', label: 'Full System Audit', query: 'Run a full system audit' },
  { id: 'errors', label: 'Check Application Errors', query: 'Check all application errors and bugs' },
  { id: 'positions', label: 'Validate Open Positions', query: 'Validate all my open positions and stop losses' },
  { id: 'engine', label: 'Check Execution Engine', query: 'Is the Execution Engine heartbeat healthy?' },
  { id: 'market', label: 'Analyze Market', query: 'Which instruments have good opportunities right now?' },
  { id: 'events', label: 'Upcoming Market Events', query: 'What major market events are coming in IST?' },
  { id: 'perf', label: 'Review Strategy Performance', query: 'Are any strategies underperforming?' },
  { id: 'opt', label: 'Find Optimizations', query: 'What optimization improvements do you recommend?' },
] as const;

const STRATEGY_FILTER_OPTIONS = [
  'ALL',
  '$15 Micro',
  '$25 PA SNIPER',
  '$50 Swing',
  'SMC FVG Sweep',
  'Options Lab',
] as const;

function statusTone(status: string): string {
  const s = status.toUpperCase();
  if (s === 'HEALTHY' || s === 'VALID' || s === 'PASS' || s === 'VERIFIED' || s === 'AVAILABLE' || s === 'SYNCED') {
    return 'text-[#10B981]';
  }
  if (s === 'WARNING' || s === 'VALID_BUT_WEAKENING' || s === 'DEGRADED' || s === 'PENDING_APPROVAL') {
    return 'text-[#F59E0B]';
  }
  if (s === 'OFFLINE' || s === 'CRITICAL' || s === 'HIGH' || s === 'INVALIDATED' || s === 'NEEDS_ATTENTION' || s === 'MISSING' || s === 'FAIL') {
    return 'text-[#F87171]';
  }
  return 'text-[#94A3B8]';
}

function formatClock(ms: number | null | undefined): string {
  if (!ms || !Number.isFinite(ms)) return 'Not yet';
  return new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function formatFreshness(ms: number | null | undefined): string {
  if (!ms || !Number.isFinite(ms)) return 'Stale / Unobserved';
  const ageSec = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (ageSec < 60) return `${ageSec}s ago`;
  const min = Math.floor(ageSec / 60);
  if (min < 60) return `${min}m ago`;
  return `${Math.floor(min / 60)}h ago`;
}

export const CopilotWorkspaceOverview: React.FC<CopilotWorkspaceOverviewProps> = ({
  workspaceMode,
  onWorkspaceModeChange,
  health,
  positionValidation,
  marketScanner,
  eventsData,
  qaReport,
  recommendations,
  isLoading,
  error,
  onRefreshAll,
  onNavigateTab,
  onRunQuickAction,
}) => {
  // Multi-dimensional filters
  const [showFilters, setShowFilters] = useState(false);
  const [moduleFilter, setModuleFilter] = useState<'ALL' | HealthSubsystemCategory>('ALL');
  const [severityFilter, setSeverityFilter] = useState<'ALL' | HealthSeverity>('ALL');
  const [issueStatusFilter, setIssueStatusFilter] = useState<'OPEN' | 'RESOLVED' | 'ALL'>('OPEN');
  const [timeRange, setTimeRange] = useState<'1H' | '24H' | '7D' | 'ALL'>('ALL');
  const [instrumentFilter, setInstrumentFilter] = useState<string>('ALL');
  const [strategyFilter, setStrategyFilter] = useState<string>('ALL');

  const [expandedIssueId, setExpandedIssueId] = useState<string | null>(null);
  const [quickBusyId, setQuickBusyId] = useState<string | null>(null);
  const [quickResult, setQuickResult] = useState<{ label: string; data: CopilotOrchestratorResponse } | null>(null);

  const timeCutoffMs = useMemo(() => {
    const now = Date.now();
    if (timeRange === '1H') return now - 3_600_000;
    if (timeRange === '24H') return now - 86_400_000;
    if (timeRange === '7D') return now - 7 * 86_400_000;
    return 0;
  }, [timeRange]);

  const instrumentOptions = useMemo(() => {
    const set = new Set<string>();
    for (const m of health?.marketDataBySymbol || []) set.add(m.symbol);
    for (const p of positionValidation?.reports || []) set.add(p.symbol);
    for (const o of marketScanner?.opportunities || []) set.add(o.instrument);
    return ['ALL', ...Array.from(set).sort()];
  }, [health, positionValidation, marketScanner]);

  const modeSummary = workspaceMode === 'LIVE' ? health?.liveSummary : health?.paperSummary;

  const filteredIssues = useMemo(() => {
    const all = health?.issues || [];
    return all.filter((i) => {
      if (i.mode !== workspaceMode && i.mode !== 'SHARED') return false;
      if (moduleFilter !== 'ALL' && i.category !== moduleFilter) return false;
      if (severityFilter !== 'ALL' && i.severity !== severityFilter) return false;
      if (issueStatusFilter === 'OPEN' && i.status !== 'OPEN' && i.status !== 'INVESTIGATING') return false;
      if (issueStatusFilter === 'RESOLVED' && i.status !== 'RESOLVED' && i.status !== 'DISMISSED') return false;
      if (timeCutoffMs > 0 && i.lastOccurredAtMs < timeCutoffMs) return false;
      if (instrumentFilter !== 'ALL' && !i.affectedTarget.toUpperCase().includes(instrumentFilter.toUpperCase())) return false;
      return true;
    });
  }, [health, workspaceMode, moduleFilter, severityFilter, issueStatusFilter, timeCutoffMs, instrumentFilter]);

  const filteredPositions = useMemo(() => {
    const list = positionValidation?.reports || [];
    return list.filter((p) => {
      if (p.mode !== workspaceMode) return false;
      if (instrumentFilter !== 'ALL' && p.symbol !== instrumentFilter) return false;
      if (strategyFilter !== 'ALL' && p.strategyName !== strategyFilter) return false;
      return true;
    });
  }, [positionValidation, workspaceMode, instrumentFilter, strategyFilter]);

  const filteredOpportunities = useMemo(() => {
    const list = marketScanner?.opportunities || [];
    return list.filter((o) => {
      if (instrumentFilter !== 'ALL' && o.instrument !== instrumentFilter) return false;
      return true;
    });
  }, [marketScanner, instrumentFilter]);

  const filteredRecommendations = useMemo(() => {
    const list = recommendations?.recommendations || [];
    return list.filter((r) => {
      if (r.mode !== workspaceMode && r.mode !== 'SHARED') return false;
      if (timeCutoffMs > 0 && r.updatedAtMs < timeCutoffMs) return false;
      return true;
    });
  }, [recommendations, workspaceMode, timeCutoffMs]);

  const handleQuickClick = async (id: string, query: string, label: string) => {
    setQuickBusyId(id);
    try {
      const res = await onRunQuickAction(query, label);
      if (res) {
        setQuickResult({ label, data: res });
      }
    } finally {
      setQuickBusyId(null);
    }
  };

  return (
    <div className="flex-1 overflow-y-auto px-3.5 py-3 space-y-3 scrollbar-thin">
      {/* Workspace Header & Live/Paper Switch */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="text-[12.5px] font-semibold text-[#E2E8F0]">Global Intelligence Workspace</div>
          <div className="text-[10.5px] text-[#94A3B8] tabular-nums">
            {workspaceMode} context · Updated {formatClock(health?.lastSuccessfulMonitorAtMs)} · {formatFreshness(health?.lastSuccessfulMonitorAtMs)}
          </div>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          <div className="flex items-center rounded-md border border-[#23324B] bg-[#0A101D] p-0.5">
            {(['PAPER', 'LIVE'] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => onWorkspaceModeChange(m)}
                className={`px-2 py-1 text-[10px] font-mono font-semibold rounded cursor-pointer transition whitespace-nowrap ${
                  workspaceMode === m ? 'bg-[#141E30] text-[#38BDF8]' : 'text-[#94A3B8] hover:text-[#E2E8F0]'
                }`}
              >
                {m}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={() => setShowFilters((v) => !v)}
            aria-label="Toggle filters"
            className={`inline-flex items-center gap-1 rounded-md border px-2 py-1.5 text-[10.5px] font-medium cursor-pointer transition whitespace-nowrap ${
              showFilters
                ? 'border-[#38BDF8]/50 bg-[#141E30] text-[#38BDF8]'
                : 'border-[#23324B] bg-[#141E30] text-[#94A3B8] hover:text-[#E2E8F0]'
            }`}
          >
            <SlidersHorizontal className="w-3 h-3" />
            Filter
          </button>
          <button
            type="button"
            onClick={onRefreshAll}
            disabled={isLoading}
            className="inline-flex items-center gap-1 rounded-md border border-[#23324B] bg-[#141E30] hover:bg-[#1B283E] px-2 py-1.5 text-[10.5px] font-medium text-[#E2E8F0] cursor-pointer disabled:opacity-50 whitespace-nowrap"
          >
            <RefreshCw className={`w-3 h-3 ${isLoading ? 'animate-spin' : ''}`} />
            Sync
          </button>
        </div>
      </div>

      {/* Collapsible Multi-Dimensional Filter Bar */}
      {showFilters && (
        <div className="rounded-md border border-[#23324B] bg-[#0A101D] p-2.5 grid grid-cols-2 sm:grid-cols-3 gap-2 text-[10.5px]">
          <label className="space-y-0.5">
            <span className="text-[#94A3B8]">Module</span>
            <select
              value={moduleFilter}
              onChange={(e) => setModuleFilter(e.target.value as any)}
              className="w-full rounded border border-[#23324B] bg-[#141E30] px-1.5 py-1 text-[#E2E8F0]"
            >
              <option value="ALL">All Modules</option>
              <option value="BACKEND">Backend API</option>
              <option value="FRONTEND">Frontend UI</option>
              <option value="MARKET_DATA">Market Data</option>
              <option value="TRADING_INFRA">Execution / Worker</option>
              <option value="DATA_INTEGRITY">Data Integrity</option>
            </select>
          </label>
          <label className="space-y-0.5">
            <span className="text-[#94A3B8]">Severity</span>
            <select
              value={severityFilter}
              onChange={(e) => setSeverityFilter(e.target.value as any)}
              className="w-full rounded border border-[#23324B] bg-[#141E30] px-1.5 py-1 text-[#E2E8F0]"
            >
              <option value="ALL">All Severities</option>
              <option value="CRITICAL">Critical</option>
              <option value="HIGH">High</option>
              <option value="MEDIUM">Medium</option>
              <option value="LOW">Low</option>
            </select>
          </label>
          <label className="space-y-0.5">
            <span className="text-[#94A3B8]">Issue Status</span>
            <select
              value={issueStatusFilter}
              onChange={(e) => setIssueStatusFilter(e.target.value as any)}
              className="w-full rounded border border-[#23324B] bg-[#141E30] px-1.5 py-1 text-[#E2E8F0]"
            >
              <option value="OPEN">Open / Investigating</option>
              <option value="RESOLVED">Resolved / Dismissed</option>
              <option value="ALL">All Statuses</option>
            </select>
          </label>
          <label className="space-y-0.5">
            <span className="text-[#94A3B8]">Time Range</span>
            <select
              value={timeRange}
              onChange={(e) => setTimeRange(e.target.value as any)}
              className="w-full rounded border border-[#23324B] bg-[#141E30] px-1.5 py-1 text-[#E2E8F0]"
            >
              <option value="ALL">All Time</option>
              <option value="1H">Last 1 Hour</option>
              <option value="24H">Last 24 Hours</option>
              <option value="7D">Last 7 Days</option>
            </select>
          </label>
          <label className="space-y-0.5">
            <span className="text-[#94A3B8]">Instrument</span>
            <select
              value={instrumentFilter}
              onChange={(e) => setInstrumentFilter(e.target.value)}
              className="w-full rounded border border-[#23324B] bg-[#141E30] px-1.5 py-1 text-[#E2E8F0]"
            >
              {instrumentOptions.map((sym) => (
                <option key={sym} value={sym}>{sym === 'ALL' ? 'All Instruments' : sym}</option>
              ))}
            </select>
          </label>
          <label className="space-y-0.5">
            <span className="text-[#94A3B8]">Strategy</span>
            <select
              value={strategyFilter}
              onChange={(e) => setStrategyFilter(e.target.value)}
              className="w-full rounded border border-[#23324B] bg-[#141E30] px-1.5 py-1 text-[#E2E8F0]"
            >
              {STRATEGY_FILTER_OPTIONS.map((st) => (
                <option key={st} value={st}>{st === 'ALL' ? 'All Strategies' : st}</option>
              ))}
            </select>
          </label>
        </div>
      )}

      {error && (
        <div className="rounded-md border border-[#23324B] bg-[#141E30] px-3 py-2 text-[11px] text-[#F87171] flex items-start gap-2">
          <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* Quick Intelligence Actions (routed via Orchestrator) */}
      <div className="space-y-1.5">
        <div className="text-[10.5px] font-medium text-[#94A3B8] px-0.5">Quick Intelligence Actions</div>
        <div className="flex flex-wrap gap-1.5">
          {QUICK_ACTIONS.map((qa) => (
            <button
              key={qa.id}
              type="button"
              disabled={quickBusyId !== null}
              onClick={() => handleQuickClick(qa.id, qa.query, qa.label)}
              className="rounded-md border border-[#23324B] bg-[#141E30] hover:bg-[#1B283E] hover:text-[#38BDF8] px-2.5 py-1.5 text-[10.5px] font-medium text-[#E2E8F0] transition cursor-pointer disabled:opacity-50 whitespace-nowrap"
            >
              {quickBusyId === qa.id ? 'Running…' : qa.label}
            </button>
          ))}
        </div>
        {quickResult && (
          <div className="rounded-md border border-[#23324B] bg-[#0A101D] p-2.5 space-y-1 text-[10.5px]">
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold text-[#38BDF8]">{quickResult.label}</span>
              <span className="font-mono text-[9.5px] text-[#94A3B8]">
                {quickResult.data.mode} · {formatClock(quickResult.data.completedAtMs)}
              </span>
            </div>
            <div className="text-[#E2E8F0]">{quickResult.data.answerSummary}</div>
            {quickResult.data.keyFindings.length > 0 && (
              <div className="space-y-0.5 text-[#94A3B8] pt-0.5">
                {quickResult.data.keyFindings.map((f, idx) => (
                  <div key={idx}>• {f}</div>
                ))}
              </div>
            )}
            <div className="text-[9.5px] font-mono text-[#94A3B8]/80 pt-0.5">
              Sources: {quickResult.data.servicesConsulted.join(', ')} · Advisory only
            </div>
          </div>
        )}
      </div>

      {/* Section 1: System Health */}
      <section className="rounded-md border border-[#23324B] bg-[#141E30] p-3 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-[11.5px] font-semibold text-[#E2E8F0]">
            <Activity className="w-3.5 h-3.5 text-[#38BDF8]" />
            <span>1. System Health</span>
          </div>
          <button
            type="button"
            onClick={() => onNavigateTab('HEALTH')}
            className="inline-flex items-center gap-0.5 text-[10px] text-[#38BDF8] hover:underline cursor-pointer"
          >
            Details <ArrowUpRight className="w-3 h-3" />
          </button>
        </div>
        {!health ? (
          <div className="text-[10.5px] text-[#94A3B8]">
            {isLoading ? 'Loading backend health telemetry…' : 'Sync to retrieve live system health.'}
          </div>
        ) : (
          <>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 border-t border-[#23324B] pt-2 text-[10.5px]">
              <div>
                <div className="text-[#94A3B8]">Overall</div>
                <div className={`font-mono font-semibold tabular-nums ${statusTone(health.overallStatus)}`}>
                  {health.overallStatus}
                </div>
              </div>
              <div>
                <div className="text-[#94A3B8]">Services</div>
                <div className="font-mono font-semibold tabular-nums text-[#E2E8F0]">
                  {health.healthyServicesCount} OK · {health.degradedServicesCount} Deg
                </div>
              </div>
              <div>
                <div className="text-[#94A3B8]">Critical</div>
                <div className={`font-mono font-semibold tabular-nums ${health.issueCounts.critical > 0 ? 'text-[#F87171]' : 'text-[#10B981]'}`}>
                  {health.issueCounts.critical}
                </div>
              </div>
              <div>
                <div className="text-[#94A3B8]">{workspaceMode} Worker</div>
                <div className={`font-mono font-semibold tabular-nums ${modeSummary?.worker.isStale ? 'text-[#F87171]' : 'text-[#10B981]'}`}>
                  {modeSummary?.worker.engineStatus || 'UNKNOWN'}
                </div>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] text-[#94A3B8] border-t border-[#23324B] pt-1.5 font-mono tabular-nums">
              <span>API Err: {health.backendProcess.apiErrorRatePct ?? 0}%</span>
              <span>· P95: {health.backendProcess.apiP95LatencyMs ?? '—'}ms</span>
              <span>· Feeds: {health.marketDataBySymbol.filter((m) => m.status === 'HEALTHY').length}/{health.marketDataBySymbol.length} healthy</span>
              <span>· Source: GlobalHealthMonitor</span>
            </div>
          </>
        )}
      </section>

      {/* Section 2: Open Issues */}
      <section className="rounded-md border border-[#23324B] bg-[#141E30] p-3 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11.5px] font-semibold text-[#E2E8F0]">
            2. Open Issues ({filteredIssues.length})
          </span>
          <button
            type="button"
            onClick={() => onNavigateTab('QA')}
            className="inline-flex items-center gap-0.5 text-[10px] text-[#38BDF8] hover:underline cursor-pointer"
          >
            QA &amp; RCA <ArrowUpRight className="w-3 h-3" />
          </button>
        </div>
        {filteredIssues.length === 0 ? (
          <div className="text-[10.5px] text-[#94A3B8] border-t border-[#23324B] pt-2 flex items-center gap-1.5">
            <CheckCircle2 className="w-3.5 h-3.5 text-[#10B981] shrink-0" />
            <span>No matching issues for {workspaceMode} under current filters.</span>
          </div>
        ) : (
          <div className="divide-y divide-[#23324B] border-t border-[#23324B]">
            {filteredIssues.slice(0, 6).map((iss) => {
              const isExp = expandedIssueId === iss.id;
              return (
                <div key={iss.id} className="py-2 space-y-1">
                  <button
                    type="button"
                    onClick={() => setExpandedIssueId(isExp ? null : iss.id)}
                    className="w-full text-left flex items-start justify-between gap-2 cursor-pointer"
                  >
                    <div className="min-w-0">
                      <div className="font-mono text-[10px]">
                        <span className={statusTone(iss.severity)}>{iss.severity}</span>
                        <span className="text-[#94A3B8]">
                          {' '}· {iss.confirmedFault ? 'CONFIRMED' : 'SUSPECTED'} · {iss.status} · {iss.mode}
                        </span>
                      </div>
                      <div className="text-[11px] text-[#E2E8F0] leading-snug">{iss.affectedTarget}</div>
                    </div>
                    {isExp ? <ChevronUp className="w-3.5 h-3.5 text-[#94A3B8] shrink-0" /> : <ChevronDown className="w-3.5 h-3.5 text-[#94A3B8] shrink-0" />}
                  </button>
                  {isExp && (
                    <div className="text-[10.5px] text-[#94A3B8] space-y-0.5 pl-0.5">
                      <div>{iss.description}</div>
                      <div className="font-mono text-[10px] tabular-nums">
                        Freq: {iss.frequency}x · First: {formatClock(iss.firstOccurredAtMs)} · Last: {formatClock(iss.lastOccurredAtMs)}
                      </div>
                      <div><span className="text-[#E2E8F0]">Diagnostic:</span> {iss.errorDetails}</div>
                      <div><span className="text-[#E2E8F0]">Suggested fix:</span> {iss.suggestedFix}</div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Section 3: Position Reviews */}
      <section className="rounded-md border border-[#23324B] bg-[#141E30] p-3 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11.5px] font-semibold text-[#E2E8F0]">
            3. Position Reviews ({filteredPositions.length})
          </span>
          <button
            type="button"
            onClick={() => onNavigateTab('POSITIONS')}
            className="inline-flex items-center gap-0.5 text-[10px] text-[#38BDF8] hover:underline cursor-pointer"
          >
            Validate <ArrowUpRight className="w-3 h-3" />
          </button>
        </div>
        {filteredPositions.length === 0 ? (
          <div className="text-[10.5px] text-[#94A3B8] border-t border-[#23324B] pt-2">
            No open {workspaceMode} positions match the current filters.
          </div>
        ) : (
          <div className="divide-y divide-[#23324B] border-t border-[#23324B]">
            {filteredPositions.map((p) => (
              <div key={p.positionId} className="py-2 space-y-1 text-[10.5px]">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium text-[#E2E8F0]">
                    {p.symbol} · {p.direction} · {p.mode}
                  </span>
                  <span className={`font-mono font-semibold tabular-nums ${statusTone(p.status)}`}>
                    {p.status}
                  </span>
                </div>
                <div className="text-[#94A3B8] font-mono tabular-nums text-[10px]">
                  {p.strategyName} · P&amp;L {p.unrealizedPnlUsd !== null ? `$${p.unrealizedPnlUsd.toFixed(2)}` : '—'} · SL {p.activeStopLoss ?? 'None'} · ExchSL {p.exchangeSlStatus} · Ladder S{p.profitLadderStage}
                </div>
                <div className="text-[9.5px] text-[#94A3B8]/80 font-mono tabular-nums">
                  Validated {formatClock(p.evaluatedAtMs)} · {formatFreshness(p.evaluatedAtMs)} · Source: PositionValidationEngine
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Section 4: Market Intelligence */}
      <section className="rounded-md border border-[#23324B] bg-[#141E30] p-3 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11.5px] font-semibold text-[#E2E8F0]">4. Market Intelligence</span>
          <button
            type="button"
            onClick={() => onNavigateTab('EVENTS')}
            className="inline-flex items-center gap-0.5 text-[10px] text-[#38BDF8] hover:underline cursor-pointer"
          >
            Events &amp; News <ArrowUpRight className="w-3 h-3" />
          </button>
        </div>
        <div className="grid grid-cols-2 gap-2 border-t border-[#23324B] pt-2 text-[10.5px]">
          <div>
            <div className="text-[#94A3B8]">Opportunities</div>
            <div className="font-mono font-semibold tabular-nums text-[#E2E8F0]">
              {marketScanner ? `${filteredOpportunities.length} active` : 'Pending sync'}
            </div>
          </div>
          <div>
            <div className="text-[#94A3B8]">Upcoming Macro</div>
            <div className="font-mono font-semibold tabular-nums text-[#E2E8F0]">
              {eventsData ? `${eventsData.economicCalendar.length} tracked (IST)` : 'Pending sync'}
            </div>
          </div>
          <div>
            <div className="text-[#94A3B8]">Crypto News</div>
            <div className="font-mono font-semibold tabular-nums text-[#E2E8F0]">
              {eventsData ? `${eventsData.cryptoEvents.length} verified` : 'Pending sync'}
            </div>
          </div>
          <div>
            <div className="text-[#94A3B8]">Active Alerts</div>
            <div className={`font-mono font-semibold tabular-nums ${(eventsData?.alerts.length || 0) > 0 ? 'text-[#F59E0B]' : 'text-[#E2E8F0]'}`}>
              {eventsData ? eventsData.alerts.length : '—'}
            </div>
          </div>
        </div>
        {eventsData?.economicCalendar[0] && (
          <div className="text-[10.5px] text-[#94A3B8] border-t border-[#23324B] pt-1.5">
            Next event: <span className="text-[#E2E8F0]">{eventsData.economicCalendar[0].title}</span> · {eventsData.economicCalendar[0].scheduledIst}
          </div>
        )}
      </section>

      {/* Section 5: Recommendations & Approvals */}
      <section className="rounded-md border border-[#23324B] bg-[#141E30] p-3 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11.5px] font-semibold text-[#E2E8F0]">
            5. Recommendations ({filteredRecommendations.length})
          </span>
          <button
            type="button"
            onClick={() => onNavigateTab('CONTROL')}
            className="inline-flex items-center gap-0.5 text-[10px] text-[#38BDF8] hover:underline cursor-pointer"
          >
            Approvals <ArrowUpRight className="w-3 h-3" />
          </button>
        </div>
        {!recommendations ? (
          <div className="text-[10.5px] text-[#94A3B8] border-t border-[#23324B] pt-2">
            Sync to load evidence-based recommendations and pending approvals.
          </div>
        ) : (
          <div className="divide-y divide-[#23324B] border-t border-[#23324B]">
            <div className="py-1.5 text-[10px] font-mono text-[#94A3B8] tabular-nums">
              Pending Approvals: {recommendations.pendingApprovals.filter((a) => a.status === 'PENDING_APPROVAL').length} · QA Self-Audit: {qaReport?.selfAudit.overallReady ? 'READY' : 'CAVEATS'} · Source: RecommendationEngine
            </div>
            {filteredRecommendations.slice(0, 4).map((r) => (
              <div key={r.id} className="py-2 space-y-0.5 text-[10.5px]">
                <div className="font-medium text-[#E2E8F0]">{r.identifiedIssue}</div>
                <div className="text-[#94A3B8] line-clamp-2">{r.supportingEvidence}</div>
                <div className="font-mono text-[9.5px] text-[#38BDF8]">
                  {r.priority} · {r.domain} · {r.mode}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
};

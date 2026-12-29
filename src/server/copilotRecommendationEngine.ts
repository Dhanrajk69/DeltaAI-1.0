import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type { GlobalApplicationHealthSnapshot } from '../types/copilotHealth';
import type {
  ActionApprovalRequest,
  AuthorizationLevelSpec,
  CopilotRecommendation,
  GatewayActionAuditEntry,
  GatewayToolDefinition,
  Part6RecommendationsPayload,
  PermittedGatewayToolId,
  RestrictedOperationId,
  StrategyPerformanceRow,
  SystemOptimizationSnapshot,
} from '../types/copilotGovernance';

const MIN_STRATEGY_SAMPLE_SIZE = 10;
const APPROVAL_TTL_MS = 15 * 60 * 1000;
const MAX_AUDIT_ENTRIES = 200;
const MAX_PENDING_APPROVALS = 40;
const SECRET_PATTERN = /(AIza[0-9A-Za-z_-]{20,}|sk-[0-9A-Za-z_-]{16,}|Bearer\s+[A-Za-z0-9._-]{16,})/gi;

function scrub(val: unknown, maxLen = 300): string {
  const s = String(val ?? '').replace(SECRET_PATTERN, '[REDACTED]').trim();
  return s.length > maxLen ? `${s.slice(0, maxLen)}…` : s;
}

export const AUTHORIZATION_LEVEL_SPECS: AuthorizationLevelSpec[] = [
  {
    level: 'OBSERVE',
    rank: 1,
    title: 'Level 1 — Observe',
    allowedActions: [
      'Read application status, telemetry, and logs',
      'Read market data, positions, orders, and strategy configurations',
      'Read diagnostic snapshots',
    ],
    enforcedGuardrail: 'Strictly read-only; zero state changes permitted.',
  },
  {
    level: 'ANALYZE',
    rank: 2,
    title: 'Level 2 — Analyze',
    allowedActions: [
      'Validate open positions and calculations',
      'Compare application vs exchange state',
      'Diagnose errors and correlate root causes',
      'Run read-only diagnostics',
    ],
    enforcedGuardrail: 'Read-only evaluation; Live and Paper strictly isolated.',
  },
  {
    level: 'RECOMMEND',
    rank: 3,
    title: 'Level 3 — Recommend',
    allowedActions: [
      'Suggest configuration, reliability, or UX improvements',
      'Recommend bug fixes and regression tests',
      'Propose strategy research backed by real closed trades',
    ],
    enforcedGuardrail: 'Never modifies code, strategy weights, or live configuration.',
  },
  {
    level: 'ACT_WITH_APPROVAL',
    rank: 4,
    title: 'Level 4 — Act With Approval',
    allowedActions: [
      'Run a read-only diagnostic check',
      'Generate a diagnostic/system report',
      'Refresh a non-critical external events cache',
      'Run an approved read-only reconciliation audit',
      'Update Copilot non-trading monitoring intervals',
    ],
    enforcedGuardrail: 'Requires explicit confirmation after displaying exact action & impact. Audit-logged.',
  },
];

export const RESTRICTED_OPERATIONS: Array<{
  id: RestrictedOperationId;
  reason: string;
  blockedAutonomously: true;
}> = [
  { id: 'PLACE_OR_CLOSE_LIVE_ORDER', reason: 'Copilot has zero order execution authority.', blockedAutonomously: true },
  { id: 'MODIFY_EXCHANGE_PROTECTIVE_ORDER', reason: 'Exchange-side protective orders are owned solely by execution safety engines.', blockedAutonomously: true },
  { id: 'CHANGE_SL_OR_TP', reason: 'Stop-loss and take-profit levels cannot be changed by Copilot.', blockedAutonomously: true },
  { id: 'CHANGE_POSITION_SIZE', reason: 'Position sizing is governed solely by Trading Intelligence & Risk Engine.', blockedAutonomously: true },
  { id: 'CHANGE_RISK_LIMITS', reason: 'Risk limits require direct operator action in Risk Controls.', blockedAutonomously: true },
  { id: 'MODIFY_KILL_SWITCH', reason: 'Kill Switch cannot be disabled or overridden by Copilot.', blockedAutonomously: true },
  { id: 'CHANGE_EXCHANGE_API_PERMISSIONS', reason: 'Exchange credentials and permissions remain strictly external.', blockedAutonomously: true },
  { id: 'BYPASS_GATE_OR_RISK_ENGINE', reason: 'Gate checks and Risk Engine are always authoritative.', blockedAutonomously: true },
  { id: 'DEPLOY_TRADING_CODE', reason: 'Copilot never edits or deploys trading engine code.', blockedAutonomously: true },
  { id: 'MODIFY_AUTOPILOT_AUTHORITY', reason: 'Auto-Pilot boundaries cannot be changed by Copilot.', blockedAutonomously: true },
];

const RESTRICTED_OP_SET = new Set<string>(RESTRICTED_OPERATIONS.map((r) => r.id));

export const PERMITTED_GATEWAY_TOOLS: GatewayToolDefinition[] = [
  {
    toolId: 'RUN_DIAGNOSTIC_CHECK',
    title: 'Run diagnostic check',
    description: 'Runs a read-only backend QA and telemetry self-check for the selected execution mode.',
    requiredLevel: 'ACT_WITH_APPROVAL',
    modeAware: true,
    expectedImpact: 'Reads current health, math checks, and mode isolation. Zero trading or order impact.',
    inputSchemaSummary: '{ mode: "LIVE" | "PAPER" }',
    isNonTradingOnly: true,
  },
  {
    toolId: 'GENERATE_SYSTEM_REPORT',
    title: 'Generate system report',
    description: 'Builds a timestamped JSON/summary snapshot of system health, QA checks, and strategy metrics.',
    requiredLevel: 'ACT_WITH_APPROVAL',
    modeAware: true,
    expectedImpact: 'Writes a bounded read-only report snapshot to Copilot storage and returns summary counts.',
    inputSchemaSummary: '{ mode: "LIVE" | "PAPER", includeEvents?: boolean }',
    isNonTradingOnly: true,
  },
  {
    toolId: 'REFRESH_EVENTS_CACHE',
    title: 'Refresh events cache',
    description: 'Forces a fresh fetch of external macro calendar and crypto news RSS feeds.',
    requiredLevel: 'ACT_WITH_APPROVAL',
    modeAware: true,
    expectedImpact: 'Refreshes non-critical external market intelligence cache only. Does not affect trading feeds.',
    inputSchemaSummary: '{ mode: "LIVE" | "PAPER" }',
    isNonTradingOnly: true,
  },
  {
    toolId: 'RUN_READONLY_RECONCILIATION_AUDIT',
    title: 'Run read-only reconciliation audit',
    description: 'Compares application positions and protective stop metadata against current snapshots without placing orders.',
    requiredLevel: 'ACT_WITH_APPROVAL',
    modeAware: true,
    expectedImpact: 'Strictly read-only comparison; logs discrepancies for operator review.',
    inputSchemaSummary: '{ mode: "LIVE" | "PAPER" }',
    isNonTradingOnly: true,
  },
  {
    toolId: 'UPDATE_COPILOT_MONITOR_INTERVALS',
    title: 'Update monitor intervals',
    description: 'Adjusts background Copilot monitoring job cadences within safe non-blocking bounds.',
    requiredLevel: 'ACT_WITH_APPROVAL',
    modeAware: false,
    expectedImpact: 'Updates Copilot observer scheduler intervals only. Trading loops remain untouched.',
    inputSchemaSummary: '{ syncHealthIntervalMs?: 30000..600000, positionValidationIntervalMs?: 60000..1800000, appDiagnosticsIntervalMs?: 300000..3600000 }',
    isNonTradingOnly: true,
  },
];

const PERMITTED_TOOL_MAP = new Map<string, GatewayToolDefinition>(
  PERMITTED_GATEWAY_TOOLS.map((t) => [t.toolId, t])
);

function normalizeStrategyBucket(raw?: unknown): { key: string; label: string } {
  const s = String(raw || '').toUpperCase();
  if (s.includes('OPT') || s.includes('CONDOR') || s.includes('THETA') || s.includes('STRADDLE') || s.includes('SPREAD')) {
    return { key: 'OPTIONS_LAB', label: 'Options Lab' };
  }
  if (s.includes('MICRO') || s.includes('15')) {
    return { key: 'MICRO_15', label: '$15 Micro' };
  }
  if (s.includes('PA_SNIPER') || s.includes('PA SNIPER') || s.includes('SNAP') || s.includes('25')) {
    return { key: 'SNAP_25', label: '$25 PA SNIPER' };
  }
  if (s.includes('SWING') || s.includes('50')) {
    return { key: 'SWING_50', label: '$50 Swing' };
  }
  if (s.includes('FVG') || s.includes('SMC')) {
    return { key: 'SMC_FVG', label: 'SMC FVG Sweep' };
  }
  return { key: s || 'UNCLASSIFIED', label: raw ? String(raw) : 'Unclassified' };
}

function getTradeNetPnl(t: any): number {
  const candidates = [t?.netPnl, t?.net_pnl, t?.realizedPnl, t?.realized_pnl, t?.pnl];
  for (const c of candidates) {
    const n = Number(c);
    if (Number.isFinite(n)) return n;
  }
  return 0;
}

function getTradeFees(t: any): number {
  const candidates = [t?.totalFees, t?.fees, t?.commission, t?.fee];
  for (const c of candidates) {
    const n = Number(c);
    if (Number.isFinite(n) && n >= 0) return n;
  }
  return 0;
}

function getTradeHoldingMinutes(t: any): number | null {
  const opened = Number(t?.openedAt ?? t?.entryTime ?? t?.opened_at_ms ?? 0);
  const closed = Number(t?.closedAt ?? t?.exitTime ?? t?.closed_at_ms ?? 0);
  if (opened > 0 && closed > opened) {
    return (closed - opened) / 60_000;
  }
  const durMin = Number(t?.holdingMinutes ?? t?.durationMinutes ?? NaN);
  return Number.isFinite(durMin) && durMin >= 0 ? durMin : null;
}

/**
 * Pure strategy performance calculator.
 * Uses ONLY actual closed trades for the specified mode (never combines PAPER and LIVE).
 */
export function computeStrategyPerformanceByMode(
  mode: 'LIVE' | 'PAPER',
  closedTrades: any[],
  minSample = MIN_STRATEGY_SAMPLE_SIZE
): StrategyPerformanceRow[] {
  const strictModeTrades = (Array.isArray(closedTrades) ? closedTrades : []).filter((t) => {
    if (!t || typeof t !== 'object') return false;
    const recMode = String(t.mode || '').toUpperCase();
    if (recMode === 'LIVE' || recMode === 'PAPER') return recMode === mode;
    // Reject ambiguous mode records in LIVE mode to prevent Paper contamination
    return mode === 'PAPER' ? Boolean(t.isPaper || String(t.id || '').includes('paper')) : false;
  });

  const groups = new Map<string, { label: string; trades: any[] }>();
  for (const t of strictModeTrades) {
    const { key, label } = normalizeStrategyBucket(t.ownerStrategyId || t.strategy || t.strategyId || t.contract_type);
    const existing = groups.get(key) || { label, trades: [] };
    existing.trades.push(t);
    groups.set(key, existing);
  }

  const rows: StrategyPerformanceRow[] = [];
  for (const [strategyKey, group] of groups.entries()) {
    const list = [...group.trades].sort(
      (a, b) => Number(a?.closedAt || 0) - Number(b?.closedAt || 0)
    );
    const pnls = list.map(getTradeNetPnl);
    const wins = pnls.filter((v) => v > 0);
    const losses = pnls.filter((v) => v < 0);
    const grossWin = wins.reduce((s, v) => s + v, 0);
    const grossLossAbs = Math.abs(losses.reduce((s, v) => s + v, 0));
    const netPnlAfterFeesUsd = +pnls.reduce((s, v) => s + v, 0).toFixed(2);
    const totalFeesUsd = +list.reduce((s, t) => s + getTradeFees(t), 0).toFixed(2);

    // Peak-to-trough max drawdown on chronological cumulative net P&L
    let peak = 0;
    let cum = 0;
    let maxDd = 0;
    for (const p of pnls) {
      cum += p;
      if (cum > peak) peak = cum;
      const dd = peak - cum;
      if (dd > maxDd) maxDd = dd;
    }

    const slipValues = list
      .map((t) => Number(t?.slippagePct ?? t?.slippage_pct ?? NaN))
      .filter((v) => Number.isFinite(v));
    const holdValues = list
      .map(getTradeHoldingMinutes)
      .filter((v): v is number => v !== null);

    const calcSide = (sideTarget: 'LONG' | 'SHORT') => {
      const subset = list.filter((t) => String(t?.side || '').toUpperCase() === sideTarget);
      const sPnls = subset.map(getTradeNetPnl);
      const sWins = sPnls.filter((v) => v > 0).length;
      return {
        trades: subset.length,
        netPnlUsd: +sPnls.reduce((s, v) => s + v, 0).toFixed(2),
        winRatePct: subset.length > 0 ? +((sWins / subset.length) * 100).toFixed(1) : null,
      };
    };

    const aggregateBy = (fieldFn: (t: any) => string) => {
      const map = new Map<string, { trades: number; net: number }>();
      for (const t of list) {
        const k = fieldFn(t);
        const cur = map.get(k) || { trades: 0, net: 0 };
        cur.trades += 1;
        cur.net += getTradeNetPnl(t);
        map.set(k, cur);
      }
      return Array.from(map.entries())
        .map(([k, v]) => ({ key: k, trades: v.trades, netPnlUsd: +v.net.toFixed(2) }))
        .sort((a, b) => b.trades - a.trades)
        .slice(0, 6);
    };

    const sufficientSample = list.length >= minSample;
    rows.push({
      strategyKey,
      strategyLabel: group.label,
      mode,
      closedTrades: list.length,
      sufficientSample,
      sampleWarning: sufficientSample
        ? null
        : `Insufficient sample (${list.length}/${minSample} closed ${mode} trades). Do not infer improvements yet.`,
      winCount: wins.length,
      lossCount: losses.length,
      winRatePct: list.length > 0 ? +((wins.length / list.length) * 100).toFixed(1) : null,
      avgWinUsd: wins.length > 0 ? +(grossWin / wins.length).toFixed(2) : null,
      avgLossUsd: losses.length > 0 ? +(-grossLossAbs / losses.length).toFixed(2) : null,
      profitFactor: grossLossAbs > 0 ? +(grossWin / grossLossAbs).toFixed(2) : wins.length > 0 ? null : 0,
      netPnlAfterFeesUsd,
      totalFeesUsd,
      avgSlippagePct:
        slipValues.length > 0
          ? +(slipValues.reduce((s, v) => s + v, 0) / slipValues.length).toFixed(4)
          : null,
      maxDrawdownUsd: +maxDd.toFixed(2),
      avgHoldingMinutes:
        holdValues.length > 0
          ? +(holdValues.reduce((s, v) => s + v, 0) / holdValues.length).toFixed(1)
          : null,
      longStats: calcSide('LONG'),
      shortStats: calcSide('SHORT'),
      byRegime: aggregateBy((t) => String(t?.marketRegime || t?.regime || 'UNRECORDED')).map((x) => ({
        regime: x.key,
        trades: x.trades,
        netPnlUsd: x.netPnlUsd,
      })),
      byTimeframe: aggregateBy((t) => String(t?.timeframe || t?.entryTimeframe || 'UNRECORDED')).map((x) => ({
        timeframe: x.key,
        trades: x.trades,
        netPnlUsd: x.netPnlUsd,
      })),
      bySignalQualityBucket: aggregateBy((t) => {
        const sq = Number(t?.signalQualityScore ?? t?.signalScore ?? NaN);
        if (!Number.isFinite(sq)) return 'UNRECORDED';
        if (sq >= 80) return '80–100';
        if (sq >= 65) return '65–79';
        return '<65';
      }).map((x) => ({ bucket: x.key, trades: x.trades, netPnlUsd: x.netPnlUsd })),
    });
  }

  return rows.sort((a, b) => b.closedTrades - a.closedTrades);
}

export function buildSystemOptimizationSnapshot(params: {
  health: GlobalApplicationHealthSnapshot;
  wsConnected: boolean;
  wsClientCount: number;
  backgroundFailedJobs: number;
}): SystemOptimizationSnapshot {
  const { health, wsConnected, wsClientCount, backgroundFailedJobs } = params;
  const bp = health.backendProcess;
  const heapUtilPct = bp.heapTotalMb > 0 ? +((bp.heapUsedMb / bp.heapTotalMb) * 100).toFixed(1) : 0;
  const observations: string[] = [];

  if ((bp.apiP95LatencyMs || 0) > 1200) {
    observations.push(`Elevated API P95 latency (${bp.apiP95LatencyMs}ms); inspect slow REST endpoints and cache reuse.`);
  }
  if ((bp.apiErrorRatePct || 0) >= 2) {
    observations.push(`API error rate is ${bp.apiErrorRatePct}% (${bp.apiFailedRequests}/${bp.apiTotalRequests} requests).`);
  }
  if (bp.apiRateLimitedCount > 0) {
    observations.push(`${bp.apiRateLimitedCount} HTTP 429 rate-limit hit(s) observed; check polling frequency.`);
  }
  if ((bp.eventLoopLagP95Ms || 0) > 100) {
    observations.push(`Event-loop lag P95 at ${bp.eventLoopLagP95Ms}ms; offload heavy synchronous scans or archive parsing.`);
  }
  if (heapUtilPct >= 85) {
    observations.push(`Node heap utilization at ${heapUtilPct}% (${bp.heapUsedMb}MB / ${bp.heapTotalMb}MB).`);
  }
  if (!wsConnected) {
    observations.push('Upstream market WebSocket is disconnected; REST fallback pressure may rise.');
  }
  if (backgroundFailedJobs > 0) {
    observations.push(`${backgroundFailedJobs} Copilot monitoring job(s) failed their last run.`);
  }
  if (observations.length === 0) {
    observations.push('No acute backend latency, memory, or rate-limit bottlenecks detected in the current window.');
  }

  const pollingPressure: SystemOptimizationSnapshot['pollingPressure'] =
    bp.apiTotalRequests === 0
      ? 'UNKNOWN'
      : bp.apiRateLimitedCount > 0 || (bp.apiP95LatencyMs || 0) > 2500
      ? 'HIGH'
      : (bp.apiP95LatencyMs || 0) > 1200
      ? 'MODERATE'
      : 'LOW';

  return {
    evaluatedAtMs: Date.now(),
    apiAvgLatencyMs: bp.apiAvgLatencyMs,
    apiP95LatencyMs: bp.apiP95LatencyMs,
    apiErrorRatePct: bp.apiErrorRatePct,
    apiRateLimitedCount: bp.apiRateLimitedCount,
    apiTotalRequests: bp.apiTotalRequests,
    wsConnected,
    wsClientCount,
    eventLoopLagP95Ms: bp.eventLoopLagP95Ms,
    memoryRssMb: bp.memoryRssMb,
    heapUsedMb: bp.heapUsedMb,
    heapTotalMb: bp.heapTotalMb,
    heapUtilizationPct: heapUtilPct,
    liveWorkerCycleMs: health.liveSummary.worker.lastCycleDurationMs,
    paperWorkerCycleMs: health.paperSummary.worker.lastCycleDurationMs,
    backgroundFailedJobs,
    pollingPressure,
    observations,
  };
}

function generateEvidenceRecommendations(params: {
  mode: 'LIVE' | 'PAPER';
  health: GlobalApplicationHealthSnapshot;
  opt: SystemOptimizationSnapshot;
  strategyRows: StrategyPerformanceRow[];
  nowMs: number;
}): CopilotRecommendation[] {
  const { mode, health, opt, strategyRows, nowMs } = params;
  const recs: CopilotRecommendation[] = [];

  if (opt.apiRateLimitedCount > 0 || (opt.apiP95LatencyMs || 0) > 1200) {
    recs.push({
      id: 'rec-api-polling-efficiency',
      domain: 'SYSTEM',
      mode: 'SHARED',
      identifiedIssue: 'API latency or rate-limit pressure detected',
      supportingEvidence: `P95 latency ${opt.apiP95LatencyMs ?? 'n/a'}ms, HTTP 429 count ${opt.apiRateLimitedCount}, total requests ${opt.apiTotalRequests}.`,
      whyItMatters: 'Elevated API latency delays cockpit updates and risks rate-limiting critical diagnostics or market refreshes.',
      proposedImprovement: 'Audit duplicate client polling intervals and extend cache TTLs on read-only analytics/events routes.',
      expectedBenefit: 'Lower P95 response time and zero HTTP 429 throttling during active market volatility.',
      potentialRiskOrSideEffect: 'Over-aggressive caching can delay non-critical UI metadata by a few seconds.',
      modulesAndFilesAffected: ['server.ts', 'src/server/deltaCache.ts', 'src/server/copilotEventsIntelligence.ts'],
      testsRequired: ['tests/global_health_monitor.test.ts'],
      approvalRequirement: 'Level 3 recommendation — requires explicit developer code review before changing cache TTLs.',
      priority: opt.apiRateLimitedCount > 0 ? 'HIGH' : 'MEDIUM',
      insufficientSampleFlag: false,
      status: 'OPEN',
      createdAtMs: nowMs,
      updatedAtMs: nowMs,
    });
  }

  if (opt.heapUtilizationPct >= 82 || (opt.eventLoopLagP95Ms || 0) > 80) {
    recs.push({
      id: 'rec-runtime-headroom',
      domain: 'SYSTEM',
      mode: 'SHARED',
      identifiedIssue: 'Server memory or event-loop headroom tightening',
      supportingEvidence: `Heap ${opt.heapUsedMb}MB / ${opt.heapTotalMb}MB (${opt.heapUtilizationPct}%), event-loop P95 ${opt.eventLoopLagP95Ms ?? 'n/a'}ms.`,
      whyItMatters: 'Event-loop stalls can delay tick processing, heartbeat updates, and API responses.',
      proposedImprovement: 'Avoid full JSONL archive rescans on hot paths and keep bounded ring buffers for telemetry arrays.',
      expectedBenefit: 'Predictable memory footprint and tighter heartbeat stability.',
      potentialRiskOrSideEffect: 'Bounded buffers retain fewer historical in-memory samples.',
      modulesAndFilesAffected: ['src/server/globalHealthMonitor.ts', 'server.ts'],
      testsRequired: ['tests/heartbeat_and_recovery.test.ts'],
      approvalRequirement: 'Level 3 recommendation — manual review required.',
      priority: 'MEDIUM',
      insufficientSampleFlag: false,
      status: 'OPEN',
      createdAtMs: nowMs,
      updatedAtMs: nowMs,
    });
  }

  const staleSymbols = health.marketDataBySymbol.filter((m) => m.status !== 'HEALTHY');
  if (staleSymbols.length > 0) {
    recs.push({
      id: 'rec-stale-market-symbols',
      domain: 'DATA_QUALITY',
      mode: 'SHARED',
      identifiedIssue: `Stale or unverified quotes on ${staleSymbols.length} instrument(s)`,
      supportingEvidence: `Affected symbols: ${staleSymbols.map((s) => `${s.symbol} (${s.status})`).join(', ')}.`,
      whyItMatters: 'Stale feeds force scanner skips and can distort unrealized P&L validation checks.',
      proposedImprovement: 'Verify upstream WebSocket ticker subscription health for affected pairs and keep stale-skip guardrails enabled.',
      expectedBenefit: 'Higher market scanner coverage without sacrificing quote accuracy.',
      potentialRiskOrSideEffect: 'No risk to existing positions as scanner never invents synthetic opportunities.',
      modulesAndFilesAffected: ['server.ts', 'src/server/copilotTradingIntelligence.ts'],
      testsRequired: ['tests/copilot_intelligence_part3_4.test.ts'],
      approvalRequirement: 'Level 3 recommendation — verify feed subscription manually.',
      priority: 'MEDIUM',
      insufficientSampleFlag: false,
      status: 'OPEN',
      createdAtMs: nowMs,
      updatedAtMs: nowMs,
    });
  }

  for (const row of strategyRows) {
    if (!row.sufficientSample) continue;
    if (row.profitFactor !== null && row.profitFactor < 1.0 && row.netPnlAfterFeesUsd < 0) {
      recs.push({
        id: `rec-strat-underperf-${mode.toLowerCase()}-${row.strategyKey.toLowerCase()}`,
        domain: 'STRATEGY',
        mode,
        identifiedIssue: `${row.strategyLabel} (${mode}) showing negative expectancy over ${row.closedTrades} closed trades`,
        supportingEvidence: `Net P&L $${row.netPnlAfterFeesUsd}, Win rate ${row.winRatePct ?? 'n/a'}%, Profit factor ${row.profitFactor}, Fees $${row.totalFeesUsd}, Max DD $${row.maxDrawdownUsd}.`,
        whyItMatters: 'Persistent negative profit factor after fees indicates poor regime fit or weak confirmation quality.',
        proposedImprovement: 'Run historical walk-forward review comparing winning vs losing regimes and entry timing before proposing any rule edits.',
        expectedBenefit: 'Research-backed filtering hypothesis without knee-jerk live weight edits.',
        potentialRiskOrSideEffect: 'Over-fitting recent trades can degrade out-of-sample robustness.',
        modulesAndFilesAffected: ['src/server/historicalBacktestEngine.ts', 'src/utils/strategyContext.ts'],
        testsRequired: ['tests/backtest_walkforward_comparison.test.ts', 'tests/four_strategies.test.ts'],
        approvalRequirement: 'Level 3 research only — NEVER auto-adjust strategy weights, thresholds, or position size.',
        priority: 'HIGH',
        insufficientSampleFlag: false,
        status: 'OPEN',
        createdAtMs: nowMs,
        updatedAtMs: nowMs,
      });
    }
  }

  if (strategyRows.length === 0 || strategyRows.every((r) => !r.sufficientSample)) {
    recs.push({
      id: `rec-strat-sample-notice-${mode.toLowerCase()}`,
      domain: 'STRATEGY',
      mode,
      identifiedIssue: `Insufficient ${mode} closed-trade sample for adaptive strategy recommendations`,
      supportingEvidence: `Total closed ${mode} trades across strategies: ${strategyRows.reduce((s, r) => s + r.closedTrades, 0)} (minimum ${MIN_STRATEGY_SAMPLE_SIZE} per strategy required).`,
      whyItMatters: 'Making strategy changes on small samples mistakes random variance for signal quality.',
      proposedImprovement: 'Continue collecting verified closed trades and review performance strictly once sample threshold is met.',
      expectedBenefit: 'Prevents premature over-tuning and preserves disciplined execution.',
      potentialRiskOrSideEffect: 'None — advisory safeguard only.',
      modulesAndFilesAffected: ['src/server/copilotRecommendationEngine.ts'],
      testsRequired: ['tests/copilot_governance_part5_7.test.ts'],
      approvalRequirement: 'Informational — no action needed.',
      priority: 'LOW',
      insufficientSampleFlag: true,
      status: 'OPEN',
      createdAtMs: nowMs,
      updatedAtMs: nowMs,
    });
  }

  if (health.frontendSnapshot?.layoutOverflowDetected) {
    recs.push({
      id: 'rec-ui-horizontal-overflow',
      domain: 'UX_PERFORMANCE',
      mode: 'SHARED',
      identifiedIssue: 'Responsive horizontal layout overflow observed',
      supportingEvidence: `scrollWidth ${health.frontendSnapshot.scrollWidth}px exceeds viewportWidth ${health.frontendSnapshot.viewportWidth}px.`,
      whyItMatters: 'Horizontal overflow degrades Android mobile ergonomics and hides right-aligned controls.',
      proposedImprovement: 'Audit wide tables/tab bars for missing overflow-x-auto or min-w-0 flex constraints.',
      expectedBenefit: 'Clean desktop and Android mobile rendering without accidental side-scrolling.',
      potentialRiskOrSideEffect: 'None — CSS layout fix only.',
      modulesAndFilesAffected: ['src/components/DeltaAiCopilotDrawer.tsx'],
      testsRequired: ['tests/chart_label_collision.test.ts'],
      approvalRequirement: 'Level 3 UI fix recommendation.',
      priority: 'MEDIUM',
      insufficientSampleFlag: false,
      status: 'OPEN',
      createdAtMs: nowMs,
      updatedAtMs: nowMs,
    });
  }

  return recs;
}

export class CopilotActionGatewayService {
  private readonly dataDir: string;
  private readonly approvalsPath: string;
  private readonly auditPath: string;
  private readonly reportsDir: string;
  private approvals: ActionApprovalRequest[] = [];
  private idempotencyResults = new Map<string, ActionApprovalRequest>();

  constructor(dataDir: string) {
    this.dataDir = path.resolve(dataDir);
    this.approvalsPath = path.join(this.dataDir, 'copilot-action-approvals.json');
    this.auditPath = path.join(this.dataDir, 'copilot-action-audit.jsonl');
    this.reportsDir = path.join(this.dataDir, 'copilot-reports');
    this.loadApprovals();
  }

  private ensureDir(dir: string) {
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }

  private loadApprovals() {
    try {
      if (!fs.existsSync(this.approvalsPath)) return;
      const parsed = JSON.parse(fs.readFileSync(this.approvalsPath, 'utf8'));
      if (Array.isArray(parsed)) {
        this.approvals = parsed.slice(-MAX_PENDING_APPROVALS);
        for (const a of this.approvals) {
          if (a.status === 'EXECUTED' && a.idempotencyKey) {
            this.idempotencyResults.set(a.idempotencyKey, a);
          }
        }
      }
    } catch {
      this.approvals = [];
    }
  }

  private saveApprovals() {
    try {
      this.ensureDir(this.dataDir);
      const trimmed = this.approvals.slice(-MAX_PENDING_APPROVALS);
      this.approvals = trimmed;
      fs.writeFileSync(this.approvalsPath, JSON.stringify(trimmed, null, 2), 'utf8');
    } catch {
      // non-fatal
    }
  }

  public appendAudit(entry: Omit<GatewayActionAuditEntry, 'auditId' | 'timestampMs'>): GatewayActionAuditEntry {
    const record: GatewayActionAuditEntry = {
      auditId: `act-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
      timestampMs: Date.now(),
      mode: entry.mode,
      userRequest: scrub(entry.userRequest, 240),
      copilotAnalysis: scrub(entry.copilotAnalysis, 280),
      proposedAction: scrub(entry.proposedAction, 240),
      toolId: scrub(entry.toolId, 64),
      permissionCheck: scrub(entry.permissionCheck, 80),
      approvalIdentity: entry.approvalIdentity ? scrub(entry.approvalIdentity, 100) : null,
      approvalTimestampMs: entry.approvalTimestampMs,
      executedOperation: entry.executedOperation ? scrub(entry.executedOperation, 120) : null,
      outcome: entry.outcome,
      resultSummary: scrub(entry.resultSummary, 320),
      errorDetails: entry.errorDetails ? scrub(entry.errorDetails, 240) : null,
    };
    try {
      this.ensureDir(this.dataDir);
      fs.appendFileSync(this.auditPath, `${JSON.stringify(record)}\n`, 'utf8');
    } catch {
      // non-fatal
    }
    return record;
  }

  public readAuditTrail(limit = 30): GatewayActionAuditEntry[] {
    try {
      if (!fs.existsSync(this.auditPath)) return [];
      const lines = fs
        .readFileSync(this.auditPath, 'utf8')
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean);
      const out: GatewayActionAuditEntry[] = [];
      for (let i = lines.length - 1; i >= 0 && out.length < Math.min(limit, MAX_AUDIT_ENTRIES); i--) {
        try {
          out.push(JSON.parse(lines[i]));
        } catch {
          // skip corrupt line
        }
      }
      return out;
    } catch {
      return [];
    }
  }

  public listApprovals(mode?: 'LIVE' | 'PAPER'): ActionApprovalRequest[] {
    const now = Date.now();
    let changed = false;
    for (const a of this.approvals) {
      if (a.status === 'PENDING_APPROVAL' && now > a.expiresAtMs) {
        a.status = 'EXPIRED';
        changed = true;
      }
    }
    if (changed) this.saveApprovals();
    return this.approvals
      .filter((a) => !mode || a.mode === mode)
      .sort((a, b) => b.createdAtMs - a.createdAtMs)
      .slice(0, 20);
  }

  private validateToolParams(
    toolId: PermittedGatewayToolId,
    rawParams: Record<string, unknown>
  ): Record<string, string | number | boolean | null> {
    const out: Record<string, string | number | boolean | null> = {};
    if (toolId === 'UPDATE_COPILOT_MONITOR_INTERVALS') {
      const clampNum = (v: unknown, min: number, max: number) => {
        const n = Number(v);
        if (!Number.isFinite(n)) return null;
        return Math.round(Math.min(max, Math.max(min, n)));
      };
      const sync = clampNum(rawParams.syncHealthIntervalMs, 30_000, 600_000);
      const pos = clampNum(rawParams.positionValidationIntervalMs, 60_000, 1_800_000);
      const diag = clampNum(rawParams.appDiagnosticsIntervalMs, 300_000, 3_600_000);
      if (sync !== null) out.syncHealthIntervalMs = sync;
      if (pos !== null) out.positionValidationIntervalMs = pos;
      if (diag !== null) out.appDiagnosticsIntervalMs = diag;
    } else if (toolId === 'GENERATE_SYSTEM_REPORT') {
      out.includeEvents = Boolean(rawParams.includeEvents);
    }
    return out;
  }

  public proposeAction(input: {
    toolId: string;
    mode: 'LIVE' | 'PAPER';
    requestedBy?: string;
    reason?: string;
    params?: Record<string, unknown>;
    idempotencyKey?: string;
  }): { allowed: boolean; approval: ActionApprovalRequest; message: string } {
    const now = Date.now();
    const cleanTool = String(input.toolId || '').trim().toUpperCase();
    const requestedBy = scrub(input.requestedBy || 'cockpit-operator', 100);
    const reason = scrub(input.reason || 'Operator requested Copilot Level 4 action', 240);
    const mode: 'LIVE' | 'PAPER' = input.mode === 'LIVE' ? 'LIVE' : 'PAPER';
    const idempotencyKey = scrub(
      input.idempotencyKey || `${cleanTool}-${mode}-${Math.floor(now / 5000)}-${crypto.randomBytes(3).toString('hex')}`,
      120
    );

    // Check restricted list first — ALWAYS hard-blocked
    if (RESTRICTED_OP_SET.has(cleanTool) || /ORDER|STOP|SL|TP|KILL|RISK|SIZE|DEPLOY|API_PERM|AUTOPILOT/i.test(cleanTool)) {
      const denied: ActionApprovalRequest = {
        approvalId: `apr-denied-${now}-${crypto.randomBytes(3).toString('hex')}`,
        toolId: cleanTool,
        mode,
        requestedBy,
        reason,
        params: {},
        exactActionDescription: `Blocked restricted operation: ${cleanTool}`,
        expectedImpact: 'None — operation was hard-blocked by Copilot Action Gateway.',
        idempotencyKey,
        permissionCheck: 'DENIED_RESTRICTED_OPERATION',
        status: 'DENIED',
        createdAtMs: now,
        expiresAtMs: now,
        decidedAtMs: now,
        approvedBy: null,
        executionResult: null,
        errorMessage: 'Restricted trading/safety operation cannot be executed by Copilot.',
      };
      this.appendAudit({
        mode,
        userRequest: reason,
        copilotAnalysis: 'Matched restricted trading/safety operation policy.',
        proposedAction: cleanTool,
        toolId: cleanTool,
        permissionCheck: 'DENIED_RESTRICTED_OPERATION',
        approvalIdentity: null,
        approvalTimestampMs: null,
        executedOperation: null,
        outcome: 'DENIED',
        resultSummary: 'Blocked by Copilot Action Gateway hard restriction list.',
        errorDetails: denied.errorMessage,
      });
      return { allowed: false, approval: denied, message: denied.errorMessage || 'Operation denied.' };
    }

    const toolDef = PERMITTED_TOOL_MAP.get(cleanTool);
    if (!toolDef) {
      const denied: ActionApprovalRequest = {
        approvalId: `apr-invalid-${now}-${crypto.randomBytes(3).toString('hex')}`,
        toolId: cleanTool,
        mode,
        requestedBy,
        reason,
        params: {},
        exactActionDescription: `Unknown tool: ${cleanTool}`,
        expectedImpact: 'None — unallowlisted tool rejected.',
        idempotencyKey,
        permissionCheck: 'DENIED_INVALID_TOOL',
        status: 'DENIED',
        createdAtMs: now,
        expiresAtMs: now,
        decidedAtMs: now,
        approvedBy: null,
        executionResult: null,
        errorMessage: `Tool "${cleanTool}" is not in the explicit Level 4 allowlist.`,
      };
      this.appendAudit({
        mode,
        userRequest: reason,
        copilotAnalysis: 'Tool not found in explicit gateway allowlist.',
        proposedAction: cleanTool,
        toolId: cleanTool,
        permissionCheck: 'DENIED_INVALID_TOOL',
        approvalIdentity: null,
        approvalTimestampMs: null,
        executedOperation: null,
        outcome: 'DENIED',
        resultSummary: 'Rejected unknown tool.',
        errorDetails: denied.errorMessage,
      });
      return { allowed: false, approval: denied, message: denied.errorMessage || 'Unknown tool.' };
    }

    const validatedParams = this.validateToolParams(
      toolDef.toolId,
      input.params && typeof input.params === 'object' ? input.params : {}
    );

    const request: ActionApprovalRequest = {
      approvalId: `apr-${now}-${crypto.randomBytes(4).toString('hex')}`,
      toolId: toolDef.toolId,
      mode,
      requestedBy,
      reason,
      params: validatedParams,
      exactActionDescription: `${toolDef.title} (${mode} context)${Object.keys(validatedParams).length ? ` with ${JSON.stringify(validatedParams)}` : ''}`,
      expectedImpact: toolDef.expectedImpact,
      idempotencyKey,
      permissionCheck: 'APPROVED_LEVEL_4_PENDING_CONFIRMATION',
      status: 'PENDING_APPROVAL',
      createdAtMs: now,
      expiresAtMs: now + APPROVAL_TTL_MS,
      decidedAtMs: null,
      approvedBy: null,
      executionResult: null,
      errorMessage: null,
    };

    this.approvals.push(request);
    this.saveApprovals();

    this.appendAudit({
      mode,
      userRequest: reason,
      copilotAnalysis: `Validated schema for allowlisted non-trading tool ${toolDef.toolId}.`,
      proposedAction: request.exactActionDescription,
      toolId: toolDef.toolId,
      permissionCheck: request.permissionCheck,
      approvalIdentity: null,
      approvalTimestampMs: null,
      executedOperation: null,
      outcome: 'PENDING',
      resultSummary: 'Awaiting explicit operator confirmation before execution.',
      errorDetails: null,
    });

    return { allowed: true, approval: request, message: 'Approval request created. Confirm to execute.' };
  }

  public rejectAction(approvalId: string, actor = 'cockpit-operator'): ActionApprovalRequest | null {
    const req = this.approvals.find((a) => a.approvalId === approvalId);
    if (!req || req.status !== 'PENDING_APPROVAL') return null;
    req.status = 'REJECTED';
    req.decidedAtMs = Date.now();
    req.approvedBy = scrub(actor, 100);
    this.saveApprovals();
    this.appendAudit({
      mode: req.mode,
      userRequest: req.reason,
      copilotAnalysis: 'Operator declined pending Level 4 action.',
      proposedAction: req.exactActionDescription,
      toolId: req.toolId,
      permissionCheck: 'OPERATOR_REJECTED',
      approvalIdentity: req.approvedBy,
      approvalTimestampMs: req.decidedAtMs,
      executedOperation: null,
      outcome: 'REJECTED',
      resultSummary: 'Action rejected; nothing was executed.',
      errorDetails: null,
    });
    return req;
  }

  public async executeApprovedAction(params: {
    approvalId: string;
    confirmed: boolean;
    approvedBy?: string;
    handlers: Record<
      PermittedGatewayToolId,
      (ctx: { mode: 'LIVE' | 'PAPER'; params: Record<string, string | number | boolean | null> }) => Promise<Record<string, unknown>>
    >;
  }): Promise<{ ok: boolean; approval: ActionApprovalRequest | null; message: string; deduplicated?: boolean }> {
    const req = this.approvals.find((a) => a.approvalId === params.approvalId);
    if (!req) {
      return { ok: false, approval: null, message: 'Approval request not found.' };
    }
    if (req.status === 'EXECUTED') {
      return {
        ok: true,
        approval: req,
        message: 'Action already executed (idempotent replay prevented).',
        deduplicated: true,
      };
    }
    if (this.idempotencyResults.has(req.idempotencyKey)) {
      return {
        ok: true,
        approval: this.idempotencyResults.get(req.idempotencyKey) || req,
        message: 'Duplicate idempotency key skipped.',
        deduplicated: true,
      };
    }
    if (req.status !== 'PENDING_APPROVAL') {
      return { ok: false, approval: req, message: `Approval request is no longer pending (status: ${req.status}).` };
    }
    if (Date.now() > req.expiresAtMs) {
      req.status = 'EXPIRED';
      this.saveApprovals();
      return { ok: false, approval: req, message: 'Approval request expired. Create a new proposal.' };
    }
    if (params.confirmed !== true) {
      return { ok: false, approval: req, message: 'Explicit confirmation (confirmed: true) is required.' };
    }

    const toolDef = PERMITTED_TOOL_MAP.get(req.toolId);
    if (!toolDef) {
      req.status = 'DENIED';
      req.errorMessage = 'Tool is not permitted.';
      this.saveApprovals();
      return { ok: false, approval: req, message: req.errorMessage };
    }

    const handler = params.handlers[toolDef.toolId];
    const approver = scrub(params.approvedBy || 'cockpit-operator', 100);
    req.approvedBy = approver;
    req.decidedAtMs = Date.now();

    try {
      const result = await handler({ mode: req.mode, params: req.params });

      // Persist generated report safely inside reportsDir (path confinement check)
      if (toolDef.toolId === 'GENERATE_SYSTEM_REPORT') {
        this.ensureDir(this.reportsDir);
        const safeName = `copilot-report-${req.mode.toLowerCase()}-${Date.now()}.json`;
        const resolved = path.resolve(this.reportsDir, safeName);
        if (resolved.startsWith(this.reportsDir + path.sep)) {
          fs.writeFileSync(resolved, JSON.stringify(result, null, 2), 'utf8');
          result.savedReportFile = safeName;
        }
      }

      req.status = 'EXECUTED';
      req.executionResult = result;
      req.errorMessage = null;
      this.idempotencyResults.set(req.idempotencyKey, req);
      this.saveApprovals();

      this.appendAudit({
        mode: req.mode,
        userRequest: req.reason,
        copilotAnalysis: 'Backend confirmed Level 4 non-trading execution.',
        proposedAction: req.exactActionDescription,
        toolId: req.toolId,
        permissionCheck: 'CONFIRMED_BY_OPERATOR',
        approvalIdentity: approver,
        approvalTimestampMs: req.decidedAtMs,
        executedOperation: toolDef.toolId,
        outcome: 'SUCCEEDED',
        resultSummary: `Backend confirmed completion of ${toolDef.toolId}.`,
        errorDetails: null,
      });

      return { ok: true, approval: req, message: `Executed ${toolDef.title} successfully.` };
    } catch (err: any) {
      req.status = 'FAILED';
      req.errorMessage = scrub(err?.message || 'Execution failed', 240);
      this.saveApprovals();

      this.appendAudit({
        mode: req.mode,
        userRequest: req.reason,
        copilotAnalysis: 'Execution attempted after confirmation but failed on backend.',
        proposedAction: req.exactActionDescription,
        toolId: req.toolId,
        permissionCheck: 'CONFIRMED_BY_OPERATOR',
        approvalIdentity: approver,
        approvalTimestampMs: req.decidedAtMs,
        executedOperation: toolDef.toolId,
        outcome: 'FAILED',
        resultSummary: `Execution failed for ${toolDef.toolId}.`,
        errorDetails: req.errorMessage,
      });

      return { ok: false, approval: req, message: req.errorMessage || 'Execution failed.' };
    }
  }
}

let singletonGateway: CopilotActionGatewayService | null = null;
export function getOrCreateCopilotActionGateway(dataDir: string): CopilotActionGatewayService {
  if (!singletonGateway) {
    singletonGateway = new CopilotActionGatewayService(dataDir);
  }
  return singletonGateway;
}

export function buildPart6RecommendationsPayload(params: {
  dataDir: string;
  mode: 'LIVE' | 'PAPER';
  health: GlobalApplicationHealthSnapshot;
  closedTradesForMode: any[];
  wsConnected: boolean;
  wsClientCount: number;
  backgroundFailedJobs: number;
}): Part6RecommendationsPayload {
  const nowMs = Date.now();
  const gateway = getOrCreateCopilotActionGateway(params.dataDir);
  const strategies = computeStrategyPerformanceByMode(params.mode, params.closedTradesForMode, MIN_STRATEGY_SAMPLE_SIZE);
  const systemOptimization = buildSystemOptimizationSnapshot({
    health: params.health,
    wsConnected: params.wsConnected,
    wsClientCount: params.wsClientCount,
    backgroundFailedJobs: params.backgroundFailedJobs,
  });
  const recommendations = generateEvidenceRecommendations({
    mode: params.mode,
    health: params.health,
    opt: systemOptimization,
    strategyRows: strategies,
    nowMs,
  });

  return {
    evaluatedAtMs: nowMs,
    mode: params.mode,
    activeMaxLevel: 'ACT_WITH_APPROVAL',
    authorizationLevels: AUTHORIZATION_LEVEL_SPECS,
    restrictedOperations: RESTRICTED_OPERATIONS,
    systemOptimization,
    strategyPerformance: {
      mode: params.mode,
      totalClosedTrades: strategies.reduce((s, r) => s + r.closedTrades, 0),
      minSampleThreshold: MIN_STRATEGY_SAMPLE_SIZE,
      note: `Calculated strictly from actual closed ${params.mode} trades. Paper and Live metrics are never combined.`,
      strategies,
    },
    recommendations,
    gatewayTools: PERMITTED_GATEWAY_TOOLS,
    pendingApprovals: gateway.listApprovals(params.mode),
    actionAuditTrail: gateway.readAuditTrail(25),
  };
}

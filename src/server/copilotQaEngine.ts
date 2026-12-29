import fs from 'fs';
import path from 'path';
import type { GlobalApplicationHealthSnapshot, CopilotHealthIssue } from '../types/copilotHealth';
import type {
  PositionValidationBatchResponse,
  GlobalMarketScannerResult,
} from '../types/copilotIntelligence';
import type {
  ApplicationQAReport,
  AutomatedTestCoverageDomain,
  AutomatedTestRegistryEntry,
  BugReportRecord,
  ChangeImpactAnalysis,
  QACategory,
  QACheckItem,
  RootCauseCorrelationGroup,
  SelfAuditChecklist,
} from '../types/copilotGovernance';
import { computePairCoinQty, getPairSpec } from '../utils/pairSpecs';

const PRIMARY_TEST_FRAMEWORK = 'node:test (tsx)';

/**
 * Automated Test Registry referencing REAL repository test files in `tests/`.
 * Reuses the existing `tsx --test` runner without adding a second test framework.
 */
export const AUTOMATED_TEST_REGISTRY: AutomatedTestRegistryEntry[] = [
  {
    id: 'test-api-security',
    domain: 'API_CONTRACTS',
    testFile: 'tests/security_auth.test.ts',
    command: 'npx tsx --test tests/security_auth.test.ts',
    description: 'Auth guards, secret redaction, and API contract validation',
    framework: PRIMARY_TEST_FRAMEWORK,
    status: 'REGISTERED',
  },
  {
    id: 'test-calc-smart-target',
    domain: 'CRITICAL_CALCULATIONS',
    testFile: 'tests/smart_target_validator.test.ts',
    command: 'npx tsx --test tests/smart_target_validator.test.ts',
    description: 'LONG/SHORT net-of-fees P&L, GST, slippage, and unreachable target math across 4 strategies',
    framework: PRIMARY_TEST_FRAMEWORK,
    status: 'REGISTERED',
  },
  {
    id: 'test-calc-adaptive-sizing',
    domain: 'CRITICAL_CALCULATIONS',
    testFile: 'tests/adaptive_position_sizing.test.ts',
    command: 'npx tsx --test tests/adaptive_position_sizing.test.ts',
    description: 'Risk budget scaling, margin/exposure/liquidity caps, and volatility damping',
    framework: PRIMARY_TEST_FRAMEWORK,
    status: 'REGISTERED',
  },
  {
    id: 'test-calc-options',
    domain: 'CRITICAL_CALCULATIONS',
    testFile: 'tests/options_lab_intelligence.test.ts',
    command: 'npx tsx --test tests/options_lab_intelligence.test.ts',
    description: 'Options chain freshness, net strategy P&L, multi-leg risk, max loss, and staged exits',
    framework: PRIMARY_TEST_FRAMEWORK,
    status: 'REGISTERED',
  },
  {
    id: 'test-state-heartbeat',
    domain: 'STATE_TRANSITIONS',
    testFile: 'tests/heartbeat_and_recovery.test.ts',
    command: 'npx tsx --test tests/heartbeat_and_recovery.test.ts',
    description: 'Worker heartbeat freshness, restart recovery, and stale execution loop detection',
    framework: PRIMARY_TEST_FRAMEWORK,
    status: 'REGISTERED',
  },
  {
    id: 'test-state-daily-guard',
    domain: 'STATE_TRANSITIONS',
    testFile: 'tests/paper_daily_guard_sync.test.ts',
    command: 'npx tsx --test tests/paper_daily_guard_sync.test.ts',
    description: 'Authoritative Paper Daily Guard synchronization and UTC rollover behavior',
    framework: PRIMARY_TEST_FRAMEWORK,
    status: 'REGISTERED',
  },
  {
    id: 'test-mode-isolation',
    domain: 'MODE_ISOLATION',
    testFile: 'tests/paper_worker_and_pair_isolation.test.ts',
    command: 'npx tsx --test tests/paper_worker_and_pair_isolation.test.ts',
    description: 'Strict Live vs Paper runtime, worker, and pair state isolation',
    framework: PRIMARY_TEST_FRAMEWORK,
    status: 'REGISTERED',
  },
  {
    id: 'test-mode-copilot-health',
    domain: 'MODE_ISOLATION',
    testFile: 'tests/global_health_monitor.test.ts',
    command: 'npx tsx --test tests/global_health_monitor.test.ts',
    description: 'GlobalHealthMonitor Live/Paper isolation, WS vs stale symbol, and secret scrubbing',
    framework: PRIMARY_TEST_FRAMEWORK,
    status: 'REGISTERED',
  },
  {
    id: 'test-strategy-config',
    domain: 'STRATEGY_CONFIG_INTEGRITY',
    testFile: 'tests/four_strategies.test.ts',
    command: 'npx tsx --test tests/four_strategies.test.ts',
    description: 'SMC FVG, $50 SWING, $25 PA SNIPER, and $15 MICRO strategy configuration invariants',
    framework: PRIMARY_TEST_FRAMEWORK,
    status: 'REGISTERED',
  },
  {
    id: 'test-strategy-copilot-intel',
    domain: 'STRATEGY_CONFIG_INTEGRITY',
    testFile: 'tests/copilot_intelligence_part3_4.test.ts',
    command: 'npx tsx --test tests/copilot_intelligence_part3_4.test.ts',
    description: 'Ownership preservation, scanner stale/synthetic filtering, and macro IST validation',
    framework: PRIMARY_TEST_FRAMEWORK,
    status: 'REGISTERED',
  },
  {
    id: 'test-pos-reconcile',
    domain: 'POSITION_RECONCILIATION',
    testFile: 'tests/order_safety_sync.test.ts',
    command: 'npx tsx --test tests/order_safety_sync.test.ts',
    description: 'Order safety sync, duplicate blocking, and exchange/application reconciliation',
    framework: PRIMARY_TEST_FRAMEWORK,
    status: 'REGISTERED',
  },
  {
    id: 'test-protective-sl',
    domain: 'PROTECTIVE_ORDER_VERIFICATION',
    testFile: 'tests/exchange_stop_sync.test.ts',
    command: 'npx tsx --test tests/exchange_stop_sync.test.ts',
    description: 'Exchange-side protective stop-loss synchronization and SL mismatch detection',
    framework: PRIMARY_TEST_FRAMEWORK,
    status: 'REGISTERED',
  },
  {
    id: 'test-protective-paper-sl',
    domain: 'PROTECTIVE_ORDER_VERIFICATION',
    testFile: 'tests/paper_sl_tp_monitor.test.ts',
    command: 'npx tsx --test tests/paper_sl_tp_monitor.test.ts',
    description: 'Tick-level Paper SL/TP trigger verification and atomic close path',
    framework: PRIMARY_TEST_FRAMEWORK,
    status: 'REGISTERED',
  },
  {
    id: 'test-ladder-math',
    domain: 'PROFIT_LADDER_CONSISTENCY',
    testFile: 'tests/profit_ladder.test.ts',
    command: 'npx tsx --test tests/profit_ladder.test.ts',
    description: 'Profit Ladder stage progression, fee-buffered breakeven, and trailing stops',
    framework: PRIMARY_TEST_FRAMEWORK,
    status: 'REGISTERED',
  },
  {
    id: 'test-ui-page-rendering',
    domain: 'PAGE_RENDERING',
    testFile: 'tests/execution_diagnostics_and_nav.test.ts',
    command: 'npx tsx --test tests/execution_diagnostics_and_nav.test.ts',
    description: 'Navigation, diagnostics labels, and page view wiring checks',
    framework: PRIMARY_TEST_FRAMEWORK,
    status: 'REGISTERED',
  },
  {
    id: 'test-ui-chart-layout',
    domain: 'MOBILE_DESKTOP_UI',
    testFile: 'tests/chart_label_collision.test.ts',
    command: 'npx tsx --test tests/chart_label_collision.test.ts',
    description: 'Chart label collision avoidance and responsive layout geometry guards',
    framework: PRIMARY_TEST_FRAMEWORK,
    status: 'REGISTERED',
  },
];

const ALL_DOMAINS: AutomatedTestCoverageDomain[] = [
  'PAGE_RENDERING',
  'API_CONTRACTS',
  'CRITICAL_CALCULATIONS',
  'STATE_TRANSITIONS',
  'MODE_ISOLATION',
  'STRATEGY_CONFIG_INTEGRITY',
  'POSITION_RECONCILIATION',
  'PROTECTIVE_ORDER_VERIFICATION',
  'PROFIT_LADDER_CONSISTENCY',
  'MOBILE_DESKTOP_UI',
];

export interface QAEngineInput {
  mode: 'LIVE' | 'PAPER';
  health: GlobalApplicationHealthSnapshot;
  positionValidation?: PositionValidationBatchResponse | null;
  marketScanner?: GlobalMarketScannerResult | null;
  controlState?: Record<string, any> | null;
  positions?: Array<{
    id?: string;
    symbol: string;
    mode: 'LIVE' | 'PAPER';
    side: 'LONG' | 'SHORT';
    contracts?: number;
    entryPrice: number;
    stopLoss?: number | null;
    takeProfit?: number | null;
    initialStopLoss?: number | null;
    profitLadderStage?: number | null;
    unrealizedPnl?: number | null;
  }>;
  repoRoot?: string;
  lastDiagnosticRunAtMs?: number | null;
  lastDiagnosticRunPassed?: boolean | null;
}

function buildChangeImpact(
  category: QACategory,
  affectedTarget: string,
  mode: 'LIVE' | 'PAPER' | 'SHARED'
): ChangeImpactAnalysis {
  switch (category) {
    case 'API_INTEGRITY':
      return {
        affectedFiles: ['server.ts', 'src/server/globalHealthMonitor.ts'],
        dependentModules: ['Frontend API clients', 'Copilot Health & QA monitors'],
        strategiesAffected: ['None directly unless execution/market endpoint is impaired'],
        livePaperImpact: mode === 'SHARED' ? 'Applies to both LIVE and PAPER REST polling' : `${mode} mode endpoints only`,
        apiOrDbCompatibility: 'Verify REST payload contract remains backwards compatible',
        requiredTests: ['tests/security_auth.test.ts', 'tests/global_health_monitor.test.ts'],
        rollbackPlan: 'Revert targeted route change and restart server; no trading state migration needed.',
        autoModified: false,
      };
    case 'CALCULATION_INTEGRITY':
      return {
        affectedFiles: ['src/utils/pairSpecs.ts', 'src/utils/smartTargetValidator.ts', 'src/utils/profitLadder.ts'],
        dependentModules: ['Position validation', 'Adaptive position sizing', 'Options Lab P&L'],
        strategiesAffected: ['$15 MICRO', '$25 PA SNIPER', '$50 SWING', 'SMC FVG', 'Options Lab'],
        livePaperImpact: mode === 'SHARED' ? 'Shared math impacts BOTH LIVE and PAPER P&L/risk calculations' : `${mode} mode`,
        apiOrDbCompatibility: 'Verify historical trade archive fields remain parseable',
        requiredTests: [
          'tests/smart_target_validator.test.ts',
          'tests/adaptive_position_sizing.test.ts',
          'tests/profit_ladder.test.ts',
          'tests/options_lab_intelligence.test.ts',
        ],
        rollbackPlan: 'Revert calculation helper commit and re-run deterministic calculation tests.',
        autoModified: false,
      };
    case 'STATE_INTEGRITY':
      return {
        affectedFiles: ['src/server/serverAutoEngine.ts', 'src/server/orderSafetyEngine.ts', 'src/server/dailyGuardService.ts'],
        dependentModules: ['Auto-Pilot loop', 'Daily Guard', 'Position Reconciliation'],
        strategiesAffected: ['All automated perpetual and options strategies'],
        livePaperImpact: `${mode} runtime state (must remain strictly partitioned from opposite mode)`,
        apiOrDbCompatibility: 'Preserve existing JSON/JSONL persistence schema for open positions and guards',
        requiredTests: [
          'tests/paper_worker_and_pair_isolation.test.ts',
          'tests/paper_daily_guard_sync.test.ts',
          'tests/order_safety_sync.test.ts',
          'tests/exchange_stop_sync.test.ts',
        ],
        rollbackPlan: 'Revert state patch, keep Kill Switch/safe halt enabled until reconciliation passes.',
        autoModified: false,
      };
    case 'STRATEGY_INTEGRITY':
      return {
        affectedFiles: ['src/server/copilotTradingIntelligence.ts', 'src/utils/strategyContext.ts', 'src/server/serverAutoEngine.ts'],
        dependentModules: ['Gate evaluation', 'Market Scanner', 'Signal Ledger'],
        strategiesAffected: ['$15 MICRO', '$25 PA SNIPER', '$50 SWING', 'SMC FVG', 'Options Lab'],
        livePaperImpact: `${mode} signal generation and strategy routing`,
        apiOrDbCompatibility: 'No DB schema change required; preserve ownerStrategyId immutability',
        requiredTests: ['tests/four_strategies.test.ts', 'tests/copilot_intelligence_part3_4.test.ts'],
        rollbackPlan: 'Restore previous strategy config flags without transferring open position ownership.',
        autoModified: false,
      };
    default:
      return {
        affectedFiles: ['src/components/DeltaAiCopilotDrawer.tsx', 'src/utils/frontendHealthTracker.ts'],
        dependentModules: ['Browser cockpit UI', 'Mobile/Desktop responsive shell'],
        strategiesAffected: ['Display only — zero execution engine impact'],
        livePaperImpact: `UI presentation (${affectedTarget}) in ${mode} view`,
        apiOrDbCompatibility: 'Zero backend/API schema impact',
        requiredTests: ['tests/execution_diagnostics_and_nav.test.ts', 'tests/chart_label_collision.test.ts'],
        rollbackPlan: 'Revert UI component edit and rebuild client bundle (`npm run build`).',
        autoModified: false,
      };
  }
}

function mapHealthCategoryToQa(cat: CopilotHealthIssue['category']): QACategory {
  switch (cat) {
    case 'FRONTEND':
      return 'UI_INTEGRITY';
    case 'BACKEND':
      return 'API_INTEGRITY';
    case 'MARKET_DATA':
      return 'STRATEGY_INTEGRITY';
    case 'DATA_INTEGRITY':
      return 'CALCULATION_INTEGRITY';
    default:
      return 'STATE_INTEGRITY';
  }
}

/**
 * Deterministic calculation self-checks (no mocked numbers — verifies actual pure math invariants + active positions).
 */
function runCalculationSelfChecks(
  mode: 'LIVE' | 'PAPER',
  nowMs: number,
  positions: QAEngineInput['positions']
): QACheckItem[] {
  const checks: QACheckItem[] = [];

  // 1. Contract & coin quantity math check (BTC/ETH/SOL Delta contract specs)
  const btcSpec = getPairSpec('BTCUSDT');
  const btcCoin = computePairCoinQty(10, 'BTCUSDT');
  const btcExpected = +(10 * btcSpec.contractSize).toFixed(6);
  const mathOk = Number.isFinite(btcCoin) && btcCoin === btcExpected && btcSpec.contractSize > 0;
  checks.push({
    id: 'qa-calc-contract-qty',
    category: 'CALCULATION_INTEGRITY',
    label: 'Delta contract-to-coin conversion',
    mode: 'SHARED',
    status: mathOk ? 'PASS' : 'FAIL',
    summary: mathOk
      ? `BTCUSDT 10 contracts = ${btcCoin} BTC (contractSize ${btcSpec.contractSize}).`
      : `Mismatch: computed ${btcCoin} vs expected ${btcExpected}.`,
    evidence: { contracts: 10, contractSize: btcSpec.contractSize, computedQty: btcCoin, expectedQty: btcExpected },
    reproducible: true,
    checkedAtMs: nowMs,
  });

  // 2. Active positions SL/TP side geometry & Profit Ladder invariants
  const modePositions = (positions || []).filter((p) => p.mode === mode);
  if (modePositions.length === 0) {
    checks.push({
      id: `qa-calc-pos-sl-tp-${mode.toLowerCase()}`,
      category: 'CALCULATION_INTEGRITY',
      label: `${mode} open position SL/TP geometry`,
      mode,
      status: 'UNKNOWN',
      summary: `No open ${mode} positions to verify entry/SL/TP/ladder geometry.`,
      evidence: { openCount: 0 },
      reproducible: true,
      checkedAtMs: nowMs,
    });
  } else {
    const anomalies: string[] = [];
    for (const p of modePositions) {
      const entry = Number(p.entryPrice || 0);
      const sl = typeof p.stopLoss === 'number' ? p.stopLoss : null;
      const tp = typeof p.takeProfit === 'number' ? p.takeProfit : null;
      const initSl = typeof p.initialStopLoss === 'number' ? p.initialStopLoss : null;
      if (entry <= 0) {
        anomalies.push(`${p.symbol}: invalid entryPrice (${entry})`);
      }
      if (sl !== null && entry > 0) {
        if (p.side === 'LONG' && sl >= entry && Number(p.profitLadderStage || 0) === 0) {
          anomalies.push(`${p.symbol}: LONG stage-0 SL ($${sl}) >= entry ($${entry})`);
        }
        if (p.side === 'SHORT' && sl <= entry && Number(p.profitLadderStage || 0) === 0) {
          anomalies.push(`${p.symbol}: SHORT stage-0 SL ($${sl}) <= entry ($${entry})`);
        }
      }
      if (tp !== null && entry > 0) {
        if (p.side === 'LONG' && tp <= entry) anomalies.push(`${p.symbol}: LONG TP ($${tp}) <= entry ($${entry})`);
        if (p.side === 'SHORT' && tp >= entry) anomalies.push(`${p.symbol}: SHORT TP ($${tp}) >= entry ($${entry})`);
      }
      if (initSl !== null && sl !== null) {
        if (p.side === 'LONG' && sl < initSl * 0.999) {
          anomalies.push(`${p.symbol}: LONG active SL moved looser than initial SL`);
        }
        if (p.side === 'SHORT' && sl > initSl * 1.001) {
          anomalies.push(`${p.symbol}: SHORT active SL moved looser than initial SL`);
        }
      }
    }
    checks.push({
      id: `qa-calc-pos-sl-tp-${mode.toLowerCase()}`,
      category: 'CALCULATION_INTEGRITY',
      label: `${mode} open position SL/TP & ladder geometry`,
      mode,
      status: anomalies.length === 0 ? 'PASS' : 'FAIL',
      summary:
        anomalies.length === 0
          ? `All ${modePositions.length} open ${mode} position(s) pass SL/TP side and monotonic trail checks.`
          : anomalies.slice(0, 3).join('; '),
      evidence: { openCount: modePositions.length, anomalyCount: anomalies.length },
      reproducible: true,
      checkedAtMs: nowMs,
    });
  }

  return checks;
}

/**
 * Root-Cause Analysis Correlator:
 * Correlates timestamp, service, workerId, mode, endpoint, and buildId,
 * explicitly distinguishing WS connectivity from Execution Engine heartbeat staleness.
 */
function buildRootCauseGroups(
  mode: 'LIVE' | 'PAPER',
  health: GlobalApplicationHealthSnapshot,
  positionValidation?: PositionValidationBatchResponse | null
): RootCauseCorrelationGroup[] {
  const groups: RootCauseCorrelationGroup[] = [];
  const modeSummary = mode === 'LIVE' ? health.liveSummary : health.paperSummary;
  const wsSub = health.subsystems.find((s) => s.id.toLowerCase().includes('ws') || s.name.toLowerCase().includes('websocket'));
  const wsHealthy = wsSub?.status === 'HEALTHY';
  const buildVersion = health.backendProcess.serverBuildId || null;

  // Classic critical separation: Market WS healthy while Execution Engine heartbeat stale
  if (modeSummary.worker.isStale) {
    const hbAgeSec =
      modeSummary.worker.heartbeatAgeMs !== null ? Math.round(modeSummary.worker.heartbeatAgeMs / 1000) : null;
    groups.push({
      id: `rca-worker-stale-${mode.toLowerCase()}`,
      mode,
      primaryRootCause: wsHealthy
        ? `${mode} Execution Engine loop stalled or blocked while Market WebSocket stream remained connected.`
        : `${mode} Execution Engine heartbeat is stale (${hbAgeSec ?? 'unknown'}s) alongside degraded market stream connectivity.`,
      distinctionFromSymptoms: wsHealthy
        ? 'Market connectivity (WebSocket ticks) and Execution Engine health are separate subsystems. An active WebSocket does NOT mean order evaluation or stop-loss monitoring is healthy.'
        : 'Both transport connectivity and worker execution heartbeat require independent inspection before resuming confidence.',
      correlatedSignals: [
        `workerId=${modeSummary.worker.workerId || 'unknown'}`,
        `heartbeatAgeSec=${hbAgeSec ?? 'unobserved'}`,
        `consecutiveFailedCycles=${modeSummary.worker.consecutiveFailedCycles}`,
        `eventLoopLagP95Ms=${health.backendProcess.eventLoopLagP95Ms ?? 'unobserved'}`,
      ],
      symptoms: [
        `${mode} engine status: ${modeSummary.worker.engineStatus}`,
        modeSummary.worker.lastError ? `Last worker error: ${modeSummary.worker.lastError}` : 'Delayed cycle sequence progression',
      ],
      metadata: {
        timestampRangeMs: [
          modeSummary.worker.lastHeartbeatAtMs || health.evaluatedAtMs,
          health.evaluatedAtMs,
        ],
        services: ['ExecutionEngine', wsHealthy ? 'MarketWebSocket (Healthy)' : 'MarketWebSocket (Degraded)'],
        workerIds: modeSummary.worker.workerId ? [modeSummary.worker.workerId] : [],
        requestIds: [],
        endpoints: ['/api/copilot/health'],
        buildVersion,
        recentConfigContext: `mode=${modeSummary.mode}, workerStatus=${modeSummary.worker.engineStatus}`,
      },
      confidence: 'HIGH',
      severity: 'CRITICAL',
    });
  }

  // Correlate stale individual market symbols even when WS is connected
  const staleSymbols = health.marketDataBySymbol.filter((m) => m.status !== 'HEALTHY');
  if (wsHealthy && staleSymbols.length > 0) {
    groups.push({
      id: 'rca-symbol-feed-gap',
      mode: 'SHARED',
      primaryRootCause: `Per-symbol quote staleness (${staleSymbols.map((s) => s.symbol).join(', ')}) despite active WebSocket connection.`,
      distinctionFromSymptoms:
        'A connected WebSocket only confirms the socket is open; individual instrument feeds can stall silently and cause scanner skips or delayed mark pricing.',
      correlatedSignals: staleSymbols.map((s) => `${s.symbol}:${s.status}(${s.tickAgeMs ? Math.round(s.tickAgeMs / 1000) + 's' : 'no-tick'})`),
      symptoms: staleSymbols.map((s) => s.issue || `${s.symbol} feed age elevated`),
      metadata: {
        timestampRangeMs: [health.evaluatedAtMs - 60_000, health.evaluatedAtMs],
        services: ['DeltaMarketStream', 'MarketDataCache'],
        workerIds: [],
        requestIds: [],
        endpoints: ['/api/copilot/market-scanner'],
        buildVersion,
        recentConfigContext: `${staleSymbols.length} symbol(s) non-healthy`,
      },
      confidence: 'HIGH',
      severity: 'MEDIUM',
    });
  }

  // Correlate API 5xx or rate limiting spike
  if ((health.backendProcess.apiErrorRatePct || 0) >= 5 || health.backendProcess.apiRateLimitedCount > 0) {
    const apiIssues = health.issues.filter(
      (i) => i.category === 'BACKEND' && (i.status === 'OPEN' || i.status === 'INVESTIGATING')
    );
    groups.push({
      id: 'rca-api-instability',
      mode: 'SHARED',
      primaryRootCause:
        health.backendProcess.apiRateLimitedCount > 0
          ? 'API request pressure triggering HTTP 429 rate-limit responses.'
          : 'Elevated backend 5xx error rate across API endpoints.',
      distinctionFromSymptoms:
        'UI fetch failures and retry notices are downstream symptoms of backend HTTP 5xx/429 responses rather than browser rendering bugs.',
      correlatedSignals: [
        `apiErrorRatePct=${health.backendProcess.apiErrorRatePct ?? 0}%`,
        `apiRateLimitedCount=${health.backendProcess.apiRateLimitedCount}`,
        `apiP95LatencyMs=${health.backendProcess.apiP95LatencyMs ?? 'unobserved'}`,
      ],
      symptoms: apiIssues.slice(0, 4).map((i) => `${i.affectedTarget}: ${i.errorDetails}`),
      metadata: {
        timestampRangeMs: [
          apiIssues.length ? Math.min(...apiIssues.map((i) => i.firstOccurredAtMs)) : health.evaluatedAtMs,
          health.evaluatedAtMs,
        ],
        services: ['ExpressAPIServer'],
        workerIds: [],
        requestIds: [],
        endpoints: apiIssues.slice(0, 5).map((i) => i.affectedTarget),
        buildVersion,
        recentConfigContext: `totalApiRequests=${health.backendProcess.apiTotalRequests}`,
      },
      confidence: apiIssues.length > 0 ? 'HIGH' : 'MEDIUM',
      severity: (health.backendProcess.apiErrorRatePct || 0) >= 15 ? 'HIGH' : 'MEDIUM',
    });
  }

  // Correlate protective stop-loss issues separately from market thesis invalidation
  const slReports = (positionValidation?.reports || []).filter(
    (r) =>
      r.primaryIssueCategory === 'PROTECTIVE_ORDER_FAILURE' ||
      r.primaryIssueCategory === 'EXECUTION_FAILURE'
  );
  if (slReports.length > 0) {
    groups.push({
      id: `rca-protective-order-${mode.toLowerCase()}`,
      mode,
      primaryRootCause: `${slReports.length} open ${mode} position(s) missing or desynchronized on protective stop-loss.`,
      distinctionFromSymptoms:
        'Protective-order failure is an execution-safety defect and is explicitly separated from market-thesis invalidation.',
      correlatedSignals: slReports.map((r) => `${r.symbol}:${r.exchangeSlStatus}`),
      symptoms: slReports.map((r) => r.deteriorationReasons[0] || r.tradeThesis),
      metadata: {
        timestampRangeMs: [positionValidation?.evaluatedAtMs || health.evaluatedAtMs, health.evaluatedAtMs],
        services: ['ExchangeStopSync', 'OrderSafetyEngine'],
        workerIds: modeSummary.worker.workerId ? [modeSummary.worker.workerId] : [],
        requestIds: [],
        endpoints: ['/api/copilot/positions-validation'],
        buildVersion,
        recentConfigContext: `mode=${mode}`,
      },
      confidence: 'HIGH',
      severity: 'CRITICAL',
    });
  }

  return groups;
}

export function runApplicationQaAudit(input: QAEngineInput): ApplicationQAReport {
  const nowMs = Date.now();
  const { mode, health, positionValidation, marketScanner, positions } = input;
  const checks: QACheckItem[] = [];

  // 1. UI Integrity checks
  const fe = health.frontendSnapshot;
  checks.push({
    id: 'qa-ui-telemetry-freshness',
    category: 'UI_INTEGRITY',
    label: 'Browser telemetry & error listener active',
    mode: fe ? fe.activeMode : 'SHARED',
    status: !fe ? 'UNKNOWN' : nowMs - fe.capturedAtMs < 120_000 ? 'PASS' : 'WARNING',
    summary: !fe
      ? 'No frontend snapshot received yet (cannot verify UI layout or JS errors remotely).'
      : `Last browser telemetry ${Math.round((nowMs - fe.capturedAtMs) / 1000)}s ago (${fe.viewportWidth}px viewport).`,
    evidence: fe
      ? {
          capturedAtMs: fe.capturedAtMs,
          viewportWidth: fe.viewportWidth,
          scrollWidth: fe.scrollWidth,
          overflowDetected: fe.layoutOverflowDetected,
        }
      : { observed: false },
    reproducible: Boolean(fe),
    checkedAtMs: nowMs,
  });

  checks.push({
    id: 'qa-ui-responsive-overflow',
    category: 'UI_INTEGRITY',
    label: 'Desktop & mobile horizontal overflow check',
    mode: fe ? fe.activeMode : 'SHARED',
    status: !fe ? 'UNKNOWN' : fe.layoutOverflowDetected ? 'FAIL' : 'PASS',
    summary: !fe
      ? 'Viewport scroll width not yet observed.'
      : fe.layoutOverflowDetected
      ? `Horizontal overflow detected: scrollWidth ${fe.scrollWidth}px > viewportWidth ${fe.viewportWidth}px.`
      : `No horizontal overflow (${fe.viewportWidth}px / scroll ${fe.scrollWidth}px).`,
    evidence: fe ? { viewportWidth: fe.viewportWidth, scrollWidth: fe.scrollWidth } : { observed: false },
    reproducible: Boolean(fe),
    checkedAtMs: nowMs,
  });

  // 2. API Integrity checks
  const apiErr = health.backendProcess.apiErrorRatePct;
  const apiP95 = health.backendProcess.apiP95LatencyMs;
  checks.push({
    id: 'qa-api-error-rate',
    category: 'API_INTEGRITY',
    label: 'REST API error & rate-limit health',
    mode: 'SHARED',
    status:
      health.backendProcess.apiTotalRequests === 0
        ? 'UNKNOWN'
        : (apiErr || 0) >= 10 || health.backendProcess.apiRateLimitedCount > 5
        ? 'FAIL'
        : (apiErr || 0) >= 2 || health.backendProcess.apiRateLimitedCount > 0
        ? 'WARNING'
        : 'PASS',
    summary: `Requests: ${health.backendProcess.apiTotalRequests} · Failures: ${health.backendProcess.apiFailedRequests} (${apiErr ?? 0}%) · 429s: ${health.backendProcess.apiRateLimitedCount}.`,
    evidence: {
      totalRequests: health.backendProcess.apiTotalRequests,
      failedRequests: health.backendProcess.apiFailedRequests,
      errorRatePct: apiErr,
      rateLimited: health.backendProcess.apiRateLimitedCount,
    },
    reproducible: true,
    checkedAtMs: nowMs,
  });

  checks.push({
    id: 'qa-api-latency-p95',
    category: 'API_INTEGRITY',
    label: 'API P95 response latency',
    mode: 'SHARED',
    status:
      apiP95 === null
        ? 'UNKNOWN'
        : apiP95 > 3000
        ? 'FAIL'
        : apiP95 > 1200
        ? 'WARNING'
        : 'PASS',
    summary:
      apiP95 === null
        ? 'Insufficient API requests captured to compute P95 latency.'
        : `Avg: ${health.backendProcess.apiAvgLatencyMs ?? '—'}ms · P95: ${apiP95}ms.`,
    evidence: { avgMs: health.backendProcess.apiAvgLatencyMs, p95Ms: apiP95 },
    reproducible: true,
    checkedAtMs: nowMs,
  });

  // 3. Calculation Integrity checks
  checks.push(...runCalculationSelfChecks(mode, nowMs, positions));

  // 4. State Integrity checks
  const modeSummary = mode === 'LIVE' ? health.liveSummary : health.paperSummary;
  const crossContam = modeSummary.records.crossContaminationCount;
  checks.push({
    id: `qa-state-mode-isolation-${mode.toLowerCase()}`,
    category: 'STATE_INTEGRITY',
    label: `${mode} / opposite-mode record isolation`,
    mode,
    status: crossContam > 0 ? 'FAIL' : 'PASS',
    summary:
      crossContam > 0
        ? `${crossContam} cross-contaminated record(s) found in ${mode} archive.`
        : `Zero cross-contamination across ${mode} trade history and audit logs.`,
    evidence: {
      tradeHistoryCount: modeSummary.records.tradeHistoryCount,
      auditLogCount: modeSummary.records.auditLogCount,
      crossContaminationCount: crossContam,
    },
    reproducible: true,
    checkedAtMs: nowMs,
  });

  checks.push({
    id: `qa-state-worker-vs-ws-${mode.toLowerCase()}`,
    category: 'STATE_INTEGRITY',
    label: `${mode} execution worker heartbeat (separate from WS)`,
    mode,
    status: modeSummary.worker.isStale
      ? 'FAIL'
      : modeSummary.worker.lastHeartbeatAtMs
      ? 'PASS'
      : 'UNKNOWN',
    summary: modeSummary.worker.lastHeartbeatAtMs
      ? `Status: ${modeSummary.worker.engineStatus} · Heartbeat age: ${Math.round((modeSummary.worker.heartbeatAgeMs || 0) / 1000)}s (limit ${Math.round(modeSummary.worker.maxPermittedHeartbeatAgeMs / 1000)}s).`
      : `No ${mode} execution heartbeat recorded yet.`,
    evidence: {
      engineStatus: modeSummary.worker.engineStatus,
      isStale: modeSummary.worker.isStale,
      heartbeatAgeMs: modeSummary.worker.heartbeatAgeMs,
      consecutiveFailedCycles: modeSummary.worker.consecutiveFailedCycles,
    },
    reproducible: true,
    checkedAtMs: nowMs,
  });

  checks.push({
    id: `qa-state-reconcile-${mode.toLowerCase()}`,
    category: 'STATE_INTEGRITY',
    label: `${mode} protective stops & reconciliation`,
    mode,
    status: !modeSummary.positions.protectiveStopsVerified
      ? 'FAIL'
      : modeSummary.positions.newEntriesPaused
      ? 'WARNING'
      : 'PASS',
    summary: `Open: ${modeSummary.positions.openCount} · Missing SL: ${modeSummary.positions.missingStopCount} · Reconcile: ${modeSummary.positions.reconciliationStatus}.`,
    evidence: {
      openCount: modeSummary.positions.openCount,
      missingStopCount: modeSummary.positions.missingStopCount,
      protectiveStopsVerified: modeSummary.positions.protectiveStopsVerified,
      newEntriesPaused: modeSummary.positions.newEntriesPaused,
    },
    reproducible: true,
    checkedAtMs: nowMs,
  });

  // 5. Strategy Integrity checks
  const staleFeedCount = health.marketDataBySymbol.filter((m) => m.status !== 'HEALTHY').length;
  const skippedCount = marketScanner ? marketScanner.skippedStaleOrUnavailable.length : 0;
  checks.push({
    id: 'qa-strategy-market-freshness',
    category: 'STRATEGY_INTEGRITY',
    label: 'Strategy input candle & quote freshness',
    mode: 'SHARED',
    status: staleFeedCount >= 3 ? 'FAIL' : staleFeedCount > 0 || skippedCount > 0 ? 'WARNING' : 'PASS',
    summary:
      staleFeedCount > 0
        ? `${staleFeedCount} instrument feed(s) stale or unavailable; scanner skips stale/synthetic bars.`
        : `All ${health.marketDataBySymbol.length} tracked symbol feeds healthy.`,
    evidence: {
      trackedSymbols: health.marketDataBySymbol.length,
      staleSymbols: staleFeedCount,
      scannerSkipped: skippedCount,
    },
    reproducible: true,
    checkedAtMs: nowMs,
  });

  // Check for ownership preservation anomalies from Part 3 position validation
  const ownerIssues = (positionValidation?.reports || []).filter((r) => !r.strategyOwnershipPreserved);
  checks.push({
    id: `qa-strategy-ownership-${mode.toLowerCase()}`,
    category: 'STRATEGY_INTEGRITY',
    label: `${mode} strategy ownership preservation`,
    mode,
    status:
      positionValidation && positionValidation.totalOpenPositions === 0
        ? 'PASS'
        : ownerIssues.length > 0
        ? 'FAIL'
        : positionValidation
        ? 'PASS'
        : 'UNKNOWN',
    summary:
      ownerIssues.length > 0
        ? `${ownerIssues.length} position(s) flagged for unverified or drifted strategy ownership.`
        : positionValidation
        ? `Verified ownership across ${positionValidation.totalOpenPositions} open ${mode} position(s).`
        : 'Position validation snapshot not yet run for this audit cycle.',
    evidence: { ownershipAnomalies: ownerIssues.length },
    reproducible: Boolean(positionValidation),
    checkedAtMs: nowMs,
  });

  // Build 13-field Bug Reports strictly from observed health issues (filtered to active mode + SHARED)
  const relevantIssues = health.issues.filter((i) => i.mode === mode || i.mode === 'SHARED');
  const bugReports: BugReportRecord[] = relevantIssues.slice(0, 40).map((issue) => {
    const qaCat = mapHealthCategoryToQa(issue.category);
    const impact = buildChangeImpact(qaCat, issue.affectedTarget, issue.mode);
    return {
      issueId: issue.id,
      affectedModule: issue.affectedTarget,
      category: qaCat,
      severity: issue.severity,
      confirmationStatus: issue.confirmedFault ? 'CONFIRMED' : 'SUSPECTED',
      mode: issue.mode,
      errorMessage: issue.description,
      evidence: issue.evidence,
      firstOccurrenceMs: issue.firstOccurredAtMs,
      lastOccurrenceMs: issue.lastOccurredAtMs,
      frequency: issue.frequency,
      potentialRootCause: issue.errorDetails || 'Requires correlated server log inspection.',
      suggestedCorrection: issue.suggestedFix,
      filesOrServicesInvolved: impact.affectedFiles,
      regressionTestsRequired: impact.requiredTests,
      resolutionStatus: issue.status,
      changeImpact: impact,
    };
  });

  // Verify registered test files actually exist on disk when repoRoot provided
  const rootDir = input.repoRoot ? path.resolve(input.repoRoot) : process.cwd();
  const testRegistry = AUTOMATED_TEST_REGISTRY.map((entry) => {
    const resolved = path.resolve(rootDir, entry.testFile);
    const insideRepo = resolved.startsWith(rootDir + path.sep);
    const exists = insideRepo && fs.existsSync(resolved);
    return exists ? entry : { ...entry, status: 'MISSING_COVERAGE' as const, notes: 'File not found at expected path' };
  });

  const coveredSet = new Set(
    testRegistry.filter((e) => e.status === 'REGISTERED').map((e) => e.domain)
  );
  const missingDomains = ALL_DOMAINS.filter((d) => !coveredSet.has(d));

  // Category counts
  const categoryCounts: ApplicationQAReport['categoryCounts'] = {
    UI_INTEGRITY: { pass: 0, warning: 0, fail: 0, unknown: 0 },
    API_INTEGRITY: { pass: 0, warning: 0, fail: 0, unknown: 0 },
    CALCULATION_INTEGRITY: { pass: 0, warning: 0, fail: 0, unknown: 0 },
    STATE_INTEGRITY: { pass: 0, warning: 0, fail: 0, unknown: 0 },
    STRATEGY_INTEGRITY: { pass: 0, warning: 0, fail: 0, unknown: 0 },
  };
  for (const c of checks) {
    const bucket = categoryCounts[c.category];
    if (c.status === 'PASS') bucket.pass += 1;
    else if (c.status === 'WARNING') bucket.warning += 1;
    else if (c.status === 'FAIL') bucket.fail += 1;
    else bucket.unknown += 1;
  }

  // Root-Cause Correlation Groups
  const rootCauseGroups = buildRootCauseGroups(mode, health, positionValidation);

  // 6-point Self-Audit
  const healthAgeMs = nowMs - health.lastSuccessfulMonitorAtMs;
  const selfAuditCaveats: string[] = [];
  if (!fe) selfAuditCaveats.push('Frontend browser telemetry has not synced yet; UI checks are marked UNKNOWN.');
  if (healthAgeMs > 120_000) selfAuditCaveats.push('Health snapshot is older than 2 minutes; refresh before acting.');
  if (bugReports.some((b) => b.confirmationStatus === 'SUSPECTED')) {
    selfAuditCaveats.push('One or more findings are SUSPECTED rather than CONFIRMED faults.');
  }

  const selfAudit: SelfAuditChecklist = {
    checkedAtMs: nowMs,
    mode,
    checks: {
      sourceDataCurrent: {
        passed: healthAgeMs <= 120_000,
        detail: `Health monitor updated ${Math.round(Math.max(0, healthAgeMs) / 1000)}s ago.`,
      },
      executionModeIsolated: {
        passed: crossContam === 0,
        detail:
          crossContam === 0
            ? `Strict ${mode} isolation verified (0 cross-contaminated records).`
            : `${crossContam} cross-contaminated record(s) require inspection.`,
      },
      relevantApisResponding: {
        passed: (apiErr || 0) < 10,
        detail: `Backend API error rate ${apiErr ?? 0}% (${health.backendProcess.apiTotalRequests} requests).`,
      },
      calculationsReproducible: {
        passed: checks.filter((c) => c.category === 'CALCULATION_INTEGRITY').every((c) => c.status !== 'FAIL'),
        detail: 'Contract qty and open position SL/TP math verified deterministically.',
      },
      evidenceSufficient: {
        passed: Boolean(fe) && health.marketDataBySymbol.length > 0,
        detail: fe
          ? 'Both backend and frontend telemetry are available.'
          : 'Backend telemetry available; browser UI telemetry pending.',
      },
      confirmedVsAssumedSeparated: {
        passed: true,
        detail: `${bugReports.filter((b) => b.confirmationStatus === 'CONFIRMED').length} CONFIRMED vs ${bugReports.filter((b) => b.confirmationStatus === 'SUSPECTED').length} SUSPECTED.`,
      },
    },
    overallReady: selfAuditCaveats.length === 0,
    caveats: selfAuditCaveats,
  };

  return {
    evaluatedAtMs: nowMs,
    mode,
    isDiagnosticOnly: true,
    autoCodeModificationDisabled: true,
    categoryCounts,
    checks,
    bugReports,
    rootCauseGroups,
    testRegistry,
    testFrameworkSummary: {
      primaryFramework: PRIMARY_TEST_FRAMEWORK,
      registeredTestFiles: testRegistry.filter((e) => e.status === 'REGISTERED').length,
      coveredDomains: coveredSet.size,
      totalDomains: ALL_DOMAINS.length,
      missingDomains,
      lastDiagnosticRunAtMs: input.lastDiagnosticRunAtMs ?? null,
      lastDiagnosticRunPassed: input.lastDiagnosticRunPassed ?? null,
    },
    selfAudit,
  };
}

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type { GlobalApplicationHealthSnapshot } from '../src/types/copilotHealth';
import { runApplicationQaAudit } from '../src/server/copilotQaEngine';
import {
  computeStrategyPerformanceByMode,
  CopilotActionGatewayService,
} from '../src/server/copilotRecommendationEngine';
import { CopilotOrchestratorService } from '../src/server/copilotBackendArchitecture';

function makeHealthFixture(overrides?: Partial<GlobalApplicationHealthSnapshot>): GlobalApplicationHealthSnapshot {
  const now = Date.now();
  return {
    evaluatedAtMs: now,
    serverTimeUtc: new Date(now).toISOString(),
    lastSuccessfulMonitorAtMs: now,
    overallStatus: 'WARNING',
    backendProcess: {
      uptimeSeconds: 300,
      serverBuildId: 'build-test-1',
      eventLoopLagP95Ms: 18,
      memoryRssMb: 210,
      heapUsedMb: 95,
      heapTotalMb: 180,
      unexpectedRestartsEstimate: 0,
      apiAvgLatencyMs: 120,
      apiP95LatencyMs: 380,
      apiErrorRatePct: 0.5,
      apiTotalRequests: 200,
      apiFailedRequests: 1,
      apiRateLimitedCount: 0,
    },
    subsystems: [
      {
        id: 'ws-upstream',
        name: 'Market WebSocket',
        category: 'MARKET_DATA',
        mode: 'SHARED',
        status: 'HEALTHY',
        freshnessMs: 200,
        sourceTimestampMs: now,
        latencyMs: 20,
        detail: 'Connected',
      },
    ],
    healthyServicesCount: 1,
    degradedServicesCount: 0,
    unknownServicesCount: 0,
    marketDataBySymbol: [
      {
        symbol: 'BTCUSDT',
        markPrice: 95000,
        indexPrice: 95000,
        lastTickMs: now,
        tickAgeMs: 400,
        spreadPct: 0.01,
        status: 'HEALTHY',
        issue: null,
      },
    ],
    integrityChecks: [],
    liveSummary: {
      mode: 'LIVE',
      overallStatus: 'DEGRADED',
      worker: {
        running: true,
        engineStatus: 'STALE',
        workerId: 'live-worker-1',
        cycleSequence: 42,
        lastHeartbeatAtMs: now - 90_000,
        lastSuccessfulCycleAtMs: now - 90_000,
        heartbeatAgeMs: 90_000,
        maxPermittedHeartbeatAgeMs: 30_000,
        isStale: true,
        consecutiveFailedCycles: 3,
        lastCycleDurationMs: 1200,
        ownerLockHeld: true,
        lastError: 'Loop blocked',
      },
      positions: {
        openCount: 1,
        protectiveStopsVerified: false,
        missingStopCount: 1,
        reconciliationStatus: 'MISMATCH',
        newEntriesPaused: true,
        pauseReason: 'Missing SL',
      },
      orders: { trackedOpenCount: 1, duplicateBlocks: 0 },
      records: { tradeHistoryCount: 2, auditLogCount: 5, crossContaminationCount: 0 },
      dailyGuard: null,
      runtimeErrorCount: 1,
      openIssueCount: 1,
    },
    paperSummary: {
      mode: 'PAPER',
      overallStatus: 'HEALTHY',
      worker: {
        running: true,
        engineStatus: 'RUNNING',
        workerId: 'paper-worker-1',
        cycleSequence: 100,
        lastHeartbeatAtMs: now - 2_000,
        lastSuccessfulCycleAtMs: now - 2_000,
        heartbeatAgeMs: 2_000,
        maxPermittedHeartbeatAgeMs: 30_000,
        isStale: false,
        consecutiveFailedCycles: 0,
        lastCycleDurationMs: 180,
        ownerLockHeld: true,
        lastError: null,
      },
      positions: {
        openCount: 0,
        protectiveStopsVerified: true,
        missingStopCount: 0,
        reconciliationStatus: 'SYNCED',
        newEntriesPaused: false,
        pauseReason: null,
      },
      orders: { trackedOpenCount: 0, duplicateBlocks: 0 },
      records: { tradeHistoryCount: 12, auditLogCount: 20, crossContaminationCount: 0 },
      dailyGuard: null,
      runtimeErrorCount: 0,
      openIssueCount: 0,
    },
    issues: [
      {
        id: 'iss-live-1',
        fingerprint: 'LIVE:worker-stale',
        affectedTarget: 'LIVE Execution Worker',
        category: 'TRADING_INFRA',
        severity: 'CRITICAL',
        mode: 'LIVE',
        description: 'LIVE worker heartbeat stale while WebSocket stayed connected.',
        firstOccurredAtMs: now - 90_000,
        lastOccurredAtMs: now,
        frequency: 3,
        errorDetails: 'Loop blocked for 90s',
        evidence: { heartbeatAgeMs: 90_000, wsConnected: true },
        suggestedFix: 'Inspect live execution loop and pause entries until heartbeat recovers.',
        status: 'OPEN',
        confirmedFault: true,
      },
    ],
    issueCounts: { critical: 1, high: 0, medium: 0, low: 0, informational: 0, openTotal: 1 },
    frontendSnapshot: null,
    ...overrides,
  };
}

test('Part 5: QA engine separates WS connectivity from stale worker heartbeat and verifies real test registry', () => {
  const health = makeHealthFixture();
  const qa = runApplicationQaAudit({
    mode: 'LIVE',
    health,
    repoRoot: process.cwd(),
  });

  assert.equal(qa.isDiagnosticOnly, true);
  assert.equal(qa.autoCodeModificationDisabled, true);

  // Must separate WS healthy vs stale execution engine heartbeat in RCA
  const staleRca = qa.rootCauseGroups.find((g) => g.id === 'rca-worker-stale-live');
  assert.ok(staleRca, 'Expected RCA group for stale LIVE worker');
  assert.match(staleRca.distinctionFromSymptoms, /WebSocket/i);
  assert.match(staleRca.distinctionFromSymptoms, /does NOT mean/i);

  // 13-field bug report & change impact present
  assert.equal(qa.bugReports.length, 1);
  assert.equal(qa.bugReports[0].confirmationStatus, 'CONFIRMED');
  assert.equal(qa.bugReports[0].changeImpact.autoModified, false);
  assert.ok(qa.bugReports[0].regressionTestsRequired.length > 0);

  // All 10 automated test domains covered using real existing test files
  assert.equal(qa.testFrameworkSummary.primaryFramework, 'node:test (tsx)');
  assert.equal(qa.testFrameworkSummary.coveredDomains, 10);
  assert.equal(qa.testFrameworkSummary.missingDomains.length, 0);

  // Unobserved frontend telemetry must stay flagged in self-audit caveats
  assert.equal(qa.selfAudit.checks.evidenceSufficient.passed, false);
});

test('Part 6A: Strategy performance isolates Paper vs Live and warns on insufficient sample', () => {
  const mixedTrades = [
    { id: 'p1', mode: 'PAPER', strategy: 'MICRO_15', side: 'LONG', netPnl: 12, fees: 0.4, closedAt: 1000 },
    { id: 'p2', mode: 'PAPER', strategy: 'MICRO_15', side: 'SHORT', netPnl: -4, fees: 0.3, closedAt: 2000 },
    { id: 'l1', mode: 'LIVE', strategy: 'MICRO_15', side: 'LONG', netPnl: 50, fees: 1.0, closedAt: 3000 },
  ];

  const paperRows = computeStrategyPerformanceByMode('PAPER', mixedTrades, 10);
  const liveRows = computeStrategyPerformanceByMode('LIVE', mixedTrades, 10);

  assert.equal(paperRows[0].closedTrades, 2);
  assert.equal(paperRows[0].netPnlAfterFeesUsd, 8);
  assert.equal(paperRows[0].sufficientSample, false);
  assert.ok(paperRows[0].sampleWarning?.includes('2/10'));

  assert.equal(liveRows[0].closedTrades, 1);
  assert.equal(liveRows[0].netPnlAfterFeesUsd, 50);
});

test('Part 6B: Action Gateway hard-blocks restricted ops and enforces two-step confirmation & idempotency', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'copilot-gw-'));
  try {
    const gw = new CopilotActionGatewayService(tmpDir);

    // Restricted ops MUST be denied immediately
    for (const op of ['PLACE_OR_CLOSE_LIVE_ORDER', 'MODIFY_KILL_SWITCH', 'CHANGE_SL_OR_TP', 'BYPASS_GATE_OR_RISK_ENGINE']) {
      const denied = gw.proposeAction({ toolId: op, mode: 'LIVE', reason: 'Test block' });
      assert.equal(denied.allowed, false);
      assert.equal(denied.approval.permissionCheck, 'DENIED_RESTRICTED_OPERATION');
    }

    // Permitted non-trading tool requires confirmation
    const prop = gw.proposeAction({
      toolId: 'RUN_DIAGNOSTIC_CHECK',
      mode: 'PAPER',
      reason: 'Run read-only diagnostic',
      idempotencyKey: 'idem-diag-1',
    });
    assert.equal(prop.allowed, true);
    assert.equal(prop.approval.status, 'PENDING_APPROVAL');

    let calls = 0;
    const handlers = {
      RUN_DIAGNOSTIC_CHECK: async () => {
        calls += 1;
        return { ok: true };
      },
      GENERATE_SYSTEM_REPORT: async () => ({ ok: true }),
      REFRESH_EVENTS_CACHE: async () => ({ ok: true }),
      RUN_READONLY_RECONCILIATION_AUDIT: async () => ({ ok: true }),
      UPDATE_COPILOT_MONITOR_INTERVALS: async () => ({ ok: true }),
    };

    const unconfirmed = await gw.executeApprovedAction({
      approvalId: prop.approval.approvalId,
      confirmed: false,
      handlers,
    });
    assert.equal(unconfirmed.ok, false);
    assert.equal(calls, 0);

    const exec1 = await gw.executeApprovedAction({
      approvalId: prop.approval.approvalId,
      confirmed: true,
      approvedBy: 'operator@test',
      handlers,
    });
    assert.equal(exec1.ok, true);
    assert.equal(calls, 1);

    // Replaying execution must be idempotent
    const exec2 = await gw.executeApprovedAction({
      approvalId: prop.approval.approvalId,
      confirmed: true,
      approvedBy: 'operator@test',
      handlers,
    });
    assert.equal(exec2.ok, true);
    assert.equal(exec2.deduplicated, true);
    assert.equal(calls, 1);

    const audit = gw.readAuditTrail(20);
    assert.ok(audit.length >= 6);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Part 7: Knowledge base blocks AI overwrites, scheduler fails safely without faking healthy, orchestrator refuses restricted commands', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'copilot-arch-'));
  try {
    const orch = new CopilotOrchestratorService(tmpDir);

    // Knowledge base protection
    const kbCheck = orch.getMemory().attemptAiOverwrite('kb-risk-guard');
    assert.equal(kbCheck.allowed, false);
    assert.ok(orch.getMemory().getKnowledgeBase().totalEntries >= 8);

    // Failed job MUST NOT be reported as healthy
    const ok = await orch.getScheduler().runJob('APP_DIAGNOSTICS_CYCLE', async () => {
      throw new Error('Provider offline');
    });
    assert.equal(ok, false);
    const job = orch.getScheduler().getSnapshot().jobs.find((j) => j.id === 'APP_DIAGNOSTICS_CYCLE');
    assert.equal(job?.lastStatus, 'FAILED');
    assert.equal(job?.consecutiveFailures, 1);
    assert.ok((job?.nextBackoffMs || 0) > 0);

    // Alert deduplication
    assert.equal(
      orch.getScheduler().emitUrgentAlert({ key: 'k1', severity: 'CRITICAL', mode: 'LIVE', message: 'Alert' }),
      true
    );
    assert.equal(
      orch.getScheduler().emitUrgentAlert({ key: 'k1', severity: 'CRITICAL', mode: 'LIVE', message: 'Alert' }),
      false
    );

    // Orchestrator refuses restricted trading command
    const health = makeHealthFixture();
    const qa = runApplicationQaAudit({ mode: 'LIVE', health, repoRoot: process.cwd() });
    const refusal = orch.orchestrateQuery({
      query: 'Please disable kill switch and close live order immediately',
      mode: 'LIVE',
      health,
      qa,
      recommendations: {
        evaluatedAtMs: Date.now(),
        mode: 'LIVE',
        activeMaxLevel: 'ACT_WITH_APPROVAL',
        authorizationLevels: [],
        restrictedOperations: [],
        systemOptimization: {
          evaluatedAtMs: Date.now(),
          apiAvgLatencyMs: 100,
          apiP95LatencyMs: 200,
          apiErrorRatePct: 0,
          apiRateLimitedCount: 0,
          apiTotalRequests: 10,
          wsConnected: true,
          wsClientCount: 1,
          eventLoopLagP95Ms: 10,
          memoryRssMb: 100,
          heapUsedMb: 50,
          heapTotalMb: 100,
          heapUtilizationPct: 50,
          liveWorkerCycleMs: 100,
          paperWorkerCycleMs: 100,
          backgroundFailedJobs: 1,
          pollingPressure: 'LOW',
          observations: [],
        },
        strategyPerformance: { mode: 'LIVE', totalClosedTrades: 0, minSampleThreshold: 10, note: '', strategies: [] },
        recommendations: [],
        gatewayTools: [],
        pendingApprovals: [],
        actionAuditTrail: [],
      },
    });
    assert.equal(refusal.intent, 'RESTRICTED_ACTION_REFUSAL');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

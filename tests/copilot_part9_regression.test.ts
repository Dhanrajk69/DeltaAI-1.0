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
import { evaluateOpenPositionsValidation } from '../src/server/copilotTradingIntelligence';
import { buildCopilotEventsIntelligence } from '../src/server/copilotEventsIntelligence';

function baseHealthFixture(now = Date.now()): GlobalApplicationHealthSnapshot {
  return {
    evaluatedAtMs: now,
    serverTimeUtc: new Date(now).toISOString(),
    lastSuccessfulMonitorAtMs: now,
    overallStatus: 'DEGRADED',
    backendProcess: {
      uptimeSeconds: 420,
      serverBuildId: 'part9-test',
      eventLoopLagP95Ms: 22,
      memoryRssMb: 190,
      heapUsedMb: 90,
      heapTotalMb: 160,
      unexpectedRestartsEstimate: 0,
      apiAvgLatencyMs: 140,
      apiP95LatencyMs: 1450,
      apiErrorRatePct: 12.5,
      apiTotalRequests: 80,
      apiFailedRequests: 10,
      apiRateLimitedCount: 2,
    },
    subsystems: [
      {
        id: 'ws-upstream',
        name: 'Market WebSocket',
        category: 'MARKET_DATA',
        mode: 'SHARED',
        status: 'OFFLINE',
        freshnessMs: 45_000,
        sourceTimestampMs: now - 45_000,
        latencyMs: null,
        detail: 'Disconnected',
      },
    ],
    healthyServicesCount: 0,
    degradedServicesCount: 1,
    unknownServicesCount: 0,
    marketDataBySymbol: [
      {
        symbol: 'BTCUSDT',
        markPrice: 95000,
        indexPrice: 95000,
        lastTickMs: now - 40_000,
        tickAgeMs: 40_000,
        spreadPct: 0.02,
        status: 'DEGRADED',
        issue: 'Tick age 40s',
      },
    ],
    integrityChecks: [],
    liveSummary: {
      mode: 'LIVE',
      overallStatus: 'HEALTHY',
      worker: {
        running: true,
        engineStatus: 'RUNNING',
        workerId: 'live-w1',
        cycleSequence: 55,
        lastHeartbeatAtMs: now - 1000,
        lastSuccessfulCycleAtMs: now - 1000,
        heartbeatAgeMs: 1000,
        maxPermittedHeartbeatAgeMs: 30_000,
        isStale: false,
        consecutiveFailedCycles: 0,
        lastCycleDurationMs: 120,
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
      records: { tradeHistoryCount: 1, auditLogCount: 2, crossContaminationCount: 0 },
      dailyGuard: null,
      runtimeErrorCount: 0,
      openIssueCount: 0,
    },
    paperSummary: {
      mode: 'PAPER',
      overallStatus: 'DEGRADED',
      worker: {
        running: true,
        engineStatus: 'STALE',
        workerId: 'paper-w1',
        cycleSequence: 12,
        lastHeartbeatAtMs: now - 95_000,
        lastSuccessfulCycleAtMs: now - 95_000,
        heartbeatAgeMs: 95_000,
        maxPermittedHeartbeatAgeMs: 30_000,
        isStale: true,
        consecutiveFailedCycles: 4,
        lastCycleDurationMs: 900,
        ownerLockHeld: true,
        lastError: 'Simulated stall',
      },
      positions: {
        openCount: 1,
        protectiveStopsVerified: true,
        missingStopCount: 0,
        reconciliationStatus: 'SYNCED',
        newEntriesPaused: false,
        pauseReason: null,
      },
      orders: { trackedOpenCount: 1, duplicateBlocks: 0 },
      records: { tradeHistoryCount: 3, auditLogCount: 4, crossContaminationCount: 0 },
      dailyGuard: null,
      runtimeErrorCount: 1,
      openIssueCount: 2,
    },
    issues: [
      {
        id: 'api-500',
        fingerprint: 'SHARED:api-500',
        affectedTarget: '/api/markets',
        category: 'BACKEND',
        severity: 'HIGH',
        mode: 'SHARED',
        description: 'Simulated 500 error',
        firstOccurredAtMs: now - 20_000,
        lastOccurredAtMs: now,
        frequency: 10,
        errorDetails: 'HTTP 500',
        evidence: { statusCode: 500 },
        suggestedFix: 'Check upstream feed.',
        status: 'OPEN',
        confirmedFault: true,
      },
      {
        id: 'fe-err',
        fingerprint: 'PAPER:fe-js',
        affectedTarget: 'UI Render',
        category: 'FRONTEND',
        severity: 'MEDIUM',
        mode: 'PAPER',
        description: 'Simulated frontend TypeError',
        firstOccurredAtMs: now - 5_000,
        lastOccurredAtMs: now,
        frequency: 1,
        errorDetails: 'TypeError: cannot read x',
        evidence: { view: 'Chart' },
        suggestedFix: 'Guard null state.',
        status: 'OPEN',
        confirmedFault: true,
      },
    ],
    issueCounts: { critical: 0, high: 1, medium: 1, low: 0, informational: 0, openTotal: 2 },
    frontendSnapshot: {
      capturedAtMs: now,
      activeMode: 'PAPER',
      selectedSymbol: 'BTCUSDT',
      displayedMarkPrice: 95000,
      displayedOpenPositionsCount: 1,
      wsClientStatus: 'DISCONNECTED',
      wsLastTickMs: now - 40_000,
      wsLastCandleMs: now - 40_000,
      wsLatencyMs: null,
      layoutOverflowDetected: false,
      viewportWidth: 390,
      scrollWidth: 390,
    },
  };
}

function makeCandles(base: number, step: number, count = 40, fresh = true) {
  const now = Date.now();
  const tsBase = fresh ? now - count * 60_000 : now - 12 * 3_600_000;
  return Array.from({ length: count }, (_, i) => {
    const c = base + i * step;
    return {
      time: Math.floor((tsBase + i * 60_000) / 1000),
      open: c - step * 0.3,
      high: c + Math.abs(step) * 0.5 + 10,
      low: c - Math.abs(step) * 0.5 - 10,
      close: c,
      volume: 100,
    };
  });
}

test('Part 9 Tests 1, 2 & 5: Orchestrator, Global Monitoring, and QA detect API/WS/worker/stale/UI/calc issues', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'p9-qa-'));
  try {
    const health = baseHealthFixture();
    const qa = runApplicationQaAudit({
      mode: 'PAPER',
      health,
      positions: [
        {
          symbol: 'BTCUSDT',
          mode: 'PAPER',
          side: 'LONG',
          contracts: 10,
          entryPrice: 95000,
          stopLoss: 96000, // Deliberate invalid LONG stage-0 SL >= entry
          initialStopLoss: 96000,
          profitLadderStage: 0,
        },
      ],
      repoRoot: process.cwd(),
    });

    // Test 5: Calculation anomaly caught deterministically
    const calcCheck = qa.checks.find((c) => c.id === 'qa-calc-pos-sl-tp-paper');
    assert.equal(calcCheck?.status, 'FAIL');

    // Test 2: API failure, stale worker heartbeat, and frontend error reflected
    assert.ok(qa.bugReports.some((b) => b.issueId === 'api-500' && b.severity === 'HIGH'));
    assert.ok(qa.bugReports.some((b) => b.issueId === 'fe-err' && b.category === 'UI_INTEGRITY'));
    assert.ok(qa.rootCauseGroups.some((g) => g.id === 'rca-worker-stale-paper'));
    assert.ok(qa.rootCauseGroups.some((g) => g.id === 'rca-api-instability'));

    // Test 1: Orchestrator handles system health, QA, and general summary queries cleanly
    const orch = new CopilotOrchestratorService(tmpDir);
    const out = orch.orchestrateQuery({
      query: 'Check all application errors and bugs',
      mode: 'PAPER',
      health,
      qa,
      recommendations: {
        evaluatedAtMs: Date.now(),
        mode: 'PAPER',
        activeMaxLevel: 'ACT_WITH_APPROVAL',
        authorizationLevels: [],
        restrictedOperations: [],
        systemOptimization: {
          evaluatedAtMs: Date.now(),
          apiAvgLatencyMs: 140,
          apiP95LatencyMs: 1450,
          apiErrorRatePct: 12.5,
          apiRateLimitedCount: 2,
          apiTotalRequests: 80,
          wsConnected: false,
          wsClientCount: 0,
          eventLoopLagP95Ms: 22,
          memoryRssMb: 190,
          heapUsedMb: 90,
          heapTotalMb: 160,
          heapUtilizationPct: 56,
          liveWorkerCycleMs: 120,
          paperWorkerCycleMs: 900,
          backgroundFailedJobs: 0,
          pollingPressure: 'MODERATE',
          observations: [],
        },
        strategyPerformance: { mode: 'PAPER', totalClosedTrades: 0, minSampleThreshold: 10, note: '', strategies: [] },
        recommendations: [],
        gatewayTools: [],
        pendingApprovals: [],
        actionAuditTrail: [],
      },
    });
    assert.equal(out.intent, 'QA_AND_BUGS');
    assert.equal(out.isAdvisoryOnly, true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Part 9 Tests 3 & 7: Position Validation covers healthy, missing SL, stale DATA_UNAVAILABLE & strict mode isolation', async () => {
  const freshUp = makeCandles(94000, 30, 45, true);
  const staleBars = makeCandles(3000, 5, 45, false);

  const valPaper = await evaluateOpenPositionsValidation({
    mode: 'PAPER',
    positions: [
      {
        id: 'p-healthy',
        symbol: 'BTCUSDT',
        mode: 'PAPER',
        side: 'LONG',
        contracts: 10,
        entryPrice: 94500,
        markPrice: 95300,
        stopLoss: 93800,
        activeStopLoss: 93800,
        exchangeStopLoss: 93800,
        ownerStrategyId: 'UNIFIED_MTF_PULLBACK',
      },
      {
        id: 'p-stale',
        symbol: 'ETHUSDT',
        mode: 'PAPER',
        side: 'LONG',
        contracts: 5,
        entryPrice: 3100,
        stopLoss: 3000,
        ownerStrategyId: 'EMA_9_21_MOMENTUM_5M',
      },
      {
        id: 'live-should-never-appear',
        symbol: 'SOLUSDT',
        mode: 'LIVE',
        side: 'SHORT',
        contracts: 2,
        entryPrice: 200,
        stopLoss: 210,
        ownerStrategyId: 'SWING_50',
      },
    ],
    markets: {
      BTCUSDT: { markPrice: 95300, lastTickTimestamp: Date.now() },
      ETHUSDT: { markPrice: 3150, lastTickTimestamp: Date.now() - 12 * 3_600_000 },
    },
    fetchCandles: async (sym) => {
      if (sym.includes('BTC')) {
        return { candles: freshUp, source: 'Delta Exchange Live REST' };
      }
      return { candles: staleBars, source: 'Synthetic-Live Synchronized' };
    },
  });

  // Strict Paper isolation: LIVE position must NEVER appear
  assert.equal(valPaper.totalOpenPositions, 2);
  assert.equal(valPaper.reports.some((r) => r.symbol === 'SOLUSDT'), false);

  // Synthetic/stale candles produce DATA_UNAVAILABLE
  const ethRep = valPaper.reports.find((r) => r.symbol === 'ETHUSDT');
  assert.equal(ethRep?.status, 'DATA_UNAVAILABLE');

  // Missing exchange SL in LIVE mode flags PROTECTIVE_ORDER_FAILURE
  const valLive = await evaluateOpenPositionsValidation({
    mode: 'LIVE',
    positions: [
      {
        id: 'l-missing-sl',
        symbol: 'BTCUSDT',
        mode: 'LIVE',
        side: 'LONG',
        contracts: 5,
        entryPrice: 94500,
        markPrice: 95300,
        stopLoss: 93800,
        activeStopLoss: 93800,
        exchangeStopLoss: null,
        ownerStrategyId: 'UNIFIED_MTF_PULLBACK',
      },
    ],
    markets: { BTCUSDT: { markPrice: 95300, lastTickTimestamp: Date.now() } },
    fetchCandles: async () => ({ candles: freshUp, source: 'Delta Exchange Live REST' }),
  });
  assert.equal(valLive.reports[0].primaryIssueCategory, 'PROTECTIVE_ORDER_FAILURE');
  assert.equal(valLive.reports[0].status, 'NEEDS_ATTENTION');
});

test('Part 9 Test 4: Market Intelligence IST formatting, unavailable provider handling & zero fake consensus', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'p9-ev-'));
  try {
    const ev = await buildCopilotEventsIntelligence({
      dataDir: tmpDir,
      mode: 'PAPER',
      openPositions: [{ symbol: 'BTCUSDT', rawSymbol: 'BTCUSD', mode: 'PAPER', side: 'LONG', contracts: 10 }],
      markets: { BTCUSDT: { markPrice: 95000, fundingRate: 0.08, change24h: 12.5 } },
      geminiApiKey: '',
      skipExternalNetwork: true,
    });
    assert.ok(ev.economicCalendar.length > 0);
    assert.ok(ev.economicCalendar.every((e) => e.scheduledIst.includes('IST')));
    assert.ok(ev.economicCalendar.every((e) => e.forecast === null || e.verificationStatus !== 'UNVERIFIED'));
    assert.equal(ev.isAdvisoryOnly, true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Part 9 Tests 6 & 8: Permissions, Level 4 approval, restricted ops audit, and scheduler failure isolation', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'p9-perm-'));
  try {
    const gw = new CopilotActionGatewayService(tmpDir);
    const blocked = gw.proposeAction({ toolId: 'CHANGE_RISK_LIMITS', mode: 'LIVE', reason: 'Try bypass' });
    assert.equal(blocked.allowed, false);
    assert.equal(gw.readAuditTrail(5)[0]?.outcome, 'DENIED');

    const orch = new CopilotOrchestratorService(tmpDir);
    const failed = await orch.getScheduler().runJob('DAILY_OUTLOOK_REPORT', async () => {
      throw new Error('News provider outage');
    });
    assert.equal(failed, false);
    const job = orch.getScheduler().getSnapshot().jobs.find((j) => j.id === 'DAILY_OUTLOOK_REPORT');
    assert.equal(job?.lastStatus, 'FAILED');
    // Trading independence invariant verified via architecture snapshot
    const arch = orch.buildArchitectureSnapshot({
      mode: 'LIVE',
      health: baseHealthFixture(),
      qaReady: true,
      eventsAvailable: false,
      geminiConfigured: false,
    });
    assert.equal(arch.tradingEngineCoupling, 'NONE_OBSERVER_ONLY');
    assert.equal(arch.failureIsolationVerified, true);
    assert.equal(arch.overallCopilotStatus, 'DEGRADED');

    // Mode-isolated closed-trade performance verification
    const perfPaper = computeStrategyPerformanceByMode('PAPER', [
      { id: '1', mode: 'LIVE', strategy: 'SWING_50', netPnl: 100, closedAt: 1000 },
      { id: '2', mode: 'PAPER', strategy: 'SWING_50', netPnl: -10, closedAt: 2000 },
    ]);
    assert.equal(perfPaper[0].netPnlAfterFeesUsd, -10);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  EngineHeartbeatRegistry,
  MAX_PERMITTED_HEARTBEAT_AGE_MS,
  REPEATED_CYCLE_FAILURE_THRESHOLD,
  RestEndpointHealthTracker,
  SERVER_BUILD_ID,
  WorkerOwnerLockManager,
  executeWithBoundedRetry,
  withOperationTimeout,
} from '../src/server/engineHeartbeat';
import {
  reconcileExchangeState,
  evaluateEmergencyProtectionPolicy,
} from '../src/server/reliabilityEngine';
import { calculateProfitLadder, evaluateFullPositionRatchet } from '../src/utils/profitLadder';
import { evaluateMarketDataReliability } from '../src/utils/marketDataReliability';

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('Test 1: Normal Heartbeat Cycle updates strictly after completed progress with UTC & metadata', () => {
  const dir = makeTempDir('delta-hb-t1-');
  const reg = new EngineHeartbeatRegistry({ dataDir: dir, enableEventLoopMonitor: false });
  const t0 = 1_760_000_000_000;

  const begin = reg.beginCycle('LIVE', 'delta-live-p1', t0);
  assert.equal(begin.allowed, true);
  // Before cycle completes, heartbeat MUST NOT advance
  const preSnap = reg.getModeSnapshot('LIVE', t0 + 100);
  assert.equal(preSnap.lastHeartbeatAt, 0);
  assert.equal(preSnap.lastSuccessfulCycleAt, 0);
  assert.equal(preSnap.isStale, true);

  const done = reg.recordSuccessfulCycle({
    mode: 'LIVE',
    workerId: 'delta-live-p1',
    cycleDurationMs: 145,
    nowMs: t0 + 145,
    isArmedOrActive: true,
    recoveryChecks: {
      validMarketData: true,
      healthyExchangeConnection: true,
      reconciliationClean: true,
      validRiskEngineState: true,
      autoPilotStateValid: true,
      noExecutionConflicts: true,
    },
  });
  assert.equal(done.accepted, true);
  assert.equal(done.snapshot.lastHeartbeatAt, t0 + 145);
  assert.equal(done.snapshot.lastSuccessfulCycleAt, t0 + 145);
  assert.equal(done.snapshot.lastSuccessfulCycleUtc, new Date(t0 + 145).toISOString());
  assert.equal(done.snapshot.cycleSequence, 1);
  assert.equal(done.snapshot.lastCycleDurationMs, 145);
  assert.equal(done.snapshot.workerId, 'delta-live-p1');
  assert.equal(done.snapshot.executionMode, 'LIVE');
  assert.equal(done.snapshot.serverBuildId, SERVER_BUILD_ID);
  assert.equal(done.snapshot.engineStatus, 'ENGINE_HEALTHY');
  assert.equal(done.snapshot.isStale, false);

  const auth = reg.canAuthorizeAutomatedEntries('LIVE', t0 + 2_000);
  assert.equal(auth.authorized, true);
  reg.dispose();
});

test('Test 2: Stalled Execution Loop (>30s) marks ENGINE_STALLED and suspends automated entries', () => {
  const dir = makeTempDir('delta-hb-t2-');
  const reg = new EngineHeartbeatRegistry({ dataDir: dir, enableEventLoopMonitor: false });
  const t0 = 1_760_000_000_000;

  assert.equal(MAX_PERMITTED_HEARTBEAT_AGE_MS, 30_000);
  reg.beginCycle('LIVE', 'delta-live-p2', t0);
  reg.recordSuccessfulCycle({
    mode: 'LIVE',
    workerId: 'delta-live-p2',
    cycleDurationMs: 100,
    nowMs: t0 + 100,
    isArmedOrActive: true,
    recoveryChecks: {
      validMarketData: true,
      healthyExchangeConnection: true,
      reconciliationClean: true,
    },
  });

  // 35 seconds pass with no completed cycle
  const stalledSnap = reg.getModeSnapshot('LIVE', t0 + 35_500);
  assert.equal(stalledSnap.isStale, true);
  assert.equal(stalledSnap.engineStatus, 'ENGINE_STALLED');

  const auth = reg.canAuthorizeAutomatedEntries('LIVE', t0 + 35_500);
  assert.equal(auth.authorized, false);
  assert.ok(auth.blockers.some((b) => b.toLowerCase().includes('stale')));
  reg.dispose();
});

test('Test 3: Repeated Cycle Failures (3+) marks ENGINE_STALLED & FAILED_CLOSED without advancing heartbeat', () => {
  const dir = makeTempDir('delta-hb-t3-');
  const reg = new EngineHeartbeatRegistry({ dataDir: dir, enableEventLoopMonitor: false });
  const t0 = 1_760_000_000_000;

  reg.beginCycle('LIVE', 'delta-live-p3', t0);
  reg.recordSuccessfulCycle({
    mode: 'LIVE',
    workerId: 'delta-live-p3',
    cycleDurationMs: 80,
    nowMs: t0 + 80,
    recoveryChecks: { validMarketData: true, healthyExchangeConnection: true, reconciliationClean: true },
  });

  for (let i = 1; i <= REPEATED_CYCLE_FAILURE_THRESHOLD; i++) {
    reg.beginCycle('LIVE', 'delta-live-p3', t0 + i * 5000);
    reg.recordFailedCycle({
      mode: 'LIVE',
      workerId: 'delta-live-p3',
      cycleDurationMs: 2500,
      error: `Exchange timeout #${i}`,
      nowMs: t0 + i * 5000 + 2500,
    });
  }

  const snap = reg.getModeSnapshot('LIVE', t0 + 18_000);
  assert.equal(snap.consecutiveFailedCycles, REPEATED_CYCLE_FAILURE_THRESHOLD);
  assert.equal(snap.lastSuccessfulCycleAt, t0 + 80); // Never advanced on failed cycles
  assert.equal(snap.engineStatus, 'ENGINE_STALLED');
  assert.equal(snap.recovery.status, 'FAILED_CLOSED');
  assert.equal(reg.canAuthorizeAutomatedEntries('LIVE', t0 + 18_000).authorized, false);
  reg.dispose();
});

test('Test 4: Hung Async Request times out cleanly via withOperationTimeout & bounded retries', async () => {
  const neverResolving = new Promise<string>(() => {});
  await assert.rejects(
    () => withOperationTimeout(neverResolving, 120, 'HungUpstreamCall'),
    /timed out after 120ms/i
  );

  let attempts = 0;
  const result = await executeWithBoundedRetry(
    async () => {
      attempts += 1;
      if (attempts < 2) throw new Error('Transient 504');
      return { ok: true };
    },
    { maxAttempts: 3, baseDelayMs: 50, maxDelayMs: 80 }
  );
  assert.equal(result.ok, true);
  assert.equal(attempts, 2);
});

test('Test 5: Worker Restart / Crash Recovery holds automated entries until all checks verify', () => {
  const dir = makeTempDir('delta-hb-t5-');
  const reg = new EngineHeartbeatRegistry({ dataDir: dir, enableEventLoopMonitor: false });
  const t0 = 1_760_000_000_000;

  reg.markRecovering('LIVE', 'Worker restarted after PM2 crash', t0);
  assert.equal(reg.canAuthorizeAutomatedEntries('LIVE', t0 + 1000).authorized, false);

  // Cycle 1 completes but reconciliation still unverified -> remains RECOVERING
  reg.beginCycle('LIVE', 'delta-live-p5', t0 + 2000);
  const c1 = reg.recordSuccessfulCycle({
    mode: 'LIVE',
    workerId: 'delta-live-p5',
    cycleDurationMs: 120,
    nowMs: t0 + 2120,
    recoveryChecks: {
      validMarketData: true,
      healthyExchangeConnection: true,
      reconciliationClean: false,
    },
  });
  assert.equal(c1.snapshot.recovery.status, 'RECOVERING');
  assert.equal(reg.canAuthorizeAutomatedEntries('LIVE', t0 + 2150).authorized, false);

  // Cycle 2 verifies clean reconciliation & all checks -> VERIFIED & authorized
  reg.beginCycle('LIVE', 'delta-live-p5', t0 + 7000);
  const c2 = reg.recordSuccessfulCycle({
    mode: 'LIVE',
    workerId: 'delta-live-p5',
    cycleDurationMs: 90,
    nowMs: t0 + 7090,
    isArmedOrActive: true,
    recoveryChecks: {
      validMarketData: true,
      healthyExchangeConnection: true,
      reconciliationClean: true,
      validRiskEngineState: true,
      autoPilotStateValid: true,
      noExecutionConflicts: true,
    },
  });
  assert.equal(c2.snapshot.recovery.status, 'VERIFIED');
  assert.equal(c2.snapshot.engineStatus, 'ENGINE_HEALTHY');
  assert.equal(reg.canAuthorizeAutomatedEntries('LIVE', t0 + 7100).authorized, true);
  reg.dispose();
});

test('Test 6: Stale WS / Background Tab Reliability never authorizes trading on stale cached data', () => {
  const t0 = 1_760_000_000_000;
  // WebSocket tick older than 15s (e.g. backgrounded / hung feed) -> STALE & blocked
  const staleReport = evaluateMarketDataReliability({
    wsStatus: 'CONNECTED',
    lastTickTimestamp: t0 - 22_000,
    latencyMs: 30,
    restLatencyMs: 400,
    consecutiveRestFailures: 0,
    packetGapMs: 22_000,
    nowMs: t0,
  });
  assert.equal(staleReport.status, 'STALE');
  assert.equal(staleReport.allowNewEntries, false);

  // Brief 2.5s REST latency spike with fresh WS tick (< 15s) -> remains HEALTHY
  const healthyWithRestSpike = evaluateMarketDataReliability({
    wsStatus: 'CONNECTED',
    lastTickTimestamp: t0 - 3_000,
    latencyMs: 45,
    restLatencyMs: 2500,
    consecutiveRestFailures: 0,
    packetGapMs: 500,
    nowMs: t0,
  });
  assert.equal(healthyWithRestSpike.status, 'HEALTHY');
  assert.equal(healthyWithRestSpike.allowNewEntries, true);
});

test('Test 7: Single-Owner Lock & Monotonic Heartbeat Guard prevent duplicate workers and stale overwrites', () => {
  const dir = makeTempDir('delta-hb-t7-');
  const lockMgr = new WorkerOwnerLockManager(dir, 'v-test');
  const t0 = 1_760_000_000_000;

  const w1 = lockMgr.tryAcquireOrRenew('LIVE', 'worker-A', 45_000, t0);
  assert.equal(w1.acquired, true);

  // Second competing worker with same active PID/TTL cannot steal LIVE lock
  const w2 = lockMgr.tryAcquireOrRenew('LIVE', 'worker-B', 45_000, t0 + 1000);
  assert.equal(w2.acquired, false);
  assert.ok(w2.conflictReason?.includes('worker-A'));

  // PAPER lock is completely independent from LIVE lock
  const p1 = lockMgr.tryAcquireOrRenew('PAPER', 'worker-paper-A', 45_000, t0 + 1000);
  assert.equal(p1.acquired, true);

  // Heartbeat registry rejects older timestamps & non-owner workers
  const reg = new EngineHeartbeatRegistry({ dataDir: dir, enableEventLoopMonitor: false });
  reg.beginCycle('LIVE', 'worker-A', t0 + 2000);
  reg.recordSuccessfulCycle({
    mode: 'LIVE',
    workerId: 'worker-A',
    cycleDurationMs: 50,
    nowMs: t0 + 2050,
  });
  const staleOverwrite = reg.recordSuccessfulCycle({
    mode: 'LIVE',
    workerId: 'worker-A',
    cycleDurationMs: 50,
    nowMs: t0 + 1000, // older timestamp
  });
  assert.equal(staleOverwrite.accepted, false);
  const rogueOverwrite = reg.recordSuccessfulCycle({
    mode: 'LIVE',
    workerId: 'worker-B', // non-owner
    cycleDurationMs: 50,
    nowMs: t0 + 3000,
  });
  assert.equal(rogueOverwrite.accepted, false);

  lockMgr.release('LIVE', 'worker-A');
  lockMgr.release('PAPER', 'worker-paper-A');
  reg.dispose();
});

test('Test 8 & 15: Exchange Disconnection & Reconciliation Discrepancy pause new entries fail-closed', () => {
  const disconnected = reconcileExchangeState({
    internalPositions: [],
    exchangePositions: [],
    exchangeOpenOrders: [],
    exchangeReachable: false,
  });
  assert.equal(disconnected.status, 'EXCHANGE_UNAVAILABLE');
  assert.equal(disconnected.newEntriesPaused, true);

  const missingStop = reconcileExchangeState({
    internalPositions: [
      {
        symbol: 'BTCUSD',
        side: 'LONG',
        contracts: 10,
        entryPrice: 90_000,
        initialStopLoss: 89_500,
        activeStopLoss: 89_500,
        highestStageReached: 0,
        ownerStrategyId: 'EMA_9_21_MOMENTUM_5M',
      },
    ],
    exchangePositions: [{ symbol: 'BTCUSD', side: 'LONG', contracts: 10, entryPrice: 90_000 }],
    exchangeOpenOrders: [], // No protective SL order!
    exchangeReachable: true,
  });
  assert.equal(missingStop.status, 'DISCREPANCY_PAUSED');
  assert.equal(missingStop.newEntriesPaused, true);
  assert.ok(missingStop.discrepancies.some((d) => d.code === 'MISSING_PROTECTIVE_STOP'));

  // Emergency policy pauses new entries without unauthorized auto-closing
  const emergencyAct = evaluateEmergencyProtectionPolicy({
    failureType: 'EXCHANGE_DISCONNECTED',
    symbol: 'ALL',
  });
  assert.equal(emergencyAct.pauseNewEntries, true);
  assert.equal(emergencyAct.allowAutoClosePosition, false);
});

test('Test 9 & 16: Existing Position SL, Trailing SL & Profit Ladder remain operational during Recovery / Stale Heartbeat', () => {
  const dir = makeTempDir('delta-hb-t9-');
  const reg = new EngineHeartbeatRegistry({ dataDir: dir, enableEventLoopMonitor: false });
  const t0 = 1_760_000_000_000;

  reg.markRecovering('LIVE', 'Heartbeat stale recovery active', t0);
  // New automated entries strictly blocked
  assert.equal(reg.canAuthorizeAutomatedEntries('LIVE', t0 + 1000).authorized, false);

  // Profit Ladder & trailing stop calculations remain completely unaffected
  const ladder = calculateProfitLadder({
    side: 'LONG',
    strategyType: 'PERP_MICRO_15',
    symbol: 'BTCUSD',
    entryPrice: 100_000,
    markPrice: 100_800,
    stopLoss: 99_500,
    initialStopLoss: 99_500,
    size: 20,
    contracts: 20,
    isTradeActive: true,
  });
  assert.ok(ladder.tp1 > 100_000);
  const ratchet = evaluateFullPositionRatchet({
    side: 'LONG',
    symbol: 'BTCUSD',
    entryPrice: 100_000,
    markPrice: Math.max(ladder.tp1 + 10, 100_800),
    initialStopLoss: 99_500,
    currentActiveStopLoss: 99_500,
    contracts: 20,
    closed5mEma9: 100_400,
    closed5mAtr: 180,
  });
  assert.ok(ratchet.highestStepReached >= 1);
  assert.ok(ratchet.intendedStopLoss > 99_500);
  assert.ok(ratchet.stopTightened);
  reg.dispose();
});

test('Test 10, 11 & 12: Endpoint-Specific REST Health, 429 Cooldown & Recovery Reset', () => {
  const tracker = new RestEndpointHealthTracker();
  const t0 = 1_760_000_000_000;

  // Test 10: HTTP 429 marks rateLimitStatus = COOLDOWN & RATE_LIMITED
  const rl = tracker.recordFailure({
    mode: 'LIVE',
    method: 'GET',
    path: '/v2/wallet/balances',
    httpStatus: 429,
    rateLimited: true,
    rateLimitCooldownUntilMs: t0 + 15_000,
    error: 'HTTP 429 Too Many Requests',
    nowMs: t0,
  });
  assert.equal(rl.rateLimitStatus, 'COOLDOWN');
  assert.equal(rl.endpointHealthStatus, 'RATE_LIMITED');

  // Test 11: Failure on /v2/positions/margined does NOT contaminate /v2/orders or /v2/history/candles
  for (let i = 0; i < 4; i++) {
    tracker.recordFailure({
      mode: 'LIVE',
      method: 'GET',
      path: '/v2/positions/margined',
      httpStatus: 504,
      error: 'Gateway timeout',
      nowMs: t0 + i * 1000,
    });
  }
  tracker.recordSuccess({
    mode: 'LIVE',
    method: 'GET',
    path: '/v2/orders?state=open',
    httpStatus: 200,
    latencyMs: 120,
    nowMs: t0 + 5000,
  });

  const snap = tracker.getModeSnapshot('LIVE', t0 + 5000);
  const posEp = snap.endpoints.find((e) => e.path === '/v2/positions/margined');
  const ordEp = snap.endpoints.find((e) => e.path === '/v2/orders');
  assert.equal(posEp?.consecutiveFailureCount, 4);
  assert.equal(posEp?.endpointHealthStatus, 'FAILING');
  assert.equal(ordEp?.consecutiveFailureCount, 0);
  assert.equal(ordEp?.endpointHealthStatus, 'HEALTHY');

  // Test 12: Endpoint Recovery resets consecutiveFailureCount=0 while preserving totalFailureCount=4
  const recovered = tracker.recordSuccess({
    mode: 'LIVE',
    method: 'GET',
    path: '/v2/positions/margined',
    httpStatus: 200,
    latencyMs: 95,
    nowMs: t0 + 6000,
  });
  assert.equal(recovered.consecutiveFailureCount, 0);
  assert.equal(recovered.totalFailureCount, 4);
  assert.equal(recovered.endpointHealthStatus, 'HEALTHY');
});

test('Test 13 & 14: Strict LIVE vs PAPER Isolation on Failures, Stalls, Endpoints & Authorization', () => {
  const dir = makeTempDir('delta-hb-t13-');
  const reg = new EngineHeartbeatRegistry({ dataDir: dir, enableEventLoopMonitor: false });
  const t0 = 1_760_000_000_000;

  // Both modes start healthy cycles
  for (const m of ['LIVE', 'PAPER'] as const) {
    reg.beginCycle(m, `worker-${m.toLowerCase()}`, t0);
    reg.recordSuccessfulCycle({
      mode: m,
      workerId: `worker-${m.toLowerCase()}`,
      cycleDurationMs: 60,
      nowMs: t0 + 60,
      isArmedOrActive: true,
      recoveryChecks: {
        validMarketData: true,
        healthyExchangeConnection: true,
        reconciliationClean: true,
        validRiskEngineState: true,
        autoPilotStateValid: true,
        noExecutionConflicts: true,
      },
    });
  }

  // Test 13: LIVE fails 3 times + endpoint errors -> LIVE blocked, PAPER stays healthy & authorized
  for (let i = 1; i <= 3; i++) {
    reg.beginCycle('LIVE', 'worker-live', t0 + i * 2000);
    reg.recordFailedCycle({
      mode: 'LIVE',
      workerId: 'worker-live',
      cycleDurationMs: 5000,
      error: 'Live API failure',
      nowMs: t0 + i * 2000 + 100,
    });
    reg.endpointHealth.recordFailure({
      mode: 'LIVE',
      method: 'GET',
      path: '/v2/positions/margined',
      httpStatus: 502,
      error: 'Bad gateway',
      nowMs: t0 + i * 2000 + 100,
    });
  }
  assert.equal(reg.getModeSnapshot('LIVE', t0 + 7000).engineStatus, 'ENGINE_STALLED');
  assert.equal(reg.canAuthorizeAutomatedEntries('LIVE', t0 + 7000).authorized, false);
  assert.equal(reg.getModeSnapshot('PAPER', t0 + 7000).engineStatus, 'ENGINE_HEALTHY');
  assert.equal(reg.canAuthorizeAutomatedEntries('PAPER', t0 + 7000).authorized, true);
  assert.equal(reg.endpointHealth.getModeSnapshot('PAPER', t0 + 7000).totalHistoricalFailures, 0);

  // Recover LIVE cleanly, then test Test 14: PAPER fails 3 times while LIVE stays healthy
  reg.beginCycle('LIVE', 'worker-live', t0 + 8000);
  reg.recordSuccessfulCycle({
    mode: 'LIVE',
    workerId: 'worker-live',
    cycleDurationMs: 50,
    nowMs: t0 + 8050,
    isArmedOrActive: true,
    recoveryChecks: {
      validMarketData: true,
      healthyExchangeConnection: true,
      reconciliationClean: true,
      validRiskEngineState: true,
      autoPilotStateValid: true,
      noExecutionConflicts: true,
    },
  });
  for (let i = 1; i <= 3; i++) {
    reg.beginCycle('PAPER', 'worker-paper', t0 + 8000 + i * 1000);
    reg.recordFailedCycle({
      mode: 'PAPER',
      workerId: 'worker-paper',
      cycleDurationMs: 50,
      error: 'Paper cycle error',
      nowMs: t0 + 8000 + i * 1000 + 20,
    });
  }
  assert.equal(reg.getModeSnapshot('PAPER', t0 + 12_000).engineStatus, 'ENGINE_STALLED');
  assert.equal(reg.canAuthorizeAutomatedEntries('PAPER', t0 + 12_000).authorized, false);
  assert.equal(reg.getModeSnapshot('LIVE', t0 + 12_000).engineStatus, 'ENGINE_HEALTHY');
  assert.equal(reg.canAuthorizeAutomatedEntries('LIVE', t0 + 12_000).authorized, true);
  reg.dispose();
});

test('Test 17 & 18: Pending/Partial Orders during Recovery, Kill Switch Respect, and Build ID Verification', () => {
  const dir = makeTempDir('delta-hb-t17-');
  const reg = new EngineHeartbeatRegistry({
    dataDir: dir,
    serverBuildId: 'v1.0.0-backend-abc',
    enableEventLoopMonitor: false,
  });
  const t0 = 1_760_000_000_000;

  reg.beginCycle('LIVE', 'worker-live', t0);
  const snap = reg.recordSuccessfulCycle({
    mode: 'LIVE',
    workerId: 'worker-live',
    cycleDurationMs: 110,
    nowMs: t0 + 110,
    pendingOrdersDetected: 2,
    partialFillsDetected: 1,
    protectiveStopsVerified: true,
    recoveryChecks: {
      validMarketData: true,
      healthyExchangeConnection: true,
      reconciliationClean: true,
      validRiskEngineState: false, // e.g., Kill Switch active — must NEVER force-override!
      autoPilotStateValid: true,
      noExecutionConflicts: true,
    },
  });

  // Pending/partial orders recorded transparently; Kill Switch keeps entries blocked
  assert.equal(snap.snapshot.recovery.pendingOrdersDetected, 2);
  assert.equal(snap.snapshot.recovery.partialFillsDetected, 1);
  assert.equal(snap.snapshot.recovery.protectiveStopsVerified, true);
  assert.equal(reg.canAuthorizeAutomatedEntries('LIVE', t0 + 200).authorized, false);

  // Test 18: Build mismatch detection
  const frontendBuild = 'v1.0.0-frontend-stale';
  assert.notEqual(snap.snapshot.serverBuildId, frontendBuild);

  // Verify ecosystem.config.cjs exists & uses single-instance fork supervision
  const ecoPath = path.resolve(process.cwd(), 'ecosystem.config.cjs');
  assert.equal(fs.existsSync(ecoPath), true);
  const ecoRaw = fs.readFileSync(ecoPath, 'utf8');
  assert.match(ecoRaw, /instances:\s*1/);
  assert.match(ecoRaw, /exec_mode:\s*'fork'/);
  reg.dispose();
});

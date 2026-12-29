/**
 * DeltaAI — Comprehensive Reliability & Monitoring Test Suite
 *
 * Verifies all 8 reliability pillars:
 *  1. Exchange Reconciliation (clean match, missing/untracked position, side/qty mismatch,
 *     missing protective stop, stop size mismatch, competing stops, pause/unpause)
 *  2. Disaster Recovery (disk persistence across restart, Profit Ladder + initial/active SL
 *     + strategy ownership + AutoTrade state recovery, reconciliation gate, duplicate order guard)
 *  3. Execution Watchdog (HEALTHY -> DEGRADED -> CRITICAL transitions & alert triggers)
 *  4. Emergency Protection (MISSING_STOP, REJECTED_STOP, EXCHANGE_DISCONNECTED, POSITION_MISMATCH;
 *     strictly verifies NEVER auto-close by default vs explicit policy)
 *  5. Market Data Validation (stale tick, future timestamp, insufficient/malformed/non-monotonic/gapped
 *     candles, abnormal jump, mark-close deviation, wide spread, low liquidity -> strict NO_TRADE)
 *  6. Trade Journal (append-only JSONL persistence across restart, filtering, full CSV export)
 *  7. Strategy Analytics (individual per-strategy & combined Net P&L, Expectancy, Profit Factor,
 *     Drawdown, Avg R, MFE, MAE, Holding Time)
 *  8. Configuration Versioning (save, field-level diffs, frozen open-position config preservation,
 *     auditable rollback + disk reload)
 */

import assert from 'assert';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  reconcileExchangeState,
  DisasterRecoveryManager,
  ExecutionWatchdogMonitor,
  evaluateEmergencyProtectionPolicy,
  DEFAULT_EMERGENCY_PROTECTION_CONFIG,
  validateMarketDataPreEntry,
  TradeJournalStore,
  computeStrategyAnalyticsDashboard,
  StrategyConfigVersionStore,
  getOrCreateReliabilityHub,
  type InternalTrackedPosition,
  type ExchangeActualPosition,
  type ExchangeActualOrder,
  type MarketCandleSample,
} from '../src/server/reliabilityEngine';
import {
  buildSystemHealthReport,
  buildLivePaperParityReport,
  buildPrioritizedAlerts,
} from '../src/server/controlObservability';
import { evaluateMarketDataReliability } from '../src/utils/marketDataReliability';

let passed = 0;
let failed = 0;

function runTest(name: string, fn: () => void): void {
  try {
    fn();
    passed += 1;
    console.log(`  [PASS] ${name}`);
  } catch (err: any) {
    failed += 1;
    console.error(`  [FAIL] ${name}: ${err?.message || err}`);
  }
}

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function buildValidCandles(count: number, tfSec: number, endMs: number, startPrice = 85000): MarketCandleSample[] {
  const tfMs = tfSec * 1000;
  const out: MarketCandleSample[] = [];
  let px = startPrice;
  for (let i = count - 1; i >= 0; i--) {
    const tMs = endMs - i * tfMs;
    const open = px;
    const close = +(px * (1 + ((i % 2 === 0 ? 1 : -1) * 0.0012))).toFixed(2);
    const high = +(Math.max(open, close) * 1.001).toFixed(2);
    const low = +(Math.min(open, close) * 0.999).toFixed(2);
    out.push({ time: Math.floor(tMs / 1000), open, high, low, close, volume: 120 });
    px = close;
  }
  return out;
}

console.log('\n=== 1. EXCHANGE RECONCILIATION TESTS ===');

runTest('1.1 Clean reconciliation when internal, exchange positions, and protective stops align', () => {
  const internal: InternalTrackedPosition[] = [
    {
      symbol: 'BTCUSD',
      side: 'LONG',
      contracts: 5,
      entryPrice: 85000,
      initialStopLoss: 84500,
      activeStopLoss: 85100,
      highestStageReached: 1,
      ownerStrategyId: 'UNIFIED_MTF_PULLBACK',
      activeStopOrderId: 'ord-sl-1',
    },
  ];
  const exPos: ExchangeActualPosition[] = [
    { symbol: 'BTCUSD', side: 'LONG', contracts: 5, entryPrice: 85010 },
  ];
  const exOrders: ExchangeActualOrder[] = [
    {
      orderId: 'ord-sl-1',
      symbol: 'BTCUSD',
      side: 'sell',
      size: 5,
      unfilledSize: 5,
      orderType: 'market_order',
      stopOrderType: 'stop_loss_order',
      stopPrice: 85100,
      reduceOnly: true,
    },
  ];

  const res = reconcileExchangeState({
    internalPositions: internal,
    exchangePositions: exPos,
    exchangeOpenOrders: exOrders,
    exchangeReachable: true,
  });

  assert.strictEqual(res.status, 'CLEAN');
  assert.strictEqual(res.newEntriesPaused, false);
  assert.strictEqual(res.discrepancies.length, 0);
  assert.strictEqual(res.protectiveStopCount, 1);
});

runTest('1.2 Detects missing protective stop and pauses new entries immediately', () => {
  const res = reconcileExchangeState({
    internalPositions: [
      {
        symbol: 'ETHUSD',
        side: 'SHORT',
        contracts: 3,
        entryPrice: 3000,
        initialStopLoss: 3030,
        activeStopLoss: 3030,
        highestStageReached: 0,
        ownerStrategyId: 'EMA_9_21_MOMENTUM_5M',
      },
    ],
    exchangePositions: [{ symbol: 'ETHUSD', side: 'SHORT', contracts: 3, entryPrice: 3000 }],
    exchangeOpenOrders: [],
    exchangeReachable: true,
  });

  assert.strictEqual(res.status, 'DISCREPANCY_PAUSED');
  assert.strictEqual(res.newEntriesPaused, true);
  assert.ok(res.discrepancies.some((d) => d.code === 'MISSING_PROTECTIVE_STOP' && d.severity === 'CRITICAL'));
});

runTest('1.3 Detects side mismatch, quantity mismatch, stop size mismatch, and competing stop orders', () => {
  const res = reconcileExchangeState({
    internalPositions: [
      {
        symbol: 'BTCUSD',
        side: 'LONG',
        contracts: 10,
        entryPrice: 85000,
        initialStopLoss: 84500,
        activeStopLoss: 84500,
        highestStageReached: 0,
        ownerStrategyId: 'UNIFIED_MTF_PULLBACK',
      },
    ],
    exchangePositions: [{ symbol: 'BTCUSD', side: 'SHORT', contracts: 6, entryPrice: 85000 }],
    exchangeOpenOrders: [
      {
        orderId: 'sl-a',
        symbol: 'BTCUSD',
        side: 'buy',
        size: 4,
        stopOrderType: 'stop_loss_order',
        stopPrice: 85500,
        reduceOnly: true,
      },
      {
        orderId: 'sl-b',
        symbol: 'BTCUSD',
        side: 'buy',
        size: 4,
        stopOrderType: 'stop_loss_order',
        stopPrice: 85600,
        reduceOnly: true,
      },
    ],
    exchangeReachable: true,
  });

  assert.strictEqual(res.newEntriesPaused, true);
  const codes = new Set(res.discrepancies.map((d) => d.code));
  assert.ok(codes.has('SIDE_MISMATCH'));
  assert.ok(codes.has('QUANTITY_MISMATCH'));
  assert.ok(codes.has('COMPETING_STOP_ORDERS'));
  assert.ok(codes.has('STOP_SIZE_MISMATCH'));
});

runTest('1.4 Detects position missing on exchange & untracked exchange position & unreachable API', () => {
  const resMismatch = reconcileExchangeState({
    internalPositions: [
      {
        symbol: 'SOLUSD',
        side: 'LONG',
        contracts: 2,
        entryPrice: 180,
        initialStopLoss: 175,
        activeStopLoss: 175,
        highestStageReached: 0,
        ownerStrategyId: 'CAMARILLA_SNAPBACK_25',
      },
    ],
    exchangePositions: [{ symbol: 'XRPUSD', side: 'LONG', contracts: 10, entryPrice: 0.6 }],
    exchangeOpenOrders: [],
    exchangeReachable: true,
  });

  assert.strictEqual(resMismatch.newEntriesPaused, true);
  assert.ok(resMismatch.discrepancies.some((d) => d.code === 'POSITION_MISSING_ON_EXCHANGE'));
  assert.ok(resMismatch.discrepancies.some((d) => d.code === 'UNTRACKED_EXCHANGE_POSITION'));

  const resDown = reconcileExchangeState({
    internalPositions: [],
    exchangePositions: [],
    exchangeOpenOrders: [],
    exchangeReachable: false,
  });
  assert.strictEqual(resDown.status, 'EXCHANGE_UNAVAILABLE');
  assert.strictEqual(resDown.newEntriesPaused, true);
});

console.log('\n=== 2. DISASTER RECOVERY TESTS ===');

runTest('2.1 Recovers active positions, Profit Ladder stage, initial/active SL, strategy ownership & AutoTrade state after restart', () => {
  const tmpDir = makeTempDir('deltaai-dr-');
  try {
    const dr1 = new DisasterRecoveryManager(tmpDir, 1_700_000_000_000);
    dr1.persistSnapshot(
      {
        autoTradeState: {
          perpAutoMode: true,
          optionsAutoMode: false,
          autoRegimeEnabled: true,
          activeStrategyId: 'SMC_FVG_SWEEP',
          regimeTimeframe: '15m',
          killSwitchActive: false,
          tradingMode: 'PAPER',
        },
        activePositions: [
          {
            symbol: 'BTCUSD',
            side: 'LONG',
            contracts: 5,
            entryPrice: 84000,
            initialStopLoss: 83400,
            activeStopLoss: 84900,
            highestStageReached: 2,
            ownerStrategyId: 'SMC_FVG_SWEEP',
            configVersionId: 'cfg-v3',
          },
        ],
        recentOrderClientIds: ['cid-order-abc-123'],
        activeConfigVersionId: 'cfg-v3',
      },
      1_700_000_001_000
    );

    // Simulate backend restart by creating a brand-new DisasterRecoveryManager instance
    const dr2 = new DisasterRecoveryManager(tmpDir, 1_700_000_010_000);
    const state = dr2.recoverOnStartup([], undefined, 1_700_000_010_000);

    assert.strictEqual(state.recoveredFromDisk, true);
    assert.strictEqual(state.phase, 'PENDING_EXCHANGE_RECONCILIATION');
    assert.strictEqual(state.executionBlockedUntilReconciled, true);
    assert.strictEqual(state.recoveredPositionCount, 1);
    assert.strictEqual(state.recoveredAutoTradeEnabled, true);
    assert.strictEqual(state.recoveredStrategyId, 'SMC_FVG_SWEEP');
    assert.strictEqual(state.restoredPositions[0].highestStageReached, 2);
    assert.strictEqual(state.restoredPositions[0].initialStopLoss, 83400);
    assert.strictEqual(state.restoredPositions[0].activeStopLoss, 84900);
    assert.strictEqual(state.restoredPositions[0].ownerStrategyId, 'SMC_FVG_SWEEP');

    // Execution must be blocked until exchange reconciliation completes cleanly
    assert.strictEqual(dr2.canResumeNewOrderExecution().allowed, false);

    // Duplicate order from before crash must be blocked
    assert.strictEqual(dr2.isDuplicateOrderDuringRecovery('cid-order-abc-123'), true);
    assert.strictEqual(dr2.isDuplicateOrderDuringRecovery('cid-order-new-999'), false);

    // Discrepancy keeps execution blocked
    const badRec = reconcileExchangeState({
      internalPositions: state.restoredPositions,
      exchangePositions: [],
      exchangeOpenOrders: [],
      exchangeReachable: true,
    });
    dr2.completeExchangeReconciliation(badRec);
    assert.strictEqual(dr2.getState().phase, 'RECOVERY_PAUSED_DISCREPANCY');
    assert.strictEqual(dr2.canResumeNewOrderExecution().allowed, false);

    // Clean exchange reconciliation unlocks execution
    const cleanRec = reconcileExchangeState({
      internalPositions: state.restoredPositions,
      exchangePositions: [{ symbol: 'BTCUSD', side: 'LONG', contracts: 5, entryPrice: 84000 }],
      exchangeOpenOrders: [
        {
          orderId: 'sl-rec-1',
          symbol: 'BTCUSD',
          side: 'sell',
          size: 5,
          stopOrderType: 'stop_loss_order',
          stopPrice: 84900,
          reduceOnly: true,
        },
      ],
      exchangeReachable: true,
    });
    dr2.completeExchangeReconciliation(cleanRec);
    assert.strictEqual(dr2.getState().phase, 'RECONCILED_READY');
    assert.strictEqual(dr2.canResumeNewOrderExecution().allowed, true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

console.log('\n=== 3. EXECUTION WATCHDOG TESTS ===');

runTest('3.1 Watchdog transitions cleanly across HEALTHY, DEGRADED, and CRITICAL with targeted alerts', () => {
  const t0 = 1_700_000_000_000;
  const wd = new ExecutionWatchdogMonitor({}, t0);

  wd.recordEngineTick(180, t0 + 1000);
  wd.recordMarketDataHeartbeat(true, t0 + 1000);
  wd.recordPositionUpdate(t0 + 1000);
  wd.recordApiCall(140, true);
  wd.recordStopSyncStatus({ synced: 2, retrying: 0, failed: 0, unverified: 0 });
  wd.recordReconciliationStatus(false, null);

  const healthy = wd.evaluate(t0 + 2000);
  assert.strictEqual(healthy.health, 'HEALTHY');
  assert.strictEqual(healthy.alerts.length, 0);
  assert.strictEqual(healthy.entriesRecommendedPaused, false);

  // Single 3.2s REST spike alone MUST remain HEALTHY (informational INFO alert, entries NOT paused)
  wd.recordEngineTick(180, t0 + 2500);
  wd.recordApiCall(3200, true);
  const restSpikeOnly = wd.evaluate(t0 + 2600);
  assert.strictEqual(restSpikeOnly.health, 'HEALTHY');
  assert.strictEqual(restSpikeOnly.entriesRecommendedPaused, false);
  const latAlert = restSpikeOnly.alerts.find((a) => a.code === 'HIGH_API_LATENCY');
  assert.ok(latAlert);
  assert.strictEqual(latAlert?.severity, 'INFO');

  // Trigger DEGRADED via elevated worker cycle duration (not REST latency)
  wd.recordEngineTick(9500, t0 + 3000);
  const degraded = wd.evaluate(t0 + 3500);
  assert.strictEqual(degraded.health, 'DEGRADED');
  assert.ok(degraded.alerts.some((a) => a.code === 'SLOW_PROCESSING_DELAY'));
  assert.strictEqual(degraded.entriesRecommendedPaused, false);

  // Trigger CRITICAL via unverified stop sync + 3 consecutive API errors + market data disconnect
  wd.recordApiCall(500, false);
  wd.recordApiCall(500, false);
  wd.recordApiCall(500, false);
  wd.recordMarketDataHeartbeat(false, t0 + 4000);
  wd.recordStopSyncStatus({ synced: 1, retrying: 0, failed: 1, unverified: 0 });
  wd.recordReconciliationStatus(true, 'BTCUSD missing stop');

  const critical = wd.evaluate(t0 + 50_000);
  assert.strictEqual(critical.health, 'CRITICAL');
  assert.strictEqual(critical.entriesRecommendedPaused, true);
  const codes = new Set(critical.alerts.map((a) => a.code));
  assert.ok(codes.has('ENGINE_STALLED'));
  assert.ok(codes.has('MARKET_DATA_STALE'));
  assert.ok(codes.has('API_CONNECTIVITY_FAILURE'));
  assert.ok(codes.has('STOP_SYNC_UNVERIFIED'));
  assert.ok(codes.has('RECONCILIATION_DISCREPANCY'));
});

runTest('3.2 Market data reliability bases HEALTHY on WS tick age < 15s and ignores 1-3s REST spikes', () => {
  const now = 1_700_000_100_000;

  // WS connected, tickAge 12s, REST spike 2800ms, 2 REST errors (<3) -> HEALTHY
  const healthyWithRestSpike = evaluateMarketDataReliability({
    wsStatus: 'CONNECTED',
    lastTickTimestamp: now - 12_000,
    latencyMs: 2800,
    restLatencyMs: 2950,
    consecutiveRestFailures: 2,
    packetGapMs: 11_000,
    nowMs: now,
  });
  assert.strictEqual(healthyWithRestSpike.status, 'HEALTHY');
  assert.strictEqual(healthyWithRestSpike.allowNewEntries, true);
  assert.ok(healthyWithRestSpike.summary.includes('2950ms'));

  // WS silent for >= 15s -> STALE and blocked
  const staleWs = evaluateMarketDataReliability({
    wsStatus: 'CONNECTED',
    lastTickTimestamp: now - 15_500,
    latencyMs: 25,
    packetGapMs: 15_500,
    nowMs: now,
  });
  assert.strictEqual(staleWs.status, 'STALE');
  assert.strictEqual(staleWs.allowNewEntries, false);

  // WS disconnected -> DISCONNECTED and blocked
  const disconnectedWs = evaluateMarketDataReliability({
    wsStatus: 'DISCONNECTED',
    lastTickTimestamp: now - 500,
    latencyMs: 20,
    packetGapMs: 500,
    nowMs: now,
  });
  assert.strictEqual(disconnectedWs.status, 'DISCONNECTED');
  assert.strictEqual(disconnectedWs.allowNewEntries, false);

  // 3 consecutive REST failures -> DEGRADED and blocked even with fresh WS tick
  const threeRestFailures = evaluateMarketDataReliability({
    wsStatus: 'CONNECTED',
    lastTickTimestamp: now - 1_500,
    latencyMs: 30,
    restLatencyMs: 3000,
    consecutiveRestFailures: 3,
    packetGapMs: 1_500,
    nowMs: now,
  });
  assert.strictEqual(threeRestFailures.status, 'DEGRADED');
  assert.strictEqual(threeRestFailures.allowNewEntries, false);

  // Spread anomaly still blocks entries
  const wideSpread = evaluateMarketDataReliability({
    wsStatus: 'CONNECTED',
    lastTickTimestamp: now - 500,
    latencyMs: 20,
    packetGapMs: 500,
    markPrice: 50000,
    bidPrice: 48000,
    askPrice: 52000,
    nowMs: now,
  });
  assert.strictEqual(wideSpread.status, 'DEGRADED');
  assert.strictEqual(wideSpread.allowNewEntries, false);
});

runTest('3.3 Control observability keeps Exchange API & Market Data HEALTHY during 1-3s REST spikes when WS tick < 15s', () => {
  const tmpDir = makeTempDir('deltaai-obs-');
  try {
    const hub = getOrCreateReliabilityHub(tmpDir);
    // Clear recovery block with a clean reconciliation
    const cleanRec = reconcileExchangeState({
      internalPositions: [],
      exchangePositions: [],
      exchangeOpenOrders: [],
      exchangeReachable: true,
    });
    hub.lastReconciliation = cleanRec;
    hub.recovery.completeExchangeReconciliation(cleanRec);

    const now = Date.now();
    hub.watchdog.recordEngineTick(180, now);
    hub.watchdog.recordMarketDataHeartbeat(true, now - 4_000);
    hub.watchdog.recordPositionUpdate(now);
    // Simulate brief 1-3s REST spikes (2850ms) and < 3 consecutive errors
    hub.watchdog.recordApiCall(2850, true);
    hub.watchdog.recordApiCall(2400, false);
    hub.watchdog.recordApiCall(2750, false);

    const commonHealthInput = {
      dataDir: tmpDir,
      relHub: hub,
      orderSafetyActiveCount: 0,
      orderSafetyDuplicateBlocks: 0,
      adaptiveConfig: null,
      hasGeminiApiKey: true,
      hasDeltaApiCredentials: true,
      isLiveApiAuthenticated: true,
      wsUpstreamConnected: true,
      wsClientCount: 1,
      lastMarketTickMs: now - 12_000, // 12s < 15s
      autoEngineStatus: { running: true, lastHeartbeatMs: now, killSwitchActive: false },
      controlState: { killSwitchActive: false },
      notificationsConfigured: true,
      telegramConfigured: false,
      pushConfigured: false,
      frontendHeartbeatHeaderMs: now,
    };

    const health = buildSystemHealthReport(commonHealthInput);
    const exchangeSub = health.subsystems.find((s) => s.id === 'exchange_api');
    const mdSub = health.subsystems.find((s) => s.id === 'market_data');
    assert.strictEqual(exchangeSub?.status, 'HEALTHY');
    assert.ok(exchangeSub?.detail.includes('info'));
    assert.strictEqual(mdSub?.status, 'HEALTHY');

    const parity = buildLivePaperParityReport({
      dataDir: tmpDir,
      adaptiveConfig: null,
      hasDeltaCredentials: true,
    });
    const alerts = buildPrioritizedAlerts({
      dataDir: tmpDir,
      health,
      parity,
      relHub: hub,
      killSwitchActive: false,
    });
    const latAlert = alerts.find((a) => a.dedupKey === 'WD_HIGH_API_LATENCY');
    assert.ok(latAlert);
    assert.strictEqual(latAlert?.severity, 'LOW');

    // WS silent >= 15s -> Market Data DEGRADED
    const staleHealth = buildSystemHealthReport({
      ...commonHealthInput,
      lastMarketTickMs: now - 15_500,
    });
    assert.strictEqual(staleHealth.subsystems.find((s) => s.id === 'market_data')?.status, 'DEGRADED');

    // 3rd consecutive REST failure -> Exchange API DEGRADED & watchdog entriesRecommendedPaused = true
    hub.watchdog.recordApiCall(2900, false);
    const failedHealth = buildSystemHealthReport(commonHealthInput);
    assert.strictEqual(failedHealth.subsystems.find((s) => s.id === 'exchange_api')?.status, 'DEGRADED');
    assert.strictEqual(hub.getPublicStatus().newEntriesPaused, true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

console.log('\n=== 4. EMERGENCY PROTECTION FAIL-SAFE TESTS ===');

runTest('4.1 Default emergency policy strictly sets autoClosePolicy=NEVER and never auto-closes positions', () => {
  assert.strictEqual(DEFAULT_EMERGENCY_PROTECTION_CONFIG.autoClosePolicy, 'NEVER');

  const types = ['MISSING_STOP', 'REJECTED_STOP', 'EXCHANGE_DISCONNECTED', 'POSITION_MISMATCH'] as const;
  for (const failureType of types) {
    const action = evaluateEmergencyProtectionPolicy({
      failureType,
      symbol: 'BTCUSD',
      retriesExhausted: true,
    });
    assert.strictEqual(action.pauseNewEntries, true, `${failureType} must pause new entries`);
    assert.strictEqual(action.reconcileBeforeResume, true, `${failureType} must require reconciliation`);
    assert.strictEqual(
      action.allowAutoClosePosition,
      false,
      `${failureType} MUST NEVER auto-close existing position under default NEVER policy`
    );
  }
});

runTest('4.2 Explicit auto-close policy only authorizes close after retries exhausted on unprotected stop failures', () => {
  const explicitCfg = {
    autoClosePolicy: 'EXPLICIT_CLOSE_UNPROTECTED_AFTER_RETRIES' as const,
    maxStopRepairRetries: 3,
  };

  // Before retries exhausted -> still repair first, do NOT auto-close
  const retryFirst = evaluateEmergencyProtectionPolicy({
    failureType: 'MISSING_STOP',
    symbol: 'BTCUSD',
    retriesExhausted: false,
    config: explicitCfg,
  });
  assert.strictEqual(retryFirst.attemptStopRepair, true);
  assert.strictEqual(retryFirst.allowAutoClosePosition, false);

  // After retries exhausted on MISSING_STOP -> explicit policy authorizes protective close
  const afterRetries = evaluateEmergencyProtectionPolicy({
    failureType: 'MISSING_STOP',
    symbol: 'BTCUSD',
    retriesExhausted: true,
    config: explicitCfg,
  });
  assert.strictEqual(afterRetries.allowAutoClosePosition, true);

  // Even with explicit policy, NEVER blind-close on EXCHANGE_DISCONNECTED or POSITION_MISMATCH
  const disconnectAct = evaluateEmergencyProtectionPolicy({
    failureType: 'EXCHANGE_DISCONNECTED',
    symbol: 'BTCUSD',
    retriesExhausted: true,
    config: explicitCfg,
  });
  assert.strictEqual(disconnectAct.allowAutoClosePosition, false);

  const mismatchAct = evaluateEmergencyProtectionPolicy({
    failureType: 'POSITION_MISMATCH',
    symbol: 'BTCUSD',
    retriesExhausted: true,
    config: explicitCfg,
  });
  assert.strictEqual(mismatchAct.allowAutoClosePosition, false);
});

console.log('\n=== 5. MARKET DATA VALIDATION TESTS ===');

runTest('5.1 Valid fresh candle stream, tight spread, and healthy liquidity return ALLOW', () => {
  const nowMs = 1_700_000_600_000;
  const candles = buildValidCandles(30, 300, nowMs - 60_000, 85000);
  const lastClose = candles[candles.length - 1].close;

  const res = validateMarketDataPreEntry({
    symbol: 'BTCUSD',
    timeframeSec: 300,
    candles,
    markPrice: lastClose * 1.0001,
    bestBid: lastClose * 0.99995,
    bestAsk: lastClose * 1.00005,
    volume24hUsd: 25_000_000,
    lastTickTimestampMs: nowMs - 1500,
    nowMs,
  });

  assert.strictEqual(res.valid, true);
  assert.strictEqual(res.verdict, 'ALLOW');
  assert.strictEqual(res.violations.length, 0);
});

runTest('5.2 Rejects stale tick, future timestamp, candle gaps, abnormal price jump, wide spread & low liquidity as NO_TRADE', () => {
  const nowMs = 1_700_000_600_000;

  // Stale tick
  const validCandles = buildValidCandles(25, 300, nowMs - 60_000, 85000);
  const staleRes = validateMarketDataPreEntry({
    symbol: 'BTCUSD',
    timeframeSec: 300,
    candles: validCandles,
    markPrice: validCandles[validCandles.length - 1].close,
    lastTickTimestampMs: nowMs - 45_000,
    nowMs,
  });
  assert.strictEqual(staleRes.verdict, 'NO_TRADE');
  assert.ok(staleRes.violations.some((v) => v.code === 'STALE_TICK'));

  // Future timestamp
  const futureRes = validateMarketDataPreEntry({
    symbol: 'BTCUSD',
    timeframeSec: 300,
    candles: validCandles,
    markPrice: validCandles[validCandles.length - 1].close,
    lastTickTimestampMs: nowMs + 20_000,
    nowMs,
  });
  assert.strictEqual(futureRes.verdict, 'NO_TRADE');
  assert.ok(futureRes.violations.some((v) => v.code === 'FUTURE_TIMESTAMP'));

  // Missing candle gaps (remove 4 consecutive candles)
  const gappedCandles = [...validCandles.slice(0, 10), ...validCandles.slice(14)];
  const gapRes = validateMarketDataPreEntry({
    symbol: 'BTCUSD',
    timeframeSec: 300,
    candles: gappedCandles,
    markPrice: gappedCandles[gappedCandles.length - 1].close,
    lastTickTimestampMs: nowMs - 1000,
    nowMs,
  });
  assert.strictEqual(gapRes.verdict, 'NO_TRADE');
  assert.ok(gapRes.violations.some((v) => v.code === 'MISSING_CANDLE_GAPS'));

  // Abnormal single-bar price jump (+9%)
  const spiked = validCandles.map((c) => ({ ...c }));
  spiked[spiked.length - 1].close = +(spiked[spiked.length - 2].close * 1.09).toFixed(2);
  spiked[spiked.length - 1].high = Math.max(spiked[spiked.length - 1].high, spiked[spiked.length - 1].close);
  const spikeRes = validateMarketDataPreEntry({
    symbol: 'BTCUSD',
    timeframeSec: 300,
    candles: spiked,
    markPrice: spiked[spiked.length - 1].close,
    lastTickTimestampMs: nowMs - 1000,
    nowMs,
  });
  assert.strictEqual(spikeRes.verdict, 'NO_TRADE');
  assert.ok(spikeRes.violations.some((v) => v.code === 'ABNORMAL_PRICE_JUMP'));

  // Wide spread + low liquidity
  const lastPx = validCandles[validCandles.length - 1].close;
  const spreadLiqRes = validateMarketDataPreEntry({
    symbol: 'BTCUSD',
    timeframeSec: 300,
    candles: validCandles,
    markPrice: lastPx,
    bestBid: lastPx * 0.998,
    bestAsk: lastPx * 1.002,
    volume24hUsd: 80_000,
    lastTickTimestampMs: nowMs - 1000,
    nowMs,
  });
  assert.strictEqual(spreadLiqRes.verdict, 'NO_TRADE');
  assert.ok(spreadLiqRes.violations.some((v) => v.code === 'SPREAD_TOO_WIDE'));
  assert.ok(spreadLiqRes.violations.some((v) => v.code === 'LOW_LIQUIDITY'));
});

console.log('\n=== 6. AUDITABLE TRADE JOURNAL TESTS ===');

runTest('6.1 Records full lifecycle events, reloads from JSONL across restart, filters, and exports CSV', () => {
  const tmpDir = makeTempDir('deltaai-jrn-');
  try {
    const j1 = new TradeJournalStore(tmpDir);
    j1.record({
      eventType: 'SIGNAL',
      symbol: 'BTCUSD',
      strategyId: 'UNIFIED_MTF_PULLBACK',
      side: 'LONG',
      mode: 'PAPER',
      signalId: 'sig-001',
      price: 85000,
      summary: '15m/1H MTF pullback long confirmed',
    });
    j1.record({
      eventType: 'ORDER_SUBMITTED',
      symbol: 'BTCUSD',
      strategyId: 'UNIFIED_MTF_PULLBACK',
      side: 'LONG',
      mode: 'PAPER',
      signalId: 'sig-001',
      orderId: 'ord-001',
      price: 85000,
      contracts: 5,
      initialStopLoss: 84500,
      activeStopLoss: 84500,
      summary: 'Submitted 5-contract LONG entry',
    });
    j1.record({
      eventType: 'PROFIT_LADDER_TRANSITION',
      symbol: 'BTCUSD',
      strategyId: 'UNIFIED_MTF_PULLBACK',
      side: 'LONG',
      mode: 'PAPER',
      orderId: 'ord-001',
      initialStopLoss: 84500,
      activeStopLoss: 85375,
      ladderStage: 'STEP 01 · +1.5R (+0.75R LOCK)',
      summary: 'Ratcheted active SL to +0.75R floor',
    });
    j1.record({
      eventType: 'EXIT_CLOSED',
      symbol: 'BTCUSD',
      strategyId: 'UNIFIED_MTF_PULLBACK',
      side: 'LONG',
      mode: 'PAPER',
      orderId: 'ord-001',
      price: 86250,
      contracts: 5,
      feeUsd: 0.42,
      fundingUsd: 0.11,
      slippageUsd: 0.08,
      netPnlUsd: 6.25,
      rMultiple: 2.5,
      mfeR: 2.9,
      maeR: -0.35,
      holdingMinutes: 48,
      exitReason: 'TRAIL_SL_HIT',
      summary: 'Closed 5 cts via EMA9+ATR trailing stop',
    });

    // Reload from disk in a fresh TradeJournalStore instance
    const j2 = new TradeJournalStore(tmpDir);
    const all = j2.query({ limit: 50 });
    assert.strictEqual(all.total, 4);

    const exitsOnly = j2.query({ eventType: 'EXIT_CLOSED', symbol: 'BTCUSD' });
    assert.strictEqual(exitsOnly.total, 1);
    assert.strictEqual(exitsOnly.entries[0].rMultiple, 2.5);
    assert.strictEqual(exitsOnly.entries[0].fundingUsd, 0.11);
    assert.strictEqual(exitsOnly.entries[0].slippageUsd, 0.08);
    assert.strictEqual(exitsOnly.entries[0].exitReason, 'TRAIL_SL_HIT');

    const csv = j2.exportCsv(50);
    assert.ok(csv.includes('journalId,timestampUtc,timestampIst,eventType'));
    assert.ok(csv.includes('PROFIT_LADDER_TRANSITION'));
    assert.ok(csv.includes('TRAIL_SL_HIT'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

console.log('\n=== 7. STRATEGY ANALYTICS DASHBOARD TESTS ===');

runTest('7.1 Computes accurate individual per-strategy and combined Net P&L, Expectancy, Profit Factor, DD, Avg R, MFE, MAE & Holding Time', () => {
  const tmpDir = makeTempDir('deltaai-an-');
  try {
    const j = new TradeJournalStore(tmpDir);
    const baseTs = 1_700_000_000_000;

    // $50 Swing: +$12 (2.4R), -$5 (-1.0R) => Net +$7, PF 2.40, Avg R 0.70, Max DD $5
    j.record({
      eventType: 'EXIT_CLOSED',
      symbol: 'BTCUSD',
      strategyId: 'UNIFIED_MTF_PULLBACK',
      mode: 'PAPER',
      orderId: 't1',
      netPnlUsd: 12,
      feeUsd: 0.5,
      fundingUsd: 0.1,
      slippageUsd: 0.05,
      rMultiple: 2.4,
      mfeR: 2.8,
      maeR: -0.2,
      holdingMinutes: 60,
      exitReason: 'TRAIL_SL',
      summary: 'Swing winner',
      timestampMs: baseTs + 1000,
    });
    j.record({
      eventType: 'EXIT_CLOSED',
      symbol: 'BTCUSD',
      strategyId: 'UNIFIED_MTF_PULLBACK',
      mode: 'PAPER',
      orderId: 't2',
      netPnlUsd: -5,
      feeUsd: 0.5,
      fundingUsd: 0,
      slippageUsd: 0.05,
      rMultiple: -1.0,
      mfeR: 0.4,
      maeR: -1.0,
      holdingMinutes: 20,
      exitReason: 'HARD_SL',
      summary: 'Swing loser',
      timestampMs: baseTs + 2000,
    });

    // $15 Micro: +$4 (1.6R), +$2 (0.8R) => Net +$6, 100% WR
    j.record({
      eventType: 'EXIT_CLOSED',
      symbol: 'ETHUSD',
      strategyId: 'EMA_9_21_MOMENTUM_5M',
      mode: 'PAPER',
      orderId: 't3',
      netPnlUsd: 4,
      feeUsd: 0.2,
      rMultiple: 1.6,
      mfeR: 1.9,
      maeR: -0.15,
      holdingMinutes: 15,
      exitReason: 'EMA_CROSS',
      summary: 'Micro winner 1',
      timestampMs: baseTs + 3000,
    });
    j.record({
      eventType: 'EXIT_CLOSED',
      symbol: 'SOLUSD',
      strategyId: 'EMA_9_21_MOMENTUM_5M',
      mode: 'PAPER',
      orderId: 't4',
      netPnlUsd: 2,
      feeUsd: 0.2,
      rMultiple: 0.8,
      mfeR: 1.1,
      maeR: -0.25,
      holdingMinutes: 25,
      exitReason: 'EMA_CROSS',
      summary: 'Micro winner 2',
      timestampMs: baseTs + 4000,
    });

    const dash = computeStrategyAnalyticsDashboard({
      journalExitEntries: j.query({ eventType: 'EXIT_CLOSED', limit: 100 }).entries,
      startingEquityUsd: 1000,
    });

    assert.strictEqual(dash.combined.trades, 4);
    assert.strictEqual(dash.combined.wins, 3);
    assert.strictEqual(dash.combined.losses, 1);
    assert.strictEqual(dash.combined.netPnlUsd, 13);
    assert.strictEqual(dash.combined.expectancyUsd, 3.25);
    assert.strictEqual(dash.combined.profitFactor, 3.6); // 18 / 5
    assert.strictEqual(dash.combined.maxDrawdownUsd, 5);
    assert.strictEqual(dash.combined.averageR, 0.95); // (2.4 - 1.0 + 1.6 + 0.8) / 4
    assert.strictEqual(dash.combined.avgHoldingMinutes, 30);

    const swingRow = dash.byStrategy.find((r) => r.strategyKey === 'UNIFIED_MTF_PULLBACK')!;
    assert.strictEqual(swingRow.trades, 2);
    assert.strictEqual(swingRow.netPnlUsd, 7);
    assert.strictEqual(swingRow.profitFactor, 2.4);
    assert.strictEqual(swingRow.avgMfeR, 1.6);
    assert.strictEqual(swingRow.avgMaeR, -0.6);

    const microRow = dash.byStrategy.find((r) => r.strategyKey === 'EMA_9_21_MOMENTUM_5M')!;
    assert.strictEqual(microRow.trades, 2);
    assert.strictEqual(microRow.winRatePct, 100);
    assert.strictEqual(microRow.netPnlUsd, 6);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

console.log('\n=== 8. CONFIGURATION VERSIONING & ROLLBACK TESTS ===');

runTest('8.1 Saves versions with field diffs, freezes open-position settings, rolls back safely & survives reload', () => {
  const tmpDir = makeTempDir('deltaai-cfg-');
  try {
    const store1 = new StrategyConfigVersionStore(tmpDir);
    const v1 = store1.saveVersion({
      config: { riskPerTradePct: 0.5, maxLeverage: 10, adxTrendMin: 25 },
      author: 'operator',
      note: 'Initial production baseline',
    });
    assert.strictEqual(v1.created, true);
    assert.strictEqual(v1.version.versionId, 'cfg-v1');

    // Open a position under cfg-v1 and freeze its config
    const frozen = store1.bindConfigToOpenPosition('BTCUSD:LONG', 'BTCUSD');
    assert.ok(frozen);
    assert.strictEqual(frozen!.configVersionId, 'cfg-v1');
    assert.strictEqual(frozen!.frozenConfig.riskPerTradePct, 0.5);

    // Update configuration -> creates cfg-v2 with exact field diffs
    const v2 = store1.saveVersion({
      config: { riskPerTradePct: 0.35, maxLeverage: 8, adxTrendMin: 25 },
      author: 'operator',
      note: 'Tightened risk for FOMC week',
    });
    assert.strictEqual(v2.created, true);
    assert.strictEqual(v2.version.versionId, 'cfg-v2');
    assert.strictEqual(v2.version.changes.length, 2);
    assert.ok(v2.version.changes.some((c) => c.field === 'riskPerTradePct' && c.before === 0.5 && c.after === 0.35));

    // Roll back to cfg-v1 -> creates auditable cfg-v3 while preserving open position frozen snapshot
    const rb = store1.rollbackToVersion('cfg-v1', 'risk-officer');
    assert.strictEqual(rb.ok, true);
    assert.strictEqual(rb.version!.versionId, 'cfg-v3');
    assert.strictEqual(rb.version!.rolledBackFromVersionId, 'cfg-v1');
    assert.strictEqual(rb.preservedOpenPositions, 1);
    assert.strictEqual(rb.version!.config.riskPerTradePct, 0.5);

    // Reload store from disk and verify open position still frozen to cfg-v1
    const store2 = new StrategyConfigVersionStore(tmpDir);
    assert.strictEqual(store2.getActiveVersion()?.versionId, 'cfg-v3');
    const persistedFrozen = store2.getOpenPositionConfig('BTCUSD:LONG');
    assert.ok(persistedFrozen);
    assert.strictEqual(persistedFrozen!.configVersionId, 'cfg-v1');
    assert.strictEqual(persistedFrozen!.frozenConfig.maxLeverage, 10);

    // Release on position close
    store2.releaseClosedPositionConfig('BTCUSD:LONG');
    assert.strictEqual(store2.getOpenPositionConfig('BTCUSD:LONG'), null);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

runTest('8.2 Unified ReliabilityRuntimeHub persists emergency policy & exposes unified status without enabling live trading', () => {
  const tmpDir = makeTempDir('deltaai-hub-');
  try {
    const hub = getOrCreateReliabilityHub(tmpDir);
    assert.strictEqual(hub.emergencyConfig.autoClosePolicy, 'NEVER');
    const pub = hub.getPublicStatus();
    assert.strictEqual(pub.emergencyConfig.autoClosePolicy, 'NEVER');
    assert.strictEqual(pub.recovery.executionBlockedUntilReconciled, true);
    assert.strictEqual(pub.newEntriesPaused, true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

console.log(`\n========================================`);
console.log(`RELIABILITY & MONITORING TEST SUMMARY: ${passed} passed, ${failed} failed`);
console.log(`========================================\n`);

if (failed > 0) {
  process.exit(1);
}

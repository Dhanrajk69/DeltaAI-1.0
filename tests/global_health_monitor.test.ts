import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  GlobalHealthMonitorService,
  type GlobalHealthMonitorContext,
} from '../src/server/globalHealthMonitor';
import { getOrCreateReliabilityHub } from '../src/server/reliabilityEngine';
import { EngineHeartbeatRegistry } from '../src/server/engineHeartbeat';
import { OrderSafetyEngine } from '../src/server/orderSafetyEngine';
import { TriggerSafetyService } from '../src/server/triggerSafetyService';
import { PAPER_DAILY_GUARD_SOURCE_LABEL } from '../src/utils/paperDailyGuard';

function createTempDataDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'deltaai-ghm-test-'));
}

function buildBaseContext(dataDir: string, nowMs: number): GlobalHealthMonitorContext {
  const relHub = getOrCreateReliabilityHub(dataDir);
  const hbRegistry = new EngineHeartbeatRegistry({ dataDir, enableEventLoopMonitor: false });
  const orderSafety = new OrderSafetyEngine(dataDir);
  const triggerSafety = new TriggerSafetyService(dataDir);

  return {
    dataDir,
    relHub,
    hbRegistry,
    orderSafety,
    triggerSafety,
    adaptiveConfig: null,
    controlState: { killSwitchActive: false },
    markets: {
      BTCUSDT: { symbol: 'BTCUSDT', markPrice: 82000, indexPrice: 82010, lastTickAt: nowMs - 1200, bestBid: 81995, bestAsk: 82005 },
      ETHUSDT: { symbol: 'ETHUSDT', markPrice: 2450, indexPrice: 2451, lastTickAt: nowMs - 1500, bestBid: 2449, bestAsk: 2451 },
    },
    hasGeminiApiKey: true,
    hasDeltaApiCredentials: true,
    isLiveApiAuthenticated: true,
    wsUpstreamConnected: true,
    wsClientCount: 1,
    lastUpstreamMessageTimeMs: nowMs - 1000,
    autoEngineStatus: { running: true },
    liveOpenPositions: [],
    paperOpenPositions: [],
    liveTradeHistory: [{ id: 'live-1', mode: 'LIVE' }],
    paperTradeHistory: [
      { id: 'paper-1', mode: 'PAPER' },
      { id: 'paper-2', mode: 'PAPER' },
    ],
    liveAuditLogs: [{ id: 'l-audit-1', mode: 'LIVE' }],
    paperAuditLogs: [{ id: 'p-audit-1', mode: 'PAPER' }],
    paperDailyGuard: {
      mode: 'PAPER',
      utcDate: '2026-12-26',
      utcDateKey: '2026-12-26',
      guardVersion: 1,
      dailyGuardResetAt: 0,
      dailyGuardResetAtIso: null,
      tradesToday: 1,
      maxDailyTrades: 3,
      remainingTrades: 2,
      lossesToday: 0,
      dailyLosses: 0,
      maxDailyLosses: 2,
      consecutiveLosses: 0,
      maxConsecutiveLosses: 2,
      isDailyCapReached: false,
      isLossStreakLocked: false,
      isLocked: false,
      resetInProgress: false,
      status: 'READY',
      lockType: 'NONE',
      lockReason: null,
      blockingReason: null,
      source: PAPER_DAILY_GUARD_SOURCE_LABEL,
      qualifyingTradeIds: [],
      qualifyingLossIds: [],
      pendingOrderIds: [],
      todayRealisedPnl: 0,
      resetsInLabel: '10h',
      cacheValid: true,
      updatedAt: nowMs,
      lastUpdated: new Date(nowMs).toISOString(),
    },
    notificationsConfigured: true,
    telegramConfigured: false,
    pushConfigured: false,
  };
}

test('GlobalHealthMonitor keeps LIVE and PAPER runtime state strictly separated', () => {
  const dir = createTempDataDir();
  try {
    const nowMs = Date.now();
    const monitor = new GlobalHealthMonitorService(dir);
    const ctx = buildBaseContext(dir, nowMs);

    ctx.paperOpenPositions = [
      { symbol: 'BTCUSDT', side: 'LONG', contracts: 2, entryPrice: 82000, activeStopLoss: 0, initialStopLoss: 81500 },
    ];
    ctx.liveOpenPositions = [
      { symbol: 'ETHUSDT', side: 'SHORT', contracts: 5, entryPrice: 2450, activeStopLoss: 2480, initialStopLoss: 2490 },
    ];

    const snap = monitor.evaluateGlobalHealth(ctx);

    assert.equal(snap.paperSummary.mode, 'PAPER');
    assert.equal(snap.liveSummary.mode, 'LIVE');
    assert.equal(snap.paperSummary.positions.openCount, 1);
    assert.equal(snap.paperSummary.positions.protectiveStopsVerified, false);
    assert.equal(snap.paperSummary.positions.missingStopCount, 1);
    assert.ok(snap.paperSummary.dailyGuard !== null);

    // Live remains unaffected by Paper's missing SL
    assert.equal(snap.liveSummary.positions.openCount, 1);
    assert.equal(snap.liveSummary.positions.protectiveStopsVerified, true);
    assert.equal(snap.liveSummary.positions.missingStopCount, 0);
    assert.equal(snap.liveSummary.dailyGuard, null);
    assert.equal(snap.liveSummary.records.tradeHistoryCount, 1);
    assert.equal(snap.paperSummary.records.tradeHistoryCount, 2);

    const missingSlIssue = snap.issues.find((i) => i.fingerprint.includes('missing-protective-stop'));
    assert.ok(missingSlIssue);
    assert.equal(missingSlIssue.mode, 'PAPER');
    assert.equal(missingSlIssue.severity, 'CRITICAL');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Connected WebSocket does not mask stale individual market symbols', () => {
  const dir = createTempDataDir();
  try {
    const nowMs = Date.now();
    const monitor = new GlobalHealthMonitorService(dir);
    const ctx = buildBaseContext(dir, nowMs);

    ctx.wsUpstreamConnected = true;
    ctx.markets.SOLUSDT = {
      symbol: 'SOLUSDT',
      markPrice: 145.5,
      indexPrice: 145.4,
      lastTickAt: nowMs - 45_000,
      bestBid: 145.4,
      bestAsk: 145.6,
    };

    const snap = monitor.evaluateGlobalHealth(ctx);
    const sol = snap.marketDataBySymbol.find((m) => m.symbol === 'SOLUSDT');
    assert.ok(sol);
    assert.equal(sol.status, 'DEGRADED');
    assert.ok(snap.issues.some((i) => i.fingerprint.includes('md-stale-instruments')));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Unobserved frontend telemetry stays UNKNOWN rather than fabricated healthy values', () => {
  const dir = createTempDataDir();
  try {
    const nowMs = Date.now();
    const monitor = new GlobalHealthMonitorService(dir);
    const ctx = buildBaseContext(dir, nowMs);

    const snap = monitor.evaluateGlobalHealth(ctx);
    const feSub = snap.subsystems.find((s) => s.id === 'fe_browser_runtime');
    assert.ok(feSub);
    assert.equal(feSub.status, 'UNKNOWN');
    assert.equal(feSub.sourceTimestampMs, null);
    assert.equal(snap.frontendSnapshot, null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Incident ingestion scrubs secrets and supports status lifecycle + recurrence re-open', () => {
  const dir = createTempDataDir();
  try {
    const nowMs = Date.now();
    const monitor = new GlobalHealthMonitorService(dir);
    const ctx = buildBaseContext(dir, nowMs);

    monitor.ingestFrontendTelemetry({
      snapshot: {
        capturedAtMs: nowMs,
        activeMode: 'PAPER',
        selectedSymbol: 'BTCUSDT',
        displayedMarkPrice: 82000,
        displayedOpenPositionsCount: 0,
        wsClientStatus: 'CONNECTED',
        wsLastTickMs: nowMs - 500,
        wsLastCandleMs: nowMs - 5000,
        wsLatencyMs: 24,
        layoutOverflowDetected: false,
        viewportWidth: 1440,
        scrollWidth: 1440,
      },
      incidents: [
        {
          fingerprint: 'test-token-leak',
          category: 'API_FAILURE',
          severity: 'HIGH',
          mode: 'PAPER',
          affectedTarget: '/api/test',
          description: 'Request failed with key AIzaSyD1234567890ABCDEFGHIJKLMNOPQRST',
          errorDetails: 'Bearer abcdefghijklmnopqrstuvwxyz123456',
          occurredAtMs: nowMs,
        },
      ],
    });

    let snap = monitor.evaluateGlobalHealth(ctx);
    const issue = snap.issues.find((i) => i.fingerprint.includes('test-token-leak'));
    assert.ok(issue);
    assert.equal(issue.description.includes('AIzaSy'), false);
    assert.equal(issue.errorDetails.includes('abcdefghijklmnopqrstuvwxyz'), false);
    assert.ok(issue.description.includes('[REDACTED]'));
    assert.equal(issue.status, 'OPEN');

    monitor.updateIssueStatus(issue.id, 'RESOLVED');
    snap = monitor.evaluateGlobalHealth(ctx);
    const resolvedIssue = snap.issues.find((i) => i.id === issue.id);
    assert.equal(resolvedIssue?.status, 'RESOLVED');

    monitor.recordIncident({
      fingerprint: 'fe:test-token-leak',
      category: 'FRONTEND',
      severity: 'HIGH',
      mode: 'PAPER',
      affectedTarget: '/api/test',
      description: 'Recurred',
      errorDetails: 'HTTP 500',
      occurredAtMs: nowMs + 5000,
    });
    snap = monitor.evaluateGlobalHealth(ctx);
    const reopened = snap.issues.find((i) => i.id === issue.id);
    assert.equal(reopened?.status, 'OPEN');
    assert.equal(reopened?.frequency, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Detects frontend vs backend price drift accurately', () => {
  const dir = createTempDataDir();
  try {
    const nowMs = Date.now();
    const monitor = new GlobalHealthMonitorService(dir);
    const ctx = buildBaseContext(dir, nowMs);

    monitor.ingestFrontendTelemetry({
      snapshot: {
        capturedAtMs: nowMs,
        activeMode: 'LIVE',
        selectedSymbol: 'BTCUSDT',
        displayedMarkPrice: 80000,
        displayedOpenPositionsCount: 0,
        wsClientStatus: 'CONNECTED',
        wsLastTickMs: nowMs - 500,
        wsLastCandleMs: nowMs - 5000,
        wsLatencyMs: 24,
        layoutOverflowDetected: false,
        viewportWidth: 1440,
        scrollWidth: 1440,
      },
      incidents: [],
    });

    const snap = monitor.evaluateGlobalHealth(ctx);
    const driftCheck = snap.integrityChecks.find((c) => c.id === 'fe-be-mark-sync');
    assert.ok(driftCheck);
    assert.equal(driftCheck.status, 'WARNING');
    const driftIssue = snap.issues.find((i) => i.fingerprint.includes('fe-be-mark-drift'));
    assert.ok(driftIssue);
    assert.equal(driftIssue.mode, 'LIVE');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

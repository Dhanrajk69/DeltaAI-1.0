import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  MarketDataService,
  DEFAULT_CLOUD_TRACKED_PAIRS,
} from '../src/server/marketDataService';
import {
  EngineHeartbeatRegistry,
  WorkerOwnerLockManager,
} from '../src/server/engineHeartbeat';
import {
  DEFAULT_PAPER_PORTFOLIO,
  loadPaperAccountState,
  resetPaperAccountState,
  savePaperAccountState,
} from '../src/server/paperAccountStore';
import {
  getServerAutoEngineStatus,
  initServerAutoEngine,
  toStandardizedReasonCode,
  type StandardizedEngineReasonCode,
} from '../src/server/serverAutoEngine';

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function buildCandleSeries(count: number, tfMs: number, startPrice: number, nowMs: number) {
  const latestClosedStart = Math.floor(nowMs / tfMs) * tfMs - tfMs;
  const firstStart = latestClosedStart - (count - 1) * tfMs;
  return Array.from({ length: count }, (_, idx) => {
    const close = startPrice + idx * 2;
    return {
      time: firstStart + idx * tfMs,
      open: close - 1,
      high: close + 3,
      low: close - 3,
      close,
      volume: 1000 + idx * 25,
    };
  });
}

function seedHealthyMarketData(mds: MarketDataService, pairs: string[], nowMs: number) {
  const prices: Record<string, number> = {
    BTCUSD: 85000,
    ETHUSD: 2500,
    SOLUSD: 145,
    XRPUSD: 2.35,
  };
  for (const pair of pairs) {
    const base = prices[pair] ?? 100;
    mds.ingestTicker({
      symbol: pair,
      markPrice: base,
      bestBid: base * 0.9999,
      bestAsk: base * 1.0001,
      timestampMs: nowMs - 1000,
    });
    mds.mergeCandles(pair, '1m', buildCandleSeries(70, 60_000, base - 20, nowMs), nowMs);
    mds.mergeCandles(pair, '5m', buildCandleSeries(70, 300_000, base - 40, nowMs), nowMs);
    mds.mergeCandles(pair, '15m', buildCandleSeries(70, 900_000, base - 60, nowMs), nowMs);
    mds.mergeCandles(pair, '1h', buildCandleSeries(70, 3_600_000, base - 80, nowMs), nowMs);
  }
}

test('Test A & B: No-browser 24/7 cloud worker evaluates BTCUSD/ETHUSD/SOLUSD/XRPUSD independently with error isolation', async (t) => {
  const dir = makeTempDir('delta-cloud-a-');
  const nowMs = Date.now();
  const mds = new MarketDataService(dir);
  seedHealthyMarketData(mds, [...DEFAULT_CLOUD_TRACKED_PAIRS], nowMs);

  // Mock upstream deltaFetch where SOLUSD ticker/candles throw an error, while BTCUSD/ETHUSD/XRPUSD succeed
  const mockedDeltaFetch = async (url: string) => {
    const u = String(url);
    if (u.includes('SOLUSD')) {
      throw new Error('Simulated SOLUSD upstream timeout');
    }
    if (u.includes('/v2/tickers/')) {
      const sym = u.split('/v2/tickers/')[1]?.split('?')[0] || 'BTCUSD';
      const priceMap: Record<string, number> = { BTCUSD: 85000, ETHUSD: 2500, XRPUSD: 2.35 };
      const px = priceMap[sym] || 100;
      return {
        ok: true,
        status: 200,
        json: async () => ({
          result: {
            symbol: sym,
            mark_price: String(px),
            spot_price: String(px),
            quotes: { best_bid: String(px * 0.9999), best_ask: String(px * 1.0001) },
          },
        }),
      };
    }
    if (u.includes('/v2/history/candles')) {
      const matchSym = u.match(/symbol=([^&]+)/)?.[1] || 'BTCUSD';
      const tf = (u.match(/resolution=([^&]+)/)?.[1] || '5m') as '5m' | '15m' | '1h';
      const tfMs = tf === '1h' ? 3_600_000 : tf === '15m' ? 900_000 : 300_000;
      const bars = buildCandleSeries(70, tfMs, matchSym === 'BTCUSD' ? 84900 : 2400, Date.now()).map((b) => ({
        time: Math.floor(b.time / 1000),
        open: b.open,
        high: b.high,
        low: b.low,
        close: b.close,
        volume: b.volume,
      }));
      return {
        ok: true,
        status: 200,
        json: async () => ({ result: bars }),
      };
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({ result: [] }),
    };
  };

  const controlState = {
    selectedPair: 'BTCUSD',
    tradingMode: 'PAPER',
    perpAutoMode: true,
    sniperStrategyMode: 'EMA_9_21_MOMENTUM_5M',
    autoPilotBySymbol: {
      PAPER: { BTCUSD: true, ETHUSD: true, SOLUSD: true, XRPUSD: true },
      LIVE: { BTCUSD: false, ETHUSD: false, SOLUSD: false, XRPUSD: false },
    },
    perPairStrategyBySymbol: {
      PAPER: {
        BTCUSD: 'EMA_9_21_MOMENTUM_5M',
        ETHUSD: 'AUTO_REGIME',
        SOLUSD: 'CAMARILLA_SNAPBACK_25',
        XRPUSD: 'UNIFIED_MTF_PULLBACK',
      },
      LIVE: {},
    },
    dailyGuard: { PAPER: { tradesToday: 0, consecutiveLosses: 0 }, LIVE: { tradesToday: 0, consecutiveLosses: 0 } },
    killSwitch: { PAPER: false, LIVE: false },
  };

  const engine = initServerAutoEngine(
    null,
    () => controlState,
    mockedDeltaFetch,
    dir,
    {
      marketDataService: mds,
      getConnectedBrowserCount: () => 0, // Zero connected browsers!
      getPaperAccountSnapshot: () => ({
        availableMarginUsd: 1000,
        totalEquityUsd: 1000,
        marginUsedUsd: 0,
        existingExposureUsd: 0,
        openPositionsCount: 0,
        dailyPnlUsd: 0,
      }),
      getPaperPositions: () => [],
      loadConfig: () => ({
        autoPilot: true,
        autoRegimeEnabled: false,
        tradingMode: 'PAPER',
        pairStrategies: controlState.perPairStrategyBySymbol.PAPER,
      }),
    }
  );
  t.after(() => engine.stop());

  // Wait for the initial boot-time PAPER cycle to complete (or trigger a cycle if idle) with 0 browsers connected
  const deadline = Date.now() + 3_000;
  while (Date.now() < deadline) {
    const cur = getServerAutoEngineStatus();
    if ((cur.isolatedHeartbeats?.PAPER?.cycleSequence || 0) >= 1) break;
    await new Promise((r) => setTimeout(r, 25));
  }
  await engine.runModeEngineCycle('PAPER');
  const status = getServerAutoEngineStatus();

  assert.equal(status.browserConnected, false);
  assert.equal(status.browserConnectedCount, 0);
  const paperHb = status.isolatedHeartbeats?.PAPER;
  assert.ok(paperHb, 'PAPER heartbeat should be initialized and running without browsers');
  assert.ok(paperHb.cycleSequence >= 1, 'PAPER cycleSequence must advance with 0 connected browsers');
  assert.ok(paperHb.lastSuccessfulCycleAt > 0, 'PAPER lastSuccessfulCycleAt must advance cleanly');

  // Verify all 4 pairs have independent diagnostics regardless of selectedPair=BTCUSD and SOLUSD fault
  const byPair = status.pairDiagnosticsByMode?.PAPER || {};
  for (const pair of DEFAULT_CLOUD_TRACKED_PAIRS) {
    assert.ok(byPair[pair], `Pair diagnostic missing for ${pair}`);
    assert.equal(byPair[pair].symbol, pair);
  }
  // Healthy pairs should NOT fail because SOLUSD threw upstream
  assert.notEqual(byPair.ETHUSD.primaryBlocker, 'PAIR_EVAL_ERROR');
  assert.notEqual(byPair.XRPUSD.primaryBlocker, 'PAIR_EVAL_ERROR');

  // Verify MarketDataService tracks all 4 core pairs independently with 1m/5m/15m/1h confirmed candles
  const btcFeed = mds.getPairFeedStatus('BTCUSD', { nowMs: Date.now(), wsConnected: true });
  const ethFeed = mds.getPairFeedStatus('ETHUSD', { nowMs: Date.now(), wsConnected: true });
  const xrpFeed = mds.getPairFeedStatus('XRPUSD', { nowMs: Date.now(), wsConnected: true });
  assert.equal(btcFeed.feedStatus, 'ACTIVE');
  assert.equal(ethFeed.feedStatus, 'ACTIVE');
  assert.equal(xrpFeed.feedStatus, 'ACTIVE');
  assert.ok(ethFeed.candleCountsByTf['5m'] >= 60);
  assert.ok(xrpFeed.candleCountsByTf['1h'] >= 60);
});

test('Test C: Restart recovery persists PAPER portfolio/positions and monotonic fenceToken prevents split-brain execution', () => {
  const dir = makeTempDir('delta-cloud-c-');

  // 1. Atomic PAPER account persistence & restart hydration
  const saved = savePaperAccountState(dir, {
    portfolio: {
      ...DEFAULT_PAPER_PORTFOLIO,
      totalEquity: 1125.4,
      availableBalance: 975.4,
      marginUsed: 150.0,
      dailyPnl: 125.4,
      realisedPnlTotal: 125.4,
      tradesToday: 2,
    },
    activePositions: [
      {
        id: 'paper-pos-1',
        symbol: 'ETHUSD',
        side: 'LONG',
        size: 0.5,
        contracts: 50,
        entryPrice: 2480,
        leverage: 10,
        stopLoss: 2440,
        mode: 'PAPER',
      },
    ],
    pendingOrders: [
      {
        orderId: 'ord-1',
        symbol: 'BTCUSD',
        side: 'SHORT',
        contracts: 5,
        size: 0.005,
        limitPrice: 86000,
        leverage: 10,
        strategy: 'CAMARILLA_SNAPBACK_25',
        submittedAt: 1_760_000_000_000,
      },
    ],
  });
  assert.equal(saved.portfolio.totalEquity, 1125.4);

  const reloaded = loadPaperAccountState(dir);
  assert.equal(reloaded.portfolio.totalEquity, 1125.4);
  assert.equal(reloaded.portfolio.marginUsed, 150.0);
  assert.equal(reloaded.activePositions.length, 1);
  assert.equal(reloaded.activePositions[0].symbol, 'ETHUSD');
  assert.equal(reloaded.pendingOrders.length, 1);

  const reset = resetPaperAccountState(dir, 1000.0);
  assert.equal(reset.portfolio.totalEquity, 1000.0);
  assert.equal(reset.activePositions.length, 0);

  // 2. Monotonic fenceToken ownership lease & handover reconciliation gating
  const t0 = 1_760_000_000_000;
  const lockMgr = new WorkerOwnerLockManager(dir, 'v-test-fence');

  const wActive = lockMgr.tryAcquireOrRenew('LIVE', 'worker-primary', 30_000, t0, process.pid);
  assert.equal(wActive.acquired, true);
  const fence1 = wActive.fenceToken!;
  assert.equal(fence1, 1);
  assert.equal(wActive.ownershipChanged, false);

  // Same process cannot steal active unexpired lease with different workerId
  const rogueAttempt = lockMgr.tryAcquireOrRenew('LIVE', 'worker-rogue', 30_000, t0 + 2_000, process.pid);
  assert.equal(rogueAttempt.acquired, false);

  // After TTL expires, new worker takes over with strictly higher fenceToken & reconciliationRequired=true
  const wTakeover = lockMgr.tryAcquireOrRenew('LIVE', 'worker-successor', 30_000, t0 + 35_000, process.pid);
  assert.equal(wTakeover.acquired, true);
  assert.equal(wTakeover.ownershipChanged, true);
  assert.ok((wTakeover.fenceToken || 0) > fence1, 'fenceToken must increment monotonically on ownership change');
  assert.equal(wTakeover.owner?.reconciliationRequired, true);
  assert.equal(wTakeover.owner?.previousWorkerId, 'worker-primary');

  // Old worker's stale fenceToken MUST be rejected immediately
  const staleVerify = lockMgr.verifyFenceToken('LIVE', 'worker-primary', fence1, t0 + 36_000, process.pid);
  assert.equal(staleVerify.valid, false);
  const staleFenceVerify = lockMgr.verifyFenceToken('LIVE', 'worker-successor', fence1, t0 + 36_000, process.pid);
  assert.equal(staleFenceVerify.valid, false);

  // EngineHeartbeatRegistry blocks automated entries until handover reconciliation clears
  const reg = new EngineHeartbeatRegistry({ dataDir: dir, enableEventLoopMonitor: false });
  const preReconcileLease = reg.verifyExecutionLease('LIVE', 'worker-successor', wTakeover.fenceToken, t0 + 36_000);
  assert.equal(preReconcileLease.valid, false);
  assert.match(preReconcileLease.reason || '', /EXECUTION_RECONCILIATION_REQUIRED/);

  assert.equal(lockMgr.markOwnershipReconciled('LIVE', 'worker-successor', wTakeover.fenceToken, t0 + 37_000, process.pid), true);
  const postReconcileLease = reg.verifyExecutionLease('LIVE', 'worker-successor', wTakeover.fenceToken, t0 + 37_000);
  assert.equal(postReconcileLease.valid, true);
  reg.dispose();
  lockMgr.release('LIVE', 'worker-successor', process.pid);
});

test('Test D: Strict LIVE vs PAPER mode isolation across EngineHeartbeatRegistry and PaperAccountStore', () => {
  const dir = makeTempDir('delta-cloud-d-');
  const reg = new EngineHeartbeatRegistry({ dataDir: dir, enableEventLoopMonitor: false });
  const t0 = 1_760_000_000_000;

  // LIVE is stopped / failed
  reg.markStopped('LIVE', 'LIVE disabled by user', t0);
  // PAPER runs cleanly
  reg.beginCycle('PAPER', 'worker-paper', t0);
  reg.recordSuccessfulCycle({
    mode: 'PAPER',
    workerId: 'worker-paper',
    cycleDurationMs: 45,
    nowMs: t0 + 45,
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

  assert.equal(reg.canAuthorizeAutomatedEntries('PAPER', t0 + 1000).authorized, true);
  assert.equal(reg.canAuthorizeAutomatedEntries('LIVE', t0 + 1000).authorized, false);
  reg.dispose();
});

test('Test E: Standardized reason codes and MarketDataService missing-candle gap detection & recovery', async () => {
  const dir = makeTempDir('delta-cloud-e-');
  const mds = new MarketDataService(dir);
  const nowMs = 1_760_000_000_000;
  const tfMs = 300_000;
  const latestClosedStart = Math.floor(nowMs / tfMs) * tfMs - tfMs;

  // Seed 5m candles with a deliberate 3-bar gap in the middle
  const barsWithGap = [
    { time: latestClosedStart - 10 * tfMs, open: 100, high: 102, low: 99, close: 101, volume: 500 },
    { time: latestClosedStart - 9 * tfMs, open: 101, high: 103, low: 100, close: 102, volume: 500 },
    // Missing -8, -7, -6
    { time: latestClosedStart - 5 * tfMs, open: 105, high: 107, low: 104, close: 106, volume: 500 },
    { time: latestClosedStart, open: 110, high: 112, low: 109, close: 111, volume: 500 },
  ];
  mds.mergeCandles('BTCUSD', '5m', barsWithGap, nowMs);

  const gapBefore = mds.detectCandleGaps('BTCUSD', '5m', nowMs);
  assert.equal(gapBefore.hasGap, true);
  assert.ok(gapBefore.missingBarCount >= 3);

  const recoveryRes = await mds.recoverMissingCandles({
    pairs: ['BTCUSD', 'ETHUSD'],
    timeframes: ['5m'],
    nowMs,
    fetchHistoryCandles: async (sym) => {
      if (sym === 'ETHUSD') {
        throw new Error('Transient ETH error'); // Must isolate error without aborting BTCUSD
      }
      return buildCandleSeries(20, tfMs, 95, nowMs);
    },
  });
  assert.equal(recoveryRes.recoveredPairs, 1);
  assert.ok(recoveryRes.recoveredBars > 0);
  const gapAfter = mds.detectCandleGaps('BTCUSD', '5m', nowMs);
  assert.equal(gapAfter.hasGap, false);

  // Verify all 10 standardized engine reason codes map cleanly
  const expectedMappings: Array<[Parameters<typeof toStandardizedReasonCode>, StandardizedEngineReasonCode]> = [
    [['SKIPPED', 'ENGINE_STALLED', 'Worker stopped'], 'WORKER_NOT_RUNNING'],
    [['SKIPPED', 'MARKET_DATA_STALE', 'Ticker stale'], 'MARKET_DATA_STALE'],
    [['SKIPPED', 'CANDLE_NOT_CONFIRMED', 'Waiting new candle'], 'CANDLE_NOT_CONFIRMED'],
    [['STANDBY', 'PAIR_DISABLED', 'Pair disabled'], 'PAIR_DISABLED'],
    [['STANDBY', 'NOT_ARMED', 'Auto mode off'], 'AUTO_MODE_DISABLED'],
    [['SKIPPED', 'ADX_TOO_LOW', 'Gate failed'], 'STRATEGY_GATE_FAILED'],
    [['SKIPPED', 'DAILY_RISK_CAP', '3/3 daily trades reached'], 'DAILY_RISK_CAP'],
    [['SKIPPED', 'BAR_DEDUP', 'Already processed bar'], 'DUPLICATE_SIGNAL'],
    [['SKIPPED', 'RECONCILIATION_PENDING', 'Ownership changed'], 'EXECUTION_RECONCILIATION_REQUIRED'],
    [['SKIPPED', 'ORDER_SUBMISSION_FAILED', 'API order rejected'], 'ORDER_SUBMISSION_FAILED'],
  ];
  for (const [args, expected] of expectedMappings) {
    assert.equal(toStandardizedReasonCode(...args), expected);
  }
});

test('Test F: Bounded concurrency worker pool (<=4 concurrent), non-overlapping cycle serialization, and multi-pair (>4) isolation', async (t) => {
  const dir = makeTempDir('delta-cloud-f-');
  const nowMs = Date.now();
  const sixPairs = ['BTCUSD', 'ETHUSD', 'SOLUSD', 'XRPUSD', 'DOGEUSD', 'ADAUSD'];
  const mds = new MarketDataService(dir);
  seedHealthyMarketData(mds, sixPairs, nowMs);
  // Seed stale 5m on DOGEUSD & ADAUSD so REST fetch is exercised under bounded concurrency
  mds.mergeCandles('DOGEUSD', '5m', buildCandleSeries(5, 300_000, 0.2, nowMs - 86_400_000), nowMs - 86_400_000);
  mds.mergeCandles('ADAUSD', '5m', buildCandleSeries(5, 300_000, 0.6, nowMs - 86_400_000), nowMs - 86_400_000);

  let activeFetchCount = 0;
  let maxConcurrentPairsSeen = 0;
  const activeFetchSyms = new Set<string>();
  const fetchedSyms: string[] = [];

  const mockedDeltaFetch = async (url: string) => {
    const u = String(url);
    const matchSym = u.match(/symbol=([^&]+)/)?.[1] || 'BTCUSD';
    fetchedSyms.push(matchSym);
    activeFetchSyms.add(matchSym);
    activeFetchCount = activeFetchSyms.size;
    if (activeFetchCount > maxConcurrentPairsSeen) {
      maxConcurrentPairsSeen = activeFetchCount;
    }
    try {
      // Simulate variable latency & fault isolation: SOLUSD hangs 40ms then throws, others succeed fast
      await new Promise((r) => setTimeout(r, matchSym === 'SOLUSD' ? 40 : 10));
      if (matchSym === 'SOLUSD') {
        throw new Error('Simulated SOLUSD network stall');
      }
      if (u.includes('/v2/history/candles')) {
        const tf = (u.match(/resolution=([^&]+)/)?.[1] || '5m') as '5m' | '15m' | '1h';
        const tfMs = tf === '1h' ? 3_600_000 : tf === '15m' ? 900_000 : 300_000;
        const bars = buildCandleSeries(70, tfMs, 100, Date.now()).map((b) => ({
          time: Math.floor(b.time / 1000),
          open: b.open,
          high: b.high,
          low: b.low,
          close: b.close,
          volume: b.volume,
        }));
        return { ok: true, status: 200, json: async () => ({ result: bars }) };
      }
      return { ok: true, status: 200, json: async () => ({ result: [] }) };
    } finally {
      activeFetchSyms.delete(matchSym);
    }
  };

  const controlState = {
    selectedPair: 'BTCUSD',
    tradingMode: 'PAPER',
    perpAutoMode: true,
    sniperStrategyMode: 'EMA_9_21_MOMENTUM_5M',
    autoPilotBySymbol: {
      PAPER: Object.fromEntries(sixPairs.map((p) => [p, true])),
      LIVE: {},
    },
    killSwitch: { PAPER: false, LIVE: false },
  };

  const engine = initServerAutoEngine(null, () => controlState, mockedDeltaFetch, dir, {
    marketDataService: mds,
    getConnectedBrowserCount: () => 0,
    getPaperAccountSnapshot: () => ({
      availableMarginUsd: 1000,
      totalEquityUsd: 1000,
      marginUsedUsd: 0,
      existingExposureUsd: 0,
      openPositionsCount: 0,
      dailyPnlUsd: 0,
    }),
    getPaperPositions: () => [],
    loadConfig: () => ({
      autoPilot: true,
      autoRegimeEnabled: false,
      tradingMode: 'PAPER',
      sniperAutoPairs_paper: controlState.autoPilotBySymbol.PAPER,
    }),
  });
  t.after(() => engine.stop());

  // Wait for boot cycle then fire 3 overlapping concurrent cycle triggers
  await new Promise((r) => setTimeout(r, 150));
  const seqBefore = getServerAutoEngineStatus().isolatedHeartbeats?.PAPER?.cycleSequence || 0;
  await Promise.all([
    engine.runModeEngineCycle('PAPER'),
    engine.runModeEngineCycle('PAPER'),
    engine.runModeEngineCycle('PAPER'),
  ]);
  const statusAfter = getServerAutoEngineStatus();
  const seqAfter = statusAfter.isolatedHeartbeats?.PAPER?.cycleSequence || 0;

  // Overlapping concurrent triggers for PAPER must not execute duplicate overlapping cycles
  assert.ok(seqAfter >= seqBefore && seqAfter <= seqBefore + 1, `Expected <=1 cycle executed on overlapping triggers (before=${seqBefore}, after=${seqAfter})`);
  // Bounded concurrency across >4 pairs must never exceed PAIR_EVAL_CONCURRENCY=4
  assert.ok(maxConcurrentPairsSeen <= 4, `Expected <=4 concurrent pairs, saw ${maxConcurrentPairsSeen}`);

  // All 6 pairs must have isolated diagnostics despite SOLUSD failure
  const byPair = statusAfter.pairDiagnosticsByMode?.PAPER || {};
  for (const pair of sixPairs) {
    assert.ok(byPair[pair], `Missing pair diagnostic for ${pair}`);
  }
  assert.notEqual(byPair.DOGEUSD.primaryBlocker, 'PAIR_EVAL_ERROR');
  assert.notEqual(byPair.ADAUSD.primaryBlocker, 'PAIR_EVAL_ERROR');

  // Calling stop() must prevent subsequent cycle executions cleanly
  engine.stop();
  const seqStopped = getServerAutoEngineStatus().isolatedHeartbeats?.PAPER?.cycleSequence || 0;
  await engine.runModeEngineCycle('PAPER');
  assert.equal(getServerAutoEngineStatus().isolatedHeartbeats?.PAPER?.cycleSequence || 0, seqStopped);
});


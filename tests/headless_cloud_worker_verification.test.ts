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
  WorkerOwnerLockManager,
  EngineHeartbeatRegistry,
} from '../src/server/engineHeartbeat';
import { OrderSafetyEngine } from '../src/server/orderSafetyEngine';
import {
  getServerAutoEngineStatus,
  initServerAutoEngine,
} from '../src/server/serverAutoEngine';

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function buildCandles(count: number, tfMs: number, startPrice: number, nowMs: number) {
  const latestClosedStart = Math.floor(nowMs / tfMs) * tfMs - tfMs;
  const firstStart = latestClosedStart - (count - 1) * tfMs;
  return Array.from({ length: count }, (_, idx) => {
    const close = startPrice + idx * (startPrice * 0.0004);
    return {
      time: firstStart + idx * tfMs,
      open: close * 0.9998,
      high: close * 1.0006,
      low: close * 0.9994,
      close,
      volume: 1000 + idx * 20,
    };
  });
}

function seedPairs(mds: MarketDataService, pairs: string[], nowMs: number) {
  const prices: Record<string, number> = {
    BTCUSD: 90000,
    ETHUSD: 3000,
    SOLUSD: 150,
    XRPUSD: 2.3,
    DOGEUSD: 0.25,
    AVAXUSD: 30,
  };
  for (const sym of pairs) {
    const base = prices[sym] ?? 100;
    mds.ingestTicker({
      symbol: sym,
      markPrice: base,
      bestBid: base * 0.9999,
      bestAsk: base * 1.0001,
      timestampMs: nowMs - 500,
    });
    mds.mergeCandles(sym, '1m', buildCandles(70, 60_000, base * 0.99, nowMs), nowMs);
    mds.mergeCandles(sym, '5m', buildCandles(70, 300_000, base * 0.98, nowMs), nowMs);
    mds.mergeCandles(sym, '15m', buildCandles(70, 900_000, base * 0.97, nowMs), nowMs);
    mds.mergeCandles(sym, '1h', buildCandles(70, 3_600_000, base * 0.96, nowMs), nowMs);
  }
}

function makeMockDeltaFetch(prices: Record<string, number>) {
  return async (url: string) => {
    const u = String(url);
    if (u.includes('/v2/tickers/')) {
      const sym = u.split('/v2/tickers/')[1]?.split('?')[0] || 'BTCUSD';
      const px = prices[sym] ?? 100;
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
      const tf = (u.match(/resolution=([^&]+)/)?.[1] || '5m') as '1m' | '5m' | '15m' | '1h';
      const tfMs = tf === '1h' ? 3_600_000 : tf === '15m' ? 900_000 : tf === '1m' ? 60_000 : 300_000;
      const px = prices[matchSym] ?? 100;
      const bars = buildCandles(70, tfMs, px * 0.97, Date.now()).map((b) => ({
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
}

test('Headless Cloud Worker: continuously evaluates 5+ persisted pairs across multiple autonomous cycles with ZERO browsers connected', async (t) => {
  const dir = makeTempDir('delta-headless-multipair-');
  const nowMs = Date.now();
  const mds = new MarketDataService(dir);
  const expectedPairs = [...DEFAULT_CLOUD_TRACKED_PAIRS, 'DOGEUSD', 'AVAXUSD'];
  seedPairs(mds, expectedPairs, nowMs);

  const liveOrdersSubmitted: string[] = [];
  const prices = {
    BTCUSD: 90000,
    ETHUSD: 3000,
    SOLUSD: 150,
    XRPUSD: 2.3,
    DOGEUSD: 0.25,
    AVAXUSD: 30,
  };

  // Persist no activePair/selectedPair at all — evaluation must be driven strictly by persisted config
  const persistedConfig = {
    tradingMode: 'PAPER',
    autoPilot: false,
    enabledPairs: ['DOGEUSD'],
    perPairConfig: {
      AVAXUSD: { enabled: true, strategyMode: 'EMA_9_21_MOMENTUM_5M' },
      ADAUSD: { enabled: false, strategyMode: 'EMA_9_21_MOMENTUM_5M' },
    },
    sniperAutoPairs_paper: {
      BTCUSD: true,
      ETHUSD: true,
      SOLUSD: true,
      XRPUSD: true,
      DOGEUSD: true,
      AVAXUSD: true,
    },
    sniperAutoPairs_live: {
      BTCUSD: false,
      ETHUSD: false,
      SOLUSD: false,
      XRPUSD: false,
      DOGEUSD: false,
      AVAXUSD: false,
    },
    pairStrategies: {
      BTCUSD: 'EMA_9_21_MOMENTUM_5M',
      ETHUSD: 'AUTO_REGIME',
      SOLUSD: 'PA_SNIPER_25',
      XRPUSD: 'UNIFIED_MTF_PULLBACK',
      DOGEUSD: 'SMC_FVG_SWEEP',
      AVAXUSD: 'EMA_9_21_MOMENTUM_5M',
    },
  };

  const persistedControl = {
    tradingMode: 'PAPER',
    perpAutoMode: true,
    killSwitch: { PAPER: false, LIVE: false },
    dailyGuard: {
      PAPER: { tradesToday: 0, consecutiveLosses: 0 },
      LIVE: { tradesToday: 0, consecutiveLosses: 0 },
    },
  };

  const baseFetch = makeMockDeltaFetch(prices);
  const trackingFetch = async (url: string, opts?: any) => {
    if (String(url).includes('/v2/orders') && opts?.method === 'POST' && opts?.executionMode === 'LIVE') {
      liveOrdersSubmitted.push(String(url));
    }
    return baseFetch(url);
  };

  const engine = initServerAutoEngine(
    null,
    () => persistedControl,
    trackingFetch,
    dir,
    {
      marketDataService: mds,
      getConnectedBrowserCount: () => 0,
      workerIdPrefix: 'cloud-test-a',
      workerIntervalMs: 300,
      autoStart: true,
      getPaperAccountSnapshot: () => ({
        availableMarginUsd: 1000,
        totalEquityUsd: 1000,
        marginUsedUsd: 0,
        existingExposureUsd: 0,
        openPositionsCount: 0,
        dailyPnlUsd: 0,
      }),
      getPaperPositions: () => [],
      loadConfig: () => persistedConfig,
    }
  );
  t.after(() => engine.stop());

  // Wait for at least 2 autonomous interval-driven cycles with NO manual runModeEngineCycle call
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    const cur = getServerAutoEngineStatus();
    if ((cur.isolatedHeartbeats?.PAPER?.cycleSequence || 0) >= 2) break;
    await new Promise((r) => setTimeout(r, 40));
  }

  const status = getServerAutoEngineStatus();
  assert.equal(status.browserConnected, false);
  assert.equal(status.browserConnectedCount, 0);

  const paperHb = status.isolatedHeartbeats?.PAPER;
  assert.ok(paperHb, 'PAPER heartbeat must exist');
  assert.ok(paperHb.cycleSequence >= 2, `Expected >=2 autonomous PAPER cycles, got ${paperHb.cycleSequence}`);
  assert.ok(paperHb.lastSuccessfulCycleAt > 0, 'PAPER must complete successful cycles without any browser');
  assert.equal(paperHb.workerId, 'cloud-test-a-paper');

  // Verify LIVE did NOT auto-activate any trading orders without Live credentials/arming
  assert.equal(liveOrdersSubmitted.length, 0, 'LIVE mode must never auto-submit orders');

  // Verify ALL 6 enabled pairs were evaluated independently & registered in MarketDataService
  const byPair = status.pairDiagnosticsByMode?.PAPER || {};
  for (const sym of expectedPairs) {
    assert.ok(byPair[sym], `Expected independent evaluation diagnostic for ${sym}`);
    assert.equal(byPair[sym].symbol, sym);
    const feed = mds.getPairFeedStatus(sym, { nowMs: Date.now(), wsConnected: true });
    assert.equal(feed.feedStatus, 'ACTIVE', `MarketDataService should actively track ${sym}`);
  }
  assert.equal(byPair.ADAUSD, undefined, 'Disabled persisted pair ADAUSD must not be force-evaluated');
});

test('Headless Cloud Worker: atomic distributed owner lock allows exactly one winner even when two replicas share PID 1', () => {
  const dir = makeTempDir('delta-lock-pid1-');
  const mgrA = new WorkerOwnerLockManager(dir);
  const mgrB = new WorkerOwnerLockManager(dir);
  const t0 = Date.now();
  const sharedPid = 1; // Cloud Run / Docker containers both run Node as PID 1

  const resA = mgrA.tryAcquireOrRenew('PAPER', 'replica-a-paper', 30_000, t0, sharedPid);
  const resB = mgrB.tryAcquireOrRenew('PAPER', 'replica-b-paper', 30_000, t0 + 100, sharedPid);

  assert.equal(resA.acquired, true, 'First replica must acquire PAPER lock');
  assert.equal(resB.acquired, false, 'Second replica sharing PID 1 must be blocked');
  assert.equal(resB.owner?.workerId, 'replica-a-paper');
  assert.ok(String(resB.conflictReason || '').includes('replica-a-paper'));

  // LIVE lock is strictly isolated from PAPER lock
  const liveB = mgrB.tryAcquireOrRenew('LIVE', 'replica-b-live', 30_000, t0 + 100, sharedPid);
  assert.equal(liveB.acquired, true, 'LIVE lock must be isolated from PAPER lock');

  // Verify atomic O_EXCL acquire mutex rejects concurrent contention cleanly
  const mutexPath = path.join(dir, 'locks', 'worker-paper.acquire.lock');
  fs.writeFileSync(mutexPath, JSON.stringify({ pid: 9999, ts: Date.now() }), 'utf8');
  const blockedByMutex = mgrB.tryAcquireOrRenew('PAPER', 'replica-c-paper', 30_000, t0 + 200, sharedPid);
  assert.equal(blockedByMutex.acquired, false);
  fs.unlinkSync(mutexPath);

  // Stale lease takeover sets ownershipChanged=true, increments fenceToken monotonically, and requires reconciliation
  const takeover = mgrB.tryAcquireOrRenew('PAPER', 'replica-b-paper', 30_000, t0 + 40_000, sharedPid);
  assert.equal(takeover.acquired, true);
  assert.equal(takeover.ownershipChanged, true);
  assert.ok((takeover.fenceToken || 0) > (resA.fenceToken || 0), 'fenceToken must strictly increase on handover');
  assert.equal(takeover.owner?.reconciliationRequired, true);

  // Old worker presenting stale fence token is rejected
  const staleVerify = mgrA.verifyFenceToken('PAPER', 'replica-a-paper', resA.fenceToken || 0, t0 + 40_500, sharedPid);
  assert.equal(staleVerify.valid, false);
  const activeVerify = mgrB.verifyFenceToken('PAPER', 'replica-b-paper', takeover.fenceToken || 0, t0 + 40_500, sharedPid);
  assert.equal(activeVerify.valid, true);
});

test('Headless Cloud Worker: restart preserves monotonic fenceToken and prevents duplicate order execution across restarts', (t) => {
  const dir = makeTempDir('delta-restart-dedup-');
  const t0 = Date.now();

  // First boot acquires and cleanly disposes
  const regA = new EngineHeartbeatRegistry({ dataDir: dir, enableEventLoopMonitor: false });
  const beginA = regA.beginCycle('PAPER', 'boot-1-paper', t0);
  assert.equal(beginA.allowed, true);
  assert.ok((beginA.fenceToken || 0) >= 1);
  regA.dispose();

  // Second boot after restart gets strictly higher fenceToken
  const regB = new EngineHeartbeatRegistry({ dataDir: dir, enableEventLoopMonitor: false });
  t.after(() => regB.dispose());
  const beginB = regB.beginCycle('PAPER', 'boot-2-paper', t0 + 1_000);
  assert.equal(beginB.allowed, true);
  assert.ok(
    (beginB.fenceToken || 0) > (beginA.fenceToken || 0),
    `Expected fenceToken > ${beginA.fenceToken}, got ${beginB.fenceToken}`
  );

  // Duplicate order prevention persists across OrderSafetyEngine restart
  const deterministicSignalKey = 'PAPER::DOGEUSD::SMC_FVG_SWEEP::1760000000000::LONG';
  const safetyA = new OrderSafetyEngine(dir);
  const firstReg = safetyA.registerOrDeduplicateOrder({
    idempotencyKey: deterministicSignalKey,
    accountScope: 'PAPER',
    symbol: 'DOGEUSD',
    tradingMode: 'PAPER',
    strategyId: 'SMC_FVG_SWEEP',
    signalId: 'sig-doge-1',
    side: 'LONG',
    requestedContracts: 100,
    orderType: 'market',
    nowMs: t0,
  });
  assert.equal(firstReg.duplicate, false, 'First deterministic signal must register cleanly');

  // Simulate process restart by instantiating a fresh OrderSafetyEngine against the same DATA_DIR
  const safetyB = new OrderSafetyEngine(dir);
  const replayReg = safetyB.registerOrDeduplicateOrder({
    idempotencyKey: deterministicSignalKey,
    accountScope: 'PAPER',
    symbol: 'DOGEUSD',
    tradingMode: 'PAPER',
    strategyId: 'SMC_FVG_SWEEP',
    signalId: 'sig-doge-1',
    side: 'LONG',
    requestedContracts: 100,
    orderType: 'market',
    nowMs: t0 + 2_000,
  });
  assert.equal(replayReg.duplicate, true, 'Replayed deterministic signal after restart must be blocked as duplicate');
});

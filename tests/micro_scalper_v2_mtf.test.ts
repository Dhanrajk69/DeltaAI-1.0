import test from 'node:test';
import assert from 'node:assert/strict';
import type { OhlcCandle } from '../src/utils/aiMatrixEngine';
import {
  DEFAULT_MICRO_UPGRADE_FLAGS,
  MicroSignalCoordinator,
  analyzeMicro1hStructure,
  analyzeMicro4hMtf,
  buildMicroIdempotencyKey,
  clearMicro1hCache,
  clearMicro4hCache,
  clearMicro15mCache,
  detectMicro15mSetup,
  evaluateMicro5mEntryConfirmation,
  type MicroUpgradeFlags,
} from '../src/micro';
import { evaluateUnifiedGates } from '../src/utils/unifiedConfluence';

const ENABLED_SHADOW_FLAGS: MicroUpgradeFlags = {
  ...DEFAULT_MICRO_UPGRADE_FLAGS,
  microUpgradeEnabled: true,
  microShadowMode: true,
  microMTFEnabled: true,
  microPriceActionEnabled: true,
  microSQSEnabled: true,
  microAnalyticsEnabled: true,
  microOptimizationAdvisorEnabled: false,
};

function makeTrendCandles(opts: {
  count: number;
  stepSec: number;
  endSec: number;
  startPrice: number;
  slopePerBar: number;
  pullbackTail?: boolean;
  volumeBase?: number;
  highVolumeLast?: boolean;
}): OhlcCandle[] {
  const out: OhlcCandle[] = [];
  const startSec = opts.endSec - (opts.count - 1) * opts.stepSec;
  let price = opts.startPrice;
  const volBase = opts.volumeBase ?? 1200;

  for (let i = 0; i < opts.count; i += 1) {
    const time = startSec + i * opts.stepSec;
    // Generate crisp zig-zag swing waves (5 bars forward, 3 bars pullback) so fractal HH/HL or LH/LL + BOS register cleanly
    const cycle = i % 8;
    const isImpulse = cycle < 5;
    let delta = isImpulse ? opts.slopePerBar * 1.45 : -opts.slopePerBar * 0.75;

    if (opts.pullbackTail && i >= opts.count - 4 && i < opts.count - 1) {
      delta = -opts.slopePerBar * 0.85;
    } else if (opts.pullbackTail && i === opts.count - 1) {
      delta = opts.slopePerBar * 2.2;
    }

    const open = price;
    const close = Math.max(10, open + delta);
    const wick = Math.max(Math.abs(delta) * 0.35, open * 0.0006);
    const high = Math.max(open, close) + wick;
    const low = Math.min(open, close) - wick;
    const volume =
      opts.highVolumeLast && i === opts.count - 1
        ? volBase * 2.2
        : volBase * (0.9 + ((i % 5) * 0.06));
    out.push({
      time,
      open: +open.toFixed(2),
      high: +high.toFixed(2),
      low: +low.toFixed(2),
      close: +close.toFixed(2),
      volume: +volume.toFixed(2),
    });
    price = close;
  }
  return out;
}

function makeFlatChopCandles(count: number, stepSec: number, endSec: number, base = 90000): OhlcCandle[] {
  const out: OhlcCandle[] = [];
  const startSec = endSec - (count - 1) * stepSec;
  for (let i = 0; i < count; i += 1) {
    const dir = i % 2 === 0 ? 1 : -1;
    const open = base + dir * 2;
    const close = base - dir * 2;
    out.push({
      time: startSec + i * stepSec,
      open,
      high: base + 12,
      low: base - 12,
      close,
      volume: 800,
    });
  }
  return out;
}

test('MicroMTF 4H -> 1H -> 15M -> 5M aligns clean BULLISH & BEARISH trends on closed candles', () => {
  clearMicro4hCache();
  clearMicro1hCache();
  clearMicro15mCache();

  const baseSec = 1_735_000_000;
  const nowMs = (baseSec + 60) * 1000;

  const bull4h = makeTrendCandles({ count: 32, stepSec: 14_400, endSec: baseSec, startPrice: 82000, slopePerBar: 220 });
  const bull1h = makeTrendCandles({ count: 40, stepSec: 3_600, endSec: baseSec, startPrice: 86500, slopePerBar: 85 });
  const bull15m = makeTrendCandles({
    count: 45,
    stepSec: 900,
    endSec: baseSec,
    startPrice: 88200,
    slopePerBar: 32,
    pullbackTail: true,
    highVolumeLast: true,
  });
  const bull5m = makeTrendCandles({
    count: 45,
    stepSec: 300,
    endSec: baseSec,
    startPrice: 89000,
    slopePerBar: 12,
    pullbackTail: true,
    highVolumeLast: true,
  });

  const m4 = analyzeMicro4hMtf({ symbol: 'BTCUSD', candles4h: bull4h, nowMs, candlesAreClosed: true });
  const s1 = analyzeMicro1hStructure({ symbol: 'BTCUSD', candles1h: bull1h, nowMs, candlesAreClosed: true });
  const st15 = detectMicro15mSetup({ symbol: 'BTCUSD', candles15m: bull15m, nowMs, candlesAreClosed: true });
  const e5 = evaluateMicro5mEntryConfirmation({
    symbol: 'BTCUSD',
    candles5m: bull5m,
    mtf4h: m4,
    structure1h: s1,
    setup15m: st15,
    nowMs,
    spreadPct: 0.02,
    liquidityUsd: 500_000,
    candlesAreClosed: true,
  });

  assert.equal(m4.bias, 'BULLISH');
  assert.equal(m4.dataValid, true);
  assert.equal(s1.structure, 'BULLISH_STRUCTURE');
  assert.notEqual(st15.setup, 'FALSE_BREAKOUT');
  assert.equal(e5.conflictStatus !== 'MTF_CONFLICT', true);

  // Verify 4H cache hit on repeated call with identical closed bar key
  const m4Cached = analyzeMicro4hMtf({ symbol: 'BTCUSD', candles4h: bull4h, nowMs, candlesAreClosed: true });
  assert.equal(m4Cached.fromCache, true);

  // Bearish alignment check
  const bear4h = makeTrendCandles({ count: 32, stepSec: 14_400, endSec: baseSec, startPrice: 95000, slopePerBar: -220 });
  const bear1h = makeTrendCandles({ count: 40, stepSec: 3_600, endSec: baseSec, startPrice: 90500, slopePerBar: -85 });
  const m4Bear = analyzeMicro4hMtf({ symbol: 'BTCUSD', candles4h: bear4h, nowMs, candlesAreClosed: true });
  const s1Bear = analyzeMicro1hStructure({ symbol: 'BTCUSD', candles1h: bear1h, nowMs, candlesAreClosed: true });
  assert.equal(m4Bear.bias, 'BEARISH');
  assert.equal(s1Bear.structure, 'BEARISH_STRUCTURE');
});

test('Conflicting 4H vs 1H / 5M direction produces MTF_CONFLICT and rejects candidate', () => {
  const baseSec = 1_735_000_000;
  const nowMs = (baseSec + 60) * 1000;

  const bear4h = makeTrendCandles({ count: 32, stepSec: 14_400, endSec: baseSec, startPrice: 95000, slopePerBar: -240 });
  const bull1h = makeTrendCandles({ count: 40, stepSec: 3_600, endSec: baseSec, startPrice: 86500, slopePerBar: 95 });
  const bull15m = makeTrendCandles({
    count: 45,
    stepSec: 900,
    endSec: baseSec,
    startPrice: 88200,
    slopePerBar: 35,
    pullbackTail: true,
    highVolumeLast: true,
  });
  const bull5m = makeTrendCandles({
    count: 45,
    stepSec: 300,
    endSec: baseSec,
    startPrice: 89000,
    slopePerBar: 14,
    pullbackTail: true,
    highVolumeLast: true,
  });

  const m4 = analyzeMicro4hMtf({ symbol: 'BTCUSD', candles4h: bear4h, nowMs, candlesAreClosed: true });
  const s1 = analyzeMicro1hStructure({ symbol: 'BTCUSD', candles1h: bull1h, nowMs, candlesAreClosed: true });
  const st15 = detectMicro15mSetup({ symbol: 'BTCUSD', candles15m: bull15m, nowMs, candlesAreClosed: true });
  const e5 = evaluateMicro5mEntryConfirmation({
    symbol: 'BTCUSD',
    candles5m: bull5m,
    mtf4h: m4,
    structure1h: s1,
    setup15m: st15,
    nowMs,
    candlesAreClosed: true,
  });

  assert.equal(m4.bias, 'BEARISH');
  assert.equal(s1.structure, 'BULLISH_STRUCTURE');
  assert.equal(e5.conflictStatus === 'MTF_CONFLICT' || e5.conflictStatus === 'NO_TRADE', true);
  assert.equal(e5.confirmed, false);

  const coord = new MicroSignalCoordinator({ mode: 'PAPER' });
  const cand = coord.evaluateCandidate(
    {
      symbol: 'BTCUSD',
      candles4h: bear4h,
      candles1h: bull1h,
      candles15m: bull15m,
      candles5m: bull5m,
      nowMs,
      candlesAreClosed: true,
    },
    ENABLED_SHADOW_FLAGS
  );
  assert.equal(cand.state, 'REJECTED');
  assert.equal(cand.qualityScore.qualifiedForGate, false);
});

test('Missing, stale, incomplete candles & neutral chop never produce UNAVAILABLE false approval', () => {
  const baseSec = 1_735_000_000;
  const nowMs = (baseSec + 60) * 1000;

  const coord = new MicroSignalCoordinator({ mode: 'PAPER' });
  const missingRes = coord.evaluateCandidate(
    {
      symbol: 'BTCUSD',
      candles4h: [],
      candles1h: [],
      candles15m: [],
      candles5m: [],
      nowMs,
      candlesAreClosed: true,
    },
    ENABLED_SHADOW_FLAGS
  );

  assert.equal(missingRes.state, 'REJECTED');
  assert.equal(missingRes.qualityScore.overallScore, null);
  assert.equal(missingRes.qualityScore.tier, 'UNAVAILABLE');
  assert.equal(missingRes.qualityScore.dataValidity.valid, false);
  assert.deepEqual(missingRes.qualityScore.dataValidity.missingTimeframes, ['4H', '1H', '15M', '5M']);

  // Stale 5M candles (2 hours old) must mark dataValidity invalid
  const stale5m = makeTrendCandles({ count: 35, stepSec: 300, endSec: baseSec - 7200, startPrice: 88000, slopePerBar: 10 });
  const fresh4h = makeTrendCandles({ count: 32, stepSec: 14_400, endSec: baseSec, startPrice: 82000, slopePerBar: 180 });
  const fresh1h = makeTrendCandles({ count: 40, stepSec: 3_600, endSec: baseSec, startPrice: 86500, slopePerBar: 70 });
  const fresh15m = makeTrendCandles({ count: 40, stepSec: 900, endSec: baseSec, startPrice: 88200, slopePerBar: 25 });

  const staleRes = coord.evaluateCandidate(
    {
      symbol: 'ETHUSD',
      candles4h: fresh4h,
      candles1h: fresh1h,
      candles15m: fresh15m,
      candles5m: stale5m,
      nowMs,
      candlesAreClosed: true,
    },
    ENABLED_SHADOW_FLAGS
  );
  assert.equal(staleRes.qualityScore.dataValidity.valid, false);
  assert.equal(staleRes.qualityScore.dataValidity.staleTimeframes.includes('5M'), true);
  assert.equal(staleRes.state, 'REJECTED');

  // Neutral chop on 4H & 15M consolidation produces NEUTRAL / non-breakout chop setup
  const chop4h = makeFlatChopCandles(32, 14_400, baseSec);
  const chop15m = makeFlatChopCandles(40, 900, baseSec);
  const m4Chop = analyzeMicro4hMtf({ symbol: 'SOLUSD', candles4h: chop4h, nowMs, candlesAreClosed: true });
  const st15Chop = detectMicro15mSetup({ symbol: 'SOLUSD', candles15m: chop15m, nowMs, candlesAreClosed: true });
  assert.equal(m4Chop.bias, 'NEUTRAL');
  assert.equal(st15Chop.isBreakout || st15Chop.isBreakdown, false);
});

test('MicroSignalCoordinator handles duplicate signals, expiry, out-of-order candles, multi-symbol tracking & snapshot restore', () => {
  const baseSec = 1_735_000_000;
  const nowMs = (baseSec + 60) * 1000;

  const coord = new MicroSignalCoordinator({ mode: 'PAPER', candidateTtlMs: 300_000 });
  assert.equal(coord.canTransition('MONITORING', 'SETUP_DETECTED'), true);
  assert.equal(coord.canTransition('MONITORING', 'AUTHORIZED'), false);
  assert.equal(coord.canTransition('REJECTED', 'QUALIFIED'), false);

  const bull4h = makeTrendCandles({ count: 32, stepSec: 14_400, endSec: baseSec, startPrice: 82000, slopePerBar: 220 });
  const bull1h = makeTrendCandles({ count: 40, stepSec: 3_600, endSec: baseSec, startPrice: 86500, slopePerBar: 85 });
  const bull15m = makeTrendCandles({ count: 45, stepSec: 900, endSec: baseSec, startPrice: 88200, slopePerBar: 32, pullbackTail: true, highVolumeLast: true });
  const bull5m = makeTrendCandles({ count: 45, stepSec: 300, endSec: baseSec, startPrice: 89000, slopePerBar: 12, pullbackTail: true, highVolumeLast: true });

  // Simultaneous multi-symbol support
  const btc = coord.evaluateCandidate(
    { symbol: 'BTCUSD', candles4h: bull4h, candles1h: bull1h, candles15m: bull15m, candles5m: bull5m, nowMs, candlesAreClosed: true },
    ENABLED_SHADOW_FLAGS
  );
  const eth = coord.evaluateCandidate(
    { symbol: 'ETHUSD', candles4h: bull4h, candles1h: bull1h, candles15m: bull15m, candles5m: bull5m, nowMs, candlesAreClosed: true },
    ENABLED_SHADOW_FLAGS
  );
  assert.equal(coord.getAllCandidates().length, 2);
  assert.equal(btc.shadowOnly, true);
  assert.equal(eth.shadowOnly, true);

  // Idempotency key deterministic format
  const expectedKey = buildMicroIdempotencyKey({
    symbol: 'BTCUSD',
    direction: btc.direction,
    setupId: btc.indicatorEvidence.setup15m.setupId,
    confirmCandleSec: btc.candleTimestamps.tf5m,
  });
  assert.equal(btc.idempotencyKey, expectedKey);

  // Out-of-order older 5m candle rejection
  const older5m = bull5m.slice(0, -3);
  const ooo = coord.evaluateCandidate(
    { symbol: 'BTCUSD', candles4h: bull4h, candles1h: bull1h, candles15m: bull15m, candles5m: older5m, nowMs: nowMs + 1000, candlesAreClosed: true },
    ENABLED_SHADOW_FLAGS
  );
  assert.equal(ooo.state, 'REJECTED');
  assert.equal(ooo.rejectionReasons.some((r) => r.includes('Out-of-order')), true);

  // Snapshot export & restore
  const snap = coord.exportSnapshot();
  const coordRestored = new MicroSignalCoordinator({ mode: 'PAPER', candidateTtlMs: 300_000 });
  coordRestored.restoreSnapshot(snap, nowMs + 10_000);
  assert.equal(coordRestored.getAllCandidates().length, 2);

  // Cross-mode restore refused (PAPER snapshot cannot pollute LIVE)
  const coordLive = new MicroSignalCoordinator({ mode: 'LIVE', candidateTtlMs: 300_000 });
  coordLive.restoreSnapshot(snap, nowMs + 10_000);
  assert.equal(coordLive.getAllCandidates().length, 0);

  // Expiry pruning after TTL passes
  coordRestored.pruneExpired(nowMs + 400_000);
  const expiredEth = coordRestored.getCandidate('ETHUSD');
  assert.equal(expiredEth?.state === 'EXPIRED' || expiredEth?.state === 'REJECTED', true);
});

test('Other Sniper strategies ($25 Snapback, $50 Swing, SMC FVG Sweep) remain completely unaffected', () => {
  const baseSec = 1_735_000_000;
  const c5 = makeTrendCandles({ count: 40, stepSec: 300, endSec: baseSec, startPrice: 90000, slopePerBar: 10 });
  const c15 = makeTrendCandles({ count: 40, stepSec: 900, endSec: baseSec, startPrice: 89500, slopePerBar: 25 });
  const c1h = makeTrendCandles({ count: 40, stepSec: 3_600, endSec: baseSec, startPrice: 88000, slopePerBar: 60 });

  for (const mode of ['CAMARILLA_SNAPBACK_25', 'UNIFIED_MTF_PULLBACK', 'SMC_FVG_SWEEP'] as const) {
    const res = evaluateUnifiedGates(mode, {
      symbol: 'BTCUSD',
      strategyMode: mode,
      candles5m: c5,
      candles15m: c15,
      candles1h: c1h,
      adx14: 26,
      markPrice: c5[c5.length - 1].close,
      side: 'LONG',
      entryPrice: c5[c5.length - 1].close,
      stopLossPrice: c5[c5.length - 1].close * 0.992,
      walletBalance: 1000,
      contracts: 10,
      lotSize: 0.01,
      leverage: 10,
      dailyRiskCap: {
        effectiveMaxRiskPct: 0.5,
        isRecoveryRiskLocked: false,
        isDailyLossBreakerTripped: false,
        dailyLossPct: 0,
      },
      isAuthReady: true,
      isFeedHealthy: true,
    });
    assert.equal(res.strategyId, mode);
    assert.equal(Array.isArray(res.gates), true);
    assert.equal(res.gates.length > 0, true);
  }
});

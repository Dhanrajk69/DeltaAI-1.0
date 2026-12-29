import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeAndSortCandlesAsc,
  computeSafe15mMaSlopeFromCandles,
  evaluateUnifiedEmaSlopeReadout,
  evaluateUnifiedSignalFreshness,
  formatUnifiedRiskCapLabels,
  evaluateUnifiedGates,
  resolveUnifiedMicroGate01Direction,
  type UnifiedGatesInput,
} from '../src/utils/unifiedConfluence';
import { buildLiveSetupState } from '../src/utils/liveSetupState';

test('normalizeAndSortCandlesAsc deduplicates, drops bad rows, and sorts oldest -> newest', () => {
  const raw = [
    { time: 3000, open: 100, high: 102, low: 99, close: 101 },
    { time: 1000, open: 105, high: 106, low: 103, close: 104 },
    { time: 2000, open: 104, high: 105, low: 101, close: 102 },
    { time: 2000, open: 104, high: 105, low: 101, close: 103 }, // duplicate newer wins
    { time: 4000, open: 0, high: 0, low: 0, close: 0 }, // invalid
  ];
  const sorted = normalizeAndSortCandlesAsc(raw);
  assert.equal(sorted.length, 3);
  assert.deepEqual(
    sorted.map((c) => c.time),
    [1000, 2000, 3000]
  );
  assert.equal(sorted[1].close, 103);
});

test('computeSafe15mMaSlopeFromCandles produces negative slope on descending bars even when input is reversed', () => {
  const baseTime = 1_700_000_000_000;
  const asc = Array.from({ length: 30 }, (_, i) => {
    const close = 100000 - i * 150;
    return { time: baseTime + i * 900_000, open: close + 20, high: close + 40, low: close - 40, close };
  });
  const reversed = [...asc].reverse();
  const rAsc = computeSafe15mMaSlopeFromCandles(asc, 20);
  const rRev = computeSafe15mMaSlopeFromCandles(reversed, 20);
  assert.equal(rAsc.valid, true);
  assert.equal(rAsc.direction, 'DOWN');
  assert.ok(rAsc.slopePct < 0);
  assert.equal(rRev.slopePct, rAsc.slopePct);
  assert.equal(rRev.direction, rAsc.direction);
  assert.ok(rAsc.ema9 < rAsc.ema21);
});

test('computeSafe15mMaSlopeFromCandles clamps phantom single-bar outlier spikes (+7.13% guard)', () => {
  const baseTime = 1_700_000_000_000;
  const bars = Array.from({ length: 25 }, (_, i) => {
    const close = i === 24 ? 190000 : 100000; // corrupted spike on tail bar
    return { time: baseTime + i * 900_000, open: 100000, high: close, low: 99900, close };
  });
  const res = computeSafe15mMaSlopeFromCandles(bars, 20, 2.5);
  assert.equal(res.isOutlierClamped, true);
  assert.equal(res.slopePct, 2.5);
  assert.equal(res.slopeFormatted, '+2.50%');
});

test('evaluateUnifiedEmaSlopeReadout flags DIVERGENT when EMA9 < EMA21 conflicts with positive 15m slope', () => {
  const readout = evaluateUnifiedEmaSlopeReadout({
    maSlopeData: { slopePct: 0.42, direction: 'UP' },
    ema9: 84200,
    ema21: 84550,
  });
  assert.equal(readout.emaRelation, 'BEAR');
  assert.equal(readout.direction, 'UP');
  assert.equal(readout.isDivergent, true);
  assert.equal(readout.statusBadge, 'DIVERGENT');
  assert.equal(readout.toneClass, 'WARN');
  assert.match(readout.emaRelationLabel, /EMA9 < EMA21/);
  assert.match(readout.emaRelationLabel, /Divergent/);
});

test('evaluateUnifiedSignalFreshness detects OVERDUE from validity state or stale refresh window', () => {
  const now = 1_700_000_600_000;
  const overdueByState = evaluateUnifiedSignalFreshness({
    signalValidity: { status: 'OVERDUE', reason: 'Signal expired' },
    nowMs: now,
  });
  assert.equal(overdueByState.isOverdue, true);
  assert.equal(overdueByState.badgeText, 'OVERDUE · STALE');

  const overdueByAge = evaluateUnifiedSignalFreshness({
    lastSignalTimestamp: now - 7 * 60 * 1000,
    nowMs: now,
    maxFreshAgeMs: 5 * 60 * 1000,
  });
  assert.equal(overdueByAge.isOverdue, true);

  const fresh = evaluateUnifiedSignalFreshness({
    signalValidity: { status: 'FRESH' },
    lastSignalTimestamp: now - 30 * 1000,
    nowMs: now,
  });
  assert.equal(fresh.isOverdue, false);
  assert.equal(fresh.status, 'FRESH');
});

test('formatUnifiedRiskCapLabels stays consistent for 0.5% recovery, 1.0%, and 1.5% configured risk', () => {
  const normalOne = formatUnifiedRiskCapLabels(
    { effectiveMaxRiskPct: 1.0, isRecoveryRiskLocked: false },
    1.0
  );
  assert.equal(normalOne.activePctText, '1.0%');
  assert.equal(normalOne.shortBadge, '1.0% Cap');

  const configuredOneHalf = formatUnifiedRiskCapLabels(
    { effectiveMaxRiskPct: 1.0, isRecoveryRiskLocked: false },
    1.5
  );
  assert.equal(configuredOneHalf.activePctText, '1.0%');
  assert.equal(configuredOneHalf.shortBadge, '1.0% Cap (cfg 1.5%)');
  assert.equal(configuredOneHalf.isCappedBelowConfigured, true);

  const recovery = formatUnifiedRiskCapLabels(
    { effectiveMaxRiskPct: 0.5, isRecoveryRiskLocked: true },
    1.0
  );
  assert.equal(recovery.activePctText, '0.5%');
  assert.equal(recovery.shortBadge, '0.5% REC');
  assert.equal(recovery.titlePrefix, '0.5% Recovery Risk Cap');
});

function buildTrendBars(count: number, stepSec: number, startPrice: number, deltaPerBar: number) {
  const baseSec = 1_700_000_000;
  return Array.from({ length: count }, (_, i) => {
    const close = +(startPrice + i * deltaPerBar).toFixed(2);
    const open = +(close - deltaPerBar * 0.6).toFixed(2);
    const high = +(Math.max(open, close) + Math.abs(deltaPerBar) * 0.4 + 8).toFixed(2);
    const low = +(Math.min(open, close) - Math.abs(deltaPerBar) * 0.4 - 8).toFixed(2);
    return {
      time: baseSec + i * stepSec,
      open,
      high,
      low,
      close,
      volume: i === count - 2 ? 2400 : 1000,
    };
  });
}

const baseRiskCap = {
  effectiveMaxRiskPct: 1.0,
  isRecoveryRiskLocked: false,
  isDailyLossBreakerTripped: false,
  dailyLossPct: 0,
};

test('evaluateUnifiedGates returns unified strategy badges & gate counts for all 4 strategies', () => {
  const c5 = buildTrendBars(40, 300, 84000, 18);
  const c15 = buildTrendBars(36, 900, 83600, 35);
  const c1h = buildTrendBars(32, 3600, 82500, 90);

  const snapshot: UnifiedGatesInput = {
    symbol: 'BTCUSD',
    candles5m: c5,
    candles15m: c15,
    candles1h: c1h,
    cpr5mWidthPct: 0.12,
    side: 'LONG',
    entryPrice: 84700,
    stopLossPrice: 84400,
    walletBalance: 500,
    contracts: 5,
    leverage: 10,
    dailyRiskCap: baseRiskCap,
    configuredMaxRiskPct: 1.0,
    isAuthReady: true,
    isFeedHealthy: true,
  };

  const micro = evaluateUnifiedGates('EMA_9_21_MOMENTUM_5M', snapshot);
  assert.equal(micro.strategyBadge, '$15 MICRO');
  assert.equal(micro.totalCount, 3);
  assert.equal(micro.gates[1].passed, true);
  assert.equal(micro.gates[2].passed, true);

  const snap = evaluateUnifiedGates('CAMARILLA_SNAPBACK_25', {
    ...snapshot,
    camarilla: { l3: 84710, l4: 84500, pdl: 84400, h3: 85400, h4: 85600, pdh: 85800 },
  });
  assert.equal(snap.strategyBadge, '$25 SNAP');
  assert.equal(snap.totalCount, 7);

  const swing = evaluateUnifiedGates('UNIFIED_MTF_PULLBACK', snapshot);
  assert.equal(swing.strategyBadge, '$50 SWING');
  assert.equal(swing.totalCount, 4);
  assert.equal(swing.gates[0].passed, true);
  assert.equal(swing.gates[1].passed, true);
  assert.equal(swing.gates[3].passed, true);

  const smc = evaluateUnifiedGates('SMC_FVG_SWEEP', snapshot);
  assert.equal(smc.strategyBadge, 'SMC FVG');
  assert.equal(smc.totalCount, 4);
  assert.equal(smc.gates[3].passed, true);
});

test('evaluateUnifiedGates enforces identical Max 35% Margin Cap across contracts & lotSize inputs', () => {
  const c5 = buildTrendBars(40, 300, 84000, 18);
  const c15 = buildTrendBars(36, 900, 83600, 35);
  const c1h = buildTrendBars(32, 3600, 82500, 90);

  // 25 BTCUSD contracts = 0.025 BTC * $85000 / 10x = $212.50 margin > 35% of $500 ($175)
  const byContracts = evaluateUnifiedGates('$15 MICRO', {
    symbol: 'BTCUSD',
    candles5m: c5,
    candles15m: c15,
    candles1h: c1h,
    cpr5mWidthPct: 0.14,
    side: 'LONG',
    entryPrice: 85000,
    stopLossPrice: 84700,
    walletBalance: 500,
    contracts: 25,
    leverage: 10,
    dailyRiskCap: baseRiskCap,
    isAuthReady: true,
    isFeedHealthy: true,
  });

  const byLotSize = evaluateUnifiedGates('$15 MICRO', {
    symbol: 'BTCUSD',
    candles5m: c5,
    candles15m: c15,
    candles1h: c1h,
    cpr5mWidthPct: 0.14,
    side: 'LONG',
    entryPrice: 85000,
    stopLossPrice: 84700,
    walletBalance: 500,
    contracts: 0,
    lotSize: 0.025,
    leverage: 10,
    dailyRiskCap: baseRiskCap,
    isAuthReady: true,
    isFeedHealthy: true,
  });

  assert.equal(byContracts.gates[2].status, 'BLOCKED');
  assert.equal(byLotSize.gates[2].status, 'BLOCKED');
  assert.equal(byContracts.gates[2].readout, byLotSize.gates[2].readout);
  assert.match(byContracts.gates[2].readout, /> 35%/);
});

function buildCrossBars(
  direction: 'LONG' | 'SHORT',
  barsSinceCross: number
) {
  const baseSec = 1_700_000_000;
  // Build 28 bars trending gently opposite so EMA9 sits just below EMA21 (LONG) or above (SHORT)
  const preCount = 28;
  const stepPre = direction === 'LONG' ? -6 : 6;
  const bars: any[] = [];
  let px = 85000;
  for (let i = 0; i < preCount; i++) {
    px += stepPre;
    bars.push({
      time: baseSec + i * 300,
      open: px - stepPre * 0.5,
      high: px + 18,
      low: px - 18,
      close: px,
      volume: 1000,
    });
  }
  // Cross impulse bar cleanly flips EMA9 across EMA21 on this exact closed bar
  const crossImpulse = direction === 'LONG' ? 520 : -520;
  px += crossImpulse;
  bars.push({
    time: baseSec + bars.length * 300,
    open: px - crossImpulse * 0.8,
    high: px + 25,
    low: px - 25,
    close: px,
    volume: 1800,
  });

  // Add `barsSinceCross` extra closed continuation bars with low volume (< 1.2x) so Trend BOS doesn't fire
  const followStep = direction === 'LONG' ? 8 : -8;
  for (let j = 0; j < barsSinceCross; j++) {
    px += followStep;
    bars.push({
      time: baseSec + bars.length * 300,
      open: px - followStep * 0.5,
      high: px + 10,
      low: px - 10,
      close: px,
      volume: 900,
    });
  }

  // Add forming unclosed bar at tail
  bars.push({
    time: baseSec + bars.length * 300,
    open: px,
    high: px + 5,
    low: px - 5,
    close: px,
    volume: 400,
  });
  return bars;
}

test('evaluateUnifiedGates $15 MICRO Gate 01 distinguishes Fresh Cross vs 3-bar Cross Window with RSI 30-70', () => {
  const mkInput = (candles5m: any[], side: 'LONG' | 'SHORT', rsiOverride?: number): UnifiedGatesInput => ({
    symbol: 'BTCUSD',
    candles5m,
    cpr5mWidthPct: 0.14,
    rsi14: rsiOverride,
    side,
    entryPrice: 85000,
    stopLossPrice: side === 'LONG' ? 84700 : 85300,
    walletBalance: 500,
    contracts: 5,
    leverage: 10,
    dailyRiskCap: baseRiskCap,
    isAuthReady: true,
    isFeedHealthy: true,
  });

  // 0 bars ago -> Fresh Cross
  const freshLong = evaluateUnifiedGates('$15 MICRO', mkInput(buildCrossBars('LONG', 0), 'LONG', 55));
  assert.equal(freshLong.gates[0].passed, true);
  assert.equal(freshLong.gates[0].status, 'PASSED');
  assert.equal(freshLong.gates[0].readout, 'Cross Confirmed');

  // 1 bar ago + healthy RSI (54) -> Crossed (1 bar ago)
  const lag1Long = evaluateUnifiedGates('$15 MICRO', mkInput(buildCrossBars('LONG', 1), 'LONG', 54));
  assert.equal(lag1Long.gates[0].passed, true);
  assert.equal(lag1Long.gates[0].status, 'PASSED');
  assert.equal(lag1Long.gates[0].readout, 'Crossed (1 bar ago)');

  // 2 bars ago (SHORT) + healthy RSI (42) -> Crossed (2 bars ago)
  const lag2Short = evaluateUnifiedGates('$15 MICRO', mkInput(buildCrossBars('SHORT', 2), 'SHORT', 42));
  assert.equal(lag2Short.gates[0].passed, true);
  assert.equal(lag2Short.gates[0].status, 'PASSED');
  assert.equal(lag2Short.gates[0].readout, 'Crossed (2 bars ago)');

  // 2 bars ago + RSI 74 (<= 78 anti-chase cap) -> PASSES
  const rsi74Long = evaluateUnifiedGates('$15 MICRO', mkInput(buildCrossBars('LONG', 2), 'LONG', 74));
  assert.equal(rsi74Long.gates[0].passed, true);
  assert.equal(rsi74Long.gates[0].status, 'PASSED');
  assert.equal(rsi74Long.gates[0].readout, 'Crossed (2 bars ago)');

  // 2 bars ago + RSI > 78 -> blocked by anti-chase cap
  const overboughtLong = evaluateUnifiedGates('$15 MICRO', mkInput(buildCrossBars('LONG', 2), 'LONG', 81));
  assert.equal(overboughtLong.gates[0].passed, false);
  assert.equal(overboughtLong.gates[0].status, 'WAITING');
  assert.match(overboughtLong.gates[0].readout, /RSI 81 Anti-Chase Cap/);

  // 2 bars ago (SHORT) + RSI < 22 -> blocked by anti-chase cap
  const oversoldShort = evaluateUnifiedGates('$15 MICRO', mkInput(buildCrossBars('SHORT', 2), 'SHORT', 19));
  assert.equal(oversoldShort.gates[0].passed, false);
  assert.equal(oversoldShort.gates[0].status, 'WAITING');
  assert.match(oversoldShort.gates[0].readout, /RSI 19 Anti-Chase Cap/);

  // 3 bars ago without pullback near EMA 9/21 or Trend BOS -> stays Waiting 5M Cross
  const expiredLong = evaluateUnifiedGates('$15 MICRO', mkInput(buildCrossBars('LONG', 3), 'LONG', 55));
  assert.equal(expiredLong.gates[0].passed, false);
  assert.equal(expiredLong.gates[0].status, 'WAITING');
  assert.equal(expiredLong.gates[0].readout, 'Waiting 5M Cross');
});

test('$15 MICRO Gate 01 passes EMA 9/21 pullback continuation and Gate 02 enforces 0.40% 5M CPR ceiling', async () => {
  const { resolveCprRouteTier } = await import('../src/utils/liveSetupState');
  const { evaluateAutoRegimeStateMachine } = await import('../src/utils/regimeGates');

  // Build aligned LONG trend established > 3 bars ago, then pullback touching EMA9/EMA21 and closing bullish back above EMA9
  const baseSec = 1_700_000_000;
  const pbBars: any[] = [];
  let px = 85000;
  for (let i = 0; i < 24; i++) {
    px -= 15;
    pbBars.push({ time: baseSec + i * 300, open: px + 6, high: px + 14, low: px - 14, close: px, volume: 1000 });
  }
  // Bull cross impulse
  px += 380;
  pbBars.push({ time: baseSec + pbBars.length * 300, open: px - 300, high: px + 15, low: px - 15, close: px, volume: 1500 });
  // 5 steady bars (so cross is 5+ bars ago) keeping EMA9 > EMA21
  for (let i = 0; i < 5; i++) {
    px += 6;
    pbBars.push({ time: baseSec + pbBars.length * 300, open: px - 3, high: px + 12, low: px - 12, close: px, volume: 900 });
  }
  // Pullback bar dips down near EMA9/EMA21 and closes bullish back above EMA9
  const pullbackLow = px - 220;
  const pullbackClose = px + 10;
  pbBars.push({
    time: baseSec + pbBars.length * 300,
    open: px - 15,
    high: pullbackClose + 12,
    low: pullbackLow,
    close: pullbackClose,
    volume: 950,
  });
  // Forming tail bar
  pbBars.push({
    time: baseSec + pbBars.length * 300,
    open: pullbackClose,
    high: pullbackClose + 5,
    low: pullbackClose - 5,
    close: pullbackClose,
    volume: 400,
  });

  // Gate 01 passes via pullback continuation AND Gate 02 passes at 0.35% (< 0.40%)
  const pass35 = evaluateUnifiedGates('$15 MICRO', {
    symbol: 'BTCUSD',
    candles5m: pbBars,
    cpr5mWidthPct: 0.35,
    rsi14: 66,
    side: 'LONG',
    entryPrice: 85000,
    stopLossPrice: 84700,
    walletBalance: 500,
    contracts: 5,
    leverage: 10,
    dailyRiskCap: baseRiskCap,
    isAuthReady: true,
    isFeedHealthy: true,
  });
  assert.equal(pass35.gates[0].passed, true);
  assert.equal(pass35.gates[0].readout, 'Pullback Cont OK');
  assert.equal(pass35.gates[1].passed, true);
  assert.match(pass35.gates[1].readout, /<0\.40% OK/);
  assert.match(pass35.gates[2].label, /0\.25%–0\.45%/);

  // Pullback continuation blocked if RSI > 78
  const blockedRsi = evaluateUnifiedGates('$15 MICRO', {
    symbol: 'BTCUSD',
    candles5m: pbBars,
    cpr5mWidthPct: 0.35,
    rsi14: 79,
    side: 'LONG',
    entryPrice: 85000,
    stopLossPrice: 84700,
    walletBalance: 500,
    contracts: 5,
    leverage: 10,
    dailyRiskCap: baseRiskCap,
    isAuthReady: true,
    isFeedHealthy: true,
  });
  assert.equal(blockedRsi.gates[0].passed, false);
  assert.match(blockedRsi.gates[0].readout, /RSI 79 Anti-Chase Cap/);

  // Gate 02 blocks at 0.40% (>= 0.40%)
  const block40 = evaluateUnifiedGates('$15 MICRO', {
    symbol: 'BTCUSD',
    candles5m: pbBars,
    cpr5mWidthPct: 0.40,
    rsi14: 60,
    side: 'LONG',
    entryPrice: 85000,
    stopLossPrice: 84700,
    walletBalance: 500,
    contracts: 5,
    leverage: 10,
    dailyRiskCap: baseRiskCap,
    isAuthReady: true,
    isFeedHealthy: true,
  });
  assert.equal(block40.gates[1].passed, false);
  assert.equal(block40.gates[1].status, 'BLOCKED');
  assert.match(block40.gates[1].readout, />=0\.40%/);

  // AUTO REGIME & resolveCprRouteTier route >= 0.40% CPR moves to $50 SWING automatically
  const routeUnder = resolveCprRouteTier(0.35, { adx14: 22, is15mMtfAligned: false });
  assert.equal(routeUnder.recommendedStrategyMode, 'EMA_9_21_MOMENTUM_5M');

  const routeOver = resolveCprRouteTier(0.42, { adx14: 22, is15mMtfAligned: false });
  assert.equal(routeOver.recommendedStrategyMode, 'UNIFIED_MTF_PULLBACK');

  const autoRegimeOver = evaluateAutoRegimeStateMachine({
    autoRegimeEnabled: true,
    manualSelectedStrategy: 'EMA_9_21_MOMENTUM_5M',
    closedCandleAdx: 22,
    closedCandleTs: 1_700_005_000,
    isCandleClosed: true,
    cpr5mWidthPct: 0.42,
  });
  assert.equal(autoRegimeOver.selectedStrategy, 'UNIFIED_MTF_PULLBACK');
});

test('resolveUnifiedMicroGate01Direction and buildLiveSetupState propagate Trend BOS OK and 3-bar cross to allGatesPassed', () => {
  // Build Trend BOS OK scenario: EMA9 > EMA21 established 5 bars ago (outside 3-bar cross window),
  // mild pullback keeps RSI(14) <= 70, and last closed candle breaks swing high on >= 1.2x volume
  const baseSec = 1_700_000_000;
  const bosBars: any[] = [];
  let px = 85000;
  for (let i = 0; i < 24; i++) {
    px -= 18;
    bosBars.push({
      time: baseSec + i * 300,
      open: px + 8,
      high: px + 18,
      low: px - 18,
      close: px,
      volume: 1000,
    });
  }
  // Cross impulse bar flips EMA9 > EMA21
  px += 340;
  bosBars.push({
    time: baseSec + bosBars.length * 300,
    open: px - 280,
    high: px + 20,
    low: px - 20,
    close: px,
    volume: 1600,
  });
  // 6 mild pullback/consolidation bars keep EMA9 > EMA21 (cross > 3 bars ago) while keeping RSI <= 70
  const pullbackDeltas = [-12, -14, -10, -8, -6, -4];
  for (const d of pullbackDeltas) {
    px += d;
    bosBars.push({
      time: baseSec + bosBars.length * 300,
      open: px - d * 0.5,
      high: px + 12,
      low: px - 12,
      close: px,
      volume: 900,
    });
  }
  const swingHigh = Math.max(...bosBars.slice(-15).map((b: any) => Number(b.high)));
  const bosClose = swingHigh + 25;
  // Last closed candle breaks above swingHigh on >= 1.2x volume
  bosBars.push({
    time: baseSec + bosBars.length * 300,
    open: px,
    high: bosClose + 8,
    low: px - 5,
    close: bosClose,
    volume: 2400,
  });
  // Forming tail bar
  bosBars.push({
    time: baseSec + bosBars.length * 300,
    open: bosClose,
    high: bosClose + 5,
    low: bosClose - 5,
    close: bosClose,
    volume: 400,
  });

  const g1 = resolveUnifiedMicroGate01Direction(bosBars);
  assert.equal(g1.gate01Passed, true);
  assert.equal(g1.direction, 'LONG');
  assert.equal(g1.triggerLabel, 'Trend BOS OK');

  const gatesOut = evaluateUnifiedGates('EMA_9_21_MOMENTUM_5M', {
    symbol: 'BTCUSD',
    candles5m: bosBars,
    cpr5mWidthPct: 0.14,
    side: 'LONG',
    entryPrice: bosClose,
    stopLossPrice: bosClose * 0.9965,
    walletBalance: 500,
    contracts: 5,
    leverage: 10,
    dailyRiskCap: baseRiskCap,
    isAuthReady: true,
    isFeedHealthy: true,
  });
  assert.equal(gatesOut.passedCount, 3);
  assert.equal(gatesOut.allPassed, true);
  assert.equal(gatesOut.allGatesPassed, true);
  assert.equal(gatesOut.gates[0].readout, 'Trend BOS OK');

  const setupState = buildLiveSetupState({
    symbol: 'BTCUSD',
    side: 'NEUTRAL',
    markPrice: bosClose,
    candles5m: bosBars,
    walletEquityUsd: 500,
    strategyMode: 'EMA_9_21_MOMENTUM_5M',
    allGatesPassed: gatesOut.allGatesPassed,
  });
  assert.equal(setupState.direction, 'LONG');
  assert.equal(setupState.side, 'LONG');
});



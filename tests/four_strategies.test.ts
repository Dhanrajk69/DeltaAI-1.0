import assert from 'node:assert/strict';
import {
  evaluateStrictMicro15EmaCross,
  validateMicro15StopAndRisk,
  evaluateSwing50MtfBreakout,
  evaluateStrategyAdxGate,
} from '../src/utils/strategyContext';
import {
  evaluateCamarillaSnapback25,
  evaluateAutoRegimeRouter,
} from '../src/utils/aiMatrixEngine';
import {
  computeCompleted24hLevels,
  filterSignificantNonOverlappingFvgs,
  evaluateSmcFvgSweep,
  evaluatePendingSmcOrderLifecycle,
  type Candle,
  type FairValueGap,
  type PendingSmcLimitOrder,
} from '../src/utils/fvgDetector';

let passed = 0;
let failed = 0;

function runTest(name: string, fn: () => void) {
  try {
    fn();
    passed++;
    console.log(`  PASS  ${name}`);
  } catch (err: any) {
    failed++;
    console.error(`  FAIL  ${name}`);
    console.error(`        ${err?.message || err}`);
  }
}

function makeBar(
  time: number,
  open: number,
  high: number,
  low: number,
  close: number,
  volume = 100
): Candle {
  return { time, open, high, low, close, volume };
}

function makeTrendSeries(
  count: number,
  startPrice: number,
  stepPerBar: number,
  startTime = 1700000000,
  stepSec = 300,
  wickSize = 10,
  volume = 100
): Candle[] {
  const bars: Candle[] = [];
  let price = startPrice;
  for (let i = 0; i < count; i++) {
    const open = price;
    const close = price + stepPerBar;
    const high = Math.max(open, close) + wickSize;
    const low = Math.min(open, close) - wickSize;
    bars.push(makeBar(startTime + i * stepSec, open, high, low, close, volume));
    price = close;
  }
  return bars;
}

console.log('\n=== STRATEGY 1: $15 MICRO (5m EMA9/21 + CPR SCALP) ===');

runTest('1.1 Valid LONG: closed 5m EMA9>EMA21 bull alignment, holds above EMA21, supportive CPR, volume confirmed', () => {
  // Steady uptrend + healthy pullback to EMA9 + bullish continuation close (within anti-chase <= 0.85x ATR)
  const bars = makeTrendSeries(28, 70000, 12, 1700000000, 300, 15, 100);
  const p = bars[bars.length - 1].close;
  bars.push(makeBar(1700000000 + 28 * 300, p, p + 8, p - 26, p - 20, 95));
  bars.push(makeBar(1700000000 + 29 * 300, p - 20, p - 10, p - 32, p - 18, 95));
  bars.push(makeBar(1700000000 + 30 * 300, p - 18, p + 6, p - 22, p + 2, 145));

  const lastClose = bars[bars.length - 1].close;
  const res = evaluateStrictMicro15EmaCross(bars, {
    useLastClosedBar: false,
    allowAlignedContinuation: true,
    cprLevels: { bc: lastClose - 120, tc: lastClose - 40, pivot: lastClose - 80 },
    requireVolumeConfirmation: true,
    minVolumeRatio: 1.05,
  });

  assert.equal(res.longEntryValid, true, `Expected valid LONG, got: ${res.summaryReason}`);
  assert.equal(res.longHoldsAboveEma21, true);
  assert.equal(res.cprSupportLongOk, true);
  assert.equal(res.volumeOk, true);
  assert.equal(res.isExtendedCandle, false);
});

runTest('1.2 Valid SHORT: closed 5m EMA9<EMA21 bear alignment, holds below EMA21, supportive CPR, volume confirmed', () => {
  const bars = makeTrendSeries(28, 70000, -12, 1700000000, 300, 15, 100);
  const p = bars[bars.length - 1].close;
  bars.push(makeBar(1700000000 + 28 * 300, p, p + 26, p - 8, p + 20, 95));
  bars.push(makeBar(1700000000 + 29 * 300, p + 20, p + 32, p + 10, p + 18, 95));
  bars.push(makeBar(1700000000 + 30 * 300, p + 18, p + 22, p - 6, p - 2, 145));

  const lastClose = bars[bars.length - 1].close;
  const res = evaluateStrictMicro15EmaCross(bars, {
    useLastClosedBar: false,
    allowAlignedContinuation: true,
    cprLevels: { bc: lastClose + 40, tc: lastClose + 120, pivot: lastClose + 80 },
    requireVolumeConfirmation: true,
    minVolumeRatio: 1.05,
  });

  assert.equal(res.shortEntryValid, true, `Expected valid SHORT, got: ${res.summaryReason}`);
  assert.equal(res.shortHoldsBelowEma21, true);
  assert.equal(res.cprSupportShortOk, true);
  assert.equal(res.volumeOk, true);
  assert.equal(res.isExtendedCandle, false);
});

runTest('1.3 Invalid: Extended climax candle rejected (never chase extended candles)', () => {
  const bars = makeTrendSeries(30, 70000, 8, 1700000000, 300, 10, 100);
  const base = bars[bars.length - 1].close;
  // Massive climax candle (> 2.2x ATR range)
  bars.push(makeBar(1700000000 + 30 * 300, base, base + 420, base - 5, base + 400, 250));

  const res = evaluateStrictMicro15EmaCross(bars, {
    useLastClosedBar: false,
    allowAlignedContinuation: true,
    cpr5mWidthPct: 0.15,
  });

  assert.equal(res.isExtendedCandle, true);
  assert.equal(res.longEntryValid, false);
});

runTest('1.4 Invalid: Low volume rejected when volume confirmation is configured', () => {
  const bars = makeTrendSeries(30, 70000, 12, 1700000000, 300, 15, 200);
  const last = bars[bars.length - 1];
  // Thin-volume final candle (volume 60 vs 200 avg -> 0.30x < 1.05x)
  bars.push(makeBar(last.time + 300, last.close, last.close + 22, last.close - 12, last.close + 14, 60));

  const res = evaluateStrictMicro15EmaCross(bars, {
    useLastClosedBar: false,
    allowAlignedContinuation: true,
    cpr5mWidthPct: 0.15,
    requireVolumeConfirmation: true,
    minVolumeRatio: 1.05,
  });

  assert.equal(res.volumeOk, false);
  assert.equal(res.longEntryValid, false);
});

runTest('1.5 Risk validation: enforces 0.25%–0.45% SL range and rejects excess account risk', () => {
  const ok = validateMicro15StopAndRisk({
    entryPrice: 70000,
    side: 'LONG',
    structuralInvalidationPrice: 69750, // 0.357% stop
    accountEquityUsd: 1000,
    maxRiskPct: 1.0, // 1.0% = $10 budget
    contractSize: 0.001,
  });
  assert.equal(ok.valid, true, ok.rejectionReason || 'Expected valid micro risk');
  assert.ok(ok.slDistancePct >= 0.25 && ok.slDistancePct <= 0.45);

  const tooWideStruct = validateMicro15StopAndRisk({
    entryPrice: 70000,
    side: 'LONG',
    structuralInvalidationPrice: 69400, // 0.857% > 0.45% max
    accountEquityUsd: 1000,
    maxRiskPct: 1.0,
    contractSize: 0.001,
  });
  assert.equal(tooWideStruct.valid, false);

  const exceedsRiskBudget = validateMicro15StopAndRisk({
    entryPrice: 70000,
    side: 'LONG',
    structuralInvalidationPrice: 69750, // $250 SL -> $0.25/ct; minContracts=50 => $12.50 > $5 budget
    accountEquityUsd: 500,
    maxRiskPct: 1.0, // $5 budget
    contractSize: 0.001,
    minContracts: 50,
  });
  assert.equal(exceedsRiskBudget.valid, false);
});

runTest('1.6 Exit rule: simple EMA touch does NOT exit, confirmed opposite closed 5m EMA9/21 cross DOES exit', () => {
  const bars = makeTrendSeries(30, 70000, 15, 1700000000, 300, 8, 100);
  const last = bars[bars.length - 1];
  bars.push(makeBar(last.time + 300, last.close, last.close + 20, last.close - 140, last.close + 10, 100));

  const touchEval = evaluateStrictMicro15EmaCross(bars, { useLastClosedBar: false });
  assert.equal(touchEval.oppositeExitForLong, false, 'Simple EMA touch must NOT exit LONG');
  assert.equal(touchEval.simpleEmaTouchOnly, true);

  let t = bars[bars.length - 1].time;
  let px = bars[bars.length - 1].close;
  let sawOppositeCross = false;
  for (let i = 0; i < 12; i++) {
    t += 300;
    bars.push(makeBar(t, px, px + 5, px - 65, px - 60, 120));
    px -= 60;
    const ex = evaluateStrictMicro15EmaCross(bars, { useLastClosedBar: false });
    if (ex.oppositeExitForLong) {
      sawOppositeCross = true;
      break;
    }
  }
  assert.equal(sawOppositeCross, true, 'Confirmed opposite closed 5m EMA9/21 crossover must trigger LONG exit');
});

console.log('\n=== STRATEGY 2: $25 SNAPBACK (5m CAMARILLA L3/H3 MEAN REVERSION) ===');

runTest('2.1 Valid LONG: ADX < 18, RSI <= 34, L3 sweep + Pin Bar rejection + close back above L3 + net R:R valid', () => {
  const bars = makeTrendSeries(20, 70300, -40, 1700000000, 300, 10, 100);
  const last = bars[bars.length - 1]; // ~69500
  const l3 = 69500;
  // Bullish pin bar: sweeps below L3 (69380), closes back above L3 (69545)
  bars.push(makeBar(last.time + 300, 69510, 69555, 69380, 69545, 160));

  const candles1h = makeTrendSeries(26, 69600, 2, 1699900000, 3600, 30, 500);

  const res = evaluateCamarillaSnapback25({
    symbol: 'BTCUSD',
    markPrice: 69545,
    candles5m: bars,
    candles1h,
    adx14: 14.2,
    l3,
    l4: 69100,
    pdl: 69000,
    h3: 70500,
    h4: 70900,
    pdh: 71000,
    centralPivot: 70250,
    useLastClosedBar: false,
  });

  assert.equal(res.isValid, true, `Expected valid LONG snapback, got: ${res.statusLabel} (${res.rejectionReasons.join('; ')})`);
  assert.equal(res.direction, 'LONG');
  assert.equal(res.adxBelow18Passed, true);
  assert.equal(res.closeBackInsideZone, true);
  assert.equal(res.opposing1hTrendBlocked, false);
  assert.equal(res.rrAfterCostsPassed, true);
  assert.equal(res.autoPartialExits, false);
  assert.ok(res.rsi14_5m <= 34, `Expected RSI <= 34, got ${res.rsi14_5m}`);
});

runTest('2.2 Valid SHORT: ADX < 18, RSI >= 66, H3 sweep + Bearish Pin Bar + close back below H3 + net R:R valid', () => {
  const bars = makeTrendSeries(20, 69700, 40, 1700000000, 300, 10, 100);
  const last = bars[bars.length - 1]; // ~70500
  const h3 = 70500;
  bars.push(makeBar(last.time + 300, 70490, 70620, 70445, 70455, 160));

  const candles1h = makeTrendSeries(26, 70400, -2, 1699900000, 3600, 30, 500);

  const res = evaluateCamarillaSnapback25({
    symbol: 'BTCUSD',
    markPrice: 70455,
    candles5m: bars,
    candles1h,
    adx14: 15.0,
    l3: 69500,
    l4: 69100,
    pdl: 69000,
    h3,
    h4: 70900,
    pdh: 71000,
    centralPivot: 69750,
    useLastClosedBar: false,
  });

  assert.equal(res.isValid, true, `Expected valid SHORT snapback, got: ${res.statusLabel} (${res.rejectionReasons.join('; ')})`);
  assert.equal(res.direction, 'SHORT');
  assert.equal(res.autoPartialExits, false);
  assert.ok(res.rsi14_5m >= 66, `Expected RSI >= 66, got ${res.rsi14_5m}`);
});

runTest('2.3 Invalid: ADX >= 18 rejected & low ADX alone without rejection pattern rejected', () => {
  const bars = makeTrendSeries(20, 70300, -40, 1700000000, 300, 10, 100);
  const last = bars[bars.length - 1];
  bars.push(makeBar(last.time + 300, 69510, 69555, 69380, 69545, 160));

  const highAdx = evaluateCamarillaSnapback25({
    symbol: 'BTCUSD',
    markPrice: 69545,
    candles5m: bars,
    adx14: 22.5,
    l3: 69500,
    l4: 69100,
    pdl: 69000,
    h3: 70500,
    h4: 70900,
    pdh: 71000,
    centralPivot: 70250,
    useLastClosedBar: false,
  });
  assert.equal(highAdx.isValid, false);
  assert.equal(highAdx.adxBelow18Passed, false);

  const noRejBars = makeTrendSeries(21, 70300, -40, 1700000000, 300, 5, 100);
  const lowAdxNoRej = evaluateCamarillaSnapback25({
    symbol: 'BTCUSD',
    markPrice: noRejBars[noRejBars.length - 1].close,
    candles5m: noRejBars,
    adx14: 12.0,
    l3: 69500,
    l4: 69100,
    pdl: 69000,
    h3: 70500,
    h4: 70900,
    pdh: 71000,
    centralPivot: 70250,
    useLastClosedBar: false,
  });
  assert.equal(lowAdxNoRej.isValid, false);
  assert.equal(lowAdxNoRej.hasRejectionPattern, false);
});

runTest('2.4 Invalid: Strong opposing 1H trend blocks LONG snapback & poor net R:R after fees rejected', () => {
  const bars = makeTrendSeries(20, 70300, -40, 1700000000, 300, 10, 100);
  const last = bars[bars.length - 1];
  bars.push(makeBar(last.time + 300, 69510, 69555, 69380, 69545, 160));

  // Strong 1H downtrend blocks LONG snapback
  const strong1hDown = makeTrendSeries(30, 74000, -160, 1699800000, 3600, 20, 500);
  const opposedRes = evaluateCamarillaSnapback25({
    symbol: 'BTCUSD',
    markPrice: 69545,
    candles5m: bars,
    candles1h: strong1hDown,
    adx14: 14.0,
    l3: 69500,
    l4: 69100,
    pdl: 69000,
    h3: 70500,
    h4: 70900,
    pdh: 71000,
    centralPivot: 70250,
    useLastClosedBar: false,
  });
  assert.equal(opposedRes.opposing1hTrendBlocked, true);
  assert.equal(opposedRes.isValid, false);

  // Tiny reward (pivot right above entry) -> poor net R:R after fees/slippage rejected
  const badRr = evaluateCamarillaSnapback25({
    symbol: 'BTCUSD',
    markPrice: 69545,
    candles5m: bars,
    adx14: 14.0,
    l3: 69500,
    l4: 69100,
    pdl: 69000,
    h3: 70500,
    h4: 70900,
    pdh: 71000,
    centralPivot: 69590,
    useLastClosedBar: false,
    minNetRr: 1.5,
  });
  assert.equal(badRr.rrAfterCostsPassed, false);
  assert.equal(badRr.isValid, false);
});

console.log('\n=== STRATEGY 3: $50 SWING (15m/1H MTF TREND BREAKOUT) ===');

function make1hBullTrend(): Candle[] {
  const bars: Candle[] = [];
  let t = 1699800000;
  let px = 68000;
  for (let i = 0; i < 36; i++) {
    const delta = i % 5 === 3 ? -80 : 110;
    const open = px;
    const close = px + delta;
    bars.push(makeBar(t, open, Math.max(open, close) + 40, Math.min(open, close) - 40, close, 500));
    px = close;
    t += 3600;
  }
  return bars;
}

function make1hBearTrend(): Candle[] {
  const bars: Candle[] = [];
  let t = 1699800000;
  let px = 72000;
  for (let i = 0; i < 36; i++) {
    const delta = i % 5 === 3 ? 80 : -110;
    const open = px;
    const close = px + delta;
    bars.push(makeBar(t, open, Math.max(open, close) + 40, Math.min(open, close) - 40, close, 500));
    px = close;
    t += 3600;
  }
  return bars;
}

runTest('3.1 Valid LONG BREAKOUT with structural ATR SL (> 0.45% allowed — NEVER Micro fixed stop) and milestones', () => {
  const c1h = make1hBullTrend();
  const c15m: Candle[] = [];
  let t = 1700000000;
  // Base consolidation around 70000..70300 so EMA21 sits near 70200 (non-overstretched breakout)
  for (let i = 0; i < 24; i++) {
    const base = 70000 + (i % 4) * 45;
    c15m.push(makeBar(t, base, base + 140, base - 130, base + 30, 200));
    t += 900;
  }
  // Clear pivot swing high at index 24 (high=70520) followed by 2 lower highs & swing low at 70000
  c15m.push(makeBar(t, 70260, 70520, 70180, 70300, 200)); t += 900;
  c15m.push(makeBar(t, 70300, 70400, 69960, 70220, 200)); t += 900;
  c15m.push(makeBar(t, 70220, 70440, 70160, 70400, 210)); t += 900;
  // Breakout candle closing cleanly above pivot high 70520
  c15m.push(makeBar(t, 70400, 70660, 70360, 70620, 340));

  const res = evaluateSwing50MtfBreakout({
    symbol: 'BTCUSD',
    candles15m: c15m,
    candles1h: c1h,
    adx15mOverride: 26.5,
    useLastClosedBar: false,
  });

  assert.equal(res.isValid, true, `Expected valid $50 Swing LONG BREAKOUT, got: ${res.summary}`);
  assert.equal(res.direction, 'LONG');
  assert.equal(res.setupType, 'BREAKOUT');
  assert.equal(res.usesMicroFixedPctStop, false);
  assert.equal(res.autoPartialExits, false);
  assert.ok(res.slDistancePct > 0.45, `Expected Swing SL > 0.45% (structural ATR), got ${res.slDistancePct}%`);
  assert.ok(res.tp1Structure > res.entryPrice && res.tp2Liquidity > res.tp1Structure && res.tp3ExtendedRunner > res.tp2Liquidity);
});

runTest('3.2 Valid LONG BOS_RETEST and PULLBACK_CONTINUATION setup types detected', () => {
  const c1h = make1hBullTrend();
  const retest15m: Candle[] = [];
  let t = 1700000000;
  for (let i = 0; i < 24; i++) {
    const base = 69000 + i * 55;
    retest15m.push(makeBar(t, base, base + 110, base - 95, base + 55, 200));
    t += 900;
  }
  retest15m.push(makeBar(t, 70300, 70500, 70160, 70280, 200)); t += 900;
  retest15m.push(makeBar(t, 70280, 70400, 70100, 70220, 200)); t += 900;
  retest15m.push(makeBar(t, 70220, 70420, 70140, 70380, 200)); t += 900;
  retest15m.push(makeBar(t, 70380, 70760, 70350, 70720, 300)); t += 900;
  retest15m.push(makeBar(t, 70640, 70710, 70510, 70680, 260));

  const resRetest = evaluateSwing50MtfBreakout({
    symbol: 'BTCUSD',
    candles15m: retest15m,
    candles1h: c1h,
    adx15mOverride: 24.0,
    useLastClosedBar: false,
  });
  assert.equal(resRetest.isValid, true, `Expected valid BOS_RETEST, got: ${resRetest.summary}`);
  assert.equal(resRetest.setupType, 'BOS_RETEST');

  const pb15m: Candle[] = [];
  t = 1700000000;
  for (let i = 0; i < 26; i++) {
    const base = 68800 + i * 70;
    pb15m.push(makeBar(t, base, base + 120, base - 90, base + 70, 200));
    t += 900;
  }
  pb15m.push(makeBar(t, 70620, 70980, 70580, 70880, 250)); t += 900;
  pb15m.push(makeBar(t, 70880, 70900, 70540, 70600, 190)); t += 900;
  pb15m.push(makeBar(t, 70560, 70780, 70420, 70740, 230));

  const resPb = evaluateSwing50MtfBreakout({
    symbol: 'BTCUSD',
    candles15m: pb15m,
    candles1h: c1h,
    adx15mOverride: 25.0,
    useLastClosedBar: false,
  });
  assert.equal(resPb.isValid, true, `Expected valid PULLBACK_CONTINUATION, got: ${resPb.summary}`);
  assert.equal(resPb.setupType, 'PULLBACK_CONTINUATION');
});

runTest('3.3 Valid SHORT BREAKOUT with 1H bearish alignment + ADX >= 20', () => {
  const c1h = make1hBearTrend();
  const c15m: Candle[] = [];
  let t = 1700000000;
  for (let i = 0; i < 24; i++) {
    const base = 70000 - (i % 4) * 45;
    c15m.push(makeBar(t, base, base + 130, base - 140, base - 30, 200));
    t += 900;
  }
  // Clear pivot swing low at 69480 surrounded by higher lows & swing high at 70040
  c15m.push(makeBar(t, 69740, 69820, 69480, 69700, 200)); t += 900;
  c15m.push(makeBar(t, 69700, 70040, 69600, 69780, 200)); t += 900;
  c15m.push(makeBar(t, 69780, 69840, 69560, 69600, 210)); t += 900;
  // Breakdown closing cleanly below 69480
  c15m.push(makeBar(t, 69600, 69640, 69340, 69380, 340));

  const res = evaluateSwing50MtfBreakout({
    symbol: 'BTCUSD',
    candles15m: c15m,
    candles1h: c1h,
    adx15mOverride: 27.0,
    useLastClosedBar: false,
  });

  assert.equal(res.isValid, true, `Expected valid $50 Swing SHORT BREAKOUT, got: ${res.summary}`);
  assert.equal(res.direction, 'SHORT');
  assert.equal(res.setupType, 'BREAKOUT');
  assert.equal(res.usesMicroFixedPctStop, false);
  assert.ok(res.stopLoss > res.entryPrice);
  assert.ok(res.tp1Structure < res.entryPrice && res.tp2Liquidity < res.tp1Structure && res.tp3ExtendedRunner < res.tp2Liquidity);
});

runTest('3.4 Invalid: ADX < 20 or 1H trend misalignment rejected for $50 Swing', () => {
  const c1hBull = make1hBullTrend();
  const c1hBear = make1hBearTrend();
  const c15m: Candle[] = [];
  let t = 1700000000;
  for (let i = 0; i < 24; i++) {
    const base = 70000 + (i % 4) * 45;
    c15m.push(makeBar(t, base, base + 140, base - 130, base + 30, 200));
    t += 900;
  }
  c15m.push(makeBar(t, 70260, 70520, 70180, 70300, 200)); t += 900;
  c15m.push(makeBar(t, 70300, 70400, 69960, 70220, 200)); t += 900;
  c15m.push(makeBar(t, 70220, 70440, 70160, 70400, 210)); t += 900;
  c15m.push(makeBar(t, 70400, 70660, 70360, 70620, 340));

  const lowAdx = evaluateSwing50MtfBreakout({
    symbol: 'BTCUSD',
    candles15m: c15m,
    candles1h: c1hBull,
    adx15mOverride: 16.5,
    useLastClosedBar: false,
  });
  assert.equal(lowAdx.isValid, false);
  assert.equal(lowAdx.adxPassed, false);

  // 15m breaks UP while 1H is BEARISH -> LONG is blocked and no SHORT setup exists, so isValid MUST be false
  const misaligned1h = evaluateSwing50MtfBreakout({
    symbol: 'BTCUSD',
    candles15m: c15m,
    candles1h: c1hBear,
    adx15mOverride: 26.0,
    useLastClosedBar: false,
  });
  assert.equal(misaligned1h.isValid, false);
  assert.equal(misaligned1h.setupType, 'NONE');
});

console.log('\n=== STRATEGY 4: SMC FVG SWEEP (7-STEP LIQUIDITY SWEEP + 50% FVG CE LIMIT) ===');

const DAY1_START = Math.floor(Date.UTC(2026, 11, 14, 0, 0, 0) / 1000);
const DAY2_START = DAY1_START + 86400;

function buildSmcLongFixture(): { candles: Candle[]; day1High: number; day1Low: number } {
  const candles: Candle[] = [];
  for (let i = 0; i < 24; i++) {
    const t = DAY1_START + i * 3600;
    const low = i === 10 ? 69500 : 69800;
    const high = i === 18 ? 70600 : 70300;
    candles.push(makeBar(t, 70000, high, low, 70050, 200));
  }
  let t = DAY2_START;
  // Day 2 local swing high before sweep = 70060
  candles.push(makeBar(t, 70000, 70060, 69880, 69920, 200)); t += 900;
  candles.push(makeBar(t, 69920, 69980, 69780, 69820, 200)); t += 900;
  candles.push(makeBar(t, 69820, 69860, 69640, 69680, 200)); t += 900;
  // Sweep below 69500 -> 69380 + reclaim inside (69580); C1.high = 69620
  candles.push(makeBar(t, 69680, 69620, 69380, 69580, 380)); t += 900;
  // Bullish displacement breaking above local swing high 70060 -> closes 70180; C2
  candles.push(makeBar(t, 69580, 70220, 69570, 70180, 520)); t += 900;
  // C3 completes Bullish FVG: C1.high=69620 < C3.low=69960 -> CE=69790
  candles.push(makeBar(t, 70180, 70260, 69960, 70140, 260));
  return { candles, day1High: 70600, day1Low: 69500 };
}

function buildSmcShortFixture(): { candles: Candle[]; day1High: number; day1Low: number } {
  const candles: Candle[] = [];
  for (let i = 0; i < 24; i++) {
    const t = DAY1_START + i * 3600;
    const low = i === 10 ? 69500 : 69800;
    const high = i === 18 ? 70600 : 70300;
    candles.push(makeBar(t, 70000, high, low, 70050, 200));
  }
  let t = DAY2_START;
  // Day 2 local swing low before sweep = 70040
  candles.push(makeBar(t, 70100, 70220, 70040, 70180, 200)); t += 900;
  candles.push(makeBar(t, 70180, 70320, 70120, 70280, 200)); t += 900;
  candles.push(makeBar(t, 70280, 70460, 70240, 70420, 200)); t += 900;
  // Sweep above 70600 -> 70740 + reclaim inside (70520); C1.low = 70480
  candles.push(makeBar(t, 70420, 70740, 70480, 70520, 380)); t += 900;
  // Bearish displacement breaking below local swing low 70040 -> closes 69920; C2
  candles.push(makeBar(t, 70520, 70530, 69880, 69920, 520)); t += 900;
  // C3 completes Bearish FVG: C1.low=70480 > C3.high=70140 -> CE=70310
  candles.push(makeBar(t, 69920, 70140, 69860, 69960, 260));
  return { candles, day1High: 70600, day1Low: 69500 };
}

runTest('4.1 Completed 24h High/Low stays strictly frozen (does NOT drift with current-day extremes)', () => {
  const { candles, day1High, day1Low } = buildSmcLongFixture();
  const lvl1 = computeCompleted24hLevels(candles);
  assert.ok(lvl1);
  assert.equal(lvl1!.high, day1High);
  assert.equal(lvl1!.low, day1Low);

  const withIntradayExtremes = [
    ...candles,
    makeBar(DAY2_START + 10 * 900, 70140, 72500, 67500, 70200, 300),
  ];
  const lvl2 = computeCompleted24hLevels(withIntradayExtremes);
  assert.ok(lvl2);
  assert.equal(lvl2!.high, day1High);
  assert.equal(lvl2!.low, day1Low);
});

runTest('4.2 Insignificant (<0.25 ATR) and overlapping redundant FVGs are rejected', () => {
  const sampleFvgs: FairValueGap[] = [
    {
      id: 'tiny',
      type: 'BULLISH',
      status: 'ACTIVE',
      c1Index: 10,
      c1Time: 100,
      c3Index: 12,
      c3Time: 120,
      bottom: 69600,
      top: 69620,
      ceMidpoint: 69610,
      gapHeight: 20,
      gapAtrRatio: 0.1,
      mitigationPct: 0,
      ceTouched: false,
      unmitigatedBottom: 69600,
      unmitigatedTop: 69620,
    },
    {
      id: 'older-overlap',
      type: 'BULLISH',
      status: 'ACTIVE',
      c1Index: 14,
      c1Time: 140,
      c3Index: 16,
      c3Time: 160,
      bottom: 69650,
      top: 69950,
      ceMidpoint: 69800,
      gapHeight: 300,
      gapAtrRatio: 0.9,
      mitigationPct: 0,
      ceTouched: false,
      unmitigatedBottom: 69650,
      unmitigatedTop: 69950,
    },
    {
      id: 'newer-primary',
      type: 'BULLISH',
      status: 'ACTIVE',
      c1Index: 18,
      c1Time: 180,
      c3Index: 20,
      c3Time: 200,
      bottom: 69700,
      top: 70000,
      ceMidpoint: 69850,
      gapHeight: 300,
      gapAtrRatio: 1.0,
      mitigationPct: 0,
      ceTouched: false,
      unmitigatedBottom: 69700,
      unmitigatedTop: 70000,
    },
  ];

  const clean = filterSignificantNonOverlappingFvgs(sampleFvgs, { minGapAtr: 0.25 });
  assert.equal(clean.length, 1);
  assert.equal(clean[0].id, 'newer-primary');
});

runTest('4.3 Valid 7-step LONG SMC FVG Sweep defaults to 50% CE LIMIT order (no auto partial exits)', () => {
  const { candles } = buildSmcLongFixture();
  const res = evaluateSmcFvgSweep({
    symbol: 'BTCUSD',
    candles,
    useLastClosedBar: false,
  });

  assert.equal(res.valid, true, `Expected valid LONG SMC FVG Sweep, got: ${res.reason}`);
  assert.equal(res.side, 'LONG');
  assert.equal(res.entryOrderType, 'LIMIT_CE');
  assert.equal(res.entryPrice, res.ceLimitPrice);
  assert.equal(res.autoPartialExits, false);
  assert.ok(res.steps.completed24h && res.steps.liquiditySweep && res.steps.reclaim && res.steps.displacement && res.steps.validFvg && res.steps.structureShift && res.steps.ceRetestReady);
  assert.ok(res.stopLoss < res.sweepExtreme);
  assert.ok(res.liquidityEventId && res.liquidityEventId.includes('BTCUSD'));
});

runTest('4.4 Valid 7-step SHORT SMC FVG Sweep defaults to 50% CE LIMIT order', () => {
  const { candles } = buildSmcShortFixture();
  const res = evaluateSmcFvgSweep({
    symbol: 'BTCUSD',
    candles,
    useLastClosedBar: false,
  });

  assert.equal(res.valid, true, `Expected valid SHORT SMC FVG Sweep, got: ${res.reason}`);
  assert.equal(res.side, 'SHORT');
  assert.equal(res.entryOrderType, 'LIMIT_CE');
  assert.equal(res.entryPrice, res.ceLimitPrice);
  assert.ok(res.stopLoss > res.sweepExtreme);
});

runTest('4.5 Never chase missed retest + duplicate liquidity event blocked', () => {
  const { candles } = buildSmcLongFixture();
  const validRes = evaluateSmcFvgSweep({ symbol: 'BTCUSD', candles, useLastClosedBar: false });
  assert.equal(validRes.valid, true, validRes.reason);

  const dupRes = evaluateSmcFvgSweep({
    symbol: 'BTCUSD',
    candles,
    consumedLiquidityEventIds: [validRes.liquidityEventId!],
    useLastClosedBar: false,
  });
  assert.equal(dupRes.valid, false);
  assert.equal(dupRes.duplicateLiquidityEvent, true);

  const chasedCandles = [
    ...candles,
    makeBar(candles[candles.length - 1].time + 900, 70140, validRes.tp1 + 150, 70100, validRes.tp1 + 120, 300),
  ];
  const missedRes = evaluateSmcFvgSweep({
    symbol: 'BTCUSD',
    candles: chasedCandles,
    useLastClosedBar: false,
  });
  assert.equal(missedRes.valid, false);
  assert.equal(missedRes.missedRetest, true);
});

runTest('4.6 Guarded Market Fallback: allowed ONLY when near CE + spread/slippage/remaining R:R pass', () => {
  const { candles } = buildSmcLongFixture();
  const base = evaluateSmcFvgSweep({ symbol: 'BTCUSD', candles, useLastClosedBar: false });
  assert.equal(base.valid, true, base.reason);

  const mktOk = evaluateSmcFvgSweep({
    symbol: 'BTCUSD',
    candles,
    useLastClosedBar: false,
    allowMarketFallback: true,
    livePrice: base.ceLimitPrice,
    spreadPct: 0.0002,
    estimatedSlippagePct: 0.0002,
    maxSpreadPct: 0.0004,
    maxSlippagePct: 0.0005,
    minRemainingRr: 1.0,
  });
  assert.equal(mktOk.valid, true);
  assert.equal(mktOk.entryOrderType, 'MARKET_FALLBACK');
  assert.equal(mktOk.marketFallbackAllowed, true);

  const mktWideSpread = evaluateSmcFvgSweep({
    symbol: 'BTCUSD',
    candles,
    useLastClosedBar: false,
    allowMarketFallback: true,
    livePrice: base.ceLimitPrice,
    spreadPct: 0.0012,
    maxSpreadPct: 0.0004,
  });
  assert.equal(mktWideSpread.marketFallbackAllowed, false);
  assert.equal(mktWideSpread.entryOrderType, 'LIMIT_CE');
  assert.ok(mktWideSpread.marketFallbackBlockedReason?.includes('spread'));
});

runTest('4.7 Pending SMC CE limit order lifecycle: expires stale, cancels invalidated, cancels missed retest', () => {
  const order: PendingSmcLimitOrder = {
    orderId: 'smc-1',
    symbol: 'BTCUSD',
    side: 'LONG',
    liquidityEventId: 'BTCUSD:2026-12-14:LONG:1700000000',
    ceLimitPrice: 69790,
    stopLoss: 69280,
    tp1: 70600,
    tp2: 71100,
    tp3: 71600,
    fvgBottom: 69620,
    fvgTop: 69960,
    sweepExtreme: 69380,
    createdAtMs: 1000,
    expiresAtMs: 5000,
    createdBarTime: 100,
    maxPendingBars: 10,
    size: 5,
  };

  assert.equal(
    evaluatePendingSmcOrderLifecycle(order, { nowMs: 2000, currentPrice: 70050, barsElapsed: 2 }).action,
    'KEEP'
  );
  assert.equal(
    evaluatePendingSmcOrderLifecycle(order, { nowMs: 6000, currentPrice: 70050, barsElapsed: 2 }).action,
    'EXPIRE_STALE'
  );
  assert.equal(
    evaluatePendingSmcOrderLifecycle(order, {
      nowMs: 2000,
      currentPrice: 69550,
      latestClosedCandle: makeBar(200, 69700, 69710, 69540, 69550),
      barsElapsed: 2,
    }).action,
    'CANCEL_INVALIDATED'
  );
  assert.equal(
    evaluatePendingSmcOrderLifecycle(order, { nowMs: 2000, currentPrice: 70650, barsElapsed: 2 }).action,
    'CANCEL_MISSED_RETEST'
  );
});

runTest('4.8 SMC_FVG_SWEEP remains independently selectable and is NEVER forced into the ADX router', () => {
  const adxGate = evaluateStrategyAdxGate({
    strategyMode: 'SMC_FVG_SWEEP',
    adx14: 10.5,
  });
  assert.equal(adxGate.passed, true);
  assert.equal(adxGate.bypassed, true);

  const routerEval = evaluateAutoRegimeRouter({
    markPrice: 70000,
    adx15m: 11.0,
    adx5m: 10.0,
    dailyCprWidthPct: 0.3,
    is15mMtfAligned: false,
    ema50_15m: 70000,
    sessionVwap: 70000,
    currentMode: 'SMC_FVG_SWEEP',
  });
  assert.equal(routerEval.shouldSwitch, false);
  assert.equal(routerEval.recommendedMode, 'SMC_FVG_SWEEP');
});

console.log(`\nSummary: ${passed} passed, ${failed} failed\n`);
if (failed > 0) {
  process.exit(1);
}

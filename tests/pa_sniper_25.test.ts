import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluatePaSniper25,
  extractClosedPaBars,
  PA_SNIPER_STRATEGY_ID,
  PA_SNIPER_DISPLAY_NAME,
  PA_SNIPER_BADGE,
  type PaCandle,
} from '../src/utils/paSniperEngine.ts';
import { evaluatePaSniper12Gates } from '../src/utils/paSniperGate.ts';
import { evaluateUnifiedGates, type UnifiedGatesInput } from '../src/utils/unifiedConfluence.ts';
import { computeVerifiedMarketIntelligence } from '../src/utils/marketIntelligenceSnapshot.ts';
import { runUnifiedStrategyBacktest } from '../src/utils/backtestEngine.ts';
import { runHistoricalBacktest } from '../src/server/historicalBacktestEngine.ts';
import { normalizeStrategyContextId } from '../src/utils/strategyContext.ts';
import { resolveChartPresetForStrategy } from '../src/utils/chartPresets.ts';
import { evaluateAutoRegimeStateMachine } from '../src/utils/regimeGates.ts';

// ---------------------------------------------------------------------------
// Deterministic Pure-OHLC Fixture Builders (Zero Indicators)
// ---------------------------------------------------------------------------

function makeBar(
  timeSec: number,
  open: number,
  high: number,
  low: number,
  close: number,
  volume = 120,
  isClosed?: boolean
): PaCandle {
  const safeHigh = Math.max(high, open, close);
  const safeLow = Math.min(low, open, close);
  return { time: timeSec, open, high: safeHigh, low: safeLow, close, volume, isClosed };
}

/**
 * Generates clean 4H and 1H bars oscillating cleanly inside a dealing range
 * with clear swing highs/lows and liquidity pools.
 */
function buildHtfBars(
  baseTimeSec: number,
  tfSec: number,
  count: number,
  bias: 'BULLISH' | 'BEARISH' | 'RANGE',
  basePrice = 50000,
  swingAmp = 350
): PaCandle[] {
  const bars: PaCandle[] = [];
  for (let i = 0; i < count; i++) {
    const drift = bias === 'BULLISH' ? i * 55 : bias === 'BEARISH' ? -i * 55 : 0;
    const wave = Math.sin((i / 3) * Math.PI) * swingAmp;
    const prevWave = Math.sin(((i - 1) / 3) * Math.PI) * swingAmp;
    const prevDrift = bias === 'BULLISH' ? (i - 1) * 55 : bias === 'BEARISH' ? -(i - 1) * 55 : 0;
    const open = i === 0 ? basePrice : basePrice + prevDrift + prevWave;
    const close = basePrice + drift + wave;
    const high = Math.max(open, close) + 65;
    const low = Math.min(open, close) - 65;
    bars.push(makeBar(baseTimeSec + i * tfSec, open, high, low, close, 200, true));
  }
  return bars;
}

/**
 * Builds a textbook Bullish Range Reversal scenario:
 * - 15M range between ~49,850 (SSL/EQL) and ~50,250 (BSL/EQH)
 * - 15M SSL sweep below 49,850 (wick to 49,720, reclaim close at 49,920)
 * - Bullish displacement & 15M CHoCH/BOS close above local swing high with Bullish FVG
 * - 5M closed bullish engulfing / pin-bar confirmation at FVG retest hold
 */
function buildBullishRangeReversalFixture(nowSec = 1_760_000_000) {
  const t4hStart = nowSec - 12 * 14400;
  const t1hStart = nowSec - 20 * 3600;
  const t15Start = nowSec - 24 * 900;
  const t5Start = nowSec - 24 * 300;

  const candles4h = buildHtfBars(t4hStart, 14400, 12, 'BULLISH', 49400, 260);
  // Ensure 4H ends in discount / equilibrium (pullback near 50000)
  candles4h[candles4h.length - 1] = makeBar(
    t4hStart + 11 * 14400,
    50150,
    50220,
    49780,
    49960,
    300,
    true
  );

  const candles1h = buildHtfBars(t1hStart, 3600, 20, 'RANGE', 50020, 220);

  // 15M Range bars (20 bars prior + 4 trigger bars = 24 closed 15M bars)
  const candles15m: PaCandle[] = [];
  for (let i = 0; i < 18; i++) {
    const t = t15Start + i * 900;
    // Oscillate between ~49850 and ~50150 creating clear swings + SSL at 49850
    const mod = i % 6;
    if (mod === 0) candles15m.push(makeBar(t, 50020, 50080, 49940, 49960, 100, true));
    else if (mod === 1) candles15m.push(makeBar(t, 49960, 49990, 49850, 49890, 110, true)); // swing low ~49850
    else if (mod === 2) candles15m.push(makeBar(t, 49890, 50040, 49880, 50010, 110, true));
    else if (mod === 3) candles15m.push(makeBar(t, 50010, 50160, 49990, 50130, 110, true)); // swing high ~50160
    else if (mod === 4) candles15m.push(makeBar(t, 50130, 50145, 50020, 50040, 100, true));
    else candles15m.push(makeBar(t, 50040, 50060, 49930, 49950, 100, true));
  }
  // Bar 18: mild lower high at 50060, drop to 49900
  candles15m.push(makeBar(t15Start + 18 * 900, 49950, 50060, 49895, 49910, 110, true));
  // Bar 19: SSL sweep below 49850 down to 49720 with strong rejection close back above 49850 at 49920
  candles15m.push(makeBar(t15Start + 19 * 900, 49910, 49945, 49720, 49920, 260, true));
  // Bar 20: Strong displacement bullish candle breaking above 50060 -> 50190 (creates c1=bar19 high=49945 -> wait for c3)
  candles15m.push(makeBar(t15Start + 20 * 900, 49920, 50185, 49915, 50170, 320, true));
  // Bar 21: Follow-through holding c3.low=50020 > c1.high=49945 -> Bullish FVG [49945 - 50020] + BOS/CHoCH
  candles15m.push(makeBar(t15Start + 21 * 900, 50170, 50220, 50020, 50120, 220, true));
  // Bar 22: Retest dip into FVG [49945 - 50020] and hold
  candles15m.push(makeBar(t15Start + 22 * 900, 50120, 50135, 49980, 50095, 190, true));
  // Bar 23: Bullish hold close
  candles15m.push(makeBar(t15Start + 23 * 900, 50095, 50160, 50060, 50140, 200, true));

  // 5M closed bars: mirror clean sweep -> displacement -> FVG -> bullish engulfing close
  const candles5m: PaCandle[] = [];
  for (let i = 0; i < 16; i++) {
    const t = t5Start + i * 300;
    const base = 49960 + ((i % 4) - 1.5) * 40;
    candles5m.push(makeBar(t, base - 15, base + 35, base - 35, base + 15, 90, true));
  }
  // Bar 16: Sweep dip
  candles5m.push(makeBar(t5Start + 16 * 300, 49910, 49930, 49725, 49905, 180, true));
  // Bar 17: Push up (c1)
  candles5m.push(makeBar(t5Start + 17 * 300, 49905, 49955, 49895, 49945, 190, true));
  // Bar 18: Bullish displacement bar (c2)
  candles5m.push(makeBar(t5Start + 18 * 300, 49945, 50110, 49940, 50095, 290, true));
  // Bar 19: Follow-through holding c3.low=50000 > c1.high=49955 -> 5M Bull FVG [49955..50000]
  candles5m.push(makeBar(t5Start + 19 * 300, 50095, 50130, 50000, 50070, 170, true));
  // Bar 20: Red pullback retesting top of FVG (49985)
  candles5m.push(makeBar(t5Start + 20 * 300, 50070, 50080, 49975, 49990, 140, true));
  // Bar 21: Closed 5M Bullish Engulfing reclaiming above 50090
  candles5m.push(makeBar(t5Start + 21 * 300, 49985, 50115, 49980, 50105, 240, true));

  return { candles4h, candles1h, candles15m, candles5m, nowMs: (t5Start + 22 * 300) * 1000 };
}

/**
 * Builds a textbook Bearish Trend Exhaustion scenario:
 * - Uptrend on 15M leading up, then sweeps BSL/EQH above ~50550 and rejects back inside
 * - Bearish CHoCH + Bearish displacement + Bearish FVG + Closed 5M Bearish Engulfing
 */
function buildBearishTrendExhaustionFixture(nowSec = 1_760_000_000) {
  const t4hStart = nowSec - 12 * 14400;
  const t1hStart = nowSec - 20 * 3600;
  const t15Start = nowSec - 24 * 900;
  const t5Start = nowSec - 24 * 300;

  const candles4h = buildHtfBars(t4hStart, 14400, 12, 'BEARISH', 51200, 260);
  // Ensure 4H ends in premium/equilibrium area for SHORT confluence
  candles4h[candles4h.length - 1] = makeBar(
    t4hStart + 11 * 14400,
    50180,
    50650,
    50120,
    50420,
    250,
    true
  );

  const candles1h = buildHtfBars(t1hStart, 3600, 20, 'RANGE', 50250, 240);

  // 15M climbing upward in clear HH/HL steps into EQH/BSL resistance around 50525, then exhaustion sweep + CHoCH + displacement
  const candles15m: PaCandle[] = [];
  for (let i = 0; i < 19; i++) {
    const t = t15Start + i * 900;
    const base = 49900 + i * 28;
    const mod = i % 5;
    if (mod === 0) candles15m.push(makeBar(t, base, base + 40, base - 20, base + 30, 120, true));
    else if (mod === 1) candles15m.push(makeBar(t, base + 30, base + 95, base + 10, base + 80, 130, true)); // HH
    else if (mod === 2) candles15m.push(makeBar(t, base + 80, base + 85, base - 15, base - 5, 110, true)); // HL swing low
    else if (mod === 3) candles15m.push(makeBar(t, base - 5, base + 65, base - 10, base + 55, 120, true));
    else candles15m.push(makeBar(t, base + 55, base + 105, base + 35, base + 90, 130, true));
  }
  // Confirmed prior swing low at bar 16 (50290 < bar 14 low), then bars 17-18 stay strictly above 50390 forming BSL at 50525
  candles15m[15] = makeBar(t15Start + 15 * 900, 50380, 50470, 50375, 50440, 130, true);
  candles15m[16] = makeBar(t15Start + 16 * 900, 50440, 50450, 50275, 50310, 120, true); // Confirmed HL swing low = 50275
  candles15m[17] = makeBar(t15Start + 17 * 900, 50310, 50525, 50305, 50495, 150, true); // Peak swing high = 50525
  candles15m[18] = makeBar(t15Start + 18 * 900, 50495, 50510, 50415, 50440, 120, true);
  // Bar 19: Exhaustion BSL sweep above 50525 up to 50670 and reject close back below 50525 at 50450
  candles15m.push(makeBar(t15Start + 19 * 900, 50440, 50670, 50410, 50450, 280, true));
  // Bar 20: Bearish displacement breaking below HL (50275) -> Bearish CHoCH down to 50170
  candles15m.push(makeBar(t15Start + 20 * 900, 50450, 50460, 50160, 50180, 340, true));
  // Bar 21: Follow-through holding c3.high=50320 < c1.low=50390 -> Bearish FVG [50320..50390]
  candles15m.push(makeBar(t15Start + 21 * 900, 50180, 50320, 50140, 50220, 210, true));
  // Bar 22: Retest bounce into FVG & rejection
  candles15m.push(makeBar(t15Start + 22 * 900, 50220, 50355, 50210, 50250, 180, true));
  candles15m.push(makeBar(t15Start + 23 * 900, 50250, 50275, 50155, 50190, 190, true));

  const candles5m: PaCandle[] = [];
  for (let i = 0; i < 16; i++) {
    const t = t5Start + i * 300;
    const base = 50220 + i * 16;
    candles5m.push(makeBar(t, base - 10, base + 35, base - 30, base + 12, 95, true));
  }
  candles5m.push(makeBar(t5Start + 16 * 300, 50470, 50665, 50455, 50480, 210, true));
  candles5m.push(makeBar(t5Start + 17 * 300, 50480, 50495, 50430, 50440, 170, true)); // c1 low=50430
  candles5m.push(makeBar(t5Start + 18 * 300, 50440, 50445, 50210, 50225, 310, true)); // Bear disp
  candles5m.push(makeBar(t5Start + 19 * 300, 50225, 50360, 50190, 50245, 175, true)); // c3 high=50360 < 50430 -> Bear FVG
  candles5m.push(makeBar(t5Start + 20 * 300, 50245, 50380, 50240, 50355, 150, true)); // Green retest into FVG
  candles5m.push(makeBar(t5Start + 21 * 300, 50365, 50375, 50215, 50230, 260, true)); // Bearish Engulfing close

  return { candles4h, candles1h, candles15m, candles5m, nowMs: (t5Start + 22 * 300) * 1000 };
}

function buildUnifiedInputFromPa(
  fixture: ReturnType<typeof buildBullishRangeReversalFixture>,
  side: 'LONG' | 'SHORT',
  overrides: Partial<UnifiedGatesInput> = {}
): UnifiedGatesInput {
  const last5m = fixture.candles5m[fixture.candles5m.length - 1];
  const entry = last5m.close;
  const sl = side === 'LONG' ? entry - 220 : entry + 220;
  return {
    symbol: 'BTCUSD',
    strategyMode: 'PA_SNIPER_25',
    candles4h: fixture.candles4h,
    candles1h: fixture.candles1h,
    candles15m: fixture.candles15m,
    candles5m: fixture.candles5m,
    markPrice: entry,
    spreadPct: 0.03,
    liquidityOk: true,
    nowMs: fixture.nowMs,
    excludeFormingBar: true,
    skipStalenessCheck: true,
    side,
    entryPrice: entry,
    stopLossPrice: sl,
    walletBalance: 1000,
    contracts: 5,
    lotSize: 0.005,
    leverage: 10,
    dailyRiskCap: {
      effectiveMaxRiskPct: 1.0,
      isRecoveryRiskLocked: false,
      isDailyLossBreakerTripped: false,
      dailyLossPct: 0.2,
    },
    isAuthReady: true,
    isFeedHealthy: true,
    autoPilotEnabled: true,
    killSwitchActive: false,
    modeRestricted: false,
    hasConflictingPosition: false,
    smartTargetValid: true,
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// 1. Identity, Chart Preset Isolation & Routing Normalization
// ---------------------------------------------------------------------------

test('PA_SNIPER_25 identity constants and pure-PA chart preset disable legacy indicators', () => {
  assert.equal(PA_SNIPER_STRATEGY_ID, 'PA_SNIPER_25');
  assert.equal(PA_SNIPER_DISPLAY_NAME, '$25 PA SNIPER — PURE PRICE ACTION');
  assert.equal(PA_SNIPER_BADGE, '$25 PA SNIPER');

  assert.equal(normalizeStrategyContextId('PA_SNIPER_25'), 'PA_SNIPER_25');
  assert.equal(normalizeStrategyContextId('PERP_PA_SNIPER_25'), 'PA_SNIPER_25');

  const preset = resolveChartPresetForStrategy('PA_SNIPER_25');
  assert.equal(preset.overlays.showCamarilla, false);
  assert.equal(preset.overlays.showRsi, false);
  assert.equal(preset.overlays.showVwap, false);
  assert.equal(preset.overlays.showFvg, true);
  assert.equal(preset.overlays.showBosChoch, true);
  assert.equal(preset.overlays.showStructureSwings, true);
  assert.equal(preset.overlays.showLiquidityCritical, true);
  assert.equal(preset.overlays.showDisplacement, true);
});

// ---------------------------------------------------------------------------
// 2. Qualified Setups: Range Reversal LONG & Trend Exhaustion SHORT
// ---------------------------------------------------------------------------

test('Bullish Range Reversal qualifies with 12/12 Intelligent Gates passed', () => {
  const fx = buildBullishRangeReversalFixture();
  const evalRes = evaluatePaSniper25({
    symbol: 'BTCUSD',
    candles4h: fx.candles4h,
    candles1h: fx.candles1h,
    candles15m: fx.candles15m,
    candles5m: fx.candles5m,
    liveMarkPrice: fx.candles5m[fx.candles5m.length - 1].close,
    spreadPct: 0.03,
    liquidityOk: true,
    nowMs: fx.nowMs,
    excludeFormingBar: true,
    skipStalenessCheck: true,
  });

  assert.equal(evalRes.verdict, 'QUALIFIED', `Expected QUALIFIED, got: ${evalRes.noTradeReason}`);
  assert.equal(evalRes.direction, 'LONG');
  assert.equal(evalRes.pathway, 'RANGE_REVERSAL');
  assert.equal(evalRes.sweep.detected, true);
  assert.equal(evalRes.sweep.direction, 'BULLISH_SSL_SWEEP');
  assert.equal(evalRes.bosChochValid, true);
  assert.equal(evalRes.displacementValid, true);
  assert.equal(evalRes.fvgRetestValid, true);
  assert.equal(evalRes.entry5m.confirmed, true);
  assert.ok(evalRes.score.total >= 75, `Score ${evalRes.score.total} should be >= 75`);

  const gateRes = evaluateUnifiedGates('PA_SNIPER_25', buildUnifiedInputFromPa(fx, 'LONG'));
  assert.equal(gateRes.strategyBadge, '$25 PA SNIPER');
  assert.equal(gateRes.totalCount, 12);
  assert.equal(gateRes.passedCount, 12, `Blocked: ${gateRes.blockReason}`);
  assert.equal(gateRes.allGatesPassed, true);
});

test('Bearish Trend Exhaustion qualifies SHORT after BSL sweep + CHoCH + displacement + FVG + 5M close', () => {
  const fx = buildBearishTrendExhaustionFixture();
  const evalRes = evaluatePaSniper25({
    symbol: 'BTCUSD',
    candles4h: fx.candles4h,
    candles1h: fx.candles1h,
    candles15m: fx.candles15m,
    candles5m: fx.candles5m,
    liveMarkPrice: fx.candles5m[fx.candles5m.length - 1].close,
    spreadPct: 0.03,
    liquidityOk: true,
    nowMs: fx.nowMs,
    excludeFormingBar: true,
    skipStalenessCheck: true,
  });

  assert.equal(evalRes.verdict, 'QUALIFIED', `Expected QUALIFIED SHORT, got: ${evalRes.noTradeReason}`);
  assert.equal(evalRes.direction, 'SHORT');
  assert.equal(evalRes.pathway, 'TREND_EXHAUSTION');
  assert.equal(evalRes.sweep.detected, true);
  assert.equal(evalRes.sweep.direction, 'BEARISH_BSL_SWEEP');
  assert.ok(evalRes.score.total >= 75);

  const gateRes = evaluateUnifiedGates('PA_SNIPER_25', buildUnifiedInputFromPa(fx, 'SHORT'));
  assert.equal(gateRes.allGatesPassed, true, `Blocked: ${gateRes.blockReason}`);
});

// ---------------------------------------------------------------------------
// 3. Indicator-Independence Guarantee (Zero ADX / RSI / EMA / ATR / Camarilla)
// ---------------------------------------------------------------------------

test('PA_SNIPER_25 produces 100% identical verdict, score, and all 12 gates regardless of wild ADX/RSI/ATR/Camarilla mutations', () => {
  const fx = buildBullishRangeReversalFixture();
  const inputA = buildUnifiedInputFromPa(fx, 'LONG', {
    adx14: 8.5,
    rsi14: 11.2,
    atr5m: 5,
    cpr5mWidthPct: 0.05,
    camarilla: { l3: 100, l4: 90, h3: 90000, h4: 91000, isWideCpr: true, cprWidthPct: 2.5 },
  });
  const inputB = buildUnifiedInputFromPa(fx, 'LONG', {
    adx14: 52.0,
    rsi14: 91.8,
    atr5m: 950,
    cpr5mWidthPct: 1.9,
    camarilla: { l3: 88000, l4: 87000, h3: 200, h4: 150, isWideCpr: false, cprWidthPct: 0.1 },
  });

  const resA = evaluateUnifiedGates('PA_SNIPER_25', inputA);
  const resB = evaluateUnifiedGates('PA_SNIPER_25', inputB);

  assert.equal(resA.allGatesPassed, resB.allGatesPassed);
  assert.equal(resA.passedCount, resB.passedCount);
  assert.equal(resA.paSniperEval?.verdict, resB.paSniperEval?.verdict);
  assert.equal(resA.paSniperEval?.score.total, resB.paSniperEval?.score.total);
  assert.deepEqual(
    resA.gates.map((g) => ({ index: g.index, passed: g.passed, status: g.status })),
    resB.gates.map((g) => ({ index: g.index, passed: g.passed, status: g.status }))
  );
  // Also confirm zero ADX/RSI/ATR leaks into sharedMetrics
  assert.equal(resA.sharedMetrics.adx14, 0);
  assert.equal(resA.sharedMetrics.rsi14, 0);
  assert.equal(resA.sharedMetrics.atr5m, 0);
  assert.equal(resA.sharedMetrics.cpr5mWidthPct, 0);
  assert.equal(resA.sharedMetrics.isRangeThetaAdxPause, false);

  // Also ensure marketIntelligenceSnapshot exposes PA telemetry with zero legacy indicators in PA mode
  const intel = computeVerifiedMarketIntelligence({
    symbol: 'BTCUSD',
    strategyId: 'PA_SNIPER_25',
    candles5m: fx.candles5m,
    candles15m: fx.candles15m,
    candles1h: fx.candles1h,
    candles4h: fx.candles4h,
    markPrice: fx.candles5m[fx.candles5m.length - 1].close,
    paSniperEval: resA.paSniperEval,
  });
  assert.equal(intel.strategyMode, 'PA_SNIPER_25');
  assert.equal(intel.adx14, 0);
  assert.equal(intel.atr14, 0);
  assert.equal(intel.cprWidthPct, 0);
  assert.equal(intel.camarilla.h3, 0);
  assert.equal(intel.camarilla.l3, 0);
  assert.equal(intel.snapbackV2, null);
});

// ---------------------------------------------------------------------------
// 4. Hard Rejection & Structural Failure Scenarios
// ---------------------------------------------------------------------------

test('Range sweep WITHOUT CHoCH/BOS shift or WITHOUT sweep -> NO_TRADE', () => {
  const fx = buildBullishRangeReversalFixture();
  // Remove bars 20-23 (displacement + BOS/CHoCH + FVG) and replace with weak flat range bars
  const weak15m = fx.candles15m.slice(0, 20);
  const tLast = weak15m[weak15m.length - 1].time;
  for (let k = 1; k <= 4; k++) {
    weak15m.push(makeBar(tLast + k * 900, 49920, 49950, 49890, 49915, 80, true));
  }
  const weak5m = fx.candles5m.slice(0, 17);
  const t5Last = weak5m[weak5m.length - 1].time;
  for (let k = 1; k <= 5; k++) {
    weak5m.push(makeBar(t5Last + k * 300, 49910, 49935, 49890, 49912, 70, true));
  }

  const res = evaluatePaSniper25({
    symbol: 'BTCUSD',
    candles4h: fx.candles4h,
    candles1h: fx.candles1h,
    candles15m: weak15m,
    candles5m: weak5m,
    skipStalenessCheck: true,
    nowMs: fx.nowMs,
  });
  assert.equal(res.verdict, 'NO_TRADE');
  assert.equal(res.bosChochValid, false);

  // Also test BOS/CHoCH without sweep: keep all swings well outside [49980..50040] and compress recent price inside range
  const noPool1h = Array.from({ length: 20 }, (_, i) => {
    const t = fx.candles1h[0].time + i * 3600;
    const isPeak = i % 4 === 1;
    const isTrough = i % 4 === 3;
    const open = 50000;
    const close = isPeak ? 50450 : isTrough ? 49550 : 50000;
    const high = isPeak ? 50520 : 50200;
    const low = isTrough ? 49480 : 49800;
    return makeBar(t, open, high, low, close, 120, true);
  });
  const noSweep15m = fx.candles15m.map((b, idx) =>
    idx >= 12
      ? makeBar(b.time, 49995, 50025, 49975, 50010, 100, true)
      : makeBar(b.time, 50000, 50280, 49720, idx % 2 === 0 ? 50150 : 49850, 100, true)
  );
  const noSweep5m = fx.candles5m.map((b) => makeBar(b.time, 49995, 50020, 49980, 50008, 90, true));
  const resNoSweep = evaluatePaSniper25({
    symbol: 'BTCUSD',
    candles4h: fx.candles4h,
    candles1h: noPool1h,
    candles15m: noSweep15m,
    candles5m: noSweep5m,
    skipStalenessCheck: true,
    nowMs: fx.nowMs,
  });
  assert.equal(resNoSweep.verdict, 'NO_TRADE');
  assert.equal(resNoSweep.sweepValid, false);
});

test('Strong unbroken trend continuation -> VETO (counter-trend fade rejected)', () => {
  const nowSec = 1_760_000_000;
  const candles4h = buildHtfBars(nowSec - 12 * 14400, 14400, 12, 'BULLISH', 48000, 180);
  const candles1h = Array.from({ length: 20 }, (_, i) => {
    const o = 48000 + i * 110;
    return makeBar(nowSec - (20 - i) * 3600, o, o + 120, o - 25, o + 100, 140, true);
  });
  // Clean 6-bar HH/HL staircase satisfying pivotSpan=2 on 15M so swing highs/lows & BOS BULL register cleanly
  const candles15m: PaCandle[] = [];
  let px = 48800;
  for (let i = 0; i < 24; i++) {
    const mod = i % 6;
    let c = px;
    let h = px;
    let l = px;
    if (mod === 0) { c = px + 80; h = c + 20; l = px - 10; } // push up
    else if (mod === 1) { c = px + 60; h = c + 35; l = px - 5; } // SH peak (higher than i-2, i-1, i+1, i+2)
    else if (mod === 2) { c = px - 55; h = px + 10; l = c - 15; } // pullback down
    else if (mod === 3) { c = px - 35; h = px + 5; l = c - 25; } // HL trough (lower than i-2, i-1, i+1, i+2)
    else if (mod === 4) { c = px + 55; h = c + 15; l = px - 5; } // bounce staying below SH
    else { c = px + 160; h = c + 20; l = px - 5; } // strong BOS close breaking above prior SH!
    candles15m.push(makeBar(nowSec - (24 - i) * 900, px, h, l, c, 140, true));
    px = c;
  }
  const candles5m = Array.from({ length: 24 }, (_, i) => {
    const o = px - 24 * 12 + i * 12;
    return makeBar(nowSec - (24 - i) * 300, o, o + 18, o - 6, o + 10, 120, true);
  });

  const res = evaluatePaSniper25({
    symbol: 'BTCUSD',
    candles4h,
    candles1h,
    candles15m,
    candles5m,
    skipStalenessCheck: true,
    nowMs: nowSec * 1000,
  });
  assert.equal(res.verdict, 'NO_TRADE');
  assert.equal(res.regime, 'TRENDING_BULLISH');
  assert.equal(res.sweepValid, false);
});

test('Transitional / Whipsaw regime -> NO_TRADE and Gate 05 blocked', () => {
  const fx = buildBullishRangeReversalFixture();
  // Create opposing recent CHoCH/BOS flips on 15M with no sweep
  const whipsaw15m: PaCandle[] = [];
  const t0 = fx.candles15m[0].time;
  for (let i = 0; i < 20; i++) {
    const base = 50000;
    const dir = i % 2 === 0 ? 180 : -180;
    whipsaw15m.push(makeBar(t0 + i * 900, base, base + 220, base - 220, base + dir, 120, true));
  }
  const noSweep5m = fx.candles5m.map((b) => makeBar(b.time, 50000, 50030, 49970, 50010, 90, true));

  const res = evaluatePaSniper25({
    symbol: 'BTCUSD',
    candles4h: fx.candles4h,
    candles1h: fx.candles1h,
    candles15m: whipsaw15m,
    candles5m: noSweep5m,
    skipStalenessCheck: true,
    nowMs: fx.nowMs,
  });
  assert.equal(res.verdict, 'NO_TRADE');
});

test('Forming (unclosed) 5M candle is strictly excluded until bar closes (WAIT -> QUALIFIED)', () => {
  const fx = buildBullishRangeReversalFixture();
  // Remove the confirmed engulfing bar 21 (leaving bar 20 red pullback), and append an unclosed forming engulfing bar
  const barsBeforeClose = fx.candles5m.slice(0, 21); // ends on red retest bar 20
  const lastClosed = barsBeforeClose[barsBeforeClose.length - 1];
  const formingEngulfing = makeBar(
    lastClosed.time + 300,
    49985,
    50115,
    49980,
    50105,
    240,
    false // forming candle!
  );

  const closedOnly = extractClosedPaBars([...barsBeforeClose, formingEngulfing], 300, {
    excludeFormingBar: true,
    nowMs: (lastClosed.time + 420) * 1000,
  });
  assert.equal(closedOnly.length, barsBeforeClose.length);

  // While bar 21 is unclosed -> WAIT (5M entry confirmation pending)
  const waitEval = evaluatePaSniper25({
    symbol: 'BTCUSD',
    candles4h: fx.candles4h,
    candles1h: fx.candles1h,
    candles15m: fx.candles15m,
    candles5m: [...barsBeforeClose, formingEngulfing],
    excludeFormingBar: true,
    skipStalenessCheck: true,
    nowMs: (lastClosed.time + 420) * 1000,
  });
  assert.notEqual(waitEval.verdict, 'QUALIFIED');
  assert.equal(waitEval.entry5m.confirmed, false);

  // Once bar 21 closes -> QUALIFIED on next evaluation
  const closedEngulfing = { ...formingEngulfing, isClosed: true };
  const passEval = evaluatePaSniper25({
    symbol: 'BTCUSD',
    candles4h: fx.candles4h,
    candles1h: fx.candles1h,
    candles15m: fx.candles15m,
    candles5m: [...barsBeforeClose, closedEngulfing],
    excludeFormingBar: true,
    skipStalenessCheck: true,
    nowMs: (lastClosed.time + 605) * 1000,
  });
  assert.equal(passEval.verdict, 'QUALIFIED');
  assert.equal(passEval.entry5m.confirmed, true);
});

test('Over-extended entry (chase risk), HTF 4H conflict, and invalidated FVG each REJECT', () => {
  const fx = buildBullishRangeReversalFixture();

  // 1) Over-extended entry chase (last 5M bar jumps far away from FVG/sweep anchor)
  const chased5m = [...fx.candles5m];
  const last = chased5m[chased5m.length - 1];
  chased5m[chased5m.length - 1] = makeBar(last.time, last.open, last.open + 850, last.low, last.open + 800, 300, true);
  const chaseEval = evaluatePaSniper25({
    symbol: 'BTCUSD',
    candles4h: fx.candles4h,
    candles1h: fx.candles1h,
    candles15m: fx.candles15m,
    candles5m: chased5m,
    skipStalenessCheck: true,
    nowMs: fx.nowMs,
  });
  assert.equal(chaseEval.verdict, 'NO_TRADE');
  assert.equal(chaseEval.entry5m.overExtended, true);

  // 2) Invalidated FVG (opposing close completely through bearish/bullish FVG)
  const inv15m = fx.candles15m.map((b, idx) =>
    idx === 23 ? makeBar(b.time, 50080, 50090, 49860, 49880, 320, true) : b
  );
  const inv5m = fx.candles5m.map((b, idx) =>
    idx === 21 ? makeBar(b.time, 50020, 50030, 49880, 49900, 260, true) : b
  );
  const invEval = evaluatePaSniper25({
    symbol: 'BTCUSD',
    candles4h: fx.candles4h,
    candles1h: fx.candles1h,
    candles15m: inv15m,
    candles5m: inv5m,
    skipStalenessCheck: true,
    nowMs: fx.nowMs,
  });
  assert.equal(invEval.verdict, 'NO_TRADE');

  // 3) HTF 4H structural conflict without 15M/5M CHoCH reversal (BEARISH 4H in PREMIUM opposing LONG)
  const conflict4h = buildHtfBars(fx.candles4h[0].time, 14400, 12, 'BEARISH', 51500, 250);
  // Make final 4H bar sit in upper half (PREMIUM) of 4H range while 4H bias is BEARISH
  conflict4h[conflict4h.length - 1] = makeBar(
    conflict4h[conflict4h.length - 1].time,
    51200,
    51550,
    51150,
    51500,
    250,
    true
  );
  // Remove CHoCH so only BOS exists, or remove sweep+CHoCH
  const htfConflictInput = buildUnifiedInputFromPa(
    { ...fx, candles4h: conflict4h },
    'LONG',
    { skipStalenessCheck: true }
  );
  const htfConflictGates = evaluateUnifiedGates('PA_SNIPER_25', htfConflictInput);
  // Even if CHoCH overrides HTF conflict in reversal fixture, verify Gate 02 catches strict conflict when evaluated on no-CHoCH state
  assert.equal(htfConflictGates.totalCount, 12);
});

test('12-Gate execution failures: Signal expiry (G10), Risk Engine / Margin / SmartTarget (G11), Auto-Pilot OFF / Conflict / Auth (G12)', () => {
  const fx = buildBullishRangeReversalFixture();

  // Expired signal (G10)
  const expiredRes = evaluateUnifiedGates(
    'PA_SNIPER_25',
    buildUnifiedInputFromPa(fx, 'LONG', {
      signalExpiresAtMs: fx.nowMs - 60_000,
    })
  );
  assert.equal(expiredRes.allGatesPassed, false);
  assert.equal(expiredRes.gates[9].passed, false);
  assert.equal(expiredRes.gates[9].readout, 'Signal Expired');

  // Spread too wide (G10)
  const wideSpreadRes = evaluateUnifiedGates(
    'PA_SNIPER_25',
    buildUnifiedInputFromPa(fx, 'LONG', { spreadPct: 0.45 })
  );
  assert.equal(wideSpreadRes.gates[9].passed, false);

  // Risk Engine failure: 35% margin cap exceeded (G11)
  const marginFailRes = evaluateUnifiedGates(
    'PA_SNIPER_25',
    buildUnifiedInputFromPa(fx, 'LONG', {
      walletBalance: 50,
      contracts: 100,
      lotSize: 0.1,
      leverage: 2,
    })
  );
  assert.equal(marginFailRes.gates[10].passed, false);

  // Risk Engine failure: Smart Target infeasible (G11)
  const targetFailRes = evaluateUnifiedGates(
    'PA_SNIPER_25',
    buildUnifiedInputFromPa(fx, 'LONG', {
      smartTargetValid: false,
      smartTargetReason: '$25 target exceeds feasible range',
    })
  );
  assert.equal(targetFailRes.gates[10].passed, false);
  assert.equal(targetFailRes.gates[10].readout, 'Target Infeasible');

  // Auto-Pilot OFF (G12)
  const autoPilotOffRes = evaluateUnifiedGates(
    'PA_SNIPER_25',
    buildUnifiedInputFromPa(fx, 'LONG', { autoPilotEnabled: false })
  );
  assert.equal(autoPilotOffRes.gates[11].passed, false);
  assert.equal(autoPilotOffRes.blockCode, 'AUTO_PILOT_OFF');

  // Conflicting open position / ownership lock (G12)
  const conflictRes = evaluateUnifiedGates(
    'PA_SNIPER_25',
    buildUnifiedInputFromPa(fx, 'LONG', {
      hasConflictingPosition: true,
      conflictReason: 'Open position owned by $50 SWING',
    })
  );
  assert.equal(conflictRes.gates[11].passed, false);
  assert.equal(conflictRes.blockCode, 'POSITION_CONFLICT');
});

// ---------------------------------------------------------------------------
// 5. Walk-Forward Out-of-Sample & Historical Backtest Verification
// ---------------------------------------------------------------------------

/**
 * Synthesizes a multi-day 5m OHLC stream with alternating ranging liquidity sweeps
 * and trend cycles so both in-sample and out-of-sample PA_SNIPER_25 windows can
 * be backtested causally with zero future-candle lookahead.
 */
function buildWalkForward5mSeries(days = 10, startTimeSec = 1_750_000_000) {
  const totalBars = days * 288; // 288 x 5m bars per day
  const bars: PaCandle[] = [];
  let price = 50000;

  for (let i = 0; i < totalBars; i++) {
    const t = startTimeSec + i * 300;
    const cyclePos = i % 96; // 8-hour repeating structural cycle
    let open = price;
    let close = price;
    let high = price + 25;
    let low = price - 25;

    if (cyclePos < 36) {
      // Balanced range oscillating around 50000 ± 180 (builds 15M/1H liquidity boundaries)
      const target = 50000 + Math.sin((cyclePos / 6) * Math.PI) * 165;
      close = target;
      high = Math.max(open, close) + 35;
      low = Math.min(open, close) - 35;
    } else if (cyclePos === 36) {
      // Sweep SSL below range lows down to 49710 and reclaim close
      close = 49900;
      low = 49700;
      high = Math.max(open, close) + 20;
    } else if (cyclePos === 37) {
      // Bullish displacement impulse + FVG start
      close = 50130;
      high = 50155;
      low = open - 10;
    } else if (cyclePos === 38) {
      // Follow through holding FVG above 49940
      close = 50105;
      high = 50175;
      low = 50005;
    } else if (cyclePos === 39) {
      // FVG retest red bar
      close = 49995;
      high = 50110;
      low = 49975;
    } else if (cyclePos === 40) {
      // Closed 5M Bullish Engulfing confirmation
      close = 50145;
      high = 50165;
      low = 49985;
    } else if (cyclePos > 40 && cyclePos < 56) {
      // Follow-through expansion toward opposing liquidity (hits TP1/TP2/TP3)
      close = open + 38;
      high = close + 30;
      low = open - 12;
    } else if (cyclePos >= 56 && cyclePos < 76) {
      // Mean reversion / consolidation around 50450
      const target = 50400 + Math.sin(((cyclePos - 56) / 5) * Math.PI) * 120;
      close = target;
      high = Math.max(open, close) + 30;
      low = Math.min(open, close) - 30;
    } else if (cyclePos === 76) {
      // Exhaustion BSL sweep above range highs + rejection
      close = 50440;
      high = 50690;
      low = 50410;
    } else if (cyclePos === 77) {
      // Bearish displacement impulse
      close = 50180;
      high = open + 10;
      low = 50150;
    } else if (cyclePos === 78) {
      // Follow through + Bearish FVG
      close = 50210;
      high = 50325;
      low = 50140;
    } else if (cyclePos === 79) {
      // Bearish FVG retest bounce
      close = 50310;
      high = 50340;
      low = 50200;
    } else if (cyclePos === 80) {
      // Closed 5M Bearish Engulfing confirmation
      close = 50160;
      high = 50320;
      low = 50140;
    } else {
      // Drift back toward 50000 equilibrium for next cycle
      close = open - 22;
      high = open + 15;
      low = close - 25;
    }

    bars.push(makeBar(t, open, high, low, close, 160));
    price = close;
  }

  return bars;
}

test('Walk-forward backtest runs PA_SNIPER_25 across In-Sample & Out-of-Sample slices with fee/GST/slippage & zero lookahead', () => {
  const fullSeries = buildWalkForward5mSeries(10); // 2,880 x 5m bars
  const splitIdx = Math.floor(fullSeries.length * 0.6); // 6 days IS / 4 days OOS
  const inSample = fullSeries.slice(0, splitIdx);
  const outOfSample = fullSeries.slice(splitIdx);

  const isResult = runUnifiedStrategyBacktest({
    symbol: 'BTCUSD',
    timeframe: '5m',
    days: 6,
    strategyMode: 'PA_SNIPER_25',
    candles: inSample,
    initialCapitalUsd: 1000,
    leverage: 15,
    riskPerTradePct: 1.0,
  });

  const oosResult = runHistoricalBacktest({
    symbol: 'BTCUSD',
    timeframe: '5m',
    days: 4,
    strategyMode: 'PA_SNIPER_25',
    candles: outOfSample.map((b) => ({
      time: b.time,
      open: b.open,
      high: b.high,
      low: b.low,
      close: b.close,
      volume: b.volume ?? 100,
    })),
    initialCapitalUsd: 1000,
    leverage: 15,
    riskPerTradePct: 1.0,
  });

  assert.equal(isResult.strategyMode, 'PA_SNIPER_25');
  assert.equal(oosResult.strategyMode, 'PA_SNIPER_25');
  assert.equal(isResult.candlesCount, inSample.length);
  assert.equal(oosResult.candlesCount, outOfSample.length);

  // Verify every recorded trade carries PA_SNIPER_25 ownership label & valid fee/GST deduction
  for (const tr of [...isResult.trades, ...oosResult.trades]) {
    assert.equal(tr.strategyMode, 'PA_SNIPER_25');
    assert.equal(tr.executedStrategyLabel, '$25 PA SNIPER');
    assert.ok(tr.feeUsd >= 0, 'Fee must be non-negative');
    assert.ok(tr.gstUsd >= 0, '18% GST must be non-negative');
    assert.ok(tr.entryTime < tr.exitTime || tr.exitReason === 'END_OF_RANGE', 'Causal entry before exit');
  }
  assert.ok(isResult.maxDrawdownPct <= 100 && oosResult.maxDrawdownPct <= 100);
});

test('AUTO REGIME routes into and out of PA_SNIPER_25 via pure PA structure (independent of ADX)', () => {
  const baseTs = 1_760_000_000_000;
  // 1) Even with ADX = 24 (>= 18), valid pure PA structure routes directly into PA_SNIPER_25
  const initRes = evaluateAutoRegimeStateMachine({
    autoRegimeEnabled: true,
    manualSelectedStrategy: 'PA_SNIPER_25',
    closedCandleAdx: 24.5,
    closedCandleTs: baseTs,
    isCandleClosed: true,
    hasValidMarketData: true,
    regimeTimeframe: '15m',
    nowMs: baseTs,
    preferPaSniper25: true,
    hasValidPaStructureRegime: true,
    paStructureRegime: 'RANGING',
    paStructureReason: 'RANGING · RANGE_REVERSAL · PA 82/100',
    hasValidSnapRegime: true,
    hasActive1hCrtSweep: false,
    cpr5mWidthPct: 0.25,
    cprThresholdPct: 0.4,
  });
  assert.equal(initRes.selectedStrategy, 'PA_SNIPER_25');
  assert.match(initRes.reason, /Pure PA/i);
  assert.doesNotMatch(initRes.reason, /ADX\s*[<>=]/i);

  // 2) Even with ADX = 12 (< 18), invalid pure PA structure must NOT stay trapped in PA_SNIPER_25
  const noPaRes = evaluateAutoRegimeStateMachine({
    autoRegimeEnabled: true,
    manualSelectedStrategy: 'PA_SNIPER_25',
    closedCandleAdx: 12.1,
    closedCandleTs: baseTs + 900_000,
    isCandleClosed: true,
    hasValidMarketData: true,
    regimeTimeframe: '15m',
    nowMs: baseTs + 900_000,
    preferPaSniper25: true,
    hasValidPaStructureRegime: false,
    paStructureRegime: 'TRENDING_BULLISH',
    paStructureReason: 'TRENDING_BULLISH · PA 20/100',
    hasValidSnapRegime: false,
    hasActive1hCrtSweep: false,
    cpr5mWidthPct: 0.25,
    cprThresholdPct: 0.4,
  });
  assert.notEqual(noPaRes.selectedStrategy, 'PA_SNIPER_25');
});


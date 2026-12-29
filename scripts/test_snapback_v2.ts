import assert from 'assert';
import { evaluateSnapbackV2Regime } from '../src/utils/snapbackV2Regime';
import { evaluateCamarillaSnapback25 } from '../src/utils/aiMatrixEngine';
import { selectRegimeForGateEngine } from '../src/utils/executionPipeline';

function makeBar(i: number, open: number, high: number, low: number, close: number) {
  return {
    time: 1700000000 + i * 300,
    open,
    high,
    low,
    close,
    volume: 100,
  };
}

function runSuite() {
  const results: Array<{ id: string; name: string; pass: boolean; detail: string }> = [];
  const check = (id: string, name: string, fn: () => string) => {
    try {
      const detail = fn();
      results.push({ id, name, pass: true, detail });
    } catch (err: any) {
      results.push({ id, name, pass: false, detail: err?.message || String(err) });
    }
  };

  // Helper baseline neutral 25 bars around 80,000
  const baseBars = Array.from({ length: 25 }, (_, i) =>
    makeBar(i, 80000 + (i % 2 === 0 ? 10 : -10), 80120, 79880, 80000 + (i % 2 === 0 ? -10 : 10))
  );
  const baseRsi = Array.from({ length: 25 }, () => 50);

  // TEST A — Sideways Market LONG (ADX < 18, L3 rejection, RSI 30, bullish confirm)
  check('TEST A', 'Sideways Market LONG (ADX < 18, L3, RSI 30)', () => {
    const res = evaluateSnapbackV2Regime({
      symbol: 'BTCUSD',
      closedCandles5m: baseBars,
      rsiSeries5m: [...baseRsi.slice(0, -1), 30],
      adx14: 14.5,
      atr14_5m: 150,
      l3: 79900,
      h3: 80300,
      rangeReversal: {
        filtersPassed: true,
        direction: 'LONG',
        zoneMatched: 'L3',
        pattern: 'PIN+',
        rsi5m: 30,
        stopLoss: 79700,
        entryPrice: 80000,
        rrAfterCostsPassed: true,
        rejectionReasons: [],
      },
    });
    assert.strictEqual(res.operatingRegime, 'RANGE_REVERSAL');
    assert.strictEqual(res.pathway, 'REGIME_A_RANGE_REVERSAL');
    assert.strictEqual(res.direction, 'LONG');
    assert.strictEqual(res.entryApproved, true);
    assert(res.logs.some((l) => l.type === 'RANGE_REVERSAL_SIGNAL'));
    assert(res.logs.some((l) => l.type === 'ENTRY_APPROVED'));
    return `Regime=${res.operatingRegimeLabel}, Dir=${res.direction}, Approved=${res.entryApproved}`;
  });

  // TEST B — Sideways Market SHORT (ADX < 18, H3 rejection, RSI 70, bearish confirm)
  check('TEST B', 'Sideways Market SHORT (ADX < 18, H3, RSI 70)', () => {
    const res = evaluateSnapbackV2Regime({
      symbol: 'BTCUSD',
      closedCandles5m: baseBars,
      rsiSeries5m: [...baseRsi.slice(0, -1), 70],
      adx14: 15.2,
      atr14_5m: 150,
      l3: 79700,
      h3: 80100,
      rangeReversal: {
        filtersPassed: true,
        direction: 'SHORT',
        zoneMatched: 'H3',
        pattern: 'ENG-',
        rsi5m: 70,
        stopLoss: 80300,
        entryPrice: 80000,
        rrAfterCostsPassed: true,
        rejectionReasons: [],
      },
    });
    assert.strictEqual(res.operatingRegime, 'RANGE_REVERSAL');
    assert.strictEqual(res.direction, 'SHORT');
    assert.strictEqual(res.entryApproved, true);
    return `Regime=${res.operatingRegimeLabel}, Dir=${res.direction}, Approved=${res.entryApproved}`;
  });

  // Helper: build bullish trend leading to a swing-high sweep -> bearish displacement -> bearish CHoCH
  const buildBullExhaustionBars = () => {
    const bars: ReturnType<typeof makeBar>[] = [];
    const prices = [
      [100, 101, 99.5, 100.5],
      [100.5, 101.5, 100, 101],
      [101, 102, 100.5, 101.5],
      [101.5, 102.2, 101, 101.8],
      [101.8, 103.5, 101.5, 102.8], // pivot high ~103.5 (idx 4)
      [102.8, 103.0, 101.8, 102.0],
      [102.0, 102.4, 101.2, 101.5], // pivot low ~101.2 (idx 6)
      [101.5, 102.5, 101.4, 102.3],
      [102.3, 103.2, 102.1, 103.0],
      [103.0, 104.2, 102.8, 104.0], // higher high ~104.2 (idx 9)
      [104.0, 104.1, 102.6, 102.9],
      [102.9, 103.1, 102.3, 102.5], // HL ~102.3 (idx 11)
      [102.5, 103.4, 102.4, 103.2],
      [103.2, 104.0, 103.1, 103.8],
      [103.8, 104.5, 103.6, 104.3], // build up
      [104.3, 104.6, 103.9, 104.1],
      [104.1, 104.8, 103.8, 104.2], // idx 16
      [104.2, 106.0, 104.0, 103.6], // idx 17: sweep above 104.8 & close back below 104.8 (rejected)
      [103.6, 103.7, 101.8, 102.0], // idx 18: bearish displacement & CHoCH below HL 102.3
      [102.0, 102.1, 101.2, 101.4], // idx 19: confirmed bearish close below HL
    ];
    for (let i = 0; i < prices.length; i++) {
      bars.push(makeBar(i, prices[i][0], prices[i][1], prices[i][2], prices[i][3]));
    }
    return bars;
  };

  // TEST C — Bullish Trend Exhaustion -> SHORT
  check('TEST C', 'Bullish Trend Exhaustion SHORT (ADX > 25, sweep+disp+CHoCH)', () => {
    const bars = buildBullExhaustionBars();
    const rsiSeries = bars.map((_, i) => (i === 17 ? 72 : i === 9 ? 75 : i >= 18 ? 67 : 58));
    const res = evaluateSnapbackV2Regime({
      symbol: 'ETHUSD',
      closedCandles5m: bars,
      rsiSeries5m: rsiSeries,
      adx14: 28.4,
      atr14_5m: 0.9,
      l3: 100.0,
      h3: 105.0,
      maxStopDistancePct: 6.0,
      rangeReversal: {
        filtersPassed: false,
        direction: 'SHORT',
        zoneMatched: 'H3',
        pattern: 'PIN-',
        rsi5m: 67,
        stopLoss: 106.5,
        entryPrice: 101.4,
        rrAfterCostsPassed: true,
        rejectionReasons: ['ADX >= 18'],
      },
    });
    assert.strictEqual(res.operatingRegime, 'TREND_EXHAUSTION');
    assert.strictEqual(res.liquiditySweep.detected, true);
    assert.strictEqual(res.displacement.confirmed, true);
    assert.strictEqual(res.choch.confirmed, true);
    assert.strictEqual(res.pathway, 'REGIME_B_TREND_EXHAUSTION');
    assert.strictEqual(res.direction, 'SHORT');
    assert.strictEqual(res.entryApproved, true);
    assert(res.logs.some((l) => l.type === 'TREND_EXHAUSTION_SIGNAL'));
    return `Sweep=${res.liquiditySweep.sweptLevel?.toFixed(1)}, CHoCH=${res.choch.brokenLevel?.toFixed(1)}, SL=${res.invalidationStopLoss?.toFixed(2)}`;
  });

  // TEST D — Bearish Trend Exhaustion -> LONG (mirror of C)
  check('TEST D', 'Bearish Trend Exhaustion LONG (ADX > 25, sweep+disp+CHoCH)', () => {
    const bull = buildBullExhaustionBars();
    const bear = bull.map((b) => makeBar((b.time - 1700000000) / 300, 200 - b.open, 200 - b.low, 200 - b.high, 200 - b.close));
    const rsiSeries = bear.map((_, i) => (i === 17 ? 28 : i === 9 ? 25 : i >= 18 ? 33 : 42));
    const res = evaluateSnapbackV2Regime({
      symbol: 'ETHUSD',
      closedCandles5m: bear,
      rsiSeries5m: rsiSeries,
      adx14: 29.1,
      atr14_5m: 0.9,
      l3: 95.0,
      h3: 100.0,
      maxStopDistancePct: 6.0,
      rangeReversal: {
        filtersPassed: false,
        direction: 'LONG',
        zoneMatched: 'L3',
        pattern: 'PIN+',
        rsi5m: 33,
        stopLoss: 93.5,
        entryPrice: 98.6,
        rrAfterCostsPassed: true,
        rejectionReasons: ['ADX >= 18'],
      },
    });
    assert.strictEqual(res.operatingRegime, 'TREND_EXHAUSTION');
    assert.strictEqual(res.liquiditySweep.detected, true);
    assert.strictEqual(res.displacement.confirmed, true);
    assert.strictEqual(res.choch.confirmed, true);
    assert.strictEqual(res.pathway, 'REGIME_B_TREND_EXHAUSTION');
    assert.strictEqual(res.direction, 'LONG');
    assert.strictEqual(res.entryApproved, true);
    return `Sweep=${res.liquiditySweep.sweptLevel?.toFixed(1)}, CHoCH=${res.choch.brokenLevel?.toFixed(1)}, SL=${res.invalidationStopLoss?.toFixed(2)}`;
  });

  // TEST E — Strong Bullish Continuation (ordinary bearish pullback without sweep/CHoCH -> SHORT BLOCKED)
  check('TEST E', 'Strong Bullish Continuation SHORT BLOCKED', () => {
    const bars = Array.from({ length: 22 }, (_, i) =>
      makeBar(i, 100 + i * 0.5, 100.8 + i * 0.5, 99.8 + i * 0.5, 100.4 + i * 0.5)
    );
    // Ordinary small pullback bar at end
    bars.push(makeBar(22, 111.4, 111.5, 110.9, 111.0));
    const res = evaluateSnapbackV2Regime({
      symbol: 'BTCUSD',
      closedCandles5m: bars,
      rsiSeries5m: bars.map(() => 64),
      adx14: 31.2,
      atr14_5m: 0.9,
      l3: 108,
      h3: 112,
      rangeReversal: {
        filtersPassed: false,
        direction: 'SHORT',
        zoneMatched: 'H3',
        pattern: 'NONE',
        rsi5m: 64,
        stopLoss: 112.5,
        entryPrice: 111.0,
        rrAfterCostsPassed: true,
        rejectionReasons: ['ADX >= 18'],
      },
    });
    assert.strictEqual(res.entryApproved, false);
    assert.strictEqual(res.countertrendBlocked, true);
    assert(res.logs.some((l) => l.type === 'COUNTERTREND_BLOCKED'));
    return `CountertrendBlocked=${res.countertrendBlocked}, Reason=${res.blockReason}`;
  });

  // TEST F — Strong Bearish Continuation (ordinary bullish pullback without sweep/CHoCH -> LONG BLOCKED)
  check('TEST F', 'Strong Bearish Continuation LONG BLOCKED', () => {
    const bars = Array.from({ length: 22 }, (_, i) =>
      makeBar(i, 120 - i * 0.5, 120.4 - i * 0.5, 119.3 - i * 0.5, 119.6 - i * 0.5)
    );
    bars.push(makeBar(22, 108.6, 109.1, 108.5, 109.0));
    const res = evaluateSnapbackV2Regime({
      symbol: 'BTCUSD',
      closedCandles5m: bars,
      rsiSeries5m: bars.map(() => 36),
      adx14: 30.5,
      atr14_5m: 0.9,
      l3: 108,
      h3: 112,
      rangeReversal: {
        filtersPassed: false,
        direction: 'LONG',
        zoneMatched: 'L3',
        pattern: 'NONE',
        rsi5m: 36,
        stopLoss: 107.5,
        entryPrice: 109.0,
        rrAfterCostsPassed: true,
        rejectionReasons: ['ADX >= 18'],
      },
    });
    assert.strictEqual(res.entryApproved, false);
    assert.strictEqual(res.countertrendBlocked, true);
    assert(res.logs.some((l) => l.type === 'COUNTERTREND_BLOCKED'));
    return `CountertrendBlocked=${res.countertrendBlocked}`;
  });

  // TEST G — Transition (ADX 18–25, no qualified setup -> WAIT / NO TRADE)
  check('TEST G', 'Transition Regime (18 <= ADX < 25) WAIT / NO TRADE', () => {
    const res = evaluateSnapbackV2Regime({
      symbol: 'SOLUSD',
      closedCandles5m: baseBars,
      rsiSeries5m: baseRsi,
      adx14: 21.5,
      atr14_5m: 140,
      l3: 79800,
      h3: 80200,
      rangeReversal: {
        filtersPassed: false,
        direction: 'LONG',
        zoneMatched: 'L3',
        pattern: 'NONE',
        rsi5m: 50,
        stopLoss: 79600,
        entryPrice: 80000,
        rrAfterCostsPassed: false,
        rejectionReasons: ['ADX >= 18'],
      },
    });
    assert.strictEqual(res.operatingRegime, 'TRANSITION_WAIT');
    assert.strictEqual(res.entryApproved, false);
    assert(res.logs.some((l) => l.type === 'TRANSITION_WAIT'));
    return `Regime=${res.operatingRegimeLabel}, Approved=${res.entryApproved}`;
  });

  // TEST H — High Volatility -> NEW ENTRY BLOCKED
  check('TEST H', 'High Volatility Blocks New Entries', () => {
    const shockBars = [
      ...baseBars.slice(0, -1),
      makeBar(24, 80000, 81500, 79500, 80100), // massive 2000 range vs 150 ATR
    ];
    const res = evaluateSnapbackV2Regime({
      symbol: 'BTCUSD',
      closedCandles5m: shockBars,
      rsiSeries5m: baseRsi,
      adx14: 15.0,
      atr14_5m: 150,
      l3: 79800,
      h3: 80200,
      rangeReversal: {
        filtersPassed: true,
        direction: 'LONG',
        zoneMatched: 'L3',
        pattern: 'PIN+',
        rsi5m: 30,
        stopLoss: 79500,
        entryPrice: 80100,
        rrAfterCostsPassed: true,
        rejectionReasons: [],
      },
    });
    assert.strictEqual(res.operatingRegime, 'HIGH_VOLATILITY_NO_TRADE');
    assert.strictEqual(res.volatilityBlocked, true);
    assert.strictEqual(res.entryApproved, false);
    assert(res.logs.some((l) => l.type === 'VOLATILITY_BLOCKED'));
    return `Regime=${res.operatingRegimeLabel}, barRange/ATR=${res.volatility.barRangeToAtrRatio}`;
  });

  // TEST I — Live/Paper Parity (identical market data produces identical signals/calcs)
  check('TEST I', 'Live/Paper Parity & Deterministic Replay', () => {
    const r1 = evaluateCamarillaSnapback25({
      symbol: 'BTCUSD',
      markPrice: 80000,
      candles5m: baseBars,
      adx14: 15.5,
      l3: 79900,
      l4: 79700,
      pdl: 79600,
      h3: 80200,
      h4: 80400,
      pdh: 80500,
      centralPivot: 80050,
      useLastClosedBar: true,
    });
    const r2 = evaluateCamarillaSnapback25({
      symbol: 'BTCUSD',
      markPrice: 80000,
      candles5m: baseBars,
      adx14: 15.5,
      l3: 79900,
      l4: 79700,
      pdl: 79600,
      h3: 80200,
      h4: 80400,
      pdh: 80500,
      centralPivot: 80050,
      useLastClosedBar: true,
    });
    assert.strictEqual(r1.direction, r2.direction);
    assert.strictEqual(r1.isValid, r2.isValid);
    assert.strictEqual(r1.stopLoss, r2.stopLoss);
    assert.strictEqual(r1.snapbackV2?.operatingRegime, r2.snapbackV2?.operatingRegime);
    assert.strictEqual(r1.snapbackV2?.entryApproved, r2.snapbackV2?.entryApproved);
    return `Parity OK: Regime=${r1.snapbackV2?.operatingRegimeLabel}, SL=${r1.stopLoss}`;
  });

  // Regression: Auto-Regime Routing still routes ADX < 18 -> $25 SNAP, >= 18 -> $15 MICRO / $50 SWING
  check('REGR 1', 'AUTO REGIME Routing Intact', () => {
    const low = selectRegimeForGateEngine({ adx14: 14 });
    const mid = selectRegimeForGateEngine({ adx14: 21, cpr5mWidthPct: 0.12 });
    const high = selectRegimeForGateEngine({ adx14: 28, cpr5mWidthPct: 0.3, is15mMtfAligned: true });
    assert.strictEqual(low.badge, '$25 SNAP');
    assert.strictEqual(mid.badge, '$15 MICRO');
    assert.strictEqual(high.badge, '$50 SWING');
    return `ADX 14->${low.badge}, ADX 21->${mid.badge}, ADX 28->${high.badge}`;
  });

  // Regression: Missing data cleanly rejected
  check('REGR 2', 'Missing Indicator Data Fails Closed', () => {
    const res = evaluateSnapbackV2Regime({
      symbol: 'BTCUSD',
      closedCandles5m: baseBars,
      rsiSeries5m: baseRsi,
      adx14: 0,
      atr14_5m: 150,
      l3: 79800,
      h3: 80200,
      rangeReversal: {
        filtersPassed: true,
        direction: 'LONG',
        zoneMatched: 'L3',
        pattern: 'PIN+',
        rsi5m: 30,
        stopLoss: 79600,
        entryPrice: 80000,
        rrAfterCostsPassed: true,
        rejectionReasons: [],
      },
    });
    assert.strictEqual(res.entryApproved, false);
    assert(res.logs.some((l) => l.type === 'ENTRY_REJECTED'));
    return `Rejected: ${res.blockReason}`;
  });

  let failed = 0;
  for (const r of results) {
    console.log(`${r.pass ? 'PASS' : 'FAIL'} [${r.id}] ${r.name} — ${r.detail}`);
    if (!r.pass) failed++;
  }
  console.log(`\nSummary: ${results.length - failed}/${results.length} passed.`);
  if (failed > 0) process.exit(1);
}

runSuite();

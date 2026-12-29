import assert from 'node:assert/strict';
import {
  calculateProfitLadder,
  computeInitialRiskSnapshot,
  computeDynamicFeeBufferedBreakeven,
  computeFeeAdjustedBreakeven,
  computeMonotonicLockedStopLoss,
  computeStrategyTargetLadderLevels,
  computeClosed5mEmaAtr,
  evaluateFullPositionRatchet,
  evaluateHybridRunnerStep4,
  buildStageSizingPlans,
  getPairSpec,
} from '../src/utils/profitLadder';

let passed = 0;
function test(name: string, fn: () => void) {
  try {
    fn();
    passed += 1;
    console.log(`  PASS: ${name}`);
  } catch (err) {
    console.error(`  FAIL: ${name}`);
    throw err;
  }
}

console.log('Running Profit Ladder & Full-Position Ratchet Engine Tests (LONG & SHORT)...');

// ---------------------------------------------------------------------------
// 1. EXACT SHORT REFERENCE EXAMPLE
// Entry: $45,108.50 | 1R: $126.50 | Initial SL: $45,235.00
// +0.75R Lock: $45,013.75 | +1R: $44,982.00 | TP1: $44,918.75 | TP2: $44,792.25 | TP3: $44,665.75
// ---------------------------------------------------------------------------
test('SHORT exact reference snapshot & ladder levels (tickSize = 0.25)', () => {
  const snap = computeInitialRiskSnapshot({
    side: 'SHORT',
    entryPrice: 45108.50,
    initialStopLoss: 45235.00,
    tickSize: 0.25,
  });

  assert.equal(snap.entryPrice, 45108.50);
  assert.equal(snap.initialStopLoss, 45235.00);
  assert.equal(snap.initialRiskDistance, 126.50);
  assert.equal(snap.step1LockPrice, 45013.75); // 45108.50 - 0.75*126.50 = 45013.625 -> tick 0.25 -> 45013.75
  assert.equal(snap.oneRPrice, 44982.00);
  assert.equal(snap.tp1, 44918.75);
  assert.equal(snap.tp2, 44855.50); // 45108.50 - 2.0*126.50
  assert.equal(snap.tp3, 44729.00); // 45108.50 - 3.0*126.50

  const ladder = calculateProfitLadder({
    side: 'SHORT',
    entryPrice: 45108.50,
    initialStopLoss: 45235.00,
    stopLoss: 45235.00,
    activeStopLoss: 45235.00,
    markPrice: 45050.00,
    size: 0.1,
    contracts: 100,
    tickSize: 0.25,
    strategyType: 'PERP_STANDARD_50',
    isTradeActive: true,
  });

  const expectedLevels = computeStrategyTargetLadderLevels({
    side: 'SHORT',
    entryPrice: 45108.50,
    initialStopLoss: 45235.00,
    contracts: 100,
    strategyType: 'PERP_STANDARD_50',
    tickSize: 0.25,
  });

  assert.equal(ladder.entryPrice, 45108.50);
  assert.equal(ladder.initialStopLoss, 45235.00);
  assert.equal(ladder.activeStopLoss, 45235.00);
  assert.equal(ladder.initialRiskDistance, 126.50);
  assert.equal(ladder.oneRPrice, expectedLevels.oneRPrice);
  assert.equal(ladder.tp1, expectedLevels.tp1);
  assert.equal(ladder.tp2, expectedLevels.tp2);
  assert.equal(ladder.tp3, expectedLevels.tp3);
  assert.equal(ladder.currentStage, 'INITIAL');
  assert.equal(ladder.protectedProfitFloorPrice, 45235.00);
  assert.equal(ladder.protectedProfitFloorR, -1);
  assert.ok(ladder.protectedProfitFloorUsd < -12.65, `Expected net loss < -$12.65 after fees, got ${ladder.protectedProfitFloorUsd}`);
  // Step 04 reference floor MUST equal actual TP3 (NOT TP2!)
  assert.equal(ladder.runnerFloorPrice, ladder.tp3);
  assert.equal(ladder.steps[3].referenceFloorPrice, ladder.tp3);
  assert.notEqual(ladder.steps[3].referenceFloorPrice, ladder.tp2);
});

// ---------------------------------------------------------------------------
// 2. EXCHANGE TICK-SIZE ROUNDING (BTCUSD 0.5, ETHUSD 0.05, SOLUSD 0.01, XRPUSD 0.0001)
// ---------------------------------------------------------------------------
test('SHORT & LONG exchange tick-size rounding across Delta pairs', () => {
  const btcShort = computeInitialRiskSnapshot({
    side: 'SHORT',
    symbol: 'BTCUSD',
    entryPrice: 45108.50,
    initialStopLoss: 45235.00,
  });
  const btcTick = getPairSpec('BTCUSD').tickSize;
  assert.equal(btcTick, 0.5);
  assert.equal(btcShort.initialRiskDistance, 126.5);
  assert.equal(btcShort.oneRPrice, 44982.0);
  assert.equal(btcShort.tp1, 44919.0);
  assert.equal(btcShort.tp2, 44855.5);
  assert.equal(btcShort.tp3, 44729.0);
  assert.ok(
    btcShort.initialStopLoss > btcShort.entryPrice &&
      btcShort.entryPrice > btcShort.step1LockPrice &&
      btcShort.step1LockPrice > btcShort.oneRPrice &&
      btcShort.oneRPrice > btcShort.tp1 &&
      btcShort.tp1 > btcShort.tp2 &&
      btcShort.tp2 > btcShort.tp3
  );

  const cases: Array<{ symbol: string; side: 'LONG' | 'SHORT'; entry: number; sl: number }> = [
    { symbol: 'ETHUSD', side: 'LONG', entry: 2510.25, sl: 2495.10 },
    { symbol: 'SOLUSD', side: 'SHORT', entry: 142.37, sl: 144.12 },
    { symbol: 'XRPUSD', side: 'LONG', entry: 0.6124, sl: 0.6041 },
  ];

  for (const c of cases) {
    const tick = getPairSpec(c.symbol).tickSize;
    const s = computeInitialRiskSnapshot({
      side: c.side,
      symbol: c.symbol,
      entryPrice: c.entry,
      initialStopLoss: c.sl,
    });
    for (const px of [s.entryPrice, s.initialStopLoss, s.step1LockPrice, s.oneRPrice, s.tp1, s.tp2, s.tp3]) {
      const rem = Math.abs(px / tick - Math.round(px / tick));
      assert.ok(rem < 1e-6, `${c.symbol} price ${px} not aligned to tick ${tick}`);
    }
    if (c.side === 'LONG') {
      assert.ok(
        s.initialStopLoss < s.entryPrice &&
          s.entryPrice < s.step1LockPrice &&
          s.step1LockPrice < s.oneRPrice &&
          s.oneRPrice < s.tp1 &&
          s.tp1 < s.tp2 &&
          s.tp2 < s.tp3
      );
    } else {
      assert.ok(
        s.initialStopLoss > s.entryPrice &&
          s.entryPrice > s.step1LockPrice &&
          s.step1LockPrice > s.oneRPrice &&
          s.oneRPrice > s.tp1 &&
          s.tp1 > s.tp2 &&
          s.tp2 > s.tp3
      );
    }
  }
});

// ---------------------------------------------------------------------------
// 3. SYMMETRIC LONG REFERENCE CALCULATION
// ---------------------------------------------------------------------------
test('LONG exact calculation (net profit target model) & Step 04 TP3 floor', () => {
  const expectedLevels = computeStrategyTargetLadderLevels({
    side: 'LONG',
    entryPrice: 45108.50,
    initialStopLoss: 44982.00,
    contracts: 100,
    strategyType: 'PERP_STANDARD_50',
    tickSize: 0.25,
  });

  const ladder = calculateProfitLadder({
    side: 'LONG',
    entryPrice: 45108.50,
    initialStopLoss: 44982.00,
    stopLoss: 44982.00,
    activeStopLoss: 44982.00,
    markPrice: 45180.00,
    size: 0.1,
    contracts: 100,
    tickSize: 0.25,
    strategyType: 'PERP_STANDARD_50',
    isTradeActive: true,
  });

  assert.equal(ladder.entryPrice, 45108.50);
  assert.equal(ladder.initialStopLoss, 44982.00);
  assert.equal(ladder.activeStopLoss, 44982.00);
  assert.equal(ladder.initialRiskDistance, 126.50);
  assert.equal(ladder.oneRPrice, expectedLevels.oneRPrice);
  assert.equal(ladder.tp1, expectedLevels.tp1);
  assert.equal(ladder.tp2, expectedLevels.tp2);
  assert.equal(ladder.tp3, expectedLevels.tp3);
  assert.equal(ladder.protectedProfitFloorPrice, 44982.00);
  assert.equal(ladder.protectedProfitFloorR, -1);
  assert.equal(ladder.runnerFloorPrice, ladder.tp3);
  assert.equal(ladder.steps[3].referenceFloorPrice, ladder.tp3);
});

// ---------------------------------------------------------------------------
// 4. FULL-POSITION RATCHET MODEL — ZERO AUTOMATIC PARTIAL EXITS (1, 2, 3, 5, 10 CONTRACTS)
// ---------------------------------------------------------------------------
test('Full-Position Ratchet keeps 100% open across contract quantities 1, 2, 3, 5, 10 (no auto partial exits)', () => {
  const quantities = [1, 2, 3, 5, 10];
  for (const qty of quantities) {
    const plans = buildStageSizingPlans(qty);
    assert.equal(plans.length, 4);
    for (const p of plans) {
      assert.equal(p.closePct, 0, `qty=${qty} must have closePct=0`);
      assert.equal(p.closeContracts, 0, `qty=${qty} must have closeContracts=0`);
    }

    const ladder = calculateProfitLadder({
      side: 'LONG',
      symbol: 'BTCUSD',
      entryPrice: 70000,
      initialStopLoss: 69600,
      stopLoss: 69600,
      markPrice: 70800,
      size: qty * 0.001,
      contracts: qty,
      strategyType: 'PERP_STANDARD_50',
      isTradeActive: true,
    });
    for (const step of ladder.steps) {
      assert.equal(step.closePct, 0, `UI step ${step.stepNumber} for qty=${qty} must have closePct=0`);
      assert.equal(step.closeContracts, 0, `UI step ${step.stepNumber} for qty=${qty} must have closeContracts=0`);
    }

    const evalRes = evaluateFullPositionRatchet({
      side: 'LONG',
      symbol: 'BTCUSD',
      entryPrice: 70000,
      initialStopLoss: 69600,
      currentActiveStopLoss: 69600,
      markPrice: 71100, // +2.75R
      contracts: qty,
    });
    assert.equal(evalRes.autoCloseContracts, 0);
    assert.equal(evalRes.targetProtectedContracts, qty);
  }
});

// ---------------------------------------------------------------------------
// 5. FULL-POSITION RATCHET STAGES — LONG (STEP 00, 01, 02, 03, 04)
// Entry = 70000, Initial SL = 69600 (1R = 400)
// +0.75R = 70300, +1.0R = 70400, TP1 (+1.5R) = 70600, TP2 (+2.5R) = 71000, TP3 (+3.5R) = 71400
// ---------------------------------------------------------------------------
test('LONG Full-Position Ratchet progresses cleanly through STEP 00 -> 01 -> 02 -> 03 -> 04', () => {
  const entry = 70000;
  const initSl = 69600;
  const dynBe = computeDynamicFeeBufferedBreakeven({
    entryPrice: entry,
    side: 'LONG',
    symbol: 'BTCUSD',
  }).breakevenPrice;

  // Before +1.0R: stay at initial SL
  const sInit = evaluateFullPositionRatchet({
    side: 'LONG',
    symbol: 'BTCUSD',
    entryPrice: entry,
    initialStopLoss: initSl,
    currentActiveStopLoss: initSl,
    markPrice: 70350, // +0.875R
    contracts: 5,
  });
  assert.equal(sInit.completedStages.step00Be, false);
  assert.equal(sInit.intendedStopLoss, initSl);
  assert.equal(sInit.shouldUpdateExchangeStop, false);

  // STEP 00 (+1.0R = 70400): move stop to dynamic fee-buffered breakeven
  const s00 = evaluateFullPositionRatchet({
    side: 'LONG',
    symbol: 'BTCUSD',
    entryPrice: entry,
    initialStopLoss: initSl,
    currentActiveStopLoss: initSl,
    markPrice: 70400,
    contracts: 5,
  });
  assert.equal(s00.completedStages.step00Be, true);
  assert.equal(s00.completedStages.step01Tp1, false);
  assert.equal(s00.intendedStopLoss, dynBe);
  assert.ok(s00.intendedStopLoss > entry && s00.intendedStopLoss < 70400);
  assert.equal(s00.shouldUpdateExchangeStop, true);
  assert.equal(s00.autoCloseContracts, 0);

  // STEP 01 (+1.5R = 70600): lock +0.75R (70300)
  const s01 = evaluateFullPositionRatchet({
    side: 'LONG',
    symbol: 'BTCUSD',
    entryPrice: entry,
    initialStopLoss: initSl,
    currentActiveStopLoss: s00.intendedStopLoss,
    markPrice: 70600,
    contracts: 5,
    prevCompletedStages: s00.completedStages,
  });
  assert.equal(s01.completedStages.step01Tp1, true);
  assert.equal(s01.completedStages.step02Tp2, false);
  assert.equal(s01.intendedStopLoss, 70300); // exact +0.75R
  assert.equal(s01.emaTrailActive, false);
  assert.equal(s01.autoCloseContracts, 0);

  // STEP 02 (+2.0R = 70800): lock +1.5R (70600) + activate 5m EMA9+ATR trailing
  const s02 = evaluateFullPositionRatchet({
    side: 'LONG',
    symbol: 'BTCUSD',
    entryPrice: entry,
    initialStopLoss: initSl,
    currentActiveStopLoss: s01.intendedStopLoss,
    markPrice: 70850,
    contracts: 5,
    prevCompletedStages: s01.completedStages,
    closed5mEma9: 70750,
    closed5mAtr: 100, // 70750 - 0.15*100 = 70735 (> 70600 floor, < 70850 mark)
    isNewClosed5mBar: true,
  });
  assert.equal(s02.completedStages.step02Tp2, true);
  assert.equal(s02.emaTrailActive, true);
  assert.equal(s02.profitFloorPrice, 70600);
  assert.equal(s02.emaTrailCandidate, 70735);
  assert.equal(s02.intendedStopLoss, 70735);
  assert.equal(s02.autoCloseContracts, 0);

  // STEP 03 (+3.0R = 71200): lock +2.0R (70800) + trail full position
  const s03 = evaluateFullPositionRatchet({
    side: 'LONG',
    symbol: 'BTCUSD',
    entryPrice: entry,
    initialStopLoss: initSl,
    currentActiveStopLoss: s02.intendedStopLoss,
    markPrice: 71200,
    contracts: 5,
    prevCompletedStages: s02.completedStages,
    closed5mEma9: 70700, // 70700 - 15 = 70685 -> below +2.0R floor (70800), must NOT violate floor!
    closed5mAtr: 100,
    isNewClosed5mBar: true,
  });
  assert.equal(s03.completedStages.step03Tp3, true);
  assert.equal(s03.profitFloorPrice, 70800);
  assert.equal(s03.intendedStopLoss, 70800, 'EMA9 trail must NEVER violate STEP 03 +2.0R profit floor');
  assert.equal(s03.step4ReferenceFloorPrice, 71200); // actual TP3 (+3.0R)

  // STEP 04 (Extended Runner beyond TP3): continue dynamic trailing, NO mandatory exit
  const s04 = evaluateFullPositionRatchet({
    side: 'LONG',
    symbol: 'BTCUSD',
    entryPrice: entry,
    initialStopLoss: initSl,
    currentActiveStopLoss: s03.intendedStopLoss,
    markPrice: 72200, // +5.5R extended runner
    contracts: 5,
    prevCompletedStages: s03.completedStages,
    closed5mEma9: 71800,
    closed5mAtr: 120, // 71800 - 18 = 71782
    isNewClosed5mBar: true,
  });
  assert.equal(s04.completedStages.step04Runner, true);
  assert.equal(s04.highestStepReached, 4);
  assert.equal(s04.intendedStopLoss, 71782);
  assert.equal(s04.step4ReferenceFloorPrice, 71200);
  assert.equal(s04.autoCloseContracts, 0);

  // Verify HybridRunner evaluator has NO mandatory TP or forced opposite-cross exit
  const runnerEval = evaluateHybridRunnerStep4({
    side: 'LONG',
    entryPrice: entry,
    tp2: 71000,
    tp3: 71400,
    currentActiveSl: 71782,
    markPrice: 72100,
    tp3Hit: true,
    ema9_5m: 71700,
    ema21_5m: 71850, // opposite cross below ema21
    atr5m: 120,
    isNewClosed5mBar: true,
  });
  assert.equal(runnerEval.shouldExitRunner, false, 'Extended runner must NOT force-exit on opposite cross; stop protects exit');
  assert.equal(runnerEval.nextActiveSl, 71782, 'Must NEVER loosen stop from 71782 down to 71682');
});

// ---------------------------------------------------------------------------
// 6. FULL-POSITION RATCHET STAGES — SHORT (STEP 00, 01, 02, 03, 04)
// Entry = 70000, Initial SL = 70400 (1R = 400)
// +0.75R = 69700, +1.0R = 69600, TP1 (+1.5R) = 69400, TP2 (+2.5R) = 69000, TP3 (+3.5R) = 68600
// ---------------------------------------------------------------------------
test('SHORT Full-Position Ratchet progresses cleanly through STEP 00 -> 01 -> 02 -> 03 -> 04', () => {
  const entry = 70000;
  const initSl = 70400;
  const dynBe = computeDynamicFeeBufferedBreakeven({
    entryPrice: entry,
    side: 'SHORT',
    symbol: 'BTCUSD',
  }).breakevenPrice;

  // STEP 00 (+1.0R = 69600)
  const s00 = evaluateFullPositionRatchet({
    side: 'SHORT',
    symbol: 'BTCUSD',
    entryPrice: entry,
    initialStopLoss: initSl,
    currentActiveStopLoss: initSl,
    markPrice: 69600,
    contracts: 3,
  });
  assert.equal(s00.completedStages.step00Be, true);
  assert.equal(s00.intendedStopLoss, dynBe);
  assert.ok(s00.intendedStopLoss < entry && s00.intendedStopLoss > 69600);

  // STEP 01 (+1.5R = 69400): lock +0.75R (69700)
  const s01 = evaluateFullPositionRatchet({
    side: 'SHORT',
    symbol: 'BTCUSD',
    entryPrice: entry,
    initialStopLoss: initSl,
    currentActiveStopLoss: s00.intendedStopLoss,
    markPrice: 69400,
    contracts: 3,
    prevCompletedStages: s00.completedStages,
  });
  assert.equal(s01.completedStages.step01Tp1, true);
  assert.equal(s01.intendedStopLoss, 69700);

  // STEP 02 (+2.0R = 69200): lock +1.5R (69400) + activate 5m EMA9+ATR trail
  const s02 = evaluateFullPositionRatchet({
    side: 'SHORT',
    symbol: 'BTCUSD',
    entryPrice: entry,
    initialStopLoss: initSl,
    currentActiveStopLoss: s01.intendedStopLoss,
    markPrice: 69150,
    contracts: 3,
    prevCompletedStages: s01.completedStages,
    closed5mEma9: 69250,
    closed5mAtr: 100, // 69250 + 15 = 69265 (< 69400 floor, > 69150 mark)
    isNewClosed5mBar: true,
  });
  assert.equal(s02.completedStages.step02Tp2, true);
  assert.equal(s02.profitFloorPrice, 69400);
  assert.equal(s02.emaTrailCandidate, 69265);
  assert.equal(s02.intendedStopLoss, 69265);

  // STEP 03 (+3.0R = 68800): lock +2.0R (69200)
  const s03 = evaluateFullPositionRatchet({
    side: 'SHORT',
    symbol: 'BTCUSD',
    entryPrice: entry,
    initialStopLoss: initSl,
    currentActiveStopLoss: s02.intendedStopLoss,
    markPrice: 68800,
    contracts: 3,
    prevCompletedStages: s02.completedStages,
    closed5mEma9: 69300, // 69300 + 15 = 69315 -> looser than +2.0R floor (69200), must stay at 69200!
    closed5mAtr: 100,
    isNewClosed5mBar: true,
  });
  assert.equal(s03.completedStages.step03Tp3, true);
  assert.equal(s03.intendedStopLoss, 69200);
  assert.equal(s03.step4ReferenceFloorPrice, 68800);

  // STEP 04 (Extended Runner beyond TP3): SHORT stop moves downward only
  const s04 = evaluateFullPositionRatchet({
    side: 'SHORT',
    symbol: 'BTCUSD',
    entryPrice: entry,
    initialStopLoss: initSl,
    currentActiveStopLoss: s03.intendedStopLoss,
    markPrice: 67800,
    contracts: 3,
    prevCompletedStages: s03.completedStages,
    closed5mEma9: 68200,
    closed5mAtr: 120, // 68200 + 18 = 68218
    isNewClosed5mBar: true,
  });
  assert.equal(s04.completedStages.step04Runner, true);
  assert.equal(s04.intendedStopLoss, 68218);
  assert.equal(s04.autoCloseContracts, 0);
});

// ---------------------------------------------------------------------------
// 7. EMA9 + ATR TRAILING GUARDS (CONFIRMED 5M CLOSE, PROTECTIVE-SIDE, MONOTONICITY)
// ---------------------------------------------------------------------------
test('EMA9+ATR trailing enforces confirmed 5m close, protective-side validation, and strict monotonicity', () => {
  // 7A: Intrabar tick (isNewClosed5mBar = false) must NOT update EMA stop (keeps exchange stop intact)
  const intrabar = evaluateFullPositionRatchet({
    side: 'LONG',
    symbol: 'BTCUSD',
    entryPrice: 70000,
    initialStopLoss: 69600,
    currentActiveStopLoss: 71000,
    markPrice: 72000,
    contracts: 5,
    prevCompletedStages: { step00Be: true, step01Tp1: true, step02Tp2: true, step03Tp3: true, step04Runner: true },
    closed5mEma9: 71700,
    closed5mAtr: 100,
    isNewClosed5mBar: false,
  });
  assert.equal(intrabar.emaTrailCandidate, null);
  assert.equal(intrabar.intendedStopLoss, 71000);
  assert.equal(intrabar.shouldUpdateExchangeStop, false);

  // 7B: LONG invalid protective side (emaStop >= markPrice) must be rejected
  const invalidLongSide = evaluateFullPositionRatchet({
    side: 'LONG',
    symbol: 'BTCUSD',
    entryPrice: 70000,
    initialStopLoss: 69600,
    currentActiveStopLoss: 71000,
    markPrice: 71500,
    contracts: 5,
    prevCompletedStages: { step00Be: true, step01Tp1: true, step02Tp2: true, step03Tp3: true, step04Runner: true },
    closed5mEma9: 71600, // 71600 - 15 = 71585 >= markPrice 71500 -> INVALID for LONG!
    closed5mAtr: 100,
    isNewClosed5mBar: true,
  });
  assert.equal(invalidLongSide.emaTrailCandidate, null);
  assert.equal(invalidLongSide.intendedStopLoss, 71000);

  // 7C: SHORT invalid protective side (emaStop <= markPrice) must be rejected
  const invalidShortSide = evaluateFullPositionRatchet({
    side: 'SHORT',
    symbol: 'BTCUSD',
    entryPrice: 70000,
    initialStopLoss: 70400,
    currentActiveStopLoss: 69000,
    markPrice: 68500,
    contracts: 5,
    prevCompletedStages: { step00Be: true, step01Tp1: true, step02Tp2: true, step03Tp3: true, step04Runner: true },
    closed5mEma9: 68400, // 68400 + 15 = 68415 <= markPrice 68500 -> INVALID for SHORT!
    closed5mAtr: 100,
    isNewClosed5mBar: true,
  });
  assert.equal(invalidShortSide.emaTrailCandidate, null);
  assert.equal(invalidShortSide.intendedStopLoss, 69000);

  // 7D: Monotonicity — NEVER loosen an existing tighter stop (LONG upward only, SHORT downward only)
  const noLoosenLong = evaluateFullPositionRatchet({
    side: 'LONG',
    symbol: 'BTCUSD',
    entryPrice: 70000,
    initialStopLoss: 69600,
    currentActiveStopLoss: 71650,
    markPrice: 71800,
    contracts: 5,
    prevCompletedStages: { step00Be: true, step01Tp1: true, step02Tp2: true, step03Tp3: true, step04Runner: true },
    closed5mEma9: 71500, // 71485 < existing 71650
    closed5mAtr: 100,
    isNewClosed5mBar: true,
  });
  assert.equal(noLoosenLong.intendedStopLoss, 71650);
  assert.equal(noLoosenLong.shouldUpdateExchangeStop, false);

  const noLoosenShort = evaluateFullPositionRatchet({
    side: 'SHORT',
    symbol: 'BTCUSD',
    entryPrice: 70000,
    initialStopLoss: 70400,
    currentActiveStopLoss: 68350,
    markPrice: 68200,
    contracts: 5,
    prevCompletedStages: { step00Be: true, step01Tp1: true, step02Tp2: true, step03Tp3: true, step04Runner: true },
    closed5mEma9: 68500, // 68515 > existing 68350
    closed5mAtr: 100,
    isNewClosed5mBar: true,
  });
  assert.equal(noLoosenShort.intendedStopLoss, 68350);
  assert.equal(noLoosenShort.shouldUpdateExchangeStop, false);

  // 7E: computeClosed5mEmaAtr ignores the latest still-forming candle
  const baseCandles = Array.from({ length: 15 }, (_, idx) => ({
    time: 1700000000 + idx * 300,
    open: 70000 + idx * 10,
    high: 70020 + idx * 10,
    low: 69980 + idx * 10,
    close: 70010 + idx * 10,
  }));
  const formingWildCandle = {
    time: 1700000000 + 15 * 300,
    open: 70150,
    high: 90000, // extreme forming spike must NOT affect closed EMA9/ATR
    low: 50000,
    close: 89000,
  };
  const emaWithWildForming = computeClosed5mEmaAtr([...baseCandles, formingWildCandle]);
  const emaWithCalmForming = computeClosed5mEmaAtr([
    ...baseCandles,
    { ...formingWildCandle, high: 70160, low: 70140, close: 70155 },
  ]);
  assert.equal(emaWithWildForming.isValid, true);
  assert.equal(emaWithWildForming.ema9, emaWithCalmForming.ema9);
  assert.equal(emaWithWildForming.atr5m, emaWithCalmForming.atr5m);
  assert.equal(emaWithWildForming.closedCandleTime, baseCandles[baseCandles.length - 1].time);
});

// ---------------------------------------------------------------------------
// 8. MULTI-STAGE CATCH-UP LOGIC (SINGLE CONSOLIDATED UPDATE)
// ---------------------------------------------------------------------------
test('Catch-up logic marks all crossed milestones in one pass and computes ONE consolidated tightest stop', () => {
  // LONG jumps from 0R directly to +3.8R (71520)
  const longJump = evaluateFullPositionRatchet({
    side: 'LONG',
    symbol: 'BTCUSD',
    entryPrice: 70000,
    initialStopLoss: 69600,
    currentActiveStopLoss: 69600,
    markPrice: 71520, // > TP3 (71400)
    contracts: 10,
    closed5mEma9: 71200,
    closed5mAtr: 100, // 71200 - 15 = 71185 (> TP2 floor 71000, < mark 71520)
    isNewClosed5mBar: true,
  });
  assert.deepEqual(longJump.newlyCrossedStages, ['STEP_00', 'STEP_01', 'STEP_02', 'STEP_03', 'STEP_04']);
  assert.equal(longJump.completedStages.step00Be, true);
  assert.equal(longJump.completedStages.step01Tp1, true);
  assert.equal(longJump.completedStages.step02Tp2, true);
  assert.equal(longJump.completedStages.step03Tp3, true);
  assert.equal(longJump.completedStages.step04Runner, true);
  assert.equal(longJump.profitFloorPrice, 70800);
  assert.equal(longJump.intendedStopLoss, 71185);
  assert.equal(longJump.shouldUpdateExchangeStop, true);
  assert.equal(longJump.autoCloseContracts, 0);

  // SHORT jumps from 0R directly to +2.8R (68880) without EMA data -> locks TP1 (+1.5R = 69400)
  const shortJump = evaluateFullPositionRatchet({
    side: 'SHORT',
    symbol: 'BTCUSD',
    entryPrice: 70000,
    initialStopLoss: 70400,
    currentActiveStopLoss: 70400,
    markPrice: 68880, // crossed STEP_00 (69600), STEP_01 (69400), STEP_02 (69000)
    contracts: 2,
  });
  assert.deepEqual(shortJump.newlyCrossedStages, ['STEP_00', 'STEP_01', 'STEP_02']);
  assert.equal(shortJump.completedStages.step03Tp3, false);
  assert.equal(shortJump.intendedStopLoss, 69400);
  assert.equal(shortJump.shouldUpdateExchangeStop, true);
  assert.equal(shortJump.autoCloseContracts, 0);
});

// ---------------------------------------------------------------------------
// 9. POSITION QUANTITY CHANGES (MANUAL PARTIAL CLOSE RECONCILIATION)
// ---------------------------------------------------------------------------
test('Position quantity change (manual partial close 5 -> 3 contracts) triggers stop-size reconciliation', () => {
  const reconciled = evaluateFullPositionRatchet({
    side: 'LONG',
    symbol: 'BTCUSD',
    entryPrice: 70000,
    initialStopLoss: 69600,
    currentActiveStopLoss: 70300, // already at STEP 01 (+0.75R)
    markPrice: 70700, // still between TP1 and TP2 -> price hasn't tightened
    contracts: 3, // user manually closed 2 contracts
    protectedStopContracts: 5, // exchange stop still has old size 5
    prevCompletedStages: { step00Be: true, step01Tp1: true },
  });
  assert.equal(reconciled.stopTightened, false);
  assert.equal(reconciled.quantityReconciliationNeeded, true);
  assert.equal(reconciled.shouldUpdateExchangeStop, true);
  assert.equal(reconciled.targetProtectedContracts, 3);
  assert.equal(reconciled.intendedStopLoss, 70300);
});

// ---------------------------------------------------------------------------
// 10. IMMUTABLE INITIAL SL & SEPARATE ACTIVE SL DURING TRAILING (SHORT & LONG)
// ---------------------------------------------------------------------------
test('SHORT & LONG: initialStopLoss, 1R, and TP1-TP3 remain immutable when activeStopLoss trails', () => {
  const entry = 45108.50;
  const initSlShort = 45235.00;
  const beShort = computeDynamicFeeBufferedBreakeven({
    entryPrice: entry,
    side: 'SHORT',
    tickSize: 0.25,
  }).breakevenPrice;

  const atBe = calculateProfitLadder({
    side: 'SHORT',
    entryPrice: entry,
    initialStopLoss: initSlShort,
    stopLoss: beShort,
    activeStopLoss: beShort,
    markPrice: 44970.00,
    size: 0.1,
    contracts: 100,
    tickSize: 0.25,
    strategyType: 'PERP_STANDARD_50',
    isTradeActive: true,
    earlyBeArmed: true,
  });

  const expectedLevels = computeStrategyTargetLadderLevels({
    side: 'SHORT',
    entryPrice: entry,
    initialStopLoss: initSlShort,
    contracts: 100,
    strategyType: 'PERP_STANDARD_50',
    tickSize: 0.25,
  });

  assert.equal(atBe.initialStopLoss, initSlShort);
  assert.equal(atBe.initialRiskDistance, 126.50);
  assert.equal(atBe.oneRPrice, expectedLevels.oneRPrice);
  assert.equal(atBe.tp1, expectedLevels.tp1);
  assert.equal(atBe.tp2, expectedLevels.tp2);
  assert.equal(atBe.tp3, expectedLevels.tp3);
  assert.equal(atBe.activeStopLoss, beShort);
  assert.equal(atBe.currentStage, 'BE_1R');
  assert.ok(atBe.protectedProfitFloorUsd >= 0);

  const atTp1Long = calculateProfitLadder({
    side: 'LONG',
    entryPrice: entry,
    initialStopLoss: 44982.00,
    stopLoss: 44982.00,
    activeStopLoss: 45203.50,
    intendedStopLoss: 45203.50,
    stopLossSyncStatus: 'SYNCED',
    markPrice: 45310.00,
    size: 0.1,
    contracts: 100,
    tickSize: 0.25,
    strategyType: 'PERP_STANDARD_50',
    isTradeActive: true,
    hitFlags: [true, false, false, false],
    highestStageReached: 1,
  });
  assert.equal(atTp1Long.initialStopLoss, 44982.00);
  assert.equal(atTp1Long.currentStage, 'TP1_LOCK_075R');
  assert.equal(atTp1Long.stopLossSyncStatus, 'SYNCED');
  assert.equal(atTp1Long.steps[3].referenceFloorPrice, atTp1Long.tp3);
});

// ---------------------------------------------------------------------------
// 11. DYNAMIC FEE-BUFFERED BREAKEVEN (NO HARDCODED 0.28%)
// ---------------------------------------------------------------------------
test('Dynamic fee-buffered breakeven computes exact fees + 18% GST + slippage + funding (not 0.28%)', () => {
  const shortBe = computeDynamicFeeBufferedBreakeven({
    entryPrice: 45108.50,
    side: 'SHORT',
    symbol: 'BTCUSD',
    isMakerEntry: true,
  });
  assert.equal(shortBe.breakevenPrice, 45057.0);
  assert.ok(shortBe.breakevenPrice < 45108.50);
  assert.ok(shortBe.breakevenPrice > 44982.00);

  const longBe = computeDynamicFeeBufferedBreakeven({
    entryPrice: 45108.50,
    side: 'LONG',
    symbol: 'BTCUSD',
    isMakerEntry: true,
  });
  assert.equal(longBe.breakevenPrice, 45160.0);

  const takerLongBe = computeDynamicFeeBufferedBreakeven({
    entryPrice: 45108.50,
    side: 'LONG',
    symbol: 'BTCUSD',
    isMakerEntry: false,
  });
  assert.ok(takerLongBe.breakevenPrice > longBe.breakevenPrice);

  const withActualAndFunding = computeDynamicFeeBufferedBreakeven({
    entryPrice: 45108.50,
    side: 'LONG',
    symbol: 'BTCUSD',
    coinQty: 0.1,
    actualEntryFeeUsd: 4.50,
    actualEntryFeeIncludesGst: true,
    accruedFundingUsd: 2.00,
  });
  assert.ok(withActualAndFunding.breakevenPrice > takerLongBe.breakevenPrice);
  assert.equal(withActualAndFunding.entryFeePerUnit, 45);
  assert.equal(withActualAndFunding.fundingPerUnit, 20);

  assert.equal(
    computeFeeAdjustedBreakeven(45108.50, 'SHORT', { symbol: 'BTCUSD' }),
    shortBe.breakevenPrice
  );
});

// ---------------------------------------------------------------------------
// 12. MONOTONIC LOCKED SL & CROSS-STRATEGY CONSISTENCY
// ---------------------------------------------------------------------------
test('computeMonotonicLockedStopLoss follows STEP 00 (BE) -> STEP 01 (+0.75R) -> STEP 02 (+1.5R) -> STEP 03 (+2.5R) forward-only', () => {
  // STEP 00 (+1.0R): dynamic BE+Fees (45057)
  const step00Sl = computeMonotonicLockedStopLoss({
    side: 'SHORT',
    symbol: 'BTCUSD',
    entryPrice: 45108.5,
    initialSl: 45235,
    tp1: 44919,
    tp2: 44792.5,
    highestStepReached: 0,
    step00BeReached: true,
  });
  assert.equal(step00Sl, 45057);

  // STEP 01 (+1.5R): +0.75R lock (45108.5 - 0.75*126.5 = 45013.625 -> BTCUSD 0.5 tick = 45013.5)
  const step1Sl = computeMonotonicLockedStopLoss({
    side: 'SHORT',
    symbol: 'BTCUSD',
    entryPrice: 45108.5,
    initialSl: 45235,
    tp1: 44919,
    tp2: 44792.5,
    highestStepReached: 1,
    prevLockedSl: step00Sl,
  });
  assert.equal(step1Sl, 45013.5);

  // STEP 02 (+2.5R): lock TP1 (44919)
  const step2Sl = computeMonotonicLockedStopLoss({
    side: 'SHORT',
    symbol: 'BTCUSD',
    entryPrice: 45108.5,
    initialSl: 45235,
    tp1: 44919,
    tp2: 44792.5,
    highestStepReached: 2,
    prevLockedSl: step1Sl,
  });
  assert.equal(step2Sl, 44919);

  // Attempting to compute Step 1 after Step 2 is locked must NEVER loosen
  const nonLoosened = computeMonotonicLockedStopLoss({
    side: 'SHORT',
    symbol: 'BTCUSD',
    entryPrice: 45108.5,
    initialSl: 45235,
    tp1: 44919,
    tp2: 44792.5,
    highestStepReached: 1,
    prevLockedSl: step2Sl,
  });
  assert.equal(nonLoosened, 44919);
});

test('Strategy ladder levels & calculateProfitLadder stay 100% consistent across strategy modes', () => {
  const modes = ['PERP_STANDARD_50', 'PERP_CAMARILLA_25', 'PERP_MICRO_15', 'MANUAL'] as const;
  for (const strategyType of modes) {
    const levels = computeStrategyTargetLadderLevels({
      side: 'SHORT',
      entryPrice: 45108.50,
      stopLoss: 45235.00,
      contracts: 10,
      symbol: 'BTCUSD',
      strategyType,
    });
    const ladder = calculateProfitLadder({
      side: 'SHORT',
      entryPrice: 45108.50,
      initialStopLoss: 45235.00,
      stopLoss: 45235.00,
      markPrice: 45050.00,
      size: 0.01,
      contracts: 10,
      symbol: 'BTCUSD',
      strategyType,
      isTradeActive: true,
    });

    assert.equal(levels.tp1, ladder.tp1, `${strategyType} TP1 mismatch`);
    assert.equal(levels.tp2, ladder.tp2, `${strategyType} TP2 mismatch`);
    assert.equal(levels.tp3, ladder.tp3, `${strategyType} TP3 mismatch`);
    assert.equal(levels.oneRPrice, ladder.oneRPrice, `${strategyType} +1R mismatch`);
    assert.equal(levels.slDistance, ladder.initialRiskDistance, `${strategyType} 1R mismatch`);
  }
});

test('1R-multiple ladder keeps identical trigger prices across lot sizes while scaling USD P&L by contract multiplier', () => {
  const levels10 = computeStrategyTargetLadderLevels({
    side: 'LONG',
    entryPrice: 90000.00,
    stopLoss: 89000.00,
    contracts: 10,
    symbol: 'BTCUSD',
    strategyType: 'PERP_STANDARD_50',
  });

  const levels50 = computeStrategyTargetLadderLevels({
    side: 'LONG',
    entryPrice: 90000.00,
    stopLoss: 89000.00,
    contracts: 50,
    symbol: 'BTCUSD',
    strategyType: 'PERP_STANDARD_50',
  });

  // R-multiple trigger prices depend strictly on entryPrice and 1R stop distance (NOT dividing $50 by lots)
  assert.equal(levels10.oneRPrice, 91000);
  assert.equal(levels50.oneRPrice, 91000);
  assert.equal(levels10.tp1, 91500);
  assert.equal(levels50.tp1, 91500);
  assert.equal(levels10.tp2, 92000);
  assert.equal(levels50.tp2, 92000);
  assert.equal(levels10.tp3, 93000);
  assert.equal(levels50.tp3, 93000);
  // Estimated USD P&L scales proportionally with contracts × getPairSpec('BTCUSD').contractSize (5x)
  assert.equal(levels10.targetProfitUsds[2], 30);
  assert.equal(levels50.targetProfitUsds[2], 150);
});

console.log(`\nAll ${passed} Profit Ladder & Full-Position Ratchet tests PASSED!`);

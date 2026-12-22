import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_TRAILING_STOP_OFFSET_PCT,
  TRAILING_STOP_OFFSET_PRESETS,
  clampTrailingStopOffsetPct,
  computePctTrailCandidate,
  computeDynamicFeeBufferedBreakeven,
  computeInitialRiskSnapshot,
  computeMonotonicLockedStopLoss,
  evaluateFullPositionRatchet,
  calculateProfitLadder,
} from '../src/utils/profitLadder.ts';
import {
  shouldAttemptLiveCatchUpSlSync,
  resolveUnifiedProtectedSlLabel,
} from '../src/utils/profitLadderHelpers.ts';
import {
  DEFAULT_LADDER_MANAGEMENT_CONFIG,
  normalizeLadderConfig,
} from '../src/utils/ladderManagementConfig.ts';

test('clampTrailingStopOffsetPct handles Off, empty, bounds, and 2-decimal precision', () => {
  assert.equal(DEFAULT_TRAILING_STOP_OFFSET_PCT, 0);
  assert.deepEqual([...TRAILING_STOP_OFFSET_PRESETS], [0, 0.25, 0.5, 1.0, 1.5]);

  assert.equal(clampTrailingStopOffsetPct(0), 0);
  assert.equal(clampTrailingStopOffsetPct(-1.5), 0);
  assert.equal(clampTrailingStopOffsetPct(''), 0);
  assert.equal(clampTrailingStopOffsetPct(null), 0);
  assert.equal(clampTrailingStopOffsetPct(undefined), 0);
  assert.equal(clampTrailingStopOffsetPct('abc'), 0);

  // Min clamp 0.10%, max clamp 5.00%, 2-decimal rounding
  assert.equal(clampTrailingStopOffsetPct(0.05), 0.1);
  assert.equal(clampTrailingStopOffsetPct(0.1), 0.1);
  assert.equal(clampTrailingStopOffsetPct(0.356), 0.36);
  assert.equal(clampTrailingStopOffsetPct('1.254'), 1.25);
  assert.equal(clampTrailingStopOffsetPct(7.5), 5.0);
});

test('computePctTrailCandidate arms only once offset trail clears feeBufferedBePrice (LONG & SHORT)', () => {
  const longEntry = 90000;
  const longBe = computeDynamicFeeBufferedBreakeven({
    entryPrice: longEntry,
    side: 'LONG',
    symbol: 'BTCUSD',
    tickSize: 0.5,
  }).breakevenPrice;
  assert.ok(longBe > longEntry);

  // At 90200 with 0.50% offset: 90200 * 0.995 = 89749 < longBe -> must stay null (never tightens loss SL early)
  assert.equal(
    computePctTrailCandidate({
      side: 'LONG',
      markPrice: 90200,
      feeBufferedBePrice: longBe,
      trailingStopOffsetPct: 0.5,
      step00BeReached: false,
      tickSize: 0.5,
    }),
    null
  );

  // At 91000 with 0.50% offset: 91000 * 0.995 = 90545 > longBe -> arms cleanly
  const longTrail = computePctTrailCandidate({
    side: 'LONG',
    markPrice: 91000,
    feeBufferedBePrice: longBe,
    trailingStopOffsetPct: 0.5,
    step00BeReached: true,
    tickSize: 0.5,
  });
  assert.equal(longTrail, 90545);

  // SHORT mirror
  const shortEntry = 90000;
  const shortBe = computeDynamicFeeBufferedBreakeven({
    entryPrice: shortEntry,
    side: 'SHORT',
    symbol: 'BTCUSD',
    tickSize: 0.5,
  }).breakevenPrice;
  assert.ok(shortBe < shortEntry);

  // At 89800 with 0.50% offset: 89800 * 1.005 = 90249 > shortBe -> stays null
  assert.equal(
    computePctTrailCandidate({
      side: 'SHORT',
      markPrice: 89800,
      feeBufferedBePrice: shortBe,
      trailingStopOffsetPct: 0.5,
      step00BeReached: false,
      tickSize: 0.5,
    }),
    null
  );

  // At 89000 with 0.50% offset: 89000 * 1.005 = 89445 < shortBe -> arms cleanly
  const shortTrail = computePctTrailCandidate({
    side: 'SHORT',
    markPrice: 89000,
    feeBufferedBePrice: shortBe,
    trailingStopOffsetPct: 0.5,
    step00BeReached: true,
    tickSize: 0.5,
  });
  assert.equal(shortTrail, 89445);
});

test('evaluateFullPositionRatchet synchronizes % offset trail monotonically with Ladder floors (LONG)', () => {
  const entry = 90000;
  const initialSl = 89700; // 1R = 300; BE = +300 (90300); TP1 = +450 (90450, lock +225 = 90225)
  // Step A: Disabled (0%) at +0.6R (90180) -> stays at initial SL
  const offEval = evaluateFullPositionRatchet({
    side: 'LONG',
    symbol: 'BTCUSD',
    entryPrice: entry,
    initialStopLoss: initialSl,
    currentActiveStopLoss: initialSl,
    markPrice: 90180,
    contracts: 10,
    trailingStopOffsetPct: 0,
  });
  assert.equal(offEval.pctTrailCandidate, null);
  assert.equal(offEval.pctTrailActive, false);
  assert.equal(offEval.intendedStopLoss, initialSl);
  assert.equal(offEval.stopTightened, false);

  // Step B: Price rallies to 90800 with 0.35% trail -> 90800 * (1 - 0.0035) = 90482.0
  // This exceeds TP1 lock (90225) & BE+Fees (~90090), so pct trail tightens intendedStopLoss above Ladder floor
  const surgeEval = evaluateFullPositionRatchet({
    side: 'LONG',
    symbol: 'BTCUSD',
    entryPrice: entry,
    initialStopLoss: initialSl,
    currentActiveStopLoss: initialSl,
    markPrice: 90800,
    contracts: 10,
    trailingStopOffsetPct: 0.35,
  });
  assert.equal(surgeEval.pctTrailActive, true);
  assert.ok(surgeEval.pctTrailCandidate !== null && surgeEval.pctTrailCandidate > surgeEval.profitFloorPrice);
  assert.equal(surgeEval.intendedStopLoss, surgeEval.pctTrailCandidate);
  assert.equal(surgeEval.stopTightened, true);

  // Step C: Pullback from 90800 -> 90600 -> raw trail 90600 * 0.9965 = 90282.9 < currentActiveStopLoss (90482)
  // Monotonicity prevents loosening stop loss
  const pullbackEval = evaluateFullPositionRatchet({
    side: 'LONG',
    symbol: 'BTCUSD',
    entryPrice: entry,
    initialStopLoss: initialSl,
    currentActiveStopLoss: surgeEval.intendedStopLoss,
    markPrice: 90600,
    contracts: 10,
    prevCompletedStages: surgeEval.completedStages,
    trailingStopOffsetPct: 0.35,
  });
  assert.equal(pullbackEval.intendedStopLoss, surgeEval.intendedStopLoss);
  assert.equal(pullbackEval.stopTightened, false);

  // Step D: Wide 1.50% offset at TP2 (90750) -> 90750 * 0.985 = 89388.75 < profitFloorPrice (TP1 = 90450)
  // Ladder milestone floor (90450) wins and prevents pct trail from ever loosening SL
  const wideOffsetAtTp2 = evaluateFullPositionRatchet({
    side: 'LONG',
    symbol: 'BTCUSD',
    entryPrice: entry,
    initialStopLoss: initialSl,
    currentActiveStopLoss: initialSl,
    markPrice: 90750,
    contracts: 10,
    trailingStopOffsetPct: 1.5,
  });
  assert.equal(wideOffsetAtTp2.pctTrailCandidate, null);
  assert.equal(wideOffsetAtTp2.pctTrailActive, false);
  assert.ok(wideOffsetAtTp2.intendedStopLoss >= wideOffsetAtTp2.profitFloorPrice);
  assert.equal(wideOffsetAtTp2.intendedStopLoss, wideOffsetAtTp2.profitFloorPrice);
});

test('evaluateFullPositionRatchet & calculateProfitLadder synchronize % offset trail for SHORT', () => {
  const entry = 90000;
  const initialSl = 90300; // 1R = 300

  // Short rallies in favor down to 89000 with 0.35% trailing offset:
  // 89000 * 1.0035 = 89311.5 (clears BE+Fees ~89910 and TP1 lock 89775 and TP1 89550)
  const shortRatchet = evaluateFullPositionRatchet({
    side: 'SHORT',
    symbol: 'BTCUSD',
    entryPrice: entry,
    initialStopLoss: initialSl,
    currentActiveStopLoss: initialSl,
    markPrice: 89000,
    contracts: 10,
    trailingStopOffsetPct: 0.35,
  });
  assert.equal(shortRatchet.pctTrailActive, true);
  assert.equal(shortRatchet.pctTrailCandidate, 89311.5);
  assert.equal(shortRatchet.intendedStopLoss, 89311.5);
  assert.equal(shortRatchet.stopTightened, true);

  const ladder = calculateProfitLadder({
    side: 'SHORT',
    symbol: 'BTCUSD',
    entryPrice: entry,
    initialStopLoss: initialSl,
    stopLoss: initialSl,
    activeStopLoss: initialSl,
    markPrice: 89000,
    size: 0.01,
    contracts: 10,
    strategyType: 'PERP_STANDARD_50',
    isTradeActive: true,
    trailingStopOffsetPct: 0.35,
  });
  assert.equal(ladder.trailingStopOffsetPct, 0.35);
  assert.equal(ladder.pctTrailActive, true);
  assert.equal(ladder.pctTrailCandidate, 89311.5);
  assert.equal(ladder.intendedStopLoss, 89311.5);
  assert.ok(ladder.protectedSlLabel.includes('0.35% TRAIL'));
});

test('computeMonotonicLockedStopLoss respects both Ladder floors, 5m EMA9+ATR, and % trail', () => {
  const snap = computeInitialRiskSnapshot({
    side: 'LONG',
    symbol: 'BTCUSD',
    entryPrice: 90000,
    initialStopLoss: 89700,
  });
  // At STEP 02 (mark = 90900), TP1 floor = 90450, 0.25% trail = 90672.5 -> % trail tightens above TP1
  const locked = computeMonotonicLockedStopLoss({
    side: 'LONG',
    symbol: 'BTCUSD',
    entryPrice: 90000,
    initialSl: 89700,
    tp1: snap.tp1,
    tp2: snap.tp2,
    tp3: snap.tp3,
    highestStepReached: 2,
    step00BeReached: true,
    step1LockPrice: snap.step1LockPrice,
    markPrice: 90900,
    trailingStopOffsetPct: 0.25,
  });
  assert.equal(locked, 90672.5);
});

test('shouldAttemptLiveCatchUpSlSync allows meaningful intra-stage tighten when pctTrailActive is true', () => {
  // Stage unchanged (1 === 1), but pct trail tightened SL meaningfully by > 3 bps
  const shouldSync = shouldAttemptLiveCatchUpSlSync({
    targetSl: 90550,
    currentConfirmedSl: 90450,
    side: 'LONG',
    tickSize: 0.5,
    markPrice: 90900,
    highestAchievedStep: 1,
    highestStageReached: 1,
    stopLossSyncStatus: 'SYNCED',
    pctTrailActive: true,
    isRunnerActive: false,
  });
  assert.equal(shouldSync, true);

  // Tiny 1-tick noise within 3 bps does NOT spam exchange SL updates
  const noiseSync = shouldAttemptLiveCatchUpSlSync({
    targetSl: 90455,
    currentConfirmedSl: 90450,
    side: 'LONG',
    tickSize: 0.5,
    markPrice: 90900,
    highestAchievedStep: 1,
    highestStageReached: 1,
    stopLossSyncStatus: 'SYNCED',
    pctTrailActive: true,
    isRunnerActive: false,
  });
  assert.equal(noiseSync, false);

  const label = resolveUnifiedProtectedSlLabel({
    effectiveIsTradeActive: true,
    ladder: {
      protectedSlLabel: 'PROTECTED',
      isRunnerActive: false,
      highestStageReached: 1,
      pctTrailActive: true,
      trailingStopOffsetPct: 0.35,
    },
    isStrictlyBeProtected: true,
    currentStage: 'TP1_BE',
    executionMode: 'LIVE',
    liveExchangeSl: 90550,
    unifiedDisplaySl: 90550,
    canonicalSymbol: 'BTCUSD',
  });
  assert.equal(label, 'PROTECTED BY 0.35% TRAIL SL · $90,550.0');
});

test('LadderManagementConfig defaults and normalizes trailingStopOffsetPct cleanly', () => {
  assert.equal(DEFAULT_LADDER_MANAGEMENT_CONFIG.trailingStopOffsetPct, 0);
  const clampedHigh = normalizeLadderConfig({ trailingStopOffsetPct: 12 });
  assert.equal(clampedHigh.trailingStopOffsetPct, 5);
  const clampedLow = normalizeLadderConfig({ trailingStopOffsetPct: 0.02 });
  assert.equal(clampedLow.trailingStopOffsetPct, 0.1);
  const valid = normalizeLadderConfig({ trailingStopOffsetPct: 0.75 });
  assert.equal(valid.trailingStopOffsetPct, 0.75);
});

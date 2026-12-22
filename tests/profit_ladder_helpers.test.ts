import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeContinuumGeometry,
  formatDurationMMSS,
  isPriceInScale,
  isValidRiskSideSl,
  matchesCanonicalPositionSymbol,
  resolveCurrentLadderStage,
  resolveEffectiveEntryPrice,
  resolveEffectiveInitialStopLoss,
  resolveEffectiveMonotonicActiveSl,
  resolveLiveExchangeSl,
  resolveStopLossSyncStatus,
  resolveUnifiedDisplaySl,
  shouldAttemptLiveCatchUpSlSync,
  shouldPushPaperSlToPosition,
} from '../src/utils/profitLadderHelpers.ts';

test('formatDurationMMSS formats elapsed seconds cleanly', () => {
  assert.equal(formatDurationMMSS(0), '00:00');
  assert.equal(formatDurationMMSS(65), '01:05');
  assert.equal(formatDurationMMSS(-5), '00:00');
});

test('isPriceInScale rejects stale cross-pair prices', () => {
  assert.equal(isPriceInScale(90000, 91000), true);
  assert.equal(isPriceInScale(3000, 91000), false);
  assert.equal(isPriceInScale(0, 91000), false);
  assert.equal(isPriceInScale(3000, 0), true);
});

test('isValidRiskSideSl enforces correct side of entry for LONG and SHORT', () => {
  assert.equal(isValidRiskSideSl(89500, 90000, 'LONG'), true);
  assert.equal(isValidRiskSideSl(90500, 90000, 'LONG'), false);
  assert.equal(isValidRiskSideSl(90500, 90000, 'SHORT'), true);
  assert.equal(isValidRiskSideSl(89500, 90000, 'SHORT'), false);
});

test('resolveEffectiveEntryPrice prefers valid cockpit entry and guards cross-pair scale', () => {
  const res = resolveEffectiveEntryPrice({
    limitEntryPrice: 90000.2,
    entryPrice: 89900,
    safePairMarkPrice: 90050,
    rawMarkRef: 90050,
    canonicalSymbol: 'BTCUSD',
  });
  assert.equal(res.hasExplicitCockpitEntry, true);
  assert.equal(res.effectiveEntryPrice, 90000);
});

test('resolveEffectiveInitialStopLoss never allows profit-side trailed SL to overwrite initial SL', () => {
  const sl = resolveEffectiveInitialStopLoss({
    effectiveIsTradeActive: true,
    persistedInitialSl: 89500,
    initialStopLoss: 90200, // profit-side — must be ignored
    stopLoss: 90300,
    hasExplicitCockpitSl: false,
    positionStopLoss: 90400,
    effectiveEntryPrice: 90000,
    side: 'LONG',
    canonicalSymbol: 'BTCUSD',
  });
  assert.equal(sl, 89500);
});

test('resolveEffectiveMonotonicActiveSl is strictly tighten-only in PAPER and authoritative in LIVE', () => {
  const liveSl = resolveEffectiveMonotonicActiveSl({
    effectiveIsTradeActive: true,
    executionMode: 'LIVE',
    liveExchangeSl: 90120,
    activeStopLoss: 90500,
    hasExplicitCockpitSl: false,
    effectiveInitialStopLoss: 89500,
    effectiveEntryPrice: 90000,
    persistedLockedStopLoss: 90400,
    side: 'LONG',
    canonicalSymbol: 'BTCUSD',
  });
  assert.equal(liveSl, 90120);

  const paperTightened = resolveEffectiveMonotonicActiveSl({
    effectiveIsTradeActive: true,
    executionMode: 'PAPER',
    liveExchangeSl: null,
    activeStopLoss: 90050, // looser than persisted 90200
    hasExplicitCockpitSl: false,
    effectiveInitialStopLoss: 89500,
    effectiveEntryPrice: 90000,
    persistedLockedStopLoss: 90200,
    side: 'LONG',
    canonicalSymbol: 'BTCUSD',
  });
  assert.equal(paperTightened, 90200);
});

test('resolveLiveExchangeSl and resolveStopLossSyncStatus handle LIVE vs PAPER modes', () => {
  assert.equal(
    resolveLiveExchangeSl({
      effectiveIsTradeActive: true,
      strategyType: 'PERP_MICRO_15',
      serverConfirmedSl: 90100,
      rawMarkRef: 90200,
      canonicalSymbol: 'BTCUSD',
    }),
    90100
  );
  assert.equal(
    resolveStopLossSyncStatus({
      effectiveIsTradeActive: true,
      executionMode: 'PAPER',
      serverSyncStatus: 'FAILED',
      liveExchangeSl: null,
    }),
    'SYNCED'
  );
  assert.equal(
    resolveStopLossSyncStatus({
      effectiveIsTradeActive: true,
      executionMode: 'LIVE',
      serverSyncStatus: null,
      liveExchangeSl: null,
    }),
    'SYNCING'
  );
});

test('shouldAttemptLiveCatchUpSlSync and shouldPushPaperSlToPosition enforce tighten-only and protective side', () => {
  assert.equal(
    shouldAttemptLiveCatchUpSlSync({
      targetSl: 90100,
      currentConfirmedSl: 89900,
      side: 'LONG',
      tickSize: 0.5,
      markPrice: 90300,
      highestAchievedStep: 2,
      highestStageReached: 1,
      stopLossSyncStatus: 'SYNCED',
    }),
    true
  );
  // Blocks when target is beyond mark price (non-protective)
  assert.equal(
    shouldAttemptLiveCatchUpSlSync({
      targetSl: 90400,
      currentConfirmedSl: 89900,
      side: 'LONG',
      tickSize: 0.5,
      markPrice: 90300,
      highestAchievedStep: 2,
      highestStageReached: 1,
      stopLossSyncStatus: 'SYNCED',
    }),
    false
  );
  // Blocks when already syncing
  assert.equal(
    shouldAttemptLiveCatchUpSlSync({
      targetSl: 90100,
      currentConfirmedSl: 89900,
      side: 'LONG',
      tickSize: 0.5,
      markPrice: 90300,
      highestAchievedStep: 2,
      highestStageReached: 1,
      stopLossSyncStatus: 'SYNCING',
    }),
    false
  );

  assert.equal(shouldPushPaperSlToPosition(89900, 90100, 'LONG', 0.5), true);
  assert.equal(shouldPushPaperSlToPosition(90200, 90100, 'LONG', 0.5), false);
});

test('resolveCurrentLadderStage, resolveUnifiedDisplaySl, continuum geometry, and symbol matcher', () => {
  assert.equal(resolveCurrentLadderStage(0), 'INITIAL');
  assert.equal(resolveCurrentLadderStage(1), 'TP1_BE');
  assert.equal(resolveCurrentLadderStage(2), 'TP2_LOCK');
  assert.equal(resolveCurrentLadderStage(3), 'RUNNER_9EMA');

  assert.equal(
    resolveUnifiedDisplaySl({
      effectiveIsTradeActive: true,
      executionMode: 'LIVE',
      liveExchangeSl: 90150,
      hasExplicitCockpitSl: true,
      effectiveInitialStopLoss: 89500,
      confirmedSlForSymbol: 90100,
      ladderActiveOrStopSl: 90000,
      canonicalSymbol: 'BTCUSD',
    }),
    90150
  );

  assert.deepEqual(computeContinuumGeometry(60, false), {
    entryAnchorPct: 25,
    markerLeftPct: 60,
    fillLeftPct: 25,
    fillWidthPct: 35,
  });
  assert.deepEqual(computeContinuumGeometry(10, true), {
    entryAnchorPct: 25,
    markerLeftPct: 10,
    fillLeftPct: 10,
    fillWidthPct: 15,
  });

  assert.equal(matchesCanonicalPositionSymbol('BTCUSDT', 'BTCUSD'), true);
  assert.equal(matchesCanonicalPositionSymbol('C-BTC-92000', 'BTCUSD'), false);
  assert.equal(matchesCanonicalPositionSymbol('ETHUSD', 'BTCUSD'), false);
});

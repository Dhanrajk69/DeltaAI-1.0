import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PROFIT_LADDER_R_MULTIPLES,
  computePriceAtR,
  computeInitialRiskSnapshot,
  computeStrategyTargetLadderLevels,
  calculateProfitLadder,
  evaluateFullPositionRatchet,
} from '../src/utils/profitLadder.ts';
import { getPairSpec, computePairCoinQty } from '../src/utils/pairSpecs.ts';

test('PROFIT_LADDER_R_MULTIPLES matches Step 01-04 specification', () => {
  assert.deepEqual(PROFIT_LADDER_R_MULTIPLES, [1.0, 1.5, 2.0, 3.0]);
});

test('XRPUSDT SHORT 100 cts @ $0.7618, SL $0.7679 computes exact 1R triggers and instrument-scaled USD P&L', () => {
  const symbol = 'XRPUSDT';
  const spec = getPairSpec(symbol);
  const entryPrice = 0.7618;
  const initialStopLoss = 0.7679;
  const contracts = 100;
  const coinQty = computePairCoinQty(contracts, symbol);

  assert.equal(spec.contractSize, 1);
  assert.equal(spec.tickSize, 0.0001);
  assert.equal(coinQty, 100);

  // Direct computePriceAtR formula check
  assert.equal(computePriceAtR({ side: 'SHORT', entryPrice, initialStopLoss, rMultiple: 1.0, symbol }), 0.7557);
  assert.equal(computePriceAtR({ side: 'SHORT', entryPrice, initialStopLoss, rMultiple: 1.5, symbol }), 0.7527);
  assert.equal(computePriceAtR({ side: 'SHORT', entryPrice, initialStopLoss, rMultiple: 2.0, symbol }), 0.7496);
  assert.equal(computePriceAtR({ side: 'SHORT', entryPrice, initialStopLoss, rMultiple: 3.0, symbol }), 0.7435);

  const levels = computeStrategyTargetLadderLevels({
    side: 'SHORT',
    symbol,
    entryPrice,
    initialStopLoss,
    contracts,
    strategyType: 'PERP_STANDARD_50',
  });

  // Must NEVER divide $50 by 100 contracts (old bug gave $0.6360 / $0.2613)
  assert.equal(levels.slDistance, 0.0061);
  assert.equal(levels.oneRPrice, 0.7557);
  assert.equal(levels.tp1, 0.7527);
  assert.equal(levels.tp2, 0.7496);
  assert.equal(levels.tp3, 0.7435);
  assert.equal(levels.tp4, 0.7435);
  assert.equal(levels.oneRUsd, 0.61);
  assert.deepEqual(levels.targetProfitUsds, [0.91, 1.22, 1.83, 1.83]);
  assert.equal(levels.strategyTargetUsd, 1.83);

  const ladder = calculateProfitLadder({
    side: 'SHORT',
    symbol,
    entryPrice,
    initialStopLoss,
    stopLoss: initialStopLoss,
    activeStopLoss: initialStopLoss,
    markPrice: 0.758,
    size: coinQty,
    contracts,
    strategyType: 'PERP_STANDARD_50',
    isTradeActive: true,
  });

  assert.equal(ladder.initialRiskDistance, 0.0061);
  assert.equal(ladder.oneRPrice, 0.7557);
  assert.equal(ladder.tp1, 0.7527);
  assert.equal(ladder.tp2, 0.7496);
  assert.equal(ladder.tp3, 0.7435);
  assert.equal(ladder.tp4, 0.7435);
  assert.equal(ladder.targetExitPrice, 0.7435);
  assert.equal(ladder.netProfitBreakdown?.targetExitPrice, 0.7435);
  assert.equal(ladder.selectedTargetUsd, 1.83);
  assert.equal(ladder.steps[0].targetPrice, 0.7557 === ladder.oneRPrice ? 0.7527 : 0);
  assert.equal(ladder.steps[1].targetPrice, 0.7496);
  assert.equal(ladder.steps[2].targetPrice, 0.7435);
  assert.equal(ladder.steps[3].referenceFloorPrice, 0.7435);
  assert.equal(ladder.steps[0].targetProfitUsd, 0.91);
  assert.equal(ladder.steps[1].targetProfitUsd, 1.22);
  assert.equal(ladder.steps[2].targetProfitUsd, 1.83);
  assert.equal(ladder.steps[3].targetProfitUsd, 1.83);

  // Backend ratchet engine uses identical snapshot trigger prices
  const ratchet = evaluateFullPositionRatchet({
    side: 'SHORT',
    symbol,
    entryPrice,
    initialStopLoss,
    currentActiveStopLoss: initialStopLoss,
    markPrice: 0.7557,
    contracts,
    step3FloorPrice: ladder.tp3,
  });
  assert.equal(ratchet.snapshot.oneRPrice, ladder.oneRPrice);
  assert.equal(ratchet.snapshot.tp1, ladder.tp1);
  assert.equal(ratchet.snapshot.tp2, ladder.tp2);
  assert.equal(ratchet.snapshot.tp3, ladder.tp3);
  assert.equal(ratchet.completedStages.step00Be, true);
  assert.equal(ratchet.completedStages.step01Tp1, false);
});

test('LONG and SHORT symmetry across BTCUSD, ETHUSD, SOLUSD, XRPUSD respects getPairSpec multipliers', () => {
  const cases: Array<{ symbol: string; side: 'LONG' | 'SHORT'; entry: number; sl: number; cts: number }> = [
    { symbol: 'BTCUSD', side: 'LONG', entry: 90000, sl: 89500, cts: 100 },
    { symbol: 'ETHUSD', side: 'SHORT', entry: 3000, sl: 3025, cts: 75 },
    { symbol: 'SOLUSD', side: 'LONG', entry: 150, sl: 148, cts: 100 },
    { symbol: 'XRPUSD', side: 'LONG', entry: 0.7618, sl: 0.7557, cts: 50 },
  ];

  for (const c of cases) {
    const spec = getPairSpec(c.symbol);
    const coinQty = computePairCoinQty(c.cts, c.symbol);
    const snap = computeInitialRiskSnapshot({
      side: c.side,
      symbol: c.symbol,
      entryPrice: c.entry,
      initialStopLoss: c.sl,
    });
    const levels = computeStrategyTargetLadderLevels({
      side: c.side,
      symbol: c.symbol,
      entryPrice: c.entry,
      initialStopLoss: c.sl,
      contracts: c.cts,
      strategyType: 'PERP_STANDARD_50',
    });

    assert.equal(levels.contractSize, spec.contractSize);
    assert.equal(levels.oneRPrice, snap.oneRPrice);
    assert.equal(levels.tp1, snap.tp1);
    assert.equal(levels.tp2, snap.tp2);
    assert.equal(levels.tp3, snap.tp3);
    assert.equal(levels.tp4, snap.tp3);

    const expectedTp3Usd = +(Math.abs(snap.tp3 - snap.entryPrice) * coinQty).toFixed(2);
    assert.equal(levels.targetProfitUsds[2], expectedTp3Usd);

    if (c.side === 'LONG') {
      assert.ok(snap.oneRPrice > snap.entryPrice);
      assert.ok(snap.tp1 > snap.oneRPrice);
      assert.ok(snap.tp2 > snap.tp1);
      assert.ok(snap.tp3 > snap.tp2);
    } else {
      assert.ok(snap.oneRPrice < snap.entryPrice);
      assert.ok(snap.tp1 < snap.oneRPrice);
      assert.ok(snap.tp2 < snap.tp1);
      assert.ok(snap.tp3 < snap.tp2);
    }
  }
});

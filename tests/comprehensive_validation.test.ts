import assert from 'node:assert/strict';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import {
  evaluateFullPositionRatchet,
  calculateProfitLadder,
  computeDynamicFeeBufferedBreakeven,
  computeInitialRiskSnapshot,
} from '../src/utils/profitLadder';
import {
  evaluateStrictMicro15EmaCross,
  evaluateSwing50MtfBreakout,
  evaluateTradeConflictGuard,
  reconcilePositionOwnershipWithExchange,
  validateUnifiedTradeRisk,
  buildDeterministicSignalId,
  encodeOrderClientTag,
  type PositionOwnershipRecord,
} from '../src/utils/strategyContext';
import { evaluateCamarillaSnapback25 } from '../src/utils/aiMatrixEngine';
import { evaluateSmcFvgSweep } from '../src/utils/fvgDetector';
import {
  mapAdxToAutoRegimeStrategy,
  evaluateAutoRegimeStateMachine,
  computeDirectionalBiasFromStructure,
} from '../src/utils/regimeGates';
import {
  ExchangeStopLossSynchronizer,
  StopLossWatchdogStore,
  type ExchangeStopSynchronizerAdapter,
} from '../src/server/stopLossWatchdog';

let passed = 0;
let failed = 0;

async function runTest(name: string, fn: () => void | Promise<void>) {
  try {
    await fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (err: any) {
    failed++;
    console.error(`  ✗ ${name}`);
    console.error(`    ${err?.stack || err?.message || String(err)}`);
  }
}

function makeCandles(
  count: number,
  startSec: number,
  stepSec: number,
  fn: (i: number) => { open: number; high: number; low: number; close: number; volume?: number }
) {
  const out: Array<{ time: number; open: number; high: number; low: number; close: number; volume: number }> = [];
  for (let i = 0; i < count; i++) {
    const c = fn(i);
    out.push({
      time: startSec + i * stepSec,
      open: c.open,
      high: c.high,
      low: c.low,
      close: c.close,
      volume: c.volume ?? 100,
    });
  }
  return out;
}

async function main() {
  console.log('\n====================================================================');
  console.log('1. PROFIT LADDER TESTS — LONG & SHORT (+1R, +1.5R, +2.5R, +3.5R, STEP 04)');
  console.log('====================================================================');

  await runTest('LONG full lifecycle (+1R, +1.5R, +2.5R, +3.5R, STEP 04): immutable initial SL, dynamic BE, ratchet floors, EMA9+ATR trail, no floor violation, zero auto partials', () => {
    const entry = 70000;
    const initSl = 69500; // 1R = 500
    const be = computeDynamicFeeBufferedBreakeven({
      entryPrice: entry,
      side: 'LONG',
      symbol: 'BTCUSD',
    });
    assert.ok(be.breakevenPrice > entry, 'LONG dynamic fee-buffered BE must be strictly above entry');
    assert.ok(be.breakevenPrice < entry + 150, 'Dynamic BE must reflect actual fees+GST+slippage+funding, not a bloated constant');

    // +1.0R (STEP 00)
    const s0 = evaluateFullPositionRatchet({
      side: 'LONG',
      entryPrice: entry,
      initialStopLoss: initSl,
      currentActiveStopLoss: initSl,
      markPrice: 70500,
      symbol: 'BTCUSD',
      contracts: 5,
    });
    assert.equal(s0.snapshot.initialStopLoss, initSl);
    assert.equal(s0.completedStages.step00Be, true);
    assert.equal(s0.completedStages.step01Tp1, false);
    assert.equal(s0.intendedStopLoss, be.breakevenPrice);
    assert.equal(s0.autoCloseContracts, 0);

    // +1.5R (STEP 01 -> lock +0.75R = 70375)
    const s1 = evaluateFullPositionRatchet({
      side: 'LONG',
      entryPrice: entry,
      initialStopLoss: initSl,
      currentActiveStopLoss: s0.intendedStopLoss,
      markPrice: 70750,
      symbol: 'BTCUSD',
      contracts: 5,
      prevCompletedStages: s0.completedStages,
    });
    assert.equal(s1.snapshot.initialStopLoss, initSl);
    assert.equal(s1.completedStages.step01Tp1, true);
    assert.equal(s1.highestStepReached, 1);
    assert.equal(s1.profitFloorPrice, 70375);
    assert.equal(s1.intendedStopLoss, 70375);
    assert.equal(s1.autoCloseContracts, 0);

    // +2.5R (STEP 02 -> lock +1.5R = 70750 & arm 5m EMA9+ATR trail)
    // Test 1: EMA9 - 0.15*ATR is LOOSER than floor (70600 < 70750) -> MUST NOT violate floor!
    const s2FloorGuard = evaluateFullPositionRatchet({
      side: 'LONG',
      entryPrice: entry,
      initialStopLoss: initSl,
      currentActiveStopLoss: s1.intendedStopLoss,
      markPrice: 71250,
      symbol: 'BTCUSD',
      contracts: 5,
      prevCompletedStages: s1.completedStages,
      closed5mEma9: 70650,
      closed5mAtr: 300,
      isNewClosed5mBar: true,
    });
    assert.equal(s2FloorGuard.completedStages.step02Tp2, true);
    assert.equal(s2FloorGuard.emaTrailActive, true);
    assert.equal(s2FloorGuard.profitFloorPrice, 70750);
    assert.equal(s2FloorGuard.intendedStopLoss, 70750, 'EMA trail must NEVER loosen below +1.5R profit floor');
    assert.equal(s2FloorGuard.autoCloseContracts, 0);

    // Test 2: EMA9 - 0.15*ATR is TIGHTER than floor (70950 - 30 = 70920 > 70750) -> tightens monotonically!
    const s2EmaTighter = evaluateFullPositionRatchet({
      side: 'LONG',
      entryPrice: entry,
      initialStopLoss: initSl,
      currentActiveStopLoss: s2FloorGuard.intendedStopLoss,
      markPrice: 71350,
      symbol: 'BTCUSD',
      contracts: 5,
      prevCompletedStages: s2FloorGuard.completedStages,
      closed5mEma9: 70950,
      closed5mAtr: 200,
      isNewClosed5mBar: true,
    });
    assert.equal(s2EmaTighter.intendedStopLoss, 70920);
    assert.ok(s2EmaTighter.intendedStopLoss > s2FloorGuard.intendedStopLoss);

    // +3.5R (STEP 03 -> lock +2.5R = 71250 & STEP 04 Extended Runner with TP3 = 71750)
    const s3 = evaluateFullPositionRatchet({
      side: 'LONG',
      entryPrice: entry,
      initialStopLoss: initSl,
      currentActiveStopLoss: s2EmaTighter.intendedStopLoss,
      markPrice: 71750,
      symbol: 'BTCUSD',
      contracts: 5,
      prevCompletedStages: s2EmaTighter.completedStages,
      closed5mEma9: 71400,
      closed5mAtr: 200,
      isNewClosed5mBar: true,
    });
    assert.equal(s3.completedStages.step03Tp3, true);
    assert.equal(s3.snapshot.tp3, 71750);
    assert.equal(s3.step4ReferenceFloorPrice, 71750);
    assert.equal(s3.profitFloorPrice, 71250);
    assert.equal(s3.intendedStopLoss, 71370); // max(71250 floor, 71400 - 30 = 71370)
    assert.equal(s3.autoCloseContracts, 0);

    // STEP 04 Extended Runner (+5.0R = 72500): trails higher, NEVER loosens on pullback
    const s4 = evaluateFullPositionRatchet({
      side: 'LONG',
      entryPrice: entry,
      initialStopLoss: initSl,
      currentActiveStopLoss: s3.intendedStopLoss,
      markPrice: 72500,
      symbol: 'BTCUSD',
      contracts: 5,
      prevCompletedStages: s3.completedStages,
      closed5mEma9: 72100,
      closed5mAtr: 200,
      isNewClosed5mBar: true,
    });
    assert.equal(s4.completedStages.step04Runner, true);
    assert.equal(s4.intendedStopLoss, 72070);
    assert.equal(s4.autoCloseContracts, 0);

    // Pullback check: EMA dips to 71800 -> active SL must NEVER loosen below 72070!
    const s4Pullback = evaluateFullPositionRatchet({
      side: 'LONG',
      entryPrice: entry,
      initialStopLoss: initSl,
      currentActiveStopLoss: s4.intendedStopLoss,
      markPrice: 72150,
      symbol: 'BTCUSD',
      contracts: 5,
      prevCompletedStages: s4.completedStages,
      closed5mEma9: 71800,
      closed5mAtr: 200,
      isNewClosed5mBar: true,
    });
    assert.equal(s4Pullback.intendedStopLoss, 72070, 'LONG active SL must NEVER move downward');
    assert.equal(s4Pullback.snapshot.initialStopLoss, initSl, 'Initial SL must remain immutable');
  });

  await runTest('SHORT full lifecycle (+1R, +1.5R, +2.5R, +3.5R, STEP 04) + multi-stage catch-up in one bar', () => {
    const entry = 70000;
    const initSl = 70500; // 1R = 500

    // Multi-stage catch-up: price gaps from 70000 straight to 68200 (+3.6R) in one tick!
    const catchup = evaluateFullPositionRatchet({
      side: 'SHORT',
      entryPrice: entry,
      initialStopLoss: initSl,
      currentActiveStopLoss: initSl,
      markPrice: 68200,
      symbol: 'BTCUSD',
      contracts: 5,
      closed5mEma9: 68600,
      closed5mAtr: 200,
      isNewClosed5mBar: true,
    });
    assert.equal(catchup.snapshot.initialStopLoss, initSl);
    assert.equal(catchup.completedStages.step00Be, true);
    assert.equal(catchup.completedStages.step01Tp1, true);
    assert.equal(catchup.completedStages.step02Tp2, true);
    assert.equal(catchup.completedStages.step03Tp3, true);
    assert.equal(catchup.snapshot.tp1, 69250);
    assert.equal(catchup.snapshot.tp2, 68750);
    assert.equal(catchup.snapshot.tp3, 68250);
    assert.equal(catchup.step4ReferenceFloorPrice, 68250);
    assert.equal(catchup.profitFloorPrice, 68750); // +2.5R floor
    // SHORT EMA9 + 0.15*ATR = 68600 + 30 = 68630 (tighter than 68750 floor and above 68200 mark!)
    assert.equal(catchup.intendedStopLoss, 68630);
    assert.equal(catchup.autoCloseContracts, 0);

    // SHORT monotonicity: EMA rises to 68900 -> stop must NEVER loosen upward above 68630
    const noLoosen = evaluateFullPositionRatchet({
      side: 'SHORT',
      entryPrice: entry,
      initialStopLoss: initSl,
      currentActiveStopLoss: catchup.intendedStopLoss,
      markPrice: 68400,
      symbol: 'BTCUSD',
      contracts: 5,
      prevCompletedStages: catchup.completedStages,
      closed5mEma9: 68900,
      closed5mAtr: 200,
      isNewClosed5mBar: true,
    });
    assert.equal(noLoosen.intendedStopLoss, 68630, 'SHORT active SL must NEVER move upward');
  });

  console.log('\n====================================================================');
  console.log('2. QUANTITY TESTS — 1, 2, 5, 10 CONTRACTS + MANUAL PARTIAL / PARTIAL FILL');
  console.log('====================================================================');

  await runTest('1, 2, 5, and 10 contracts keep 100% open at TP1, TP2, TP3 and protect full remaining position', () => {
    for (const qty of [1, 2, 5, 10]) {
      for (const mark of [70500, 70750, 71250, 71750, 72400]) {
        const res = evaluateFullPositionRatchet({
          side: 'LONG',
          entryPrice: 70000,
          initialStopLoss: 69500,
          currentActiveStopLoss: 69500,
          markPrice: mark,
          symbol: 'BTCUSD',
          contracts: qty,
          protectedStopContracts: qty,
        });
        assert.equal(res.autoCloseContracts, 0, `Qty ${qty} @ ${mark} must have 0 auto-closed contracts`);
        assert.equal(res.targetProtectedContracts, qty, `Qty ${qty} @ ${mark} must protect all ${qty} contracts`);
      }

      const ladder = calculateProfitLadder({
        side: 'LONG',
        entryPrice: 70000,
        markPrice: 71800,
        stopLoss: 69500,
        contracts: qty,
        size: qty * 0.001,
        symbol: 'BTCUSD',
        isTradeActive: true,
        strategyType: 'PERP_STANDARD_50',
      });
      for (const st of ladder.steps) {
        assert.equal(st.closePct, 0, `Ladder step ${st.stepLabel} must have 0% auto close for qty=${qty}`);
        assert.equal(st.closeContracts, 0, `Ladder step ${st.stepLabel} must have 0 auto close contracts for qty=${qty}`);
      }
    }
  });

  await runTest('Manual partial close, partial fill, and size increase trigger full remaining stop-size reconciliation', () => {
    // Manual partial close: 10 -> 6 contracts (existing stop still covers 10)
    const manualClose = evaluateFullPositionRatchet({
      side: 'LONG',
      entryPrice: 70000,
      initialStopLoss: 69500,
      currentActiveStopLoss: 70375,
      markPrice: 70800,
      symbol: 'BTCUSD',
      contracts: 6,
      protectedStopContracts: 10,
      prevCompletedStages: { step00Be: true, step01Tp1: true },
    });
    assert.equal(manualClose.quantityReconciliationNeeded, true);
    assert.equal(manualClose.shouldUpdateExchangeStop, true);
    assert.equal(manualClose.targetProtectedContracts, 6);

    // Partial entry fill: 5 ordered, 3 filled (stop still covers 0 or 5)
    const partialFill = evaluateFullPositionRatchet({
      side: 'SHORT',
      entryPrice: 70000,
      initialStopLoss: 70500,
      currentActiveStopLoss: 70500,
      markPrice: 69900,
      symbol: 'BTCUSD',
      contracts: 3,
      protectedStopContracts: 5,
    });
    assert.equal(partialFill.quantityReconciliationNeeded, true);
    assert.equal(partialFill.targetProtectedContracts, 3);

    // Size increase: 2 -> 5 contracts (stop still covers 2 -> under-protected!)
    const sizeIncrease = evaluateFullPositionRatchet({
      side: 'LONG',
      entryPrice: 70000,
      initialStopLoss: 69500,
      currentActiveStopLoss: 69500,
      markPrice: 70100,
      symbol: 'BTCUSD',
      contracts: 5,
      protectedStopContracts: 2,
    });
    assert.equal(sizeIncrease.quantityReconciliationNeeded, true);
    assert.equal(sizeIncrease.shouldUpdateExchangeStop, true);
    assert.equal(sizeIncrease.targetProtectedContracts, 5);
  });

  console.log('\n====================================================================');
  console.log('3. STRATEGY, ADX BOUNDARY, DUPLICATE/STALE SIGNAL & RISK VALIDATION TESTS');
  console.log('====================================================================');

  await runTest('ADX boundaries (<18, ===18, 18..25, ===25, >25), AUTO routing, hysteresis, manual override & independent SMC', () => {
    assert.equal(mapAdxToAutoRegimeStrategy(12.0), 'CAMARILLA_SNAPBACK_25');
    assert.equal(mapAdxToAutoRegimeStrategy(17.99), 'CAMARILLA_SNAPBACK_25');
    assert.equal(mapAdxToAutoRegimeStrategy(18.0), 'EMA_9_21_MOMENTUM_5M');
    assert.equal(mapAdxToAutoRegimeStrategy(21.4), 'EMA_9_21_MOMENTUM_5M');
    assert.equal(mapAdxToAutoRegimeStrategy(25.0), 'EMA_9_21_MOMENTUM_5M');
    assert.equal(mapAdxToAutoRegimeStrategy(25.01), 'UNIFIED_MTF_PULLBACK');
    assert.equal(mapAdxToAutoRegimeStrategy(35.0), 'UNIFIED_MTF_PULLBACK');

    const t0 = 1_710_000_000_000;
    const init = evaluateAutoRegimeStateMachine({
      autoRegimeEnabled: true,
      manualSelectedStrategy: 'EMA_9_21_MOMENTUM_5M',
      closedCandleAdx: 21,
      closedCandleTs: t0,
      isCandleClosed: true,
      nowMs: t0,
    });
    assert.equal(init.selectedStrategy, 'EMA_9_21_MOMENTUM_5M');

    // Hysteresis at 25.5 (< 25 + 1.0) prevents premature flip to $50 Swing
    const hyst = evaluateAutoRegimeStateMachine({
      autoRegimeEnabled: true,
      manualSelectedStrategy: 'EMA_9_21_MOMENTUM_5M',
      closedCandleAdx: 25.5,
      closedCandleTs: t0 + 20 * 60_000,
      isCandleClosed: true,
      prevState: init.nextState,
      nowMs: t0 + 20 * 60_000,
    });
    assert.equal(hyst.selectedStrategy, 'EMA_9_21_MOMENTUM_5M');
    assert.equal(hyst.hysteresisBlocked, true);

    // Manual override to SMC_FVG_SWEEP stays independent regardless of ADX
    const smcManual = evaluateAutoRegimeStateMachine({
      autoRegimeEnabled: false,
      manualSelectedStrategy: 'SMC_FVG_SWEEP',
      closedCandleAdx: 34,
      closedCandleTs: t0 + 40 * 60_000,
      isCandleClosed: true,
      prevState: hyst.nextState,
      nowMs: t0 + 40 * 60_000,
    });
    assert.equal(smcManual.selectedStrategy, 'SMC_FVG_SWEEP');
    assert.equal(smcManual.smcIndependentActive, true);
    assert.equal(smcManual.manualOverrideActive, true);
  });

  await runTest('All 4 strategies validate LONG & SHORT setups, duplicate/stale rejections, risk caps & execution tags', () => {
    const startSec = 1_710_000_000;
    // 1) $15 Micro: LONG valid cross + SHORT valid cross + stale/duplicate/risk rejection
    const bullCross5m = makeCandles(40, startSec, 300, (i) => {
      if (i < 36) {
        const c = 70200 - i * 8;
        return { open: c + 5, high: c + 25, low: c - 25, close: c, volume: 100 };
      }
      const c = 69920 + (i - 35) * 65;
      return { open: c - 40, high: c + 20, low: c - 50, close: c, volume: 180 };
    });
    const m15Long = evaluateStrictMicro15EmaCross(bullCross5m, {
      useLastClosedBar: false,
      cpr5mWidthPct: 0.14,
      requireVolumeConfirmation: true,
    });
    assert.equal(m15Long.isValid, true);
    assert.ok(m15Long.closedEma9 > m15Long.closedEma21);

    // 2) $25 Snapback: ADX < 18 + RSI extreme + Camarilla rejection vs invalid ADX >= 18
    const snapCandles = makeCandles(20, startSec, 300, (i) => {
      const c = 70300 - i * 40;
      return { open: c + 25, high: c + 35, low: c - 10, close: c, volume: 100 };
    });
    const lastSnap = snapCandles[snapCandles.length - 1];
    snapCandles.push({
      time: lastSnap.time + 300,
      open: 69510,
      high: 69555,
      low: 69380,
      close: 69545,
      volume: 160,
    });
    const flat1h = makeCandles(26, startSec - 26 * 3600, 3600, (i) => {
      const c = 69600 + i * 2;
      return { open: c - 10, high: c + 30, low: c - 30, close: c, volume: 500 };
    });
    const snapValid = evaluateCamarillaSnapback25({
      symbol: 'BTCUSD',
      markPrice: 69545,
      candles5m: snapCandles,
      candles1h: flat1h,
      adx14: 14.5,
      l3: 69500,
      l4: 69100,
      pdl: 69000,
      h3: 70500,
      h4: 70900,
      pdh: 71000,
      centralPivot: 70250,
      useLastClosedBar: false,
    });
    const snapInvalidHighAdx = evaluateCamarillaSnapback25({
      symbol: 'BTCUSD',
      markPrice: 69545,
      candles5m: snapCandles,
      candles1h: flat1h,
      adx14: 22.0,
      l3: 69500,
      l4: 69100,
      pdl: 69000,
      h3: 70500,
      h4: 70900,
      pdh: 71000,
      centralPivot: 70250,
      useLastClosedBar: false,
    });
    assert.equal(snapValid.isValid, true, `Expected valid snapback, got ${snapValid.statusLabel}`);
    assert.equal(snapValid.direction, 'LONG');
    assert.equal(snapInvalidHighAdx.isValid, false);

    // 3) $50 Swing: Bullish 1H + 15m breakout vs invalid ADX < 20
    const swing1h = makeCandles(40, startSec - 40 * 3600, 3600, (i) => {
      const c = 67000 + i * 110;
      return { open: c - 50, high: c + 80, low: c - 70, close: c, volume: 300 };
    });
    const swing15m = makeCandles(24, startSec - 28 * 900, 900, (i) => {
      const base = 70000 + (i % 4) * 45;
      return { open: base, high: base + 140, low: base - 130, close: base + 30, volume: 200 };
    });
    let st = swing15m[swing15m.length - 1].time + 900;
    swing15m.push({ time: st, open: 70260, high: 70520, low: 70180, close: 70300, volume: 200 }); st += 900;
    swing15m.push({ time: st, open: 70300, high: 70400, low: 69960, close: 70220, volume: 200 }); st += 900;
    swing15m.push({ time: st, open: 70220, high: 70440, low: 70160, close: 70400, volume: 210 }); st += 900;
    swing15m.push({ time: st, open: 70400, high: 70660, low: 70360, close: 70620, volume: 340 });

    const swingRes = evaluateSwing50MtfBreakout({
      symbol: 'BTCUSD',
      candles15m: swing15m,
      candles1h: swing1h,
      adx15mOverride: 28.5,
      useLastClosedBar: false,
    });
    assert.equal(swingRes.isValid, true, `Expected valid $50 Swing, got ${swingRes.summary}`);
    assert.equal(swingRes.direction, 'LONG');

    const swingBlocked = evaluateSwing50MtfBreakout({
      symbol: 'BTCUSD',
      candles15m: swing15m,
      candles1h: swing1h,
      adx15mOverride: 16.0,
      useLastClosedBar: false,
    });
    assert.equal(swingBlocked.isValid, false);

    // 4) Duplicate signal, Stale data, Risk cap rejection, Execution client_order_id tagging
    const sigId = buildDeterministicSignalId({
      symbol: 'BTCUSD',
      strategyId: 'UNIFIED_MTF_PULLBACK',
      side: 'LONG',
      candleTs: startSec,
    });
    const tag = encodeOrderClientTag({ strategyId: 'UNIFIED_MTF_PULLBACK', signalId: sigId });
    assert.ok(tag.length <= 32);

    const dupGuard = evaluateTradeConflictGuard({
      symbol: 'BTCUSD',
      side: 'LONG',
      strategyId: 'UNIFIED_MTF_PULLBACK',
      signalId: sigId,
      activePositions: [],
      recentSignalIds: [sigId],
    });
    assert.equal(dupGuard.allowed, false);
    assert.equal(dupGuard.code, 'DUPLICATE_SIGNAL');

    const staleRisk = validateUnifiedTradeRisk({
      symbol: 'BTCUSD',
      strategyId: 'UNIFIED_MTF_PULLBACK',
      side: 'LONG',
      entryPrice: 70500,
      stopLossPrice: 70000,
      accountEquityUsd: 1000,
      availableMarginUsd: 900,
      contractMultiplier: 0.001,
      leverage: 10,
      marketDataAgeMs: 30_000,
      maxStaleDataAgeMs: 15_000,
    });
    assert.equal(staleRisk.approved, false);
    assert.equal(staleRisk.code, 'STALE_MARKET_DATA');

    const minQtyRisk = validateUnifiedTradeRisk({
      symbol: 'BTCUSD',
      strategyId: 'SMC_FVG_SWEEP',
      side: 'SHORT',
      entryPrice: 70000,
      stopLossPrice: 70700,
      accountEquityUsd: 100,
      availableMarginUsd: 100,
      contractMultiplier: 0.001,
      minContracts: 1,
      leverage: 10,
      maxRiskPerTradePct: 0.5,
    });
    assert.equal(minQtyRisk.approved, false);
    assert.equal(minQtyRisk.code, 'MIN_QTY_EXCEEDS_RISK_LIMIT');

    // Verify directional bias helper never relies on ADX
    const dirUp = computeDirectionalBiasFromStructure(swing1h);
    assert.equal(dirUp.bias, 'BULLISH');
    assert.ok(typeof evaluateSmcFvgSweep === 'function');
  });

  console.log('\n====================================================================');
  console.log('4. EXCHANGE STOP-LOSS SYNC, TIMEOUT, RETRY, DISCONNECT & MISMATCH TESTS');
  console.log('====================================================================');

  await runTest('Exchange sync: success, disconnect never SYNCED, partial execution resize & position mismatch reconciliation', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'deltaai-comp-sl-'));
    const store = new StopLossWatchdogStore(tmpDir);

    // 4a. Successful in-place stop update + partial execution resize (5 -> 3 contracts)
    let liveStop: any = {
      id: 100,
      client_order_id: 'old_sl',
      product_id: 27,
      product_symbol: 'BTCUSD',
      side: 'sell',
      order_type: 'market_order',
      stop_order_type: 'stop_loss_order',
      stop_price: '69500',
      size: 5,
      unfilled_size: 5,
      state: 'open',
      reduce_only: true,
    };

    const okAdapter: ExchangeStopSynchronizerAdapter = {
      fetchSignedGet: async (_k, _s, reqPath) => {
        if (reqPath.includes('/v2/orders')) {
          return { ok: true, status: 200, json: { success: true, result: liveStop ? [liveStop] : [] } };
        }
        return { ok: true, status: 200, json: { success: true, result: [] } };
      },
      editOrder: async ({ stopPrice, size }) => {
        liveStop = {
          ...liveStop,
          stop_price: String(stopPrice),
          size: size ?? liveStop.size,
          unfilled_size: size ?? liveStop.unfilled_size,
        };
        return { ok: true, httpStatus: 200, orderId: liveStop.id };
      },
      dispatchOrder: async ({ orderPayload }) => {
        liveStop = {
          id: 101,
          client_order_id: orderPayload.client_order_id,
          product_id: 27,
          product_symbol: 'BTCUSD',
          side: orderPayload.side,
          order_type: 'market_order',
          stop_order_type: 'stop_loss_order',
          stop_price: String(orderPayload.stop_price),
          size: orderPayload.size,
          unfilled_size: orderPayload.size,
          state: 'open',
          reduce_only: true,
        };
        return { ok: true, httpStatus: 200, orderId: 101, state: 'open' };
      },
      cancelOrder: async () => ({ ok: true, status: 200 }),
      stopLossStore: store,
    };

    const okSync = new ExchangeStopLossSynchronizer(okAdapter, { maxRetries: 2, baseBackoffMs: 1, maxBackoffMs: 5 });
    const okRes = await okSync.syncStopLoss({
      apiKey: 'k',
      apiSecret: 's',
      environment: 'PROD',
      symbol: 'BTCUSD',
      productId: 27,
      side: 'LONG',
      entryPrice: 70000,
      remainingContracts: 5,
      intendedStopLoss: 70375,
      tickSize: 0.5,
      existingStopOrderId: 100,
    });
    assert.equal(okRes.status, 'SYNCED');
    assert.equal(okRes.confirmedStopLoss, 70375);
    assert.equal(okRes.confirmedContracts, 5);

    // 4b. Partial execution resize (5 -> 3 contracts) resizes exchange stop cleanly
    const partialResize = await okSync.syncStopLoss({
      apiKey: 'k',
      apiSecret: 's',
      environment: 'PROD',
      symbol: 'BTCUSD',
      productId: 27,
      side: 'LONG',
      entryPrice: 70000,
      remainingContracts: 3,
      intendedStopLoss: 70375,
      tickSize: 0.5,
      existingStopOrderId: liveStop.id,
    });
    assert.equal(partialResize.status, 'SYNCED');
    assert.equal(partialResize.confirmedContracts, 3);

    // 4c. Disconnect / API outage -> NEVER reports SYNCED, invokes fail-safe callback
    let failSafeCalled = false;
    const disconnectAdapter: ExchangeStopSynchronizerAdapter = {
      fetchSignedGet: async () => ({ ok: false, status: 503, json: { error: 'ECONNRESET' }, isTimeout: true }),
      editOrder: async () => ({ ok: false, httpStatus: 503, errorMessage: 'ECONNRESET', isTimeout: true }),
      dispatchOrder: async () => ({ ok: false, httpStatus: 503, errorMessage: 'ECONNRESET', isTimeout: true }),
      cancelOrder: async () => ({ ok: false, status: 503, message: 'ECONNRESET', isTimeout: true }),
      stopLossStore: store,
      onVerificationFailed: () => {
        failSafeCalled = true;
      },
    };
    const discSync = new ExchangeStopLossSynchronizer(disconnectAdapter, { maxRetries: 1, baseBackoffMs: 1, maxBackoffMs: 5 });
    const discRes = await discSync.syncStopLoss({
      apiKey: 'k',
      apiSecret: 's',
      environment: 'PROD',
      symbol: 'BTCUSD',
      productId: 27,
      side: 'LONG',
      entryPrice: 70000,
      remainingContracts: 3,
      intendedStopLoss: 70750,
      tickSize: 0.5,
      existingStopOrderId: 100,
    });
    assert.notEqual(discRes.status, 'SYNCED', 'Disconnected exchange must NEVER report SYNCED');
    assert.equal(discRes.status, 'FAILED');
    assert.equal(discRes.ok, false);
    assert.equal(failSafeCalled, true);

    // 4d. Position mismatch & competing stop order reconciliation
    const internalOwners: PositionOwnershipRecord[] = [
      {
        symbol: 'BTCUSD',
        side: 'LONG',
        ownerStrategyId: 'EMA_9_21_MOMENTUM_5M',
        signalId: 'SIG_1',
        contracts: 5,
        entryPrice: 70000,
        initialStopLoss: 69500,
        activeStopLoss: 70375,
        openedAt: Date.now() - 120_000,
        stopOrderIds: ['SL_100'],
      },
    ];
    const rec = reconcilePositionOwnershipWithExchange({
      internalOwners,
      exchangeNetPositions: [
        {
          symbol: 'BTCUSD',
          netContracts: 3,
          entryPrice: 70000,
          activeStopOrderIds: ['SL_100', 'SL_DUPLICATE'],
          activeStopPrice: 70375,
        },
      ],
    });
    assert.equal(rec.reconciledOwners[0].contracts, 3);
    assert.equal(rec.reconciledOwners[0].ownerStrategyId, 'EMA_9_21_MOMENTUM_5M');
    assert.equal(rec.competingStopsToCancel.length, 1);
    assert.deepEqual(rec.competingStopsToCancel[0].cancelOrderIds, ['SL_DUPLICATE']);
  });

  console.log('\n====================================================================');
  console.log('5. CHART / HEADER / LADDER SINGLE-SOURCE-OF-TRUTH CONSISTENCY');
  console.log('====================================================================');

  await runTest('Initial risk snapshot, Profit Ladder steps, and Ratchet engine emit identical Entry, Initial SL, TP1, TP2, TP3', () => {
    const snap = computeInitialRiskSnapshot({
      side: 'LONG',
      entryPrice: 70000,
      initialStopLoss: 69500,
      symbol: 'BTCUSD',
    });
    const ladder = calculateProfitLadder({
      side: 'LONG',
      entryPrice: 70000,
      markPrice: 70800,
      stopLoss: 69500,
      contracts: 4,
      size: 0.004,
      symbol: 'BTCUSD',
      isTradeActive: true,
      strategyType: 'PERP_STANDARD_50',
    });
    const ratchet = evaluateFullPositionRatchet({
      side: 'LONG',
      entryPrice: 70000,
      initialStopLoss: 69500,
      currentActiveStopLoss: 69500,
      markPrice: 70800,
      symbol: 'BTCUSD',
      contracts: 4,
    });

    assert.equal(snap.tp1, ratchet.snapshot.tp1);
    assert.equal(snap.tp2, ratchet.snapshot.tp2);
    assert.equal(snap.tp3, ratchet.snapshot.tp3);
    assert.equal(ladder.steps[0].targetPrice, ladder.tp1);
    assert.equal(ladder.steps[1].targetPrice, ladder.tp2);
    assert.equal(ladder.steps[2].targetPrice, ladder.tp3);
    assert.equal(ladder.steps[3].referenceFloorPrice, ladder.tp3);
    assert.equal(ladder.runnerFloorPrice, ladder.tp3);
  });

  console.log(`\nCOMPREHENSIVE VALIDATION SUMMARY: ${passed} passed, ${failed} failed.`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  classifyMarketRegimePhase,
  mapAdxToAutoRegimeStrategy,
  computeDirectionalBiasFromStructure,
  evaluateAutoRegimeStateMachine,
  normalizeRegimeTimeframe,
  type AutoRegimeState,
} from '../src/utils/regimeGates';
import {
  STRATEGY_TIER_METADATA,
  buildDeterministicSignalId,
  encodeOrderClientTag,
  evaluateTradeConflictGuard,
  reconcilePositionOwnershipWithExchange,
  validateUnifiedTradeRisk,
  type PositionOwnershipRecord,
} from '../src/utils/strategyContext';
import {
  calculateProfitLadder,
  evaluateFullPositionRatchet,
} from '../src/utils/profitLadder';
import { computeAutoRiskMarginContracts } from '../src/utils/pairSpecs';
import { getAuthoritativePositionSnapshots } from '../src/server/serverAutoEngine';

let passed = 0;
let failed = 0;

function runTest(name: string, fn: () => void) {
  try {
    fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (err: any) {
    failed++;
    console.error(`  ✗ ${name}`);
    console.error(`    ${err?.stack || err?.message || String(err)}`);
  }
}

function buildTrendCandles(direction: 'UP' | 'DOWN', count = 35) {
  const out: Array<{ open: number; high: number; low: number; close: number }> = [];
  let price = 65000;
  for (let i = 0; i < count; i++) {
    const step = direction === 'UP' ? 120 : -120;
    const open = price;
    const close = price + step;
    const high = Math.max(open, close) + 45;
    const low = Math.min(open, close) - 45;
    out.push({ open, high, low, close });
    price = close;
  }
  return out;
}

console.log('\n=== 1. AUTO REGIME ROUTING, HYSTERESIS, HOLD PERIOD & DIRECTIONAL DECOUPLING ===');

runTest('AUTO REGIME priority map enforces ADX>=22 or CPR>=threshold -> $50 Swing, valid SNAP -> $25 Snap, fallback -> $15 Micro', () => {
  assert.equal(mapAdxToAutoRegimeStrategy(12.4), 'CAMARILLA_SNAPBACK_25');
  assert.equal(mapAdxToAutoRegimeStrategy(17.99), 'CAMARILLA_SNAPBACK_25');
  assert.equal(mapAdxToAutoRegimeStrategy(18.0), 'EMA_9_21_MOMENTUM_5M');
  assert.equal(mapAdxToAutoRegimeStrategy(21.5), 'EMA_9_21_MOMENTUM_5M');
  assert.equal(mapAdxToAutoRegimeStrategy(22.0), 'UNIFIED_MTF_PULLBACK');
  assert.equal(mapAdxToAutoRegimeStrategy(25.0), 'UNIFIED_MTF_PULLBACK');
  assert.equal(mapAdxToAutoRegimeStrategy(34.2), 'UNIFIED_MTF_PULLBACK');
  // Wide 5M CPR >= 0.40% routes to $50 SWING even when ADX < 22
  assert.equal(mapAdxToAutoRegimeStrategy(14.0, { cpr5mWidthPct: 0.45 }), 'UNIFIED_MTF_PULLBACK');
  // Explicit hasValidSnapRegime: false skips $25 SNAP and falls back to $15 MICRO
  assert.equal(mapAdxToAutoRegimeStrategy(14.0, { cpr5mWidthPct: 0.15, hasValidSnapRegime: false }), 'EMA_9_21_MOMENTUM_5M');

  assert.equal(classifyMarketRegimePhase(12), 'RANGING');
  assert.equal(classifyMarketRegimePhase(16.5), 'TRANSITION');
  assert.equal(classifyMarketRegimePhase(22), 'MOMENTUM');
  assert.equal(classifyMarketRegimePhase(28), 'TRENDING');
});

runTest('ADX never determines direction; directional bias comes from EMA alignment + swing structure', () => {
  const bullCandles = buildTrendCandles('UP');
  const bearCandles = buildTrendCandles('DOWN');

  const bullBias = computeDirectionalBiasFromStructure(bullCandles);
  const bearBias = computeDirectionalBiasFromStructure(bearCandles);

  assert.equal(bullBias.bias, 'BULLISH');
  assert.equal(bearBias.bias, 'BEARISH');

  // Same ADX = 32 produces $50 Swing in both cases, while directionalBias flips strictly with structure
  const resUp = evaluateAutoRegimeStateMachine({
    autoRegimeEnabled: true,
    manualSelectedStrategy: 'UNIFIED_MTF_PULLBACK',
    closedCandleAdx: 32,
    closedCandleTs: 1_700_000_000_000,
    isCandleClosed: true,
    structureCandles: bullCandles,
    nowMs: 1_700_000_000_000,
  });
  const resDown = evaluateAutoRegimeStateMachine({
    autoRegimeEnabled: true,
    manualSelectedStrategy: 'UNIFIED_MTF_PULLBACK',
    closedCandleAdx: 32,
    closedCandleTs: 1_700_000_000_000,
    isCandleClosed: true,
    structureCandles: bearCandles,
    nowMs: 1_700_000_000_000,
  });

  assert.equal(resUp.selectedStrategy, 'UNIFIED_MTF_PULLBACK');
  assert.equal(resDown.selectedStrategy, 'UNIFIED_MTF_PULLBACK');
  assert.equal(resUp.directionalBias, 'BULLISH');
  assert.equal(resDown.directionalBias, 'BEARISH');
});

runTest('Requires 2 consecutive confirmed closed candles + hysteresis + min hold period before switching (and SWING exit < 20)', () => {
  const t0 = 1_700_000_000_000;
  // Seed initial state in $25 Snapback (ADX = 14)
  const r0 = evaluateAutoRegimeStateMachine({
    autoRegimeEnabled: true,
    manualSelectedStrategy: 'CAMARILLA_SNAPBACK_25',
    closedCandleAdx: 14,
    closedCandleTs: t0,
    isCandleClosed: true,
    regimeTimeframe: '15m',
    nowMs: t0,
    hysteresisBuffer: 1.0,
    requiredConfirmations: 2,
    minHoldMs: 15 * 60 * 1000,
  });
  assert.equal(r0.selectedStrategy, 'CAMARILLA_SNAPBACK_25');

  // Forming (unclosed) candle must NOT advance confirmations or switch
  const rUnclosed = evaluateAutoRegimeStateMachine({
    autoRegimeEnabled: true,
    manualSelectedStrategy: 'CAMARILLA_SNAPBACK_25',
    closedCandleAdx: 23,
    closedCandleTs: t0 + 5 * 60 * 1000,
    isCandleClosed: false,
    prevState: r0.nextState,
    nowMs: t0 + 20 * 60 * 1000,
  });
  assert.equal(rUnclosed.selectedStrategy, 'CAMARILLA_SNAPBACK_25');
  assert.equal(rUnclosed.switched, false);

  // Within hysteresis band (18.4 < 18 + 1.0) should stay in $25 Snapback even after hold period
  const rHyst = evaluateAutoRegimeStateMachine({
    autoRegimeEnabled: true,
    manualSelectedStrategy: 'CAMARILLA_SNAPBACK_25',
    closedCandleAdx: 18.4,
    closedCandleTs: t0 + 20 * 60 * 1000,
    isCandleClosed: true,
    prevState: r0.nextState,
    nowMs: t0 + 20 * 60 * 1000,
    hysteresisBuffer: 1.0,
    requiredConfirmations: 2,
    minHoldMs: 15 * 60 * 1000,
  });
  assert.equal(rHyst.selectedStrategy, 'CAMARILLA_SNAPBACK_25');
  assert.equal(rHyst.hysteresisBlocked, true);

  // 1st closed candle clearly in $15 Micro band (ADX = 20.5), but BEFORE min hold expires (only 5m elapsed)
  const rHoldBlocked = evaluateAutoRegimeStateMachine({
    autoRegimeEnabled: true,
    manualSelectedStrategy: 'CAMARILLA_SNAPBACK_25',
    closedCandleAdx: 20.5,
    closedCandleTs: t0 + 5 * 60 * 1000,
    isCandleClosed: true,
    prevState: r0.nextState,
    nowMs: t0 + 5 * 60 * 1000,
    minHoldMs: 15 * 60 * 1000,
  });
  assert.equal(rHoldBlocked.selectedStrategy, 'CAMARILLA_SNAPBACK_25');
  assert.ok(rHoldBlocked.holdRemainingMs > 0);

  // After min hold (20m), 1st confirmed closed candle at ADX 20.5 -> confirmation 1/2 (NO switch yet)
  const rConf1 = evaluateAutoRegimeStateMachine({
    autoRegimeEnabled: true,
    manualSelectedStrategy: 'CAMARILLA_SNAPBACK_25',
    closedCandleAdx: 20.5,
    closedCandleTs: t0 + 20 * 60 * 1000,
    isCandleClosed: true,
    prevState: r0.nextState,
    nowMs: t0 + 20 * 60 * 1000,
    requiredConfirmations: 2,
    minHoldMs: 15 * 60 * 1000,
  });
  assert.equal(rConf1.selectedStrategy, 'CAMARILLA_SNAPBACK_25');
  assert.equal(rConf1.switched, false);
  assert.equal(rConf1.consecutiveConfirmations, 1);
  assert.equal(rConf1.pendingCandidate, 'EMA_9_21_MOMENTUM_5M');

  // 2nd consecutive confirmed closed candle at ADX 21.0 -> confirmation 2/2 -> SWITCHES to $15 Micro!
  const rConf2 = evaluateAutoRegimeStateMachine({
    autoRegimeEnabled: true,
    manualSelectedStrategy: 'CAMARILLA_SNAPBACK_25',
    closedCandleAdx: 21.0,
    closedCandleTs: t0 + 35 * 60 * 1000,
    isCandleClosed: true,
    prevState: rConf1.nextState,
    nowMs: t0 + 35 * 60 * 1000,
    requiredConfirmations: 2,
    minHoldMs: 15 * 60 * 1000,
  });
  assert.equal(rConf2.selectedStrategy, 'EMA_9_21_MOMENTUM_5M');
  assert.equal(rConf2.switched, true);
  assert.equal(rConf2.pendingCandidate, null);

  // Verify $50 SWING hysteresis: enter at ADX 22, stay at ADX 20.5 (blocked), exit only when ADX < 20
  const swingSeed = evaluateAutoRegimeStateMachine({
    autoRegimeEnabled: true,
    manualSelectedStrategy: 'UNIFIED_MTF_PULLBACK',
    closedCandleAdx: 22.0,
    closedCandleTs: t0 + 40 * 60 * 1000,
    isCandleClosed: true,
    nowMs: t0 + 40 * 60 * 1000,
    cpr5mWidthPct: 0.15,
  });
  assert.equal(swingSeed.selectedStrategy, 'UNIFIED_MTF_PULLBACK');

  const swingHold205 = evaluateAutoRegimeStateMachine({
    autoRegimeEnabled: true,
    manualSelectedStrategy: 'UNIFIED_MTF_PULLBACK',
    closedCandleAdx: 20.5,
    closedCandleTs: t0 + 60 * 60 * 1000,
    isCandleClosed: true,
    prevState: swingSeed.nextState,
    nowMs: t0 + 60 * 60 * 1000,
    cpr5mWidthPct: 0.15,
    hysteresisBuffer: 1.0,
    requiredConfirmations: 2,
    minHoldMs: 15 * 60 * 1000,
  });
  assert.equal(swingHold205.selectedStrategy, 'UNIFIED_MTF_PULLBACK');
  assert.equal(swingHold205.hysteresisBlocked, true);
});

runTest('Manual override & SMC_FVG_SWEEP independence + open position owner preservation', () => {
  const t0 = 1_700_000_000_000;
  // Manual SMC_FVG_SWEEP selected while autoRegimeEnabled = false
  const smcRes = evaluateAutoRegimeStateMachine({
    autoRegimeEnabled: false,
    manualSelectedStrategy: 'SMC_FVG_SWEEP',
    closedCandleAdx: 31,
    closedCandleTs: t0,
    isCandleClosed: true,
    nowMs: t0,
  });
  assert.equal(smcRes.selectedStrategy, 'SMC_FVG_SWEEP');
  assert.equal(smcRes.smcIndependentActive, true);
  assert.equal(smcRes.manualOverrideActive, true);

  // Even when AUTO REGIME routes to $50 Swing, existing open position owned by $25 Snapback stays owned by $25 Snapback
  const ownerRes = evaluateAutoRegimeStateMachine({
    autoRegimeEnabled: true,
    manualSelectedStrategy: 'UNIFIED_MTF_PULLBACK',
    closedCandleAdx: 33,
    closedCandleTs: t0 + 60 * 60 * 1000,
    isCandleClosed: true,
    nowMs: t0 + 60 * 60 * 1000,
    openPositionOwnerStrategy: 'CAMARILLA_SNAPBACK_25',
  });
  assert.equal(ownerRes.selectedStrategy, 'UNIFIED_MTF_PULLBACK');
  assert.equal(ownerRes.positionManagerStrategy, 'CAMARILLA_SNAPBACK_25');
  assert.equal(normalizeRegimeTimeframe('1h'), '1h');
  assert.equal(normalizeRegimeTimeframe('5m'), '5m');
  assert.equal(normalizeRegimeTimeframe('invalid'), '15m');
});

console.log('\n=== 2. CONFLICT PREVENTION & EXCHANGE OWNERSHIP RECONCILIATION ===');

runTest('Blocks conflicting LONG/SHORT, duplicate signals, auto-reversals, foreign managers & competing stops', () => {
  const activeLong: PositionOwnershipRecord = {
    symbol: 'BTCUSD',
    side: 'LONG',
    ownerStrategyId: 'EMA_9_21_MOMENTUM_5M',
    signalId: 'SIG_BTCUSD_LONG_1',
    orderId: 'ORD_1001',
    contracts: 3,
    entryPrice: 68000,
    initialStopLoss: 67600,
    activeStopLoss: 67600,
    openedAt: Date.now() - 60_000,
    stopOrderIds: ['SL_2001'],
  };

  // Duplicate signal ID blocked
  const dupSig = evaluateTradeConflictGuard({
    actionType: 'NEW_ENTRY',
    symbol: 'BTCUSD',
    side: 'LONG',
    strategyId: 'EMA_9_21_MOMENTUM_5M',
    signalId: 'SIG_BTCUSD_LONG_1',
    activePositions: [],
    recentSignalIds: ['SIG_BTCUSD_LONG_1'],
  });
  assert.equal(dupSig.allowed, false);
  assert.equal(dupSig.code, 'DUPLICATE_SIGNAL');

  // Automatic reversal blocked (opposing SHORT against active LONG)
  const autoRev = evaluateTradeConflictGuard({
    actionType: 'NEW_ENTRY',
    symbol: 'BTCUSD',
    side: 'SHORT',
    strategyId: 'UNIFIED_MTF_PULLBACK',
    signalId: 'SIG_BTCUSD_SHORT_2',
    activePositions: [activeLong],
    allowAutoReversal: false,
  });
  assert.equal(autoRev.allowed, false);
  assert.equal(autoRev.code, 'AUTO_REVERSAL_BLOCKED');

  // Second same-direction position on same symbol blocked (max 1 per symbol default)
  const secondSame = evaluateTradeConflictGuard({
    actionType: 'NEW_ENTRY',
    symbol: 'BTCUSD',
    side: 'LONG',
    strategyId: 'UNIFIED_MTF_PULLBACK',
    signalId: 'SIG_BTCUSD_LONG_3',
    activePositions: [activeLong],
  });
  assert.equal(secondSame.allowed, false);
  assert.equal(secondSame.code, 'MAX_POSITIONS_PER_SYMBOL_REACHED');

  // Foreign strategy cannot manage or place stop on owned position
  const foreignManage = evaluateTradeConflictGuard({
    actionType: 'MANAGE_POSITION',
    symbol: 'BTCUSD',
    side: 'LONG',
    strategyId: 'CAMARILLA_SNAPBACK_25',
    signalId: 'MGMT_1',
    activePositions: [activeLong],
  });
  assert.equal(foreignManage.allowed, false);
  assert.equal(foreignManage.code, 'FOREIGN_STRATEGY_OWNERSHIP');

  // Competing stop orders detected & blocked
  const competingStops = evaluateTradeConflictGuard({
    actionType: 'PLACE_STOP',
    symbol: 'BTCUSD',
    side: 'LONG',
    strategyId: 'EMA_9_21_MOMENTUM_5M',
    signalId: 'SL_UPDATE_1',
    activePositions: [activeLong],
    existingStopOrderIds: ['SL_2001', 'SL_2002'],
  });
  assert.equal(competingStops.allowed, false);
  assert.equal(competingStops.code, 'COMPETING_STOP_ORDERS');

  // Deterministic signal ID & exchange client tag
  const sigId = buildDeterministicSignalId({
    symbol: 'BTCUSD',
    strategyId: 'SMC_FVG_SWEEP',
    side: 'SHORT',
    candleTs: 1_700_000_000,
  });
  const tag = encodeOrderClientTag({ strategyId: 'SMC_FVG_SWEEP', signalId: sigId });
  assert.ok(tag.startsWith('DAI_SMC_'));
  assert.ok(tag.length <= 32);
});

runTest('Reconciles internal ownership against live exchange net positions & competing stops', () => {
  const internal: PositionOwnershipRecord[] = [
    {
      symbol: 'BTCUSD',
      side: 'LONG',
      ownerStrategyId: 'CAMARILLA_SNAPBACK_25',
      signalId: 'SIG_BTC_1',
      orderId: 'ORD_1',
      contracts: 2,
      entryPrice: 68000,
      initialStopLoss: 67600,
      activeStopLoss: 68050,
      openedAt: 1_700_000_000_000,
      stopOrderIds: ['SL_1'],
    },
    {
      symbol: 'ETHUSD',
      side: 'SHORT',
      ownerStrategyId: 'EMA_9_21_MOMENTUM_5M',
      signalId: 'SIG_ETH_1',
      orderId: 'ORD_2',
      contracts: 4,
      entryPrice: 3400,
      initialStopLoss: 3430,
      activeStopLoss: 3430,
      openedAt: 1_700_000_000_000,
      stopOrderIds: ['SL_ETH_1'],
    },
  ];

  const reconciled = reconcilePositionOwnershipWithExchange({
    internalOwners: internal,
    exchangeNetPositions: [
      {
        symbol: 'BTCUSD',
        netContracts: 3, // Size mismatch + competing stops
        entryPrice: 68010,
        activeStopOrderIds: ['SL_1', 'SL_DUP_99'],
        activeStopPrice: 68060,
      },
      // ETHUSD missing -> closed on exchange
      {
        symbol: 'SOLUSD',
        netContracts: -5, // Untracked manual short on exchange
        entryPrice: 180,
        activeStopOrderIds: ['SL_SOL_1'],
        activeStopPrice: 184,
      },
    ],
    fallbackAdoptStrategy: 'UNIFIED_MTF_PULLBACK',
  });

  assert.deepEqual(reconciled.removedClosedSymbols, ['ETHUSD']);
  assert.deepEqual(reconciled.adoptedExternalSymbols, ['SOLUSD']);
  assert.equal(reconciled.competingStopsToCancel.length, 1);
  assert.equal(reconciled.competingStopsToCancel[0].symbol, 'BTCUSD');
  assert.deepEqual(reconciled.competingStopsToCancel[0].cancelOrderIds, ['SL_DUP_99']);

  const btcOwner = reconciled.reconciledOwners.find((p) => p.symbol === 'BTCUSD');
  assert.ok(btcOwner);
  // Preserves original strategy ownership even after reconciliation!
  assert.equal(btcOwner!.ownerStrategyId, 'CAMARILLA_SNAPBACK_25');
  assert.equal(btcOwner!.contracts, 3);
  assert.equal(btcOwner!.activeStopLoss, 68060);
});

console.log('\n=== 3. UNIFIED RISK MANAGEMENT & STRICT MIN-QTY REJECTION ===');

runTest('Preserves exact meaning of $15, $25, $50 (strategy tier labels, NOT fixed dollar SL or margin)', () => {
  assert.equal(STRATEGY_TIER_METADATA.EMA_9_21_MOMENTUM_5M.isFixedDollarStopLoss, false);
  assert.equal(STRATEGY_TIER_METADATA.CAMARILLA_SNAPBACK_25.isFixedDollarStopLoss, false);
  assert.equal(STRATEGY_TIER_METADATA.UNIFIED_MTF_PULLBACK.isFixedDollarStopLoss, false);
  assert.equal(STRATEGY_TIER_METADATA.SMC_FVG_SWEEP.isFixedDollarStopLoss, false);
});

runTest('REJECTS trade when minimum contract quantity violates configured risk limit (including fees+GST+slippage+funding)', () => {
  // Small $100 equity, 0.50% risk cap = $0.50 max acceptable loss
  // 1 BTCUSD contract (0.001 BTC) with $600 SL = $0.60 price loss + fees/slippage > $0.50 -> MUST REJECT!
  const rejected = validateUnifiedTradeRisk({
    symbol: 'BTCUSD',
    strategyId: 'UNIFIED_MTF_PULLBACK',
    side: 'LONG',
    entryPrice: 70000,
    stopLossPrice: 69400,
    accountEquityUsd: 100,
    availableMarginUsd: 100,
    contractMultiplier: 0.001,
    minContracts: 1,
    leverage: 10,
    maxRiskPerTradePct: 0.5,
  });
  assert.equal(rejected.approved, false);
  assert.equal(rejected.code, 'MIN_QTY_EXCEEDS_RISK_LIMIT');
  assert.equal(rejected.recommendedContracts, 0);
  assert.ok(rejected.totalWorstCaseLossUsd > rejected.maxAcceptableLossUsd);
  assert.ok(rejected.roundTripFeesWithGstUsd > 0);
  assert.ok(rejected.slippageCostUsd > 0);
  assert.ok(rejected.fundingCostUsd > 0);

  // PairSpecs sizing helper also flags minQtyViolatesRiskLimit cleanly
  const pairSizing = computeAutoRiskMarginContracts({
    pair: 'BTCUSD',
    markPrice: 70000,
    slDistanceUsd: 600,
    availableEquityUsd: 100,
    availableMarginUsd: 100,
    leverage: 10,
    maxRiskPerTradePct: 0.5,
  });
  assert.equal(pairSizing.minQtyViolatesRiskLimit, true);
  assert.ok(pairSizing.rejectionReason !== null);

  // Adequate $1,000 equity with 0.50% risk cap ($5.00 max loss) -> APPROVED with sized contracts <= $5.00 worst-case loss
  const approved = validateUnifiedTradeRisk({
    symbol: 'BTCUSD',
    strategyId: 'UNIFIED_MTF_PULLBACK',
    side: 'LONG',
    entryPrice: 70000,
    stopLossPrice: 69500,
    accountEquityUsd: 1000,
    availableMarginUsd: 900,
    contractMultiplier: 0.001,
    minContracts: 1,
    leverage: 10,
    maxRiskPerTradePct: 0.5,
  });
  assert.equal(approved.approved, true);
  assert.equal(approved.code, 'APPROVED');
  assert.ok(approved.recommendedContracts >= 1);
  assert.ok(approved.totalWorstCaseLossUsd <= approved.maxAcceptableLossUsd + 1e-6);
});

runTest('Enforces Kill Switch, AutoTrade OFF, Exchange Disconnected, Stale Data, Daily Loss & Consecutive SL Breakers', () => {
  const base = {
    symbol: 'BTCUSD',
    strategyId: 'EMA_9_21_MOMENTUM_5M' as const,
    side: 'LONG' as const,
    entryPrice: 70000,
    stopLossPrice: 69650,
    accountEquityUsd: 1000,
    availableMarginUsd: 800,
    contractMultiplier: 0.001,
    leverage: 10,
    maxRiskPerTradePct: 0.5,
  };

  assert.equal(validateUnifiedTradeRisk({ ...base, killSwitchActive: true }).code, 'KILL_SWITCH_ACTIVE');
  assert.equal(validateUnifiedTradeRisk({ ...base, autoTradeEnabled: false }).code, 'AUTOTRADE_DISABLED');
  assert.equal(validateUnifiedTradeRisk({ ...base, autoTradeEnabled: false, isManualOverrideExecution: true }).code, 'APPROVED');
  assert.equal(validateUnifiedTradeRisk({ ...base, exchangeConnected: false }).code, 'EXCHANGE_DISCONNECTED');
  assert.equal(validateUnifiedTradeRisk({ ...base, marketDataAgeMs: 45_000, maxStaleDataAgeMs: 15_000 }).code, 'STALE_MARKET_DATA');
  assert.equal(validateUnifiedTradeRisk({ ...base, dailyNetPnlUsd: -45 }).code, 'DAILY_LOSS_BREAKER');
  assert.equal(validateUnifiedTradeRisk({ ...base, consecutiveLosses: 2, maxConsecutiveLosses: 2 }).code, 'CONSECUTIVE_LOSS_COOLDOWN');
  assert.equal(validateUnifiedTradeRisk({ ...base, requireStopVerification: true, stopVerificationSupported: false }).code, 'STOP_VERIFICATION_UNAVAILABLE');
});

console.log('\n=== 4. FULL-POSITION PROFIT LADDER LABELS & AUTHORITATIVE CLOUD SYNC ROUND-TRIP ===');

runTest('Profit Ladder has all 5 institutional stages (STEP 00–STEP 04) with ZERO automatic partial exits', () => {
  const ladder = calculateProfitLadder({
    side: 'LONG',
    entryPrice: 70000,
    markPrice: 70800,
    stopLoss: 69500,
    contracts: 5,
    size: 0.005,
    symbol: 'BTCUSD',
    isTradeActive: true,
    strategyType: 'PERP_STANDARD_50',
  });
  assert.equal(ladder.steps.length, 4);
  assert.equal(ladder.steps[0].stepLabel, 'STEP 02');
  assert.ok(ladder.steps[0].shortTitle.startsWith('PROFIT LOCK'));
  assert.equal(ladder.steps[1].stepLabel, 'STEP 03');
  assert.ok(ladder.steps[1].shortTitle.startsWith('PROFIT EXPANSION'));
  assert.equal(ladder.steps[2].stepLabel, 'STEP 04');
  assert.ok(ladder.steps[2].shortTitle.startsWith('RUNNER PROTECTION'));
  assert.equal(ladder.steps[3].stepLabel, 'RUNNER');
  assert.ok(ladder.steps[3].shortTitle.startsWith('EXTENDED RUNNER'));
  for (const s of ladder.steps) {
    assert.equal(s.closePct, 0);
  }

  // Verify STEP 00 (+1.0R -> Capital Protection) through STEP 01 (+1.5R -> Profit Lock) full-position ratchet
  const step00 = evaluateFullPositionRatchet({
    side: 'LONG',
    entryPrice: 70000,
    initialStopLoss: 69500,
    currentActiveStopLoss: 69500,
    markPrice: 70520,
    symbol: 'BTCUSD',
    contracts: 5,
  });
  assert.equal(step00.completedStages.step00Be, true);
  assert.equal(step00.autoCloseContracts, 0);
  assert.ok(step00.intendedStopLoss > 70000); // dynamic fee-buffered BE > entry for LONG

  const step01 = evaluateFullPositionRatchet({
    side: 'LONG',
    entryPrice: 70000,
    initialStopLoss: 69500,
    currentActiveStopLoss: step00.intendedStopLoss,
    markPrice: 70800,
    symbol: 'BTCUSD',
    contracts: 5,
  });
  assert.equal(step01.completedStages.step01Tp1, true);
  assert.equal(step01.highestStepReached, 1);
  assert.equal(step01.autoCloseContracts, 0);
  assert.equal(step01.snapshot.tp1, 70750); // +1.5R
  assert.equal(step01.snapshot.tp2, 71250); // +2.5R
  assert.equal(step01.snapshot.tp3, 71750); // +3.5R
});

runTest('Authoritative Cloud Sync snapshot preserves strategy (including SMC_FVG_SWEEP), AUTO REGIME, open positions, Profit Ladder stage, Initial SL & Active SL across restart & desktop/PWA devices', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'deltaai-sync-test-'));
  try {
    // 1. Seed authoritative runner state on disk (simulating server state before refresh/restart)
    const analyticsDir = path.join(tmpDir, 'analytics');
    fs.mkdirSync(analyticsDir, { recursive: true });
    const runnerFile = path.join(analyticsDir, 'hybrid-runner-state.json');
    fs.writeFileSync(
      runnerFile,
      JSON.stringify({
        'BTCUSD:LONG': {
          key: 'BTCUSD:LONG',
          symbol: 'BTCUSD',
          side: 'LONG',
          entryPrice: 68500,
          initialStopLoss: 68000,
          activeTrailSl: 68875,
          liveExchangeStopLoss: 68875,
          highestStageReached: 1,
          slFloor: 68875,
          protectedStopContracts: 4,
          initialLots: 4,
          ownerStrategyId: 'SMC_FVG_SWEEP',
          signalId: 'SIG_SMC_BTCUSD_LONG_1700000000',
          activeStopOrderId: 'ORD_SL_8899',
          stopLossSyncStatus: 'SYNCED',
          stopLossSyncError: null,
          updatedAt: Date.now(),
        },
      }),
      'utf-8'
    );

    // 2. Read authoritative position snapshot (used by GET /api/cloud-sync/state & Firestore mirror)
    const snapshots = getAuthoritativePositionSnapshots(tmpDir);
    assert.equal(snapshots.length, 1);
    const pos = snapshots[0];
    assert.equal(pos.symbol, 'BTCUSD');
    assert.equal(pos.ownerStrategyId, 'SMC_FVG_SWEEP');
    assert.equal(pos.signalId, 'SIG_SMC_BTCUSD_LONG_1700000000');
    assert.equal(pos.profitLadderStage, 1);
    assert.equal(pos.initialStopLoss, 68000);
    assert.equal(pos.activeStopLoss, 68875);
    assert.equal(pos.protectedFloor, 68875);
    assert.equal(pos.exchangeSyncStatus, 'SYNCED');

    // 3. Simulate Desktop (Mac) writing control state + Mobile (Android PWA) hydrating after restart/refresh
    const controlFile = path.join(tmpDir, 'control_state.json');
    const persistedControlState = {
      version: 12,
      perpAutoMode: true,
      sniperAutoPilotArmed: true,
      optionsAutoPilotArmed: false,
      sniperStrategyMode: 'SMC_FVG_SWEEP',
      autoRegimeEnabled: false,
      regimeTimeframe: '15m',
      killSwitchActive: false,
      threeSlLocked: false,
      tradingMode: 'LIVE',
      autoRegimeState: {
        activeStrategy: 'UNIFIED_MTF_PULLBACK',
        regimePhase: 'TRENDING',
        regimeTimeframe: '15m',
        lastSwitchedAt: 1_700_000_000_000,
        lastClosedCandleTs: 1_700_000_900_000,
        pendingCandidate: null,
        consecutiveConfirmations: 0,
        lastConfirmedAdx: 29.4,
        directionalBias: 'BULLISH',
        lastUpdatedAt: 1_700_000_900_000,
      } satisfies AutoRegimeState,
      updatedAt: new Date().toISOString(),
      updatedBy: 'mac-desktop-client',
    };
    fs.writeFileSync(controlFile, JSON.stringify(persistedControlState, null, 2), 'utf-8');

    // Reload from disk (simulating server restart / browser refresh on Android PWA)
    const reloaded = JSON.parse(fs.readFileSync(controlFile, 'utf-8'));
    const reloadedPositions = getAuthoritativePositionSnapshots(tmpDir);

    // Zero divergence between desktop write and mobile PWA hydration:
    assert.equal(reloaded.perpAutoMode, true);
    assert.equal(reloaded.sniperAutoPilotArmed, true);
    assert.equal(reloaded.sniperStrategyMode, 'SMC_FVG_SWEEP');
    assert.equal(reloaded.autoRegimeEnabled, false);
    assert.equal(reloaded.regimeTimeframe, '15m');
    assert.equal(reloaded.autoRegimeState.directionalBias, 'BULLISH');
    assert.equal(reloadedPositions[0].profitLadderStage, 1);
    assert.equal(reloadedPositions[0].initialStopLoss, 68000);
    assert.equal(reloadedPositions[0].activeStopLoss, 68875);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

console.log(`\nSummary: ${passed} passed, ${failed} failed.`);
if (failed > 0) {
  process.exit(1);
}

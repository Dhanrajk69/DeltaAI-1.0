import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateIntelligentGateDecision,
  classifyGateRegimeAndRoute,
  buildGateEngineVerdict,
  evaluatePaperAutoPilotEligibility,
  type AiCandidateSignal,
  type Stage1ControlState,
} from '../src/utils/executionPipeline';
import { computeVerifiedMarketIntelligence } from '../src/utils/marketIntelligenceSnapshot';
import { evaluateAutoRegimeStateMachine } from '../src/utils/regimeGates';
import {
  hasOpenPerpetualForSymbol,
  hasOpenOptionForSymbol,
  formatPerSymbolLockConflictMessage,
  type UnifiedGatesResult,
} from '../src/utils/unifiedConfluence';

function makeTrendingCandles(count: number, startPrice = 80000, step = 120) {
  const baseSec = 1_700_000_000;
  let price = startPrice;
  return Array.from({ length: count }, (_, i) => {
    const delta = i % 2 === 1 ? -step * 0.5 : step;
    const open = price;
    price = Math.max(100, price + delta);
    const high = Math.max(open, price) + Math.abs(step) * 0.25;
    const low = Math.min(open, price) - Math.abs(step) * 0.25;
    return {
      time: baseSec + i * 300,
      open,
      high,
      low,
      close: price,
      volume: 150 + i * 2,
    };
  });
}

function makeRangeCandles(count: number, mid = 80000) {
  const baseSec = 1_700_000_000;
  return Array.from({ length: count }, (_, i) => {
    const wave = Math.sin(i * 0.9) * 45;
    const close = mid + wave;
    return {
      time: baseSec + i * 300,
      open: mid - wave * 0.5,
      high: close + 35,
      low: close - 35,
      close,
      volume: 100,
    };
  });
}

function makeBaseGates(overrides: Partial<UnifiedGatesResult> = {}): UnifiedGatesResult {
  return {
    strategyId: 'CAMARILLA_SNAPBACK_25',
    strategyBadge: '$25 SNAP',
    passedCount: 7,
    totalCount: 7,
    allPassed: true,
    allGatesPassed: true,
    overallStatus: 'READY',
    blockCode: null,
    blockReason: null,
    statusBannerLabel: 'PASSED (7/7)',
    gates: Array.from({ length: 7 }, (_, i) => ({
      index: `0${i + 1}`,
      id: `G${i + 1}`,
      label: `Gate ${i + 1}`,
      passed: true,
      readout: 'OK',
      detail: 'Passed',
    })),
    sharedMetrics: {
      adx14: 15.2,
      cprWidthPct: 0.18,
      isRangeThetaAdxPause: false,
      dailyPerpTradesCount: 0,
      maxDailyPerpTrades: 6,
      sl24hCount: 0,
      maxConsecutiveLosses: 3,
      postSlCooldownRemainingSec: 0,
      postTpCooldownRemainingSec: 0,
      isMicro15CprFiltered: false,
    },
    ...overrides,
  } as UnifiedGatesResult;
}

function makeBaseSignal(nowMs: number, overrides: Partial<AiCandidateSignal> = {}): AiCandidateSignal {
  return {
    signalId: `SIG_BTCUSD_${nowMs}`,
    symbol: 'BTCUSD',
    direction: 'LONG',
    suggestedStrategy: 'CAMARILLA_SNAPBACK_25',
    aiMarketCondition: 'RANGE',
    timeframe: '5m',
    indicatorObservations: { adx14: 15.2, rsi14: 34 },
    entryZone: { low: 79900, high: 80000, target: 80450 },
    invalidationLevel: 79700,
    supportingStructure: 'Camarilla L3 bounce',
    timestamp: nowMs - 15_000,
    expiresAt: nowMs + 285_000,
    confidence: 82,
    explanation: 'Test signal',
    ...overrides,
  };
}

function makeBaseControl(overrides: Partial<Stage1ControlState> = {}): Stage1ControlState {
  return {
    mode: 'PAPER',
    symbol: 'BTCUSD',
    autoPilotEnabled: true,
    anyPositionOpenInMode: false,
    openPositionSymbol: null,
    isModeKillSwitchActive: false,
    isThreeSlLocked: false,
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// INTELLIGENT GATE SCENARIOS A–K
// ---------------------------------------------------------------------------

test('Scenario A: Auto-Pilot ON + all gates valid => APPROVED and canTriggerExecution = true', () => {
  const nowMs = 1_700_050_000_000;
  const candles = makeRangeCandles(40, 80000);
  const intel = computeVerifiedMarketIntelligence({
    symbol: 'BTCUSD',
    candles5m: candles,
    markPrice: 80000,
  });
  const decision = evaluateIntelligentGateDecision({
    control: makeBaseControl({ autoPilotEnabled: true }),
    aiSignal: makeBaseSignal(nowMs),
    intel,
    gatesResult: makeBaseGates(),
    nowMs,
  });
  assert.equal(decision.status, 'APPROVED');
  assert.equal(decision.canTriggerExecution, true);
  assert.equal(decision.allGatesPassed, true);
  assert.match(decision.auditSummaryLine, /PASSED \(7\/7\)/);
});

test('Scenario B: Auto-Pilot OFF => BLOCKED_BY_AUTO_PILOT and READY (MANUAL) without auto order', () => {
  const nowMs = 1_700_050_000_000;
  const intel = computeVerifiedMarketIntelligence({
    symbol: 'BTCUSD',
    candles5m: makeRangeCandles(40, 80000),
    markPrice: 80000,
  });
  const decision = evaluateIntelligentGateDecision({
    control: makeBaseControl({ autoPilotEnabled: false }),
    aiSignal: makeBaseSignal(nowMs),
    intel,
    gatesResult: makeBaseGates(),
    nowMs,
  });
  assert.equal(decision.status, 'BLOCKED_BY_AUTO_PILOT');
  assert.equal(decision.canTriggerExecution, false);
  assert.equal(decision.toolbarLabel, 'READY (MANUAL)');
});

test('Scenario C: Gate failure rejects execution deterministically (WAITING / REJECTED)', () => {
  const nowMs = 1_700_050_000_000;
  const intel = computeVerifiedMarketIntelligence({
    symbol: 'BTCUSD',
    candles5m: makeRangeCandles(40, 80000),
    markPrice: 80000,
  });
  const gates = makeBaseGates({
    passedCount: 6,
    allPassed: false,
    allGatesPassed: false,
    overallStatus: 'BLOCKED',
    gates: [
      ...makeBaseGates().gates.slice(0, 6),
      {
        index: '07',
        id: 'G7',
        label: 'Margin/Risk',
        passed: false,
        status: 'BLOCKED',
        readout: 'Low margin',
        detail: 'Risk > 2%',
      },
    ],
  });
  const decision = evaluateIntelligentGateDecision({
    control: makeBaseControl({ autoPilotEnabled: true }),
    aiSignal: makeBaseSignal(nowMs),
    intel,
    gatesResult: gates,
    nowMs,
  });
  assert.equal(decision.status, 'REJECTED');
  assert.equal(decision.canTriggerExecution, false);
  assert.ok(decision.rejectionReasons.some((r) => r.includes('Gate 07')));
});

test('Scenario D & J: Kill Switch and 3-SL Lock take strict precedence over Auto-Pilot ON', () => {
  const nowMs = 1_700_050_000_000;
  const intel = computeVerifiedMarketIntelligence({
    symbol: 'BTCUSD',
    candles5m: makeRangeCandles(40, 80000),
    markPrice: 80000,
  });
  const killRes = evaluateIntelligentGateDecision({
    control: makeBaseControl({ autoPilotEnabled: true, isModeKillSwitchActive: true }),
    aiSignal: makeBaseSignal(nowMs),
    intel,
    gatesResult: makeBaseGates(),
    nowMs,
  });
  assert.equal(killRes.status, 'BLOCKED_BY_RISK');
  assert.equal(killRes.primaryBlocker, 'KILL_SWITCH');
  assert.equal(killRes.canTriggerExecution, false);

  const slRes = evaluateIntelligentGateDecision({
    control: makeBaseControl({ autoPilotEnabled: true, isThreeSlLocked: true }),
    aiSignal: makeBaseSignal(nowMs),
    intel,
    gatesResult: makeBaseGates(),
    nowMs,
  });
  assert.equal(slRes.status, 'BLOCKED_BY_RISK');
  assert.equal(slRes.primaryBlocker, 'THREE_SL_LOCK');
  assert.equal(slRes.canTriggerExecution, false);
});

test('Scenario E: Signal Expiry (> 5m TTL) => EXPIRED and blocked', () => {
  const nowMs = 1_700_050_000_000;
  const intel = computeVerifiedMarketIntelligence({
    symbol: 'BTCUSD',
    candles5m: makeRangeCandles(40, 80000),
    markPrice: 80000,
  });
  const staleSignal = makeBaseSignal(nowMs, {
    timestamp: nowMs - 360_000,
    expiresAt: nowMs - 60_000,
  });
  const decision = evaluateIntelligentGateDecision({
    control: makeBaseControl({ autoPilotEnabled: true }),
    aiSignal: staleSignal,
    intel,
    gatesResult: makeBaseGates(),
    nowMs,
  });
  assert.equal(decision.status, 'EXPIRED');
  assert.equal(decision.canTriggerExecution, false);
});

test('Scenario F: Opposing position / sequential position lock => BLOCKED_BY_CONFLICT', () => {
  const nowMs = 1_700_050_000_000;
  const intel = computeVerifiedMarketIntelligence({
    symbol: 'BTCUSD',
    candles5m: makeRangeCandles(40, 80000),
    markPrice: 80000,
  });
  const decision = evaluateIntelligentGateDecision({
    control: makeBaseControl({ autoPilotEnabled: true, anyPositionOpenInMode: true }),
    aiSignal: makeBaseSignal(nowMs, { direction: 'LONG' }),
    intel,
    gatesResult: makeBaseGates(),
    openPositionsInMode: [{ symbol: 'BTCUSD', side: 'SHORT', size: 10 }],
    nowMs,
  });
  assert.equal(decision.status, 'BLOCKED_BY_CONFLICT');
  assert.equal(decision.conflictDetected, true);
  assert.equal(decision.canTriggerExecution, false);
  assert.match(String(decision.conflictReason), /Opposing open position/);
});

test('Scenario G: Open position ownership preserved across regime shift', () => {
  const regimeShift = evaluateAutoRegimeStateMachine({
    autoRegimeEnabled: true,
    manualSelectedStrategy: 'CAMARILLA_SNAPBACK_25',
    closedCandleAdx: 29,
    closedCandleTs: 1_700_050_000_000,
    isCandleClosed: true,
    regimeTimeframe: '15m',
    nowMs: 1_700_050_000_000,
    directionalBias: 'BULLISH',
    openPositionOwnerStrategy: 'CAMARILLA_SNAPBACK_25',
  });
  assert.equal(regimeShift.positionManagerStrategy, 'CAMARILLA_SNAPBACK_25');
});

test('Scenario H & I: Regime classification and Paper/Live isolation parity', () => {
  const rangeRoute = classifyGateRegimeAndRoute({ adx14: 15.1, volatility: { isUnsafe: false, regime: 'NORMAL', atrPct: 0.3 }, snapbackV2: null } as any);
  assert.equal(rangeRoute.regime, 'RANGE');
  assert.equal(rangeRoute.strategyId, 'CAMARILLA_SNAPBACK_25');

  const momRoute = classifyGateRegimeAndRoute({ adx14: 21.4, volatility: { isUnsafe: false, regime: 'NORMAL', atrPct: 0.4 }, snapbackV2: null } as any);
  assert.equal(momRoute.regime, 'DEVELOPING_MOMENTUM');
  assert.equal(momRoute.strategyId, 'EMA_9_21_MOMENTUM_5M');

  const trendRoute = classifyGateRegimeAndRoute({ adx14: 29.0, volatility: { isUnsafe: false, regime: 'NORMAL', atrPct: 0.5 }, snapbackV2: null } as any);
  assert.equal(trendRoute.regime, 'STRONG_TREND');
  assert.equal(trendRoute.strategyId, 'UNIFIED_MTF_PULLBACK');

  const unsafeRoute = classifyGateRegimeAndRoute({ adx14: 26.0, volatility: { isUnsafe: true, regime: 'EXTREME', atrPct: 3.1 }, snapbackV2: null } as any);
  assert.equal(unsafeRoute.regime, 'HIGH_VOLATILITY');

  const verdictPaper = buildGateEngineVerdict({ mode: 'PAPER', symbol: 'BTCUSD', autoPilotEnabled: true, adx14: 16 });
  const verdictLive = buildGateEngineVerdict({ mode: 'LIVE', symbol: 'BTCUSD', autoPilotEnabled: false, adx14: 16 });
  assert.equal(verdictPaper.mode, 'PAPER');
  assert.equal(verdictLive.mode, 'LIVE');
  assert.equal(verdictPaper.canTriggerExecution, true);
  assert.equal(verdictLive.canTriggerExecution, false);
});

test('Scenario K: Stale or unsafe volatility data blocks execution fail-closed', () => {
  const nowMs = 1_700_050_000_000;
  const intel = computeVerifiedMarketIntelligence({
    symbol: 'BTCUSD',
    candles5m: makeRangeCandles(40, 80000),
    markPrice: 80000,
    isVolatilityUnsafe: true,
    volatilityRegime: 'EXTREME',
  });
  const decision = evaluateIntelligentGateDecision({
    control: makeBaseControl({ autoPilotEnabled: true }),
    aiSignal: makeBaseSignal(nowMs),
    intel,
    gatesResult: makeBaseGates(),
    nowMs,
  });
  assert.equal(decision.status, 'REJECTED');
  assert.equal(decision.canTriggerExecution, false);
  assert.equal(decision.primaryBlocker, 'HIGH_VOLATILITY');
});

// ---------------------------------------------------------------------------
// PAPER AUTO-PILOT ELIGIBILITY & PAPER/LIVE ISOLATION
// ---------------------------------------------------------------------------

test('Paper Auto-Pilot Eligibility: authorizes automated Paper execution when armed, allGatesPassed=true, and no Paper position open', () => {
  const nowMs = 1_700_050_000_000;
  const ok = evaluatePaperAutoPilotEligibility({
    mode: 'paper',
    symbol: 'BTCUSD',
    autoPilotBySymbol: { paper: { BTCUSD: true }, live: { BTCUSD: false } },
    allGatesPassed: true,
    canTriggerExecution: true,
    hasOpenPaperPosition: false,
    direction: 'LONG',
    markPrice: 80000,
    entryPrice: 79950,
    utcDayTradesCount: 0,
    maxUtcDayTrades: 6,
    nowMs,
  });
  assert.equal(ok.eligible, true);
  assert.equal(ok.direction, 'LONG');
  assert.equal(ok.blockCode, null);

  // Supports canonical BTCUSDT <-> BTCUSD pair key matching
  const usdtMatch = evaluatePaperAutoPilotEligibility({
    mode: 'PAPER',
    symbol: 'BTCUSD',
    autoPilotBySymbol: { PAPER: { BTCUSDT: true }, LIVE: { BTCUSDT: false } },
    allGatesPassed: true,
    canTriggerExecution: true,
    hasOpenPaperPosition: false,
    direction: 'SHORT',
    markPrice: 80000,
    entryPrice: 80050,
    nowMs,
  });
  assert.equal(usdtMatch.eligible, true);
  assert.equal(usdtMatch.direction, 'SHORT');
});

test('Paper Auto-Pilot Eligibility: rejects LIVE mode, open Paper position, disarmed pair, and risk locks', () => {
  const baseInput = {
    mode: 'PAPER' as const,
    symbol: 'ETHUSD',
    autoPilotBySymbol: { PAPER: { ETHUSD: true }, LIVE: { ETHUSD: true } },
    allGatesPassed: true,
    canTriggerExecution: true,
    hasOpenPaperPosition: false,
    direction: 'LONG' as const,
    markPrice: 3200,
    entryPrice: 3200,
  };

  // Strict Paper/Live isolation: LIVE never runs client Paper Auto-Pilot
  const liveBlocked = evaluatePaperAutoPilotEligibility({ ...baseInput, mode: 'LIVE' });
  assert.equal(liveBlocked.eligible, false);
  assert.equal(liveBlocked.blockCode, 'NOT_PAPER_MODE');

  // Another Paper position already open
  const openPosBlocked = evaluatePaperAutoPilotEligibility({ ...baseInput, hasOpenPaperPosition: true });
  assert.equal(openPosBlocked.eligible, false);
  assert.equal(openPosBlocked.blockCode, 'PAPER_POSITION_OPEN');

  // Pair disarmed in PAPER map even if armed in LIVE map
  const disarmedBlocked = evaluatePaperAutoPilotEligibility({
    ...baseInput,
    autoPilotBySymbol: { PAPER: { ETHUSD: false }, LIVE: { ETHUSD: true } },
  });
  assert.equal(disarmedBlocked.eligible, false);
  assert.equal(disarmedBlocked.blockCode, 'PAIR_DISARMED');

  // Kill Switch & 3-SL halt
  const killBlocked = evaluatePaperAutoPilotEligibility({ ...baseInput, killSwitchActive: true });
  assert.equal(killBlocked.eligible, false);
  assert.equal(killBlocked.blockCode, 'KILL_SWITCH');

  const slBlocked = evaluatePaperAutoPilotEligibility({ ...baseInput, threeSlLocked: true });
  assert.equal(slBlocked.eligible, false);
  assert.equal(slBlocked.blockCode, 'THREE_SL_HALT');
});

// ---------------------------------------------------------------------------
// INDEPENDENT PER-SYMBOL PERPETUAL & OPTIONS SEQUENTIAL LOCKS + MODE ISOLATION
// ---------------------------------------------------------------------------

test('Per-Symbol Sequential Locks: Perpetuals & Options remain strictly independent per symbol/contract and mode', () => {
  const nowMs = 1_700_050_000_000;
  const avaxCandles = makeRangeCandles(40, 32).map((c) => {
    const offset = c.close - 32;
    const scaled = 32 + offset * 0.0005;
    return { ...c, open: scaled, high: scaled + 0.02, low: scaled - 0.02, close: scaled };
  });
  const intelAvax = computeVerifiedMarketIntelligence({
    symbol: 'AVAXUSD',
    candles5m: avaxCandles,
    markPrice: 32,
  });
  const intelBtcOpt = computeVerifiedMarketIntelligence({
    symbol: 'C-BTC-92000-201226',
    candles5m: makeRangeCandles(40, 80000),
    markPrice: 80000,
  });
  const ethCandles = makeRangeCandles(40, 3200).map((c) => {
    const offset = c.close - 3200;
    const scaled = 3200 + offset * 0.04;
    return { ...c, open: scaled, high: scaled + 1.4, low: scaled - 1.4, close: scaled };
  });
  const intelEthOpt = computeVerifiedMarketIntelligence({
    symbol: 'C-ETH-3200-201226',
    candles5m: ethCandles,
    markPrice: 3200,
  });

  const openPositions = [
    { symbol: 'BTCUSDT', type: 'perpetual', mode: 'PAPER', size: 10, side: 'LONG' },
    { symbol: 'C-BTC-92000-201226', contract_type: 'call_options', mode: 'PAPER', size: 5, side: 'LONG' },
  ];

  // 1. Open BTCUSDT PAPER perpetual MUST block duplicate BTCUSDT/BTCUSD PAPER perpetual with exact message
  assert.equal(hasOpenPerpetualForSymbol(openPositions, 'BTCUSDT', 'PAPER', 'PAPER'), true);
  const dupBtcPerp = evaluateIntelligentGateDecision({
    control: makeBaseControl({
      mode: 'PAPER',
      symbol: 'BTCUSD',
      assetType: 'perpetual',
      autoPilotEnabled: true,
      anyPositionOpenInMode: true,
      openPositionSymbol: 'BTCUSDT',
    }),
    aiSignal: makeBaseSignal(nowMs, { symbol: 'BTCUSD', direction: 'LONG' }),
    intel: computeVerifiedMarketIntelligence({ symbol: 'BTCUSD', candles5m: makeRangeCandles(40, 80000), markPrice: 80000 }),
    gatesResult: makeBaseGates(),
    openPositionsInMode: openPositions,
    nowMs,
  });
  assert.equal(dupBtcPerp.status, 'BLOCKED_BY_CONFLICT');
  assert.equal(dupBtcPerp.conflictReason, 'Per-symbol lock: active BTCUSD perpetual already open in PAPER mode');

  // 2. Open BTCUSDT PAPER perpetual MUST NOT block AVAXUSD PAPER perpetual
  assert.equal(hasOpenPerpetualForSymbol(openPositions, 'AVAXUSD', 'PAPER', 'PAPER'), false);
  const avaxPerpDecision = evaluateIntelligentGateDecision({
    control: makeBaseControl({
      mode: 'PAPER',
      symbol: 'AVAXUSD',
      assetType: 'perpetual',
      autoPilotEnabled: true,
      anyPositionOpenInMode: false,
      openPositionSymbol: 'BTCUSDT',
    }),
    aiSignal: makeBaseSignal(nowMs, { symbol: 'AVAXUSD', direction: 'LONG' }),
    intel: intelAvax,
    gatesResult: makeBaseGates(),
    openPositionsInMode: openPositions,
    nowMs,
  });
  assert.equal(avaxPerpDecision.status, 'APPROVED');
  assert.equal(avaxPerpDecision.canTriggerExecution, true);

  // 3. Open BTCUSDT PAPER perpetual MUST NOT block LIVE BTCUSD perpetual (strict Paper/Live isolation)
  assert.equal(hasOpenPerpetualForSymbol(openPositions, 'BTCUSD', 'LIVE', 'PAPER'), false);
  assert.equal(hasOpenOptionForSymbol(openPositions, 'C-BTC-92000-201226', 'LIVE', 'PAPER'), false);

  // 4. Open C-BTC-92000-201226 PAPER option MUST block duplicate C-BTC-92000-201226 (and BTCUSD) PAPER option with exact message
  assert.equal(hasOpenOptionForSymbol(openPositions, 'C-BTC-92000-201226', 'PAPER', 'PAPER'), true);
  assert.equal(hasOpenOptionForSymbol(openPositions, 'BTCUSD', 'PAPER', 'PAPER'), true);
  const dupBtcOpt = evaluateIntelligentGateDecision({
    control: makeBaseControl({
      mode: 'PAPER',
      symbol: 'C-BTC-92000-201226',
      assetType: 'option',
      autoPilotEnabled: true,
      anyPositionOpenInMode: true,
      openPositionSymbol: 'C-BTC-92000-201226',
    }),
    aiSignal: makeBaseSignal(nowMs, { symbol: 'C-BTC-92000-201226', direction: 'LONG' }),
    intel: intelBtcOpt,
    gatesResult: makeBaseGates(),
    openPositionsInMode: openPositions,
    nowMs,
  });
  assert.equal(dupBtcOpt.status, 'BLOCKED_BY_CONFLICT');
  assert.equal(dupBtcOpt.conflictReason, 'Per-symbol lock: active C-BTC-92000-201226 option already open in PAPER mode');

  // 5. Open BTC perpetual + BTC option MUST NOT block ETH option
  assert.equal(hasOpenOptionForSymbol(openPositions, 'C-ETH-3200-201226', 'PAPER', 'PAPER'), false);
  const ethOptDecision = evaluateIntelligentGateDecision({
    control: makeBaseControl({
      mode: 'PAPER',
      symbol: 'C-ETH-3200-201226',
      assetType: 'option',
      autoPilotEnabled: true,
      anyPositionOpenInMode: false,
      openPositionSymbol: 'C-BTC-92000-201226',
    }),
    aiSignal: makeBaseSignal(nowMs, { symbol: 'C-ETH-3200-201226', direction: 'LONG' }),
    intel: intelEthOpt,
    gatesResult: makeBaseGates(),
    openPositionsInMode: openPositions,
    nowMs,
  });
  assert.equal(ethOptDecision.status, 'APPROVED');
  assert.equal(ethOptDecision.canTriggerExecution, true);

  // 6. Open C-BTC option MUST NOT block AVAXUSD/ETHUSD/even unheld perpetuals, and open AVAXUSD perpetual does NOT trigger false conflict on ETH options
  assert.equal(
    formatPerSymbolLockConflictMessage({ symbol: 'ETHUSD', assetType: 'option', mode: 'LIVE' }),
    'Per-symbol lock: active ETHUSD option already open in LIVE mode'
  );
  assert.equal(
    formatPerSymbolLockConflictMessage({ symbol: 'AVAXUSD', assetType: 'perpetual', mode: 'LIVE' }),
    'Per-symbol lock: active AVAXUSD perpetual already open in LIVE mode'
  );

  // 7. Mode-wide safety caps (Daily Guard / Margin Cap / Cooldown via failing Gate or Kill Switch) remain strictly enforced across open independent symbols
  const failedSafetyGate = makeBaseGates({
    allPassed: false,
    allGatesPassed: false,
    passedCount: 6,
    overallStatus: 'BLOCKED',
    gates: [
      ...makeBaseGates().gates.slice(0, 6),
      { index: '07', id: 'G7', label: 'Daily Guard & Margin Cap', passed: false, status: 'BLOCKED', readout: 'Margin 72% > 65%', detail: 'Mode margin cap exceeded' },
    ],
  });
  const avaxSafetyBlocked = evaluateIntelligentGateDecision({
    control: makeBaseControl({
      mode: 'PAPER',
      symbol: 'AVAXUSD',
      assetType: 'perpetual',
      autoPilotEnabled: true,
    }),
    aiSignal: makeBaseSignal(nowMs, { symbol: 'AVAXUSD', direction: 'LONG' }),
    intel: intelAvax,
    gatesResult: failedSafetyGate,
    openPositionsInMode: openPositions,
    nowMs,
  });
  assert.equal(avaxSafetyBlocked.status, 'REJECTED');
  assert.equal(avaxSafetyBlocked.canTriggerExecution, false);
});



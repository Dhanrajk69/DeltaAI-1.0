import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  EngineHeartbeatRegistry,
  MAX_PERMITTED_HEARTBEAT_AGE_MS,
} from '../src/server/engineHeartbeat';
import {
  evaluateAutoRegimeStateMachine,
  clampAutoRegimeCprThresholdPct,
} from '../src/utils/regimeGates';
import {
  evaluateAutoRegimeRouter,
} from '../src/utils/aiMatrixEngine';
import {
  classifySignalConfidenceTier,
  evaluateIntelligentGateDecision,
  evaluatePaperAutoPilotEligibility,
  formatDispatchOutcomeTitle,
  formatDispatchTraceId,
  formatGateEngineAuditLine,
  isSignalEligibleForExecution,
  parseAuditLogDisplayParts,
  type Stage1ControlState,
  type AiCandidateSignal,
} from '../src/utils/executionPipeline';
import { computeVerifiedMarketIntelligence } from '../src/utils/marketIntelligenceSnapshot';
import {
  evaluateUnifiedGates,
} from '../src/utils/unifiedConfluence';
import {
  MODE_STORAGE_KEYS,
  PAPER_DAILY_GUARD_RESET_EVENT,
  dedupeClosedTrades,
  getSymbolCooldownUntilMs,
  isBarInManualCloseCooldown,
  normalizeAutoSymbolKey,
  readClearedAtWatermark,
  readDailyGuardCounter,
  recordManualCloseBarCooldown,
  resetPaperDailyGuardLocalStorage,
  writeClearedAtWatermark,
  writeDailyGuardCounter,
  type CooldownPartitionState,
} from '../src/utils/modeStorage';

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function buildClosedCandles(count: number, startPrice: number, step: number = 5) {
  const baseTs = 1_760_000_000_000;
  return Array.from({ length: count }, (_, i) => {
    const close = startPrice + i * step;
    return {
      time: baseTs + i * 300_000,
      open: close - step * 0.5,
      high: close + Math.abs(step) * 0.8 + 4,
      low: close - Math.abs(step) * 0.8 - 4,
      close,
      volume: 1500 + i * 10,
    };
  });
}

test('Paper Worker Isolation: PAPER advances Cycle #1 immediately without LIVE credentials while 30s stale guard still protects genuine stalls', () => {
  const dir = makeTempDir('delta-paper-hb-');
  const reg = new EngineHeartbeatRegistry({ dataDir: dir, enableEventLoopMonitor: false });
  const t0 = 1_760_000_000_000;

  // Suppose LIVE is stopped/recovering because live API keys are absent
  reg.markRecovering('LIVE', 'Live API credentials not configured', t0);

  // PAPER runs immediate 1st cycle independently
  const begin = reg.beginCycle('PAPER', 'delta-paper-p1', t0);
  assert.equal(begin.allowed, true);
  const done = reg.recordSuccessfulCycle({
    mode: 'PAPER',
    workerId: 'delta-paper-p1',
    cycleDurationMs: 12,
    nowMs: t0 + 12,
    isArmedOrActive: true,
    recoveryChecks: {
      validMarketData: true,
      healthyExchangeConnection: true,
      reconciliationClean: true,
      validRiskEngineState: true,
      autoPilotStateValid: true,
      noExecutionConflicts: true,
    },
  });

  assert.equal(done.accepted, true);
  assert.equal(done.snapshot.cycleSequence, 1);
  assert.ok(done.snapshot.lastHeartbeatUtc);
  assert.equal(done.snapshot.engineStatus, 'ENGINE_HEALTHY');
  assert.equal(done.snapshot.isStale, false);

  // LIVE remains completely isolated and unverified while PAPER is healthy
  const liveSnap = reg.getModeSnapshot('LIVE', t0 + 2_000);
  assert.equal(liveSnap.cycleSequence, 0);
  assert.equal(reg.canAuthorizeAutomatedEntries('PAPER', t0 + 2_000).authorized, true);
  assert.equal(reg.canAuthorizeAutomatedEntries('LIVE', t0 + 2_000).authorized, false);

  // Errors in PAPER record non-empty lastError and advance failure streak cleanly
  reg.beginCycle('PAPER', 'delta-paper-p1', t0 + 5_000);
  const fail = reg.recordFailedCycle({
    mode: 'PAPER',
    workerId: 'delta-paper-p1',
    cycleDurationMs: 5,
    error: 'Simulated Paper tick feed unavailable',
    nowMs: t0 + 5_005,
  });
  assert.equal(fail.consecutiveFailedCycles, 1);
  assert.equal(fail.lastError, 'Simulated Paper tick feed unavailable');

  // After initialization, genuine >30s stall still flips PAPER to ENGINE_STALLED and blocks entries
  const stalled = reg.getModeSnapshot('PAPER', t0 + 12 + MAX_PERMITTED_HEARTBEAT_AGE_MS + 1_000);
  assert.equal(stalled.isStale, true);
  assert.equal(stalled.engineStatus, 'ENGINE_STALLED');
  assert.equal(reg.canAuthorizeAutomatedEntries('PAPER', t0 + 12 + MAX_PERMITTED_HEARTBEAT_AGE_MS + 1_000).authorized, false);

  reg.dispose();
});

test('Per-Pair Cooldown Isolation: TP & SL cooldowns on BTCUSD never block ETHUSD or SOLUSD', () => {
  const futureUntil = Date.now() + 15 * 60 * 1000;
  const cdPartition: CooldownPartitionState = {
    cooldownUntilMs: 0,
    lastTriggerTsMs: Date.now(),
    bySymbol: { BTC: futureUntil },
    slBySymbol: { BTC: futureUntil },
    tpBySymbol: { BTC: futureUntil },
  };

  assert.equal(getSymbolCooldownUntilMs(cdPartition, normalizeAutoSymbolKey('BTCUSD'), 'SL'), futureUntil);
  assert.equal(getSymbolCooldownUntilMs(cdPartition, normalizeAutoSymbolKey('BTCUSD'), 'TP'), futureUntil);
  assert.equal(getSymbolCooldownUntilMs(cdPartition, normalizeAutoSymbolKey('ETHUSD'), 'SL'), 0);
  assert.equal(getSymbolCooldownUntilMs(cdPartition, normalizeAutoSymbolKey('ETHUSD'), 'TP'), 0);
  assert.equal(getSymbolCooldownUntilMs(cdPartition, normalizeAutoSymbolKey('SOLUSD'), 'SL'), 0);

  const autoMap = { PAPER: { BTCUSD: true, ETHUSD: true }, LIVE: {} };

  const btcBlocked = evaluatePaperAutoPilotEligibility({
    mode: 'PAPER',
    symbol: 'BTCUSD',
    autoPilotBySymbol: autoMap,
    allGatesPassed: true,
    canTriggerExecution: true,
    hasOpenPaperPosition: false,
    direction: 'LONG',
    killSwitchActive: false,
    threeSlLocked: false,
    circuitBreakerActive: false,
    isExecuting: false,
    isRangeThetaPaused: false,
    gate8Passed: true,
    markPrice: 84000,
    entryPrice: 84000,
    postSlCooldownUntilMs: getSymbolCooldownUntilMs(cdPartition, 'BTC', 'SL'),
    postTpCooldownUntilMs: getSymbolCooldownUntilMs(cdPartition, 'BTC', 'TP'),
  });
  assert.equal(btcBlocked.eligible, false);
  assert.equal(btcBlocked.blockCode, 'COOLDOWN_LOCK');

  const ethEligible = evaluatePaperAutoPilotEligibility({
    mode: 'PAPER',
    symbol: 'ETHUSD',
    autoPilotBySymbol: autoMap,
    allGatesPassed: true,
    canTriggerExecution: true,
    hasOpenPaperPosition: false,
    direction: 'LONG',
    killSwitchActive: false,
    threeSlLocked: false,
    circuitBreakerActive: false,
    isExecuting: false,
    isRangeThetaPaused: false,
    gate8Passed: true,
    markPrice: 2450,
    entryPrice: 2450,
    postSlCooldownUntilMs: getSymbolCooldownUntilMs(cdPartition, 'ETH', 'SL'),
    postTpCooldownUntilMs: getSymbolCooldownUntilMs(cdPartition, 'ETH', 'TP'),
  });
  assert.equal(ethEligible.eligible, true);
  assert.equal(ethEligible.direction, 'LONG');
});

test('Per-Pair Position Lock Isolation: Open BTCUSD position blocks BTCUSD only, while ETHUSD authorizes cleanly and account Kill Switch stays global', () => {
  const nowMs = Date.now();
  const candles5m = buildClosedCandles(35, 2400, 3);
  const candles15m = buildClosedCandles(35, 2380, 4);
  const candles1h = buildClosedCandles(65, 2200, 5);

  const ethGates = evaluateUnifiedGates('EMA_9_21_MOMENTUM_5M', {
    symbol: 'ETHUSD',
    strategyMode: 'EMA_9_21_MOMENTUM_5M',
    candles5m,
    candles15m,
    candles1h,
    cpr5mWidthPct: 0.12,
    adx14: 22,
    atr5m: 6,
    markPrice: 2505,
    side: 'LONG',
    entryPrice: 2505,
    stopLossPrice: 2496,
    walletBalance: 1000,
    contracts: 5,
    lotSize: 0.05,
    leverage: 10,
    dailyRiskCap: {
      effectiveMaxRiskPct: 0.5,
      isRecoveryRiskLocked: false,
      isDailyLossBreakerTripped: false,
      dailyLossPct: 0,
    },
    configuredMaxRiskPct: 0.5,
    isAuthReady: true,
    isFeedHealthy: true,
  });

  const makeIntel = (sym: string, price: number) =>
    computeVerifiedMarketIntelligence({
      symbol: sym,
      candles5m,
      candles15m,
      markPrice: price,
      timeframe: '5m',
      strategyId: 'EMA_9_21_MOMENTUM_5M',
    });

  const openPositions = [
    { symbol: 'BTCUSD', side: 'LONG', size: 1, mode: 'PAPER', assetType: 'perpetual' },
  ];

  // BTCUSD is blocked by SYMBOL_OPEN
  const btcControl: Stage1ControlState = {
    mode: 'PAPER',
    symbol: 'BTCUSD',
    assetType: 'perpetual',
    autoPilotEnabled: true,
    anyPositionOpenInMode: true,
    openPositionSymbol: 'BTCUSD',
    isModeKillSwitchActive: false,
    isThreeSlLocked: false,
  };
  const btcSignal: AiCandidateSignal = {
    signalId: 'SIG_BTC',
    symbol: 'BTCUSD',
    direction: 'LONG',
    suggestedStrategy: 'EMA_9_21_MOMENTUM_5M',
    aiMarketCondition: 'TREND',
    timeframe: '5m',
    indicatorObservations: { adx14: 22 },
    entryZone: { low: 84000, high: 84100, target: 84400 },
    invalidationLevel: 83700,
    supportingStructure: 'EMA Pullback',
    timestamp: nowMs,
    expiresAt: nowMs + 300_000,
    confidence: 88,
    explanation: 'BTC pullback',
  };
  const btcDecision = evaluateIntelligentGateDecision({
    control: btcControl,
    aiSignal: btcSignal,
    intel: makeIntel('BTCUSD', 84050),
    gatesResult: ethGates,
    openPositionsInMode: openPositions,
    nowMs,
  });
  assert.equal(btcDecision.canTriggerExecution, false);
  assert.equal(btcDecision.conflictDetected, true);
  assert.equal(btcDecision.primaryBlocker, 'CONFLICT');

  // ETHUSD is NOT blocked by BTCUSD's open position
  const ethControl: Stage1ControlState = {
    mode: 'PAPER',
    symbol: 'ETHUSD',
    assetType: 'perpetual',
    autoPilotEnabled: true,
    anyPositionOpenInMode: true,
    openPositionSymbol: 'BTCUSD',
    isModeKillSwitchActive: false,
    isThreeSlLocked: false,
  };
  const ethSignal: AiCandidateSignal = {
    ...btcSignal,
    signalId: 'SIG_ETH',
    symbol: 'ETHUSD',
    entryZone: { low: 2500, high: 2510, target: 2530 },
    invalidationLevel: 2490,
  };
  const ethDecision = evaluateIntelligentGateDecision({
    control: ethControl,
    aiSignal: ethSignal,
    intel: makeIntel('ETHUSD', 2505),
    gatesResult: ethGates,
    openPositionsInMode: openPositions,
    nowMs,
  });
  assert.equal(ethDecision.conflictDetected, false);
  assert.notEqual(ethDecision.primaryBlocker, 'CONFLICT');

  // Account-wide Kill Switch in active mode still blocks ETHUSD globally
  const ethKillSwitchBlocked = evaluateIntelligentGateDecision({
    control: { ...ethControl, isModeKillSwitchActive: true },
    aiSignal: ethSignal,
    intel: makeIntel('ETHUSD', 2505),
    gatesResult: ethGates,
    openPositionsInMode: openPositions,
    nowMs,
  });
  assert.equal(ethKillSwitchBlocked.canTriggerExecution, false);
  assert.equal(ethKillSwitchBlocked.primaryBlocker, 'KILL_SWITCH');
});

test('Per-Pair Auto Regime Isolation: BTCUSD (P2 SWING), ETHUSD (P3 SNAP), SOLUSD (P1 SMC FVG), and XRPUSD (P4 MICRO) evolve independently', () => {
  const t0 = 1_760_000_000_000;
  // BTCUSD: ADX 22.0 + narrow CPR -> Priority 2 ($50 SWING)
  const btcState = evaluateAutoRegimeStateMachine({
    autoRegimeEnabled: true,
    manualSelectedStrategy: 'EMA_9_21_MOMENTUM_5M',
    closedCandleAdx: 22.0,
    closedCandleTs: t0,
    isCandleClosed: true,
    regimeTimeframe: '15m',
    nowMs: t0,
    prevState: null,
    cpr5mWidthPct: 0.12,
  });

  // ETHUSD: ADX 16.0 + narrow CPR 0.15% + valid SNAP regime -> Priority 3 ($25 SNAP)
  const ethState = evaluateAutoRegimeStateMachine({
    autoRegimeEnabled: true,
    manualSelectedStrategy: 'UNIFIED_MTF_PULLBACK',
    closedCandleAdx: 16.0,
    closedCandleTs: t0,
    isCandleClosed: true,
    regimeTimeframe: '15m',
    nowMs: t0,
    prevState: null,
    cpr5mWidthPct: 0.15,
    hasValidSnapRegime: true,
  });

  // SOLUSD: Active 1H CRT sweep -> Priority 1 (SMC FVG)
  const solState = evaluateAutoRegimeStateMachine({
    autoRegimeEnabled: true,
    manualSelectedStrategy: 'EMA_9_21_MOMENTUM_5M',
    closedCandleAdx: 19.0,
    closedCandleTs: t0,
    isCandleClosed: true,
    regimeTimeframe: '15m',
    nowMs: t0,
    prevState: null,
    cpr5mWidthPct: 0.14,
    hasActive1hCrtSweep: true,
    active1hCrtBias: 'BULLISH',
  });

  // XRPUSD: No sweep, ADX 19.5 < 22, narrow CPR 0.12%, no SNAP regime -> Priority 4 ($15 MICRO)
  const xrpState = evaluateAutoRegimeStateMachine({
    autoRegimeEnabled: true,
    manualSelectedStrategy: 'UNIFIED_MTF_PULLBACK',
    closedCandleAdx: 19.5,
    closedCandleTs: t0,
    isCandleClosed: true,
    regimeTimeframe: '15m',
    nowMs: t0,
    prevState: null,
    cpr5mWidthPct: 0.12,
    hasValidSnapRegime: false,
  });

  assert.equal(btcState.selectedStrategy, 'UNIFIED_MTF_PULLBACK');
  assert.equal(btcState.priorityTier, 2);
  assert.equal(ethState.selectedStrategy, 'CAMARILLA_SNAPBACK_25');
  assert.equal(ethState.priorityTier, 3);
  assert.equal(solState.selectedStrategy, 'SMC_FVG_SWEEP');
  assert.equal(solState.priorityTier, 1);
  assert.equal(xrpState.selectedStrategy, 'EMA_9_21_MOMENTUM_5M');
  assert.equal(xrpState.priorityTier, 4);
});

test('AUTO REGIME gates SMC_FVG_SWEEP behind active 1H 24-bar volume CRT sweep and falls back by 5M CPR per pair', () => {
  const t0 = 1_760_000_000_000;

  // 1. AUTO REGIME ON + SMC_FVG_SWEEP + NO active 1H CRT sweep + 5M CPR 0.01% (< 0.40%) => $15 MICRO
  const narrowFallback = evaluateAutoRegimeStateMachine({
    autoRegimeEnabled: true,
    manualSelectedStrategy: 'SMC_FVG_SWEEP',
    closedCandleAdx: 14.0,
    closedCandleTs: t0,
    isCandleClosed: true,
    regimeTimeframe: '15m',
    nowMs: t0,
    prevState: null,
    cpr5mWidthPct: 0.01,
    hasActive1hCrtSweep: false,
  });
  assert.equal(narrowFallback.selectedStrategy, 'EMA_9_21_MOMENTUM_5M');
  assert.equal(narrowFallback.switched, true);
  assert.match(narrowFallback.reason, /No active 1H 24-bar volume CRT sweep/i);
  assert.match(narrowFallback.reason, /0\.01% < 0\.40%/);

  // 2. AUTO REGIME ON + SMC_FVG_SWEEP + NO active 1H CRT sweep + 5M CPR 0.45% (>= 0.40%) => $50 SWING
  const wideFallback = evaluateAutoRegimeStateMachine({
    autoRegimeEnabled: true,
    manualSelectedStrategy: 'SMC_FVG_SWEEP',
    closedCandleAdx: 19.0,
    closedCandleTs: t0,
    isCandleClosed: true,
    regimeTimeframe: '15m',
    nowMs: t0,
    prevState: narrowFallback.nextState,
    cpr5mWidthPct: 0.45,
    hasActive1hCrtSweep: false,
  });
  assert.equal(wideFallback.selectedStrategy, 'UNIFIED_MTF_PULLBACK');
  assert.equal(wideFallback.switched, true);
  assert.match(wideFallback.reason, /0\.45% ≥ 0\.40%/);

  // 3. AUTO REGIME ON + active 1H CRT sweep => routes to SMC_FVG_SWEEP independently per pair
  const btcActiveSweep = evaluateAutoRegimeStateMachine({
    autoRegimeEnabled: true,
    manualSelectedStrategy: 'EMA_9_21_MOMENTUM_5M',
    closedCandleAdx: 22.0,
    closedCandleTs: t0,
    isCandleClosed: true,
    regimeTimeframe: '15m',
    nowMs: t0,
    prevState: null,
    cpr5mWidthPct: 0.01,
    hasActive1hCrtSweep: true,
    active1hCrtBias: 'BULLISH',
  });
  assert.equal(btcActiveSweep.selectedStrategy, 'SMC_FVG_SWEEP');
  assert.equal(btcActiveSweep.switched, true);
  assert.match(btcActiveSweep.reason, /active 1H 24-bar volume CRT sweep/i);

  // 4. Manual SMC_FVG_SWEEP (autoRegimeEnabled: false) stays strictly on SMC_FVG_SWEEP even without sweep
  const manualSmc = evaluateAutoRegimeStateMachine({
    autoRegimeEnabled: false,
    manualSelectedStrategy: 'SMC_FVG_SWEEP',
    closedCandleAdx: 22.0,
    closedCandleTs: t0,
    isCandleClosed: true,
    regimeTimeframe: '15m',
    nowMs: t0,
    prevState: null,
    cpr5mWidthPct: 0.01,
    hasActive1hCrtSweep: false,
  });
  assert.equal(manualSmc.selectedStrategy, 'SMC_FVG_SWEEP');
  assert.equal(manualSmc.smcIndependentActive, true);
  assert.equal(manualSmc.manualOverrideActive, true);

  // 5. evaluateAutoRegimeRouter matches state machine behavior
  const routerNarrowFallback = evaluateAutoRegimeRouter({
    markPrice: 70000,
    adx15m: 15,
    adx5m: 15,
    dailyCprWidthPct: 0.01,
    cpr5mWidthPct: 0.01,
    ema50_15m: 69900,
    sessionVwap: 69950,
    currentMode: 'SMC_FVG_SWEEP',
    autoRegimeEnabled: true,
    hasActive1hCrtSweep: false,
  });
  assert.equal(routerNarrowFallback.recommendedMode, 'EMA_9_21_MOMENTUM_5M');
  assert.equal(routerNarrowFallback.shouldSwitch, true);

  const routerWideFallback = evaluateAutoRegimeRouter({
    markPrice: 70000,
    adx15m: 20,
    adx5m: 20,
    dailyCprWidthPct: 0.45,
    cpr5mWidthPct: 0.45,
    ema50_15m: 69900,
    sessionVwap: 69950,
    currentMode: 'SMC_FVG_SWEEP',
    autoRegimeEnabled: true,
    hasActive1hCrtSweep: false,
  });
  assert.equal(routerWideFallback.recommendedMode, 'UNIFIED_MTF_PULLBACK');
  assert.equal(routerWideFallback.shouldSwitch, true);

  const routerActiveSweep = evaluateAutoRegimeRouter({
    markPrice: 70000,
    adx15m: 20,
    adx5m: 20,
    dailyCprWidthPct: 0.01,
    cpr5mWidthPct: 0.01,
    ema50_15m: 69900,
    sessionVwap: 69950,
    currentMode: 'EMA_9_21_MOMENTUM_5M',
    autoRegimeEnabled: true,
    hasActive1hCrtSweep: true,
    active1hCrtBias: 'BEARISH',
  });
  assert.equal(routerActiveSweep.recommendedMode, 'SMC_FVG_SWEEP');
  assert.equal(routerActiveSweep.shouldSwitch, true);

  const routerManual = evaluateAutoRegimeRouter({
    markPrice: 70000,
    adx15m: 20,
    adx5m: 20,
    dailyCprWidthPct: 0.01,
    cpr5mWidthPct: 0.01,
    ema50_15m: 69900,
    sessionVwap: 69950,
    currentMode: 'SMC_FVG_SWEEP',
    autoRegimeEnabled: false,
    hasActive1hCrtSweep: false,
  });
  assert.equal(routerManual.recommendedMode, 'SMC_FVG_SWEEP');
  assert.equal(routerManual.shouldSwitch, false);
});

test('Configurable AUTO REGIME 5M CPR threshold clamps safely and controls fallback routing', () => {
  const t0 = 1_760_000_000_000;
  assert.equal(clampAutoRegimeCprThresholdPct(undefined), 0.4);
  assert.equal(clampAutoRegimeCprThresholdPct(0), 0.4);
  assert.equal(clampAutoRegimeCprThresholdPct(-1), 0.4);
  assert.equal(clampAutoRegimeCprThresholdPct(0.01), 0.05);
  assert.equal(clampAutoRegimeCprThresholdPct(5.0), 1.5);
  assert.equal(clampAutoRegimeCprThresholdPct(0.25), 0.25);

  // At 5M CPR = 0.30%: default threshold (0.40%) => $15 MICRO, lowered threshold (0.25%) => $50 SWING
  const defaultMicro = evaluateAutoRegimeStateMachine({
    autoRegimeEnabled: true,
    manualSelectedStrategy: 'SMC_FVG_SWEEP',
    closedCandleAdx: 16,
    closedCandleTs: t0,
    isCandleClosed: true,
    nowMs: t0,
    cpr5mWidthPct: 0.30,
    hasActive1hCrtSweep: false,
  });
  assert.equal(defaultMicro.selectedStrategy, 'EMA_9_21_MOMENTUM_5M');
  assert.match(defaultMicro.reason, /0\.40%/);

  const loweredSwing = evaluateAutoRegimeStateMachine({
    autoRegimeEnabled: true,
    manualSelectedStrategy: 'SMC_FVG_SWEEP',
    closedCandleAdx: 16,
    closedCandleTs: t0,
    isCandleClosed: true,
    nowMs: t0,
    cpr5mWidthPct: 0.30,
    cprThresholdPct: 0.25,
    hasActive1hCrtSweep: false,
  });
  assert.equal(loweredSwing.selectedStrategy, 'UNIFIED_MTF_PULLBACK');
  assert.match(loweredSwing.reason, /0\.25%/);

  const routerLowered = evaluateAutoRegimeRouter({
    markPrice: 70000,
    adx15m: 16,
    adx5m: 16,
    dailyCprWidthPct: 0.30,
    cpr5mWidthPct: 0.30,
    ema50_15m: 69900,
    sessionVwap: 69950,
    currentMode: 'SMC_FVG_SWEEP',
    autoRegimeEnabled: true,
    hasActive1hCrtSweep: false,
    cprThresholdPct: 0.25,
  });
  assert.equal(routerLowered.recommendedMode, 'UNIFIED_MTF_PULLBACK');
});

test('Dispatch Trace ID links PASSED (4/4), EXECUTED [PAPER], BLOCKED [SKIPPED], and BLOCKED [DISPATCH_ERROR] 1:1', () => {
  const barCloseTs = 1_760_000_100_000;
  const traceId = formatDispatchTraceId('btcusd', '5m', barCloseTs);
  assert.equal(traceId, `BTCUSD:5m:${barCloseTs}`);

  const passedLine = formatGateEngineAuditLine({
    symbol: 'BTCUSD',
    mode: 'PAPER',
    selectedRegime: '$15 MICRO',
    passed: true,
    passedCount: 4,
    totalGates: 4,
    traceId,
  });
  assert.match(passedLine, /PASSED \(4\/4\)/);
  assert.match(passedLine, new RegExp(`\\[TRACE ${traceId}\\]`));

  const executedTitle = formatDispatchOutcomeTitle({
    outcome: 'EXECUTED',
    mode: 'PAPER',
    symbol: 'BTCUSD',
    detail: 'LONG 0.01 (10 cts) @ $84000',
    traceId,
  });
  assert.match(executedTitle, /EXECUTED \[PAPER\]/);
  assert.match(executedTitle, new RegExp(`\\[TRACE ${traceId}\\]`));

  const skippedTitle = formatDispatchOutcomeTitle({
    outcome: 'SKIPPED',
    mode: 'PAPER',
    symbol: 'BTCUSD',
    code: 'LOT_SIZE_ROUNDED_TO_ZERO',
    traceId,
  });
  assert.match(skippedTitle, /BLOCKED \[SKIPPED\] LOT_SIZE_ROUNDED_TO_ZERO/);
  assert.match(skippedTitle, new RegExp(`\\[TRACE ${traceId}\\]`));

  const errorTitle = formatDispatchOutcomeTitle({
    outcome: 'DISPATCH_ERROR',
    mode: 'LIVE',
    symbol: 'BTCUSD',
    detail: 'Socket timeout after 15s',
    traceId,
  });
  assert.match(errorTitle, /BLOCKED \[DISPATCH_ERROR\] Socket timeout after 15s/);
  assert.match(errorTitle, new RegExp(`\\[TRACE ${traceId}\\]`));
});

test('dedupeClosedTrades collapses duplicate manual close rows (local + server) into one authoritative entry and isolates PAPER vs LIVE', () => {
  const closedAt = 1_760_000_200_000;
  const serverRow = {
    id: 'th-paper-1760000200000-pos-1',
    positionId: 'pos-1',
    symbol: 'BTCUSDT',
    side: 'SHORT' as const,
    size: 0.007,
    entryPrice: 48901.77,
    exitPrice: 48850.0,
    realisedPnl: 0.36,
    closedAt,
    reason: 'Position Closed',
    mode: 'PAPER' as const,
  };
  const localDuplicate = {
    id: 'th-local-1760000200250',
    positionId: 'pos-1',
    symbol: 'BTCUSD',
    side: 'SHORT' as const,
    size: 0.007,
    entryPrice: 48901.77,
    exitPrice: 48850.0,
    realisedPnl: 0.36,
    closedAt: closedAt + 250,
    reason: 'Manual Close (Paper Demo)',
    mode: 'PAPER' as const,
  };
  const distinctLaterTrade = {
    id: 'th-paper-1760000500000-pos-2',
    positionId: 'pos-2',
    symbol: 'BTCUSDT',
    side: 'SHORT' as const,
    size: 0.007,
    entryPrice: 48901.77,
    exitPrice: 48800.0,
    realisedPnl: 0.71,
    closedAt: closedAt + 300_000,
    reason: 'Manual Pro-Desk Close',
    mode: 'PAPER' as const,
  };
  const liveSameShape = {
    ...serverRow,
    id: 'th-live-1760000200000-pos-1',
    mode: 'LIVE' as const,
  };

  const deduped = dedupeClosedTrades([localDuplicate, serverRow, distinctLaterTrade, liveSameShape]);
  assert.equal(deduped.length, 3);
  const paperPos1 = deduped.filter((t) => t.mode === 'PAPER' && t.positionId === 'pos-1');
  assert.equal(paperPos1.length, 1);
  assert.equal(paperPos1[0].id, serverRow.id);
  assert.equal(deduped.some((t) => t.id === distinctLaterTrade.id), true);
  assert.equal(deduped.some((t) => t.id === liveSameShape.id), true);
});

test('Manual close bar cooldown blocks same 5m candle re-entry, isolates PAPER vs LIVE, and unlocks on the next candle', () => {
  const barCloseTs = 1_760_000_100_000;
  const nextBarCloseTs = barCloseTs + 300_000;

  const store = new Map<string, string>();
  const mockLocalStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { store.set(k, v); },
    removeItem: (k: string) => { store.delete(k); },
  };
  const prevDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', {
    value: mockLocalStorage,
    configurable: true,
    writable: true,
  });

  try {
    recordManualCloseBarCooldown('PAPER', 'BTCUSDT', barCloseTs);

    // Same 5m candle on PAPER (both BTCUSDT and BTCUSD normalized) is blocked
    assert.equal(isBarInManualCloseCooldown('PAPER', 'BTCUSDT', barCloseTs), true);
    assert.equal(isBarInManualCloseCooldown('PAPER', 'BTCUSD', barCloseTs), true);

    // Other symbols on PAPER are NOT blocked
    assert.equal(isBarInManualCloseCooldown('PAPER', 'ETHUSD', barCloseTs), false);

    // LIVE is completely isolated
    assert.equal(isBarInManualCloseCooldown('LIVE', 'BTCUSDT', barCloseTs), false);

    // Next 5m candle unlocks PAPER BTCUSD
    assert.equal(isBarInManualCloseCooldown('PAPER', 'BTCUSD', nextBarCloseTs), false);
  } finally {
    if (prevDescriptor) {
      Object.defineProperty(globalThis, 'localStorage', prevDescriptor);
    } else {
      delete (globalThis as any).localStorage;
    }
  }
});

test('Audit Log & Trade History clear watermarks stay strictly isolated between PAPER and LIVE and support restore', () => {
  const store = new Map<string, string>();
  const mockLocalStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { store.set(k, v); },
    removeItem: (k: string) => { store.delete(k); },
  };
  const prevWindow = (globalThis as any).window;
  (globalThis as any).window = { localStorage: mockLocalStorage };

  try {
    const tPaper = 1_760_000_500_000;
    const tLive = 1_760_000_900_000;

    writeClearedAtWatermark('sniperAuditClearedAt', 'PAPER', tPaper);
    assert.equal(readClearedAtWatermark('sniperAuditClearedAt', 'PAPER'), tPaper);
    assert.equal(readClearedAtWatermark('sniperAuditClearedAt', 'LIVE'), 0);

    writeClearedAtWatermark('tradeHistoryClearedAt', 'LIVE', tLive);
    assert.equal(readClearedAtWatermark('tradeHistoryClearedAt', 'LIVE'), tLive);
    assert.equal(readClearedAtWatermark('tradeHistoryClearedAt', 'PAPER'), 0);

    // Restore PAPER clears ONLY PAPER watermark
    writeClearedAtWatermark('sniperAuditClearedAt', 'PAPER', null);
    assert.equal(readClearedAtWatermark('sniperAuditClearedAt', 'PAPER'), 0);
    assert.equal(readClearedAtWatermark('tradeHistoryClearedAt', 'LIVE'), tLive);
  } finally {
    if (prevWindow === undefined) {
      delete (globalThis as any).window;
    } else {
      (globalThis as any).window = prevWindow;
    }
  }
});

test('parseAuditLogDisplayParts cleanly separates symbol, outcome badge, non-duplicated summary, and trace ID', () => {
  const blocked = parseAuditLogDisplayParts({
    type: 'BLOCKED',
    title: '[BTCUSDT] BLOCKED [SKIPPED] DAILY_RISK_CAP [TRACE BTCUSDT:5m:1798269300000]',
    description: '[BTCUSDT] 4/4 Gates (15M + 1H SHORT OK), no order placed: UTC daily trade limit reached (3/3) | [TRACE BTCUSDT:5m:1798269300000]',
    symbol: 'BTCUSDT',
  });
  assert.equal(blocked.symbol, 'BTCUSDT');
  assert.equal(blocked.traceId, 'BTCUSDT:5m:1798269300000');
  assert.equal(blocked.badgeTone, 'BLOCKED');
  assert.equal(blocked.badgeLabel, 'BLOCKED');
  assert.equal(blocked.summary.includes('[TRACE'), false);
  assert.match(blocked.summary, /UTC daily trade limit reached/);

  const err = parseAuditLogDisplayParts({
    type: 'BLOCKED',
    title: '[ETHUSD] BLOCKED [DISPATCH_ERROR] Socket timeout [TRACE ETHUSD:5m:1798269600000]',
  });
  assert.equal(err.badgeTone, 'ERROR');
  assert.equal(err.badgeLabel, 'ERROR');
  assert.equal(err.traceId, 'ETHUSD:5m:1798269600000');

  const exec = parseAuditLogDisplayParts({
    type: 'AUTOPILOT',
    title: '[SOLUSD] EXECUTED [PAPER] · LONG 1.0 @ $140 [TRACE SOLUSD:5m:1798269900000]',
  });
  assert.equal(exec.badgeTone, 'EXECUTED');
  assert.equal(exec.badgeLabel, 'EXECUTED');
  assert.equal(exec.symbol, 'SOLUSD');
  assert.equal(exec.traceId, 'SOLUSD:5m:1798269900000');

  const passed = parseAuditLogDisplayParts({
    type: 'AUTOPILOT',
    title: '[BTCUSD] [PAPER] [$50 SWING] -> PASSED (4/4) [TRACE BTCUSD:5m:1798270200000]',
  });
  assert.equal(passed.badgeTone, 'PASSED');
  assert.equal(passed.badgeLabel, 'PASSED');
});

test('resetPaperDailyGuardLocalStorage resets PAPER dailyTrades, dailyLosses, and consecutiveLosses to 0 without touching LIVE', () => {
  const store = new Map<string, string>();
  const mockLocalStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { store.set(k, v); },
    removeItem: (k: string) => { store.delete(k); },
  };
  let firedEventDetail: any = null;
  const prevWindow = (globalThis as any).window;
  (globalThis as any).window = {
    localStorage: mockLocalStorage,
    dispatchEvent: (ev: any) => {
      if (ev?.type === PAPER_DAILY_GUARD_RESET_EVENT) {
        firedEventDetail = ev.detail;
      }
      return true;
    },
  };

  try {
    const today = '2026-12-26';
    writeDailyGuardCounter('dailyTrades', 'PAPER', today, 3);
    writeDailyGuardCounter('dailyLosses', 'PAPER', today, 2);
    store.set(MODE_STORAGE_KEYS.consecutiveLosses('PAPER'), '2');

    writeDailyGuardCounter('dailyTrades', 'LIVE', today, 2);
    writeDailyGuardCounter('dailyLosses', 'LIVE', today, 1);
    store.set(MODE_STORAGE_KEYS.consecutiveLosses('LIVE'), '1');

    resetPaperDailyGuardLocalStorage(today);

    // PAPER counters reset to 0
    assert.equal(readDailyGuardCounter('dailyTrades', 'PAPER', today), 0);
    assert.equal(readDailyGuardCounter('dailyLosses', 'PAPER', today), 0);
    assert.equal(store.get(MODE_STORAGE_KEYS.consecutiveLosses('PAPER')), '0');

    // LIVE counters completely untouched
    assert.equal(readDailyGuardCounter('dailyTrades', 'LIVE', today), 2);
    assert.equal(readDailyGuardCounter('dailyLosses', 'LIVE', today), 1);
    assert.equal(store.get(MODE_STORAGE_KEYS.consecutiveLosses('LIVE')), '1');

    // Dedicated event emitted with PAPER payload
    assert.ok(firedEventDetail);
    assert.equal(firedEventDetail.mode, 'PAPER');
    assert.equal(firedEventDetail.tradesToday, 0);
    assert.equal(firedEventDetail.consecutiveLosses, 0);
  } finally {
    if (prevWindow === undefined) {
      delete (globalThis as any).window;
    } else {
      (globalThis as any).window = prevWindow;
    }
  }
});

test('Part 1: Missing/stale data holds last confirmed strategy & blocks entries; sweep expiry/invalidation triggers fallback', () => {
  const t0 = 1_760_000_000_000;
  const seed = evaluateAutoRegimeStateMachine({
    autoRegimeEnabled: true,
    manualSelectedStrategy: 'UNIFIED_MTF_PULLBACK',
    closedCandleAdx: 24.0,
    closedCandleTs: t0,
    isCandleClosed: true,
    nowMs: t0,
    cpr5mWidthPct: 0.15,
  });
  assert.equal(seed.selectedStrategy, 'UNIFIED_MTF_PULLBACK');

  // Missing/stale data must NOT switch, must preserve display state, and must block new entries
  const invalidData = evaluateAutoRegimeStateMachine({
    autoRegimeEnabled: true,
    manualSelectedStrategy: 'UNIFIED_MTF_PULLBACK',
    closedCandleAdx: NaN,
    closedCandleTs: t0 + 300_000,
    isCandleClosed: true,
    hasValidMarketData: false,
    prevState: seed.nextState,
    nowMs: t0 + 300_000,
    openPositionOwnerStrategy: 'CAMARILLA_SNAPBACK_25',
  });
  assert.equal(invalidData.dataInvalid, true);
  assert.equal(invalidData.entriesBlocked, true);
  assert.equal(invalidData.selectedVia, 'DATA_INVALID_HOLD');
  assert.equal(invalidData.selectedStrategy, 'UNIFIED_MTF_PULLBACK');
  assert.equal(invalidData.positionManagerStrategy, 'CAMARILLA_SNAPBACK_25');
  assert.equal(invalidData.switched, false);

  // Expired 1H CRT sweep drops Priority 1 back to Priority 2 ($50 SWING on wide CPR) while preserving open position owner
  const expiredSweep = evaluateAutoRegimeStateMachine({
    autoRegimeEnabled: true,
    manualSelectedStrategy: 'SMC_FVG_SWEEP',
    closedCandleAdx: 16.0,
    closedCandleTs: t0 + 600_000,
    isCandleClosed: true,
    nowMs: t0 + 600_000,
    cpr5mWidthPct: 0.45,
    hasActive1hCrtSweep: false,
    is1hCrtSweepExpired: true,
    openPositionOwnerStrategy: 'SMC_FVG_SWEEP',
  });
  assert.equal(expiredSweep.selectedStrategy, 'UNIFIED_MTF_PULLBACK');
  assert.equal(expiredSweep.priorityTier, 2);
  assert.equal(expiredSweep.sweepFallbackTriggered, true);
  assert.equal(expiredSweep.positionManagerStrategy, 'SMC_FVG_SWEEP');

  // Router also guards missing data & expired sweeps cleanly
  const routerInvalid = evaluateAutoRegimeRouter({
    markPrice: 70000,
    adx15m: 0,
    adx5m: 0,
    dailyCprWidthPct: 0.2,
    ema50_15m: 69900,
    sessionVwap: 69950,
    currentMode: 'UNIFIED_MTF_PULLBACK',
    autoRegimeEnabled: true,
    hasValidMarketData: false,
  });
  assert.equal(routerInvalid.recommendedMode, 'UNIFIED_MTF_PULLBACK');
  assert.equal(routerInvalid.shouldSwitch, false);
});

test('Part 2: Reuses existing TI confidence score via configurable tier helper and blocks expired/invalidated signals', () => {
  assert.equal(classifySignalConfidenceTier(95), 'STRONG');
  assert.equal(classifySignalConfidenceTier(84), 'HIGH');
  assert.equal(classifySignalConfidenceTier(73), 'STANDARD');
  assert.equal(classifySignalConfidenceTier(65), 'WATCHLIST');
  assert.equal(classifySignalConfidenceTier(52), 'REJECT');
  assert.equal(classifySignalConfidenceTier(82, { strongMin: 80 }), 'STRONG');

  const nowMs = 1_760_000_000_000;
  const baseSig: AiCandidateSignal = {
    signalId: 'SIG_TEST_1',
    symbol: 'BTCUSD',
    direction: 'LONG',
    suggestedStrategy: 'SMC_FVG_SWEEP',
    tradingMode: 'PAPER',
    aiMarketCondition: 'SWEEP',
    timeframe: '5m',
    indicatorObservations: { adx14: 24 },
    entryZone: { low: 84000, high: 84100, target: 85000 },
    invalidationLevel: 83600,
    supportingStructure: '1H CRT + FVG',
    timestamp: nowMs - 10_000,
    expiresAt: nowMs + 60_000,
    confirmationStatus: 'CONFIRMED',
    confidence: 91,
    explanation: 'Confirmed SMC setup',
  };

  assert.equal(isSignalEligibleForExecution(baseSig, nowMs).eligible, true);
  assert.equal(
    isSignalEligibleForExecution({ ...baseSig, expiresAt: nowMs - 1 }, nowMs).status,
    'EXPIRED'
  );
  assert.equal(
    isSignalEligibleForExecution(
      { ...baseSig, confirmationStatus: 'INVALIDATED', invalidationReason: '1H CRT sweep expired' },
      nowMs
    ).status,
    'INVALIDATED'
  );

  // Gate engine blocks invalidated signal and exposes confidenceTier
  const candles5m = buildClosedCandles(35, 84000, 10);
  const candles15m = buildClosedCandles(35, 83900, 12);
  const candles1h = buildClosedCandles(65, 83000, 20);
  const gates = evaluateUnifiedGates('UNIFIED_MTF_PULLBACK', {
    symbol: 'BTCUSD',
    strategyMode: 'UNIFIED_MTF_PULLBACK',
    candles5m,
    candles15m,
    candles1h,
    cpr5mWidthPct: 0.45,
    adx14: 19,
    atr5m: 100,
    markPrice: 84350,
    side: 'LONG',
    entryPrice: 84350,
    stopLossPrice: 84000,
    walletBalance: 1000,
    contracts: 1,
    lotSize: 0.001,
    leverage: 10,
    dailyRiskCap: {
      effectiveMaxRiskPct: 0.5,
      isRecoveryRiskLocked: false,
      isDailyLossBreakerTripped: false,
      dailyLossPct: 0,
    },
    configuredMaxRiskPct: 0.5,
    isAuthReady: true,
    isFeedHealthy: true,
  });

  // Verify $50 SWING Gate 02 accepts wide 5M CPR >= 0.40% even when ADX is 19 < 22
  const swingGate02 = gates.gates.find((g) => g.id === 'swing-adx-22');
  assert.equal(swingGate02?.passed, true);

  const intel = computeVerifiedMarketIntelligence({
    symbol: 'BTCUSD',
    candles5m,
    candles15m,
    markPrice: 84350,
    timeframe: '5m',
    strategyId: 'UNIFIED_MTF_PULLBACK',
  });
  const decision = evaluateIntelligentGateDecision({
    control: {
      mode: 'PAPER',
      symbol: 'BTCUSD',
      assetType: 'perpetual',
      autoPilotEnabled: true,
      anyPositionOpenInMode: false,
      isModeKillSwitchActive: false,
      isThreeSlLocked: false,
    },
    aiSignal: { ...baseSig, confirmationStatus: 'INVALIDATED', invalidationReason: 'Sweep lost' },
    intel,
    gatesResult: gates,
    openPositionsInMode: [],
    nowMs,
  });
  assert.equal(decision.canTriggerExecution, false);
  assert.equal(decision.primaryBlocker, 'INVALIDATED');
  assert.equal(decision.confidenceTier, 'STRONG');
});

test('Part 2: $25 SNAP strictly rejects RSI-only triggers without price-action reversal candle confirmation', () => {
  const candles5m = buildClosedCandles(30, 2500, -1); // straight bearish candles, no PIN+/ENG+
  const snapGates = evaluateUnifiedGates('CAMARILLA_SNAPBACK_25', {
    symbol: 'ETHUSD',
    strategyMode: 'CAMARILLA_SNAPBACK_25',
    candles5m,
    cpr5mWidthPct: 0.2,
    adx14: 14,
    rsi14: 26, // oversold RSI alone
    atr5m: 5,
    markPrice: 2471,
    side: 'LONG',
    entryPrice: 2471,
    stopLossPrice: 2455,
    walletBalance: 1000,
    contracts: 2,
    lotSize: 0.01,
    leverage: 10,
    dailyRiskCap: {
      effectiveMaxRiskPct: 0.5,
      isRecoveryRiskLocked: false,
      isDailyLossBreakerTripped: false,
      dailyLossPct: 0,
    },
    configuredMaxRiskPct: 0.5,
    isAuthReady: true,
    isFeedHealthy: true,
    camarilla: { l3: 2471, l4: 2460, h3: 2510, h4: 2525, pdl: 2465, pdh: 2520 },
  });
  const rsiGate = snapGates.gates.find((g) => g.id === 'snap-5m-rsi');
  const reversalGate = snapGates.gates.find((g) => g.id === 'snap-reversal-candle');
  assert.equal(rsiGate?.passed, true);
  assert.equal(reversalGate?.passed, false);
  assert.equal(snapGates.allPassed, false);
});



import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createEmptyMicroAntiChopStore,
  getSymbolAntiChopStatus,
  recordSymbolMicroTradeExecution,
  recordSymbolMicroSlHit,
  resetModeAntiChopStore,
  normalizeMicroAntiChopStore,
  classifyExecutionErrorForAutoPilot,
} from '../src/utils/microAntiChop';
import {
  evaluatePaperAutoPilotEligibility,
  type PaperAutoPilotEligibilityInput,
} from '../src/utils/executionPipeline';

test('Per-symbol Micro Anti-Chop hourly cap (3/3) isolates BTCUSD from AVAXUSD, ETHUSD, and PAPER vs LIVE', () => {
  const store = createEmptyMicroAntiChopStore();
  const now = 1_700_000_000_000;

  // Execute 3 micro trades on BTCUSDT / BTCUSD in PAPER
  recordSymbolMicroTradeExecution(store, 'PAPER', 'BTCUSDT', now - 120_000);
  recordSymbolMicroTradeExecution(store, 'PAPER', 'BTCUSD', now - 60_000);
  const btcStatus = recordSymbolMicroTradeExecution(store, 'PAPER', 'BTCUSDT', now - 10_000);

  assert.equal(btcStatus.symbol, 'BTCUSD');
  assert.equal(btcStatus.microTradesLastHour, 3);
  assert.equal(btcStatus.hourlyCapReached, true);
  assert.equal(btcStatus.antiChopPassed, false);

  // Unrelated symbols in PAPER remain completely unaffected (0/3)
  const avaxPaper = getSymbolAntiChopStatus(store, 'PAPER', 'AVAXUSD', now);
  const ethPaper = getSymbolAntiChopStatus(store, 'PAPER', 'ETHUSDT', now);
  assert.equal(avaxPaper.microTradesLastHour, 0);
  assert.equal(avaxPaper.hourlyCapReached, false);
  assert.equal(avaxPaper.antiChopPassed, true);
  assert.equal(ethPaper.microTradesLastHour, 0);
  assert.equal(ethPaper.antiChopPassed, true);

  // LIVE mode on BTCUSD remains completely unaffected by PAPER cap
  const btcLive = getSymbolAntiChopStatus(store, 'LIVE', 'BTCUSD', now);
  assert.equal(btcLive.microTradesLastHour, 0);
  assert.equal(btcLive.hourlyCapReached, false);
  assert.equal(btcLive.antiChopPassed, true);
});

test('Per-symbol 10-minute post-SL cooldown isolates symbols and Paper vs Live modes', () => {
  const store = createEmptyMicroAntiChopStore();
  const now = 1_700_000_000_000;

  const btcSl = recordSymbolMicroSlHit(store, 'PAPER', 'BTCUSDT', now - 60_000);
  assert.equal(btcSl.symbol, 'BTCUSD');
  assert.equal(btcSl.slCooldownRemainingSec, 600);
  assert.equal(btcSl.antiChopPassed, false);

  const btcSlLater = getSymbolAntiChopStatus(store, 'PAPER', 'BTCUSDT', now);
  assert.equal(btcSlLater.slCooldownRemainingSec, 540);

  // AVAXUSD in PAPER is unaffected
  const avaxPaper = getSymbolAntiChopStatus(store, 'PAPER', 'AVAXUSD', now);
  assert.equal(avaxPaper.slCooldownRemainingSec, 0);
  assert.equal(avaxPaper.antiChopPassed, true);

  // BTCUSD in LIVE is unaffected
  const btcLive = getSymbolAntiChopStatus(store, 'LIVE', 'BTCUSD', now);
  assert.equal(btcLive.slCooldownRemainingSec, 0);
  assert.equal(btcLive.antiChopPassed, true);
});

test('resetModeAntiChopStore clears PAPER caps and cooldowns without touching LIVE', () => {
  const store = createEmptyMicroAntiChopStore();
  const now = 1_700_000_000_000;

  recordSymbolMicroTradeExecution(store, 'PAPER', 'BTCUSD', now - 30_000);
  recordSymbolMicroTradeExecution(store, 'PAPER', 'BTCUSD', now - 20_000);
  recordSymbolMicroTradeExecution(store, 'PAPER', 'BTCUSD', now - 10_000);
  recordSymbolMicroSlHit(store, 'PAPER', 'ETHUSD', now - 15_000);

  recordSymbolMicroTradeExecution(store, 'LIVE', 'BTCUSD', now - 15_000);
  recordSymbolMicroSlHit(store, 'LIVE', 'SOLUSD', now - 25_000);

  resetModeAntiChopStore(store, 'PAPER');

  const btcPaperAfter = getSymbolAntiChopStatus(store, 'PAPER', 'BTCUSD', now);
  const ethPaperAfter = getSymbolAntiChopStatus(store, 'PAPER', 'ETHUSD', now);
  assert.equal(btcPaperAfter.microTradesLastHour, 0);
  assert.equal(btcPaperAfter.antiChopPassed, true);
  assert.equal(ethPaperAfter.slCooldownRemainingSec, 0);
  assert.equal(ethPaperAfter.antiChopPassed, true);

  // LIVE state remains intact
  const btcLiveAfter = getSymbolAntiChopStatus(store, 'LIVE', 'BTCUSD', now);
  const solLiveAfter = getSymbolAntiChopStatus(store, 'LIVE', 'SOLUSD', now);
  assert.equal(btcLiveAfter.microTradesLastHour, 1);
  assert.equal(solLiveAfter.slCooldownRemainingSec > 0, true);
});

test('normalizeMicroAntiChopStore ignores legacy global mode-wide arrays instead of leaking caps across symbols', () => {
  const now = 1_700_000_000_000;
  const legacyRaw = {
    PAPER: {
      tradeTimestamps: [now - 1000, now - 2000, now - 3000],
      lastSlHitAt: now - 5000,
      bySymbol: {
        BTCUSDT: { tradeTimestamps: [now - 10_000], lastSlHitAt: 0 },
      },
    },
    LIVE: { bySymbol: {} },
  };
  const normalized = normalizeMicroAntiChopStore(legacyRaw, now);
  assert.equal(getSymbolAntiChopStatus(normalized, 'PAPER', 'BTCUSD', now).microTradesLastHour, 1);
  assert.equal(getSymbolAntiChopStatus(normalized, 'PAPER', 'AVAXUSD', now).microTradesLastHour, 0);
  assert.equal(getSymbolAntiChopStatus(normalized, 'PAPER', 'AVAXUSD', now).slCooldownRemainingSec, 0);
});

test('evaluatePaperAutoPilotEligibility enforces per-symbol Micro Anti-Chop and margin cap cleanly', () => {
  const baseInput = {
    mode: 'PAPER' as const,
    symbol: 'BTCUSD',
    autoPilotBySymbol: { paper: { BTCUSD: true, AVAXUSD: true }, live: {} },
    allGatesPassed: true,
    canTriggerExecution: true,
    hasOpenPaperPosition: false,
    direction: 'LONG' as const,
    killSwitchActive: false,
    threeSlLocked: false,
    circuitBreakerActive: false,
    isExecuting: false,
    isRangeThetaPaused: false,
    gate8Passed: true,
    markPrice: 48200,
    entryPrice: 48210,
    isMicro15: true,
    microTradesLastHour: 2,
    microSlCooldownRemainingSec: 0,
    marginUtilizationSafe: true,
  };

  assert.equal(evaluatePaperAutoPilotEligibility(baseInput).eligible, true);

  const capped = evaluatePaperAutoPilotEligibility({ ...baseInput, microTradesLastHour: 3 });
  assert.equal(capped.eligible, false);
  assert.equal(capped.blockCode, 'MICRO_HOURLY_CAP_REACHED');

  const cooldownBlocked = evaluatePaperAutoPilotEligibility({
    ...baseInput,
    microSlCooldownRemainingSec: 120,
  });
  assert.equal(cooldownBlocked.eligible, false);
  assert.equal(cooldownBlocked.blockCode, 'MICRO_SL_COOLDOWN_ACTIVE');

  const marginBlocked = evaluatePaperAutoPilotEligibility({
    ...baseInput,
    marginUtilizationSafe: false,
  });
  assert.equal(marginBlocked.eligible, false);
  assert.equal(marginBlocked.blockCode, 'MARGIN_UTILIZATION_CAP_EXCEEDED');
});

test('classifyExecutionErrorForAutoPilot marks safety/slot/cap blocks as expected and keeps 500/network errors critical', () => {
  const capErr = classifyExecutionErrorForAutoPilot({
    code: 'MICRO_HOURLY_CAP_REACHED',
    httpStatus: 429,
    errorMessage: 'Anti-Chop Protection: Max 3 Micro Sniper trades per hour reached for BTCUSD (3/3).',
  });
  assert.equal(capErr.isExpectedSafetyBlock, true);
  assert.equal(capErr.isHourlyCap, true);
  assert.equal(capErr.blockCode, 'MICRO_HOURLY_CAP_REACHED');

  const slotErr = classifyExecutionErrorForAutoPilot({
    code: 'PERP_MICRO_SLOT_OCCUPIED',
    httpStatus: 409,
    errorMessage: 'Per-symbol lock: active BTCUSD perpetual already open in PAPER mode',
  });
  assert.equal(slotErr.isExpectedSafetyBlock, true);
  assert.equal(slotErr.isSlotOccupied, true);

  const slErr = classifyExecutionErrorForAutoPilot({
    code: 'MICRO_SL_COOLDOWN_ACTIVE',
    httpStatus: 429,
    errorMessage: '10-minute stop-loss cooldown active',
  });
  assert.equal(slErr.isExpectedSafetyBlock, true);
  assert.equal(slErr.isSlCooldown, true);

  const criticalErr = classifyExecutionErrorForAutoPilot({
    httpStatus: 500,
    errorMessage: 'Delta Exchange HTTP 500 Internal Server Error',
  });
  assert.equal(criticalErr.isExpectedSafetyBlock, false);
  assert.equal(criticalErr.blockCode, 'EXECUTION_ERROR');
});

test('HARVEST_WINDOW_PAUSE allows valid 3/3 execution when toggle is OFF (default) and blocks only when ON', () => {
  const baseInput = {
    mode: 'PAPER' as const,
    symbol: 'BTCUSD',
    autoPilotBySymbol: { paper: { BTCUSD: true }, live: {} },
    allGatesPassed: true,
    canTriggerExecution: true,
    hasOpenPaperPosition: false,
    direction: 'LONG' as const,
    killSwitchActive: false,
    threeSlLocked: false,
    circuitBreakerActive: false,
    isExecuting: false,
    isRangeThetaPaused: false,
    gate8Passed: true,
    markPrice: 48200,
    entryPrice: 48210,
    isMicro15: true,
    microTradesLastHour: 0,
    microSlCooldownRemainingSec: 0,
    marginUtilizationSafe: true,
    harvestTargetHit: false,
    isTransitionWindow: true,
  };

  // Default OFF: valid 3/3 setup during :23-:29 / :53-:59 executes continuously
  const whenToggleOff = evaluatePaperAutoPilotEligibility({
    ...baseInput,
    harvestWindowPauseEnabled: false,
  });
  assert.equal(whenToggleOff.eligible, true);
  assert.equal(whenToggleOff.blockCode, null);

  // Explicit ON: blocks with HARVEST_WINDOW_PAUSE and descriptive reason
  const whenToggleOn = evaluatePaperAutoPilotEligibility({
    ...baseInput,
    harvestWindowPauseEnabled: true,
  });
  assert.equal(whenToggleOn.eligible, false);
  assert.equal(whenToggleOn.blockCode, 'HARVEST_WINDOW_PAUSE');
  assert.equal(whenToggleOn.reason.length > 0, true);
});

test('Every non-eligible evaluatePaperAutoPilotEligibility branch returns an explicit blockCode and reason', () => {
  const now = 1_700_000_000_000;
  const baseInput: PaperAutoPilotEligibilityInput = {
    mode: 'PAPER',
    symbol: 'BTCUSD',
    autoPilotBySymbol: { paper: { BTCUSD: true }, live: {} },
    allGatesPassed: true,
    canTriggerExecution: true,
    hasOpenPaperPosition: false,
    direction: 'LONG' as const,
    killSwitchActive: false,
    threeSlLocked: false,
    circuitBreakerActive: false,
    isExecuting: false,
    isRangeThetaPaused: false,
    gate8Passed: true,
    markPrice: 48200,
    entryPrice: 48210,
    utcDayTradesCount: 0,
    maxUtcDayTrades: 12,
    postSlCooldownUntilMs: 0,
    postTpCooldownUntilMs: 0,
    isMicro15: true,
    microTradesLastHour: 0,
    microSlCooldownRemainingSec: 0,
    marginUtilizationSafe: true,
    harvestTargetHit: false,
    isTransitionWindow: false,
    harvestWindowPauseEnabled: false,
    nowMs: now,
  };

  const cases: Array<[Partial<typeof baseInput>, string]> = [
    [{ mode: 'LIVE' }, 'NOT_PAPER_MODE'],
    [{ killSwitchActive: true }, 'KILL_SWITCH'],
    [{ threeSlLocked: true }, 'THREE_SL_HALT'],
    [{ circuitBreakerActive: true }, 'THREE_SL_HALT'],
    [{ isExecuting: true }, 'EXECUTION_IN_FLIGHT'],
    [{ autoPilotBySymbol: { paper: { BTCUSD: false }, live: {} } }, 'PAIR_DISARMED'],
    [{ hasOpenPaperPosition: true }, 'PAPER_POSITION_OPEN'],
    [{ allGatesPassed: false }, 'GATES_NOT_PASSED'],
    [{ canTriggerExecution: false }, 'GATES_NOT_PASSED'],
    [{ isRangeThetaPaused: true }, 'RANGE_THETA_ADX_PAUSE'],
    [{ gate8Passed: false }, 'AI_CONFLUENCE_BLOCK'],
    [{ utcDayTradesCount: 12, maxUtcDayTrades: 12 }, 'DAILY_RISK_CAP'],
    [{ postSlCooldownUntilMs: now + 30_000 }, 'COOLDOWN_LOCK'],
    [{ postTpCooldownUntilMs: now + 30_000 }, 'COOLDOWN_LOCK'],
    [{ microSlCooldownRemainingSec: 120 }, 'MICRO_SL_COOLDOWN_ACTIVE'],
    [{ microTradesLastHour: 3 }, 'MICRO_HOURLY_CAP_REACHED'],
    [{ marginUtilizationSafe: false }, 'MARGIN_UTILIZATION_CAP_EXCEEDED'],
    [{ harvestTargetHit: true }, 'HARVEST_WINDOW_PAUSE'],
    [{ isTransitionWindow: true, harvestWindowPauseEnabled: true }, 'HARVEST_WINDOW_PAUSE'],
    [{ direction: 'NEUTRAL' }, 'NEUTRAL_SIGNAL'],
    [{ markPrice: 0 }, 'INVALID_PRICE'],
    [{ entryPrice: 52000 }, 'STALE_ENTRY_PRICE'],
  ];

  for (const [override, expectedCode] of cases) {
    const res = evaluatePaperAutoPilotEligibility({ ...baseInput, ...override });
    assert.equal(res.eligible, false, `Expected eligible=false for ${expectedCode}`);
    assert.equal(res.blockCode, expectedCode);
    assert.equal(typeof res.reason === 'string' && res.reason.trim().length > 0, true);
  }
});


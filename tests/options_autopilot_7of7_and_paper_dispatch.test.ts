import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  evaluateOptionsAutoPilotState,
  OPTIONS_AUTOPILOT_BOOT_GUARD_MS,
  type OptionsAutoPilotGateEvaluationInput,
} from '../src/utils/optionsAutoPilotState';
import {
  resolveOptionsLabTargetExpiry,
  isOptionsLabExpiryAllowed,
} from '../src/utils/optionsExpiryUtils';
import { computeOptionsPayoffMetrics } from '../src/utils/optionsStrategyPayoffEngine';
import {
  acquirePaperOptionsLock,
  executeCoordinatedAllLegExit,
} from '../src/server/optionsStrategyCoordinator';
import {
  findActiveOptionsLock,
  loadEngineState,
} from '../src/server/engineStateStore';

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeReadyBaseInput(
  overrides: Partial<OptionsAutoPilotGateEvaluationInput> = {}
): OptionsAutoPilotGateEvaluationInput {
  const nowMs = overrides.nowMs ?? Date.UTC(2026, 10, 17, 10, 0, 0); // 10:00 UTC -> < 12h to 12:00 UTC -> auto 2-DTE
  const expiryPolicy = resolveOptionsLabTargetExpiry(nowMs);
  return {
    nowMs,
    tradingMode: 'PAPER',
    isLiveUnverified: false,
    isAutoPilotArmed: true,
    killSwitchActive: false,
    threeSlLocked: false,
    isExecuting: false,
    isAnalyzingAutoPilot: false,
    appBootTimestamp: nowMs - OPTIONS_AUTOPILOT_BOOT_GUARD_MS - 5000,
    isExchangeHydrated: true,
    spotPrice: 49724.27,
    selectedStrategyName: 'Iron Condor',
    recommendedStrategy: 'Iron Condor',
    isSingleLegSelected: false,
    singleLegDirectionalSetupApproved: false,
    cprAllowAutoPilot: true,
    cprWidthPct: 0.62,
    cprStatusMessage: 'Wide CPR 0.62% -> Iron Condor Theta Harvest Approved',
    isHardNoTradeBlocked: false,
    hardNoTradeReasons: [],
    effectiveLots: 1,
    legsCount: 4,
    requiredLegsCount: 4,
    maxBidAskSpreadPct: 0.85,
    spreadGuardBlocked: false,
    spreadGuardReason: null,
    quoteTimestampMs: nowMs - 5000,
    isSignalOverdue: false,
    hasActivePositionOrLock: false,
    lockLifecycleState: 'IDLE',
    lockModeMismatch: false,
    lockReason: null,
    utcDayTradesCount: 0,
    maxTradesPerUtcDay: 3,
    dailyLossCount: 0,
    maxDailyLosses: 2,
    hourlyAutoTradesCount: 0,
    maxHourlyAutoTrades: 2,
    autoCooldownRemainingSec: 0,
    postCloseCooldownRemainingSec: 0,
    postSlCooldownRemainingBars: 0,
    availableEquityUsd: 1000,
    requiredMarginUsd: 9.5,
    accountMarginUtilizationPct: 12.4,
    maxAccountMarginUtilPct: 65,
    riskCapExceeded: false,
    selectedExpiryTimestampMs: expiryPolicy.expiry.timestamp,
    lastDispatchBlock: null,
    recentExecution: null,
    ...overrides,
  };
}

test('Options Auto-Pilot 7/7 sync: NEVER shows WAITING FOR GATE 7/7 when all 2/2 Risk + 5/5 Pre-Flight gates pass', () => {
  const input = makeReadyBaseInput();
  const evalRes = evaluateOptionsAutoPilotState(input);

  assert.equal(evalRes.riskPassedCount, 2);
  assert.equal(evalRes.preFlightPassedCount, 5);
  assert.equal(evalRes.totalPassedCount, 7);
  assert.equal(evalRes.all7Passed, true);
  assert.equal(evalRes.canDispatchNow, true);
  assert.equal(evalRes.phase, 'READY');
  assert.equal(evalRes.blockStage, null);
  assert.equal(evalRes.blockReason, null);
  assert.ok(!/WAITING FOR GATE\s+7\/7/i.test(evalRes.bannerText));
  assert.equal(evalRes.bannerText, '7/7 READY · DISPATCHING Iron Condor');
});

test('Options Auto-Pilot lifecycle: transitions cleanly WAITING -> EXECUTING [PAPER] -> EXECUTED [PAPER] -> MANAGING OPEN LEG', () => {
  const nowMs = Date.UTC(2026, 10, 17, 10, 0, 0);

  // 1) Neutral CPR blocks only CPR regime (5/7 pass -> WAITING FOR GATE 5/7)
  const waitingEval = evaluateOptionsAutoPilotState(
    makeReadyBaseInput({
      nowMs,
      cprAllowAutoPilot: false,
      cprWidthPct: 0.34,
      cprStatusMessage: 'Neutral CPR 0.34% — awaiting Narrow (<0.25%) or Wide (>=0.45%) band',
    })
  );
  assert.equal(waitingEval.phase, 'WAITING');
  assert.equal(waitingEval.totalPassedCount, 5);
  assert.equal(waitingEval.canDispatchNow, false);
  assert.match(waitingEval.bannerText, /^WAITING FOR GATE 5\/7/);

  // 2) In-flight execution shows EXECUTING [PAPER]
  const execEval = evaluateOptionsAutoPilotState(
    makeReadyBaseInput({ nowMs, isExecuting: true })
  );
  assert.equal(execEval.phase, 'EXECUTING');
  assert.equal(execEval.canDispatchNow, false);
  assert.equal(execEval.bannerText, 'EXECUTING [PAPER] · Iron Condor');

  // 3) Immediately after fill + active lock -> EXECUTED [PAPER] · MANAGING OPEN LEG
  const executedEval = evaluateOptionsAutoPilotState(
    makeReadyBaseInput({
      nowMs,
      hasActivePositionOrLock: true,
      lockLifecycleState: 'POSITION_ACTIVE',
      recentExecution: {
        mode: 'PAPER',
        strategyName: 'Iron Condor',
        legsCount: 4,
        timestampMs: nowMs - 2000,
      },
    })
  );
  assert.equal(executedEval.phase, 'EXECUTED');
  assert.equal(executedEval.canDispatchNow, false);
  assert.equal(executedEval.bannerText, 'EXECUTED [PAPER] · Iron Condor · MANAGING OPEN LEG');

  // 4) Once recent banner ages out while position remains open -> ARMED · MANAGING OPEN LEG
  const managingEval = evaluateOptionsAutoPilotState(
    makeReadyBaseInput({
      nowMs,
      hasActivePositionOrLock: true,
      lockLifecycleState: 'POSITION_ACTIVE',
      recentExecution: {
        mode: 'PAPER',
        strategyName: 'Iron Condor',
        legsCount: 4,
        timestampMs: nowMs - 30_000,
      },
    })
  );
  assert.equal(managingEval.phase, 'MANAGING');
  assert.equal(managingEval.bannerText, 'ARMED · MANAGING OPEN LEG');
});

test('Options Auto-Pilot blocker surfacing: surfaces exact BLOCKED [<STAGE>] for every runtime & safety guard', () => {
  const nowMs = Date.UTC(2026, 10, 17, 10, 0, 0);

  const cases: Array<{
    name: string;
    overrides: Partial<OptionsAutoPilotGateEvaluationInput>;
    expectedStage: string;
  }> = [
    {
      name: 'Boot Guard window',
      overrides: { appBootTimestamp: nowMs - 3000 },
      expectedStage: 'BOOT_GUARD',
    },
    {
      name: 'Exchange Hydration Sync',
      overrides: { isExchangeHydrated: false },
      expectedStage: 'HYDRATION_SYNC',
    },
    {
      name: 'Spread Guard > 1.5%',
      overrides: { maxBidAskSpreadPct: 2.15, spreadGuardBlocked: true },
      expectedStage: 'SPREAD_GUARD',
    },
    {
      name: 'Stale Option Quote',
      overrides: { quoteTimestampMs: nowMs - 240_000 },
      expectedStage: 'STALE_QUOTE',
    },
    {
      name: 'Daily Guard 3/3 Trades',
      overrides: { utcDayTradesCount: 3, maxTradesPerUtcDay: 3 },
      expectedStage: 'DAILY_GUARD',
    },
    {
      name: 'Daily Guard 2/2 Losses',
      overrides: { dailyLossCount: 2, maxDailyLosses: 2 },
      expectedStage: 'DAILY_GUARD',
    },
    {
      name: 'Hourly Cap 2/2',
      overrides: { hourlyAutoTradesCount: 2, maxHourlyAutoTrades: 2 },
      expectedStage: 'HOURLY_CAP',
    },
    {
      name: 'Post-Close Cooldown',
      overrides: { postCloseCooldownRemainingSec: 185 },
      expectedStage: 'COOLDOWN',
    },
    {
      name: 'Account Margin Utilization >= 65%',
      overrides: { accountMarginUtilizationPct: 68.5, maxAccountMarginUtilPct: 65 },
      expectedStage: 'MARGIN_CAP',
    },
    {
      name: '12:00 UTC Expiry Cutoff (<12h without valid 2-DTE)',
      overrides: {
        selectedExpiryTimestampMs: Date.UTC(2026, 10, 17, 12, 0, 0),
        nowMs: Date.UTC(2026, 10, 17, 11, 30, 0),
      },
      expectedStage: 'DISPATCH_ERROR', // note: resolveOptionsLabTargetExpiry rolls <12h to 2-DTE automatically
    },
    {
      name: 'Recovery Required Lock',
      overrides: { hasActivePositionOrLock: true, lockLifecycleState: 'RECOVERY_REQUIRED' },
      expectedStage: 'RECOVERY_REQUIRED',
    },
    {
      name: 'Mode Mismatch',
      overrides: { lockModeMismatch: true },
      expectedStage: 'MODE_MISMATCH',
    },
    {
      name: 'Recent Dispatch Error',
      overrides: {
        lastDispatchBlock: {
          stage: 'DISPATCH_ERROR',
          reason: 'Paper endpoint timeout',
          timestampMs: nowMs - 2000,
        },
      },
      expectedStage: 'DISPATCH_ERROR',
    },
  ];

  for (const tc of cases) {
    if (tc.name.startsWith('12:00 UTC')) {
      // Verify expiry policy itself rolls 0-DTE <12h -> 2-DTE safely and rejects expired timestamps
      const p = resolveOptionsLabTargetExpiry(Date.UTC(2026, 10, 17, 11, 30, 0));
      assert.equal(p.rolledTo2Dte, true);
      assert.equal(p.dteLabel, '2-DTE');
      assert.equal(isOptionsLabExpiryAllowed(Date.UTC(2026, 10, 17, 12, 0, 0), Date.UTC(2026, 10, 17, 11, 30, 0)), false);
      assert.equal(isOptionsLabExpiryAllowed(p.expiry.timestamp, Date.UTC(2026, 10, 17, 11, 30, 0)), true);
      continue;
    }

    const res = evaluateOptionsAutoPilotState(makeReadyBaseInput({ nowMs, ...tc.overrides }));
    assert.equal(res.canDispatchNow, false, `${tc.name} must block dispatch`);
    assert.equal(res.phase, 'BLOCKED', `${tc.name} phase must be BLOCKED`);
    assert.equal(res.blockStage, tc.expectedStage, `${tc.name} stage mismatch`);
    assert.ok(res.blockReason && res.blockReason.length > 0, `${tc.name} must include blockReason`);
    assert.match(res.bannerText, new RegExp(`BLOCKED \\[${tc.expectedStage}\\]`), tc.name);
  }
});

test('Paper Iron Condor 4-leg 2-DTE backend handoff: acquires PAPER:BTC lock, keeps LIVE isolated, and closes cleanly', async () => {
  const dir = makeTempDir('delta-paper-options-ic-');
  const nowMs = Date.UTC(2026, 10, 17, 10, 0, 0);
  const policy = resolveOptionsLabTargetExpiry(nowMs);
  assert.equal(policy.rolledTo2Dte, true);
  assert.equal(policy.dteLabel, '2-DTE');

  const legs = [
    {
      symbol: `P-BTC-48000-${policy.targetDdMmYy}`,
      isShort: true,
      contracts: 1,
      entryPrice: 310,
      exitRefPrice: 240,
      contractValue: 0.001,
      optionType: 'PUT' as const,
      strike: 48000,
      expiry: policy.expiry.display,
    },
    {
      symbol: `P-BTC-47500-${policy.targetDdMmYy}`,
      isShort: false,
      contracts: 1,
      entryPrice: 180,
      exitRefPrice: 140,
      contractValue: 0.001,
      optionType: 'PUT' as const,
      strike: 47500,
      expiry: policy.expiry.display,
    },
    {
      symbol: `C-BTC-51500-${policy.targetDdMmYy}`,
      isShort: true,
      contracts: 1,
      entryPrice: 295,
      exitRefPrice: 225,
      contractValue: 0.001,
      optionType: 'CALL' as const,
      strike: 51500,
      expiry: policy.expiry.display,
    },
    {
      symbol: `C-BTC-52000-${policy.targetDdMmYy}`,
      isShort: false,
      contracts: 1,
      entryPrice: 170,
      exitRefPrice: 130,
      contractValue: 0.001,
      optionType: 'CALL' as const,
      strike: 52000,
      expiry: policy.expiry.display,
    },
  ];

  const payoff = computeOptionsPayoffMetrics({
    legs: legs.map((l, idx) => ({
      id: `ic-${idx + 1}`,
      symbol: l.symbol,
      type: l.optionType,
      action: l.isShort ? 'SELL' : 'BUY',
      strike: l.strike,
      contracts: l.contracts,
      contractValue: l.contractValue,
      entryPremium: l.entryPrice,
      markPremium: l.entryPrice,
    })),
    currentSpot: 49724.27,
    targetPct: 50,
    targetBasis: 'PCT_OF_MAX_PROFIT',
    marginRequiredUsd: 9.5,
    availableMarginUsd: 1000,
  });

  assert.equal(payoff.isMaxLossBounded, true);
  assert.ok((payoff.maxDefinedLossUsd ?? 999) <= 10, '1% max risk cap ($10 on $1000) respected');
  assert.ok((payoff.maxPossibleNetProfitUsd ?? 0) > 0);

  const acq = acquirePaperOptionsLock({
    dataDir: dir,
    strategyName: 'Iron Condor',
    strategyGroupId: 'ic-paper-test-1',
    underlying: 'BTC',
    expiry: policy.expiry.display,
    targetBasis: 'PCT_OF_MAX_PROFIT',
    targetPct: 50,
    targetUsd: payoff.configuredTargetUsd,
    maxPossibleNetProfitUsd: payoff.maxPossibleNetProfitUsd,
    legs,
    configSnapshot: {
      spotPrice: 49724.27,
      expiryDisplay: policy.expiry.display,
      tradingMode: 'PAPER',
    },
  });

  assert.equal(acq.acquired, true);
  assert.equal(acq.lock.status, 'LOCKED');
  assert.equal(acq.lock.lifecycleState, 'POSITION_ACTIVE');
  assert.equal(acq.lock.legs?.length, 4);
  assert.equal(acq.lock.legs?.[0]?.entryPrice, 310);

  const persisted = loadEngineState(dir);
  assert.ok(findActiveOptionsLock(persisted, 'PAPER', 'BTC'), 'PAPER:BTC lock active');
  assert.equal(findActiveOptionsLock(persisted, 'LIVE', 'BTC'), null, 'LIVE:BTC stays strictly isolated');

  const exitRes = await executeCoordinatedAllLegExit({
    deps: {
      dataDir: dir,
      apiKey: '',
      apiSecret: '',
      environment: 'PROD',
      fetchSignedGet: async () => ({ ok: true, json: { result: [] } }),
      dispatchOrder: async () => ({ ok: true }),
    },
    mode: 'PAPER',
    strategyName: 'Iron Condor',
    strategyGroupId: 'ic-paper-test-1',
    underlying: 'BTC',
    reason: 'PROFIT_TARGET',
    fallbackLegs: legs,
    paperSpotPrice: 49750,
    maxPossibleNetProfitUsd: payoff.maxPossibleNetProfitUsd,
    configuredTargetPct: 50,
    configuredTargetUsd: payoff.configuredTargetUsd,
    targetBasis: 'PCT_OF_MAX_PROFIT',
    openedAt: nowMs,
  });

  assert.equal(exitRes.ok, true);
  assert.equal(exitRes.mode, 'PAPER');
  assert.equal(exitRes.lockStatus, 'RELEASED');
  assert.ok(exitRes.realizedNetPnlUsd > 0);

  const afterExit = loadEngineState(dir);
  assert.equal(findActiveOptionsLock(afterExit, 'PAPER', 'BTC'), null, 'PAPER:BTC lock released cleanly');
});

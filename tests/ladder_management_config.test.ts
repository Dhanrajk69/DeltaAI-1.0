import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_LADDER_MANAGEMENT_CONFIG,
  normalizeLadderConfig,
  simulateLadderStepPrices,
  validateStepPercentages,
} from '../src/utils/ladderManagementConfig.ts';

test('default ladder management config enforces 25/50/75/100 milestones, runner ON, and max 2 retries', () => {
  for (const id of ['MICRO_15', 'SNAPBACK_25', 'SWING_50'] as const) {
    assert.deepEqual(DEFAULT_LADDER_MANAGEMENT_CONFIG.profiles[id].steps, {
      step00Pct: 25,
      step01Pct: 50,
      step02Pct: 75,
      step03Pct: 100,
    });
  }
  assert.equal(DEFAULT_LADDER_MANAGEMENT_CONFIG.runnerMode, 'LOCK_STEP03_AND_RUN');
  assert.equal(DEFAULT_LADDER_MANAGEMENT_CONFIG.syncPolicy.paperInstantConfirm, true);
  assert.equal(DEFAULT_LADDER_MANAGEMENT_CONFIG.syncPolicy.liveMaxRetries, 2);
});

test('validateStepPercentages rejects out-of-order or out-of-range steps', () => {
  assert.equal(
    validateStepPercentages({ step00Pct: 25, step01Pct: 50, step02Pct: 75, step03Pct: 100 }),
    null
  );
  assert.ok(
    validateStepPercentages({ step00Pct: 50, step01Pct: 40, step02Pct: 75, step03Pct: 100 })
  );
  assert.ok(
    validateStepPercentages({ step00Pct: 0, step01Pct: 50, step02Pct: 75, step03Pct: 100 })
  );
});

test('simulateLadderStepPrices computes monotonic fee-adjusted prices for LONG and SHORT and scales with lot size', () => {
  const long10 = simulateLadderStepPrices({
    symbol: 'BTCUSD',
    side: 'LONG',
    entryPrice: 90000,
    contracts: 10,
    targetUsd: 15,
    steps: { step00Pct: 25, step01Pct: 50, step02Pct: 75, step03Pct: 100 },
  });
  const long50 = simulateLadderStepPrices({
    symbol: 'BTCUSD',
    side: 'LONG',
    entryPrice: 90000,
    contracts: 50,
    targetUsd: 15,
    steps: { step00Pct: 25, step01Pct: 50, step02Pct: 75, step03Pct: 100 },
  });

  assert.deepEqual(
    long10.rows.map((r) => r.stepKey),
    ['STEP 01', 'STEP 02', 'STEP 03', 'STEP 04']
  );
  // Strictly ascending trigger prices for LONG
  for (let i = 1; i < long10.rows.length; i++) {
    assert.ok(long10.rows[i].triggerPrice > long10.rows[i - 1].triggerPrice);
  }
  assert.ok(long10.rows[3].grossRequiredUsd > long10.rows[3].netTargetUsd);
  // Larger lot size needs a smaller price move to hit the same net $ target
  assert.ok(long50.rows[3].triggerPrice < long10.rows[3].triggerPrice);

  const short25 = simulateLadderStepPrices({
    symbol: 'BTCUSD',
    side: 'SHORT',
    entryPrice: 90000,
    contracts: 25,
    targetUsd: 25,
    steps: { step00Pct: 25, step01Pct: 50, step02Pct: 75, step03Pct: 100 },
  });
  // Strictly descending trigger prices for SHORT
  for (let i = 1; i < short25.rows.length; i++) {
    assert.ok(short25.rows[i].triggerPrice < short25.rows[i - 1].triggerPrice);
  }
});

test('normalizeLadderConfig enforces paperInstantConfirm and clamps liveMaxRetries', () => {
  const normalized = normalizeLadderConfig({
    syncPolicy: { paperInstantConfirm: false, liveMaxRetries: 99, retryBackoffMs: 100 },
    runnerMode: 'CLOSE_100_AT_STEP03',
  });
  assert.equal(normalized.syncPolicy.paperInstantConfirm, true);
  assert.equal(normalized.syncPolicy.liveMaxRetries, 5);
  assert.equal(normalized.syncPolicy.retryBackoffMs, 400);
  assert.equal(normalized.runnerMode, 'CLOSE_100_AT_STEP03');
});

import assert from 'assert';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  computeNext1HCloseUtcMs,
  createDefaultEngineState,
  evaluate1HAutoRearmSchedule,
  format1HRearmTimestamps,
  loadEngineState,
  RECOVERY_MAX_RISK_PCT,
  saveEngineState,
} from '../src/server/engineStateStore';

function runTests() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'deltaai-engine-state-test-'));

  try {
    // 1. Persistence round-trip for engine_state.json
    const t0 = Date.UTC(2026, 11, 11, 10, 22, 15); // 10:22:15 UTC
    const nextHourMs = computeNext1HCloseUtcMs(t0);
    assert.strictEqual(nextHourMs, Date.UTC(2026, 11, 11, 11, 0, 0), 'Next 1H close should be 11:00:00 UTC');

    const fmt = format1HRearmTimestamps(nextHourMs);
    assert.strictEqual(fmt.utcLabel, '11:00 UTC');
    assert.strictEqual(fmt.istLabel, '16:30 IST');
    assert.strictEqual(fmt.badgeLabel, 'AUTO-RE-ARM AT 11:00 UTC (16:30 IST)');

    const saved = saveEngineState(
      tmpDir,
      {
        autoPilotArmed: false,
        armedPairs: [],
        lastArmedPairs: ['BTCUSDT', 'ETHUSDT'],
        killSwitchActive: true,
        consecutiveStopouts: 2,
        disarmReason: 'CONSECUTIVE_STOPOUTS',
        disarmedAt: t0,
        autoRearm1hEnabled: true,
        nextRearmUtcMs: nextHourMs,
        recoveryRiskCapActive: false,
        dailyLossPct: -1.1,
      },
      t0
    );

    const reloaded = loadEngineState(tmpDir, t0 + 1000);
    assert.strictEqual(reloaded.autoPilotArmed, false);
    assert.deepStrictEqual(reloaded.lastArmedPairs, ['BTCUSDT', 'ETHUSDT']);
    assert.strictEqual(reloaded.disarmReason, 'CONSECUTIVE_STOPOUTS');
    assert.strictEqual(reloaded.consecutiveStopouts, 2);
    assert.strictEqual(reloaded.nextRearmUtcLabel, '11:00 UTC');
    assert.strictEqual(reloaded.nextRearmIstLabel, '16:30 IST');
    assert.strictEqual(reloaded.recoveryMaxRiskPct, RECOVERY_MAX_RISK_PCT);
    assert.strictEqual(saved.nextRearmUtcMs, nextHourMs);

    // 2. Waiting before 1H candle close (10:45 UTC < 11:00 UTC)
    const waitingEval = evaluate1HAutoRearmSchedule({
      state: reloaded,
      dailyRealizedPnlUsd: -11,
      walletEquityUsd: 1000, // -1.1% > -2.5%
      nowMs: Date.UTC(2026, 11, 11, 10, 45, 0),
    });
    assert.strictEqual(waitingEval.shouldRearmNow, false, 'Should not re-arm before 1H close');
    assert.strictEqual(waitingEval.isWaitingFor1HClose, true, 'Should indicate waiting for 1H close');
    assert.strictEqual(waitingEval.blockedByHardCap, false);
    assert.strictEqual(waitingEval.badgeLabel, 'AUTO-RE-ARM AT 11:00 UTC (16:30 IST)');

    // 3. Triggers auto-re-arm at 11:00 UTC with 0.5% recovery sizing when daily PnL < 0
    const rearmEvalNegativePnl = evaluate1HAutoRearmSchedule({
      state: reloaded,
      dailyRealizedPnlUsd: -11,
      walletEquityUsd: 1000,
      nowMs: Date.UTC(2026, 11, 11, 11, 0, 0),
    });
    assert.strictEqual(rearmEvalNegativePnl.shouldRearmNow, true, 'Should trigger re-arm on 1H candle close');
    assert.strictEqual(rearmEvalNegativePnl.isWaitingFor1HClose, false);
    assert.strictEqual(rearmEvalNegativePnl.shouldEnableRecoverySizing, true, 'Should cap risk to 0.5% while daily PnL < 0');

    // 4. Triggers auto-re-arm without recovery cap when daily PnL >= $0.00
    const rearmEvalPositivePnl = evaluate1HAutoRearmSchedule({
      state: reloaded,
      dailyRealizedPnlUsd: 5.5,
      walletEquityUsd: 1000,
      nowMs: Date.UTC(2026, 11, 11, 11, 0, 2),
    });
    assert.strictEqual(rearmEvalPositivePnl.shouldRearmNow, true);
    assert.strictEqual(rearmEvalPositivePnl.shouldEnableRecoverySizing, false, 'Should not enforce 0.5% cap when daily PnL >= $0');

    // 5. NEVER auto-re-arms on MANUAL disarm
    const manualState = { ...reloaded, disarmReason: 'MANUAL' as const };
    const manualEval = evaluate1HAutoRearmSchedule({
      state: manualState,
      dailyRealizedPnlUsd: -5,
      walletEquityUsd: 1000,
      nowMs: Date.UTC(2026, 11, 11, 11, 5, 0),
    });
    assert.strictEqual(manualEval.shouldRearmNow, false, 'MANUAL disarm must never auto-re-arm');
    assert.strictEqual(manualEval.isWaitingFor1HClose, false);

    // 6. NEVER auto-re-arms on API_ERROR disarm
    const apiErrState = { ...reloaded, disarmReason: 'API_ERROR' as const };
    const apiErrEval = evaluate1HAutoRearmSchedule({
      state: apiErrState,
      dailyRealizedPnlUsd: -5,
      walletEquityUsd: 1000,
      nowMs: Date.UTC(2026, 11, 11, 11, 5, 0),
    });
    assert.strictEqual(apiErrEval.shouldRearmNow, false, 'API_ERROR disarm must never auto-re-arm');
    assert.strictEqual(apiErrEval.isWaitingFor1HClose, false);

    // 7. NEVER auto-re-arms when hard -2.5% daily drawdown cap is breached
    const hardCapEval = evaluate1HAutoRearmSchedule({
      state: reloaded,
      dailyRealizedPnlUsd: -25.0, // -2.50%
      walletEquityUsd: 1000,
      nowMs: Date.UTC(2026, 11, 11, 11, 0, 0),
    });
    assert.strictEqual(hardCapEval.shouldRearmNow, false, 'Hard -2.5% cap must block auto-re-arm');
    assert.strictEqual(hardCapEval.blockedByHardCap, true);

    // 8. NEVER auto-re-arms when Auto-Re-Arm 1H toggle is OFF
    const disabledEval = evaluate1HAutoRearmSchedule({
      state: { ...reloaded, autoRearm1hEnabled: false },
      dailyRealizedPnlUsd: -10,
      walletEquityUsd: 1000,
      nowMs: Date.UTC(2026, 11, 11, 11, 0, 0),
    });
    assert.strictEqual(disabledEval.shouldRearmNow, false, 'Disabled 1H toggle must prevent auto-re-arm');
    assert.strictEqual(disabledEval.isWaitingFor1HClose, false);

    // 9. Armed state clears recovery risk cap once daily Net P&L >= $0.00
    const armedState = {
      ...createDefaultEngineState(t0),
      autoPilotArmed: true,
      recoveryRiskCapActive: true,
    };
    const armedNegEval = evaluate1HAutoRearmSchedule({
      state: armedState,
      dailyRealizedPnlUsd: -4.2,
      walletEquityUsd: 1000,
      nowMs: Date.UTC(2026, 11, 11, 11, 10, 0),
    });
    assert.strictEqual(armedNegEval.shouldEnableRecoverySizing, true);

    const armedRecoveredEval = evaluate1HAutoRearmSchedule({
      state: armedState,
      dailyRealizedPnlUsd: 0.0,
      walletEquityUsd: 1000,
      nowMs: Date.UTC(2026, 11, 11, 11, 15, 0),
    });
    assert.strictEqual(armedRecoveredEval.shouldEnableRecoverySizing, false);

    console.log('ALL 9 1H AUTO-RE-ARM & ENGINE STATE TESTS PASSED');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

runTests();

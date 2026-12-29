import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  evaluateStrategyTargetRule,
} from '../src/utils/strategyContext';
import { evaluateUnifiedGates } from '../src/utils/unifiedConfluence';
import { StrategyTriggerValidator } from '../src/utils/strategyTriggerValidator';
import { formatDispatchOutcomeTitle } from '../src/utils/executionPipeline';
import { resolveStrategyDefaultFixedLots } from '../src/utils/pairSpecs';

function build5mBullCrossCandles(count = 40, basePrice = 90000) {
  const startSec = Math.floor(Date.now() / 1000) - count * 300;
  const candles = [];
  for (let i = 0; i < count; i++) {
    const t = startSec + i * 300;
    // Slight pullback then strong bullish cross on the last closed candle
    const drift = i < count - 6 ? -20 : (i - (count - 6)) * 120;
    const close = basePrice + drift;
    const open = i === 0 ? close : close - (i < count - 6 ? -15 : 80);
    candles.push({
      time: t,
      open,
      high: Math.max(open, close) + 40,
      low: Math.min(open, close) - 40,
      close,
      volume: 1000 + (i >= count - 4 ? 1500 : 0),
    });
  }
  return candles;
}

describe('PAPER Auto-Pilot Post-Gate Dispatch & Min(2.0R, $15) Rule Parity', () => {
  it('enforces Min(2.0R, $15) consistently for $15 MICRO without rejecting $15 targets below 2.0R', () => {
    // 50 lots BTCUSD = 0.05 BTC, entry $90,000, SL $89,685 (0.35% = $315)
    // 2.0R = $630 move ($31.50) vs $15 target = $300 move (0.95R) -> Min(2.0R, $15) selects $15
    const largeLotRule = evaluateStrategyTargetRule({
      strategyMode: 'EMA_9_21_MOMENTUM_5M',
      side: 'LONG',
      entryPrice: 90000,
      stopLossPrice: 89685,
      coinQty: 0.05,
    });
    assert.equal(largeLotRule.passed, true);
    assert.equal(largeLotRule.ruleLabel, 'Min(2.0R,$15)');
    assert.equal(largeLotRule.effectiveTargetUsd, 15);
    assert.ok(largeLotRule.effectiveRMultiple < 1.0 && largeLotRule.effectiveRMultiple > 0.9);
    assert.equal(largeLotRule.takeProfitPrice, 90300);

    // Explicit TP at $90,300 ($15, 0.95R) MUST pass (never rejected as "< 2.0R")
    const largeLotExplicitOk = evaluateStrategyTargetRule({
      strategyMode: 'EMA_9_21_MOMENTUM_5M',
      side: 'LONG',
      entryPrice: 90000,
      stopLossPrice: 89685,
      coinQty: 0.05,
      takeProfitPrice: 90300,
    });
    assert.equal(largeLotExplicitOk.passed, true);

    // Explicit TP below $15 (e.g. $90,150 = $7.50) MUST fail with RR_TARGET_BELOW_MIN
    const largeLotExplicitFail = evaluateStrategyTargetRule({
      strategyMode: 'EMA_9_21_MOMENTUM_5M',
      side: 'LONG',
      entryPrice: 90000,
      stopLossPrice: 89685,
      coinQty: 0.05,
      takeProfitPrice: 90150,
    });
    assert.equal(largeLotExplicitFail.passed, false);
    assert.equal(largeLotExplicitFail.blockCode, 'RR_TARGET_BELOW_MIN');

    // Small lot: 10 lots BTCUSD = 0.01 BTC, SL $315 -> 2.0R = $630 ($6.30) < $15 ($1,500 move)
    // Min(2.0R, $15) selects 2.0R ($6.30)
    const smallLotRule = evaluateStrategyTargetRule({
      strategyMode: 'EMA_9_21_MOMENTUM_5M',
      side: 'LONG',
      entryPrice: 90000,
      stopLossPrice: 89685,
      coinQty: 0.01,
    });
    assert.equal(smallLotRule.passed, true);
    assert.equal(smallLotRule.effectiveRMultiple, 2.0);
    assert.equal(smallLotRule.effectiveTargetUsd, 6.3);
    assert.equal(smallLotRule.takeProfitPrice, 90630);

    // Explicit TP at 1.49R on small lot MUST fail (below 2.0R floor)
    const smallLot149R = evaluateStrategyTargetRule({
      strategyMode: 'EMA_9_21_MOMENTUM_5M',
      side: 'LONG',
      entryPrice: 90000,
      stopLossPrice: 89685,
      coinQty: 0.01,
      takeProfitPrice: 90000 + 315 * 1.49,
    });
    assert.equal(smallLot149R.passed, false);
    assert.equal(smallLot149R.blockCode, 'RR_TARGET_BELOW_MIN');
  });

  it('rejects $50 SWING targets below 1.5R with shared RR_TARGET_BELOW_MIN code', () => {
    const swingBelowMin = evaluateStrategyTargetRule({
      strategyMode: 'UNIFIED_MTF_PULLBACK',
      side: 'SHORT',
      entryPrice: 90000,
      stopLossPrice: 90500,
      coinQty: 0.1,
      takeProfitPrice: 90000 - 500 * 1.2,
    });
    assert.equal(swingBelowMin.passed, false);
    assert.equal(swingBelowMin.blockCode, 'RR_TARGET_BELOW_MIN');
  });

  it('keeps Gate 03 in unifiedConfluence strictly aligned with evaluateStrategyTargetRule', () => {
    const c5 = build5mBullCrossCandles(40, 90000);
    const baseInput = {
      symbol: 'BTCUSD',
      strategyMode: 'EMA_9_21_MOMENTUM_5M' as const,
      candles5m: c5,
      cpr5mWidthPct: 0.25,
      adx14: 26,
      side: 'LONG' as const,
      entryPrice: 90000,
      stopLossPrice: 89685,
      walletBalance: 1000,
      contracts: 10,
      lotSize: 0.01,
      leverage: 10,
      dailyRiskCap: {
        effectiveMaxRiskPct: 1.0,
        isRecoveryRiskLocked: false,
        isDailyLossBreakerTripped: false,
        dailyLossPct: 0,
      },
      isAuthReady: true,
      isFeedHealthy: true,
    };

    // Explicit 1.49R target on 0.01 BTC blocks Gate 03 so UI cannot display 3/3 READY
    const blockedRes = evaluateUnifiedGates('EMA_9_21_MOMENTUM_5M', {
      ...baseInput,
      takeProfitPrice: 90000 + 315 * 1.49,
    });
    assert.equal(blockedRes.gates[2].passed, false);
    assert.equal(blockedRes.gates[2].status, 'BLOCKED');
    assert.equal(blockedRes.allPassed, false);
    assert.equal(blockedRes.blockCode, 'RR_TARGET_BELOW_MIN');

    // Valid $15 target (0.95R) on 50 lots (0.05 BTC) passes Gate 03 with Min(2.0R,$15)
    const passedRes = evaluateUnifiedGates('EMA_9_21_MOMENTUM_5M', {
      ...baseInput,
      contracts: 50,
      lotSize: 0.05,
      takeProfitPrice: 90300,
    });
    assert.equal(passedRes.gates[2].passed, true);
    assert.match(passedRes.gates[2].readout, /Min\(2\.0R,\$15\)/);
  });

  it('preserves exact fixed strategy lot defaults (50 / 75 / 100 / 100)', () => {
    assert.equal(resolveStrategyDefaultFixedLots('EMA_9_21_MOMENTUM_5M'), 50);
    assert.equal(resolveStrategyDefaultFixedLots('CAMARILLA_SNAPBACK_25'), 75);
    assert.equal(resolveStrategyDefaultFixedLots('PA_SNIPER_25'), 75);
    assert.equal(resolveStrategyDefaultFixedLots('UNIFIED_MTF_PULLBACK'), 100);
    assert.equal(resolveStrategyDefaultFixedLots('SMC_FVG_SWEEP'), 100);
  });

  it('allows fresh 25s quote in PAPER $15 MICRO when maxMarketDataAgeMs=90_000 is passed', () => {
    const nowMs = Date.now();
    const commonReq = {
      mode: 'PAPER' as const,
      symbol: 'BTCUSD',
      selectedStrategy: 'EMA_9_21_MOMENTUM_5M' as const,
      signalStrategy: 'EMA_9_21_MOMENTUM_5M' as const,
      signalId: `sig-test-${nowMs}`,
      setupId: `setup-test-${nowMs}`,
      direction: 'LONG' as const,
      signalTimestampMs: nowMs - 5000,
      signalExpiresAtMs: nowMs + 120_000,
      setupValid: true,
      confirmationStatus: 'CONFIRMED' as const,
      tiApproved: true,
      confidence: 82,
      hasOpenPositionOnSymbol: false,
      openPositionOwnerStrategy: null,
      nowMs,
    };

    const validatorOld = new StrategyTriggerValidator();
    const rejectedOld = validatorOld.validate({
      ...commonReq,
      safety: {
        marketDataAgeMs: 25_000,
        exchangeConnected: true,
        availableMarginUsd: 1000,
        requiredMarginUsd: 450,
        tiRiskApproved: true,
        approvedSizeContracts: 50,
        killSwitchActive: false,
        dailyLossLimitHit: false,
        liveAuthorized: false,
        targetEndpointMode: 'PAPER',
      },
    });
    assert.equal(rejectedOld.decision, 'REJECTED');
    assert.equal(rejectedOld.reasonCode, 'REJECTED_STALE_DATA');

    const validatorFixed = new StrategyTriggerValidator();
    const approvedFixed = validatorFixed.validate({
      ...commonReq,
      safety: {
        marketDataAgeMs: 25_000,
        maxMarketDataAgeMs: 90_000,
        exchangeConnected: true,
        availableMarginUsd: 1000,
        requiredMarginUsd: 450,
        tiRiskApproved: true,
        approvedSizeContracts: 50,
        killSwitchActive: false,
        dailyLossLimitHit: false,
        liveAuthorized: false,
        targetEndpointMode: 'PAPER',
      },
    });
    assert.equal(approvedFixed.decision, 'APPROVED');
    assert.equal(approvedFixed.approvedSizeContracts, 50);
  });

  it('formats EXECUTED [PAPER] and BLOCKED [SKIPPED] titles cleanly without LIVE leakage', () => {
    const execTitle = formatDispatchOutcomeTitle({
      outcome: 'EXECUTED',
      mode: 'PAPER',
      symbol: 'BTCUSD',
      detail: 'MARKET_ORDER LONG 50 CTS @ $90000.00',
    });
    assert.match(execTitle, /EXECUTED \[PAPER\]/);
    assert.doesNotMatch(execTitle, /\[LIVE\]/);

    const blockTitle = formatDispatchOutcomeTitle({
      outcome: 'SKIPPED',
      mode: 'PAPER',
      symbol: 'BTCUSD',
      code: 'RR_TARGET_BELOW_MIN',
      detail: 'Target below Min(2.0R,$15)',
    });
    assert.match(blockTitle, /BLOCKED \[SKIPPED\] RR_TARGET_BELOW_MIN/);
  });

  it('verifies serverAutoEngine & UI audit log wiring for zero silent post-gate stalls', () => {
    const engineSrc = fs.readFileSync(path.resolve('src/server/serverAutoEngine.ts'), 'utf8');
    assert.match(engineSrc, /const modeScopedKey = `\$\{params\.mode\}:\$\{params\.key\}`;/);
    assert.match(engineSrc, /maybeLogPreEntryUnifiedSkip\(\s*'BASELINE_AWAITING_NEXT_CANDLE'/);
    assert.match(engineSrc, /maybeLogPreEntryUnifiedSkip\(\s*'CANDLE_CLOSE_COUNTDOWN'/);
    assert.match(engineSrc, /const targetRulePreExec = evaluateStrategyTargetRule\(/);
    assert.match(engineSrc, /maxMarketDataAgeMs: 90_000,/);
    assert.match(engineSrc, /takeProfit1: roundPriceToPairTick\(targetRulePreExec\.tp1Price, targetSymbol\)/);

    const hookSrc = fs.readFileSync(path.resolve('src/hooks/useSniperScalpingEngine.ts'), 'utf8');
    assert.match(hookSrc, /window\.setInterval\(fetchServerAuditLogs, 5000\)/);
  });
});

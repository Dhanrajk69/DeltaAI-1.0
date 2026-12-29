import test from 'node:test';
import assert from 'node:assert/strict';
import { computeAutoRiskMarginContracts } from '../src/utils/pairSpecs';
import {
  STRATEGY_ADAPTIVE_SIZING_PROFILES,
  computeAdaptiveStrategyPositionSize,
  computeAllStrategiesAdaptiveSizing,
  computeVolatilityRiskScale,
} from '../src/utils/smartTargetValidator';

test('1. All 4 strategies scale risk budgets independently and never exceed TI 1.0% ceiling', () => {
  const all = computeAllStrategiesAdaptiveSizing({
    symbol: 'BTCUSD',
    side: 'LONG',
    mode: 'PAPER',
    entryPrice: 90000,
    slDistanceUsd: 450,
    atr: 300,
    leverage: 20,
    availableMarginUsd: 10000,
    availableEquityUsd: 10000,
    maxRiskPerTradePct: 2.5, // Even if caller passes > 1%, TI hard cap enforces <= 1.0%
  });

  // Risk multiplier hierarchy: MICRO (0.7) < SNAP (0.8) < SMC FVG (0.9) < SWING (1.0)
  assert.ok(all.MICRO_15.sizing.effectiveRiskPct! <= 0.7001);
  assert.ok(all.SNAP_25.sizing.effectiveRiskPct! <= 0.8001);
  assert.ok(all.SMC_FVG.sizing.effectiveRiskPct! <= 0.9001);
  assert.ok(all.SWING_50.sizing.effectiveRiskPct! <= 1.0001);
  assert.ok(all.MICRO_15.sizing.effectiveContracts <= all.SNAP_25.sizing.effectiveContracts);
  assert.ok(all.SNAP_25.sizing.effectiveContracts <= all.SMC_FVG.sizing.effectiveContracts);
  assert.ok(all.SMC_FVG.sizing.effectiveContracts <= all.SWING_50.sizing.effectiveContracts);

  for (const key of ['MICRO_15', 'SNAP_25', 'SWING_50', 'SMC_FVG'] as const) {
    assert.equal(all[key].mode, 'PAPER');
    assert.ok(all[key].sizing.effectiveRiskPct! <= 1.0);
    assert.equal(all[key].targetValidation.runnerProtected, true);
    assert.equal(all[key].targetValidation.milestones.monotonicOrderValid, true);
  }
});

test('2. Independent sizing across Delta Exchange pairs (BTCUSD, ETHUSD, SOLUSD, XRPUSD)', () => {
  const pairs = [
    { symbol: 'BTCUSD', entry: 90000, sl: 450, atr: 300 },
    { symbol: 'ETHUSD', entry: 3000, sl: 18, atr: 12 },
    { symbol: 'SOLUSD', entry: 150, sl: 1.5, atr: 1.0 },
    { symbol: 'XRPUSD', entry: 2.0, sl: 0.02, atr: 0.012 },
  ];

  const results = pairs.map((p) =>
    computeAdaptiveStrategyPositionSize({
      strategyType: 'SMC_FVG_SWEEP',
      symbol: p.symbol,
      side: 'LONG',
      mode: 'PAPER',
      entryPrice: p.entry,
      slDistanceUsd: p.sl,
      atr: p.atr,
      leverage: 15,
      availableMarginUsd: 10000,
      availableEquityUsd: 10000,
      maxRiskPerTradePct: 1.0,
    })
  );

  for (const res of results) {
    assert.ok(res.sizing.effectiveContracts >= 1);
    assert.ok(res.sizing.totalWorstCaseLossUsd! <= res.sizing.maxAllowedRiskUsd! + 0.05);
    assert.equal(res.targetValidation.runnerProtected, true);
  }
  // Different contract values & prices yield independent contract counts
  const uniqueContracts = new Set(results.map((r) => r.sizing.effectiveContracts));
  assert.ok(uniqueContracts.size >= 3);
});

test('3. Tightest active constraint governs: MARGIN (deducting used margin), EXPOSURE, and LIQUIDITY', () => {
  // MARGIN cap after deducting already-used margin
  const marginBound = computeAutoRiskMarginContracts({
    pair: 'BTCUSD',
    availableMarginUsd: 500,
    availableEquityUsd: 1000,
    currentMarginUsedUsd: 400, // Only $100 left under 50% ($500) cap!
    markPrice: 90000,
    slDistanceUsd: 450,
    leverage: 10,
    maxRiskPerTradePct: 1.0,
    maxMarginUtilPct: 50,
  });
  assert.equal(marginBound.limitingFactor, 'MARGIN');
  assert.equal(marginBound.marginContracts, 11); // floor(100 / 9) = 11 cts
  assert.equal(marginBound.effectiveContracts, 11);

  // EXPOSURE cap deducting existing open notional
  const exposureBound = computeAutoRiskMarginContracts({
    pair: 'BTCUSD',
    availableMarginUsd: 10000,
    availableEquityUsd: 10000,
    existingExposureUsd: 38000,
    maxPortfolioExposureUsd: 40000, // $2,000 remaining notional -> floor(2000 / 90) = 22 cts
    markPrice: 90000,
    slDistanceUsd: 450,
    leverage: 20,
    maxRiskPerTradePct: 1.0,
  });
  assert.equal(exposureBound.limitingFactor, 'EXPOSURE');
  assert.equal(exposureBound.exposureContracts, 22);
  assert.equal(exposureBound.effectiveContracts, 22);

  // LIQUIDITY cap
  const liqBound = computeAutoRiskMarginContracts({
    pair: 'BTCUSD',
    availableMarginUsd: 10000,
    availableEquityUsd: 10000,
    maxLiquidityContracts: 7,
    markPrice: 90000,
    slDistanceUsd: 450,
    leverage: 20,
    maxRiskPerTradePct: 1.0,
  });
  assert.equal(liqBound.limitingFactor, 'LIQUIDITY');
  assert.equal(liqBound.liquidityContracts, 7);
  assert.equal(liqBound.effectiveContracts, 7);

  // Zero remaining exposure rejects cleanly
  const blockedExposure = computeAdaptiveStrategyPositionSize({
    strategyType: 'UNIFIED_MTF_PULLBACK',
    symbol: 'BTCUSD',
    side: 'LONG',
    mode: 'PAPER',
    entryPrice: 90000,
    slDistanceUsd: 450,
    atr: 300,
    leverage: 20,
    availableMarginUsd: 1000,
    availableEquityUsd: 1000,
    existingExposureUsd: 7000, // > 6x equity ($6,000) SWING cap
    maxRiskPerTradePct: 1.0,
  });
  assert.equal(blockedExposure.approved, false);
  assert.equal(blockedExposure.decision, 'SKIP_TRADE');
  assert.equal(blockedExposure.skipReasonCode, 'EXPOSURE_CAP');
  assert.equal(blockedExposure.approvedContracts, 0);
});

test('4. Volatility damping reduces risk during ATR spikes and never scales above 1.0x', () => {
  const profile = STRATEGY_ADAPTIVE_SIZING_PROFILES.MICRO_15;
  assert.equal(computeVolatilityRiskScale(90000, 300, profile), 1.0); // 0.33% ATR -> calm
  const elevated = computeVolatilityRiskScale(90000, 1200, profile); // 1.33% ATR -> damped
  assert.ok(elevated < 1.0 && elevated > profile.minVolatilityScale);
  const extreme = computeVolatilityRiskScale(90000, 2500, profile); // 2.78% ATR -> floor
  assert.equal(extreme, profile.minVolatilityScale);

  const normalSizing = computeAdaptiveStrategyPositionSize({
    strategyType: 'EMA_9_21_MOMENTUM_5M',
    symbol: 'BTCUSD',
    side: 'LONG',
    mode: 'PAPER',
    entryPrice: 90000,
    slDistanceUsd: 500,
    atr: 300,
    leverage: 20,
    availableMarginUsd: 10000,
    availableEquityUsd: 10000,
    maxRiskPerTradePct: 1.0,
  });
  const volSpikeSizing = computeAdaptiveStrategyPositionSize({
    strategyType: 'EMA_9_21_MOMENTUM_5M',
    symbol: 'BTCUSD',
    side: 'LONG',
    mode: 'PAPER',
    entryPrice: 90000,
    slDistanceUsd: 500,
    atr: 1800,
    leverage: 20,
    availableMarginUsd: 10000,
    availableEquityUsd: 10000,
    maxRiskPerTradePct: 1.0,
  });
  assert.ok(volSpikeSizing.volatilityScale < normalSizing.volatilityScale);
  assert.ok(volSpikeSizing.sizing.effectiveContracts < normalSizing.sizing.effectiveContracts);
});

test('5. Skips trade with TARGET_INFEASIBLE when target is unrealistic at approved size (never upsizes)', () => {
  // Small $1,000 Paper account with 1.0% max risk ($10) -> ~19 cts of BTCUSD.
  // $50 SWING target on 19 cts (0.019 BTC) needs > $2,700 move (> 3% & > 8x ATR) -> INFEASIBLE!
  const res = computeAdaptiveStrategyPositionSize({
    strategyType: 'UNIFIED_MTF_PULLBACK',
    symbol: 'BTCUSD',
    side: 'LONG',
    mode: 'PAPER',
    entryPrice: 90000,
    slDistanceUsd: 450,
    atr: 250,
    leverage: 20,
    availableMarginUsd: 1000,
    availableEquityUsd: 1000,
    maxRiskPerTradePct: 1.0,
  });

  assert.equal(res.approved, false);
  assert.equal(res.decision, 'SKIP_TRADE');
  assert.equal(res.skipReasonCode, 'TARGET_INFEASIBLE');
  assert.equal(res.approvedContracts, 0);
  // Approved risk-compliant size MUST remain unchanged (never upsized to chase $50 target)
  assert.equal(res.targetValidation.contracts, res.sizing.effectiveContracts);
  assert.equal(res.targetValidation.targetProfitUsd, 50);
  assert.ok(res.skipReason && res.skipReason.includes('unrealistic'));
});

test('6. Maintains strict Paper vs Live isolation for balances, exposure, and sizing decisions', () => {
  const paper = computeAdaptiveStrategyPositionSize({
    strategyType: 'SMC_FVG_SWEEP',
    symbol: 'BTCUSD',
    side: 'SHORT',
    mode: 'PAPER',
    entryPrice: 90000,
    slDistanceUsd: 450,
    atr: 300,
    leverage: 20,
    availableMarginUsd: 5000,
    availableEquityUsd: 5000,
    existingExposureUsd: 0,
    maxRiskPerTradePct: 1.0,
  });

  const live = computeAdaptiveStrategyPositionSize({
    strategyType: 'SMC_FVG_SWEEP',
    symbol: 'BTCUSD',
    side: 'SHORT',
    mode: 'LIVE',
    entryPrice: 90000,
    slDistanceUsd: 450,
    atr: 300,
    leverage: 20,
    availableMarginUsd: 1000,
    availableEquityUsd: 1000,
    existingExposureUsd: 2000,
    maxRiskPerTradePct: 0.5,
  });

  assert.equal(paper.mode, 'PAPER');
  assert.equal(live.mode, 'LIVE');
  assert.ok(paper.sizing.effectiveContracts > live.sizing.effectiveContracts);
  assert.ok(paper.summaryLine.startsWith('[PAPER]'));
  assert.ok(live.summaryLine.startsWith('[LIVE]'));
});

test('7. Silent strategy default lot sizes (50/75/100/100) respect risk, margin, and exposure caps', async () => {
  const { STRATEGY_DEFAULT_FIXED_LOTS, resolveStrategyDefaultFixedLots } = await import(
    '../src/utils/pairSpecs'
  );

  assert.equal(STRATEGY_DEFAULT_FIXED_LOTS.EMA_9_21_MOMENTUM_5M, 50);
  assert.equal(STRATEGY_DEFAULT_FIXED_LOTS.PA_SNIPER_25, 75);
  assert.equal(STRATEGY_DEFAULT_FIXED_LOTS.UNIFIED_MTF_PULLBACK, 100);
  assert.equal(STRATEGY_DEFAULT_FIXED_LOTS.SMC_FVG_SWEEP, 100);

  assert.equal(resolveStrategyDefaultFixedLots('$15 MICRO'), 50);
  assert.equal(resolveStrategyDefaultFixedLots('EMA_9_21_MOMENTUM_5M'), 50);
  assert.equal(resolveStrategyDefaultFixedLots('$25 SNAP'), 75);
  assert.equal(resolveStrategyDefaultFixedLots('PA_SNIPER_25'), 75);
  assert.equal(resolveStrategyDefaultFixedLots('CAMARILLA_SNAPBACK_25'), 75);
  assert.equal(resolveStrategyDefaultFixedLots('$50 SWING'), 100);
  assert.equal(resolveStrategyDefaultFixedLots('UNIFIED_MTF_PULLBACK'), 100);
  assert.equal(resolveStrategyDefaultFixedLots('SMC FVG'), 100);
  assert.equal(resolveStrategyDefaultFixedLots('SMC_FVG_SWEEP'), 100);

  // When risk/margin/exposure allows more than default, cap silently to strategy default (50)
  const capped = computeAutoRiskMarginContracts({
    pair: 'BTCUSD',
    availableMarginUsd: 25000,
    availableEquityUsd: 25000,
    markPrice: 90000,
    slDistanceUsd: 450,
    leverage: 20,
    maxRiskPerTradePct: 1.0,
    maxMarginUtilPct: 50,
    maxContracts: resolveStrategyDefaultFixedLots('EMA_9_21_MOMENTUM_5M'),
  });
  assert.equal(capped.effectiveContracts, 50);
  assert.equal(capped.limitingFactor, 'FIXED_OVERRIDE');

  // When risk/margin allows fewer than default, risk validation stays active and clamps lower
  const riskBound = computeAutoRiskMarginContracts({
    pair: 'BTCUSD',
    availableMarginUsd: 1000,
    availableEquityUsd: 1000,
    markPrice: 90000,
    slDistanceUsd: 450,
    leverage: 20,
    maxRiskPerTradePct: 0.5,
    maxMarginUtilPct: 50,
    maxContracts: resolveStrategyDefaultFixedLots('SMC_FVG_SWEEP'),
  });
  assert.ok(riskBound.effectiveContracts < 100);
  assert.equal(riskBound.limitingFactor, 'RISK');

  // Exposure cap still blocks when remaining exposure budget is exhausted
  const exposureBlocked = computeAdaptiveStrategyPositionSize({
    strategyType: 'SMC_FVG_SWEEP',
    symbol: 'BTCUSD',
    side: 'LONG',
    mode: 'PAPER',
    entryPrice: 90000,
    slDistanceUsd: 450,
    atr: 300,
    leverage: 20,
    availableMarginUsd: 1000,
    availableEquityUsd: 1000,
    existingExposureUsd: 7000,
    maxRiskPerTradePct: 1.0,
    maxContracts: resolveStrategyDefaultFixedLots('SMC_FVG_SWEEP'),
  });
  assert.equal(exposureBlocked.approved, false);
  assert.equal(exposureBlocked.skipReasonCode, 'EXPOSURE_CAP');
});

test('8. Authoritative sizing formula returns 50/75/100/100 when all limits permit and reduces accurately on risk, margin, and exposure caps (Paper & Live)', async () => {
  const { resolveStrategyDefaultFixedLots, computeInstrumentAwareOrderSize } = await import('../src/utils/pairSpecs');

  const cases = [
    { label: '$15 MICRO', mode: 'EMA_9_21_MOMENTUM_5M', expected: 50 },
    { label: '$25 SNAP', mode: 'PA_SNIPER_25', expected: 75 },
    { label: '$50 SWING', mode: 'UNIFIED_MTF_PULLBACK', expected: 100 },
    { label: 'SMC FVG', mode: 'SMC_FVG_SWEEP', expected: 100 },
  ] as const;

  // Scenario A: When all safety limits permit (e.g. $10,000 equity @ 10x, BTCUSD $50,000, $550 SL -> risk allows ~163 cts, margin allows 1000 cts),
  // exact strategy defaults 50 / 75 / 100 / 100 are applied in BOTH Paper & Live modes.
  for (const execMode of ['PAPER', 'LIVE'] as const) {
    for (const c of cases) {
      const defaultLots = resolveStrategyDefaultFixedLots(c.mode);
      assert.equal(defaultLots, c.expected);

      const direct = computeInstrumentAwareOrderSize({
        pair: 'BTCUSD',
        mode: execMode,
        availableMarginUsd: 10000,
        availableEquityUsd: 10000,
        markPrice: 50000,
        slDistanceUsd: 550,
        leverage: 10,
        maxRiskPerTradePct: 1.0,
        maxMarginUtilPct: 50,
        defaultFixedContracts: defaultLots,
        strategyMode: c.mode,
      });
      assert.equal(direct.approved, true);
      assert.equal(direct.effectiveContracts, c.expected, `${execMode} ${c.label} direct`);
      assert.equal(direct.baseDefaultContracts, c.expected);
      assert.equal(direct.wasSafetyClamped, false);
      assert.equal(direct.clampReason, null);
      assert.equal(direct.limitingFactor, 'FIXED_OVERRIDE');
      assert.equal(direct.sizingAudit.mode, execMode);

      const adaptive = computeAdaptiveStrategyPositionSize({
        strategyType: c.mode,
        symbol: 'BTCUSD',
        side: 'LONG',
        mode: execMode,
        entryPrice: 50000,
        slDistanceUsd: 550,
        atr: 300,
        leverage: 10,
        availableMarginUsd: 10000,
        availableEquityUsd: 10000,
        maxRiskPerTradePct: 1.0,
        defaultFixedContracts: defaultLots,
        strategyMode: c.mode,
      });
      assert.equal(adaptive.mode, execMode);
      assert.equal(adaptive.sizing.effectiveContracts, c.expected, `${execMode} ${c.label} adaptive`);
      assert.equal(adaptive.sizing.wasSafetyClamped, false);
    }
  }

  // Scenario B: Mandatory safety hierarchy — tight risk budget ALWAYS clamps below strategy default (50 lots).
  // $1,000 equity @ 10x, BTCUSD @ $50,000 -> 50% margin cap = $500 / $5 = 100 cts.
  // 1% risk budget ($10) allows ~16 cts (< 50), so risk cap MUST govern by default.
  const riskClampedDefault = computeInstrumentAwareOrderSize({
    pair: 'BTCUSD',
    mode: 'PAPER',
    availableMarginUsd: 1000,
    availableEquityUsd: 1000,
    markPrice: 50000,
    slDistanceUsd: 550,
    leverage: 10,
    maxRiskPerTradePct: 1.0,
    maxMarginUtilPct: 50,
    defaultFixedContracts: 50,
    strategyMode: 'EMA_9_21_MOMENTUM_5M',
  });
  assert.equal(riskClampedDefault.approved, true);
  assert.ok(riskClampedDefault.effectiveContracts < 50 && riskClampedDefault.effectiveContracts >= 1);
  assert.equal(riskClampedDefault.effectiveContracts, riskClampedDefault.riskContracts);
  assert.equal(riskClampedDefault.limitingFactor, 'RISK');
  assert.equal(riskClampedDefault.wasSafetyClamped, true);
  assert.ok(riskClampedDefault.clampReason && riskClampedDefault.clampReason.includes('RISK'));

  // Explicit opt-in enforceRiskCap: true still enforces RISK cap when requested.
  const riskReduced = computeInstrumentAwareOrderSize({
    pair: 'BTCUSD',
    mode: 'PAPER',
    availableMarginUsd: 1000,
    availableEquityUsd: 1000,
    markPrice: 50000,
    slDistanceUsd: 550,
    leverage: 10,
    maxRiskPerTradePct: 1.0,
    maxMarginUtilPct: 50,
    defaultFixedContracts: 50,
    strategyMode: 'EMA_9_21_MOMENTUM_5M',
    enforceRiskCap: true,
  });
  assert.equal(riskReduced.approved, true);
  assert.ok(riskReduced.effectiveContracts < 50 && riskReduced.effectiveContracts >= 1);
  assert.equal(riskReduced.effectiveContracts, riskReduced.riskContracts);
  assert.equal(riskReduced.limitingFactor, 'RISK');
  assert.equal(riskReduced.wasSafetyClamped, true);
  assert.ok(riskReduced.clampReason && riskReduced.clampReason.includes('RISK'));

  // Scenario C: Margin limit reduces quantity when 50% margin cap is tighter than default & risk.
  // $1,000 margin @ 10x, BTCUSD @ $90,000 -> $500 / $9 = 55 cts. High equity ($20k) so risk permits > 100 cts.
  const marginReduced = computeInstrumentAwareOrderSize({
    pair: 'BTCUSD',
    mode: 'LIVE',
    availableMarginUsd: 1000,
    availableEquityUsd: 20000,
    markPrice: 90000,
    slDistanceUsd: 450,
    leverage: 10,
    maxRiskPerTradePct: 1.0,
    maxMarginUtilPct: 50,
    defaultFixedContracts: 100,
    strategyMode: 'SMC_FVG_SWEEP',
  });
  assert.equal(marginReduced.approved, true);
  assert.equal(marginReduced.effectiveContracts, 55);
  assert.equal(marginReduced.limitingFactor, 'MARGIN');
  assert.equal(marginReduced.wasSafetyClamped, true);
  assert.ok(marginReduced.clampReason && marginReduced.clampReason.includes('MARGIN'));

  // Scenario D: Tight exposure ceiling reduces quantity with EXPOSURE reason.
  const exposureClamped = computeInstrumentAwareOrderSize({
    pair: 'BTCUSD',
    mode: 'PAPER',
    availableMarginUsd: 10000,
    availableEquityUsd: 10000,
    existingExposureUsd: 3200,
    maxPortfolioExposureUsd: 5000, // $1,800 remaining / $50 = 36 cts
    markPrice: 50000,
    slDistanceUsd: 450,
    leverage: 10,
    maxRiskPerTradePct: 1.0,
    maxMarginUtilPct: 50,
    defaultFixedContracts: 100,
    strategyMode: 'SMC_FVG_SWEEP',
  });
  assert.equal(exposureClamped.approved, true);
  assert.equal(exposureClamped.effectiveContracts, 36);
  assert.equal(exposureClamped.wasSafetyClamped, true);
  assert.equal(exposureClamped.limitingFactor, 'EXPOSURE');
  assert.ok(exposureClamped.clampReason && exposureClamped.clampReason.includes('EXPOSURE'));
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PAIR_SPECS,
  SUPPORTED_PERP_PAIRS,
  computeInstrumentAwareOrderSize,
  formatInstrumentSizingAuditEntry,
  floorQuantityToStep,
  resolveStrategyDefaultFixedLots,
  hasVerifiedContractSpec,
  registerDynamicPairSpecs,
  convertQuantityToContracts,
  normalizeContractsInput,
  getPairSpec,
  validateContractSpec,
} from '../src/utils/pairSpecs';
import {
  DELTA_PERPETUAL_CONTRACT_MAP,
  mapToDeltaPerpetualContract,
} from '../src/services/deltaExchangeService';

const REFERENCE_PRICES: Record<string, number> = {
  BTCUSD: 90000,
  ETHUSD: 3000,
  SOLUSD: 150,
  XRPUSD: 2.2,
  BNBUSD: 600,
  PAXGUSD: 2700,
  DOGEUSD: 0.25,
  ADAUSD: 0.75,
  AVAXUSD: 30,
  SUIUSD: 3.0,
  LINKUSD: 18,
  TONUSD: 5.0,
  LTCUSD: 100,
  NVDAXUSD: 130,
  TSLAXUSD: 320,
  AAPLXUSD: 230,
  AMZNXUSD: 210,
  GOOGLXUSD: 185,
  METAXUSD: 600,
  COINXUSD: 250,
  MSTRBUSD: 350,
};

const STRATEGIES = [
  { id: 'EMA_9_21_MOMENTUM_5M', label: '$15 MICRO', defaultLots: 50 },
  { id: 'PA_SNIPER_25', label: '$25 PA SNIPER', defaultLots: 75 },
  { id: 'UNIFIED_MTF_PULLBACK', label: '$50 SWING', defaultLots: 100 },
  { id: 'SMC_FVG_SWEEP', label: 'SMC FVG', defaultLots: 100 },
] as const;

test('Global Audit: DELTA_PERPETUAL_CONTRACT_MAP strictly matches authoritative PAIR_SPECS multipliers & no unknown fallback routes to BTC/ETH', () => {
  for (const [key, entry] of Object.entries(DELTA_PERPETUAL_CONTRACT_MAP)) {
    const spec = PAIR_SPECS[entry.symbol];
    assert.ok(spec, `Missing PAIR_SPECS for ${entry.symbol} (${key})`);
    assert.equal(
      entry.contractValue,
      spec.contractSize,
      `Contract multiplier mismatch for ${key}: map=${entry.contractValue} vs spec=${spec.contractSize}`
    );
  }
  // Unknown symbol must NOT falsely return ETH (3136) or BTC (27) product IDs
  const unknown = mapToDeltaPerpetualContract('ZZZZZUSDT');
  assert.equal(unknown.product_id, 0);
  assert.equal(hasVerifiedContractSpec('ZZZZZUSDT'), false);
});

test('Scenario 1: All 21 supported perpetual instruments x all 4 strategies return exact defaults (50/75/100/100) when safety limits permit', () => {
  assert.equal(SUPPORTED_PERP_PAIRS.length, 21);

  for (const pair of SUPPORTED_PERP_PAIRS) {
    const spec = PAIR_SPECS[pair];
    assert.ok(spec, `Missing spec for ${pair}`);
    const markPrice = REFERENCE_PRICES[pair];
    assert.ok(markPrice > 0, `Missing ref price for ${pair}`);

    for (const strat of STRATEGIES) {
      assert.equal(resolveStrategyDefaultFixedLots(strat.id), strat.defaultLots);
      const res = computeInstrumentAwareOrderSize({
        pair,
        strategyMode: strat.id,
        mode: 'PAPER',
        availableMarginUsd: 50000,
        availableEquityUsd: 50000,
        markPrice,
        slDistanceUsd: markPrice * 0.005,
        leverage: Math.min(10, spec.maxLeverage),
        maxRiskPerTradePct: 1.0,
        maxMarginUtilPct: 50,
      });

      assert.equal(res.approved, true, `${pair} ${strat.id} should be approved`);
      assert.equal(res.effectiveContracts, strat.defaultLots, `${pair} ${strat.id} expected ${strat.defaultLots}`);
      assert.equal(res.coinQty, +(strat.defaultLots * spec.contractSize).toFixed(8));
      assert.equal(res.sizingAudit.contractMultiplier, spec.contractSize);
      assert.equal(res.sizingAudit.defaultRequestedLots, strat.defaultLots);
      assert.equal(res.sizingAudit.finalQty, strat.defaultLots);
      assert.equal(res.sizingAudit.mode, 'PAPER');
      assert.equal(res.sizingAudit.strategyId, strat.id);
      assert.equal(res.sizingAudit.symbol, pair);
      assert.equal(res.sizingAudit.metadataSource, 'STATIC_VERIFIED');
      assert.equal(res.sizingAudit.rejectionCode, null);

      const logEntry = formatInstrumentSizingAuditEntry(res.sizingAudit);
      assert.equal(logEntry.status, 'APPROVED');
      assert.equal(logEntry.symbol, pair);
      assert.equal(logEntry.mode, 'PAPER');
      assert.equal(logEntry.metadata.contractMultiplier, spec.contractSize);
    }
  }
});

test('Scenarios 2-4: Risk, margin, and exposure caps reduce quantities consistently across BTC, ETH, SOL, DOGE, PAXG, and NVDAX', () => {
  const samplePairs = ['BTCUSD', 'ETHUSD', 'SOLUSD', 'DOGEUSD', 'PAXGUSD', 'NVDAXUSD'] as const;

  for (const pair of samplePairs) {
    const px = REFERENCE_PRICES[pair];
    const spec = PAIR_SPECS[pair];

    // Scenario 2a: Mandatory safety hierarchy — risk cap ALWAYS reduces below default (100 cts)
    // even if a legacy caller passes enforceRiskCap: false (bypass attempt is ignored & audited).
    const notionalPerCt = px * spec.contractSize;
    const eqForRiskReduction = Math.max(20, +(notionalPerCt * 0.6 * 100).toFixed(2));
    const bypassAttempt = computeInstrumentAwareOrderSize({
      pair,
      strategyMode: 'SMC_FVG_SWEEP',
      mode: 'PAPER',
      availableMarginUsd: 100000,
      availableEquityUsd: eqForRiskReduction,
      markPrice: px,
      slDistanceUsd: px * 0.02,
      leverage: 10,
      maxRiskPerTradePct: 1.0,
      maxMarginUtilPct: 50,
      enforceRiskCap: false,
    });
    assert.equal(bypassAttempt.sizingAudit.riskCapBypassAttempted, true, `${pair} bypass attempt must be audited`);
    if (bypassAttempt.approved) {
      assert.ok(bypassAttempt.effectiveContracts < 100, `${pair} risk cap must NEVER be bypassed by enforceRiskCap=false`);
      assert.equal(bypassAttempt.limitingFactor, 'RISK');
      assert.equal(bypassAttempt.wasSafetyClamped, true);
      assert.ok(bypassAttempt.sizingAudit.reasonCodes?.includes('CLAMPED_BY_RISK_LIMIT'));
      assert.equal(bypassAttempt.sizingAudit.bindingConstraint, 'CLAMPED_BY_RISK_LIMIT');
    } else {
      assert.equal(bypassAttempt.rejectionCode, 'RISK_CAP');
      assert.ok(bypassAttempt.sizingAudit.reasonCodes?.includes('BLOCKED_BY_RISK_ENGINE'));
    }

    // Scenario 2b: Explicit enforceRiskCap: true enforces identical RISK cap cleanly
    const riskRes = computeInstrumentAwareOrderSize({
      pair,
      strategyMode: 'SMC_FVG_SWEEP',
      mode: 'PAPER',
      availableMarginUsd: 100000,
      availableEquityUsd: eqForRiskReduction,
      markPrice: px,
      slDistanceUsd: px * 0.02,
      leverage: 10,
      maxRiskPerTradePct: 1.0,
      maxMarginUtilPct: 50,
      enforceRiskCap: true,
    });
    assert.equal(riskRes.approved, bypassAttempt.approved);
    assert.equal(riskRes.effectiveContracts, bypassAttempt.effectiveContracts);
    if (riskRes.approved) {
      assert.ok(riskRes.effectiveContracts < 100, `${pair} risk cap should reduce below 100`);
      assert.equal(riskRes.limitingFactor, 'RISK');
      assert.ok(riskRes.clampReason?.includes('RISK'));
    } else {
      assert.equal(riskRes.rejectionCode, 'RISK_CAP');
    }

    // Scenario 3: Margin limit tighter than default
    const marginRes = computeInstrumentAwareOrderSize({
      pair,
      strategyMode: 'UNIFIED_MTF_PULLBACK',
      mode: 'LIVE',
      availableMarginUsd: (notionalPerCt * 10) / 10 / 0.5, // 50% margin cap allows ~10 cts @ 10x
      availableEquityUsd: 100000,
      markPrice: px,
      slDistanceUsd: px * 0.005,
      leverage: 10,
      maxRiskPerTradePct: 1.0,
      maxMarginUtilPct: 50,
    });
    assert.equal(marginRes.approved, true, `${pair} margin reduction`);
    assert.ok(marginRes.effectiveContracts <= 11 && marginRes.effectiveContracts >= 1);
    assert.equal(marginRes.limitingFactor, 'MARGIN');

    // Scenario 4: Exposure limit tighter than default
    const expRes = computeInstrumentAwareOrderSize({
      pair,
      strategyMode: 'PA_SNIPER_25',
      mode: 'PAPER',
      availableMarginUsd: 100000,
      availableEquityUsd: 100000,
      markPrice: px,
      slDistanceUsd: px * 0.005,
      leverage: 10,
      existingExposureUsd: notionalPerCt * 80,
      maxPortfolioExposureUsd: notionalPerCt * 100, // 20 cts remaining < 75 default
      maxRiskPerTradePct: 1.0,
      maxMarginUtilPct: 50,
    });
    assert.equal(expRes.approved, true, `${pair} exposure reduction`);
    assert.equal(expRes.effectiveContracts, 20);
    assert.equal(expRes.limitingFactor, 'EXPOSURE');
  }
});

test('Scenario 5: Exchange step-size rounding uses exact scaled flooring and records roundingAdjustment', () => {
  const step = floorQuantityToStep(17.9, 5);
  assert.equal(step.roundedQty, 15);
  assert.ok(Math.abs(step.roundingAdjustment - -2.9) < 1e-6);

  const fracStep = floorQuantityToStep(0.3, 0.1);
  assert.equal(fracStep.roundedQty, 0.3);
  assert.equal(fracStep.roundingAdjustment, 0);

  const sized = computeInstrumentAwareOrderSize({
    pair: 'ETHUSD',
    strategyMode: 'PA_SNIPER_25',
    mode: 'PAPER',
    availableMarginUsd: 50000,
    availableEquityUsd: 50000,
    markPrice: 3000,
    slDistanceUsd: 15,
    leverage: 10,
    maxRiskPerTradePct: 1.0,
    overrideSpec: { stepSize: 10, minContracts: 10, maxContracts: 1000 },
  });
  assert.equal(sized.approved, true);
  assert.equal(sized.effectiveContracts, 70); // 75 floored to step 10
  assert.equal(sized.rawQuantityBeforeRounding, 75);
  assert.equal(sized.roundingAdjustment, -5);
  assert.equal(sized.sizingAudit.roundingAdjustment, -5);
});

test('Scenarios 6-7: Rejects minimum quantity and minimum notional violations cleanly', () => {
  // Scenario 6: minContracts violation
  const minQtyFail = computeInstrumentAwareOrderSize({
    pair: 'BTCUSD',
    strategyMode: 'EMA_9_21_MOMENTUM_5M',
    mode: 'LIVE',
    availableMarginUsd: 2,
    availableEquityUsd: 2,
    markPrice: 90000,
    slDistanceUsd: 500,
    leverage: 10,
    maxRiskPerTradePct: 1.0,
  });
  assert.equal(minQtyFail.approved, false);
  assert.equal(minQtyFail.effectiveContracts, 0);
  assert.equal(minQtyFail.rejectionCode, 'RISK_CAP');
  assert.ok(minQtyFail.sizingAudit.reasonCodes?.includes('BLOCKED_BY_RISK_ENGINE'));
  assert.equal(formatInstrumentSizingAuditEntry(minQtyFail.sizingAudit).status, 'REJECTED');

  // Margin-only min-quantity rejection (high equity so risk passes, tiny margin fails)
  const marginMinFail = computeInstrumentAwareOrderSize({
    pair: 'BTCUSD',
    strategyMode: 'EMA_9_21_MOMENTUM_5M',
    mode: 'LIVE',
    availableMarginUsd: 2,
    availableEquityUsd: 10000,
    markPrice: 90000,
    slDistanceUsd: 500,
    leverage: 10,
    maxRiskPerTradePct: 1.0,
  });
  assert.equal(marginMinFail.approved, false);
  assert.equal(marginMinFail.rejectionCode, 'MARGIN_CAP');
  assert.ok(marginMinFail.sizingAudit.reasonCodes?.includes('BLOCKED_BY_MINIMUM_QUANTITY'));

  // Scenario 7: minNotional violation
  const minNotionalFail = computeInstrumentAwareOrderSize({
    pair: 'XRPUSD',
    strategyMode: 'EMA_9_21_MOMENTUM_5M',
    mode: 'PAPER',
    availableMarginUsd: 5000,
    availableEquityUsd: 5000,
    markPrice: 0.5,
    slDistanceUsd: 0.01,
    leverage: 10,
    maxRiskPerTradePct: 1.0,
    overrideSpec: { minNotionalUsd: 100 },
  });
  assert.equal(minNotionalFail.approved, false);
  assert.equal(minNotionalFail.rejectionCode, 'MIN_NOTIONAL_VIOLATION');
});

test('Scenarios 8-9: Rejects invalid/unavailable contract metadata and stale market/instrument data', () => {
  const now = 1_700_000_000_000;

  // Scenario 8a: Unknown unverified instrument when verification required
  const unverified = computeInstrumentAwareOrderSize({
    pair: 'UNKNOWNPAIRUSD',
    strategyMode: 'EMA_9_21_MOMENTUM_5M',
    mode: 'LIVE',
    availableMarginUsd: 5000,
    availableEquityUsd: 5000,
    markPrice: 100,
    slDistanceUsd: 1,
    leverage: 10,
    requireVerifiedMetadata: true,
    nowMs: now,
  });
  assert.equal(unverified.approved, false);
  assert.equal(unverified.rejectionCode, 'INVALID_CONTRACT_METADATA');

  // Scenario 8b: Corrupt contractSize=0
  const corrupt = computeInstrumentAwareOrderSize({
    pair: 'ETHUSD',
    strategyMode: 'EMA_9_21_MOMENTUM_5M',
    mode: 'PAPER',
    availableMarginUsd: 5000,
    availableEquityUsd: 5000,
    markPrice: 3000,
    slDistanceUsd: 15,
    leverage: 10,
    overrideSpec: { contractSize: 0 },
    nowMs: now,
  });
  assert.equal(corrupt.approved, false);
  assert.equal(corrupt.rejectionCode, 'INVALID_CONTRACT_METADATA');

  // Scenario 9a: Stale market data
  const staleMarket = computeInstrumentAwareOrderSize({
    pair: 'BTCUSD',
    strategyMode: 'EMA_9_21_MOMENTUM_5M',
    mode: 'LIVE',
    availableMarginUsd: 5000,
    availableEquityUsd: 5000,
    markPrice: 90000,
    slDistanceUsd: 450,
    leverage: 10,
    marketDataTimestampMs: now - 300_000,
    maxMarketDataAgeMs: 60_000,
    nowMs: now,
  });
  assert.equal(staleMarket.approved, false);
  assert.equal(staleMarket.rejectionCode, 'STALE_MARKET_DATA');

  // Scenario 9b: Stale instrument metadata
  const staleMeta = computeInstrumentAwareOrderSize({
    pair: 'ETHUSD',
    strategyMode: 'EMA_9_21_MOMENTUM_5M',
    mode: 'LIVE',
    availableMarginUsd: 5000,
    availableEquityUsd: 5000,
    markPrice: 3000,
    slDistanceUsd: 15,
    leverage: 10,
    overrideSpec: { metadataUpdatedAt: now - 7_200_000 },
    maxMetadataAgeMs: 3_600_000,
    nowMs: now,
  });
  assert.equal(staleMeta.approved, false);
  assert.equal(staleMeta.rejectionCode, 'STALE_INSTRUMENT_METADATA');
});

test('Scenarios 10-12: Leverage scaling, account balance scaling, and strict Paper vs Live isolation', () => {
  // Scenario 10: Leverage caps margin cleanly (5x vs 20x)
  const lowLev = computeInstrumentAwareOrderSize({
    pair: 'SOLUSD',
    strategyMode: 'UNIFIED_MTF_PULLBACK',
    mode: 'PAPER',
    availableMarginUsd: 100,
    availableEquityUsd: 10000,
    markPrice: 150,
    slDistanceUsd: 1.5,
    leverage: 5,
  });
  const highLev = computeInstrumentAwareOrderSize({
    pair: 'SOLUSD',
    strategyMode: 'UNIFIED_MTF_PULLBACK',
    mode: 'PAPER',
    availableMarginUsd: 100,
    availableEquityUsd: 10000,
    markPrice: 150,
    slDistanceUsd: 1.5,
    leverage: 20,
  });
  assert.ok(lowLev.effectiveContracts < highLev.effectiveContracts);
  assert.equal(highLev.effectiveContracts, 66); // ($50 * 20) / $15 = 66 cts

  // Scenario 11: Balance scaling under mandatory risk & margin hierarchy ($500 vs $25,000)
  const smallBal = computeInstrumentAwareOrderSize({
    pair: 'ETHUSD',
    strategyMode: 'SMC_FVG_SWEEP',
    mode: 'PAPER',
    availableMarginUsd: 500,
    availableEquityUsd: 500,
    markPrice: 3000,
    slDistanceUsd: 20,
    leverage: 10,
    maxRiskPerTradePct: 1.0,
  });
  const largeBal = computeInstrumentAwareOrderSize({
    pair: 'ETHUSD',
    strategyMode: 'SMC_FVG_SWEEP',
    mode: 'PAPER',
    availableMarginUsd: 25000,
    availableEquityUsd: 25000,
    markPrice: 3000,
    slDistanceUsd: 20,
    leverage: 10,
    maxRiskPerTradePct: 1.0,
  });
  assert.equal(smallBal.effectiveContracts, smallBal.riskContracts); // Risk cap ($5 budget) is tighter than margin cap (83 cts)
  assert.equal(smallBal.limitingFactor, 'RISK');
  assert.ok(smallBal.effectiveContracts < largeBal.effectiveContracts);
  assert.equal(largeBal.effectiveContracts, 100);

  // Scenario 12: Strict Paper vs Live isolation
  const paper = computeInstrumentAwareOrderSize({
    pair: 'AVAXUSD',
    strategyMode: 'PA_SNIPER_25',
    mode: 'PAPER',
    availableMarginUsd: 20000,
    availableEquityUsd: 20000,
    markPrice: 30,
    slDistanceUsd: 0.3,
    leverage: 10,
  });
  const live = computeInstrumentAwareOrderSize({
    pair: 'AVAXUSD',
    strategyMode: 'PA_SNIPER_25',
    mode: 'LIVE',
    availableMarginUsd: 15, // 50% margin cap = $7.50 @ 10x -> $75 notional / $3 per ct = 25 cts (< 75)
    availableEquityUsd: 200,
    markPrice: 30,
    slDistanceUsd: 0.3,
    leverage: 10,
  });
  assert.equal(paper.sizingAudit.mode, 'PAPER');
  assert.equal(live.sizingAudit.mode, 'LIVE');
  assert.equal(paper.effectiveContracts, 75);
  assert.equal(live.effectiveContracts, 25);
  assert.equal(live.limitingFactor, 'MARGIN');
  assert.ok(live.effectiveContracts < paper.effectiveContracts);
  assert.equal(paper.sizingAudit.contractMultiplier, 0.1);
  assert.equal(live.sizingAudit.contractMultiplier, 0.1);
});

test('Scenario 13 (Part 4): Dynamic instrument registration validates completeness, rejects PAPER_SIMULATION in LIVE, and isolates invalid instruments', () => {
  const now = Date.now();
  registerDynamicPairSpecs([
    {
      productId: 99001,
      symbol: 'DYNAOKUSD',
      underlyingAsset: 'DYNAOK',
      quoteAsset: 'USD',
      settlingAsset: 'USD',
      contractValue: 0.05,
      tickSize: 0.01,
      minContracts: 1,
      maxContracts: 20000,
      stepSize: 1,
      minNotionalUsd: 0.5,
      maxLeverage: 50,
      metadataUpdatedAt: now,
    },
    {
      // Missing contractValue, tickSize, productId, minContracts, maxContracts, stepSize, maxLeverage
      symbol: 'DYNBADUSD',
      metadataUpdatedAt: now,
    },
    {
      productId: 99003,
      symbol: 'DYNSIMUSD',
      underlyingAsset: 'DYNSIM',
      quoteAsset: 'USD',
      settlingAsset: 'USD',
      contractValue: 0.1,
      tickSize: 0.01,
      minContracts: 1,
      maxContracts: 5000,
      stepSize: 1,
      maxLeverage: 20,
      metadataSource: 'PAPER_SIMULATION',
      metadataUpdatedAt: now,
    },
  ]);

  const goodSpec = getPairSpec('DYNAOKUSD');
  assert.equal(goodSpec.metadataSource, 'DELTA_LIVE_CATALOG');
  assert.equal(goodSpec.metadataComplete, true);
  assert.equal(goodSpec.contractSize, 0.05);
  assert.equal(hasVerifiedContractSpec('DYNAOKUSD', { mode: 'LIVE', requireProductId: true }), true);

  const badSpec = getPairSpec('DYNBADUSD');
  assert.equal(badSpec.metadataSource, 'UNKNOWN_UNVERIFIED');
  assert.equal(badSpec.metadataComplete, false);
  assert.equal(badSpec.contractSize, 0); // Must NEVER silently assume 1
  assert.equal(hasVerifiedContractSpec('DYNBADUSD', { mode: 'LIVE' }), false);

  // Valid dynamic instrument still succeeds in LIVE while bad instrument fails closed
  const goodRes = computeInstrumentAwareOrderSize({
    pair: 'DYNAOKUSD',
    strategyMode: 'EMA_9_21_MOMENTUM_5M',
    mode: 'LIVE',
    availableMarginUsd: 10000,
    availableEquityUsd: 10000,
    markPrice: 100,
    slDistanceUsd: 1,
    leverage: 10,
    requireVerifiedMetadata: true,
    requireProductId: true,
    nowMs: now,
  });
  assert.equal(goodRes.approved, true);
  assert.equal(goodRes.effectiveContracts, 50);

  const badRes = computeInstrumentAwareOrderSize({
    pair: 'DYNBADUSD',
    strategyMode: 'EMA_9_21_MOMENTUM_5M',
    mode: 'LIVE',
    availableMarginUsd: 10000,
    availableEquityUsd: 10000,
    markPrice: 100,
    slDistanceUsd: 1,
    leverage: 10,
    requireVerifiedMetadata: true,
    nowMs: now,
  });
  assert.equal(badRes.approved, false);
  assert.ok(badRes.sizingAudit.reasonCodes?.includes('BLOCKED_BY_INVALID_CONTRACT_SPEC'));

  // PAPER_SIMULATION metadata allowed in PAPER, strictly blocked in LIVE
  const simCheckLive = validateContractSpec(getPairSpec('DYNSIMUSD'), { mode: 'LIVE', requireVerifiedMetadata: true, nowMs: now });
  assert.equal(simCheckLive.valid, false);
  assert.equal(simCheckLive.reasonCode, 'BLOCKED_BY_INVALID_CONTRACT_SPEC');

  const simCheckPaper = validateContractSpec(getPairSpec('DYNSIMUSD'), { mode: 'PAPER', requireVerifiedMetadata: false, nowMs: now });
  assert.equal(simCheckPaper.valid, true);

  // Clean up test dynamic specs so SUPPORTED_PERP_PAIRS stays untouched for any subsequent checks
  for (const sym of ['DYNAOKUSD', 'DYNBADUSD', 'DYNSIMUSD']) {
    delete PAIR_SPECS[sym];
    const idx = SUPPORTED_PERP_PAIRS.indexOf(sym);
    if (idx !== -1) SUPPORTED_PERP_PAIRS.splice(idx, 1);
  }
});

test('Scenario 14 (Part 5): Explicit quantity-unit conversion rejects ambiguous fractional inputs and never rounds upward', () => {
  // Ambiguous fractional input without explicit unit MUST be rejected
  const ambig = convertQuantityToContracts({ quantity: 0.034, symbol: 'BTCUSD' });
  assert.equal(ambig.ok, false);
  assert.equal(ambig.reasonCode, 'BLOCKED_BY_AMBIGUOUS_QUANTITY_UNIT');

  // Explicit BASE_COIN converts with exact contractSize (0.001 BTC/ct) and floors (never rounds 34.9 up to 35)
  const coinFloor = convertQuantityToContracts({ quantity: 0.0349, unit: 'BASE_COIN', symbol: 'BTCUSD' });
  assert.equal(coinFloor.ok, true);
  assert.equal(coinFloor.contracts, 34);
  assert.equal(coinFloor.originalQuantity, 0.0349);
  assert.equal(coinFloor.inputUnit, 'BASE_COIN');
  assert.ok(coinFloor.roundingAdjustment < 0);

  // Explicit BASE_COIN below minimum contract rejects cleanly (never rounds 0.9 up to 1)
  const belowMin = convertQuantityToContracts({ quantity: 0.0009, unit: 'BASE_COIN', symbol: 'BTCUSD' });
  assert.equal(belowMin.ok, false);
  assert.equal(belowMin.reasonCode, 'BLOCKED_BY_MINIMUM_QUANTITY');

  // Explicit NOTIONAL_USD converts via markPrice * contractSize and floors
  const notional = convertQuantityToContracts({
    quantity: 4599,
    unit: 'NOTIONAL_USD',
    symbol: 'BTCUSD',
    markPrice: 90000, // $90 per ct -> 4599 / 90 = 51.1 -> 51 cts
  });
  assert.equal(notional.ok, true);
  assert.equal(notional.contracts, 51);

  // normalizeContractsInput no longer converts 0.01 < 1 into 10 cts without explicit unit
  const safeNorm = normalizeContractsInput(0.01, 'BTCUSD', 7);
  assert.equal(safeNorm, 7);
  const explicitCoinNorm = normalizeContractsInput(0.01, 'BTCUSD', 7, 'BASE_COIN');
  assert.equal(explicitCoinNorm, 10);
});

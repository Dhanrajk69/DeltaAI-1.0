import assert from 'assert';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  SINGLE_LEG_DEFAULT_RISK_PCT,
  SINGLE_LEG_MAX_RISK_PCT,
  SINGLE_LEG_MIN_RISK_PCT,
  calculateSingleLegRiskSizing,
  clampSingleLegRiskPercent,
  isSingleLegOptionStrategy,
  validateSingleLegOptionOrder,
} from '../src/utils/optionsSingleLeg';
import {
  formatExpiryDdMmYy,
  selectLiveSingleLegOptionFromChain,
  type LiveOptionChainTicker,
} from '../src/utils/optionsExpiryUtils';
import { computeOptionsPayoffMetrics } from '../src/utils/optionsStrategyPayoffEngine';
import {
  hasOpenOptionForSymbol,
  hasOpenPerpetualForSymbol,
} from '../src/utils/unifiedConfluence';
import {
  findActiveOptionsLock,
  releaseOptionsLockAtomic,
  tryAcquireOptionsLockAtomic,
} from '../src/server/engineStateStore';
import {
  MODE_STORAGE_KEYS,
  PAPER_PARTITIONED_KEYS,
} from '../src/utils/modeStorage';

function runTests() {
  console.log('--- Running Options Lab Single-Leg Long Call / Long Put Tests ---');

  // 1. Strategy identification & strict 1%-2% risk clamp (default 1%)
  assert.strictEqual(isSingleLegOptionStrategy('Long Call'), true);
  assert.strictEqual(isSingleLegOptionStrategy('Long Put'), true);
  assert.strictEqual(isSingleLegOptionStrategy('Iron Condor'), false);
  assert.strictEqual(clampSingleLegRiskPercent(undefined), SINGLE_LEG_DEFAULT_RISK_PCT);
  assert.strictEqual(clampSingleLegRiskPercent(null), SINGLE_LEG_DEFAULT_RISK_PCT);
  assert.strictEqual(clampSingleLegRiskPercent(0.25), SINGLE_LEG_MIN_RISK_PCT);
  assert.strictEqual(clampSingleLegRiskPercent(5), SINGLE_LEG_MAX_RISK_PCT);
  assert.strictEqual(clampSingleLegRiskPercent(1.5), 1.5);
  console.log('✓ 1. Strategy identification & strict 1%-2% risk clamp verified');

  // 2. Exact automatic 1%-2% risk-based lot sizing & max defined loss = premium paid
  // Balance = $1000, riskPercent = 1% -> maxRisk = $10.00
  // BTC Entry Premium = $1200, contractMultiplier = 0.001 -> riskPerContract = $1.20
  // lots = Math.floor(10 / 1.2) = 8; maxDefinedLossUsd = 8 * 1.20 = $9.60
  const btcSizing = calculateSingleLegRiskSizing({
    accountBalanceUsd: 1000,
    riskPercent: 1,
    entryPremium: 1200,
    contractMultiplier: 0.001,
  });
  assert.strictEqual(btcSizing.canExecute, true);
  assert.strictEqual(btcSizing.lots, 8);
  assert.strictEqual(btcSizing.maxRiskUsd, 10);
  assert.strictEqual(btcSizing.riskPerContractUsd, 1.2);
  assert.strictEqual(btcSizing.maxDefinedLossUsd, 9.6);
  assert.strictEqual(btcSizing.recommendedPremiumRoiTargetPct, 200);
  // Minimum 1:2 R:R checks:
  // Suggested 50% stop ref -> stopPrem $600, 1:2 target prem $2400 (+$9.60 * 0.5 * 2 = +$9.60)
  // Full defined-risk 2R (+200% Prem) -> target prem $3600 (+$19.20 profit on $9.60 max loss)
  assert.strictEqual(btcSizing.suggestedStopPremium, 600);
  assert.strictEqual(btcSizing.suggestedTwoRTargetPremium, 2400);
  assert.strictEqual(btcSizing.suggestedTwoRTargetProfitUsd, 9.6);
  assert.strictEqual(btcSizing.fullDefinedTwoRTargetPremium, 3600);
  assert.strictEqual(btcSizing.fullDefinedTwoRProfitUsd, 19.2);

  // ETH Option Multiplier (0.01) sizing check:
  // Balance = $2000, riskPercent = 2% -> maxRisk = $40.00
  // ETH Entry Premium = $650, contractMultiplier = 0.01 -> riskPerContract = $6.50
  // lots = Math.floor(40 / 6.5) = 6; maxDefinedLossUsd = $39.00
  const ethSizing = calculateSingleLegRiskSizing({
    accountBalanceUsd: 2000,
    riskPercent: 2,
    entryPremium: 650,
    contractMultiplier: 0.01,
  });
  assert.strictEqual(ethSizing.canExecute, true);
  assert.strictEqual(ethSizing.lots, 6);
  assert.strictEqual(ethSizing.maxDefinedLossUsd, 39);
  console.log('✓ 2. Exact BTC (0.001) & ETH (0.01) 1%-2% risk lot sizing & 2R metrics verified');

  // 3. Strict Zero-Clamp Blocking when lots < 1 or 1 lot > 2% equity
  // Balance = $500, 2% cap = $10. Entry prem = $12000 * 0.001 = $12/lot (> $10 = 2%)
  const tooExpensiveForTwoPct = validateSingleLegOptionOrder({
    strategyName: 'Long Call',
    optionType: 'CALL',
    side: 'BUY',
    accountBalanceUsd: 500,
    riskPercent: 2,
    entryPremium: 12000,
    contractMultiplier: 0.001,
  });
  assert.strictEqual(tooExpensiveForTwoPct.valid, false);
  assert.strictEqual(tooExpensiveForTwoPct.code, 'RISK_EXCEEDS_2PCT_CAP');
  assert.strictEqual(tooExpensiveForTwoPct.error, 'Risk exceeds 2% cap for 1 lot');
  assert.strictEqual(tooExpensiveForTwoPct.sizing?.lots, 0);

  // Balance = $500, 1% cap = $5, 2% cap = $10. Entry prem = $7500 * 0.001 = $7.50/lot (fits in 2%, exceeds 1%)
  const tooExpensiveForOnePct = validateSingleLegOptionOrder({
    strategyName: 'Long Put',
    optionType: 'PUT',
    side: 'BUY',
    accountBalanceUsd: 500,
    riskPercent: 1,
    entryPremium: 7500,
    contractMultiplier: 0.001,
  });
  assert.strictEqual(tooExpensiveForOnePct.valid, false);
  assert.strictEqual(tooExpensiveForOnePct.code, 'RISK_SIZING_BLOCKED');
  assert.strictEqual(tooExpensiveForOnePct.sizing?.lots, 0);
  // Increasing risk cap to 2% unlocks exact 1 lot ($7.50 <= $10)
  const unlockedAtTwoPct = validateSingleLegOptionOrder({
    strategyName: 'Long Put',
    optionType: 'PUT',
    side: 'BUY',
    accountBalanceUsd: 500,
    riskPercent: 2,
    entryPremium: 7500,
    contractMultiplier: 0.001,
  });
  assert.strictEqual(unlockedAtTwoPct.valid, true);
  assert.strictEqual(unlockedAtTwoPct.sizing?.lots, 1);
  console.log('✓ 3. Strict block on lots < 1 & Risk exceeds 2% cap for 1 lot verified');

  // 4. Naked Short Call & Naked Short Put strictly prohibited
  const nakedCallAttempt = validateSingleLegOptionOrder({
    strategyName: 'Long Call',
    optionType: 'CALL',
    side: 'SELL',
    accountBalanceUsd: 5000,
    riskPercent: 1,
    entryPremium: 1000,
    contractMultiplier: 0.001,
  });
  assert.strictEqual(nakedCallAttempt.valid, false);
  assert.strictEqual(nakedCallAttempt.code, 'NAKED_SHORT_OPTION_PROHIBITED');

  const nakedPutAttempt = validateSingleLegOptionOrder({
    strategyName: 'Long Put',
    optionType: 'PUT',
    side: 'SHORT',
    accountBalanceUsd: 5000,
    riskPercent: 1,
    entryPremium: 1000,
    contractMultiplier: 0.001,
  });
  assert.strictEqual(nakedPutAttempt.valid, false);
  assert.strictEqual(nakedPutAttempt.code, 'NAKED_SHORT_OPTION_PROHIBITED');
  console.log('✓ 4. Naked short call / naked short put rejection verified');

  // 5. Live Delta Exchange India option chain selection (exact contractValue, <=1.5% spread, Long Call / Long Put)
  const nowMs = Date.UTC(2026, 11, 24, 0, 0, 0);
  const targetDdMmYy = formatExpiryDdMmYy(Date.UTC(2026, 11, 26, 12, 0, 0));
  const mockChain: LiveOptionChainTicker[] = [
    {
      symbol: `C-BTC-92000-${targetDdMmYy}`,
      productId: 101,
      contractType: 'call_options',
      underlying: 'BTC',
      strikePrice: 92000,
      expiryDdMmYy: targetDdMmYy,
      markPrice: 1400,
      spotPrice: 91800,
      bestBid: 1395,
      bestAsk: 1405,
      openInterest: 1200,
      delta: 0.49,
      gamma: 0.0001,
      theta: -25,
      vega: 12,
      contractValue: 0.001,
    },
    {
      symbol: `P-BTC-92000-${targetDdMmYy}`,
      productId: 102,
      contractType: 'put_options',
      underlying: 'BTC',
      strikePrice: 92000,
      expiryDdMmYy: targetDdMmYy,
      markPrice: 1350,
      spotPrice: 91800,
      bestBid: 1345,
      bestAsk: 1355,
      openInterest: 1100,
      delta: -0.51,
      gamma: 0.0001,
      theta: -24,
      vega: 12,
      contractValue: 0.001,
    },
  ];
  const liveCallSetup = selectLiveSingleLegOptionFromChain({
    tickers: mockChain,
    underlying: 'BTC',
    strategyName: 'Long Call',
    preferredExpiryDdMmYy: targetDdMmYy,
    accountBalanceUsd: 1000,
    riskPercent: 1,
    fallbackSpotPrice: 91800,
    maxBidAskSpreadPct: 1.5,
    nowMs,
  });
  assert.ok(liveCallSetup, 'Should select liquid BTC Long Call');
  assert.strictEqual(liveCallSetup.leg.symbol, `C-BTC-92000-${targetDdMmYy}`);
  assert.strictEqual(liveCallSetup.leg.action, 'BUY');
  assert.strictEqual(liveCallSetup.contractMultiplier, 0.001);
  // $10 budget / ($1400 * 0.001 = $1.40) -> Math.floor(10 / 1.4) = 7 lots -> max loss = $9.80
  assert.strictEqual(liveCallSetup.lots, 7);
  assert.strictEqual(liveCallSetup.maxDefinedLossUsd, 9.8);
  assert.strictEqual(liveCallSetup.canExecute, true);

  const livePutSetup = selectLiveSingleLegOptionFromChain({
    tickers: mockChain,
    underlying: 'BTC',
    strategyName: 'Long Put',
    preferredExpiryDdMmYy: targetDdMmYy,
    accountBalanceUsd: 1000,
    riskPercent: 2,
    fallbackSpotPrice: 91800,
    maxBidAskSpreadPct: 1.5,
    nowMs,
  });
  assert.ok(livePutSetup, 'Should select liquid BTC Long Put');
  assert.strictEqual(livePutSetup.leg.symbol, `P-BTC-92000-${targetDdMmYy}`);
  assert.strictEqual(livePutSetup.leg.action, 'BUY');
  // $20 budget / ($1350 * 0.001 = $1.35) -> Math.floor(20 / 1.35) = 14 lots -> max loss = $18.90
  assert.strictEqual(livePutSetup.lots, 14);
  assert.strictEqual(livePutSetup.maxDefinedLossUsd, 18.9);
  console.log('✓ 5. Live chain single-leg selection & exact multiplier sizing verified');

  // 6. Payoff engine supports Long Call with PREMIUM_ROI_PCT = 200 (2R) without unbounded block
  const payoff = computeOptionsPayoffMetrics({
    legs: [
      {
        symbol: `C-BTC-92000-${targetDdMmYy}`,
        type: 'CALL',
        action: 'BUY',
        strike: 92000,
        contracts: 7,
        contractValue: 0.001,
        entryPremium: 1400,
        markPremium: 1400,
      },
    ],
    currentSpot: 91800,
    targetPct: 200,
    targetBasis: 'PREMIUM_ROI_PCT',
    alternativeTargetValue: 200,
  });
  assert.strictEqual(payoff.activationBlocked, false);
  assert.ok(
    typeof payoff.maxDefinedLossUsd === 'number' &&
      payoff.maxDefinedLossUsd >= 9.8 &&
      payoff.maxDefinedLossUsd < 10.0,
    `Expected fee-inclusive maxDefinedLossUsd near $9.80, got ${payoff.maxDefinedLossUsd}`
  );
  assert.ok(
    typeof payoff.configuredTargetUsd === 'number' &&
      payoff.configuredTargetUsd >= 19.5 &&
      payoff.configuredTargetUsd <= 20.0,
    `Expected +200% Premium ROI (2R) target near $19.60, got ${payoff.configuredTargetUsd}`
  );
  console.log('✓ 6. Payoff engine PREMIUM_ROI_PCT=200 (1:2 R:R) on Long Call verified');

  // 7. Per-Symbol / Per-Contract Sequential Lock & Strict Paper/Live Isolation
  const openMixedPositions = [
    { symbol: 'BTCUSDT', type: 'perpetual', contracts: 10, mode: 'PAPER' },
    {
      symbol: `P-BTC-92000-${targetDdMmYy}`,
      contract_type: 'put_options',
      contracts: 5,
      mode: 'PAPER',
      legs: [{ symbol: `P-BTC-92000-${targetDdMmYy}`, contracts: 5 }],
    },
  ];
  // Open BTCUSDT perp + P-BTC put must NOT block C-BTC call
  assert.strictEqual(
    hasOpenOptionForSymbol(openMixedPositions, `C-BTC-92000-${targetDdMmYy}`, 'PAPER', 'PAPER', [
      `C-BTC-92000-${targetDdMmYy}`,
    ]),
    false
  );
  // Open P-BTC put DOES block duplicate P-BTC put in PAPER, NOT in LIVE
  assert.strictEqual(
    hasOpenOptionForSymbol(openMixedPositions, `P-BTC-92000-${targetDdMmYy}`, 'PAPER', 'PAPER', [
      `P-BTC-92000-${targetDdMmYy}`,
    ]),
    true
  );
  assert.strictEqual(
    hasOpenOptionForSymbol(openMixedPositions, `P-BTC-92000-${targetDdMmYy}`, 'LIVE', 'LIVE', [
      `P-BTC-92000-${targetDdMmYy}`,
    ]),
    false
  );
  // Open P-BTC put must NOT block BTCUSDT perpetual either
  assert.strictEqual(hasOpenPerpetualForSymbol(openMixedPositions, 'BTCUSDT', 'PAPER'), true);
  assert.strictEqual(hasOpenPerpetualForSymbol(openMixedPositions, 'ETHUSDT', 'PAPER'), false);

  // Server atomic lock isolation test across contracts & Paper/Live
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'delta-single-leg-lock-'));
  try {
    const putLegSym = `P-BTC-92000-${targetDdMmYy}`;
    const callLegSym = `C-BTC-92000-${targetDdMmYy}`;
    const putAcq = tryAcquireOptionsLockAtomic(tmpDir, {
      activeStrategyName: 'Long Put',
      strategyGroupId: 'grp-put-paper',
      mode: 'PAPER',
      underlying: 'BTC',
      legs: [{ legId: 'l-put', symbol: putLegSym, side: 'buy', orderedQty: 5, filledQty: 5, status: 'FILLED' }],
    });
    assert.strictEqual(putAcq.acquired, true);

    // Duplicate same contract in PAPER -> blocked
    const dupPutAcq = tryAcquireOptionsLockAtomic(tmpDir, {
      activeStrategyName: 'Long Put',
      strategyGroupId: 'grp-put-paper-2',
      mode: 'PAPER',
      underlying: 'BTC',
      legs: [{ legId: 'l-put-2', symbol: putLegSym, side: 'buy', orderedQty: 5, filledQty: 5, status: 'FILLED' }],
    });
    assert.strictEqual(dupPutAcq.acquired, false);

    // Distinct contract C-BTC in PAPER -> allowed independently!
    const callPaperAcq = tryAcquireOptionsLockAtomic(tmpDir, {
      activeStrategyName: 'Long Call',
      strategyGroupId: 'grp-call-paper',
      mode: 'PAPER',
      underlying: 'BTC',
      legs: [{ legId: 'l-call', symbol: callLegSym, side: 'buy', orderedQty: 7, filledQty: 7, status: 'FILLED' }],
    });
    assert.strictEqual(callPaperAcq.acquired, true);

    // Same Put contract in LIVE -> allowed independently (_paper never blocks _live)!
    const putLiveAcq = tryAcquireOptionsLockAtomic(tmpDir, {
      activeStrategyName: 'Long Put',
      strategyGroupId: 'grp-put-live',
      mode: 'LIVE',
      underlying: 'BTC',
      legs: [{ legId: 'l-put-live', symbol: putLegSym, side: 'buy', orderedQty: 5, filledQty: 5, status: 'FILLED' }],
    });
    assert.strictEqual(putLiveAcq.acquired, true);

    // Verify releasing Paper Put leaves Paper Call & Live Put intact
    releaseOptionsLockAtomic(tmpDir, 'CLOSED', Date.now(), {
      mode: 'PAPER',
      underlying: putLegSym,
      strategyGroupId: 'grp-put-paper',
    });
    assert.strictEqual(findActiveOptionsLock(tmpDir, 'PAPER', putLegSym, [putLegSym]), null);
    assert.ok(findActiveOptionsLock(tmpDir, 'PAPER', callLegSym, [callLegSym]));
    assert.ok(findActiveOptionsLock(tmpDir, 'LIVE', putLegSym, [putLegSym]));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // Verify strict _paper / _live risk storage key separation
  assert.strictEqual(MODE_STORAGE_KEYS.optionsSingleLegRiskPct('PAPER'), 'optionsSingleLegRiskPct_paper');
  assert.strictEqual(MODE_STORAGE_KEYS.optionsSingleLegRiskPct('LIVE'), 'optionsSingleLegRiskPct_live');
  assert.strictEqual(
    PAPER_PARTITIONED_KEYS.includes(MODE_STORAGE_KEYS.optionsSingleLegRiskPct('PAPER')),
    true
  );
  assert.strictEqual(
    PAPER_PARTITIONED_KEYS.includes(MODE_STORAGE_KEYS.optionsSingleLegRiskPct('LIVE')),
    false
  );

  console.log('✓ 7. Per-contract sequential lock & strict Paper/Live isolation verified');
  console.log('ALL SINGLE-LEG OPTIONS LAB TESTS PASSED.');
}

runTests();

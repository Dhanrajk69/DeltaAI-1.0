import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  extractPairBaseSymbol,
  mapPairToOptionsUnderlying,
  resolveSupportedOptionsUnderlying,
} from '../src/utils/optionsExpiryUtils.ts';
import { computeOptionsPayoffMetrics } from '../src/utils/optionsStrategyPayoffEngine.ts';
import {
  buildOptionsProfitLadder,
  resolveAuthoritativeOptionBasketNetPnlUsd,
} from '../src/utils/optionsProfitLadder.ts';
import type { OptionStrategyPosition } from '../src/types.ts';

test('extractPairBaseSymbol extracts base coin accurately across perpetual quote suffixes', () => {
  assert.equal(extractPairBaseSymbol('BTCUSDT'), 'BTC');
  assert.equal(extractPairBaseSymbol('BTCUSD'), 'BTC');
  assert.equal(extractPairBaseSymbol('ETHUSDT'), 'ETH');
  assert.equal(extractPairBaseSymbol('ETHUSDC'), 'ETH');
  assert.equal(extractPairBaseSymbol('SOLUSDT'), 'SOL');
  assert.equal(extractPairBaseSymbol('AVAXUSD'), 'AVAX');
  assert.equal(extractPairBaseSymbol('XRP-USD'), 'XRP');
  assert.equal(extractPairBaseSymbol('dogeusdt'), 'DOGE');
});

test('resolveSupportedOptionsUnderlying strictly supports BTC/ETH and returns null for altcoins', () => {
  assert.equal(resolveSupportedOptionsUnderlying('BTC'), 'BTC');
  assert.equal(resolveSupportedOptionsUnderlying('BTCUSD'), 'BTC');
  assert.equal(resolveSupportedOptionsUnderlying('BTCUSDT'), 'BTC');
  assert.equal(resolveSupportedOptionsUnderlying('ETH'), 'ETH');
  assert.equal(resolveSupportedOptionsUnderlying('ETHUSD'), 'ETH');
  assert.equal(resolveSupportedOptionsUnderlying('ETHUSDT'), 'ETH');

  for (const unsupported of ['SOL', 'SOLUSDT', 'AVAX', 'AVAXUSDT', 'XRPUSD', 'DOGEUSDT', 'PAXGUSD']) {
    assert.equal(
      resolveSupportedOptionsUnderlying(unsupported),
      null,
      `Expected ${unsupported} to return null instead of falling back to BTC`
    );
  }

  // Backend Auto-Regime helper remains preserved
  assert.equal(mapPairToOptionsUnderlying('SOLUSDT'), 'BTC');
  assert.equal(mapPairToOptionsUnderlying('ETHUSDT'), 'ETH');
});

test('Active Paper MTM helper matches buildOptionsProfitLadder liveProfitUsd penny-for-penny incl. fees', () => {
  // Paper Iron Condor where mark === entry (gross $0.00), entry+exit fees sum to ~$0.42
  const paperPos: OptionStrategyPosition = {
    id: 'opt-paper-test-ic',
    strategyName: 'Iron Condor',
    category: 'INCOME',
    symbol: 'BTCUSDT',
    underlyingPrice: 90000,
    entryUnderlyingPrice: 90000,
    marketOutlook: 'Neutral',
    volatilityOutlook: 'Decreasing',
    confidence: 92,
    signalStrength: 'Strong',
    lotSize: 10,
    leverage: 10,
    marginMode: 'CROSS',
    maxProfitTargetPercent: 50,
    currentProfitPercent: 0,
    netPremiumCollectedOrPaid: 12,
    unrealisedPnlUsd: 0, // stale/gross MTM before fees
    realisedPnlUsd: 0,
    maxRiskUsd: 38,
    maxProfitUsd: 12,
    usedMarginUsd: 40,
    mode: 'PAPER',
    legs: [
      {
        id: 'l1',
        symbol: 'P-BTC-88000-281226',
        type: 'PUT',
        action: 'BUY',
        strike: 88000,
        expiry: '28 Dec 26',
        dte: 2,
        contracts: 10,
        contractValue: 0.001,
        entryPremium: 400,
        markPremium: 400,
        premiumEntry: 400,
        premiumCurrent: 400,
        feesUsd: 0.0525,
        iv: 50,
        delta: -0.15,
        gamma: 0,
        theta: 0,
        vega: 0,
        pnlUsd: 0,
        unrealisedPnlUsd: 0,
        pnlSource: 'THEORETICAL',
      },
      {
        id: 'l2',
        symbol: 'P-BTC-89000-281226',
        type: 'PUT',
        action: 'SELL',
        strike: 89000,
        expiry: '28 Dec 26',
        dte: 2,
        contracts: 10,
        contractValue: 0.001,
        entryPremium: 1000,
        markPremium: 1000,
        premiumEntry: 1000,
        premiumCurrent: 1000,
        feesUsd: 0.0525,
        iv: 50,
        delta: -0.35,
        gamma: 0,
        theta: 0,
        vega: 0,
        pnlUsd: 0,
        unrealisedPnlUsd: 0,
        pnlSource: 'THEORETICAL',
      },
      {
        id: 'l3',
        symbol: 'C-BTC-91000-281226',
        type: 'CALL',
        action: 'SELL',
        strike: 91000,
        expiry: '28 Dec 26',
        dte: 2,
        contracts: 10,
        contractValue: 0.001,
        entryPremium: 1000,
        markPremium: 1000,
        premiumEntry: 1000,
        premiumCurrent: 1000,
        feesUsd: 0.0525,
        iv: 50,
        delta: 0.35,
        gamma: 0,
        theta: 0,
        vega: 0,
        pnlUsd: 0,
        unrealisedPnlUsd: 0,
        pnlSource: 'THEORETICAL',
      },
      {
        id: 'l4',
        symbol: 'C-BTC-92000-281226',
        type: 'CALL',
        action: 'BUY',
        strike: 92000,
        expiry: '28 Dec 26',
        dte: 2,
        contracts: 10,
        contractValue: 0.001,
        entryPremium: 400,
        markPremium: 400,
        premiumEntry: 400,
        premiumCurrent: 400,
        feesUsd: 0.0525,
        iv: 50,
        delta: 0.15,
        gamma: 0,
        theta: 0,
        vega: 0,
        pnlUsd: 0,
        unrealisedPnlUsd: 0,
        pnlSource: 'THEORETICAL',
      },
    ],
    greeks: {
      netDelta: 0,
      netGamma: 0,
      netTheta: 0.5,
      netVega: -0.2,
      averageIv: 50,
      thetaStatus: 'Positive',
      vegaStatus: 'Healthy',
    },
    riskStatus: 'Normal',
    marginStatus: 'Safe',
    rollingRequired: false,
    expiryStatus: 'Healthy',
    openedAt: Date.now(),
    status: 'ACTIVE',
    aiVerdict: 'Test Paper IC',
  };

  const payoff = computeOptionsPayoffMetrics({
    legs: paperPos.legs.map((l) => ({
      id: l.id,
      symbol: l.symbol,
      type: l.type,
      action: l.action,
      strike: l.strike,
      contracts: l.contracts,
      contractValue: l.contractValue,
      entryPremium: l.entryPremium!,
      markPremium: l.markPremium!,
      feePaidUsd: l.feesUsd,
      pnlSource: l.pnlSource,
    })),
    currentSpot: 90000,
    targetPct: 50,
  });

  const activeMtmCardUsd = resolveAuthoritativeOptionBasketNetPnlUsd(paperPos, payoff, true);
  const ladder = buildOptionsProfitLadder(paperPos, 90000, 85, true, payoff);

  // Gross is $0.00, fees > 0 -> must be negative and identical between card and tracker
  assert.ok(activeMtmCardUsd < 0, `Expected fee-inclusive net MTM < 0, got ${activeMtmCardUsd}`);
  assert.equal(activeMtmCardUsd, ladder.liveProfitUsd);
  assert.equal(activeMtmCardUsd, +payoff.estimatedNetPnlUsd.toFixed(2));

  // Even if tick loop writes a non-zero GROSS unrealized PnL (before fees), both stay identical & fee-inclusive
  const tickedPaperPos = { ...paperPos, unrealisedPnlUsd: 1.5 };
  const tickedCardUsd = resolveAuthoritativeOptionBasketNetPnlUsd(tickedPaperPos, payoff, true);
  const tickedLadder = buildOptionsProfitLadder(tickedPaperPos, 90000, 85, true, payoff);
  assert.equal(tickedCardUsd, tickedLadder.liveProfitUsd);
  assert.equal(tickedCardUsd, +payoff.estimatedNetPnlUsd.toFixed(2));

  // Inactive basket strictly $0.00
  assert.equal(resolveAuthoritativeOptionBasketNetPnlUsd(paperPos, payoff, false), 0);
  assert.equal(buildOptionsProfitLadder(paperPos, 90000, 85, false, payoff).liveProfitUsd, 0);

  // LIVE exchange-confirmed position preserves authoritative exchange unrealized PnL
  const livePos: OptionStrategyPosition = {
    ...paperPos,
    mode: 'LIVE',
    unrealisedPnlUsd: 3.45,
    legs: paperPos.legs.map((l) => ({ ...l, pnlSource: 'EXCHANGE_LIVE' })),
  };
  assert.equal(resolveAuthoritativeOptionBasketNetPnlUsd(livePos, payoff, true), 3.45);
  assert.equal(buildOptionsProfitLadder(livePos, 90000, 85, true, payoff).liveProfitUsd, 3.45);
});

test('OptionsStrategyEngine and OptionsLivePriceTracker wire unsupported state and open-basket label', () => {
  const engineSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/OptionsStrategyEngine.tsx'),
    'utf8'
  );
  const trackerSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/OptionsLivePriceTracker.tsx'),
    'utf8'
  );

  assert.equal(
    engineSrc.includes('mapPairToOptionsUnderlying'),
    false,
    'OptionsStrategyEngine must not silently fall back to BTC via mapPairToOptionsUnderlying'
  );
  assert.ok(engineSrc.includes('resolveSupportedOptionsUnderlying'));
  assert.ok(engineSrc.includes('Options unavailable for {selectedBaseSymbol} — switch to BTC/ETH'));
  assert.ok(engineSrc.includes('resolveAuthoritativeOptionBasketNetPnlUsd'));
  assert.ok(engineSrc.includes('Open (not in Trade History until closed)'));
  assert.ok(trackerSrc.includes('Open (not in Trade History until closed)'));
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_MICRO_SQS_CONFIG,
  classifyMicroSqsTier,
  evaluateMicroSqs,
  type Micro15MSetupAnalysis,
  type Micro1HStructureAnalysis,
  type Micro4HMtfAnalysis,
  type Micro5MEntryConfirmationAnalysis,
} from '../src/micro';

function buildPerfectBullishInputs(): {
  mtf4h: Micro4HMtfAnalysis;
  structure1h: Micro1HStructureAnalysis;
  setup15m: Micro15MSetupAnalysis;
  entry5m: Micro5MEntryConfirmationAnalysis;
} {
  const nowSec = 1_735_000_000;
  return {
    mtf4h: {
      timeframe: '4H',
      bias: 'BULLISH',
      ema9: 91200,
      ema21: 90400,
      adx14: 28,
      plusDi14: 31,
      minusDi14: 14,
      trendStrength: 'STRONG',
      directionalConsistent: true,
      structureBias: 'BULLISH',
      swingSequence: ['HH', 'HL', 'HH', 'HL'],
      nearestSupport: 90100,
      nearestResistance: 93500,
      lastClosedTimeSec: nowSec,
      candleCount: 32,
      dataValid: true,
      isStale: false,
      isMissing: false,
      evidence: ['4H BULLISH HH/HL + EMA9>EMA21'],
      fromCache: false,
    },
    structure1h: {
      timeframe: '1H',
      structure: 'BULLISH_STRUCTURE',
      lastStructureEvent: 'BOS_BULL',
      hasBosBull: true,
      hasBosBear: false,
      hasChochBull: false,
      hasChochBear: false,
      hhHlCount: 4,
      lhLlCount: 0,
      liquiditySweepSide: 'BULLISH_SSL_SWEEP',
      ema9: 91100,
      ema21: 90700,
      emaAligned: 'BULLISH',
      exhaustionDetected: false,
      continuationIntact: true,
      nearestSupport: 90600,
      nearestResistance: 93200,
      lastClosedTimeSec: nowSec,
      candleCount: 40,
      dataValid: true,
      isStale: false,
      isMissing: false,
      evidence: ['1H BOS_BULL + SSL Sweep'],
      fromCache: false,
    },
    setup15m: {
      timeframe: '15M',
      setup: 'BULLISH_PULLBACK',
      setupDirection: 'LONG',
      setupId: '15M_PULLBACK_91000',
      cprPivot: 90800,
      cprTc: 90880,
      cprBc: 90720,
      cprWidthPct: 0.18,
      priceVsCpr: 'ABOVE_CPR',
      ema9: 91050,
      ema21: 90850,
      vwap: 90900,
      atr14: 180,
      adx14: 25,
      plusDi14: 29,
      minusDi14: 15,
      volumeRatio20: 1.45,
      fvgConfluenceBull: true,
      fvgConfluenceBear: false,
      srConfluenceBull: true,
      srConfluenceBear: false,
      isBreakout: false,
      isBreakdown: false,
      isPullback: true,
      isRetest: true,
      isConsolidation: false,
      isFalseBreakout: false,
      invalidationLevel: 90750,
      lastClosedTimeSec: nowSec,
      candleCount: 45,
      dataValid: true,
      isStale: false,
      isMissing: false,
      evidence: ['15M Pullback above narrow CPR + FVG confluence'],
      fromCache: false,
    },
    entry5m: {
      timeframe: '5M',
      direction: 'LONG',
      confirmed: true,
      confirmationType: 'BREAKOUT',
      hasBaselineCrossOrPullback: true,
      baselineTriggerLabel: '5M EMA 9/21 Pullback + Close Reclaim',
      cpr5mWidthPct: 0.21,
      cpr5mNarrowOk: true,
      ema9: 91020,
      ema21: 90950,
      atr5m: 95,
      rsi14: 58,
      volumeRatio20: 1.5,
      hasSwingBreakoutLong: true,
      hasSwingBreakdownShort: false,
      hasEngulfingConfirm: true,
      hasPinBarRejection: false,
      hasBreakoutRetest: true,
      hasStrongCandleClose: true,
      hasVolumeConfirm: true,
      isExtendedEntry: false,
      emaDistanceAtr: 0.45,
      invalidationPrice: 90760,
      invalidationDistancePct: 0.003, // 0.30% within 0.25%-0.45%
      slWithinBaselineRange: true,
      opposingLiquidityTooClose: false,
      rewardToRiskToTarget: 2.1,
      spreadPct: 0.02,
      spreadOk: true,
      liquidityOk: true,
      conflictStatus: 'ALIGNED',
      rejectionReasons: [],
      lastClosedTimeSec: nowSec,
      closedClose: 91060,
      candleCount: 45,
      dataValid: true,
      isStale: false,
      isMissing: false,
      evidence: ['5M closed breakout + retest + strong candle'],
    },
  };
}

test('SQS 2.0 classification enforces exact tier boundaries (100, 85, 84, 70, 69, 50, 49, 0)', () => {
  assert.equal(classifyMicroSqsTier(100, true, DEFAULT_MICRO_SQS_CONFIG), 'HIGH_QUALITY');
  assert.equal(classifyMicroSqsTier(85, true, DEFAULT_MICRO_SQS_CONFIG), 'HIGH_QUALITY');
  assert.equal(classifyMicroSqsTier(84, true, DEFAULT_MICRO_SQS_CONFIG), 'QUALIFIED');
  assert.equal(classifyMicroSqsTier(70, true, DEFAULT_MICRO_SQS_CONFIG), 'QUALIFIED');
  assert.equal(classifyMicroSqsTier(69, true, DEFAULT_MICRO_SQS_CONFIG), 'WAIT');
  assert.equal(classifyMicroSqsTier(50, true, DEFAULT_MICRO_SQS_CONFIG), 'WAIT');
  assert.equal(classifyMicroSqsTier(49, true, DEFAULT_MICRO_SQS_CONFIG), 'REJECT');
  assert.equal(classifyMicroSqsTier(0, true, DEFAULT_MICRO_SQS_CONFIG), 'REJECT');
  assert.equal(classifyMicroSqsTier(95, false, DEFAULT_MICRO_SQS_CONFIG), 'UNAVAILABLE');
  assert.equal(classifyMicroSqsTier(null, true, DEFAULT_MICRO_SQS_CONFIG), 'UNAVAILABLE');
});

test('SQS 2.0 bounds each component strictly inside weighted max and yields deterministic reproducible score', () => {
  const perfect = buildPerfectBullishInputs();
  const s1 = evaluateMicroSqs({ direction: 'LONG', ...perfect, analysisTimestamp: 1735000000000 });
  const s2 = evaluateMicroSqs({ direction: 'LONG', ...perfect, analysisTimestamp: 1735000000000 });

  assert.equal(s1.overallScore, s2.overallScore);
  assert.equal(s1.tier, 'HIGH_QUALITY');
  assert.equal(s1.overallScore, 100);
  assert.equal(s1.components.tf4h.score, 25);
  assert.equal(s1.components.tf1h.score, 25);
  assert.equal(s1.components.tf15m.score, 20);
  assert.equal(s1.components.tf5m.score, 20);
  assert.equal(s1.components.volumeLiquidity.score, 10);
  assert.equal(s1.hardEligible, true);
  assert.equal(s1.qualifiedForGate, true);
});

test('Missing indicator/timeframe marks SQS overallScore=null & UNAVAILABLE instead of misleading zero', () => {
  const perfect = buildPerfectBullishInputs();
  perfect.mtf4h.isMissing = true;
  perfect.mtf4h.dataValid = false;

  const res = evaluateMicroSqs({ direction: 'LONG', ...perfect });
  assert.equal(res.overallScore, null);
  assert.equal(res.tier, 'UNAVAILABLE');
  assert.equal(res.dataValidity.valid, false);
  assert.equal(res.hardEligible, false);
  assert.equal(res.qualifiedForGate, false);
});

test('High SQS (>=85) NEVER bypasses hard rules, Gate, Risk Engine, duplicates, conflicts, liquidity, or SL limits', () => {
  const cases: Array<{
    name: string;
    patch: (inp: ReturnType<typeof buildPerfectBullishInputs>) => Record<string, unknown>;
  }> = [
    { name: 'Duplicate signal', patch: () => ({ hasDuplicateSignal: true }) },
    { name: 'Conflicting position', patch: () => ({ hasConflictingPosition: true }) },
    { name: 'SL violates 0.25%-0.45% limits', patch: () => ({ slViolatesLimits: true }) },
    {
      name: 'Extended entry',
      patch: (i) => {
        i.entry5m.isExtendedEntry = true;
        return {};
      },
    },
    {
      name: 'Poor spread',
      patch: (i) => {
        i.entry5m.spreadOk = false;
        return {};
      },
    },
    {
      name: 'Poor liquidity',
      patch: (i) => {
        i.entry5m.liquidityOk = false;
        return {};
      },
    },
    {
      name: 'External Intelligent Gate rejection',
      patch: () => ({ externalGateOutcome: { evaluated: true, passed: false, reason: 'CPR wide' } }),
    },
    {
      name: 'External Risk Engine rejection',
      patch: () => ({ externalRiskOutcome: { evaluated: true, passed: false, reason: 'Daily loss cap reached' } }),
    },
  ];

  for (const c of cases) {
    const inp = buildPerfectBullishInputs();
    const extra = c.patch(inp);
    const res = evaluateMicroSqs({ direction: 'LONG', ...inp, ...extra });
    assert.equal(res.hardEligible, false, `${c.name} must fail hardEligible`);
    assert.equal(res.qualifiedForGate, false, `${c.name} must fail qualifiedForGate`);
    assert.equal(res.hardRejectionReasons.length > 0, true, `${c.name} must record hard rejection reason`);
  }
});

test('Custom SQS configuration version is tracked on score output', () => {
  const inp = buildPerfectBullishInputs();
  const res = evaluateMicroSqs({
    direction: 'LONG',
    ...inp,
    config: { version: 'micro-v2.1.0-test', thresholds: { highQualityMin: 90, qualifiedMin: 75, waitMin: 55 } },
  });
  assert.equal(res.configVersion, 'micro-v2.1.0-test');
});

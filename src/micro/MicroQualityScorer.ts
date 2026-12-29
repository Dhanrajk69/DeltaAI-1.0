import { buildMicroSqsConfig } from './config';
import type {
  Micro15MSetupAnalysis,
  Micro1HStructureAnalysis,
  Micro4HMtfAnalysis,
  Micro5MEntryConfirmationAnalysis,
  MicroDataValidity,
  MicroQualityTier,
  MicroSqsBreakdown,
  MicroSqsConfig,
  MicroSqsSubscoreItem,
} from './types';

function clampScore(value: number, max: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  return Math.min(max, Math.round(value * 100) / 100);
}

export function classifyMicroSqsTier(
  score: number | null,
  dataValid: boolean,
  config: MicroSqsConfig
): MicroQualityTier {
  if (score === null || !dataValid) return 'UNAVAILABLE';
  if (score >= config.thresholds.highQualityMin) return 'HIGH_QUALITY';
  if (score >= config.thresholds.qualifiedMin) return 'QUALIFIED';
  if (score >= config.thresholds.waitMin) return 'WAIT';
  return 'REJECT';
}

export interface EvaluateMicroSqsInput {
  direction: 'LONG' | 'SHORT' | 'NEUTRAL';
  mtf4h: Micro4HMtfAnalysis;
  structure1h: Micro1HStructureAnalysis;
  setup15m: Micro15MSetupAnalysis;
  entry5m: Micro5MEntryConfirmationAnalysis;
  candlesAreIncomplete?: boolean;
  hasDuplicateSignal?: boolean;
  hasConflictingPosition?: boolean;
  slViolatesLimits?: boolean;
  externalGateOutcome?: { evaluated: boolean; passed: boolean; reason?: string | null };
  externalRiskOutcome?: { evaluated: boolean; passed: boolean; reason?: string | null };
  config?: Partial<MicroSqsConfig>;
  analysisTimestamp?: number;
}

/**
 * MicroQualityScorer (SQS 2.0) — Deterministic 0-100 Quality Scoring Engine for MICRO_15.
 *
 * Design invariants:
 * - Qualification mechanism only (NEVER authorizes orders or impersonates Gate/Risk).
 * - Strictly separates Evidence Score, Data Validity, and Hard-Rule Eligibility.
 * - Marks score `null` (`UNAVAILABLE`) if mandatory timeframe/candle evidence is missing.
 * - Does not modify SL, TP, sizing, leverage, Profit Ladder, or trailing SL.
 */
export function evaluateMicroSqs(input: EvaluateMicroSqsInput): MicroSqsBreakdown {
  const cfg = buildMicroSqsConfig(input.config);
  const w = cfg.weights;
  const nowMs = input.analysisTimestamp ?? Date.now();
  const dir = input.direction;
  const isLong = dir === 'LONG';
  const isShort = dir === 'SHORT';

  // Dimension B: Data Validity (Independent of Evidence Score)
  const missingTimeframes: MicroDataValidity['missingTimeframes'] = [];
  const staleTimeframes: MicroDataValidity['staleTimeframes'] = [];
  const incompleteCandles: MicroDataValidity['incompleteCandles'] = [];
  const validityReasons: string[] = [];

  if (input.mtf4h.isMissing) missingTimeframes.push('4H');
  if (input.structure1h.isMissing) missingTimeframes.push('1H');
  if (input.setup15m.isMissing) missingTimeframes.push('15M');
  if (input.entry5m.isMissing) missingTimeframes.push('5M');

  if (input.mtf4h.isStale) staleTimeframes.push('4H');
  if (input.structure1h.isStale) staleTimeframes.push('1H');
  if (input.setup15m.isStale) staleTimeframes.push('15M');
  if (input.entry5m.isStale) staleTimeframes.push('5M');

  if (input.candlesAreIncomplete) {
    incompleteCandles.push('5M');
    validityReasons.push('5M confirmation candle incomplete');
  }
  if (missingTimeframes.length > 0) {
    validityReasons.push(`Missing closed candle data: ${missingTimeframes.join(', ')}`);
  }
  if (staleTimeframes.length > 0) {
    validityReasons.push(`Stale candle data: ${staleTimeframes.join(', ')}`);
  }

  const dataValid =
    missingTimeframes.length === 0 &&
    staleTimeframes.length === 0 &&
    incompleteCandles.length === 0;

  const dataValidity: MicroDataValidity = {
    valid: dataValid,
    missingTimeframes,
    staleTimeframes,
    incompleteCandles,
    reasons: validityReasons,
    freshnessSummary: dataValid
      ? '4H/1H/15M/5M Fresh & Closed'
      : validityReasons.join(' · '),
  };

  // Missing mandatory evidence -> mark unavailable cleanly (do NOT display misleading 0 score)
  if (missingTimeframes.length > 0) {
    const hardReasons = [...validityReasons];
    if (input.hasDuplicateSignal) hardReasons.push('Duplicate signal exists');
    if (input.hasConflictingPosition) hardReasons.push('Conflicting position exists');
    return {
      configVersion: cfg.version,
      direction: dir,
      overallScore: null,
      tier: 'UNAVAILABLE',
      evidenceScore: null,
      dataValidity,
      hardEligible: false,
      hardRejectionReasons: hardReasons,
      qualifiedForGate: false,
      components: {
        tf4h: { score: null, max: 25, items: [] },
        tf1h: { score: null, max: 25, items: [] },
        tf15m: { score: null, max: 20, items: [] },
        tf5m: { score: null, max: 20, items: [] },
        volumeLiquidity: { score: null, max: 10, items: [] },
      },
      awardReasons: [],
      deductionReasons: [`Unavailable: ${validityReasons.join('; ')}`],
      externalGateOutcome: input.externalGateOutcome,
      externalRiskOutcome: input.externalRiskOutcome,
      analysisTimestamp: nowMs,
    };
  }

  const awardReasons: string[] = [];
  const deductionReasons: string[] = [];

  const pushItem = (
    items: MicroSqsSubscoreItem[],
    label: string,
    rawAwarded: number,
    max: number,
    reason: string,
    deductReason?: string
  ) => {
    const awarded = clampScore(rawAwarded, max);
    items.push({ label, awarded, max, verified: true, reason });
    if (awarded > 0) {
      awardReasons.push(`${label} (+${awarded}/${max}): ${reason}`);
    }
    if (awarded < max && deductReason) {
      deductionReasons.push(`${label} (-${+(max - awarded).toFixed(2)}/${max}): ${deductReason}`);
    }
  };

  // 1) 4H DIRECTION (25 PTS: 10 + 10 + 5)
  const items4h: MicroSqsSubscoreItem[] = [];
  const ema4hAligned =
    (isLong && input.mtf4h.ema9 > input.mtf4h.ema21) ||
    (isShort && input.mtf4h.ema9 < input.mtf4h.ema21);
  const ema4hNeutral = input.mtf4h.bias === 'NEUTRAL' && Math.abs(input.mtf4h.ema9 - input.mtf4h.ema21) <= input.mtf4h.ema21 * 0.002;
  pushItem(
    items4h,
    '4H EMA 9/21 Alignment',
    ema4hAligned ? w.tf4h.ema : ema4hNeutral ? w.tf4h.ema * 0.4 : 0,
    w.tf4h.ema,
    ema4hAligned ? '4H EMA 9/21 aligned with direction' : ema4hNeutral ? '4H EMA flat/neutral' : '4H EMA opposing direction',
    ema4hAligned ? undefined : '4H EMA 9/21 not aligned with trade direction'
  );

  const struct4hMatch =
    (isLong && input.mtf4h.structureBias === 'BULLISH') ||
    (isShort && input.mtf4h.structureBias === 'BEARISH');
  const struct4hNeutral = input.mtf4h.structureBias === 'CHOP';
  pushItem(
    items4h,
    '4H Market Structure Confirmation',
    struct4hMatch ? w.tf4h.structure : struct4hNeutral ? w.tf4h.structure * 0.4 : 0,
    w.tf4h.structure,
    struct4hMatch ? '4H HH/HL or LH/LL confirms trend' : struct4hNeutral ? '4H structure neutral' : '4H structure counter-trend',
    struct4hMatch ? undefined : '4H swing structure lacks directional confirmation'
  );

  const diConsistent4h =
    (isLong && input.mtf4h.plusDi14 > input.mtf4h.minusDi14) ||
    (isShort && input.mtf4h.minusDi14 > input.mtf4h.plusDi14);
  const adx4hPts =
    diConsistent4h && input.mtf4h.adx14 >= 25
      ? w.tf4h.adxDi
      : diConsistent4h && input.mtf4h.adx14 >= 18
      ? w.tf4h.adxDi * 0.7
      : diConsistent4h
      ? w.tf4h.adxDi * 0.4
      : 0;
  pushItem(
    items4h,
    '4H ADX & DI Consistency',
    adx4hPts,
    w.tf4h.adxDi,
    `4H ADX ${input.mtf4h.adx14.toFixed(1)}, +DI ${input.mtf4h.plusDi14.toFixed(1)} / -DI ${input.mtf4h.minusDi14.toFixed(1)}`,
    adx4hPts < w.tf4h.adxDi ? '4H ADX/DI trend strength suboptimal' : undefined
  );
  const score4h = clampScore(items4h.reduce((s, x) => s + x.awarded, 0), 25);

  // 2) 1H STRUCTURE (25 PTS: 10 + 10 + 5)
  const items1h: MicroSqsSubscoreItem[] = [];
  const bosChoch1h =
    (isLong && (input.structure1h.hasBosBull || input.structure1h.hasChochBull)) ||
    (isShort && (input.structure1h.hasBosBear || input.structure1h.hasChochBear));
  pushItem(
    items1h,
    '1H BOS/CHoCH Confirmation',
    bosChoch1h ? w.tf1h.bosChoch : input.structure1h.structure === 'MIXED_STRUCTURE' ? w.tf1h.bosChoch * 0.3 : 0,
    w.tf1h.bosChoch,
    `1H ${input.structure1h.lastStructureEvent}`,
    bosChoch1h ? undefined : 'No directional BOS/CHoCH confirmation on 1H'
  );

  const swing1hMatch =
    (isLong && input.structure1h.structure === 'BULLISH_STRUCTURE') ||
    (isShort && input.structure1h.structure === 'BEARISH_STRUCTURE');
  const swing1hPts =
    swing1hMatch && !input.structure1h.exhaustionDetected
      ? w.tf1h.swing
      : swing1hMatch
      ? w.tf1h.swing * 0.6
      : input.structure1h.structure === 'MIXED_STRUCTURE'
      ? w.tf1h.swing * 0.4
      : 0;
  pushItem(
    items1h,
    '1H Swing Structure',
    swing1hPts,
    w.tf1h.swing,
    `1H ${input.structure1h.structure} (HH/HL=${input.structure1h.hhHlCount}, LH/LL=${input.structure1h.lhLlCount})`,
    swing1hPts < w.tf1h.swing ? '1H swing structure mixed, counter, or exhausted' : undefined
  );

  const sweepAligned =
    (isLong && input.structure1h.liquiditySweepSide === 'BULLISH_SSL_SWEEP') ||
    (isShort && input.structure1h.liquiditySweepSide === 'BEARISH_BSL_SWEEP');
  const liq1hPts = sweepAligned
    ? w.tf1h.liquidity
    : !input.structure1h.exhaustionDetected
    ? w.tf1h.liquidity * 0.6
    : 0;
  pushItem(
    items1h,
    '1H Liquidity Context',
    liq1hPts,
    w.tf1h.liquidity,
    sweepAligned ? `Aligned sweep reclaimed (${input.structure1h.liquiditySweepSide})` : 'Clean S&R/liquidity headroom',
    liq1hPts < w.tf1h.liquidity ? 'No reclaimed sweep or exhaustion present' : undefined
  );
  const score1h = clampScore(items1h.reduce((s, x) => s + x.awarded, 0), 25);

  // 3) 15M SETUP (20 PTS: 5 + 5 + 5 + 5)
  const items15m: MicroSqsSubscoreItem[] = [];
  const cprLocMatch =
    (isLong && input.setup15m.priceVsCpr === 'ABOVE_CPR') ||
    (isShort && input.setup15m.priceVsCpr === 'BELOW_CPR');
  pushItem(
    items15m,
    '15M CPR & Price Location',
    cprLocMatch && input.entry5m.cpr5mNarrowOk
      ? w.tf15m.cprLocation
      : input.entry5m.cpr5mNarrowOk
      ? w.tf15m.cprLocation * 0.5
      : 0,
    w.tf15m.cprLocation,
    `CPR ${input.entry5m.cpr5mWidthPct.toFixed(2)}% · ${input.setup15m.priceVsCpr}`,
    cprLocMatch && input.entry5m.cpr5mNarrowOk ? undefined : 'Price inside/against CPR or CPR wide'
  );

  const setupAligned =
    (isLong && (input.setup15m.setup === 'BULLISH_BREAKOUT' || input.setup15m.setup === 'BULLISH_PULLBACK')) ||
    (isShort && (input.setup15m.setup === 'BEARISH_BREAKDOWN' || input.setup15m.setup === 'BEARISH_PULLBACK'));
  pushItem(
    items15m,
    '15M Breakout or Pullback Quality',
    setupAligned && !input.setup15m.isFalseBreakout ? w.tf15m.setupQuality : 0,
    w.tf15m.setupQuality,
    `15M ${input.setup15m.setup}`,
    setupAligned ? undefined : `No clean directional 15M setup (${input.setup15m.setup})`
  );

  const ema15mAligned =
    (isLong && input.setup15m.ema9 > input.setup15m.ema21) ||
    (isShort && input.setup15m.ema9 < input.setup15m.ema21);
  pushItem(
    items15m,
    '15M EMA Alignment',
    ema15mAligned ? w.tf15m.ema : 0,
    w.tf15m.ema,
    ema15mAligned ? '15M EMA9/21 aligned' : '15M EMA9/21 not aligned',
    ema15mAligned ? undefined : '15M EMA9/21 counter-aligned'
  );

  const fvgConfl =
    (isLong && input.setup15m.fvgConfluenceBull) ||
    (isShort && input.setup15m.fvgConfluenceBear);
  const srConfl =
    (isLong && input.setup15m.srConfluenceBull) ||
    (isShort && input.setup15m.srConfluenceBear);
  pushItem(
    items15m,
    '15M FVG or S&R Confluence',
    fvgConfl && srConfl ? w.tf15m.fvgSr : fvgConfl || srConfl ? w.tf15m.fvgSr * 0.7 : 0,
    w.tf15m.fvgSr,
    `FVG=${fvgConfl}, S/R=${srConfl}`,
    fvgConfl && srConfl ? undefined : 'Missing FVG or S/R confluence on 15M'
  );
  const score15m = clampScore(items15m.reduce((s, x) => s + x.awarded, 0), 20);

  // 4) 5M ENTRY (20 PTS: 5 + 5 + 5 + 5)
  const items5m: MicroSqsSubscoreItem[] = [];
  const ema5mAligned =
    (isLong && input.entry5m.ema9 > input.entry5m.ema21) ||
    (isShort && input.entry5m.ema9 < input.entry5m.ema21);
  pushItem(
    items5m,
    '5M EMA 9/21 Alignment',
    ema5mAligned ? w.tf5m.ema : 0,
    w.tf5m.ema,
    ema5mAligned ? `5M ${input.entry5m.baselineTriggerLabel}` : '5M EMA9/21 not aligned',
    ema5mAligned ? undefined : '5M EMA9/21 misaligned'
  );

  const candlePts5m = input.entry5m.hasStrongCandleClose
    ? w.tf5m.candleClose
    : input.entry5m.hasEngulfingConfirm || input.entry5m.hasPinBarRejection
    ? w.tf5m.candleClose * 0.8
    : input.entry5m.hasBaselineCrossOrPullback
    ? w.tf5m.candleClose * 0.5
    : 0;
  pushItem(
    items5m,
    '5M Candle-Close Confirmation',
    candlePts5m,
    w.tf5m.candleClose,
    `StrongClose=${input.entry5m.hasStrongCandleClose}, Engulf=${input.entry5m.hasEngulfingConfirm}, Pin=${input.entry5m.hasPinBarRejection}`,
    candlePts5m < w.tf5m.candleClose ? 'Weak 5M closed candle body/rejection' : undefined
  );

  const brkRetest =
    (isLong && input.entry5m.hasSwingBreakoutLong) ||
    (isShort && input.entry5m.hasSwingBreakdownShort) ||
    input.entry5m.hasBreakoutRetest;
  pushItem(
    items5m,
    '5M Breakout/Retest Confirmation',
    brkRetest ? w.tf5m.breakoutRetest : input.entry5m.hasBaselineCrossOrPullback ? w.tf5m.breakoutRetest * 0.5 : 0,
    w.tf5m.breakoutRetest,
    `Type=${input.entry5m.confirmationType}`,
    brkRetest ? undefined : 'No structural 5M swing break or retest yet'
  );

  const invQualityPts =
    !input.entry5m.isExtendedEntry && input.entry5m.slWithinBaselineRange && !input.entry5m.opposingLiquidityTooClose
      ? w.tf5m.entryVsInvalidation
      : !input.entry5m.isExtendedEntry && !input.entry5m.opposingLiquidityTooClose
      ? w.tf5m.entryVsInvalidation * 0.6
      : 0;
  pushItem(
    items5m,
    '5M Entry vs Invalidation',
    invQualityPts,
    w.tf5m.entryVsInvalidation,
    `EMA dist ${input.entry5m.emaDistanceAtr.toFixed(2)}x ATR · InvalPct=${input.entry5m.invalidationDistancePct ?? 'N/A'}`,
    invQualityPts < w.tf5m.entryVsInvalidation ? 'Extended entry, wide invalidation, or opposing liquidity near' : undefined
  );
  const score5m = clampScore(items5m.reduce((s, x) => s + x.awarded, 0), 20);

  // 5) VOLUME & LIQUIDITY (10 PTS: 5 + 5)
  const itemsVolLiq: MicroSqsSubscoreItem[] = [];
  const volRatio = Math.max(input.entry5m.volumeRatio20, input.setup15m.volumeRatio20);
  const volPts =
    volRatio >= 1.35
      ? w.volumeLiquidity.relativeVolume
      : volRatio >= 1.15
      ? w.volumeLiquidity.relativeVolume * 0.7
      : volRatio >= 0.9
      ? w.volumeLiquidity.relativeVolume * 0.4
      : 0;
  pushItem(
    itemsVolLiq,
    'Relative Volume',
    volPts,
    w.volumeLiquidity.relativeVolume,
    `Peak closed rel-vol ${volRatio.toFixed(2)}x`,
    volPts < w.volumeLiquidity.relativeVolume ? 'Volume below expansion benchmark (1.35x)' : undefined
  );

  const liqSpreadPts =
    input.entry5m.spreadOk && input.entry5m.liquidityOk && !input.entry5m.opposingLiquidityTooClose
      ? w.volumeLiquidity.spreadLiquidity
      : input.entry5m.spreadOk && input.entry5m.liquidityOk
      ? w.volumeLiquidity.spreadLiquidity * 0.6
      : 0;
  pushItem(
    itemsVolLiq,
    'Spread & Execution Liquidity',
    liqSpreadPts,
    w.volumeLiquidity.spreadLiquidity,
    `SpreadOK=${input.entry5m.spreadOk}, LiquidityOK=${input.entry5m.liquidityOk}`,
    liqSpreadPts < w.volumeLiquidity.spreadLiquidity ? 'Suboptimal spread or opposing liquidity nearby' : undefined
  );
  const scoreVolLiq = clampScore(itemsVolLiq.reduce((s, x) => s + x.awarded, 0), 10);

  const rawTotal = score4h + score1h + score15m + score5m + scoreVolLiq;
  const evidenceScore = clampScore(rawTotal, 100);
  const overallScore = dataValid ? evidenceScore : null;
  const tier = classifyMicroSqsTier(overallScore, dataValid, cfg);

  // Dimension C: Hard-Rule Eligibility (never overridden by high SQS score!)
  const hardRejectionReasons: string[] = [...validityReasons];
  if (input.entry5m.conflictStatus === 'MTF_CONFLICT' || input.entry5m.conflictStatus === 'NO_TRADE') {
    hardRejectionReasons.push(...input.entry5m.rejectionReasons);
  }
  if (input.entry5m.isExtendedEntry) {
    hardRejectionReasons.push('Entry excessively extended');
  }
  if (input.slViolatesLimits) {
    hardRejectionReasons.push('Stop-loss violates MICRO_15 limits (0.25%–0.45%)');
  }
  if (!input.entry5m.spreadOk) {
    hardRejectionReasons.push('Spread unsuitable for MICRO_15 execution');
  }
  if (!input.entry5m.liquidityOk) {
    hardRejectionReasons.push('Execution liquidity inadequate');
  }
  if (input.hasDuplicateSignal) {
    hardRejectionReasons.push('Duplicate signal exists');
  }
  if (input.hasConflictingPosition) {
    hardRejectionReasons.push('Conflicting position exists');
  }
  if (input.externalGateOutcome?.evaluated && !input.externalGateOutcome.passed) {
    hardRejectionReasons.push(
      `Existing Intelligent Gate rejected${input.externalGateOutcome.reason ? `: ${input.externalGateOutcome.reason}` : ''}`
    );
  }
  if (input.externalRiskOutcome?.evaluated && !input.externalRiskOutcome.passed) {
    hardRejectionReasons.push(
      `Existing Risk Engine rejected${input.externalRiskOutcome.reason ? `: ${input.externalRiskOutcome.reason}` : ''}`
    );
  }

  const dedupedHardReasons = Array.from(new Set(hardRejectionReasons));
  const hardEligible = dedupedHardReasons.length === 0 && input.entry5m.confirmed;

  const qualifiedForGate =
    overallScore !== null &&
    overallScore >= cfg.thresholds.qualifiedMin &&
    dataValid &&
    hardEligible;

  return {
    configVersion: cfg.version,
    direction: dir,
    overallScore,
    tier,
    evidenceScore,
    dataValidity,
    hardEligible,
    hardRejectionReasons: dedupedHardReasons,
    qualifiedForGate,
    components: {
      tf4h: { score: score4h, max: 25, items: items4h },
      tf1h: { score: score1h, max: 25, items: items1h },
      tf15m: { score: score15m, max: 20, items: items15m },
      tf5m: { score: score5m, max: 20, items: items5m },
      volumeLiquidity: { score: scoreVolLiq, max: 10, items: itemsVolLiq },
    },
    awardReasons,
    deductionReasons,
    externalGateOutcome: input.externalGateOutcome,
    externalRiskOutcome: input.externalRiskOutcome,
    analysisTimestamp: nowMs,
  };
}

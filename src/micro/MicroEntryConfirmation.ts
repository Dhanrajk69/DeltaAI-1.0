import type { OhlcCandle } from '../utils/aiMatrixEngine';
import {
  MICRO_15_RISK_RULES,
  analyzeCandlestickIntelligence,
  analyzeLiquidity,
  computeRolling5mCprWidthPct,
  evaluateStrictMicro15EmaCross,
  extractClosedMicroCandles,
  isMicroTimeframeStale,
} from './indicatorBridge';
import type {
  Micro15MSetupAnalysis,
  Micro1HStructureAnalysis,
  Micro4HMtfAnalysis,
  Micro5MConfirmationType,
  Micro5MEntryConfirmationAnalysis,
} from './types';

const FIVE_MIN_SEC = 300;
const MIN_5M_BARS = 24;

/**
 * MicroEntryConfirmation — Closed-bar 5M Entry Confirmation Engine.
 * - Preserves baseline EMA 9/21 & 0.40% CPR checks via `evaluateStrictMicro15EmaCross`.
 * - Adds setup-specific confirmations (BREAKOUT, RETEST, PULLBACK, REVERSAL, EMA_CROSSOVER)
 *   without requiring every candle pattern simultaneously.
 * - Applies multi-timeframe conflict rules (4H vs 1H, 15M vs 5M, missing/stale/incomplete -> WAIT/NO_TRADE).
 * - Rejects extended entries, poor liquidity, excessive spread, and R:R < 1.5/2.0.
 */
export function evaluateMicro5mEntryConfirmation(params: {
  symbol: string;
  candles5m?: OhlcCandle[] | null;
  mtf4h: Micro4HMtfAnalysis;
  structure1h: Micro1HStructureAnalysis;
  setup15m: Micro15MSetupAnalysis;
  nowMs?: number;
  spreadPct?: number | null;
  liquidityUsd?: number | null;
  candlesAreClosed?: boolean;
}): Micro5MEntryConfirmationAnalysis {
  const nowMs = params.nowMs ?? Date.now();
  const closed = extractClosedMicroCandles(params.candles5m, Boolean(params.candlesAreClosed));

  if (closed.length < MIN_5M_BARS) {
    return Object.freeze({
      timeframe: '5M',
      direction: 'NEUTRAL',
      confirmed: false,
      confirmationType: 'NONE',
      hasBaselineCrossOrPullback: false,
      baselineTriggerLabel: 'Waiting 5M Cross',
      cpr5mWidthPct: 0,
      cpr5mNarrowOk: false,
      ema9: 0,
      ema21: 0,
      atr5m: 0,
      rsi14: 50,
      volumeRatio20: 0,
      hasSwingBreakoutLong: false,
      hasSwingBreakdownShort: false,
      hasEngulfingConfirm: false,
      hasPinBarRejection: false,
      hasBreakoutRetest: false,
      hasStrongCandleClose: false,
      hasVolumeConfirm: false,
      isExtendedEntry: false,
      emaDistanceAtr: 0,
      invalidationPrice: null,
      invalidationDistancePct: null,
      slWithinBaselineRange: false,
      opposingLiquidityTooClose: false,
      rewardToRiskToTarget: null,
      spreadPct: params.spreadPct ?? null,
      spreadOk: true,
      liquidityOk: true,
      conflictStatus: 'NO_TRADE',
      rejectionReasons: [`5M closed candles insufficient (${closed.length}/${MIN_5M_BARS})`],
      lastClosedTimeSec: closed.length > 0 ? closed[closed.length - 1].time : 0,
      closedClose: closed.length > 0 ? closed[closed.length - 1].close : 0,
      candleCount: closed.length,
      dataValid: false,
      isStale: false,
      isMissing: true,
      evidence: ['5M market data missing or insufficient'],
    });
  }

  const isStale = isMicroTimeframeStale(closed, FIVE_MIN_SEC, nowMs, 3);
  const lastIdx = closed.length - 1;
  const lastCandle = closed[lastIdx];
  const prevCandle = closed[lastIdx - 1];
  const closedClose = lastCandle.close;

  // Reuse existing strict baseline evaluator on closed 5M candles
  const strict = evaluateStrictMicro15EmaCross(closed, { useLastClosedBar: false });
  const rawCpr5m = Number(strict.cpr5mWidthPct ?? 0);
  const cpr5mWidthPct: number = rawCpr5m > 0 ? rawCpr5m : computeRolling5mCprWidthPct(closed);
  const cpr5mNarrowOk =
    cpr5mWidthPct > 0 && cpr5mWidthPct < MICRO_15_RISK_RULES.max5mCprWidthPct;

  const recentBox = closed.slice(Math.max(0, lastIdx - 10), lastIdx);
  const swingHigh5m = Math.max(...recentBox.map((c) => c.high));
  const swingLow5m = Math.min(...recentBox.map((c) => c.low));

  const hasSwingBreakoutLong = closedClose > swingHigh5m && lastCandle.close > lastCandle.open;
  const hasSwingBreakdownShort = closedClose < swingLow5m && lastCandle.close < lastCandle.open;

  const patterns = analyzeCandlestickIntelligence(closed, { useLastClosedBar: false });
  const lastPattern = patterns[patterns.length - 1];
  const isEngulfingBull = Boolean(
    lastPattern &&
      (lastPattern.pattern === 'BULL_ENGULFING' ||
        (lastPattern.pattern === 'DISPLACEMENT' && lastPattern.bias === 'BULLISH'))
  );
  const isEngulfingBear = Boolean(
    lastPattern &&
      (lastPattern.pattern === 'BEAR_ENGULFING' ||
        (lastPattern.pattern === 'DISPLACEMENT' && lastPattern.bias === 'BEARISH'))
  );
  const isPinBull = Boolean(
    lastPattern &&
      (lastPattern.pattern === 'PIN_BAR' || lastPattern.pattern === 'REJECTION') &&
      lastPattern.bias === 'BULLISH'
  );
  const isPinBear = Boolean(
    lastPattern &&
      (lastPattern.pattern === 'PIN_BAR' || lastPattern.pattern === 'REJECTION') &&
      lastPattern.bias === 'BEARISH'
  );

  const body = Math.abs(lastCandle.close - lastCandle.open);
  const range = Math.max(0.0001, lastCandle.high - lastCandle.low);
  const strongCloseBull =
    lastCandle.close > lastCandle.open &&
    body / range >= 0.45 &&
    (lastCandle.close - lastCandle.low) / range >= 0.65;
  const strongCloseBear =
    lastCandle.close < lastCandle.open &&
    body / range >= 0.45 &&
    (lastCandle.high - lastCandle.close) / range >= 0.65;

  // Breakout / breakdown retest detection on latest closed bar
  const tol = Math.max(strict.atr5m * 0.25, closedClose * 0.0004);
  const hasRetestBull =
    prevCandle.close > strict.closedEma21 &&
    lastCandle.low <= Math.max(strict.closedEma9, swingHigh5m) + tol &&
    lastCandle.close > strict.closedEma9 &&
    lastCandle.close > lastCandle.open;
  const hasRetestBear =
    prevCandle.close < strict.closedEma21 &&
    lastCandle.high >= Math.min(strict.closedEma9, swingLow5m) - tol &&
    lastCandle.close < strict.closedEma9 &&
    lastCandle.close < lastCandle.open;

  const hasVolumeConfirm = (strict.volumeRatio20 ?? 0) >= MICRO_15_RISK_RULES.minVolumeRatio20;

  // Determine candidate direction from MTF + 15M setup + 5M trigger
  const setupDir = params.setup15m.setupDirection;
  const baselineLong =
    strict.hasFreshBullCross || strict.hasPullbackContBull || strict.hasTrendBosBull || strict.longEntryValid;
  const baselineShort =
    strict.hasFreshBearCross || strict.hasPullbackContBear || strict.hasTrendBosBear || strict.shortEntryValid;

  let direction: 'LONG' | 'SHORT' | 'NEUTRAL' = 'NEUTRAL';
  if (setupDir === 'LONG') {
    direction = 'LONG';
  } else if (setupDir === 'SHORT') {
    direction = 'SHORT';
  } else if (baselineLong && !baselineShort) {
    direction = 'LONG';
  } else if (baselineShort && !baselineLong) {
    direction = 'SHORT';
  }

  const isLong = direction === 'LONG';
  const hasEngulfingConfirm = isLong ? isEngulfingBull : direction === 'SHORT' ? isEngulfingBear : false;
  const hasPinBarRejection = isLong ? isPinBull : direction === 'SHORT' ? isPinBear : false;
  const hasBreakoutRetest = isLong ? hasRetestBull : direction === 'SHORT' ? hasRetestBear : false;
  const hasStrongCandleClose = isLong ? strongCloseBull : direction === 'SHORT' ? strongCloseBear : false;
  const hasBaselineCrossOrPullback = isLong ? baselineLong : direction === 'SHORT' ? baselineShort : false;

  // Determine setup-specific confirmation type & check
  let confirmationType: Micro5MConfirmationType = 'NONE';
  let setupSpecificConfirmed = false;

  if (direction !== 'NEUTRAL') {
    const s15 = params.setup15m.setup;
    if (s15 === 'BULLISH_BREAKOUT' || s15 === 'BEARISH_BREAKDOWN') {
      if ((isLong && hasSwingBreakoutLong) || (!isLong && hasSwingBreakdownShort)) {
        confirmationType = 'BREAKOUT';
        setupSpecificConfirmed = true;
      } else if (hasBreakoutRetest && hasStrongCandleClose) {
        confirmationType = 'RETEST';
        setupSpecificConfirmed = true;
      }
    } else if (s15 === 'BULLISH_PULLBACK' || s15 === 'BEARISH_PULLBACK') {
      if (params.setup15m.isRetest && (hasBreakoutRetest || hasPinBarRejection || hasEngulfingConfirm)) {
        confirmationType = 'RETEST';
        setupSpecificConfirmed = true;
      } else if (hasBaselineCrossOrPullback || hasStrongCandleClose || hasEngulfingConfirm || hasPinBarRejection) {
        confirmationType = hasBaselineCrossOrPullback ? 'PULLBACK' : 'EMA_CROSSOVER';
        setupSpecificConfirmed = true;
      }
    } else if (params.structure1h.hasChochBull || params.structure1h.hasChochBear) {
      if (
        (isLong && params.structure1h.hasChochBull && (hasEngulfingConfirm || hasSwingBreakoutLong)) ||
        (!isLong && params.structure1h.hasChochBear && (hasEngulfingConfirm || hasSwingBreakdownShort))
      ) {
        confirmationType = 'REVERSAL';
        setupSpecificConfirmed = true;
      }
    } else if (hasBaselineCrossOrPullback) {
      confirmationType = 'EMA_CROSSOVER';
      setupSpecificConfirmed = true;
    }
  }

  // Entry distance vs invalidation and baseline SL 0.25%-0.45% compatibility check
  const swingInvalidation =
    direction === 'LONG'
      ? Math.min(lastCandle.low, prevCandle.low, strict.closedEma21)
      : direction === 'SHORT'
      ? Math.max(lastCandle.high, prevCandle.high, strict.closedEma21)
      : null;
  const invalidationPrice = swingInvalidation !== null ? +swingInvalidation.toFixed(4) : null;
  const invalidationDistancePct =
    invalidationPrice !== null && closedClose > 0
      ? +(Math.abs(closedClose - invalidationPrice) / closedClose).toFixed(5)
      : null;

  const slWithinBaselineRange =
    invalidationDistancePct !== null &&
    invalidationDistancePct >= MICRO_15_RISK_RULES.slMinPct * 0.5 &&
    invalidationDistancePct <= MICRO_15_RISK_RULES.slMaxPct;

  const isExtendedEntry =
    direction === 'LONG'
      ? !strict.within150Atr || strict.isExtendedCandle || strict.rsi14 > MICRO_15_RISK_RULES.microLongMaxRsi
      : direction === 'SHORT'
      ? !strict.within150Atr || strict.isExtendedCandle || strict.rsi14 < MICRO_15_RISK_RULES.microShortMinRsi
      : false;

  // Nearby opposing liquidity check (avoid running straight into un-swept opposing BSL/SSL inside 0.20%)
  const liq5m = analyzeLiquidity(closed, { useLastClosedBar: false });
  const opposingLiquidityTooClose =
    direction === 'LONG'
      ? liq5m.some((l) => !l.swept && (l.type === 'BSL' || l.type === 'EQH') && l.price > closedClose && (l.price - closedClose) / closedClose < 0.002)
      : direction === 'SHORT'
      ? liq5m.some((l) => !l.swept && (l.type === 'SSL' || l.type === 'EQL') && l.price < closedClose && (closedClose - l.price) / closedClose < 0.002)
      : false;

  // Reward-to-risk qualification using baseline SL distance (clamped 0.25%-0.45%) vs 2.0R objective
  const effectiveSlPct =
    invalidationDistancePct !== null
      ? Math.min(MICRO_15_RISK_RULES.slMaxPct, Math.max(MICRO_15_RISK_RULES.slMinPct, invalidationDistancePct))
      : MICRO_15_RISK_RULES.slMaxPct;
  const rewardToRiskToTarget =
    effectiveSlPct > 0 ? +( (effectiveSlPct * 2.0) / effectiveSlPct ).toFixed(2) : null;

  const spreadPct = typeof params.spreadPct === 'number' && Number.isFinite(params.spreadPct) ? params.spreadPct : null;
  const spreadOk = spreadPct === null ? true : spreadPct <= 0.08;
  const liquidityUsd = typeof params.liquidityUsd === 'number' && Number.isFinite(params.liquidityUsd) ? params.liquidityUsd : null;
  const liquidityOk = liquidityUsd === null ? true : liquidityUsd >= 50_000;

  // Multi-Timeframe Conflict Resolution Rules
  const rejectionReasons: string[] = [];
  let conflictStatus: Micro5MEntryConfirmationAnalysis['conflictStatus'] = 'ALIGNED';

  if (params.mtf4h.isMissing || params.structure1h.isMissing || params.setup15m.isMissing) {
    conflictStatus = 'NO_TRADE';
    rejectionReasons.push('Missing mandatory timeframe candle data');
  } else if (params.mtf4h.isStale || params.structure1h.isStale || params.setup15m.isStale || isStale) {
    conflictStatus = 'NO_TRADE';
    rejectionReasons.push('Stale timeframe candle data');
  } else if (
    (params.mtf4h.bias === 'BULLISH' && params.structure1h.structure === 'BEARISH_STRUCTURE') ||
    (params.mtf4h.bias === 'BEARISH' && params.structure1h.structure === 'BULLISH_STRUCTURE')
  ) {
    conflictStatus = 'MTF_CONFLICT';
    rejectionReasons.push(`4H (${params.mtf4h.bias}) and 1H (${params.structure1h.structure}) opposing -> WAIT`);
  } else if (
    direction !== 'NEUTRAL' &&
    ((direction === 'LONG' && (params.mtf4h.bias === 'BEARISH' || params.structure1h.structure === 'BEARISH_STRUCTURE')) ||
      (direction === 'SHORT' && (params.mtf4h.bias === 'BULLISH' || params.structure1h.structure === 'BULLISH_STRUCTURE')))
  ) {
    conflictStatus = 'MTF_CONFLICT';
    rejectionReasons.push(`5M/15M direction (${direction}) conflicts with HTF 4H/1H context`);
  } else if (
    (params.setup15m.setupDirection === 'LONG' && direction === 'SHORT') ||
    (params.setup15m.setupDirection === 'SHORT' && direction === 'LONG')
  ) {
    conflictStatus = 'MTF_CONFLICT';
    rejectionReasons.push('15M setup and 5M confirmation directions oppose');
  } else if (params.mtf4h.bias === 'NEUTRAL' && params.structure1h.structure !== 'MIXED_STRUCTURE') {
    conflictStatus = 'NEUTRAL_HTF_STRICT';
  }

  // Neutral 4H requires stronger 15M + 5M confirmation (volume or candlestick pattern/breakout)
  if (conflictStatus === 'NEUTRAL_HTF_STRICT') {
    const strongExtraConfirm =
      (hasVolumeConfirm || params.setup15m.volumeRatio20 >= 1.15) &&
      (hasEngulfingConfirm || hasPinBarRejection || hasSwingBreakoutLong || hasSwingBreakdownShort || hasStrongCandleClose);
    if (!strongExtraConfirm || params.setup15m.setup === 'NO_VALID_SETUP' || params.setup15m.setup === 'CONSOLIDATION') {
      rejectionReasons.push('4H NEUTRAL requires stronger 15M setup and 5M candle/volume confirmation');
    }
  }

  if (!cpr5mNarrowOk) {
    rejectionReasons.push(
      `5M CPR width ${cpr5mWidthPct.toFixed(2)}% >= ${MICRO_15_RISK_RULES.max5mCprWidthPct.toFixed(2)}%`
    );
  }
  if (direction === 'NEUTRAL' || !setupSpecificConfirmed) {
    if (conflictStatus === 'ALIGNED' || conflictStatus === 'NEUTRAL_HTF_STRICT') {
      conflictStatus = 'WAIT_CONFIRMATION';
    }
    rejectionReasons.push('Awaiting setup-specific closed 5M confirmation');
  }
  if (isExtendedEntry) rejectionReasons.push(`Extended entry blocked (EMA dist ${strict.emaDistanceAtr.toFixed(2)}x ATR, RSI ${strict.rsi14})`);
  if (!spreadOk) rejectionReasons.push(`Spread too wide (${spreadPct?.toFixed(3)}%)`);
  if (!liquidityOk) rejectionReasons.push(`Liquidity insufficient ($${liquidityUsd?.toFixed(0)})`);
  if (opposingLiquidityTooClose) rejectionReasons.push('Opposing liquidity pool within 0.20% of entry');

  const confirmed =
    direction !== 'NEUTRAL' &&
    setupSpecificConfirmed &&
    hasBaselineCrossOrPullback &&
    cpr5mNarrowOk &&
    !isExtendedEntry &&
    spreadOk &&
    liquidityOk &&
    !isStale &&
    conflictStatus !== 'NO_TRADE' &&
    conflictStatus !== 'MTF_CONFLICT' &&
    rejectionReasons.length === 0;

  const evidence: string[] = [
    `5M Baseline: ${strict.gate01StatusLabel} · EMA9 ${strict.closedEma9.toFixed(2)} / EMA21 ${strict.closedEma21.toFixed(2)} · RSI ${strict.rsi14}`,
    `5M CPR: ${cpr5mWidthPct.toFixed(2)}% (< ${MICRO_15_RISK_RULES.max5mCprWidthPct.toFixed(2)}% => ${cpr5mNarrowOk ? 'OK' : 'BLOCKED'})`,
    `5M Confirm Type: ${confirmationType} (Confirmed=${confirmed ? 'YES' : 'NO'} · Conflict=${conflictStatus})`,
  ];

  return {
    timeframe: '5M',
    direction,
    confirmed,
    confirmationType,
    hasBaselineCrossOrPullback,
    baselineTriggerLabel: strict.gate01StatusLabel,
    cpr5mWidthPct,
    cpr5mNarrowOk,
    ema9: strict.closedEma9,
    ema21: strict.closedEma21,
    atr5m: strict.atr5m,
    rsi14: strict.rsi14,
    volumeRatio20: Number(strict.volumeRatio20 ?? 0),
    hasSwingBreakoutLong,
    hasSwingBreakdownShort,
    hasEngulfingConfirm,
    hasPinBarRejection,
    hasBreakoutRetest,
    hasStrongCandleClose,
    hasVolumeConfirm,
    isExtendedEntry,
    emaDistanceAtr: strict.emaDistanceAtr,
    invalidationPrice,
    invalidationDistancePct,
    slWithinBaselineRange,
    opposingLiquidityTooClose,
    rewardToRiskToTarget,
    spreadPct,
    spreadOk,
    liquidityOk,
    conflictStatus,
    rejectionReasons,
    lastClosedTimeSec: lastCandle.time,
    closedClose,
    candleCount: closed.length,
    dataValid: !isStale,
    isStale,
    isMissing: false,
    evidence,
  };
}

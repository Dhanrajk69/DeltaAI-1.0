import { analyzeMarketStructure } from './priceActionEngine';
import type { OhlcCandle } from './aiMatrixEngine';

export type SnapbackV2OperatingRegime =
  | 'RANGE_REVERSAL'
  | 'TREND_EXHAUSTION'
  | 'TRANSITION_WAIT'
  | 'HIGH_VOLATILITY_NO_TRADE';

export const SNAPBACK_V2_REGIME_LABELS: Record<SnapbackV2OperatingRegime, string> = {
  RANGE_REVERSAL: 'RANGE REVERSAL',
  TREND_EXHAUSTION: 'TREND EXHAUSTION',
  TRANSITION_WAIT: 'TRANSITION / WAIT',
  HIGH_VOLATILITY_NO_TRADE: 'HIGH VOLATILITY / NO TRADE',
};

export type SnapbackV2LogEventType =
  | 'RANGE_REVERSAL_SIGNAL'
  | 'TREND_EXHAUSTION_SIGNAL'
  | 'TRANSITION_WAIT'
  | 'LIQUIDITY_SWEEP_DETECTED'
  | 'DISPLACEMENT_CONFIRMED'
  | 'CHOCH_CONFIRMED'
  | 'COUNTERTREND_BLOCKED'
  | 'VOLATILITY_BLOCKED'
  | 'ENTRY_APPROVED'
  | 'ENTRY_REJECTED';

export interface SnapbackV2LogEvent {
  type: SnapbackV2LogEventType;
  timestamp: number;
  symbol: string;
  timeframe: string;
  regime: SnapbackV2OperatingRegime;
  reason: string;
}

export interface SnapbackV2SweepInfo {
  detected: boolean;
  direction: 'LONG' | 'SHORT' | 'NONE';
  sweptLevel: number | null;
  sweepExtreme: number | null;
  sweepBarIndex: number | null;
  rejectedBackInside: boolean;
}

export interface SnapbackV2DisplacementInfo {
  confirmed: boolean;
  direction: 'LONG' | 'SHORT' | 'NONE';
  barIndex: number | null;
  bodyToAtrRatio: number;
}

export interface SnapbackV2ChochInfo {
  confirmed: boolean;
  direction: 'LONG' | 'SHORT' | 'NONE';
  brokenLevel: number | null;
  barIndex: number | null;
}

export interface SnapbackV2DivergenceInfo {
  bullishDivergence: boolean;
  bearishDivergence: boolean;
  rsiExtremePassed: boolean;
  detail: string;
}

export interface SnapbackV2VolatilityCheck {
  isUnsafe: boolean;
  regime: 'COMPRESSED' | 'NORMAL' | 'ELEVATED' | 'EXTREME';
  atrPct: number;
  atrExpansionRatio: number;
  barRangeToAtrRatio: number;
  reason: string | null;
}

export interface SnapbackV2Result {
  operatingRegime: SnapbackV2OperatingRegime;
  operatingRegimeLabel: string;
  pathway: 'REGIME_A_RANGE_REVERSAL' | 'REGIME_B_TREND_EXHAUSTION' | 'NONE';
  direction: 'LONG' | 'SHORT' | 'NEUTRAL';
  qualified: boolean;
  entryApproved: boolean;
  riskValidationPassed: boolean;
  countertrendBlocked: boolean;
  volatilityBlocked: boolean;
  strongTrendProtectionActive: boolean;
  adx14: number;
  rsi14: number;
  atr14_5m: number;
  l3: number;
  h3: number;
  liquiditySweep: SnapbackV2SweepInfo;
  displacement: SnapbackV2DisplacementInfo;
  choch: SnapbackV2ChochInfo;
  divergence: SnapbackV2DivergenceInfo;
  volatility: SnapbackV2VolatilityCheck;
  invalidationStopLoss: number | null;
  stopDistancePct: number | null;
  blockReason: string | null;
  entryValidationLabel: string;
  riskValidationLabel: string;
  logs: SnapbackV2LogEvent[];
}

export interface EvaluateSnapbackV2Input {
  symbol: string;
  timeframe?: string;
  closedCandles5m: OhlcCandle[];
  rsiSeries5m: number[];
  adx14: number;
  atr14_5m: number;
  l3: number;
  h3: number;
  /** Optional external global volatility gate flag (e.g. from telemetryProcessor / sentimentVolatilityGate). */
  isVolatilityUnsafe?: boolean;
  volatilityRegime?: 'COMPRESSED' | 'NORMAL' | 'ELEVATED' | 'EXTREME';
  volatilityReason?: string | null;
  /** Existing Regime A result from evaluateCamarillaSnapback25 (preserved untouched). */
  rangeReversal: {
    filtersPassed: boolean;
    direction: 'LONG' | 'SHORT' | 'NEUTRAL';
    zoneMatched: string;
    pattern: string;
    rsi5m: number;
    stopLoss: number;
    entryPrice: number;
    rrAfterCostsPassed?: boolean;
    rejectionReasons: string[];
  };
  /** Optional risk bounds for invalidation SL validation (Part 3.2). */
  maxStopDistancePct?: number;
  rsiLongMax?: number;
  rsiShortMin?: number;
  nowMs?: number;
}

function roundPx(val: number, ref: number): number {
  if (!Number.isFinite(val)) return 0;
  if (ref >= 1000) return +val.toFixed(2);
  if (ref >= 10) return +val.toFixed(3);
  return +val.toFixed(5);
}

/**
 * Computes intrinsic abnormal volatility safety using completed 5m bars + ATR(14),
 * combined with any external global volatility classification passed in.
 */
function evaluateVolatilityProtection(
  closed: OhlcCandle[],
  atr14: number,
  external?: {
    isUnsafe?: boolean;
    regime?: 'COMPRESSED' | 'NORMAL' | 'ELEVATED' | 'EXTREME';
    reason?: string | null;
  }
): SnapbackV2VolatilityCheck {
  if (closed.length === 0 || !(atr14 > 0)) {
    return {
      isUnsafe: Boolean(external?.isUnsafe),
      regime: external?.regime || 'NORMAL',
      atrPct: 0,
      atrExpansionRatio: 1,
      barRangeToAtrRatio: 0,
      reason: external?.reason || null,
    };
  }
  const lastBar = closed[closed.length - 1];
  const price = Math.max(1e-8, lastBar.close);
  const atrPct = +((atr14 / price) * 100).toFixed(3);
  const lastRange = Math.max(0, lastBar.high - lastBar.low);
  const barRangeToAtrRatio = +(lastRange / atr14).toFixed(2);

  // Rolling baseline bar range median over prior 20 bars to spot shock expansion without duplicating ATR
  const baselineSlice = closed.slice(Math.max(0, closed.length - 25), Math.max(0, closed.length - 1));
  let atrExpansionRatio = 1;
  if (baselineSlice.length >= 6) {
    const ranges = baselineSlice
      .map((b) => Math.max(0, b.high - b.low))
      .sort((a, b) => a - b);
    const medianRange = ranges[Math.floor(ranges.length / 2)] || atr14;
    if (medianRange > 0) {
      atrExpansionRatio = +(atr14 / medianRange).toFixed(2);
    }
  }

  const intrinsicExtreme =
    barRangeToAtrRatio >= 3.5 || atrPct >= 2.2 || atrExpansionRatio >= 2.8;
  const isUnsafe =
    Boolean(external?.isUnsafe) || external?.regime === 'EXTREME' || intrinsicExtreme;

  let regime: SnapbackV2VolatilityCheck['regime'] = external?.regime || 'NORMAL';
  if (isUnsafe) {
    regime = 'EXTREME';
  } else if (barRangeToAtrRatio >= 2.2 || atrPct >= 1.2 || atrExpansionRatio >= 1.8) {
    regime = 'ELEVATED';
  }

  const reason = !isUnsafe
    ? null
    : external?.reason ||
      `Abnormal volatility blocked new entries (ATR ${atrPct.toFixed(2)}%, bar ${barRangeToAtrRatio.toFixed(2)}x ATR, expansion ${atrExpansionRatio.toFixed(2)}x)`;

  return {
    isUnsafe,
    regime,
    atrPct,
    atrExpansionRatio,
    barRangeToAtrRatio,
    reason,
  };
}

/**
 * Strictly causal Regime B (Trend Exhaustion) 6-step scanner:
 * 1. Significant prior swing-low/high liquidity sweep
 * 2. Rejection close back inside the swept level
 * 3. Post-sweep displacement impulse in the reversal direction
 * 4. Confirmed CHoCH breaking a meaningful opposing LH (LONG) or HL (SHORT)
 * 5. RSI extreme OR bullish/bearish RSI divergence
 * 6. Confirmed closed-candle trigger (a liquidity sweep alone NEVER fires)
 */
function scanTrendExhaustion(params: {
  closed: OhlcCandle[];
  rsiSeries: number[];
  atr14: number;
  rsiLongMax: number;
  rsiShortMin: number;
}): {
  direction: 'LONG' | 'SHORT' | 'NONE';
  qualified: boolean;
  sweep: SnapbackV2SweepInfo;
  displacement: SnapbackV2DisplacementInfo;
  choch: SnapbackV2ChochInfo;
  divergence: SnapbackV2DivergenceInfo;
  missingSteps: string[];
} {
  const { closed, rsiSeries, atr14, rsiLongMax, rsiShortMin } = params;
  const emptySweep: SnapbackV2SweepInfo = {
    detected: false,
    direction: 'NONE',
    sweptLevel: null,
    sweepExtreme: null,
    sweepBarIndex: null,
    rejectedBackInside: false,
  };
  const emptyDisp: SnapbackV2DisplacementInfo = {
    confirmed: false,
    direction: 'NONE',
    barIndex: null,
    bodyToAtrRatio: 0,
  };
  const emptyChoch: SnapbackV2ChochInfo = {
    confirmed: false,
    direction: 'NONE',
    brokenLevel: null,
    barIndex: null,
  };
  const emptyDiv: SnapbackV2DivergenceInfo = {
    bullishDivergence: false,
    bearishDivergence: false,
    rsiExtremePassed: false,
    detail: 'No RSI extreme or divergence',
  };

  if (closed.length < 18 || !(atr14 > 0)) {
    return {
      direction: 'NONE',
      qualified: false,
      sweep: emptySweep,
      displacement: emptyDisp,
      choch: emptyChoch,
      divergence: emptyDiv,
      missingSteps: ['Insufficient closed 5m history for structure scan'],
    };
  }

  // Reuse existing strictly causal 2-bar pivot market structure analyzer (already on closed candles)
  const structure = analyzeMarketStructure(closed, { useLastClosedBar: false });
  const n = closed.length;
  const lastIdx = n - 1;
  const sweepLookbackStart = Math.max(4, n - 12);

  const evalDirection = (side: 'LONG' | 'SHORT') => {
    const isLong = side === 'LONG';
    let bestSweep: SnapbackV2SweepInfo = { ...emptySweep };
    let priorRefIdx: number | null = null;

    if (isLong) {
      const priorLows = structure.swingLows.filter((sw) => sw.index < lastIdx - 1);
      for (let i = lastIdx; i >= sweepLookbackStart; i--) {
        const bar = closed[i];
        const candidateLows = priorLows.filter(
          (sw) => sw.index < i - 1 && sw.index >= Math.max(0, i - 40)
        );
        if (candidateLows.length === 0) continue;
        // Take the most significant (lowest) prior swing low before bar i
        const targetSwing = candidateLows.reduce((min, cur) =>
          cur.price < min.price ? cur : min
        );
        if (bar.low < targetSwing.price) {
          const rejected = bar.close > targetSwing.price;
          bestSweep = {
            detected: true,
            direction: 'LONG',
            sweptLevel: targetSwing.price,
            sweepExtreme: bar.low,
            sweepBarIndex: i,
            rejectedBackInside: rejected,
          };
          priorRefIdx = targetSwing.index;
          if (rejected) break;
        }
      }
    } else {
      const priorHighs = structure.swingHighs.filter((sw) => sw.index < lastIdx - 1);
      for (let i = lastIdx; i >= sweepLookbackStart; i--) {
        const bar = closed[i];
        const candidateHighs = priorHighs.filter(
          (sw) => sw.index < i - 1 && sw.index >= Math.max(0, i - 40)
        );
        if (candidateHighs.length === 0) continue;
        const targetSwing = candidateHighs.reduce((max, cur) =>
          cur.price > max.price ? cur : max
        );
        if (bar.high > targetSwing.price) {
          const rejected = bar.close < targetSwing.price;
          bestSweep = {
            detected: true,
            direction: 'SHORT',
            sweptLevel: targetSwing.price,
            sweepExtreme: bar.high,
            sweepBarIndex: i,
            rejectedBackInside: rejected,
          };
          priorRefIdx = targetSwing.index;
          if (rejected) break;
        }
      }
    }

    // Step 3: Displacement candle at or after the sweep bar
    let disp: SnapbackV2DisplacementInfo = { ...emptyDisp };
    if (bestSweep.detected && bestSweep.sweepBarIndex !== null) {
      for (let d = bestSweep.sweepBarIndex; d <= lastIdx; d++) {
        const b = closed[d];
        const range = Math.max(1e-8, b.high - b.low);
        const body = Math.abs(b.close - b.open);
        const bodyRatio = body / range;
        const bodyToAtr = +(body / atr14).toFixed(2);
        const isDir = isLong ? b.close > b.open : b.close < b.open;
        const strongClose = isLong
          ? b.close >= b.low + range * 0.6
          : b.close <= b.high - range * 0.6;
        if (isDir && bodyRatio >= 0.5 && bodyToAtr >= 0.7 && strongClose) {
          disp = {
            confirmed: true,
            direction: side,
            barIndex: d,
            bodyToAtrRatio: bodyToAtr,
          };
          break;
        }
      }
    }

    // Step 4: Confirmed CHoCH breaking meaningful opposing lower high (LONG) or higher low (SHORT)
    let choch: SnapbackV2ChochInfo = { ...emptyChoch };
    if (bestSweep.detected && bestSweep.sweepBarIndex !== null) {
      const sIdx = bestSweep.sweepBarIndex;
      const latestClosed = closed[lastIdx];
      if (isLong) {
        // Meaningful LH / prior swing high strictly before the sweep
        const opposingHighs = structure.swingHighs.filter(
          (sw) => sw.index <= sIdx && sw.index >= Math.max(0, sIdx - 25)
        );
        const lhRef =
          [...opposingHighs].reverse().find((sw) => sw.label === 'LH') ||
          opposingHighs[opposingHighs.length - 1];
        const causalChochEvent = structure.chochEvents.find(
          (ev) => ev.type === 'BULL' && ev.index >= sIdx && ev.index <= lastIdx
        );
        if (causalChochEvent) {
          choch = {
            confirmed: true,
            direction: 'LONG',
            brokenLevel: causalChochEvent.originPrice || causalChochEvent.price,
            barIndex: causalChochEvent.index,
          };
        } else if (lhRef && latestClosed.close > lhRef.price) {
          choch = {
            confirmed: true,
            direction: 'LONG',
            brokenLevel: lhRef.price,
            barIndex: lastIdx,
          };
        }
      } else {
        const opposingLows = structure.swingLows.filter(
          (sw) => sw.index <= sIdx && sw.index >= Math.max(0, sIdx - 25)
        );
        const hlRef =
          [...opposingLows].reverse().find((sw) => sw.label === 'HL') ||
          opposingLows[opposingLows.length - 1];
        const causalChochEvent = structure.chochEvents.find(
          (ev) => ev.type === 'BEAR' && ev.index >= sIdx && ev.index <= lastIdx
        );
        if (causalChochEvent) {
          choch = {
            confirmed: true,
            direction: 'SHORT',
            brokenLevel: causalChochEvent.originPrice || causalChochEvent.price,
            barIndex: causalChochEvent.index,
          };
        } else if (hlRef && latestClosed.close < hlRef.price) {
          choch = {
            confirmed: true,
            direction: 'SHORT',
            brokenLevel: hlRef.price,
            barIndex: lastIdx,
          };
        }
      }
    }

    // Step 5: RSI extreme OR bullish/bearish divergence comparing sweep bar vs prior swing
    const currentRsi = Number(rsiSeries[lastIdx] ?? 50);
    const sweepRsi =
      bestSweep.sweepBarIndex !== null
        ? Number(rsiSeries[bestSweep.sweepBarIndex] ?? currentRsi)
        : currentRsi;
    const priorRsi = priorRefIdx !== null ? Number(rsiSeries[priorRefIdx] ?? 50) : null;

    const bullishDivergence =
      isLong &&
      bestSweep.detected &&
      priorRsi !== null &&
      sweepRsi >= priorRsi + 2.0;
    const bearishDivergence =
      !isLong &&
      bestSweep.detected &&
      priorRsi !== null &&
      sweepRsi <= priorRsi - 2.0;

    const rsiExtremePassed = isLong
      ? Math.min(currentRsi, sweepRsi) <= rsiLongMax
      : Math.max(currentRsi, sweepRsi) >= rsiShortMin;

    const step5Passed = rsiExtremePassed || bullishDivergence || bearishDivergence;

    // Step 6: Confirmed entry trigger candle (closed bar in reversal direction)
    const triggerBar = closed[lastIdx];
    const triggerConfirmed = isLong
      ? triggerBar.close > triggerBar.open
      : triggerBar.close < triggerBar.open;

    const missingSteps: string[] = [];
    if (!bestSweep.detected) missingSteps.push(`No ${isLong ? 'swing-low' : 'swing-high'} liquidity sweep`);
    else if (!bestSweep.rejectedBackInside) missingSteps.push('Sweep lacked rejection close back inside level');
    if (!disp.confirmed) missingSteps.push(`No ${isLong ? 'bullish' : 'bearish'} displacement candle`);
    if (!choch.confirmed) missingSteps.push(`No ${isLong ? 'bullish' : 'bearish'} CHoCH close`);
    if (!step5Passed) {
      missingSteps.push(
        isLong
          ? `RSI (${sweepRsi.toFixed(1)}) not <= ${rsiLongMax} and no bullish divergence`
          : `RSI (${sweepRsi.toFixed(1)}) not >= ${rsiShortMin} and no bearish divergence`
      );
    }
    if (!triggerConfirmed) missingSteps.push(`Awaiting closed ${isLong ? 'bullish' : 'bearish'} trigger bar`);

    const qualified =
      bestSweep.detected &&
      bestSweep.rejectedBackInside &&
      disp.confirmed &&
      choch.confirmed &&
      step5Passed &&
      triggerConfirmed;

    const divDetail = bullishDivergence
      ? `Bullish RSI divergence (${priorRsi?.toFixed(1)} -> ${sweepRsi.toFixed(1)})`
      : bearishDivergence
      ? `Bearish RSI divergence (${priorRsi?.toFixed(1)} -> ${sweepRsi.toFixed(1)})`
      : rsiExtremePassed
      ? `RSI extreme passed (${(isLong ? Math.min(currentRsi, sweepRsi) : Math.max(currentRsi, sweepRsi)).toFixed(1)})`
      : `No RSI extreme or divergence (RSI ${currentRsi.toFixed(1)})`;

    return {
      direction: side,
      qualified,
      sweep: bestSweep,
      displacement: disp,
      choch,
      divergence: {
        bullishDivergence,
        bearishDivergence,
        rsiExtremePassed,
        detail: divDetail,
      },
      missingSteps,
      score:
        (bestSweep.detected ? 2 : 0) +
        (bestSweep.rejectedBackInside ? 1 : 0) +
        (disp.confirmed ? 2 : 0) +
        (choch.confirmed ? 2 : 0) +
        (step5Passed ? 1 : 0),
    };
  };

  const longEval = evalDirection('LONG');
  const shortEval = evalDirection('SHORT');
  const picked = longEval.qualified
    ? longEval
    : shortEval.qualified
    ? shortEval
    : longEval.score >= shortEval.score
    ? longEval
    : shortEval;

  return {
    direction: picked.sweep.detected || picked.qualified ? picked.direction : 'NONE',
    qualified: picked.qualified,
    sweep: picked.sweep,
    displacement: picked.displacement,
    choch: picked.choch,
    divergence: picked.divergence,
    missingSteps: picked.missingSteps,
  };
}

/**
 * Part 2 & Part 3 — Dual-Regime Intelligence Engine for $25 Snapback V2.
 * Preserves existing Range Reversal (Regime A), adds separate Trend Exhaustion (Regime B),
 * enforces Transition / Wait (Regime C: 18 <= ADX < 25), Strong Trend Protection (ADX >= 25),
 * Global Volatility Protection, and strict failure handling for missing/stale data.
 */
export function evaluateSnapbackV2Regime(input: EvaluateSnapbackV2Input): SnapbackV2Result {
  const symbol = String(input.symbol || 'BTCUSD').toUpperCase();
  const timeframe = input.timeframe || '5m';
  const ts = input.nowMs ?? Date.now();
  const rsiLongMax = input.rsiLongMax ?? 34;
  const rsiShortMin = input.rsiShortMin ?? 66;
  const maxStopDistancePct = input.maxStopDistancePct ?? 3.5;
  const closed = Array.isArray(input.closedCandles5m) ? input.closedCandles5m : [];
  const rsiSeries = Array.isArray(input.rsiSeries5m) ? input.rsiSeries5m : [];
  const logs: SnapbackV2LogEvent[] = [];

  const pushLog = (
    type: SnapbackV2LogEventType,
    regime: SnapbackV2OperatingRegime,
    reason: string
  ) => {
    logs.push({ type, timestamp: ts, symbol, timeframe, regime, reason });
  };

  const lastBar = closed[closed.length - 1];
  const entryRef = input.rangeReversal.entryPrice > 0 ? input.rangeReversal.entryPrice : lastBar?.close || 0;
  const rsi14 = Number.isFinite(input.rangeReversal.rsi5m) ? input.rangeReversal.rsi5m : NaN;
  const adx14 = Number.isFinite(input.adx14) ? input.adx14 : NaN;
  const atr14 = Number.isFinite(input.atr14_5m) ? input.atr14_5m : NaN;

  // Part 3.6 — Strict failure handling for missing/incomplete data
  const missingDataReason =
    closed.length < 16
      ? 'Insufficient closed 5m candles (< 16 bars)'
      : !(entryRef > 0)
      ? 'Invalid entry/close price'
      : !Number.isFinite(adx14) || adx14 <= 0
      ? 'Missing ADX(14) indicator value'
      : !Number.isFinite(rsi14) || rsi14 <= 0
      ? 'Missing RSI(14) indicator value'
      : !Number.isFinite(atr14) || atr14 <= 0
      ? 'Missing ATR(14) indicator value'
      : null;

  const volCheck = evaluateVolatilityProtection(closed, atr14 > 0 ? atr14 : 0, {
    isUnsafe: input.isVolatilityUnsafe,
    regime: input.volatilityRegime,
    reason: input.volatilityReason,
  });

  if (missingDataReason) {
    const regime: SnapbackV2OperatingRegime = 'TRANSITION_WAIT';
    pushLog('ENTRY_REJECTED', regime, missingDataReason);
    return {
      operatingRegime: regime,
      operatingRegimeLabel: SNAPBACK_V2_REGIME_LABELS[regime],
      pathway: 'NONE',
      direction: 'NEUTRAL',
      qualified: false,
      entryApproved: false,
      riskValidationPassed: false,
      countertrendBlocked: false,
      volatilityBlocked: false,
      strongTrendProtectionActive: false,
      adx14: Number.isFinite(adx14) ? adx14 : 0,
      rsi14: Number.isFinite(rsi14) ? rsi14 : 0,
      atr14_5m: Number.isFinite(atr14) ? atr14 : 0,
      l3: input.l3,
      h3: input.h3,
      liquiditySweep: {
        detected: false,
        direction: 'NONE',
        sweptLevel: null,
        sweepExtreme: null,
        sweepBarIndex: null,
        rejectedBackInside: false,
      },
      displacement: { confirmed: false, direction: 'NONE', barIndex: null, bodyToAtrRatio: 0 },
      choch: { confirmed: false, direction: 'NONE', brokenLevel: null, barIndex: null },
      divergence: {
        bullishDivergence: false,
        bearishDivergence: false,
        rsiExtremePassed: false,
        detail: 'Data incomplete',
      },
      volatility: volCheck,
      invalidationStopLoss: null,
      stopDistancePct: null,
      blockReason: missingDataReason,
      entryValidationLabel: 'DATA UNAVAILABLE',
      riskValidationLabel: 'BLOCKED (DATA)',
      logs,
    };
  }

  // Always scan Trend Exhaustion structure causally so UI & logs show live structure telemetry
  const exhaust = scanTrendExhaustion({
    closed,
    rsiSeries,
    atr14,
    rsiLongMax,
    rsiShortMin,
  });

  if (exhaust.sweep.detected) {
    pushLog(
      'LIQUIDITY_SWEEP_DETECTED',
      adx14 >= 25 ? 'TREND_EXHAUSTION' : adx14 >= 18 ? 'TRANSITION_WAIT' : 'RANGE_REVERSAL',
      `${exhaust.sweep.direction} sweep of ${exhaust.sweep.sweptLevel?.toFixed(2) ?? 'level'} (rejected: ${exhaust.sweep.rejectedBackInside ? 'YES' : 'NO'})`
    );
  }
  if (exhaust.displacement.confirmed) {
    pushLog(
      'DISPLACEMENT_CONFIRMED',
      adx14 >= 25 ? 'TREND_EXHAUSTION' : adx14 >= 18 ? 'TRANSITION_WAIT' : 'RANGE_REVERSAL',
      `${exhaust.displacement.direction} displacement (${exhaust.displacement.bodyToAtrRatio.toFixed(2)}x ATR)`
    );
  }
  if (exhaust.choch.confirmed) {
    pushLog(
      'CHOCH_CONFIRMED',
      adx14 >= 25 ? 'TREND_EXHAUSTION' : adx14 >= 18 ? 'TRANSITION_WAIT' : 'RANGE_REVERSAL',
      `${exhaust.choch.direction} CHoCH close beyond ${exhaust.choch.brokenLevel?.toFixed(2) ?? 'structure'}`
    );
  }

  // Volatility Protection takes precedence over new entries (open-position management remains unaffected)
  if (volCheck.isUnsafe) {
    const regime: SnapbackV2OperatingRegime = 'HIGH_VOLATILITY_NO_TRADE';
    const reason = volCheck.reason || 'Unsafe market volatility — new entries blocked';
    pushLog('VOLATILITY_BLOCKED', regime, reason);
    pushLog('ENTRY_REJECTED', regime, reason);
    return {
      operatingRegime: regime,
      operatingRegimeLabel: SNAPBACK_V2_REGIME_LABELS[regime],
      pathway: 'NONE',
      direction: 'NEUTRAL',
      qualified: false,
      entryApproved: false,
      riskValidationPassed: false,
      countertrendBlocked: false,
      volatilityBlocked: true,
      strongTrendProtectionActive: adx14 >= 25,
      adx14,
      rsi14,
      atr14_5m: atr14,
      l3: input.l3,
      h3: input.h3,
      liquiditySweep: exhaust.sweep,
      displacement: exhaust.displacement,
      choch: exhaust.choch,
      divergence: exhaust.divergence,
      volatility: volCheck,
      invalidationStopLoss: null,
      stopDistancePct: null,
      blockReason: reason,
      entryValidationLabel: 'BLOCKED (VOLATILITY)',
      riskValidationLabel: 'BLOCKED (VOLATILITY)',
      logs,
    };
  }

  // Classify Operating Regime from ADX(14)
  // ADX < 18 -> REGIME A (RANGE REVERSAL)
  // 18 <= ADX < 25 -> REGIME C (TRANSITION / WAIT)
  // ADX >= 25 -> REGIME B (TREND EXHAUSTION + Strong Trend Protection)
  const operatingRegime: SnapbackV2OperatingRegime =
    adx14 < 18 ? 'RANGE_REVERSAL' : adx14 < 25 ? 'TRANSITION_WAIT' : 'TREND_EXHAUSTION';
  const strongTrendProtectionActive = adx14 >= 25;

  const safetyBuffer = Math.max(0.5 * atr14, entryRef * 0.0025);

  if (operatingRegime === 'RANGE_REVERSAL') {
    const dir = input.rangeReversal.direction;
    const qualified = Boolean(input.rangeReversal.filtersPassed);
    const stopPx = input.rangeReversal.stopLoss > 0 ? input.rangeReversal.stopLoss : null;
    const stopDistPct =
      stopPx && entryRef > 0 ? +((Math.abs(entryRef - stopPx) / entryRef) * 100).toFixed(3) : null;
    const riskOk =
      stopDistPct !== null &&
      stopDistPct > 0 &&
      stopDistPct <= maxStopDistancePct &&
      input.rangeReversal.rrAfterCostsPassed !== false;
    const approved = qualified && riskOk;
    const blockReason = approved
      ? null
      : !qualified
      ? input.rangeReversal.rejectionReasons[0] || 'Awaiting Range Reversal confirmations'
      : `Invalidation stop distance ${stopDistPct?.toFixed(2)}% exceeds risk limit (${maxStopDistancePct.toFixed(2)}%)`;

    if (qualified) {
      pushLog(
        'RANGE_REVERSAL_SIGNAL',
        operatingRegime,
        `Qualified ${dir} Range Reversal at ${input.rangeReversal.zoneMatched} (${input.rangeReversal.pattern}, RSI ${rsi14.toFixed(1)}, ADX ${adx14.toFixed(1)})`
      );
    }
    pushLog(
      approved ? 'ENTRY_APPROVED' : 'ENTRY_REJECTED',
      operatingRegime,
      approved
        ? `Range Reversal ${dir} approved (SL ${stopPx?.toFixed(2) ?? 'N/A'})`
        : blockReason || 'Range Reversal rejected'
    );

    return {
      operatingRegime,
      operatingRegimeLabel: SNAPBACK_V2_REGIME_LABELS[operatingRegime],
      pathway: qualified ? 'REGIME_A_RANGE_REVERSAL' : 'NONE',
      direction: dir,
      qualified,
      entryApproved: approved,
      riskValidationPassed: riskOk,
      countertrendBlocked: false,
      volatilityBlocked: false,
      strongTrendProtectionActive: false,
      adx14,
      rsi14,
      atr14_5m: atr14,
      l3: input.l3,
      h3: input.h3,
      liquiditySweep: exhaust.sweep,
      displacement: exhaust.displacement,
      choch: exhaust.choch,
      divergence: exhaust.divergence,
      volatility: volCheck,
      invalidationStopLoss: stopPx,
      stopDistancePct: stopDistPct,
      blockReason,
      entryValidationLabel: approved ? `QUALIFIED ${dir} (REGIME A)` : 'WAITING / BLOCKED',
      riskValidationLabel: riskOk ? 'RISK OK' : 'SL / R:R REJECTED',
      logs,
    };
  }

  // REGIME B (ADX >= 25) or REGIME C (18 <= ADX < 25)
  const dir: 'LONG' | 'SHORT' | 'NEUTRAL' =
    exhaust.direction === 'LONG' || exhaust.direction === 'SHORT' ? exhaust.direction : 'NEUTRAL';

  // Build actual structural invalidation SL beyond the confirmed sweep extreme + existing safety buffer
  let invalidationSl: number | null = null;
  let stopDistPct: number | null = null;
  if (exhaust.sweep.sweepExtreme !== null && dir !== 'NEUTRAL') {
    const rawSl =
      dir === 'LONG'
        ? exhaust.sweep.sweepExtreme - safetyBuffer
        : exhaust.sweep.sweepExtreme + safetyBuffer;
    invalidationSl = roundPx(Math.max(entryRef * 0.01, rawSl), entryRef);
    stopDistPct =
      entryRef > 0 ? +((Math.abs(entryRef - invalidationSl) / entryRef) * 100).toFixed(3) : null;
  }

  const riskOk =
    exhaust.qualified &&
    stopDistPct !== null &&
    stopDistPct > 0 &&
    stopDistPct <= maxStopDistancePct;

  const isCountertrendBlocked =
    strongTrendProtectionActive && !exhaust.qualified;

  if (exhaust.qualified) {
    pushLog(
      'TREND_EXHAUSTION_SIGNAL',
      operatingRegime,
      `Qualified ${dir} Trend Exhaustion (ADX ${adx14.toFixed(1)}, sweep ${exhaust.sweep.sweptLevel?.toFixed(2)}, displacement ${exhaust.displacement.bodyToAtrRatio.toFixed(2)}x ATR, CHoCH ${exhaust.choch.brokenLevel?.toFixed(2)}, ${exhaust.divergence.detail})`
    );
    const approved = riskOk;
    const blockReason = approved
      ? null
      : `Trend Exhaustion SL distance ${stopDistPct?.toFixed(2) ?? 'N/A'}% violates max risk cap (${maxStopDistancePct.toFixed(2)}%)`;
    pushLog(
      approved ? 'ENTRY_APPROVED' : 'ENTRY_REJECTED',
      operatingRegime,
      approved
        ? `Trend Exhaustion ${dir} approved (invalidation SL ${invalidationSl?.toFixed(2)})`
        : blockReason || 'Trend Exhaustion rejected by risk'
    );
    return {
      operatingRegime,
      operatingRegimeLabel: SNAPBACK_V2_REGIME_LABELS[operatingRegime],
      pathway: 'REGIME_B_TREND_EXHAUSTION',
      direction: dir,
      qualified: true,
      entryApproved: approved,
      riskValidationPassed: riskOk,
      countertrendBlocked: false,
      volatilityBlocked: false,
      strongTrendProtectionActive,
      adx14,
      rsi14,
      atr14_5m: atr14,
      l3: input.l3,
      h3: input.h3,
      liquiditySweep: exhaust.sweep,
      displacement: exhaust.displacement,
      choch: exhaust.choch,
      divergence: exhaust.divergence,
      volatility: volCheck,
      invalidationStopLoss: invalidationSl,
      stopDistancePct: stopDistPct,
      blockReason,
      entryValidationLabel: approved ? `QUALIFIED ${dir} (REGIME B)` : 'SL RISK REJECTED',
      riskValidationLabel: riskOk ? 'RISK OK' : 'SL EXCEEDS RISK CAP',
      logs,
    };
  }

  // Not qualified in Regime B or Regime C
  const blockReason = isCountertrendBlocked
    ? `Countertrend blocked (ADX ${adx14.toFixed(1)} >= 25): ${exhaust.missingSteps[0] || 'Requires liquidity sweep + displacement + CHoCH'}`
    : `Transition / Wait (ADX ${adx14.toFixed(1)} in 18–25): ${exhaust.missingSteps[0] || 'No fully qualified setup'}`;

  if (isCountertrendBlocked) {
    pushLog('COUNTERTREND_BLOCKED', operatingRegime, blockReason);
  } else {
    pushLog('TRANSITION_WAIT', operatingRegime, blockReason);
  }
  pushLog('ENTRY_REJECTED', operatingRegime, blockReason);

  return {
    operatingRegime,
    operatingRegimeLabel: SNAPBACK_V2_REGIME_LABELS[operatingRegime],
    pathway: 'NONE',
    direction: dir,
    qualified: false,
    entryApproved: false,
    riskValidationPassed: false,
    countertrendBlocked: isCountertrendBlocked,
    volatilityBlocked: false,
    strongTrendProtectionActive,
    adx14,
    rsi14,
    atr14_5m: atr14,
    l3: input.l3,
    h3: input.h3,
    liquiditySweep: exhaust.sweep,
    displacement: exhaust.displacement,
    choch: exhaust.choch,
    divergence: exhaust.divergence,
    volatility: volCheck,
    invalidationStopLoss: invalidationSl,
    stopDistancePct: stopDistPct,
    blockReason,
    entryValidationLabel: isCountertrendBlocked ? 'COUNTERTREND BLOCKED' : 'TRANSITION / WAIT',
    riskValidationLabel: 'NO ENTRY',
    logs,
  };
}

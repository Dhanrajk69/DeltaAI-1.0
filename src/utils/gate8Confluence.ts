import type { AiAnalysisResult, AiDirectionalBias, Gate8SniperTier } from '../types';

export type Gate8ConfluenceCode =
  | 'ALIGNED'
  | 'COUNTER_TREND_OVERRIDE'
  | 'COUNTER_TREND_BLOCKED'
  | 'NEUTRAL_BIAS_BLOCKED';

export interface Gate8EvaluationResult {
  passed: boolean;
  aiBias: AiDirectionalBias;
  sniperTier: Gate8SniperTier;
  signalDirection: 'LONG' | 'SHORT';
  allowCounterTrendScalps: boolean;
  isCounterTrendOverride: boolean;
  code: Gate8ConfluenceCode;
  statusLabel: string;
  reason: string;
}

/**
 * Resolves the authoritative AI directional bias ('BULLISH' | 'BEARISH' | 'NEUTRAL')
 * from the active AI analysis snapshot.
 */
export function resolveAiDirectionalBias(aiAnalysis?: AiAnalysisResult | null): AiDirectionalBias {
  if (!aiAnalysis) return 'NEUTRAL';

  const hasSentimentScores =
    aiAnalysis.sentiment &&
    Number.isFinite(Number(aiAnalysis.sentiment.bullishPercent)) &&
    Number.isFinite(Number(aiAnalysis.sentiment.bearishPercent));

  if (hasSentimentScores) {
    const bullPct = Number(aiAnalysis.sentiment.bullishPercent);
    const bearPct = Number(aiAnalysis.sentiment.bearishPercent);
    const spread = bullPct - bearPct;

    // Explicit sentiment dominance takes priority when clearly directional (>= 8% spread)
    if (spread >= 8) return 'BULLISH';
    if (spread <= -8) return 'BEARISH';
    // Tightly balanced sentiment (e.g. 46-54%) indicates a NEUTRAL ranging session
    return 'NEUTRAL';
  }

  const cardAction = String(aiAnalysis.tradeCard?.action || '').toUpperCase();
  if (cardAction === 'BUY_LONG' || cardAction === 'LONG' || cardAction === 'BUY' || cardAction === 'BULLISH') {
    return 'BULLISH';
  }
  if (cardAction === 'SELL_SHORT' || cardAction === 'SHORT' || cardAction === 'SELL' || cardAction === 'BEARISH') {
    return 'BEARISH';
  }

  return 'NEUTRAL';
}

export interface OptionalAiCommandConflictResult {
  aiBias: AiDirectionalBias;
  isUncachedOrNoTrade: boolean;
  isExplicitNoTrade: boolean;
  convictionScore: number;
  isLowConviction: boolean;
  isStrongOppositeConflict: boolean;
  reason: string;
}

/**
 * Evaluates AI Command Signal confluence:
 * - Blocks whenever AI Command Signal explicitly outputs 'No Trade' / 'NO_TRADE' / 'WAIT' / 'NEUTRAL'.
 * - Blocks whenever convictionScore < 75.
 * - Blocks whenever AI Command Signal expresses an opposite-direction bias.
 */
export function evaluateOptionalAiCommandConflict(
  aiAnalysis?: AiAnalysisResult | null,
  signalDirection: 'LONG' | 'SHORT' = 'LONG',
  minConvictionScore: number = 75
): OptionalAiCommandConflictResult {
  if (!aiAnalysis) {
    return {
      aiBias: 'NEUTRAL',
      isUncachedOrNoTrade: true,
      isExplicitNoTrade: false,
      convictionScore: 0,
      isLowConviction: false,
      isStrongOppositeConflict: false,
      reason: 'AI Command Signal awaiting refresh — server conviction >= 75 required',
    };
  }

  const rawAction = String(aiAnalysis.tradeCard?.action || '').trim().toUpperCase();
  const isNoTradeAction =
    !rawAction ||
    rawAction === 'NO_TRADE' ||
    rawAction === 'NO TRADE' ||
    rawAction === 'WAIT' ||
    rawAction === 'HOLD' ||
    rawAction === 'NEUTRAL' ||
    rawAction === 'STANDBY';

  const bullPct = Number(aiAnalysis.sentiment?.bullishPercent);
  const bearPct = Number(aiAnalysis.sentiment?.bearishPercent);
  const hasSentiment = Number.isFinite(bullPct) && Number.isFinite(bearPct);
  const spread = hasSentiment ? bullPct - bearPct : 0;
  const cardConfidence = Number(aiAnalysis.confidenceScore ?? 0);
  const aiBias = resolveAiDirectionalBias(aiAnalysis);

  if (isNoTradeAction) {
    return {
      aiBias: 'NEUTRAL',
      isUncachedOrNoTrade: true,
      isExplicitNoTrade: true,
      convictionScore: cardConfidence,
      isLowConviction: cardConfidence < minConvictionScore,
      isStrongOppositeConflict: false,
      reason: `BLOCKED: AI Command Signal outputs 'No Trade' (conviction ${cardConfidence}/100)`,
    };
  }

  const isLowConviction = Number.isFinite(cardConfidence) && cardConfidence > 0 && cardConfidence < minConvictionScore;

  const isOppositeBull = signalDirection === 'SHORT' && aiBias === 'BULLISH';
  const isOppositeBear = signalDirection === 'LONG' && aiBias === 'BEARISH';

  const oppositeCard =
    (signalDirection === 'SHORT' && (rawAction === 'BUY_LONG' || rawAction === 'LONG' || rawAction === 'BUY')) ||
    (signalDirection === 'LONG' && (rawAction === 'SELL_SHORT' || rawAction === 'SHORT' || rawAction === 'SELL'));
  const strongOppositeSentiment =
    (isOppositeBull && spread >= 12) || (isOppositeBear && spread <= -12);

  const isStrongOppositeConflict = oppositeCard || strongOppositeSentiment;

  return {
    aiBias,
    isUncachedOrNoTrade: aiBias === 'NEUTRAL',
    isExplicitNoTrade: false,
    convictionScore: cardConfidence,
    isLowConviction,
    isStrongOppositeConflict,
    reason: isStrongOppositeConflict
      ? `BLOCKED: AI Command Signal conflict (${aiBias} vs ${signalDirection})`
      : isLowConviction
      ? `BLOCKED: AI Command Conviction ${cardConfidence} < ${minConvictionScore} required`
      : `AI Command Confluence Verified (${aiBias} · Conviction ${cardConfidence}/100)`,
  };
}

/**
 * Gate #8: Strict AI Command Signal Confluence Gate Evaluator.
 * - Requires convictionScore >= 75 (minConvictionScore) AND blocks automated perpetual entries
 *   whenever AI Command Signal outputs 'No Trade' or conflicts with trade direction.
 */
export function evaluateGate8DirectionalConfluence(params: {
  signalDirection: 'LONG' | 'SHORT';
  aiBias: AiDirectionalBias;
  sniperTier: Gate8SniperTier;
  allowCounterTrendScalps: boolean;
  aiMatrixScore?: number;
  sevenGatesPassed?: boolean;
  isStrongOppositeConflict?: boolean;
  isExplicitNoTrade?: boolean;
  convictionScore?: number;
  minConvictionScore?: number;
}): Gate8EvaluationResult {
  const {
    signalDirection,
    aiBias,
    sniperTier,
    allowCounterTrendScalps,
    isExplicitNoTrade,
    convictionScore,
    minConvictionScore = 75,
  } = params;

  // Hard Rule: NEVER enter when AI Command Signal outputs 'No Trade'
  if (isExplicitNoTrade) {
    return {
      passed: false,
      aiBias: 'NEUTRAL',
      sniperTier,
      signalDirection,
      allowCounterTrendScalps,
      isCounterTrendOverride: false,
      code: 'NEUTRAL_BIAS_BLOCKED',
      statusLabel: 'AI Command Gate: BLOCKED (AI = NO TRADE)',
      reason: "Gate #8 Blocked: AI Command Signal outputs 'No Trade' — perpetual auto-entries disabled",
    };
  }

  // Hard Rule: Require convictionScore >= 75
  if (typeof convictionScore === 'number' && Number.isFinite(convictionScore) && convictionScore > 0 && convictionScore < minConvictionScore) {
    return {
      passed: false,
      aiBias,
      sniperTier,
      signalDirection,
      allowCounterTrendScalps,
      isCounterTrendOverride: false,
      code: 'NEUTRAL_BIAS_BLOCKED',
      statusLabel: `AI Command Gate: BLOCKED (Conviction ${Math.round(convictionScore)} < ${minConvictionScore})`,
      reason: `Gate #8 Blocked: Conviction score ${Math.round(convictionScore)}/100 is below minimum ${minConvictionScore} threshold`,
    };
  }

  // Evaluate natural alignment
  if (aiBias === 'BEARISH') {
    if (signalDirection === 'SHORT') {
      return {
        passed: true,
        aiBias,
        sniperTier,
        signalDirection,
        allowCounterTrendScalps,
        isCounterTrendOverride: false,
        code: 'ALIGNED',
        statusLabel: 'AI Command Gate: ALIGNED (SHORT = BEARISH)',
        reason: 'Gate #8 Aligned: SHORT matches BEARISH AI Command Signal (>=75 conviction)',
      };
    }

    if (allowCounterTrendScalps) {
      return {
        passed: true,
        aiBias,
        sniperTier,
        signalDirection,
        allowCounterTrendScalps,
        isCounterTrendOverride: true,
        code: 'COUNTER_TREND_OVERRIDE',
        statusLabel: 'AI Command Gate: ALIGNED (COUNTER-TREND OVERRIDE · LONG)',
        reason: '[COUNTER-TREND OVERRIDE] LONG scalp permitted against BEARISH AI Bias',
      };
    }

    return {
      passed: false,
      aiBias,
      sniperTier,
      signalDirection,
      allowCounterTrendScalps,
      isCounterTrendOverride: false,
      code: 'COUNTER_TREND_BLOCKED',
      statusLabel: 'AI Command Gate: BLOCKED (LONG vs BEARISH AI)',
      reason: 'Gate #8 Blocked: BEARISH AI Command Signal — LONG Entries Disabled',
    };
  }

  if (aiBias === 'BULLISH') {
    if (signalDirection === 'LONG') {
      return {
        passed: true,
        aiBias,
        sniperTier,
        signalDirection,
        allowCounterTrendScalps,
        isCounterTrendOverride: false,
        code: 'ALIGNED',
        statusLabel: 'AI Command Gate: ALIGNED (LONG = BULLISH)',
        reason: 'Gate #8 Aligned: LONG matches BULLISH AI Command Signal (>=75 conviction)',
      };
    }

    if (allowCounterTrendScalps) {
      return {
        passed: true,
        aiBias,
        sniperTier,
        signalDirection,
        allowCounterTrendScalps,
        isCounterTrendOverride: true,
        code: 'COUNTER_TREND_OVERRIDE',
        statusLabel: 'AI Command Gate: ALIGNED (COUNTER-TREND OVERRIDE · SHORT)',
        reason: '[COUNTER-TREND OVERRIDE] SHORT scalp permitted against BULLISH AI Bias',
      };
    }

    return {
      passed: false,
      aiBias,
      sniperTier,
      signalDirection,
      allowCounterTrendScalps,
      isCounterTrendOverride: false,
      code: 'COUNTER_TREND_BLOCKED',
      statusLabel: 'AI Command Gate: BLOCKED (SHORT vs BULLISH AI)',
      reason: 'Gate #8 Blocked: BULLISH AI Command Signal — SHORT Entries Disabled',
    };
  }

  // aiBias === 'NEUTRAL' (No Trade or neutral range) -> BLOCKED strictly
  return {
    passed: false,
    aiBias,
    sniperTier,
    signalDirection,
    allowCounterTrendScalps,
    isCounterTrendOverride: false,
    code: 'NEUTRAL_BIAS_BLOCKED',
    statusLabel: 'AI Command Gate: BLOCKED (AI = NO TRADE / NEUTRAL)',
    reason: 'Gate #8 Blocked: AI Command Signal is NEUTRAL / No Trade — perpetual auto-entry vetoed',
  };
}

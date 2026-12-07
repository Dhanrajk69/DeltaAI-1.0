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

/**
 * Gate #8: Directional Confluence Gate Evaluator.
 * - allowCounterTrendScalps === false (default):
 *   - BEARISH: only SHORT permitted; LONG blocked (COUNTER_TREND_BLOCKED).
 *   - BULLISH: only LONG permitted; SHORT blocked (COUNTER_TREND_BLOCKED).
 *   - NEUTRAL:
 *       - MICRO_15: permitted in either direction provided other 7 gates pass.
 *       - STANDARD_50: blocked (NEUTRAL_BIAS_BLOCKED).
 * - allowCounterTrendScalps === true:
 *   - Permitted across all tiers with COUNTER_TREND_OVERRIDE flagged when overriding a block.
 */
export function evaluateGate8DirectionalConfluence(params: {
  signalDirection: 'LONG' | 'SHORT';
  aiBias: AiDirectionalBias;
  sniperTier: Gate8SniperTier;
  allowCounterTrendScalps: boolean;
}): Gate8EvaluationResult {
  const { signalDirection, aiBias, sniperTier, allowCounterTrendScalps } = params;

  // Evaluate natural (non-override) alignment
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
        statusLabel: 'AI Bias Gate: ALIGNED (SHORT = BEARISH)',
        reason: 'Gate #8 Aligned: SHORT matches BEARISH AI Bias',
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
        statusLabel: 'AI Bias Gate: ALIGNED (COUNTER-TREND OVERRIDE · LONG)',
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
      statusLabel: 'AI Bias Gate: BLOCKED (LONG vs BEARISH AI VIEW)',
      reason: 'Gate #8 Blocked: AI Bias is BEARISH — LONG Entries Disabled',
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
        statusLabel: 'AI Bias Gate: ALIGNED (LONG = BULLISH)',
        reason: 'Gate #8 Aligned: LONG matches BULLISH AI Bias',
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
        statusLabel: 'AI Bias Gate: ALIGNED (COUNTER-TREND OVERRIDE · SHORT)',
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
      statusLabel: 'AI Bias Gate: BLOCKED (SHORT vs BULLISH AI VIEW)',
      reason: 'Gate #8 Blocked: AI Bias is BULLISH — SHORT Entries Disabled',
    };
  }

  // aiBias === 'NEUTRAL'
  if (sniperTier === 'MICRO_15') {
    return {
      passed: true,
      aiBias,
      sniperTier,
      signalDirection,
      allowCounterTrendScalps,
      isCounterTrendOverride: false,
      code: 'ALIGNED',
      statusLabel: 'AI Bias Gate: ALIGNED (NEUTRAL · $15 MICRO SCALP)',
      reason: 'Gate #8 Aligned: NEUTRAL Range — $15 Micro Scalp Permitted',
    };
  }

  // aiBias === 'NEUTRAL' && sniperTier === 'STANDARD_50'
  if (allowCounterTrendScalps) {
    return {
      passed: true,
      aiBias,
      sniperTier,
      signalDirection,
      allowCounterTrendScalps,
      isCounterTrendOverride: true,
      code: 'COUNTER_TREND_OVERRIDE',
      statusLabel: 'AI Bias Gate: ALIGNED (COUNTER-TREND OVERRIDE · $50 STD)',
      reason: '[COUNTER-TREND OVERRIDE] $50 Standard scalp permitted in NEUTRAL session',
    };
  }

  return {
    passed: false,
    aiBias,
    sniperTier,
    signalDirection,
    allowCounterTrendScalps,
    isCounterTrendOverride: false,
    code: 'NEUTRAL_BIAS_BLOCKED',
    statusLabel: 'AI Bias Gate: BLOCKED (NEUTRAL · $50 STD PAUSED)',
    reason: 'Gate #8 Blocked: AI Bias is NEUTRAL — $50 Standard Waiting for Directional Bias',
  };
}

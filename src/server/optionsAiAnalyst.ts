import { GoogleGenAI } from '@google/genai';
import type {
  OptionStrategyPosition,
  OptionsAiAnalystReport,
  OptionsGreeksReport,
  OptionsLiquidityQualityReport,
  OptionsPayoffMetrics,
} from '../types';

export interface AnalyzeOptionsStrategyParams {
  strategyName: string;
  underlying: string;
  spotPrice: number;
  position?: OptionStrategyPosition | null;
  payoffMetrics?: OptionsPayoffMetrics | null;
  greeksReport?: OptionsGreeksReport | null;
  liquidityReport?: OptionsLiquidityQualityReport | null;
  hoursToExpiry?: number | null;
  resolvedExpiryMode?: '0-DTE' | '2-DTE';
  apiKeyOverride?: string | null;
}

/**
 * Strictly Advisory AI Options Analyst (Module 12).
 * Hardcoded safeguards:
 * - canExecuteTrade: false
 * - canOverrideRiskLimits: false
 * - canModifyOrRemoveSl: false (NO leg SL)
 * - canOverrideExpiryRule: false
 * - canOverrideProfitFormula: false
 */
export async function analyzeOptionsStrategyWithAi(
  params: AnalyzeOptionsStrategyParams
): Promise<OptionsAiAnalystReport> {
  const nowMs = Date.now();
  const pm = params.payoffMetrics;
  const gr = params.greeksReport;
  const lr = params.liquidityReport;

  const facts: string[] = [
    `Strategy: ${params.strategyName} on ${params.underlying} (Spot $${params.spotPrice.toLocaleString('en-US')})`,
    `Policy Guardrails: No individual-leg Stop Loss · Single Active Strategy Lock (1/1) · ${params.resolvedExpiryMode || '0-DTE/2-DTE (<12h rollover)'} rule active.`,
  ];
  if (pm) {
    facts.push(
      `Net Cashflow: ${pm.isNetCredit ? 'Credit' : 'Debit'} $${Math.abs(pm.netDebitOrCreditUsd).toFixed(2)} | Entry Fees: $${pm.entryFeesUsd.toFixed(2)} | Breakevens: ${pm.breakevens.length > 0 ? pm.breakevens.map((b) => `$${b.toFixed(0)}`).join(', ') : 'N/A'}`
    );
    facts.push(
      pm.isMaxProfitBounded && pm.maxPossibleNetProfitUsd !== null
        ? `Bounded Max Possible Net Profit: $${pm.maxPossibleNetProfitUsd.toFixed(2)} -> ${pm.configuredTargetPct}% Target = $${pm.configuredTargetUsd?.toFixed(2) ?? 'N/A'}`
        : `Unbounded Max Profit Strategy: 50% of Max Profit is NOT APPLICABLE (Basis: ${pm.targetBasis}${pm.configuredTargetUsd ? ` = $${pm.configuredTargetUsd.toFixed(2)}` : ''}).`
    );
  }
  if (gr) {
    facts.push(
      `Greeks [${gr.dataConfidence}]: Net Δ=${gr.netDelta ?? 'MISSING'}, Γ=${gr.netGamma ?? 'MISSING'}, Θ=${gr.netTheta ?? 'MISSING'}/day, ν=${gr.netVega ?? 'MISSING'}/1% IV`
    );
  }
  if (lr) {
    facts.push(
      `Vol & Liquidity: Mean IV ${lr.meanIvPct ?? 'N/A'}% | HV ${lr.historicalVolPct ?? 'N/A'}% | Max Spread ${lr.maxSpreadPct}% | Regime ${lr.regime}`
    );
  }

  const estimates: string[] = [];
  if (pm) {
    estimates.push(
      `Estimated Exit Cost (Spread + Taker Fee + 18% GST): $${pm.estimatedExitFeesUsd.toFixed(2)} | Estimated Current Net P&L: $${pm.estimatedNetPnlUsd.toFixed(2)} (Realized Net: $${pm.realizedNetPnlUsd.toFixed(2)})`
    );
  }
  if (gr?.hasEstimatedGreeks) {
    estimates.push(
      `Black-Scholes theoretical Greeks were computed where exchange Greeks were unavailable.`
    );
  }

  const assumptions: string[] = [
    `Coordinated all-leg reduce_only exit executes at current bid/ask liquidity with ~1.5% marketable slippage tolerance.`,
    `Expiry remains anchored to Delta Exchange India 12:00 UTC (17:30 IST) settlement.`,
  ];

  const recommendations: string[] = [];
  const riskWarnings: string[] = [];

  if (lr?.warnings?.length) riskWarnings.push(...lr.warnings);
  if (lr?.blockReasons?.length) riskWarnings.push(...lr.blockReasons);
  if (gr?.hasMissingGreeks) {
    riskWarnings.push(`Missing live Greeks inputs on legs: ${gr.missingGreeksLegs.join(', ')}`);
  }
  if (pm && !pm.isMaxLossBounded) {
    riskWarnings.push('UNDEFINED RISK: Strategy contains unhedged short upside exposure — monitor margin ceiling continuously.');
  }
  if (pm?.requiresAlternativeTargetBasis) {
    recommendations.push('Select an explicit alternative target basis (Fixed USD, Premium ROI %, or Margin ROI %) before activation.');
  } else if (pm?.isProfitTargetReached) {
    recommendations.push('Combined net profit target reached — trigger coordinated all-leg exit immediately.');
  } else if (lr && lr.regime === 'IV_CRUSH_RISK') {
    recommendations.push('Elevated IV relative to HV near expiry favors defined-risk credit structures over long premium.');
  } else {
    recommendations.push('Maintain coordinated basket monitoring; hold until +50% strategy target hits or expiry settlement.');
  }

  const geminiKey = params.apiKeyOverride || process.env.GEMINI_API_KEY;
  if (geminiKey) {
    try {
      const ai = new GoogleGenAI({ apiKey: geminiKey });
      const prompt = [
        'You are the DeltaAI Advisory Options Strategist. You CANNOT execute orders, modify risk caps, add per-leg stop-losses, or override the 12h expiry rule or 50%-of-max-profit rule.',
        'Analyze these factual metrics and return JSON with arrays `recommendations` (max 3 concise items) and `riskWarnings` (max 3 concise items):',
        JSON.stringify({
          strategyName: params.strategyName,
          underlying: params.underlying,
          spotPrice: params.spotPrice,
          hoursToExpiry: params.hoursToExpiry,
          payoff: pm
            ? {
                isMaxProfitBounded: pm.isMaxProfitBounded,
                maxPossibleNetProfitUsd: pm.maxPossibleNetProfitUsd,
                maxDefinedLossUsd: pm.maxDefinedLossUsd,
                configuredTargetUsd: pm.configuredTargetUsd,
                estimatedNetPnlUsd: pm.estimatedNetPnlUsd,
                marginUtilizationPct: pm.marginUtilizationPct,
              }
            : null,
          greeks: gr
            ? {
                netDelta: gr.netDelta,
                netTheta: gr.netTheta,
                netVega: gr.netVega,
                dataConfidence: gr.dataConfidence,
              }
            : null,
          liquidity: lr
            ? {
                regime: lr.regime,
                meanIvPct: lr.meanIvPct,
                historicalVolPct: lr.historicalVolPct,
                maxSpreadPct: lr.maxSpreadPct,
              }
            : null,
        }),
      ].join('\n');

      const resp = await ai.models.generateContent({
        model: 'gemini-2.5-flash',
        contents: prompt,
        config: { responseMimeType: 'application/json' },
      });
      const text = resp.text?.trim();
      if (text) {
        const parsed = JSON.parse(text);
        if (Array.isArray(parsed?.recommendations) && parsed.recommendations.length > 0) {
          return {
            generatedAt: nowMs,
            engine: 'GEMINI_ADVISORY',
            advisoryOnly: true,
            canExecuteTrade: false,
            canOverrideRiskLimits: false,
            canModifyOrRemoveSl: false,
            canOverrideExpiryRule: false,
            canOverrideProfitFormula: false,
            strategyName: params.strategyName,
            facts,
            estimates,
            assumptions,
            recommendations: parsed.recommendations.map(String).slice(0, 4),
            riskWarnings: Array.isArray(parsed?.riskWarnings)
              ? Array.from(new Set([...riskWarnings, ...parsed.riskWarnings.map(String)])).slice(0, 5)
              : riskWarnings,
          };
        }
      }
    } catch {
      // Deterministic advisory fallback runs transparently below
    }
  }

  return {
    generatedAt: nowMs,
    engine: 'DETERMINISTIC_FALLBACK',
    advisoryOnly: true,
    canExecuteTrade: false,
    canOverrideRiskLimits: false,
    canModifyOrRemoveSl: false,
    canOverrideExpiryRule: false,
    canOverrideProfitFormula: false,
    strategyName: params.strategyName,
    facts,
    estimates,
    assumptions,
    recommendations,
    riskWarnings,
  };
}

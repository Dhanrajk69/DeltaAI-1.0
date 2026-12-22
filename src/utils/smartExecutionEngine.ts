export type SmartExecutionAction =
  | 'POST_ONLY_LIMIT'
  | 'LIMIT'
  | 'MARKET_FALLBACK'
  | 'REJECT_EXECUTION';

export interface SmartExecutionInput {
  symbol: string;
  side: 'LONG' | 'SHORT';
  referencePrice: number;
  bestBid: number;
  bestAsk: number;
  bidDepthUsd: number;
  askDepthUsd: number;
  orderNotionalUsd: number;
  expectedSlippagePct?: number;
  makerFeeRate?: number;
  takerFeeRate?: number;
  volatilityRegime?: 'COMPRESSED' | 'NORMAL' | 'ELEVATED' | 'EXTREME';
  latencyMs?: number;
  originalSetupValid: boolean;
  orderTtlExpired?: boolean;
  setupInvalidated?: boolean;
  remainingRewardToRisk: number;
  minRewardToRisk?: number;
  maxSpreadPct?: number;
  maxSlippagePct?: number;
  isSmcFvgStrategy?: boolean;
  isPriceNearFvgCe?: boolean;
  allowMarketFallback?: boolean;
}

export interface SmartExecutionDecision {
  action: SmartExecutionAction;
  symbol: string;
  side: 'LONG' | 'SHORT';
  orderType: 'limit_order' | 'market_order' | 'rejected';
  postOnly: boolean;
  limitPrice: number | null;
  spreadPct: number;
  spreadBps: number;
  expectedSlippagePct: number;
  expectedTotalCostPct: number;
  estimatedPartialFillProb: number;
  marketFallbackPermitted: boolean;
  marketFallbackBlockedReason: string | null;
  reason: string;
}

export function evaluateSmartExecution(input: SmartExecutionInput): SmartExecutionDecision {
  const ref = Math.max(1e-9, Number(input.referencePrice || 0));
  const bid = Number(input.bestBid || ref);
  const ask = Number(input.bestAsk || ref);
  const spreadAbs = Math.max(0, ask - bid);
  const spreadPct = +(spreadAbs / ref).toFixed(6);
  const spreadBps = +(spreadPct * 10_000).toFixed(2);

  const relevantDepth = input.side === 'LONG' ? Math.max(0, input.askDepthUsd) : Math.max(0, input.bidDepthUsd);
  const depthRatio = relevantDepth > 0 ? input.orderNotionalUsd / relevantDepth : 1;
  const modeledSlippage =
    typeof input.expectedSlippagePct === 'number' && Number.isFinite(input.expectedSlippagePct)
      ? input.expectedSlippagePct
      : Math.min(0.01, Math.max(spreadPct * 0.5, depthRatio * 0.002));
  const expectedSlippagePct = +modeledSlippage.toFixed(6);

  const makerFee = Number(input.makerFeeRate ?? 0.0002);
  const takerFee = Number(input.takerFeeRate ?? 0.0005);
  const maxSpread = Number(input.maxSpreadPct ?? 0.0006);
  const maxSlippage = Number(input.maxSlippagePct ?? 0.001);
  const minRr = Number(input.minRewardToRisk ?? 1.5);
  const latencyMs = Number(input.latencyMs ?? 120);

  let fallbackBlockedReason: string | null = null;
  if (!input.originalSetupValid || input.setupInvalidated) {
    fallbackBlockedReason = 'Original strategy setup is invalidated; Market fallback blocked.';
  } else if (input.orderTtlExpired) {
    fallbackBlockedReason = 'Order TTL expired; Market fallback blocked to prevent stale execution.';
  } else if (input.isSmcFvgStrategy && input.isPriceNearFvgCe === false) {
    fallbackBlockedReason = 'SMC FVG no-chase rule: price moved away from 50% CE retest zone.';
  } else if (spreadPct > maxSpread) {
    fallbackBlockedReason = `Spread ${(spreadPct * 100).toFixed(3)}% exceeds max ${(maxSpread * 100).toFixed(3)}%.`;
  } else if (expectedSlippagePct > maxSlippage) {
    fallbackBlockedReason = `Expected slippage ${(expectedSlippagePct * 100).toFixed(3)}% exceeds max ${(maxSlippage * 100).toFixed(3)}%.`;
  } else if (input.remainingRewardToRisk < minRr) {
    fallbackBlockedReason = `Remaining R:R ${input.remainingRewardToRisk.toFixed(2)} below minimum ${minRr.toFixed(2)}.`;
  }

  const partialFillProb = +Math.min(
    0.95,
    Math.max(0.05, depthRatio * 0.45 + (input.volatilityRegime === 'EXTREME' ? 0.25 : 0.08))
  ).toFixed(2);

  if (!input.originalSetupValid || input.setupInvalidated || input.orderTtlExpired || (input.isSmcFvgStrategy && input.isPriceNearFvgCe === false)) {
    return {
      action: 'REJECT_EXECUTION',
      symbol: input.symbol,
      side: input.side,
      orderType: 'rejected',
      postOnly: false,
      limitPrice: null,
      spreadPct,
      spreadBps,
      expectedSlippagePct,
      expectedTotalCostPct: +(takerFee + expectedSlippagePct).toFixed(6),
      estimatedPartialFillProb: partialFillProb,
      marketFallbackPermitted: false,
      marketFallbackBlockedReason: fallbackBlockedReason,
      reason: fallbackBlockedReason || 'Execution rejected by setup/expiry validation.',
    };
  }

  if (spreadPct > maxSpread * 1.5 || relevantDepth < input.orderNotionalUsd * 0.5) {
    return {
      action: 'REJECT_EXECUTION',
      symbol: input.symbol,
      side: input.side,
      orderType: 'rejected',
      postOnly: false,
      limitPrice: null,
      spreadPct,
      spreadBps,
      expectedSlippagePct,
      expectedTotalCostPct: +(takerFee + expectedSlippagePct).toFixed(6),
      estimatedPartialFillProb: partialFillProb,
      marketFallbackPermitted: false,
      marketFallbackBlockedReason: fallbackBlockedReason || 'Insufficient orderbook liquidity vs order notional.',
      reason: `Rejected: thin depth ($${relevantDepth.toFixed(0)}) or wide spread (${spreadBps} bps).`,
    };
  }

  const canUseMarketFallback = Boolean(input.allowMarketFallback) && fallbackBlockedReason === null && latencyMs <= 1200;
  if (canUseMarketFallback && (input.volatilityRegime === 'ELEVATED' || spreadBps <= 2.5)) {
    return {
      action: 'MARKET_FALLBACK',
      symbol: input.symbol,
      side: input.side,
      orderType: 'market_order',
      postOnly: false,
      limitPrice: null,
      spreadPct,
      spreadBps,
      expectedSlippagePct,
      expectedTotalCostPct: +(takerFee * 2 + expectedSlippagePct).toFixed(6),
      estimatedPartialFillProb: 0.04,
      marketFallbackPermitted: true,
      marketFallbackBlockedReason: null,
      reason: `Controlled Market fallback approved (spread ${spreadBps} bps, slippage ${(expectedSlippagePct * 100).toFixed(3)}%, R:R ${input.remainingRewardToRisk.toFixed(2)}).`,
    };
  }

  const passivePostOnly = input.volatilityRegime !== 'EXTREME' && latencyMs < 800;
  const limitPrice = input.side === 'LONG' ? bid : ask;
  const feeAssumption = passivePostOnly ? makerFee + takerFee : takerFee * 2;

  return {
    action: passivePostOnly ? 'POST_ONLY_LIMIT' : 'LIMIT',
    symbol: input.symbol,
    side: input.side,
    orderType: 'limit_order',
    postOnly: passivePostOnly,
    limitPrice,
    spreadPct,
    spreadBps,
    expectedSlippagePct: passivePostOnly ? 0 : expectedSlippagePct,
    expectedTotalCostPct: +(feeAssumption + (passivePostOnly ? 0 : expectedSlippagePct)).toFixed(6),
    estimatedPartialFillProb: partialFillProb,
    marketFallbackPermitted: fallbackBlockedReason === null,
    marketFallbackBlockedReason: fallbackBlockedReason,
    reason: passivePostOnly
      ? `Post-Only limit staged at $${limitPrice} to capture maker rebate (${spreadBps} bps spread).`
      : `Controlled limit order staged at $${limitPrice}${fallbackBlockedReason ? ` (${fallbackBlockedReason})` : ''}.`,
  };
}

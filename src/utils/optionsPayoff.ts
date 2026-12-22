import { deriveDualCurrencyPnl, getPnlSentiment } from './formatters';
import { calculateUsedMargin } from './margin';
import { DELTA_MAKER_FEE_RATE, DELTA_TAKER_FEE_RATE, DELTA_GST_RATE } from './pairSpecs';

/**
 * Standard Abramowitz and Stegun Cumulative Normal Distribution approximation
 * High numerical precision (~7.5e-8 max error).
 */
export function cumulativeNormalDistribution(x: number): number {
  if (Number.isNaN(x)) return 0.5;
  const b1 = 0.319381530;
  const b2 = -0.356563782;
  const b3 = 1.781477937;
  const b4 = -1.821255978;
  const b5 = 1.330274429;
  const p = 0.2316419;
  const c = 0.3989422804014327; // 1 / sqrt(2 * PI)

  if (x >= 0) {
    const t = 1.0 / (1.0 + p * x);
    return 1.0 - c * Math.exp((-x * x) / 2.0) * t * (t * (t * (t * (t * b5 + b4) + b3) + b2) + b1);
  } else {
    const t = 1.0 / (1.0 - p * x);
    return c * Math.exp((-x * x) / 2.0) * t * (t * (t * (t * (t * b5 + b4) + b3) + b2) + b1);
  }
}

export interface BlackScholesParams {
  type: 'CALL' | 'PUT';
  spot: number;
  strike: number;
  timeToExpiryYears: number; // in years (e.g. DTE / 365)
  iv?: number; // implied volatility as decimal, e.g. 0.55 for 55%
  riskFreeRate?: number; // default 0.05 (5%)
}

/**
 * Calculates theoretical Black-Scholes European option mark price.
 */
export function calculateBlackScholesPrice(params: BlackScholesParams): number {
  const S = Math.max(0.0001, Number(params.spot) || 0);
  const K = Math.max(0.0001, Number(params.strike) || 0);
  const T = Math.max(0.00001, Number(params.timeToExpiryYears) || 0.0001);
  const sigma = Math.max(0.01, Math.min(5.0, Number(params.iv) || 0.55));
  const r = Number.isFinite(params.riskFreeRate) ? Number(params.riskFreeRate) : 0.05;

  const sqrtT = Math.sqrt(T);
  const d1 = (Math.log(S / K) + (r + (sigma * sigma) / 2) * T) / (sigma * sqrtT);
  const d2 = d1 - sigma * sqrtT;

  if (params.type === 'CALL') {
    const callPrice = S * cumulativeNormalDistribution(d1) - K * Math.exp(-r * T) * cumulativeNormalDistribution(d2);
    return Math.max(0, +callPrice.toFixed(2));
  } else {
    const putPrice = K * Math.exp(-r * T) * cumulativeNormalDistribution(-d2) - S * cumulativeNormalDistribution(-d1);
    return Math.max(0, +putPrice.toFixed(2));
  }
}

export type ExpiryHorizon = 'BEFORE_EXPIRY' | 'AT_EXPIRY';

export interface LegProjectedUpnlParams {
  type: 'CALL' | 'PUT' | string;
  side: 'BUY' | 'SELL' | 'LONG' | 'SHORT' | string;
  strike: number;
  entryPremium: number;
  contracts: number;
  contractValue?: number;
  targetSpot: number;
  daysToExpiry?: number;
  iv?: number; // decimal (0.55 = 55%) or percent (55 = 55%)
  includeFees?: boolean;
  horizon?: ExpiryHorizon;
  underlyingPrice?: number;
  leverage?: number;
  usedMarginUsd?: number;
}

export interface LegProjectedUpnlResult {
  projectedMark: number;
  grossUpnlUsd: number;
  estimatedFeesUsd: number;
  netUpnlUsd: number;
  netUpnlInr: number;
  usedMarginUsd: number;
  romPct: number;
  intrinsicValue: number;
  extrinsicValue: number;
  dualCurrency: ReturnType<typeof deriveDualCurrencyPnl>;
  sentiment: ReturnType<typeof getPnlSentiment>;
}

/**
 * Calculates projected Unrealized PnL (uPnL) and ROM for an options leg given a simulated target spot price
 * and horizon (Current DTE with Black-Scholes vs At Expiry with 0 DTE intrinsic payoff).
 */
export function calculateLegProjectedUpnl(params: LegProjectedUpnlParams): LegProjectedUpnlResult {
  const rawType = String(params.type || 'CALL').toUpperCase();
  const optionType: 'CALL' | 'PUT' = rawType.includes('PUT') ? 'PUT' : 'CALL';

  const rawSide = String(params.side || 'BUY').toUpperCase();
  const isLong = rawSide === 'BUY' || rawSide === 'LONG';

  const strike = Math.max(1, Number(params.strike) || 1);
  const entryPremium = Math.max(0, Number(params.entryPremium) || 0);
  const contracts = Math.max(1, Math.round(Number(params.contracts) || 1));
  const contractValue = Math.max(0.0001, Number(params.contractValue) || 0.001);
  const targetSpot = Math.max(0.01, Number(params.targetSpot) || strike);
  const horizon = params.horizon || 'BEFORE_EXPIRY';

  // Normalize IV (if passed as 55 instead of 0.55, divide by 100)
  let iv = Number(params.iv) || 0.55;
  if (iv > 1.5) iv = iv / 100;
  if (iv <= 0) iv = 0.55;

  const rawDte = Number(params.daysToExpiry);
  const dte = Number.isFinite(rawDte) && rawDte >= 0 ? rawDte : 1.0;

  // 1. Calculate projected mark price
  let projectedMark = 0;
  const intrinsic =
    optionType === 'CALL'
      ? Math.max(0, targetSpot - strike)
      : Math.max(0, strike - targetSpot);

  if (horizon === 'AT_EXPIRY' || dte <= 0.001) {
    projectedMark = +intrinsic.toFixed(2);
  } else {
    projectedMark = calculateBlackScholesPrice({
      type: optionType,
      spot: targetSpot,
      strike,
      timeToExpiryYears: Math.max(0.0001, dte / 365),
      iv,
      riskFreeRate: 0.05,
    });
  }

  const extrinsic = Math.max(0, projectedMark - intrinsic);

  // 2. Gross uPnL per coin & total
  const diffPerCoin = isLong
    ? projectedMark - entryPremium
    : entryPremium - projectedMark;

  const totalCoinQty = contracts * contractValue;
  const grossUpnlUsd = +(diffPerCoin * totalCoinQty).toFixed(2);

  // 3. Fee drag (Maker entry + Maker/Taker exit + 18% GST)
  let estimatedFeesUsd = 0;
  if (params.includeFees !== false) {
    // Delta Exchange Options fee: 0.02% (maker) / 0.059% (taker) on underlying notional or premium
    // Using maker rate 0.02% + 18% GST on entry, taker 0.059% + 18% GST on projected exit
    const entryFeePerCoin = entryPremium * DELTA_MAKER_FEE_RATE * (1 + DELTA_GST_RATE);
    const exitFeePerCoin = projectedMark * DELTA_TAKER_FEE_RATE * (1 + DELTA_GST_RATE);
    estimatedFeesUsd = +((entryFeePerCoin + exitFeePerCoin) * totalCoinQty).toFixed(2);
  }

  const netUpnlUsd = +(grossUpnlUsd - estimatedFeesUsd).toFixed(2);
  const netUpnlInr = +(netUpnlUsd * 85).toFixed(2);

  // 4. Used Margin
  let usedMarginUsd = Number(params.usedMarginUsd);
  if (!Number.isFinite(usedMarginUsd) || usedMarginUsd <= 0) {
    const marginCalc = calculateUsedMargin({
      side: rawSide,
      instrumentType: 'options',
      contracts,
      contractValue,
      entryPrice: entryPremium,
      premium: entryPremium,
      underlyingPrice: params.underlyingPrice || targetSpot,
      leverage: params.leverage || 10,
    });
    usedMarginUsd = marginCalc.marginUsd;
  }

  // 5. ROM %
  const romPct = usedMarginUsd > 0 ? +((netUpnlUsd / usedMarginUsd) * 100).toFixed(1) : 0;

  const dualCurrency = deriveDualCurrencyPnl(netUpnlUsd, 85);
  const sentiment = getPnlSentiment(netUpnlUsd);

  return {
    projectedMark,
    grossUpnlUsd,
    estimatedFeesUsd,
    netUpnlUsd,
    netUpnlInr,
    usedMarginUsd,
    romPct,
    intrinsicValue: +intrinsic.toFixed(2),
    extrinsicValue: +extrinsic.toFixed(2),
    dualCurrency,
    sentiment,
  };
}

export interface StrategyPayoffSummary {
  targetSpot: number;
  spotDeltaPct: number;
  horizon: ExpiryHorizon;
  totalGrossUpnlUsd: number;
  totalFeesUsd: number;
  totalNetUpnlUsd: number;
  totalNetUpnlInr: number;
  totalUsedMarginUsd: number;
  totalUsedMarginInr: number;
  projectedRomPct: number;
  dualCurrency: ReturnType<typeof deriveDualCurrencyPnl>;
  sentiment: ReturnType<typeof getPnlSentiment>;
}

/**
 * Aggregates projected payoff across multiple legs of an option strategy.
 */
export function calculateStrategyProjectedPayoff(params: {
  legs: Array<LegProjectedUpnlParams & { id?: string }>;
  targetSpot: number;
  currentSpot: number;
  horizon?: ExpiryHorizon;
  includeFees?: boolean;
}): StrategyPayoffSummary {
  const currentSpot = Math.max(1, Number(params.currentSpot) || 1);
  const targetSpot = Math.max(1, Number(params.targetSpot) || currentSpot);
  const spotDeltaPct = +(((targetSpot - currentSpot) / currentSpot) * 100).toFixed(2);
  const horizon = params.horizon || 'BEFORE_EXPIRY';

  let totalGrossUpnlUsd = 0;
  let totalFeesUsd = 0;
  let totalNetUpnlUsd = 0;
  let totalUsedMarginUsd = 0;

  for (const leg of params.legs) {
    const legRes = calculateLegProjectedUpnl({
      ...leg,
      targetSpot,
      horizon,
      includeFees: params.includeFees,
    });
    totalGrossUpnlUsd += legRes.grossUpnlUsd;
    totalFeesUsd += legRes.estimatedFeesUsd;
    totalNetUpnlUsd += legRes.netUpnlUsd;
    totalUsedMarginUsd += legRes.usedMarginUsd;
  }

  totalGrossUpnlUsd = +totalGrossUpnlUsd.toFixed(2);
  totalFeesUsd = +totalFeesUsd.toFixed(2);
  totalNetUpnlUsd = +totalNetUpnlUsd.toFixed(2);
  const totalNetUpnlInr = +(totalNetUpnlUsd * 85).toFixed(2);
  totalUsedMarginUsd = +totalUsedMarginUsd.toFixed(2);
  const totalUsedMarginInr = +(totalUsedMarginUsd * 85).toFixed(2);

  const projectedRomPct =
    totalUsedMarginUsd > 0 ? +((totalNetUpnlUsd / totalUsedMarginUsd) * 100).toFixed(1) : 0;

  const dualCurrency = deriveDualCurrencyPnl(totalNetUpnlUsd, 85);
  const sentiment = getPnlSentiment(totalNetUpnlUsd);

  return {
    targetSpot,
    spotDeltaPct,
    horizon,
    totalGrossUpnlUsd,
    totalFeesUsd,
    totalNetUpnlUsd,
    totalNetUpnlInr,
    totalUsedMarginUsd,
    totalUsedMarginInr,
    projectedRomPct,
    dualCurrency,
    sentiment,
  };
}

export interface ScenarioPreset {
  label: string;
  pctDelta: number;
  targetPrice: number;
}

/**
 * Returns canonical scenario price targets around current spot:
 * [-3%, -1.5%, Spot, +1.5%, +3%]
 */
export function getScenarioPricePresets(spotPrice: number): ScenarioPreset[] {
  const S = Math.max(1, Number(spotPrice) || 60000);
  const deltas = [-3.0, -1.5, 0.0, 1.5, 3.0];

  return deltas.map((pct) => {
    const targetPrice = +(S * (1 + pct / 100)).toFixed(2);
    const label = pct === 0 ? 'Spot' : `${pct > 0 ? '+' : ''}${pct}%`;
    return {
      label,
      pctDelta: pct,
      targetPrice,
    };
  });
}

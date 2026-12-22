import {
  OptionValuationSource,
  OptionsGreeksReport,
  OptionsLegGreeksSnapshot,
  OptionsLiquidityQualityReport,
  OptionsScenarioMatrix,
  OptionsScenarioMatrixCell,
} from '../types';
import {
  calculateBlackScholesPrice,
  cumulativeNormalDistribution,
} from './optionsPayoff';
import {
  estimateOptionsLegFeeUsd,
  resolveVerifiedOptionContractValue,
} from './optionsStrategyPayoffEngine';

export interface GreeksCalculationLegInput {
  id?: string;
  symbol?: string;
  type: 'CALL' | 'PUT';
  action: 'BUY' | 'SELL';
  strike: number;
  contracts: number;
  contractValue?: number | null;
  entryPremium: number;
  markPremium?: number;
  expiryTimestampUtc?: number;
  dte?: number;
  delta?: number | null;
  gamma?: number | null;
  theta?: number | null;
  vega?: number | null;
  iv?: number | null; // decimal (0.55) or percentage (55)
  greeksSource?: OptionValuationSource;
}

export interface BlackScholesAnalyticalGreeks {
  price: number;
  delta: number;
  gamma: number;
  thetaPerDay: number;
  vegaPer1Pct: number;
  isValid: boolean;
}

function normalPdf(x: number): number {
  return Math.exp((-x * x) / 2) / Math.sqrt(2 * Math.PI);
}

/**
 * Normalizes IV input (returns decimal e.g. 0.55 for 55%, or null if invalid/missing).
 * Never fabricates a fallback IV!
 */
export function normalizeImpliedVolatilityDecimal(
  rawIv: unknown
): number | null {
  const num = Number(rawIv);
  if (!Number.isFinite(num) || num <= 0) return null;
  // Delta tickers return mark_vol as decimal (~0.45) or percent (~45)
  const dec = num > 3 ? num / 100 : num;
  if (dec < 0.01 || dec > 5.0) return null;
  return dec;
}

/**
 * Validated Black-Scholes Analytical Greeks Engine.
 * Returns null/invalid flags whenever S, K, T, or IV are missing/invalid — never fabricates values.
 */
export function computeBlackScholesGreeks(params: {
  type: 'CALL' | 'PUT';
  spot: number;
  strike: number;
  timeToExpiryYears: number;
  ivDecimal: number;
  riskFreeRate?: number;
}): BlackScholesAnalyticalGreeks | null {
  const S = Number(params.spot);
  const K = Number(params.strike);
  const T = Number(params.timeToExpiryYears);
  const sigma = Number(params.ivDecimal);
  const r = Number.isFinite(params.riskFreeRate) ? Number(params.riskFreeRate) : 0.05;

  if (
    !Number.isFinite(S) ||
    S <= 0 ||
    !Number.isFinite(K) ||
    K <= 0 ||
    !Number.isFinite(T) ||
    T <= 0 ||
    !Number.isFinite(sigma) ||
    sigma <= 0
  ) {
    return null;
  }

  const safeT = Math.max(1e-6, T);
  const sqrtT = Math.sqrt(safeT);
  const d1 = (Math.log(S / K) + (r + (sigma * sigma) / 2) * safeT) / (sigma * sqrtT);
  const d2 = d1 - sigma * sqrtT;
  const pdfD1 = normalPdf(d1);
  const expRT = Math.exp(-r * safeT);

  const delta =
    params.type === 'CALL'
      ? cumulativeNormalDistribution(d1)
      : cumulativeNormalDistribution(d1) - 1;

  const gamma = pdfD1 / (S * sigma * sqrtT);

  // Per-calendar-day Theta
  const thetaAnnual =
    params.type === 'CALL'
      ? -(S * pdfD1 * sigma) / (2 * sqrtT) - r * K * expRT * cumulativeNormalDistribution(d2)
      : -(S * pdfD1 * sigma) / (2 * sqrtT) + r * K * expRT * cumulativeNormalDistribution(-d2);
  const thetaPerDay = thetaAnnual / 365;

  // Vega per 1% move in IV (i.e. 0.01 change in sigma)
  const vegaPer1Pct = (S * pdfD1 * sqrtT) * 0.01;

  const price = calculateBlackScholesPrice({
    type: params.type,
    spot: S,
    strike: K,
    timeToExpiryYears: safeT,
    iv: sigma,
    riskFreeRate: r,
  });

  return {
    price,
    delta: +delta.toFixed(6),
    gamma: +gamma.toFixed(8),
    thetaPerDay: +thetaPerDay.toFixed(6),
    vegaPer1Pct: +vegaPer1Pct.toFixed(6),
    isValid: true,
  };
}

/**
 * Computes institutional multi-leg Strategy Greeks using verified contract multipliers,
 * exchange-provided Greeks where present, validated Black-Scholes model estimates otherwise,
 * and explicit missing-data flags (NEVER silently zeroes missing values or invents fake constants).
 */
export function computeStrategyGreeksReport(
  legs: GreeksCalculationLegInput[],
  underlyingSpot: number,
  nowMs: number = Date.now()
): OptionsGreeksReport {
  const snapshots: OptionsLegGreeksSnapshot[] = [];
  const missingGreeksLegs: string[] = [];

  let sumDelta = 0;
  let sumGamma = 0;
  let sumTheta = 0;
  let sumVega = 0;
  let validDeltaCount = 0;
  let validGammaCount = 0;
  let validThetaCount = 0;
  let validVegaCount = 0;
  let ivSum = 0;
  let ivCount = 0;
  let hasEstimatedGreeks = false;
  let hasMissingGreeks = false;

  for (let i = 0; i < legs.length; i++) {
    const leg = legs[i];
    const legLabel = leg.symbol || `${leg.type}-${leg.strike}`;
    const mult = resolveVerifiedOptionContractValue(leg);
    const sign = leg.action === 'BUY' ? 1 : -1;
    const missingFields: string[] = [];

    if (!mult || mult <= 0) {
      missingFields.push('contractValue');
    }

    const ivDecimal = normalizeImpliedVolatilityDecimal(leg.iv);
    const ivSource: OptionValuationSource = ivDecimal
      ? leg.greeksSource === 'EXCHANGE_CONFIRMED'
        ? 'EXCHANGE_CONFIRMED'
        : 'ESTIMATED_MODEL'
      : 'MISSING';
    if (!ivDecimal) {
      missingFields.push('impliedVolatility');
    } else {
      ivSum += ivDecimal * 100;
      ivCount++;
    }

    const exDelta = Number(leg.delta);
    const exGamma = Number(leg.gamma);
    const exTheta = Number(leg.theta);
    const exVega = Number(leg.vega);

    const hasExchangeDelta = Number.isFinite(exDelta) && exDelta !== 0 && leg.greeksSource === 'EXCHANGE_CONFIRMED';
    const hasExchangeAll =
      leg.greeksSource === 'EXCHANGE_CONFIRMED' &&
      Number.isFinite(exDelta) &&
      Number.isFinite(exGamma) &&
      Number.isFinite(exTheta) &&
      Number.isFinite(exVega);

    let deltaPerUnit: number | null = hasExchangeAll ? exDelta : null;
    let gammaPerUnit: number | null = hasExchangeAll ? exGamma : null;
    let thetaPerDayPerUnit: number | null = hasExchangeAll ? exTheta : null;
    let vegaPer1PctPerUnit: number | null = hasExchangeAll ? exVega : null;
    let greeksSource: OptionValuationSource = hasExchangeAll ? 'EXCHANGE_CONFIRMED' : 'MISSING';

    if (!hasExchangeAll) {
      // Check if we can compute validated Black-Scholes model estimates
      const timeToExpYears =
        Number.isFinite(Number(leg.expiryTimestampUtc)) && Number(leg.expiryTimestampUtc) > nowMs
          ? (Number(leg.expiryTimestampUtc) - nowMs) / (365 * 86_400_000)
          : Number.isFinite(Number(leg.dte)) && Number(leg.dte) > 0
          ? Number(leg.dte) / 365
          : null;

      if (underlyingSpot > 0 && leg.strike > 0 && timeToExpYears && timeToExpYears > 0 && ivDecimal) {
        const bs = computeBlackScholesGreeks({
          type: leg.type,
          spot: underlyingSpot,
          strike: leg.strike,
          timeToExpiryYears: timeToExpYears,
          ivDecimal,
        });
        if (bs && bs.isValid) {
          deltaPerUnit = Number.isFinite(exDelta) && hasExchangeDelta ? exDelta : bs.delta;
          gammaPerUnit = Number.isFinite(exGamma) && leg.greeksSource === 'EXCHANGE_CONFIRMED' ? exGamma : bs.gamma;
          thetaPerDayPerUnit = Number.isFinite(exTheta) && leg.greeksSource === 'EXCHANGE_CONFIRMED' ? exTheta : bs.thetaPerDay;
          vegaPer1PctPerUnit = Number.isFinite(exVega) && leg.greeksSource === 'EXCHANGE_CONFIRMED' ? exVega : bs.vegaPer1Pct;
          greeksSource = 'ESTIMATED_MODEL';
          hasEstimatedGreeks = true;
        }
      } else {
        if (!underlyingSpot || underlyingSpot <= 0) missingFields.push('underlyingSpot');
        if (!timeToExpYears || timeToExpYears <= 0) missingFields.push('timeToExpiry');
      }
    }

    if (greeksSource === 'MISSING' || !mult) {
      hasMissingGreeks = true;
      missingGreeksLegs.push(legLabel);
    }

    const coinSize = mult ? sign * leg.contracts * mult : null;
    const positionDelta =
      deltaPerUnit !== null && coinSize !== null ? +(deltaPerUnit * coinSize).toFixed(6) : null;
    const positionGamma =
      gammaPerUnit !== null && coinSize !== null ? +(gammaPerUnit * coinSize).toFixed(8) : null;
    const positionTheta =
      thetaPerDayPerUnit !== null && coinSize !== null ? +(thetaPerDayPerUnit * coinSize).toFixed(4) : null;
    const positionVega =
      vegaPer1PctPerUnit !== null && coinSize !== null ? +(vegaPer1PctPerUnit * coinSize).toFixed(4) : null;

    if (positionDelta !== null) {
      sumDelta += positionDelta;
      validDeltaCount++;
    }
    if (positionGamma !== null) {
      sumGamma += positionGamma;
      validGammaCount++;
    }
    if (positionTheta !== null) {
      sumTheta += positionTheta;
      validThetaCount++;
    }
    if (positionVega !== null) {
      sumVega += positionVega;
      validVegaCount++;
    }

    snapshots.push({
      legId: leg.id || `leg_${i + 1}`,
      symbol: legLabel,
      type: leg.type,
      action: leg.action,
      contracts: leg.contracts,
      contractValue: mult ?? 0,
      strike: leg.strike,
      deltaPerUnit,
      gammaPerUnit,
      thetaPerDayPerUnit,
      vegaPer1PctPerUnit,
      positionDelta,
      positionGamma,
      positionTheta,
      positionVega,
      ivPct: ivDecimal ? +(ivDecimal * 100).toFixed(2) : null,
      greeksSource,
      ivSource,
      missingFields,
    });
  }

  const allHaveLegs = legs.length > 0;
  const netDelta = allHaveLegs && validDeltaCount === legs.length ? +sumDelta.toFixed(6) : null;
  const netGamma = allHaveLegs && validGammaCount === legs.length ? +sumGamma.toFixed(8) : null;
  const netTheta = allHaveLegs && validThetaCount === legs.length ? +sumTheta.toFixed(4) : null;
  const netVega = allHaveLegs && validVegaCount === legs.length ? +sumVega.toFixed(4) : null;
  const averageIvPct = ivCount > 0 ? +(ivSum / ivCount).toFixed(2) : null;

  const dataConfidence: OptionsGreeksReport['dataConfidence'] = hasMissingGreeks || !allHaveLegs
    ? 'INCOMPLETE'
    : hasEstimatedGreeks
    ? 'MODEL_ESTIMATED'
    : 'HIGH';

  const thetaStatus: OptionsGreeksReport['thetaStatus'] =
    netTheta === null
      ? 'Unavailable'
      : netTheta > 0.05
      ? 'Positive'
      : netTheta < -0.05
      ? 'Negative'
      : 'Neutral';

  const vegaStatus: OptionsGreeksReport['vegaStatus'] =
    netVega === null
      ? 'Unavailable'
      : Math.abs(netVega) > 25
      ? 'High Risk'
      : Math.abs(netVega) > 10
      ? 'Elevated'
      : 'Healthy';

  return {
    legs: snapshots,
    netDelta,
    netGamma,
    netTheta,
    netVega,
    averageIvPct,
    dataConfidence,
    missingGreeksLegs,
    hasEstimatedGreeks,
    hasMissingGreeks,
    thetaStatus,
    vegaStatus,
  };
}

/**
 * Generates an interactive Spot × IV 2D Scenario Matrix strictly marked `[SIMULATED]`.
 */
export function computeSpotIvScenarioMatrix(params: {
  legs: GreeksCalculationLegInput[];
  currentSpot: number;
  nowMs?: number;
  spotShocksPct?: number[];
  ivShocksPct?: number[];
  daysElapsed?: number;
}): OptionsScenarioMatrix {
  const spotShocksPct = params.spotShocksPct || [-10, -5, 0, 5, 10];
  const ivShocksPct = params.ivShocksPct || [-15, 0, 15];
  const nowMs = params.nowMs ?? Date.now();
  const daysElapsed = Math.max(0, Number(params.daysElapsed) || 0);
  const cells: OptionsScenarioMatrixCell[] = [];

  for (const ivShockPct of ivShocksPct) {
    for (const spotShockPct of spotShocksPct) {
      const targetSpot = +(params.currentSpot * (1 + spotShockPct / 100)).toFixed(2);
      let grossPnl = 0;
      let totalFees = 0;
      let deltaSum = 0;
      let allDeltaValid = params.legs.length > 0;

      for (const leg of params.legs) {
        const mult = resolveVerifiedOptionContractValue(leg);
        if (!mult || targetSpot <= 0 || leg.strike <= 0) {
          allDeltaValid = false;
          continue;
        }
        const baseIv = normalizeImpliedVolatilityDecimal(leg.iv) ?? 0.55;
        const shockedIv = Math.max(0.05, Math.min(4.0, baseIv * (1 + ivShockPct / 100)));

        const baseT =
          Number.isFinite(Number(leg.expiryTimestampUtc)) && Number(leg.expiryTimestampUtc) > nowMs
            ? (Number(leg.expiryTimestampUtc) - nowMs) / (365 * 86_400_000)
            : Number.isFinite(Number(leg.dte)) && Number(leg.dte) > 0
            ? Number(leg.dte) / 365
            : 1 / 365;
        const remainingT = Math.max(0.0001, baseT - daysElapsed / 365);

        const bs = computeBlackScholesGreeks({
          type: leg.type,
          spot: targetSpot,
          strike: leg.strike,
          timeToExpiryYears: remainingT,
          ivDecimal: shockedIv,
        });

        const simMark = bs ? bs.price : Math.max(0, leg.markPremium ?? leg.entryPremium);
        const coinQty = leg.contracts * mult;
        const diff =
          leg.action === 'BUY'
            ? simMark - leg.entryPremium
            : leg.entryPremium - simMark;
        grossPnl += diff * coinQty;

        totalFees +=
          estimateOptionsLegFeeUsd({
            premium: leg.entryPremium,
            contracts: leg.contracts,
            contractValue: mult,
            isMaker: false,
          }) +
          estimateOptionsLegFeeUsd({
            premium: simMark,
            contracts: leg.contracts,
            contractValue: mult,
            isMaker: false,
          });

        if (bs) {
          deltaSum += (leg.action === 'BUY' ? 1 : -1) * coinQty * bs.delta;
        } else {
          allDeltaValid = false;
        }
      }

      cells.push({
        spotShockPct,
        targetSpot,
        ivShockPct,
        estimatedGrossPnlUsd: +grossPnl.toFixed(2),
        estimatedNetPnlUsd: +(grossPnl - totalFees).toFixed(2),
        estimatedDelta: allDeltaValid ? +deltaSum.toFixed(4) : null,
        valuationSource: 'SIMULATED',
      });
    }
  }

  return {
    spotShocksPct,
    ivShocksPct,
    cells,
    generatedAt: nowMs,
    disclaimer: '[ESTIMATED / SIMULATOR] Theoretical Black-Scholes projection assuming constant interest rate and uniform IV shift.',
  };
}

export interface OptionLiquidityContractInput {
  symbol: string;
  type: 'CALL' | 'PUT';
  strike: number;
  bestBid: number;
  bestAsk: number;
  markPrice: number;
  bidSize?: number;
  askSize?: number;
  openInterest?: number;
  volume24h?: number;
  iv?: number | null;
  quoteTimestampMs?: number;
  requestedContracts?: number;
}

/**
 * Evaluates Options Liquidity, Bid/Ask Depth, Quote Freshness & Volatility Regime (Module 6).
 */
export function evaluateOptionsVolAndLiquidity(params: {
  contracts: OptionLiquidityContractInput[];
  historicalVolPct?: number | null;
  ivHistorySamplesPct?: number[];
  hoursToExpiry?: number;
  nowMs?: number;
  maxSpreadPct?: number;
  maxQuoteStalenessMs?: number;
  minOrderbookDepthMultiplier?: number;
}): OptionsLiquidityQualityReport {
  const nowMs = params.nowMs ?? Date.now();
  const maxSpreadLimit = params.maxSpreadPct ?? 12.0; // Options spreads wider than perp, block extreme >12% spread
  const maxStalenessMs = params.maxQuoteStalenessMs ?? 45_000;
  const depthMult = params.minOrderbookDepthMultiplier ?? 1;

  const staleLegs: string[] = [];
  const illiquidLegs: string[] = [];
  const unbalancedDepthLegs: string[] = [];
  const warnings: string[] = [];
  const blockReasons: string[] = [];

  let worstSpreadPct = 0;
  const callIvs: number[] = [];
  const putIvs: number[] = [];
  const allIvs: number[] = [];

  for (const c of params.contracts) {
    const bid = Number(c.bestBid) || 0;
    const ask = Number(c.bestAsk) || 0;
    const mid = bid > 0 && ask > 0 ? (bid + ask) / 2 : Number(c.markPrice) || 0;

    if (bid <= 0 || ask <= 0 || ask < bid) {
      illiquidLegs.push(c.symbol);
      blockReasons.push(`Missing valid two-sided bid/ask quote for ${c.symbol} (bid=${bid}, ask=${ask}).`);
    } else if (mid > 0) {
      const spreadPct = +(((ask - bid) / mid) * 100).toFixed(2);
      worstSpreadPct = Math.max(worstSpreadPct, spreadPct);
      if (spreadPct > maxSpreadLimit) {
        illiquidLegs.push(c.symbol);
        blockReasons.push(
          `Wide bid/ask spread on ${c.symbol}: ${spreadPct}% exceeds ${maxSpreadLimit}% liquidity limit.`
        );
      } else if (spreadPct > maxSpreadLimit * 0.65) {
        warnings.push(`Elevated bid/ask spread on ${c.symbol}: ${spreadPct}%.`);
      }
    }

    if (Number.isFinite(Number(c.quoteTimestampMs)) && Number(c.quoteTimestampMs) > 0) {
      const ageMs = nowMs - Number(c.quoteTimestampMs);
      if (ageMs > maxStalenessMs) {
        staleLegs.push(c.symbol);
        blockReasons.push(
          `Stale market quote for ${c.symbol} (${Math.round(ageMs / 1000)}s old > ${Math.round(maxStalenessMs / 1000)}s).`
        );
      }
    }

    const reqQty = Math.max(1, Number(c.requestedContracts) || 1);
    const bidSz = Number(c.bidSize);
    const askSz = Number(c.askSize);
    if (
      (Number.isFinite(bidSz) && bidSz > 0 && bidSz < reqQty * depthMult) ||
      (Number.isFinite(askSz) && askSz > 0 && askSz < reqQty * depthMult)
    ) {
      unbalancedDepthLegs.push(c.symbol);
      warnings.push(
        `Thin top-of-book depth on ${c.symbol} (bidSize=${bidSz || '?'}, askSize=${askSz || '?'}, req=${reqQty}).`
      );
    }

    if (c.openInterest !== undefined && c.openInterest < 5 && c.volume24h !== undefined && c.volume24h < 5) {
      warnings.push(`Low open interest & 24h volume on ${c.symbol} (OI=${c.openInterest}, Vol=${c.volume24h}).`);
    }

    const ivDec = normalizeImpliedVolatilityDecimal(c.iv);
    if (ivDec) {
      const ivPct = ivDec * 100;
      allIvs.push(ivPct);
      if (c.type === 'CALL') callIvs.push(ivPct);
      else putIvs.push(ivPct);
    }
  }

  const meanIvPct =
    allIvs.length > 0 ? +(allIvs.reduce((s, v) => s + v, 0) / allIvs.length).toFixed(2) : null;
  const hvPct =
    Number.isFinite(Number(params.historicalVolPct)) && Number(params.historicalVolPct) > 0
      ? +Number(params.historicalVolPct).toFixed(2)
      : null;
  const ivMinusHvSpread =
    meanIvPct !== null && hvPct !== null ? +(meanIvPct - hvPct).toFixed(2) : null;

  // IV Rank requires genuine multi-point history (>= 20 samples), never invented from single quote
  const history = Array.isArray(params.ivHistorySamplesPct)
    ? params.ivHistorySamplesPct.filter((v) => Number.isFinite(v) && v > 0)
    : [];
  let ivRankStatus: OptionsLiquidityQualityReport['ivRankStatus'] = 'INSUFFICIENT_HISTORY';
  let ivRankPct: number | null = null;
  if (meanIvPct !== null && history.length >= 20) {
    const minIv = Math.min(...history);
    const maxIv = Math.max(...history);
    ivRankStatus = 'COMPUTED';
    ivRankPct = maxIv > minIv ? +(((meanIvPct - minIv) / (maxIv - minIv)) * 100).toFixed(1) : 50;
  }

  const meanCallIv =
    callIvs.length > 0 ? callIvs.reduce((s, v) => s + v, 0) / callIvs.length : null;
  const meanPutIv =
    putIvs.length > 0 ? putIvs.reduce((s, v) => s + v, 0) / putIvs.length : null;
  const callPutSkewPct =
    meanCallIv !== null && meanPutIv !== null ? +(meanPutIv - meanCallIv).toFixed(2) : null;

  let regime: OptionsLiquidityQualityReport['regime'] = 'NEUTRAL';
  if (meanIvPct !== null) {
    if (ivMinusHvSpread !== null && ivMinusHvSpread >= 15 && (params.hoursToExpiry ?? 24) < 18) {
      regime = 'IV_CRUSH_RISK';
      warnings.push(
        `IV (${meanIvPct}%) exceeds HV (${hvPct}%) by +${ivMinusHvSpread}% near expiry — elevated IV crush / post-event compression risk.`
      );
    } else if (meanIvPct >= 85 || (ivMinusHvSpread !== null && ivMinusHvSpread >= 20)) {
      regime = 'EXTREME_EVENT';
      warnings.push(`Extreme volatility expansion detected (Mean IV ${meanIvPct}%).`);
    } else if (meanIvPct >= 60 || (ivMinusHvSpread !== null && ivMinusHvSpread >= 8)) {
      regime = 'ELEVATED_SELLERS';
    } else if (meanIvPct <= 38 || (ivMinusHvSpread !== null && ivMinusHvSpread <= -5)) {
      regime = 'LOW_IV_BUYERS';
    }
  }

  const scorePenalty =
    blockReasons.length * 35 +
    warnings.length * 8 +
    Math.min(25, Math.round(worstSpreadPct * 1.5));
  const score = Math.max(0, Math.min(100, 100 - scorePenalty));

  return {
    passed: blockReasons.length === 0,
    score,
    regime,
    meanIvPct,
    historicalVolPct: hvPct,
    ivMinusHvSpread,
    ivRankStatus,
    ivRankPct,
    callPutSkewPct,
    maxSpreadPct: worstSpreadPct,
    staleLegs,
    illiquidLegs,
    unbalancedDepthLegs,
    warnings,
    blockReasons,
  };
}

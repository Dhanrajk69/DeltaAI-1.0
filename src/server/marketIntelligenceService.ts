export type OiPriceRegime =
  | 'LONG_BUILDUP'
  | 'SHORT_BUILDUP'
  | 'SHORT_COVERING'
  | 'LONG_UNWINDING'
  | 'NEUTRAL';

export type LiquidityGrade = 'EXCELLENT' | 'GOOD' | 'THIN' | 'ILLIQUID';
export type VolatilityRegime = 'COMPRESSED' | 'NORMAL' | 'ELEVATED' | 'EXTREME';

export interface MarketIntelligenceInput {
  symbol: string;
  markPrice: number;
  priceChange15mPct?: number;
  bestBid?: number;
  bestAsk?: number;
  bidDepthUsd?: number;
  askDepthUsd?: number;
  oiContracts?: number;
  oiUsd?: number;
  oiChange15mPct?: number;
  oiChange1hPct?: number;
  fundingRate?: number;
  referenceNotionalUsd?: number;
  observedLiquidations?: Array<{ side: 'buy' | 'sell'; notionalUsd: number; timestampMs?: number }>;
  atr14?: number;
  baselineAtr14?: number;
  realizedVolPct?: number;
  btcEthCorrelation?: number;
  upcomingMacroEventMinutes?: number | null;
  nextEventLabel?: string | null;
  sourceTimestampMs: number;
  nowMs?: number;
  maxStaleMs?: number;
}

export interface MarketDataConfidenceMetrics {
  score: number;
  level: 'HIGH' | 'MEDIUM' | 'LOW' | 'INVALID';
  missingCriticalFields: string[];
  quoteProvided: boolean;
  correlationReliable: boolean;
}

export interface MarketIntelligenceSnapshot {
  symbol: string;
  markPrice: number;
  timestampMs: number;
  sourceTimestampMs: number;
  dataAgeMs: number;
  maxStaleMs: number;
  isStale: boolean;
  dataQualityScore: number;
  confidence: MarketDataConfidenceMetrics;
  eligibleForTrading: boolean;
  rejectionReasons: string[];
  openInterest: {
    oiContracts: number;
    oiUsd: number;
    oiChange15mPct: number;
    oiChange1hPct: number;
    oiPriceRegime: OiPriceRegime;
  };
  funding: {
    fundingRate: number;
    annualizedPct: number;
    crowdingBias: 'LONG_CROWDED' | 'SHORT_CROWDED' | 'BALANCED';
    estimatedIntervalCostUsd: number;
  };
  liquidations: {
    sourceMode: 'OBSERVED' | 'ESTIMATED';
    observedPrintCount: number;
    observedBuyUsd: number;
    observedSellUsd: number;
    estimatedClusterAboveUsd: number;
    estimatedClusterBelowUsd: number;
    notes: string;
  };
  orderFlow: {
    bestBid: number;
    bestAsk: number;
    spreadBps: number;
    spreadPct: number;
    bidDepthUsd: number;
    askDepthUsd: number;
    imbalanceRatio: number;
    liquidityGrade: LiquidityGrade;
  };
  volatility: {
    atr14: number;
    atrPct: number;
    atrExpansionRatio: number;
    realizedVolPct: number;
    regime: VolatilityRegime;
    spikeAlert: boolean;
  };
  crossMarket: {
    btcEthCorrelation: number | null;
    correlationReliable: boolean;
    upcomingMacroEventMinutes: number | null;
    eventBlackoutActive: boolean;
    nextEventLabel: string | null;
  };
}

export interface StrategyQualityCandidateInput {
  strategyId: 'EMA_9_21_MOMENTUM_5M' | 'PA_SNIPER_25' | 'CAMARILLA_SNAPBACK_25' | 'UNIFIED_MTF_PULLBACK' | 'SMC_FVG_SWEEP';
  label: string;
  deterministicPassed: boolean;
  deterministicReason?: string;
  adx?: number;
  regimeFitScore?: number;
  setupConfluenceScore?: number;
}

export interface RankedStrategyQuality {
  strategyId: StrategyQualityCandidateInput['strategyId'];
  label: string;
  deterministicPassed: boolean;
  blockedByDeterministicGate: boolean;
  eligible: boolean;
  qualityScore: number;
  rank: number;
  tier: 'A' | 'B' | 'C' | 'BLOCKED';
  reason: string;
}

function classifyOiPriceRegime(priceChange15mPct: number, oiChange15mPct: number): OiPriceRegime {
  if (Math.abs(oiChange15mPct) < 0.08 && Math.abs(priceChange15mPct) < 0.05) return 'NEUTRAL';
  if (priceChange15mPct >= 0.05 && oiChange15mPct >= 0.08) return 'LONG_BUILDUP';
  if (priceChange15mPct <= -0.05 && oiChange15mPct >= 0.08) return 'SHORT_BUILDUP';
  if (priceChange15mPct >= 0.05 && oiChange15mPct <= -0.08) return 'SHORT_COVERING';
  if (priceChange15mPct <= -0.05 && oiChange15mPct <= -0.08) return 'LONG_UNWINDING';
  return 'NEUTRAL';
}

export function buildMarketIntelligenceSnapshot(input: MarketIntelligenceInput): MarketIntelligenceSnapshot {
  const nowMs = input.nowMs ?? Date.now();
  const maxStaleMs = Math.max(5_000, Number(input.maxStaleMs ?? 60_000));
  const sourceTs = Number(input.sourceTimestampMs || 0);
  const dataAgeMs = sourceTs > 0 ? Math.max(0, nowMs - sourceTs) : maxStaleMs + 1;
  const isStale = dataAgeMs > maxStaleMs;

  const mark = Number(input.markPrice ?? NaN);
  const hasMark = Number.isFinite(mark) && mark > 0;
  const hasBidAsk =
    typeof input.bestBid === 'number' &&
    Number.isFinite(input.bestBid) &&
    input.bestBid > 0 &&
    typeof input.bestAsk === 'number' &&
    Number.isFinite(input.bestAsk) &&
    input.bestAsk > 0;

  // Never fabricate live bid/ask quotes when missing — fail closed on entry eligibility
  const bid = hasBidAsk ? Number(input.bestBid) : 0;
  const ask = hasBidAsk ? Number(input.bestAsk) : 0;
  const spreadAbs = hasBidAsk && ask >= bid ? ask - bid : 0;
  const spreadPct = hasMark && hasBidAsk ? spreadAbs / mark : 1;
  const spreadBps = hasBidAsk ? +(spreadPct * 10_000).toFixed(2) : 10_000;

  const bidDepth = Math.max(0, Number(input.bidDepthUsd ?? 0));
  const askDepth = Math.max(0, Number(input.askDepthUsd ?? 0));
  const totalDepth = bidDepth + askDepth;
  const imbalanceRatio = totalDepth > 0 ? +((bidDepth - askDepth) / totalDepth).toFixed(3) : 0;

  let liquidityGrade: LiquidityGrade = 'ILLIQUID';
  if (hasBidAsk && totalDepth >= 250_000 && spreadBps <= 3) liquidityGrade = 'EXCELLENT';
  else if (hasBidAsk && totalDepth >= 75_000 && spreadBps <= 6) liquidityGrade = 'GOOD';
  else if (hasBidAsk && totalDepth >= 15_000 && spreadBps <= 15) liquidityGrade = 'THIN';
  else liquidityGrade = 'ILLIQUID';

  const missingCriticalFields: string[] = [];
  if (sourceTs <= 0) missingCriticalFields.push('sourceTimestampMs');
  if (!hasMark) missingCriticalFields.push('markPrice');
  if (!hasBidAsk) missingCriticalFields.push('bestBid/bestAsk');

  const rejectionReasons: string[] = [];
  if (isStale) {
    rejectionReasons.push(`Stale market feed (${Math.round(dataAgeMs / 1000)}s > ${Math.round(maxStaleMs / 1000)}s max)`);
  }
  if (!hasMark) {
    rejectionReasons.push('Missing or invalid mark price (never fabricated)');
  }
  if (!hasBidAsk || bid <= 0 || ask <= 0 || ask < bid) {
    rejectionReasons.push('Missing or invalid orderbook top-of-book quote (never fabricated)');
  } else if (spreadBps > 20) {
    rejectionReasons.push(`Wide spread (${spreadBps} bps)`);
  }

  const oiContracts = Math.max(0, Number(input.oiContracts ?? 0));
  const oiUsd = Math.max(0, Number(input.oiUsd ?? 0));
  const oiChange15mPct = Number(input.oiChange15mPct ?? 0);
  const oiChange1hPct = Number(input.oiChange1hPct ?? 0);
  const priceChange15mPct = Number(input.priceChange15mPct ?? 0);

  const fundingRate = Number(input.fundingRate ?? 0);
  const annualizedPct = +(fundingRate * 3 * 365 * 100).toFixed(2);
  const crowdingBias =
    fundingRate >= 0.0003 ? 'LONG_CROWDED' : fundingRate <= -0.0003 ? 'SHORT_CROWDED' : 'BALANCED';
  const refNotional = Math.max(100, Number(input.referenceNotionalUsd ?? 1000));
  const estimatedIntervalCostUsd = +(refNotional * Math.abs(fundingRate)).toFixed(4);

  const observed = Array.isArray(input.observedLiquidations) ? input.observedLiquidations : [];
  const hasObserved = observed.length > 0;
  const observedBuyUsd = observed
    .filter((l) => l.side === 'buy')
    .reduce((s, l) => s + Math.max(0, Number(l.notionalUsd || 0)), 0);
  const observedSellUsd = observed
    .filter((l) => l.side === 'sell')
    .reduce((s, l) => s + Math.max(0, Number(l.notionalUsd || 0)), 0);

  const atr14 =
    typeof input.atr14 === 'number' && Number.isFinite(input.atr14) && input.atr14 >= 0
      ? input.atr14
      : hasMark
      ? mark * 0.004
      : 0;
  const baselineAtr = Math.max(1e-9, Number(input.baselineAtr14 ?? (atr14 || 1)));
  const atrExpansionRatio = atr14 > 0 ? +(atr14 / baselineAtr).toFixed(2) : 1;
  const atrPct = hasMark && atr14 > 0 ? +((atr14 / mark) * 100).toFixed(3) : 0;
  const realizedVolPct = Math.max(0, Number(input.realizedVolPct ?? atrPct * 12));

  let volRegime: VolatilityRegime = 'NORMAL';
  if (atrExpansionRatio < 0.72) volRegime = 'COMPRESSED';
  else if (atrExpansionRatio > 1.85 || atrPct > 1.2) volRegime = 'EXTREME';
  else if (atrExpansionRatio > 1.35) volRegime = 'ELEVATED';
  const spikeAlert = atrExpansionRatio >= 1.75;

  const upcomingMins =
    typeof input.upcomingMacroEventMinutes === 'number' && Number.isFinite(input.upcomingMacroEventMinutes)
      ? input.upcomingMacroEventMinutes
      : null;
  const eventBlackoutActive = upcomingMins !== null && upcomingMins >= -15 && upcomingMins <= 30;
  if (eventBlackoutActive) {
    rejectionReasons.push(`Macro event blackout window (${upcomingMins}m)`);
  }

  const correlationReliable =
    typeof input.btcEthCorrelation === 'number' && Number.isFinite(input.btcEthCorrelation);
  const btcEthCorrelation = correlationReliable ? +Number(input.btcEthCorrelation).toFixed(2) : null;

  let quality = 100;
  if (isStale) quality -= 55;
  if (!hasMark) quality -= 40;
  if (!hasBidAsk) quality -= 35;
  if (totalDepth <= 0) quality -= 20;
  if (hasBidAsk && liquidityGrade === 'THIN') quality -= 12;
  if (hasBidAsk && liquidityGrade === 'ILLIQUID') quality -= 28;
  if (hasBidAsk && spreadBps > 8) quality -= Math.min(20, (spreadBps - 8) * 1.5);
  if (eventBlackoutActive) quality -= 15;
  const dataQualityScore = Math.max(0, Math.min(100, Math.round(quality)));

  const eligibleForTrading =
    !isStale && hasMark && hasBidAsk && ask >= bid && spreadBps <= 20 && !eventBlackoutActive;

  const confidenceLevel: MarketDataConfidenceMetrics['level'] = !eligibleForTrading
    ? 'INVALID'
    : dataQualityScore >= 80
    ? 'HIGH'
    : dataQualityScore >= 60
    ? 'MEDIUM'
    : 'LOW';

  return {
    symbol: String(input.symbol || 'BTCUSD').toUpperCase(),
    markPrice: hasMark ? mark : 0,
    timestampMs: nowMs,
    sourceTimestampMs: sourceTs,
    dataAgeMs,
    maxStaleMs,
    isStale,
    dataQualityScore,
    confidence: {
      score: dataQualityScore,
      level: confidenceLevel,
      missingCriticalFields,
      quoteProvided: hasBidAsk,
      correlationReliable,
    },
    eligibleForTrading,
    rejectionReasons,
    openInterest: {
      oiContracts,
      oiUsd,
      oiChange15mPct: +oiChange15mPct.toFixed(2),
      oiChange1hPct: +oiChange1hPct.toFixed(2),
      oiPriceRegime: classifyOiPriceRegime(priceChange15mPct, oiChange15mPct),
    },
    funding: {
      fundingRate,
      annualizedPct,
      crowdingBias,
      estimatedIntervalCostUsd,
    },
    liquidations: {
      sourceMode: hasObserved ? 'OBSERVED' : 'ESTIMATED',
      observedPrintCount: observed.length,
      observedBuyUsd: +observedBuyUsd.toFixed(2),
      observedSellUsd: +observedSellUsd.toFixed(2),
      estimatedClusterAboveUsd: hasMark ? +(mark * (1 + Math.max(0.008, atrPct / 100))).toFixed(2) : 0,
      estimatedClusterBelowUsd: hasMark ? +(mark * (1 - Math.max(0.008, atrPct / 100))).toFixed(2) : 0,
      notes: hasObserved
        ? 'OBSERVED from exchange liquidation stream; nearby sweep clusters modeled.'
        : 'ESTIMATED liquidation cluster levels from ATR & OI only (no exchange liquidation prints observed).',
    },
    orderFlow: {
      bestBid: bid,
      bestAsk: ask,
      spreadBps,
      spreadPct: +spreadPct.toFixed(6),
      bidDepthUsd: +bidDepth.toFixed(2),
      askDepthUsd: +askDepth.toFixed(2),
      imbalanceRatio,
      liquidityGrade,
    },
    volatility: {
      atr14: +atr14.toFixed(4),
      atrPct,
      atrExpansionRatio,
      realizedVolPct: +realizedVolPct.toFixed(2),
      regime: volRegime,
      spikeAlert,
    },
    crossMarket: {
      btcEthCorrelation,
      correlationReliable,
      upcomingMacroEventMinutes: upcomingMins,
      eventBlackoutActive,
      nextEventLabel: input.nextEventLabel ?? null,
    },
  };
}

/**
 * Multi-factor strategy quality ranking across the 4 Perpetuals strategies.
 * Strictly preserves deterministic gates: any strategy that failed deterministic checks
 * is flagged blockedByDeterministicGate=true and eligible=false — never forced.
 */
export function computeMultiFactorStrategyQuality(params: {
  snapshot: MarketIntelligenceSnapshot;
  candidates: StrategyQualityCandidateInput[];
}): RankedStrategyQuality[] {
  const { snapshot, candidates } = params;
  const liquidityBonus =
    snapshot.orderFlow.liquidityGrade === 'EXCELLENT'
      ? 18
      : snapshot.orderFlow.liquidityGrade === 'GOOD'
      ? 13
      : snapshot.orderFlow.liquidityGrade === 'THIN'
      ? 6
      : 0;
  const oiAlignedBonus = snapshot.openInterest.oiPriceRegime !== 'NEUTRAL' ? 10 : 5;
  const volBonus =
    snapshot.volatility.regime === 'NORMAL'
      ? 14
      : snapshot.volatility.regime === 'ELEVATED'
      ? 11
      : snapshot.volatility.regime === 'COMPRESSED'
      ? 7
      : 2;

  const scored = candidates.map((c) => {
    const adx = Number(c.adx ?? 20);
    const regimeFit = Math.max(0, Math.min(30, Number(c.regimeFitScore ?? (adx >= 25 ? 24 : 18))));
    const confluence = Math.max(0, Math.min(30, Number(c.setupConfluenceScore ?? 20)));
    const rawScore = Math.round(
      regimeFit + confluence + liquidityBonus + oiAlignedBonus + volBonus - (snapshot.isStale ? 50 : 0)
    );
    const clampedScore = Math.max(0, Math.min(100, rawScore));

    const gateFailed = !c.deterministicPassed || !snapshot.eligibleForTrading;
    const effectiveScore = gateFailed ? Math.min(35, clampedScore) : clampedScore;
    const tier: RankedStrategyQuality['tier'] = gateFailed
      ? 'BLOCKED'
      : effectiveScore >= 78
      ? 'A'
      : effectiveScore >= 60
      ? 'B'
      : 'C';

    const reason = !snapshot.eligibleForTrading
      ? `Blocked by Market Intelligence freshness/quality (${snapshot.rejectionReasons[0] || 'unhealthy feed'})`
      : !c.deterministicPassed
      ? `Blocked by deterministic gate: ${c.deterministicReason || 'setup conditions not met'}`
      : `${snapshot.openInterest.oiPriceRegime} · Liquidity ${snapshot.orderFlow.liquidityGrade} · Vol ${snapshot.volatility.regime}`;

    return {
      strategyId: c.strategyId,
      label: c.label,
      deterministicPassed: c.deterministicPassed,
      blockedByDeterministicGate: !c.deterministicPassed,
      eligible: !gateFailed,
      qualityScore: effectiveScore,
      rank: 0,
      tier,
      reason,
    };
  });

  scored.sort((a, b) => {
    if (a.eligible !== b.eligible) return a.eligible ? -1 : 1;
    return b.qualityScore - a.qualityScore;
  });

  return scored.map((row, idx) => ({ ...row, rank: idx + 1 }));
}

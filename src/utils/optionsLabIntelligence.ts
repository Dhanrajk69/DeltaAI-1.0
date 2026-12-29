import { DELTA_GST_RATE } from './pairSpecs';
import {
  computeBlackScholesGreeks,
  computeSpotIvScenarioMatrix,
  computeStrategyGreeksReport,
  evaluateOptionsVolAndLiquidity,
  normalizeImpliedVolatilityDecimal,
  type GreeksCalculationLegInput,
} from './optionsGreeksEngine';
import {
  estimateOptionsLegFeeUsd,
  resolveVerifiedOptionContractValue,
} from './optionsStrategyPayoffEngine';

/**
 * Unified Options Lab Reliability, Risk, Sizing, Profit-Management & Analytics Layer.
 *
 * Reuses existing Options Lab modules (`optionsStrategyPayoffEngine.ts`,
 * `optionsGreeksEngine.ts`, `pairSpecs.ts`) — ZERO duplicate P&L, Greeks, or
 * signal engines. Maintains strict Paper/Live isolation across every evaluation.
 */

export const DEFAULT_OPTIONS_SLIPPAGE_PCT_OF_SPREAD = 0.25; // 25% of live bid/ask spread slippage assumption
export const DEFAULT_MAX_OPTION_QUOTE_AGE_MS = 45_000;
export const DEFAULT_MAX_OPTION_SPREAD_PCT = 12.0;
export const DEFAULT_MIN_SAFE_DTE_DAYS = 2;

export type OptionsMode = 'PAPER' | 'LIVE';

export interface OptionsChainLegQuote {
  id?: string;
  symbol: string;
  underlying?: string;
  type: 'CALL' | 'PUT';
  action: 'BUY' | 'SELL';
  strike: number;
  contracts: number;
  contractValue?: number | null;
  minOrderQty?: number;
  entryPremium: number;
  markPremium?: number;
  bestBid?: number;
  bestAsk?: number;
  bidSize?: number;
  askSize?: number;
  volume24h?: number;
  openInterest?: number;
  iv?: number | null;
  expiryTimestampUtc?: number;
  dte?: number;
  quoteTimestampMs?: number;
  realizedPnlUsd?: number;
  feePaidUsd?: number;
  delta?: number | null;
  gamma?: number | null;
  theta?: number | null;
  vega?: number | null;
  greeksSource?: 'EXCHANGE_CONFIRMED' | 'ESTIMATED_MODEL' | 'MISSING';
}

/* ============================================================================
 * 1. P0 — LIVE OPTIONS CHAIN FRESHNESS & QUALITY GATE
 * ============================================================================ */

export interface OptionsChainLegHealth {
  symbol: string;
  fresh: boolean;
  hasTwoSidedQuote: boolean;
  spreadPct: number | null;
  ageMs: number | null;
  contractValue: number | null;
  minOrderQtyOk: boolean;
  issues: string[];
}

export interface OptionsChainFreshnessReport {
  passed: boolean;
  isStaleOrUnavailable: boolean;
  checkedAtMs: number;
  maxSpreadPct: number;
  maxQuoteAgeMs: number;
  legHealth: OptionsChainLegHealth[];
  staleLegs: string[];
  missingQuoteLegs: string[];
  wideSpreadLegs: string[];
  minQtyInvalidLegs: string[];
  blockReasons: string[];
}

export function evaluateOptionsChainFreshness(params: {
  legs: OptionsChainLegQuote[];
  nowMs?: number;
  maxQuoteAgeMs?: number;
  maxSpreadPct?: number;
  requireQuoteTimestamp?: boolean;
}): OptionsChainFreshnessReport {
  const nowMs = params.nowMs ?? Date.now();
  const maxQuoteAgeMs = params.maxQuoteAgeMs ?? DEFAULT_MAX_OPTION_QUOTE_AGE_MS;
  const maxSpreadPct = params.maxSpreadPct ?? DEFAULT_MAX_OPTION_SPREAD_PCT;

  const legHealth: OptionsChainLegHealth[] = [];
  const staleLegs: string[] = [];
  const missingQuoteLegs: string[] = [];
  const wideSpreadLegs: string[] = [];
  const minQtyInvalidLegs: string[] = [];
  const blockReasons: string[] = [];

  if (!Array.isArray(params.legs) || params.legs.length === 0) {
    return {
      passed: false,
      isStaleOrUnavailable: true,
      checkedAtMs: nowMs,
      maxSpreadPct,
      maxQuoteAgeMs,
      legHealth: [],
      staleLegs: [],
      missingQuoteLegs: [],
      wideSpreadLegs: [],
      minQtyInvalidLegs: [],
      blockReasons: ['No option legs present to validate.'],
    };
  }

  for (const leg of params.legs) {
    const issues: string[] = [];
    const bid = Number(leg.bestBid ?? 0);
    const ask = Number(leg.bestAsk ?? 0);
    const mark = Number(leg.markPremium ?? leg.entryPremium ?? 0);
    const contractValue = resolveVerifiedOptionContractValue(leg);

    if (!contractValue || contractValue <= 0) {
      issues.push(`Invalid contract multiplier for ${leg.symbol}.`);
      blockReasons.push(`Invalid contract multiplier for ${leg.symbol}.`);
    }

    const hasTwoSidedQuote = bid > 0 && ask > 0 && ask >= bid;
    let spreadPct: number | null = null;
    if (!hasTwoSidedQuote) {
      missingQuoteLegs.push(leg.symbol);
      issues.push(`Missing/invalid two-sided quote (bid=${bid}, ask=${ask}).`);
      blockReasons.push(`Unavailable executable quote for ${leg.symbol}.`);
    } else {
      const mid = (bid + ask) / 2;
      spreadPct = mid > 0 ? +(((ask - bid) / mid) * 100).toFixed(2) : null;
      if (spreadPct !== null && spreadPct > maxSpreadPct) {
        wideSpreadLegs.push(leg.symbol);
        issues.push(`Spread ${spreadPct.toFixed(2)}% > ${maxSpreadPct.toFixed(1)}% cap.`);
        blockReasons.push(
          `Spread on ${leg.symbol} (${spreadPct.toFixed(2)}%) exceeds max ${maxSpreadPct.toFixed(1)}%.`
        );
      }
    }

    if (!Number.isFinite(mark) || mark <= 0) {
      if (!missingQuoteLegs.includes(leg.symbol)) missingQuoteLegs.push(leg.symbol);
      issues.push('Unavailable mark premium.');
      blockReasons.push(`Mark premium unavailable for ${leg.symbol}.`);
    }

    let fresh = true;
    let ageMs: number | null = null;
    const rawTs = Number(leg.quoteTimestampMs ?? 0);
    if (rawTs > 0 && Number.isFinite(rawTs)) {
      ageMs = Math.max(0, nowMs - rawTs);
      if (ageMs > maxQuoteAgeMs) {
        fresh = false;
        staleLegs.push(leg.symbol);
        issues.push(`Stale quote (${Math.round(ageMs / 1000)}s old).`);
        blockReasons.push(
          `Stale option premium for ${leg.symbol} (${Math.round(ageMs / 1000)}s old > ${Math.round(maxQuoteAgeMs / 1000)}s).`
        );
      }
    } else if (params.requireQuoteTimestamp) {
      fresh = false;
      staleLegs.push(leg.symbol);
      issues.push('Missing quote timestamp.');
      blockReasons.push(`Missing market-data timestamp for ${leg.symbol}.`);
    }

    const minQty = Math.max(1, Number(leg.minOrderQty ?? 1));
    const minQtyOk = Number(leg.contracts || 0) >= minQty;
    if (!minQtyOk) {
      minQtyInvalidLegs.push(leg.symbol);
      issues.push(`Contracts ${leg.contracts} below minOrderQty ${minQty}.`);
      blockReasons.push(`${leg.symbol} quantity ${leg.contracts} below minimum ${minQty}.`);
    }

    legHealth.push({
      symbol: leg.symbol,
      fresh,
      hasTwoSidedQuote,
      spreadPct,
      ageMs,
      contractValue: contractValue ?? null,
      minOrderQtyOk: minQtyOk,
      issues,
    });
  }

  return {
    passed: blockReasons.length === 0,
    isStaleOrUnavailable: staleLegs.length > 0 || missingQuoteLegs.length > 0,
    checkedAtMs: nowMs,
    maxSpreadPct,
    maxQuoteAgeMs,
    legHealth,
    staleLegs,
    missingQuoteLegs,
    wideSpreadLegs,
    minQtyInvalidLegs,
    blockReasons,
  };
}

/* ============================================================================
 * 2. P0 — CONTRACT-AWARE NET OPTIONS STRATEGY P&L (MARK VS BID/ASK LIQUIDATION)
 * ============================================================================ */

export interface OptionLegPnlBreakdown {
  symbol: string;
  action: 'BUY' | 'SELL';
  type: 'CALL' | 'PUT';
  strike: number;
  contracts: number;
  contractValue: number;
  entryPremium: number;
  markPremium: number;
  exitLiquidationPremium: number;
  liquidationPriceSource: 'BID_ASK' | 'MARK_FALLBACK';
  grossMarkPnlUsd: number;
  grossLiquidationPnlUsd: number;
  realizedPnlUsd: number;
  entryFeeUsd: number;
  estimatedExitFeeUsd: number;
  gstUsd: number;
  estimatedSlippageUsd: number;
  netMarkPnlUsd: number;
  netLiquidationPnlUsd: number;
}

export interface OptionsNetStrategyPnlReport {
  mode: OptionsMode;
  legs: OptionLegPnlBreakdown[];
  grossMarkUnrealizedUsd: number;
  grossLiquidationUnrealizedUsd: number;
  totalRealizedPnlUsd: number;
  totalFeesUsd: number;
  totalGstUsd: number;
  totalEstimatedSlippageUsd: number;
  netMarkStrategyPnlUsd: number;
  netLiquidationStrategyPnlUsd: number;
  /** True when mark shows a profit but realistic bid/ask exit produces a loss. */
  markVsLiquidationDivergence: boolean;
  /** Spread/slippage drag between theoretical mark and executable liquidation exit. */
  liquidationDragUsd: number;
  hasEstimatedLiquidation: boolean;
}

export function computeOptionsNetStrategyPnl(params: {
  mode: OptionsMode;
  legs: OptionsChainLegQuote[];
  slippageSpreadFraction?: number;
  exitIsMaker?: boolean;
}): OptionsNetStrategyPnlReport {
  const mode: OptionsMode = params.mode === 'LIVE' ? 'LIVE' : 'PAPER';
  const slipFrac =
    typeof params.slippageSpreadFraction === 'number' && params.slippageSpreadFraction >= 0
      ? Math.min(1.0, params.slippageSpreadFraction)
      : DEFAULT_OPTIONS_SLIPPAGE_PCT_OF_SPREAD;

  let grossMarkUnrealizedUsd = 0;
  let grossLiquidationUnrealizedUsd = 0;
  let totalRealizedPnlUsd = 0;
  let totalFeesUsd = 0;
  let totalGstUsd = 0;
  let totalEstimatedSlippageUsd = 0;
  let hasEstimatedLiquidation = false;

  const legBreakdowns: OptionLegPnlBreakdown[] = [];

  for (const leg of params.legs) {
    const mult = resolveVerifiedOptionContractValue(leg) ?? 0.001;
    const contracts = Math.max(0, Number(leg.contracts || 0));
    const coinQty = contracts * mult;
    const entry = Math.max(0, Number(leg.entryPremium || 0));
    const mark = Math.max(0, Number(leg.markPremium ?? entry));
    const bid = Number(leg.bestBid ?? 0);
    const ask = Number(leg.bestAsk ?? 0);
    const hasTwoSided = bid > 0 && ask > 0 && ask >= bid;

    // Executable exit side: SELL a long leg at bestBid; BUY back a short leg at bestAsk
    const exitLiquidationPremium = hasTwoSided
      ? leg.action === 'BUY'
        ? bid
        : ask
      : mark;
    if (!hasTwoSided) hasEstimatedLiquidation = true;

    const sign = leg.action === 'BUY' ? 1 : -1;
    const grossMark = (mark - entry) * sign * coinQty;
    const grossLiq = (exitLiquidationPremium - entry) * sign * coinQty;
    const realized = Number(leg.realizedPnlUsd || 0);

    // Reuses estimateOptionsLegFeeUsd (0% GST-exclusive base fee estimate from payoff engine)
    const entryFeeBase =
      typeof leg.feePaidUsd === 'number' && leg.feePaidUsd > 0
        ? leg.feePaidUsd
        : estimateOptionsLegFeeUsd({
            premium: entry,
            contracts,
            contractValue: mult,
            isMaker: false,
          });
    const exitFeeBase = estimateOptionsLegFeeUsd({
      premium: exitLiquidationPremium,
      contracts,
      contractValue: mult,
      isMaker: Boolean(params.exitIsMaker),
    });
    const gstUsd = (entryFeeBase + exitFeeBase) * DELTA_GST_RATE;
    const spreadWidth = hasTwoSided ? Math.max(0, ask - bid) : 0;
    const estSlippageUsd = spreadWidth * slipFrac * coinQty;

    const legTotalCost = entryFeeBase + exitFeeBase + gstUsd + estSlippageUsd;
    const netMark = grossMark + realized - legTotalCost;
    const netLiq = grossLiq + realized - legTotalCost;

    grossMarkUnrealizedUsd += grossMark;
    grossLiquidationUnrealizedUsd += grossLiq;
    totalRealizedPnlUsd += realized;
    totalFeesUsd += entryFeeBase + exitFeeBase;
    totalGstUsd += gstUsd;
    totalEstimatedSlippageUsd += estSlippageUsd;

    legBreakdowns.push({
      symbol: leg.symbol,
      action: leg.action,
      type: leg.type,
      strike: leg.strike,
      contracts,
      contractValue: mult,
      entryPremium: +entry.toFixed(4),
      markPremium: +mark.toFixed(4),
      exitLiquidationPremium: +exitLiquidationPremium.toFixed(4),
      liquidationPriceSource: hasTwoSided ? 'BID_ASK' : 'MARK_FALLBACK',
      grossMarkPnlUsd: +grossMark.toFixed(2),
      grossLiquidationPnlUsd: +grossLiq.toFixed(2),
      realizedPnlUsd: +realized.toFixed(2),
      entryFeeUsd: +entryFeeBase.toFixed(4),
      estimatedExitFeeUsd: +exitFeeBase.toFixed(4),
      gstUsd: +gstUsd.toFixed(4),
      estimatedSlippageUsd: +estSlippageUsd.toFixed(4),
      netMarkPnlUsd: +netMark.toFixed(2),
      netLiquidationPnlUsd: +netLiq.toFixed(2),
    });
  }

  const totalCostUsd = totalFeesUsd + totalGstUsd + totalEstimatedSlippageUsd;
  const netMarkStrategyPnlUsd = +(
    grossMarkUnrealizedUsd +
    totalRealizedPnlUsd -
    totalCostUsd
  ).toFixed(2);
  const netLiquidationStrategyPnlUsd = +(
    grossLiquidationUnrealizedUsd +
    totalRealizedPnlUsd -
    totalCostUsd
  ).toFixed(2);
  const liquidationDragUsd = +(netMarkStrategyPnlUsd - netLiquidationStrategyPnlUsd).toFixed(2);
  const markVsLiquidationDivergence =
    netMarkStrategyPnlUsd > 0 && netLiquidationStrategyPnlUsd <= 0;

  return {
    mode,
    legs: legBreakdowns,
    grossMarkUnrealizedUsd: +grossMarkUnrealizedUsd.toFixed(2),
    grossLiquidationUnrealizedUsd: +grossLiquidationUnrealizedUsd.toFixed(2),
    totalRealizedPnlUsd: +totalRealizedPnlUsd.toFixed(2),
    totalFeesUsd: +totalFeesUsd.toFixed(2),
    totalGstUsd: +totalGstUsd.toFixed(2),
    totalEstimatedSlippageUsd: +totalEstimatedSlippageUsd.toFixed(2),
    netMarkStrategyPnlUsd,
    netLiquidationStrategyPnlUsd,
    markVsLiquidationDivergence,
    liquidationDragUsd,
    hasEstimatedLiquidation,
  };
}

/* ============================================================================
 * 3. P0 — MULTI-LEG EXECUTION SAFETY & RECONCILIATION
 * ============================================================================ */

export type LegExecutionState =
  | 'PENDING'
  | 'PARTIAL'
  | 'FILLED'
  | 'FAILED'
  | 'CANCELLED'
  | 'TIMEOUT';

export interface MultiLegExecutionSnapshot {
  symbol: string;
  action: 'BUY' | 'SELL';
  type: 'CALL' | 'PUT';
  targetContracts: number;
  filledContracts: number;
  avgFillPrice?: number;
  orderId?: string | null;
  state: LegExecutionState;
  updatedAtMs: number;
}

export type MultiLegReconciliationStatus =
  | 'RECONCILED'
  | 'PARTIAL_FILL'
  | 'UNHEDGED_EXPOSURE'
  | 'TIMEOUT'
  | 'MISSING_LEG';

export interface EmergencyReductionAction {
  symbol: string;
  action: 'CLOSE_SHORT_EXPOSURE' | 'BUY_PROTECTIVE_WING' | 'CANCEL_RESTING';
  contracts: number;
  reason: string;
}

export interface MultiLegReconciliationReport {
  mode: OptionsMode;
  status: MultiLegReconciliationStatus;
  allLegsFilled: boolean;
  hasUnhedgedShortExposure: boolean;
  unhedgedShortContracts: number;
  timedOutLegs: string[];
  incompleteLegs: string[];
  emergencyActions: EmergencyReductionAction[];
  /** Suggested leg execution sequence: protective LONG legs first, SHORT legs second. */
  recommendedFillSequence: string[];
  safeToProceed: boolean;
  summary: string;
}

export function reconcileMultiLegExecution(params: {
  mode: OptionsMode;
  legs: MultiLegExecutionSnapshot[];
  executionStartedAtMs: number;
  nowMs?: number;
  timeoutMs?: number;
  maxUnhedgedShortContracts?: number;
}): MultiLegReconciliationReport {
  const mode: OptionsMode = params.mode === 'LIVE' ? 'LIVE' : 'PAPER';
  const nowMs = params.nowMs ?? Date.now();
  const timeoutMs = params.timeoutMs ?? 15_000;
  const maxUnhedged = Math.max(0, Number(params.maxUnhedgedShortContracts ?? 0));

  // Protective BUY legs must always execute first to prevent naked short risk.
  const recommendedFillSequence = [...params.legs]
    .sort((a, b) => (a.action === b.action ? 0 : a.action === 'BUY' ? -1 : 1))
    .map((l) => `${l.action} ${l.targetContracts} ${l.symbol}`);

  const timedOutLegs: string[] = [];
  const incompleteLegs: string[] = [];
  const emergencyActions: EmergencyReductionAction[] = [];

  let filledBuyContracts = 0;
  let filledSellContracts = 0;

  for (const leg of params.legs) {
    const filled = Math.max(0, Number(leg.filledContracts || 0));
    const target = Math.max(0, Number(leg.targetContracts || 0));
    const isComplete = leg.state === 'FILLED' && filled >= target && target > 0;
    const isTimedOut =
      leg.state === 'TIMEOUT' ||
      (!isComplete &&
        (leg.state === 'PENDING' || leg.state === 'PARTIAL') &&
        nowMs - params.executionStartedAtMs > timeoutMs);

    if (leg.action === 'BUY') filledBuyContracts += filled;
    else filledSellContracts += filled;

    if (isTimedOut) timedOutLegs.push(leg.symbol);
    if (!isComplete) incompleteLegs.push(leg.symbol);
  }

  // Detect net short exposure exceeding protective long coverage
  const netShortUnhedged = Math.max(0, filledSellContracts - filledBuyContracts);
  const hasUnhedgedShortExposure = netShortUnhedged > maxUnhedged;

  if (hasUnhedgedShortExposure) {
    let remainingToClose = netShortUnhedged;
    for (const leg of params.legs) {
      if (leg.action === 'SELL' && leg.filledContracts > 0 && remainingToClose > 0) {
        const closeQty = Math.min(leg.filledContracts, remainingToClose);
        emergencyActions.push({
          symbol: leg.symbol,
          action: 'CLOSE_SHORT_EXPOSURE',
          contracts: closeQty,
          reason: `Emergency risk reduction: ${closeQty} short ${leg.symbol} contracts lack protective long coverage.`,
        });
        remainingToClose -= closeQty;
      }
    }
  }

  for (const leg of params.legs) {
    if (leg.filledContracts < leg.targetContracts && (leg.state === 'PENDING' || leg.state === 'PARTIAL' || timedOutLegs.includes(leg.symbol))) {
      emergencyActions.push({
        symbol: leg.symbol,
        action: 'CANCEL_RESTING',
        contracts: Math.max(0, leg.targetContracts - leg.filledContracts),
        reason: `Cancel resting unfilled remainder after reconciliation mismatch/timeout.`,
      });
    }
  }

  const allLegsFilled = params.legs.length > 0 && incompleteLegs.length === 0;
  let status: MultiLegReconciliationStatus = 'RECONCILED';
  let summary = `[${mode}] All ${params.legs.length} option legs reconciled cleanly.`;

  if (hasUnhedgedShortExposure) {
    status = 'UNHEDGED_EXPOSURE';
    summary = `[${mode}] CRITICAL: ${netShortUnhedged} unhedged short contracts detected — trigger emergency risk reduction immediately.`;
  } else if (timedOutLegs.length > 0) {
    status = 'TIMEOUT';
    summary = `[${mode}] Execution timeout on leg(s): ${timedOutLegs.join(', ')}. Cancel resting orders and reconcile.`;
  } else if (params.legs.some((l) => l.state === 'FAILED' || l.state === 'CANCELLED')) {
    status = 'MISSING_LEG';
    summary = `[${mode}] Missing leg(s) (${incompleteLegs.join(', ')}) — hedge or flatten before next adjustment.`;
  } else if (!allLegsFilled) {
    status = 'PARTIAL_FILL';
    summary = `[${mode}] Partial fill across ${incompleteLegs.join(', ')} — awaiting completion or manual cancel.`;
  }

  return {
    mode,
    status,
    allLegsFilled,
    hasUnhedgedShortExposure,
    unhedgedShortContracts: netShortUnhedged,
    timedOutLegs,
    incompleteLegs,
    emergencyActions,
    recommendedFillSequence,
    safeToProceed: allLegsFilled && !hasUnhedgedShortExposure,
    summary,
  };
}

/* ============================================================================
 * 4. P0 — PRE-EXECUTION OPTIONS RISK, GREEKS & MARGIN GATE
 * ============================================================================ */

export interface OptionsRiskValidationResult {
  mode: OptionsMode;
  passed: boolean;
  isDefinedRisk: boolean;
  maxTheoreticalLossUsd: number | null;
  marginRequiredUsd: number;
  availableCollateralUsd: number;
  existingExposureUsd: number;
  dteDays: number | null;
  blockCodes: string[];
  blockReasons: string[];
  warnings: string[];
  greeksSummary: {
    netDelta: number | null;
    netGamma: number | null;
    netTheta: number | null;
    netVega: number | null;
    averageIvPct: number | null;
  };
}

export function isDefinedRiskOptionStructure(legs: OptionsChainLegQuote[]): boolean {
  let shortCallQty = 0;
  let longCallQty = 0;
  let shortPutQty = 0;
  let longPutQty = 0;
  for (const l of legs) {
    const qty = Math.max(0, Number(l.contracts || 0));
    if (l.type === 'CALL') {
      if (l.action === 'SELL') shortCallQty += qty;
      else longCallQty += qty;
    } else {
      if (l.action === 'SELL') shortPutQty += qty;
      else longPutQty += qty;
    }
  }
  return shortCallQty <= longCallQty && shortPutQty <= longPutQty;
}

export function validateOptionsStrategyRisk(params: {
  mode: OptionsMode;
  legs: OptionsChainLegQuote[];
  underlyingSpot: number;
  maxTheoreticalLossUsd: number | null;
  marginRequiredUsd: number;
  availableCollateralUsd: number;
  existingExposureUsd?: number;
  maxRiskBudgetUsd?: number;
  maxPortfolioExposureUsd?: number;
  minDteDays?: number;
  allowUnboundedLoss?: boolean;
  maxSpreadPct?: number;
  nowMs?: number;
}): OptionsRiskValidationResult {
  const mode: OptionsMode = params.mode === 'LIVE' ? 'LIVE' : 'PAPER';
  const nowMs = params.nowMs ?? Date.now();
  const minDteDays = params.minDteDays ?? DEFAULT_MIN_SAFE_DTE_DAYS;
  const blockCodes: string[] = [];
  const blockReasons: string[] = [];
  const warnings: string[] = [];

  const isDefinedRisk = isDefinedRiskOptionStructure(params.legs);
  if (!isDefinedRisk && !params.allowUnboundedLoss) {
    blockCodes.push('UNBOUNDED_RISK_BLOCKED');
    blockReasons.push(
      'Strategy contains uncovered short-option risk without explicit unbounded-loss permission.'
    );
  }

  const chainHealth = evaluateOptionsChainFreshness({
    legs: params.legs,
    nowMs,
    maxSpreadPct: params.maxSpreadPct,
  });
  if (!chainHealth.passed) {
    blockCodes.push(
      chainHealth.isStaleOrUnavailable ? 'STALE_OR_MISSING_CHAIN' : 'LIQUIDITY_SPREAD_CAP'
    );
    blockReasons.push(...chainHealth.blockReasons);
  }

  const marginReq = Math.max(0, Number(params.marginRequiredUsd || 0));
  const collateral = Math.max(0, Number(params.availableCollateralUsd || 0));
  if (marginReq > collateral) {
    blockCodes.push('INSUFFICIENT_COLLATERAL');
    blockReasons.push(
      `Required margin $${marginReq.toFixed(2)} exceeds available ${mode} collateral $${collateral.toFixed(2)}.`
    );
  }

  const existingExp = Math.max(0, Number(params.existingExposureUsd || 0));
  if (
    typeof params.maxPortfolioExposureUsd === 'number' &&
    params.maxPortfolioExposureUsd > 0 &&
    existingExp + marginReq > params.maxPortfolioExposureUsd
  ) {
    blockCodes.push('EXPOSURE_CAP');
    blockReasons.push(
      `Total exposure $${(existingExp + marginReq).toFixed(2)} exceeds cap $${params.maxPortfolioExposureUsd.toFixed(2)}.`
    );
  }

  if (
    typeof params.maxRiskBudgetUsd === 'number' &&
    params.maxRiskBudgetUsd > 0 &&
    params.maxTheoreticalLossUsd !== null &&
    params.maxTheoreticalLossUsd > params.maxRiskBudgetUsd
  ) {
    blockCodes.push('MAX_LOSS_EXCEEDS_BUDGET');
    blockReasons.push(
      `Max theoretical loss $${params.maxTheoreticalLossUsd.toFixed(2)} exceeds approved risk budget $${params.maxRiskBudgetUsd.toFixed(2)}.`
    );
  }

  // Expiry proximity check
  let minDte: number | null = null;
  for (const leg of params.legs) {
    const legDte =
      Number.isFinite(Number(leg.expiryTimestampUtc)) && Number(leg.expiryTimestampUtc) > nowMs
        ? (Number(leg.expiryTimestampUtc) - nowMs) / 86_400_000
        : Number.isFinite(Number(leg.dte))
        ? Number(leg.dte)
        : null;
    if (legDte !== null) {
      minDte = minDte === null ? legDte : Math.min(minDte, legDte);
    }
  }
  if (minDte !== null && minDte < minDteDays) {
    warnings.push(
      `Near-expiry contract (${minDte.toFixed(2)} DTE < ${minDteDays} DTE safe threshold) carries elevated Gamma risk.`
    );
  }

  // Reuse optionsGreeksEngine.ts directly
  const greeksInputs: GreeksCalculationLegInput[] = params.legs.map((l) => ({
    id: l.id,
    symbol: l.symbol,
    type: l.type,
    action: l.action,
    strike: l.strike,
    contracts: l.contracts,
    contractValue: l.contractValue,
    entryPremium: l.entryPremium,
    markPremium: l.markPremium,
    expiryTimestampUtc: l.expiryTimestampUtc,
    dte: l.dte,
    delta: l.delta,
    gamma: l.gamma,
    theta: l.theta,
    vega: l.vega,
    iv: l.iv,
    greeksSource: l.greeksSource,
  }));
  const greeks = computeStrategyGreeksReport(greeksInputs, params.underlyingSpot, nowMs);
  if (greeks.vegaStatus === 'High Risk') {
    warnings.push(`Elevated Vega exposure (${greeks.netVega?.toFixed(2)}).`);
  }
  if (greeks.hasMissingGreeks) {
    warnings.push(`Incomplete Greeks on leg(s): ${greeks.missingGreeksLegs.join(', ')}.`);
  }

  return {
    mode,
    passed: blockCodes.length === 0,
    isDefinedRisk,
    maxTheoreticalLossUsd: params.maxTheoreticalLossUsd,
    marginRequiredUsd: +marginReq.toFixed(2),
    availableCollateralUsd: +collateral.toFixed(2),
    existingExposureUsd: +existingExp.toFixed(2),
    dteDays: minDte !== null ? +minDte.toFixed(2) : null,
    blockCodes,
    blockReasons,
    warnings,
    greeksSummary: {
      netDelta: greeks.netDelta,
      netGamma: greeks.netGamma,
      netTheta: greeks.netTheta,
      netVega: greeks.netVega,
      averageIvPct: greeks.averageIvPct,
    },
  };
}

/* ============================================================================
 * 5. P1 — INTELLIGENT OPTIONS STRATEGY SELECTION (CANDIDATES ONLY)
 * ============================================================================ */

export interface OptionsStrategyRecommendation {
  primaryStrategy: string;
  alternatives: string[];
  marketRegimeLabel: string;
  ivRegimeLabel: 'ELEVATED_IV' | 'LOW_IV' | 'NORMAL_IV' | 'UNKNOWN';
  definedRiskPreferred: true;
  rationale: string;
  warnings: string[];
}

export function recommendOptionsStrategy(params: {
  trendBias: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  adx14?: number | null;
  ivPct?: number | null;
  historicalVolPct?: number | null;
  ivRankPct?: number | null;
  expectedLargeMove?: boolean;
}): OptionsStrategyRecommendation {
  const adx = Number(params.adx14 ?? 0);
  const iv = Number(params.ivPct ?? 0);
  const hv = Number(params.historicalVolPct ?? 0);
  const ivRank = params.ivRankPct ?? null;

  const isElevatedIv =
    (ivRank !== null && ivRank >= 60) || (iv > 0 && hv > 0 && iv - hv >= 8) || iv >= 65;
  const isLowIv =
    (ivRank !== null && ivRank <= 30) || (iv > 0 && hv > 0 && iv - hv <= -5) || (iv > 0 && iv <= 40);
  const ivRegimeLabel: OptionsStrategyRecommendation['ivRegimeLabel'] =
    iv <= 0 && ivRank === null
      ? 'UNKNOWN'
      : isElevatedIv
      ? 'ELEVATED_IV'
      : isLowIv
      ? 'LOW_IV'
      : 'NORMAL_IV';

  const isStrongTrend = adx >= 25;
  const isRangeBound = adx > 0 && adx < 18;
  const warnings: string[] = [
    'Candidate recommendation only — verify liquidity, spreads, and risk caps before execution.',
  ];

  if (params.expectedLargeMove && params.trendBias === 'NEUTRAL') {
    return {
      primaryStrategy: isElevatedIv ? 'Defined-Risk Iron Condor' : 'Long Strangle',
      alternatives: isElevatedIv ? ['Iron Butterfly', 'Long Straddle'] : ['Long Straddle', 'Long Call'],
      marketRegimeLabel: 'VOLATILITY EXPANSION / UNCERTAIN DIRECTION',
      ivRegimeLabel,
      definedRiskPreferred: true,
      rationale: isElevatedIv
        ? 'High implied volatility favors defined-risk premium selling unless an event breakout is imminent.'
        : 'Low/normal IV with large expected move favors convex long-volatility Strangle/Straddle.',
      warnings,
    };
  }

  if (params.trendBias === 'BULLISH') {
    if (isElevatedIv) {
      return {
        primaryStrategy: 'Bull Put Credit Spread',
        alternatives: ['Bull Call Debit Spread', 'Long Call'],
        marketRegimeLabel: isStrongTrend ? 'STRONG BULLISH + ELEVATED IV' : 'BULLISH + ELEVATED IV',
        ivRegimeLabel,
        definedRiskPreferred: true,
        rationale:
          'Elevated IV favors defined-risk bullish Credit Spread to capture Theta & IV compression with capped loss.',
        warnings,
      };
    }
    return {
      primaryStrategy: 'Bull Call Debit Spread',
      alternatives: ['Long Call', 'Bull Put Credit Spread'],
      marketRegimeLabel: isStrongTrend ? 'STRONG BULLISH TREND' : 'BULLISH BIAS',
      ivRegimeLabel,
      definedRiskPreferred: true,
      rationale: isLowIv
        ? 'Low IV keeps Debit Spread / Long Call convex entry costs attractive.'
        : 'Defined-risk Bull Call Spread captures upside while offsetting Theta decay.',
      warnings,
    };
  }

  if (params.trendBias === 'BEARISH') {
    if (isElevatedIv) {
      return {
        primaryStrategy: 'Bear Call Credit Spread',
        alternatives: ['Bear Put Debit Spread', 'Long Put'],
        marketRegimeLabel: isStrongTrend ? 'STRONG BEARISH + ELEVATED IV' : 'BEARISH + ELEVATED IV',
        ivRegimeLabel,
        definedRiskPreferred: true,
        rationale:
          'Elevated IV favors defined-risk bearish Credit Spread to harvest premium with capped downside risk.',
        warnings,
      };
    }
    return {
      primaryStrategy: 'Bear Put Debit Spread',
      alternatives: ['Long Put', 'Bear Call Credit Spread'],
      marketRegimeLabel: isStrongTrend ? 'STRONG BEARISH TREND' : 'BEARISH BIAS',
      ivRegimeLabel,
      definedRiskPreferred: true,
      rationale: isLowIv
        ? 'Low IV keeps Bear Put Spread / Long Put downside protection efficient.'
        : 'Defined-risk Bear Put Spread captures downside momentum while containing premium decay.',
      warnings,
    };
  }

  if (isRangeBound || isElevatedIv) {
    return {
      primaryStrategy: 'Defined-Risk Iron Condor',
      alternatives: ['Bull Put Credit Spread', 'Bear Call Credit Spread'],
      marketRegimeLabel: isRangeBound ? 'RANGE-BOUND (ADX < 18)' : 'NEUTRAL + ELEVATED IV',
      ivRegimeLabel,
      definedRiskPreferred: true,
      rationale:
        'Range-bound ADX and/or elevated IV favor defined-risk Iron Condor collecting bilateral Theta with capped wings.',
      warnings,
    };
  }

  return {
    primaryStrategy: 'Defined-Risk Iron Condor',
    alternatives: ['Long Strangle', 'Bull Call Debit Spread'],
    marketRegimeLabel: 'NEUTRAL / TRANSITION',
    ivRegimeLabel,
    definedRiskPreferred: true,
    rationale: 'No clear directional conviction; keep risk tightly defined or wait for breakout confirmation.',
    warnings,
  };
}

/* ============================================================================
 * 6. P1 — ADAPTIVE DEFINED-RISK OPTIONS POSITION SIZING
 *    Formula: floor(Approved Risk Budget / Max Net Loss Per Lot)
 *    Then capped by margin, liquidity, min qty, and remaining exposure budget.
 * ============================================================================ */

export interface AdaptiveOptionsSizingResult {
  mode: OptionsMode;
  approved: boolean;
  approvedLots: number;
  riskBasedLots: number;
  marginBasedLots: number;
  liquidityBasedLots: number | null;
  exposureBasedLots: number | null;
  limitingFactor: 'RISK' | 'MARGIN' | 'LIQUIDITY' | 'EXPOSURE' | 'MIN_QTY';
  approvedRiskBudgetUsd: number;
  maxNetLossPerLotUsd: number;
  totalMaxLossUsd: number;
  marginRequiredPerLotUsd: number;
  totalMarginRequiredUsd: number;
  skipReasonCode: string | null;
  skipReason: string | null;
}

export function computeAdaptiveOptionsPositionSize(params: {
  mode: OptionsMode;
  approvedRiskBudgetUsd: number;
  maxNetLossPerLotUsd: number;
  marginPerLotUsd: number;
  availableMarginUsd: number;
  maxLiquidityLots?: number;
  existingExposureUsd?: number;
  maxPortfolioExposureUsd?: number;
  minLotQty?: number;
}): AdaptiveOptionsSizingResult {
  const mode: OptionsMode = params.mode === 'LIVE' ? 'LIVE' : 'PAPER';
  const riskBudget = Math.max(0, Number(params.approvedRiskBudgetUsd || 0));
  const maxLossPerLot = Number(params.maxNetLossPerLotUsd || 0);
  const marginPerLot = Math.max(0, Number(params.marginPerLotUsd || 0));
  const availMargin = Math.max(0, Number(params.availableMarginUsd || 0));
  const minQty = Math.max(1, Math.round(Number(params.minLotQty ?? 1)));

  if (!Number.isFinite(maxLossPerLot) || maxLossPerLot <= 0) {
    return {
      mode,
      approved: false,
      approvedLots: 0,
      riskBasedLots: 0,
      marginBasedLots: 0,
      liquidityBasedLots: null,
      exposureBasedLots: null,
      limitingFactor: 'RISK',
      approvedRiskBudgetUsd: +riskBudget.toFixed(2),
      maxNetLossPerLotUsd: 0,
      totalMaxLossUsd: 0,
      marginRequiredPerLotUsd: +marginPerLot.toFixed(2),
      totalMarginRequiredUsd: 0,
      skipReasonCode: 'INVALID_MAX_LOSS',
      skipReason: 'Cannot size strategy without a positive defined max net loss per lot.',
    };
  }

  const riskBasedLots = Math.floor(riskBudget / maxLossPerLot);
  const marginBasedLots = marginPerLot > 0 ? Math.floor(availMargin / marginPerLot) : riskBasedLots;
  const liquidityBasedLots =
    typeof params.maxLiquidityLots === 'number' && Number.isFinite(params.maxLiquidityLots)
      ? Math.max(0, Math.floor(params.maxLiquidityLots))
      : null;

  let exposureBasedLots: number | null = null;
  if (
    typeof params.maxPortfolioExposureUsd === 'number' &&
    params.maxPortfolioExposureUsd > 0 &&
    marginPerLot > 0
  ) {
    const remainingExp = Math.max(
      0,
      params.maxPortfolioExposureUsd - Math.max(0, Number(params.existingExposureUsd || 0))
    );
    exposureBasedLots = Math.floor(remainingExp / marginPerLot);
  }

  const bounds: Array<{ tag: AdaptiveOptionsSizingResult['limitingFactor']; lots: number }> = [
    { tag: 'RISK', lots: riskBasedLots },
    { tag: 'MARGIN', lots: marginBasedLots },
  ];
  if (liquidityBasedLots !== null) {
    bounds.push({ tag: 'LIQUIDITY', lots: liquidityBasedLots });
  }
  if (exposureBasedLots !== null) {
    bounds.push({ tag: 'EXPOSURE', lots: exposureBasedLots });
  }

  let tightest = bounds[0];
  for (let i = 1; i < bounds.length; i++) {
    if (bounds[i].lots < tightest.lots) tightest = bounds[i];
  }

  const approvedLots = tightest.lots >= minQty ? tightest.lots : 0;
  const approved = approvedLots >= minQty;
  const skipReasonCode = approved
    ? null
    : tightest.tag === 'RISK'
    ? 'RISK_CAP'
    : tightest.tag === 'MARGIN'
    ? 'MARGIN_CAP'
    : tightest.tag === 'LIQUIDITY'
    ? 'LIQUIDITY_CAP'
    : 'EXPOSURE_CAP';
  const skipReason = approved
    ? null
    : `Minimum ${minQty} lot(s) exceeds ${tightest.tag} limit (risk=${riskBasedLots}, margin=${marginBasedLots}, liq=${liquidityBasedLots ?? 'N/A'}, exp=${exposureBasedLots ?? 'N/A'}).`;

  return {
    mode,
    approved,
    approvedLots,
    riskBasedLots,
    marginBasedLots,
    liquidityBasedLots,
    exposureBasedLots,
    limitingFactor: approved ? tightest.tag : tightest.tag,
    approvedRiskBudgetUsd: +riskBudget.toFixed(2),
    maxNetLossPerLotUsd: +maxLossPerLot.toFixed(2),
    totalMaxLossUsd: +(approvedLots * maxLossPerLot).toFixed(2),
    marginRequiredPerLotUsd: +marginPerLot.toFixed(2),
    totalMarginRequiredUsd: +(approvedLots * marginPerLot).toFixed(2),
    skipReasonCode,
    skipReason,
  };
}

/* ============================================================================
 * 7. P1 — SMART STAGED PROFIT BOOKING (NET STRATEGY P&L, NOT FUTURES POINTS)
 * ============================================================================ */

export interface OptionsStagedProfitPlan {
  mode: OptionsMode;
  currentNetPnlUsd: number;
  peakNetPnlUsd: number;
  maxProfitUsd: number;
  tp1Usd: number;
  tp2Usd: number;
  tp3Usd: number;
  trailingFloorUsd: number | null;
  maxLossStopUsd: number;
  tp1Hit: boolean;
  tp2Hit: boolean;
  tp3Hit: boolean;
  exitSignal:
    | 'HOLD'
    | 'PARTIAL_TP1'
    | 'PARTIAL_TP2'
    | 'FULL_TP3'
    | 'TRAILING_PROTECT'
    | 'MAX_LOSS_EXIT'
    | 'EXPIRY_EXIT'
    | 'IV_CRUSH_EXIT';
  reason: string;
}

export function evaluateOptionsStagedProfitPlan(params: {
  mode: OptionsMode;
  maxProfitUsd: number;
  maxLossUsd: number;
  currentNetLiquidationPnlUsd: number;
  peakNetLiquidationPnlUsd?: number;
  tp1Pct?: number;
  tp2Pct?: number;
  tp3Pct?: number;
  maxLossExitPct?: number;
  trailingGivebackPct?: number;
  hoursToExpiry?: number;
  minHoursBeforeExpiryExit?: number;
  ivCrushRiskDetected?: boolean;
}): OptionsStagedProfitPlan {
  const mode: OptionsMode = params.mode === 'LIVE' ? 'LIVE' : 'PAPER';
  const maxProfit = Math.max(0.01, Number(params.maxProfitUsd || 0));
  const maxLoss = Math.max(0.01, Number(params.maxLossUsd || 0));
  const curNet = Number(params.currentNetLiquidationPnlUsd || 0);
  const peakNet = Math.max(curNet, Number(params.peakNetLiquidationPnlUsd ?? curNet));

  const tp1Usd = +(maxProfit * ((params.tp1Pct ?? 30) / 100)).toFixed(2);
  const tp2Usd = +(maxProfit * ((params.tp2Pct ?? 50) / 100)).toFixed(2);
  const tp3Usd = +(maxProfit * ((params.tp3Pct ?? 75) / 100)).toFixed(2);
  const maxLossStopUsd = +(-maxLoss * ((params.maxLossExitPct ?? 70) / 100)).toFixed(2);
  const givebackFrac = Math.min(0.8, Math.max(0.15, (params.trailingGivebackPct ?? 35) / 100));

  const tp1Hit = peakNet >= tp1Usd;
  const tp2Hit = peakNet >= tp2Usd;
  const tp3Hit = curNet >= tp3Usd;
  const trailingFloorUsd = tp1Hit ? +(peakNet * (1 - givebackFrac)).toFixed(2) : null;

  let exitSignal: OptionsStagedProfitPlan['exitSignal'] = 'HOLD';
  let reason = `Net liquidation P&L $${curNet.toFixed(2)} — next milestone TP1 $${tp1Usd.toFixed(2)}.`;

  if (curNet <= maxLossStopUsd) {
    exitSignal = 'MAX_LOSS_EXIT';
    reason = `Net liquidation P&L $${curNet.toFixed(2)} breached max-loss exit $${maxLossStopUsd.toFixed(2)}.`;
  } else if (
    typeof params.hoursToExpiry === 'number' &&
    params.hoursToExpiry <= (params.minHoursBeforeExpiryExit ?? 6)
  ) {
    exitSignal = 'EXPIRY_EXIT';
    reason = `Contract within ${params.hoursToExpiry.toFixed(1)}h of expiry — close to avoid pin/Gamma risk.`;
  } else if (params.ivCrushRiskDetected && curNet > 0) {
    exitSignal = 'IV_CRUSH_EXIT';
    reason = 'IV crush risk elevated while net strategy is profitable — lock gains early.';
  } else if (tp3Hit) {
    exitSignal = 'FULL_TP3';
    reason = `Final TP3 target ($${tp3Usd.toFixed(2)}) reached on net liquidation P&L.`;
  } else if (trailingFloorUsd !== null && curNet <= trailingFloorUsd) {
    exitSignal = 'TRAILING_PROTECT';
    reason = `Net liquidation P&L $${curNet.toFixed(2)} dropped below trailing profit-protection floor $${trailingFloorUsd.toFixed(2)} (peak $${peakNet.toFixed(2)}).`;
  } else if (curNet >= tp2Usd) {
    exitSignal = 'PARTIAL_TP2';
    reason = `TP2 milestone ($${tp2Usd.toFixed(2)}) reached — book partial exit & tighten profit protection.`;
  } else if (curNet >= tp1Usd) {
    exitSignal = 'PARTIAL_TP1';
    reason = `TP1 milestone ($${tp1Usd.toFixed(2)}) reached — protect profit floor at $${(trailingFloorUsd ?? 0).toFixed(2)}.`;
  }

  return {
    mode,
    currentNetPnlUsd: +curNet.toFixed(2),
    peakNetPnlUsd: +peakNet.toFixed(2),
    maxProfitUsd: +maxProfit.toFixed(2),
    tp1Usd,
    tp2Usd,
    tp3Usd,
    trailingFloorUsd,
    maxLossStopUsd,
    tp1Hit,
    tp2Hit,
    tp3Hit,
    exitSignal,
    reason,
  };
}

/* ============================================================================
 * 8. P1 — CONTROLLED STRATEGY ADJUSTMENT ADVISORY (NEVER AUTO-EXECUTES)
 * ============================================================================ */

export interface OptionsAdjustmentAdvisory {
  mode: OptionsMode;
  advisoryOnly: true;
  recommendedAction:
    | 'HOLD'
    | 'ROLL_EXPIRY'
    | 'REDUCE_EXPOSURE'
    | 'CLOSE_STRATEGY'
    | 'REBALANCE_DELTA';
  estimatedAdjustmentCostUsd: number;
  increasesRisk: boolean;
  approvedBySafetyRules: boolean;
  reason: string;
}

export function evaluateOptionsAdjustmentAdvisory(params: {
  mode: OptionsMode;
  currentMaxLossUsd: number;
  proposedMaxLossUsd?: number;
  realizedLossUsd?: number;
  estimatedAdjustmentCostUsd?: number;
  additionalMarginRequiredUsd?: number;
  availableCollateralUsd: number;
  netDelta: number | null;
  dteDays: number | null;
  allLegsReconciled: boolean;
}): OptionsAdjustmentAdvisory {
  const mode: OptionsMode = params.mode === 'LIVE' ? 'LIVE' : 'PAPER';
  const adjCost = Math.max(0, Number(params.estimatedAdjustmentCostUsd || 0));
  const addMargin = Math.max(0, Number(params.additionalMarginRequiredUsd || 0));
  const increasesRisk =
    typeof params.proposedMaxLossUsd === 'number' &&
    params.proposedMaxLossUsd > params.currentMaxLossUsd + 0.01;

  if (!params.allLegsReconciled) {
    return {
      mode,
      advisoryOnly: true,
      recommendedAction: 'CLOSE_STRATEGY',
      estimatedAdjustmentCostUsd: +adjCost.toFixed(2),
      increasesRisk: false,
      approvedBySafetyRules: false,
      reason: 'Reconcile all open legs before applying any adjustment.',
    };
  }

  if (increasesRisk) {
    return {
      mode,
      advisoryOnly: true,
      recommendedAction: 'REDUCE_EXPOSURE',
      estimatedAdjustmentCostUsd: +adjCost.toFixed(2),
      increasesRisk: true,
      approvedBySafetyRules: false,
      reason: 'Blocked: adjustment cannot increase maximum loss to recover losses.',
    };
  }

  if (addMargin > params.availableCollateralUsd) {
    return {
      mode,
      advisoryOnly: true,
      recommendedAction: 'REDUCE_EXPOSURE',
      estimatedAdjustmentCostUsd: +adjCost.toFixed(2),
      increasesRisk: false,
      approvedBySafetyRules: false,
      reason: `Additional margin $${addMargin.toFixed(2)} exceeds available ${mode} collateral.`,
    };
  }

  if (params.dteDays !== null && params.dteDays < 1.5) {
    return {
      mode,
      advisoryOnly: true,
      recommendedAction: 'ROLL_EXPIRY',
      estimatedAdjustmentCostUsd: +adjCost.toFixed(2),
      increasesRisk: false,
      approvedBySafetyRules: true,
      reason: `Only ${params.dteDays.toFixed(1)} DTE remaining — consider rolling to next liquid expiry in Paper Mode first.`,
    };
  }

  if (params.netDelta !== null && Math.abs(params.netDelta) >= 0.35) {
    return {
      mode,
      advisoryOnly: true,
      recommendedAction: 'REBALANCE_DELTA',
      estimatedAdjustmentCostUsd: +adjCost.toFixed(2),
      increasesRisk: false,
      approvedBySafetyRules: true,
      reason: `Net Delta (${params.netDelta.toFixed(2)}) drifted materially — consider defined-risk Delta rebalance.`,
    };
  }

  return {
    mode,
    advisoryOnly: true,
    recommendedAction: 'HOLD',
    estimatedAdjustmentCostUsd: 0,
    increasesRisk: false,
    approvedBySafetyRules: true,
    reason: 'Defined-risk structure and Greeks remain within tolerance.',
  };
}

/* ============================================================================
 * 9. P2 — OPTIONS STRATEGY PERFORMANCE ANALYTICS (STRICTLY MODE-ISOLATED)
 * ============================================================================ */

export interface ClosedOptionsTradeRecord {
  mode: OptionsMode;
  strategyName: string;
  netPnlUsd: number;
  feesUsd?: number;
  slippageUsd?: number;
  openedAtMs?: number;
  closedAtMs?: number;
}

export interface OptionsStrategyPerfBucket {
  strategyBucket: string;
  mode: OptionsMode;
  trades: number;
  wins: number;
  losses: number;
  netPnlUsd: number;
  totalFeesUsd: number;
  totalSlippageUsd: number;
  winRatePct: number;
  profitFactor: number;
  maxDrawdownUsd: number;
  avgHoldingHours: number;
  expectancyUsd: number;
}

export function classifyOptionsStrategyBucket(strategyName?: string | null): string {
  const s = String(strategyName || '').toLowerCase();
  if (s.includes('condor')) return 'Iron Condor';
  if (s.includes('straddle')) return 'Straddle';
  if (s.includes('strangle')) return 'Strangle';
  if (s.includes('credit')) return 'Credit Spread';
  if (s.includes('debit') || s.includes('bull call') || s.includes('bear put')) return 'Debit Spread';
  if (s.includes('long call')) return 'Long Call';
  if (s.includes('long put')) return 'Long Put';
  return 'Other';
}

export function computeOptionsStrategyPerformance(
  trades: ClosedOptionsTradeRecord[],
  mode: OptionsMode
): OptionsStrategyPerfBucket[] {
  // STRICT MODE ISOLATION: never mix Paper and Live performance metrics!
  const scoped = trades.filter((t) => t.mode === mode);
  const grouped = new Map<string, ClosedOptionsTradeRecord[]>();
  for (const t of scoped) {
    const bucket = classifyOptionsStrategyBucket(t.strategyName);
    const list = grouped.get(bucket) || [];
    list.push(t);
    grouped.set(bucket, list);
  }

  const out: OptionsStrategyPerfBucket[] = [];
  for (const [strategyBucket, rows] of grouped.entries()) {
    let wins = 0;
    let losses = 0;
    let grossWin = 0;
    let grossLoss = 0;
    let netPnl = 0;
    let fees = 0;
    let slippage = 0;
    let holdingHrsSum = 0;
    let holdingHrsCnt = 0;
    let equityCurve = 0;
    let peak = 0;
    let maxDd = 0;

    for (const r of rows) {
      const pnl = Number(r.netPnlUsd || 0);
      netPnl += pnl;
      fees += Math.max(0, Number(r.feesUsd || 0));
      slippage += Math.max(0, Number(r.slippageUsd || 0));
      if (pnl > 0) {
        wins++;
        grossWin += pnl;
      } else if (pnl < 0) {
        losses++;
        grossLoss += Math.abs(pnl);
      }
      equityCurve += pnl;
      if (equityCurve > peak) peak = equityCurve;
      maxDd = Math.max(maxDd, peak - equityCurve);
      if (r.openedAtMs && r.closedAtMs && r.closedAtMs >= r.openedAtMs) {
        holdingHrsSum += (r.closedAtMs - r.openedAtMs) / 3_600_000;
        holdingHrsCnt++;
      }
    }

    const count = rows.length;
    out.push({
      strategyBucket,
      mode,
      trades: count,
      wins,
      losses,
      netPnlUsd: +netPnl.toFixed(2),
      totalFeesUsd: +fees.toFixed(2),
      totalSlippageUsd: +slippage.toFixed(2),
      winRatePct: count > 0 ? +((wins / count) * 100).toFixed(1) : 0,
      profitFactor:
        grossLoss > 0 ? +(grossWin / grossLoss).toFixed(2) : grossWin > 0 ? 99.99 : 0,
      maxDrawdownUsd: +maxDd.toFixed(2),
      avgHoldingHours: holdingHrsCnt > 0 ? +(holdingHrsSum / holdingHrsCnt).toFixed(2) : 0,
      expectancyUsd: count > 0 ? +(netPnl / count).toFixed(2) : 0,
    });
  }

  return out.sort((a, b) => b.netPnlUsd - a.netPnlUsd);
}

/* ============================================================================
 * 10. P2 — OPTIONS LAB DIAGNOSTICS FORMATTER + RE-EXPORTS
 * ============================================================================ */

export function buildOptionsDiagnosticsLines(params: {
  mode: OptionsMode;
  strategyName: string;
  chain: OptionsChainFreshnessReport;
  pnl: OptionsNetStrategyPnlReport;
  risk: OptionsRiskValidationResult;
  sizing: AdaptiveOptionsSizingResult;
  recommendation: OptionsStrategyRecommendation;
}): string[] {
  return [
    `Mode: ${params.mode} | Strategy: ${params.strategyName}`,
    `Chain Freshness: ${params.chain.passed ? 'PASSED' : 'BLOCKED'}${params.chain.blockReasons[0] ? ` (${params.chain.blockReasons[0]})` : ''}`,
    `Net P&L (Mark vs Liq): $${params.pnl.netMarkStrategyPnlUsd.toFixed(2)} vs $${params.pnl.netLiquidationStrategyPnlUsd.toFixed(2)}${params.pnl.markVsLiquidationDivergence ? ' [DIVERGENCE]' : ''}`,
    `Risk Gate: ${params.risk.passed ? 'PASSED' : `BLOCKED (${params.risk.blockCodes.join(', ')})`}`,
    `Adaptive Lots: ${params.sizing.approvedLots} (${params.sizing.limitingFactor}) | Max Loss $${params.sizing.totalMaxLossUsd.toFixed(2)}`,
    `Candidate Match: ${params.recommendation.primaryStrategy} (${params.recommendation.marketRegimeLabel})`,
  ];
}

export {
  computeBlackScholesGreeks,
  computeSpotIvScenarioMatrix,
  computeStrategyGreeksReport,
  evaluateOptionsVolAndLiquidity,
  normalizeImpliedVolatilityDecimal,
};

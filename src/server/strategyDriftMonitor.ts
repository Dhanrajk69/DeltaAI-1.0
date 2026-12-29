import type { ClosedTrade } from '../types';

export interface StrategyDriftAlert {
  alertKey: string;
  strategyId: string;
  metric: 'EXPECTANCY' | 'WIN_RATE' | 'PROFIT_FACTOR' | 'DRAWDOWN';
  severity: 'WARNING' | 'CRITICAL';
  message: string;
  currentValue: number;
  baselineValue: number;
  sampleSize: number;
  triggeredAtMs: number;
}

export interface StrategyDriftEvaluation {
  strategyId: string;
  status: 'INSUFFICIENT_DATA' | 'HEALTHY' | 'DRIFT_ALERT';
  sampleSize: number;
  minSampleSize: number;
  rollingWinRatePct: number;
  rollingExpectancyUsd: number;
  rollingProfitFactor: number;
  maxDrawdownUsd: number;
  alerts: StrategyDriftAlert[];
  summary: string;
}

export interface PeriodicPerformanceReport {
  period: 'DAILY' | 'WEEKLY' | 'MONTHLY';
  windowStartMs: number;
  windowEndMs: number;
  tradesCount: number;
  wins: number;
  losses: number;
  winRatePct: number;
  grossPnlUsd: number;
  totalFeesUsd: number;
  netPnlUsd: number;
  expectancyUsd: number;
  profitFactor: number;
  maxDrawdownUsd: number;
  byStrategy: Array<{
    strategyKey: string;
    trades: number;
    winRatePct: number;
    netPnlUsd: number;
    expectancyUsd: number;
    profitFactor: number;
  }>;
  insufficientDataNotice: string | null;
}

export interface WhatIfScenarioConfig {
  targetUsd?: number;
  slippageBps?: number;
  takerFeeBps?: number;
  extendedRunnerEnabled?: boolean;
  strategyFilter?: string;
}

export interface WhatIfSimulationResult {
  isolatedFromLiveRecords: true;
  scenario: WhatIfScenarioConfig;
  tradesEvaluated: number;
  baseline: {
    netPnlUsd: number;
    winRatePct: number;
    profitFactor: number;
    maxDrawdownUsd: number;
  };
  simulated: {
    netPnlUsd: number;
    winRatePct: number;
    profitFactor: number;
    maxDrawdownUsd: number;
    deltaNetPnlUsd: number;
  };
  disclaimer: string;
}

export interface CapitalExposurePositionInput {
  symbol: string;
  side: 'LONG' | 'SHORT';
  notionalUsd: number;
  marginUsd: number;
  strategyId?: string;
  entryPrice?: number;
  activeStopLoss?: number | null;
  contracts?: number;
  contractMultiplier?: number;
  estimatedMaxLossUsd?: number;
}

export interface SymbolExposureSummary {
  symbol: string;
  side: 'LONG' | 'SHORT' | 'MIXED';
  notionalUsd: number;
  marginUsd: number;
  estimatedMaxLossUsd: number;
}

export interface StrategyExposureSummary {
  strategyId: string;
  positions: number;
  notionalUsd: number;
  marginUsd: number;
  estimatedMaxLossUsd: number;
}

export interface AccountCapitalExposureReport {
  equityUsd: number;
  usedMarginUsd: number;
  availableMarginUsd: number;
  openPositionNotionalUsd: number;
  estimatedMaxLossAtStopsUsd: number;
  aggregateRiskPct: number;
  marginUtilizationPct: number;
  exposureBySymbol: Record<string, SymbolExposureSummary>;
  exposureByStrategy: Record<string, StrategyExposureSummary>;
  correlatedExposureUsd: number | null;
  correlationReliable: boolean;
  capitalReservationOk: boolean;
  reservationRejectionReason: string | null;
}

export interface PortfolioRiskControllerInput {
  openPositions: CapitalExposurePositionInput[];
  dailyRealizedPnlUsd: number;
  equityUsd: number;
  availableMarginUsd?: number;
  consecutiveLosses: number;
  btcEthCorrelation: number | null;
  correlationReliable?: boolean;
  sessionAllowed?: boolean;
  maxDailyLossPct?: number;
  maxConsecutiveLosses?: number;
  maxExposureUsd?: number;
  maxMarginUtilPct?: number;
  maxAggregateStopRiskPct?: number;
  proposedTrade?: {
    symbol: string;
    strategyId?: string;
    notionalUsd: number;
    marginUsd: number;
    estimatedMaxLossUsd?: number;
  };
}

export interface PortfolioRiskControllerDecision {
  approved: boolean;
  blockedReasons: string[];
  currentExposureUsd: number;
  marginUtilizationPct: number;
  dailyDrawdownPct: number;
  correlationConcentrationWarning: boolean;
  cooldownActive: boolean;
  capitalExposure: AccountCapitalExposureReport;
}

const driftCooldownMap = new Map<string, number>();

function resolveStrategyKey(trade: Partial<ClosedTrade> & Record<string, any>): string {
  const raw = String(trade.strategyMode || trade.strategyId || trade.strategy || 'UNCLASSIFIED').toUpperCase();
  if (raw.includes('FVG')) return 'SMC_FVG_SWEEP';
  if (raw.includes('15') || raw.includes('MICRO') || raw.includes('EMA')) return 'EMA_9_21_MOMENTUM_5M';
  if (raw.includes('PA SNIPER') || raw.includes('PA_SNIPER')) return 'PA_SNIPER_25';
  if (raw.includes('25') || raw.includes('CAMARILLA') || raw.includes('SNAPBACK')) return 'PA_SNIPER_25';
  if (raw.includes('50') || raw.includes('SWING') || raw.includes('PULLBACK') || raw.includes('MTF')) return 'UNIFIED_MTF_PULLBACK';
  return raw || 'UNCLASSIFIED';
}

function tradeNetPnl(t: Partial<ClosedTrade> & Record<string, any>): number {
  const raw = Number(t.linkedRealizedPnl ?? t.netStrategyPnlUsd ?? t.netPnlUsd ?? t.realisedPnl ?? 0);
  return Number.isFinite(raw) ? raw : 0;
}

function tradeFees(t: Partial<ClosedTrade> & Record<string, any>): number {
  const raw = Number(t.totalGroupFeesWithGstUsd ?? t.commission ?? t.feeUsd ?? 0);
  return Number.isFinite(raw) ? Math.abs(raw) : 0;
}

function computeStats(trades: Array<Partial<ClosedTrade> & Record<string, any>>) {
  let netPnl = 0;
  let grossProfit = 0;
  let grossLoss = 0;
  let fees = 0;
  let wins = 0;
  let losses = 0;
  let equity = 0;
  let peak = 0;
  let maxDd = 0;

  for (const t of trades) {
    const net = tradeNetPnl(t);
    const fee = tradeFees(t);
    netPnl += net;
    fees += fee;
    if (net > 0) {
      wins += 1;
      grossProfit += net;
    } else if (net < 0) {
      losses += 1;
      grossLoss += Math.abs(net);
    }
    equity += net;
    if (equity > peak) peak = equity;
    const dd = peak - equity;
    if (dd > maxDd) maxDd = dd;
  }

  const count = trades.length;
  const winRatePct = count > 0 ? +((wins / count) * 100).toFixed(2) : 0;
  const expectancyUsd = count > 0 ? +(netPnl / count).toFixed(2) : 0;
  const profitFactor =
    grossLoss > 0 ? +(grossProfit / grossLoss).toFixed(2) : grossProfit > 0 ? 99 : 0;

  return {
    count,
    wins,
    losses,
    winRatePct,
    grossPnlUsd: +(netPnl + fees).toFixed(2),
    totalFeesUsd: +fees.toFixed(2),
    netPnlUsd: +netPnl.toFixed(2),
    expectancyUsd,
    profitFactor,
    maxDrawdownUsd: +maxDd.toFixed(2),
  };
}

export function evaluateStrategyDrift(params: {
  closedTrades: Array<Partial<ClosedTrade> & Record<string, any>>;
  strategyId?: string;
  minSampleSize?: number;
  baselineExpectancyUsd?: number;
  baselineWinRatePct?: number;
  cooldownMs?: number;
  nowMs?: number;
  resetDedupCache?: boolean;
}): StrategyDriftEvaluation {
  if (params.resetDedupCache) {
    driftCooldownMap.clear();
  }
  const nowMs = params.nowMs ?? Date.now();
  const minSampleSize = Math.max(5, Number(params.minSampleSize ?? 15));
  const cooldownMs = Math.max(0, Number(params.cooldownMs ?? 3_600_000));
  const strategyId = params.strategyId || 'ALL';

  const filtered = (params.closedTrades || []).filter((t) =>
    strategyId === 'ALL' ? true : resolveStrategyKey(t) === strategyId
  );

  const stats = computeStats(filtered.slice(0, 50));

  if (filtered.length < minSampleSize) {
    return {
      strategyId,
      status: 'INSUFFICIENT_DATA',
      sampleSize: filtered.length,
      minSampleSize,
      rollingWinRatePct: stats.winRatePct,
      rollingExpectancyUsd: stats.expectancyUsd,
      rollingProfitFactor: stats.profitFactor,
      maxDrawdownUsd: stats.maxDrawdownUsd,
      alerts: [],
      summary: `Insufficient sample size (${filtered.length}/${minSampleSize} closed trades required) before evaluating drift.`,
    };
  }

  const baseExp = Number(params.baselineExpectancyUsd ?? 4.0);
  const baseWin = Number(params.baselineWinRatePct ?? 52.0);
  const alerts: StrategyDriftAlert[] = [];

  const maybePushAlert = (
    metric: StrategyDriftAlert['metric'],
    severity: StrategyDriftAlert['severity'],
    currentValue: number,
    baselineValue: number,
    message: string
  ) => {
    const bucket = Math.floor(nowMs / Math.max(1, cooldownMs || 1));
    const alertKey = `${strategyId}:${metric}:${bucket}`;
    const prevExpiry = driftCooldownMap.get(alertKey) || 0;
    if (nowMs < prevExpiry) return;
    driftCooldownMap.set(alertKey, nowMs + cooldownMs);
    alerts.push({
      alertKey,
      strategyId,
      metric,
      severity,
      message,
      currentValue,
      baselineValue,
      sampleSize: filtered.length,
      triggeredAtMs: nowMs,
    });
  };

  if (stats.expectancyUsd < 0) {
    maybePushAlert(
      'EXPECTANCY',
      'CRITICAL',
      stats.expectancyUsd,
      baseExp,
      `Rolling expectancy turned negative ($${stats.expectancyUsd.toFixed(2)}/trade vs baseline $${baseExp.toFixed(2)}).`
    );
  }
  if (stats.winRatePct < baseWin - 15) {
    maybePushAlert(
      'WIN_RATE',
      'WARNING',
      stats.winRatePct,
      baseWin,
      `Rolling win rate dropped to ${stats.winRatePct.toFixed(1)}% (baseline ${baseWin.toFixed(1)}%).`
    );
  }
  if (stats.profitFactor < 1.0 && stats.losses > 0) {
    maybePushAlert(
      'PROFIT_FACTOR',
      'CRITICAL',
      stats.profitFactor,
      1.3,
      `Rolling profit factor fell below 1.0 (${stats.profitFactor.toFixed(2)}).`
    );
  }

  const status: StrategyDriftEvaluation['status'] = alerts.length > 0 ? 'DRIFT_ALERT' : 'HEALTHY';
  const summary =
    alerts.length > 0
      ? `${alerts.length} drift alert(s) detected across ${filtered.length} trades.`
      : `Healthy performance across ${filtered.length} closed trades (PF ${stats.profitFactor.toFixed(2)}, Win ${stats.winRatePct.toFixed(1)}%).`;

  return {
    strategyId,
    status,
    sampleSize: filtered.length,
    minSampleSize,
    rollingWinRatePct: stats.winRatePct,
    rollingExpectancyUsd: stats.expectancyUsd,
    rollingProfitFactor: stats.profitFactor,
    maxDrawdownUsd: stats.maxDrawdownUsd,
    alerts,
    summary,
  };
}

export function generatePeriodicPerformanceReport(params: {
  period: 'DAILY' | 'WEEKLY' | 'MONTHLY';
  closedTrades: Array<Partial<ClosedTrade> & Record<string, any>>;
  nowMs?: number;
}): PeriodicPerformanceReport {
  const nowMs = params.nowMs ?? Date.now();
  const windowMs =
    params.period === 'DAILY'
      ? 24 * 60 * 60 * 1000
      : params.period === 'WEEKLY'
      ? 7 * 24 * 60 * 60 * 1000
      : 30 * 24 * 60 * 60 * 1000;
  const windowStartMs = nowMs - windowMs;

  const inWindow = (params.closedTrades || []).filter((t) => {
    const ts = Number(t.closedAt || t.openedAt || nowMs);
    return ts >= windowStartMs && ts <= nowMs;
  });

  const overall = computeStats(inWindow);
  const byStratMap = new Map<string, Array<Partial<ClosedTrade> & Record<string, any>>>();
  for (const t of inWindow) {
    const key = resolveStrategyKey(t);
    const arr = byStratMap.get(key) || [];
    arr.push(t);
    byStratMap.set(key, arr);
  }

  const byStrategy = Array.from(byStratMap.entries()).map(([strategyKey, rows]) => {
    const st = computeStats(rows);
    return {
      strategyKey,
      trades: st.count,
      winRatePct: st.winRatePct,
      netPnlUsd: st.netPnlUsd,
      expectancyUsd: st.expectancyUsd,
      profitFactor: st.profitFactor,
    };
  });

  return {
    period: params.period,
    windowStartMs,
    windowEndMs: nowMs,
    tradesCount: overall.count,
    wins: overall.wins,
    losses: overall.losses,
    winRatePct: overall.winRatePct,
    grossPnlUsd: overall.grossPnlUsd,
    totalFeesUsd: overall.totalFeesUsd,
    netPnlUsd: overall.netPnlUsd,
    expectancyUsd: overall.expectancyUsd,
    profitFactor: overall.profitFactor,
    maxDrawdownUsd: overall.maxDrawdownUsd,
    byStrategy,
    insufficientDataNotice:
      overall.count < 15
        ? `Sample size (${overall.count}) is below 15 trades; do not draw statistical conclusions.`
        : null,
  };
}

/**
 * Isolated What-If Strategy Simulator. Never mutates closedTrades or writes to live analytics stores.
 */
export function runWhatIfSimulation(params: {
  closedTrades: Array<Partial<ClosedTrade> & Record<string, any>>;
  scenario: WhatIfScenarioConfig;
}): WhatIfSimulationResult {
  const { scenario } = params;
  const strategyFilter = scenario.strategyFilter ? scenario.strategyFilter.toUpperCase() : 'ALL';

  const readOnlySubset = (params.closedTrades || [])
    .filter((t) => (strategyFilter === 'ALL' ? true : resolveStrategyKey(t) === strategyFilter))
    .map((t) => ({ ...t }));

  const baselineStats = computeStats(readOnlySubset);

  const extraSlipBps = Number(scenario.slippageBps ?? 0);
  const overrideFeeBps = typeof scenario.takerFeeBps === 'number' ? scenario.takerFeeBps : null;
  const runnerBonusFactor = scenario.extendedRunnerEnabled ? 1.12 : 1.0;

  const simTrades = readOnlySubset.map((t) => {
    const baseNet = tradeNetPnl(t);
    const notional = Math.max(100, Number(t.entryPrice || 0) * Number(t.size || 0) || 1000);
    const extraSlipCost = (notional * (extraSlipBps / 10_000)) * 2;
    const feeDelta =
      overrideFeeBps !== null
        ? notional * (overrideFeeBps / 10_000) * 2 - tradeFees(t)
        : 0;

    let simNet = baseNet - extraSlipCost - feeDelta;
    if (simNet > 0) {
      if (typeof scenario.targetUsd === 'number' && scenario.targetUsd > 0) {
        const capTarget = scenario.targetUsd * runnerBonusFactor;
        simNet = Math.min(simNet * runnerBonusFactor, capTarget);
      } else {
        simNet = simNet * runnerBonusFactor;
      }
    }

    return {
      ...t,
      realisedPnl: +simNet.toFixed(4),
      linkedRealizedPnl: +simNet.toFixed(4),
    };
  });

  const simStats = computeStats(simTrades);

  return {
    isolatedFromLiveRecords: true,
    scenario,
    tradesEvaluated: readOnlySubset.length,
    baseline: {
      netPnlUsd: baselineStats.netPnlUsd,
      winRatePct: baselineStats.winRatePct,
      profitFactor: baselineStats.profitFactor,
      maxDrawdownUsd: baselineStats.maxDrawdownUsd,
    },
    simulated: {
      netPnlUsd: simStats.netPnlUsd,
      winRatePct: simStats.winRatePct,
      profitFactor: simStats.profitFactor,
      maxDrawdownUsd: simStats.maxDrawdownUsd,
      deltaNetPnlUsd: +(simStats.netPnlUsd - baselineStats.netPnlUsd).toFixed(2),
    },
    disclaimer:
      readOnlySubset.length < 15
        ? 'ISOLATED HYPOTHETICAL SIMULATION ONLY (<15 trades — insufficient statistical sample; does not alter live records).'
        : 'ISOLATED HYPOTHETICAL SIMULATION ONLY — past hypothetical replay does not guarantee future performance and never modifies live Trade DNA.',
  };
}

export function evaluateAccountCapitalExposure(
  input: Pick<
    PortfolioRiskControllerInput,
    | 'openPositions'
    | 'equityUsd'
    | 'availableMarginUsd'
    | 'btcEthCorrelation'
    | 'correlationReliable'
    | 'maxExposureUsd'
    | 'maxMarginUtilPct'
    | 'maxAggregateStopRiskPct'
    | 'proposedTrade'
  >
): AccountCapitalExposureReport {
  const equityUsd = Math.max(1, Number(input.equityUsd || 1));
  const openPositions = Array.isArray(input.openPositions) ? input.openPositions : [];

  let usedMarginUsd = 0;
  let openPositionNotionalUsd = 0;
  let estimatedMaxLossAtStopsUsd = 0;

  const exposureBySymbol: Record<string, SymbolExposureSummary> = {};
  const exposureByStrategy: Record<string, StrategyExposureSummary> = {};

  for (const p of openPositions) {
    const sym = String(p.symbol || 'UNKNOWN').trim().toUpperCase();
    const strat = String(p.strategyId || 'UNASSIGNED').trim().toUpperCase();
    const notional = Math.abs(Number(p.notionalUsd || 0));
    const margin = Math.max(0, Number(p.marginUsd || 0));

    let stopLossEstimate = 0;
    if (typeof p.estimatedMaxLossUsd === 'number' && Number.isFinite(p.estimatedMaxLossUsd) && p.estimatedMaxLossUsd >= 0) {
      stopLossEstimate = p.estimatedMaxLossUsd;
    } else if (
      typeof p.entryPrice === 'number' &&
      p.entryPrice > 0 &&
      typeof p.activeStopLoss === 'number' &&
      p.activeStopLoss > 0
    ) {
      const stopDistPct = Math.abs(p.entryPrice - p.activeStopLoss) / p.entryPrice;
      const contracts = Math.max(0, Number(p.contracts || 0));
      const mult = Number(p.contractMultiplier || 0);
      const posNotional = contracts > 0 && mult > 0 ? contracts * mult * p.entryPrice : notional;
      stopLossEstimate = posNotional * stopDistPct;
    } else {
      // Conservative margin-at-risk floor if explicit stop isn't provided
      stopLossEstimate = margin;
    }

    usedMarginUsd += margin;
    openPositionNotionalUsd += notional;
    estimatedMaxLossAtStopsUsd += stopLossEstimate;

    if (!exposureBySymbol[sym]) {
      exposureBySymbol[sym] = {
        symbol: sym,
        side: p.side,
        notionalUsd: 0,
        marginUsd: 0,
        estimatedMaxLossUsd: 0,
      };
    } else if (exposureBySymbol[sym].side !== p.side) {
      exposureBySymbol[sym].side = 'MIXED';
    }
    exposureBySymbol[sym].notionalUsd = +(exposureBySymbol[sym].notionalUsd + notional).toFixed(2);
    exposureBySymbol[sym].marginUsd = +(exposureBySymbol[sym].marginUsd + margin).toFixed(2);
    exposureBySymbol[sym].estimatedMaxLossUsd = +(exposureBySymbol[sym].estimatedMaxLossUsd + stopLossEstimate).toFixed(2);

    if (!exposureByStrategy[strat]) {
      exposureByStrategy[strat] = {
        strategyId: strat,
        positions: 0,
        notionalUsd: 0,
        marginUsd: 0,
        estimatedMaxLossUsd: 0,
      };
    }
    exposureByStrategy[strat].positions += 1;
    exposureByStrategy[strat].notionalUsd = +(exposureByStrategy[strat].notionalUsd + notional).toFixed(2);
    exposureByStrategy[strat].marginUsd = +(exposureByStrategy[strat].marginUsd + margin).toFixed(2);
    exposureByStrategy[strat].estimatedMaxLossUsd = +(exposureByStrategy[strat].estimatedMaxLossUsd + stopLossEstimate).toFixed(2);
  }

  const availableMarginUsd =
    typeof input.availableMarginUsd === 'number' && Number.isFinite(input.availableMarginUsd)
      ? Math.max(0, +input.availableMarginUsd.toFixed(2))
      : Math.max(0, +(equityUsd - usedMarginUsd).toFixed(2));

  const correlationReliable =
    input.correlationReliable !== false &&
    typeof input.btcEthCorrelation === 'number' &&
    Number.isFinite(input.btcEthCorrelation);

  let correlatedExposureUsd: number | null = null;
  if (correlationReliable) {
    const btcExp = exposureBySymbol['BTCUSD']?.notionalUsd || exposureBySymbol['BTCUSDT']?.notionalUsd || 0;
    const ethExp = exposureBySymbol['ETHUSD']?.notionalUsd || exposureBySymbol['ETHUSDT']?.notionalUsd || 0;
    const btcSide = exposureBySymbol['BTCUSD']?.side || exposureBySymbol['BTCUSDT']?.side;
    const ethSide = exposureBySymbol['ETHUSD']?.side || exposureBySymbol['ETHUSDT']?.side;
    if (btcExp > 0 && ethExp > 0 && btcSide === ethSide && Number(input.btcEthCorrelation) >= 0.7) {
      correlatedExposureUsd = +(btcExp + ethExp).toFixed(2);
    } else {
      correlatedExposureUsd = 0;
    }
  }

  const marginUtilizationPct = +((usedMarginUsd / equityUsd) * 100).toFixed(2);
  const aggregateRiskPct = +((estimatedMaxLossAtStopsUsd / equityUsd) * 100).toFixed(2);

  let capitalReservationOk = true;
  let reservationRejectionReason: string | null = null;
  if (input.proposedTrade) {
    const propMargin = Math.max(0, Number(input.proposedTrade.marginUsd || 0));
    const propNotional = Math.max(0, Number(input.proposedTrade.notionalUsd || 0));
    const propRisk = Math.max(0, Number(input.proposedTrade.estimatedMaxLossUsd || 0));
    const maxExposure = Number(input.maxExposureUsd ?? equityUsd * 8);
    const maxMarginUtil = Number(input.maxMarginUtilPct ?? 65);
    const maxStopRiskPct = Number(input.maxAggregateStopRiskPct ?? 5.0);

    const projectedMarginUtilPct = ((usedMarginUsd + propMargin) / equityUsd) * 100;
    const projectedExposureUsd = openPositionNotionalUsd + propNotional;
    const projectedRiskPct = ((estimatedMaxLossAtStopsUsd + propRisk) / equityUsd) * 100;

    if (propMargin > availableMarginUsd) {
      capitalReservationOk = false;
      reservationRejectionReason = `CAPITAL_RESERVATION_DENIED: Proposed margin $${propMargin.toFixed(2)} exceeds available margin $${availableMarginUsd.toFixed(2)}.`;
    } else if (projectedMarginUtilPct > maxMarginUtil) {
      capitalReservationOk = false;
      reservationRejectionReason = `CAPITAL_RESERVATION_DENIED: Projected margin utilization ${projectedMarginUtilPct.toFixed(1)}% exceeds ${maxMarginUtil}% cap.`;
    } else if (projectedExposureUsd > maxExposure) {
      capitalReservationOk = false;
      reservationRejectionReason = `CAPITAL_RESERVATION_DENIED: Projected notional $${projectedExposureUsd.toFixed(0)} exceeds $${maxExposure.toFixed(0)} cap.`;
    } else if (projectedRiskPct > maxStopRiskPct) {
      capitalReservationOk = false;
      reservationRejectionReason = `CAPITAL_RESERVATION_DENIED: Aggregate worst-case stop risk ${projectedRiskPct.toFixed(2)}% exceeds ${maxStopRiskPct}% account cap.`;
    }
  }

  return {
    equityUsd: +equityUsd.toFixed(2),
    usedMarginUsd: +usedMarginUsd.toFixed(2),
    availableMarginUsd,
    openPositionNotionalUsd: +openPositionNotionalUsd.toFixed(2),
    estimatedMaxLossAtStopsUsd: +estimatedMaxLossAtStopsUsd.toFixed(2),
    aggregateRiskPct,
    marginUtilizationPct,
    exposureBySymbol,
    exposureByStrategy,
    correlatedExposureUsd,
    correlationReliable,
    capitalReservationOk,
    reservationRejectionReason,
  };
}

export function evaluatePortfolioRiskController(
  input: PortfolioRiskControllerInput
): PortfolioRiskControllerDecision {
  const blockedReasons: string[] = [];
  const equity = Math.max(1, Number(input.equityUsd || 1));
  const maxDailyLossPct = Number(input.maxDailyLossPct ?? 4.0);
  const maxConsec = Number(input.maxConsecutiveLosses ?? 3);
  const maxExposure = Number(input.maxExposureUsd ?? equity * 8);
  const maxMarginUtil = Number(input.maxMarginUtilPct ?? 65);

  const capitalExposure = evaluateAccountCapitalExposure(input);
  const dailyDdPct = input.dailyRealizedPnlUsd < 0 ? +((Math.abs(input.dailyRealizedPnlUsd) / equity) * 100).toFixed(2) : 0;
  const totalExposure = capitalExposure.openPositionNotionalUsd;
  const marginUtilPct = capitalExposure.marginUtilizationPct;

  if (input.sessionAllowed === false) {
    blockedReasons.push('TRADING_SESSION_LOCKED: Outside configured active trading session window.');
  }
  if (dailyDdPct >= maxDailyLossPct) {
    blockedReasons.push(`DAILY_LOSS_LIMIT_REACHED: Daily drawdown ${dailyDdPct}% >= ${maxDailyLossPct}% cap.`);
  }
  const cooldownActive = input.consecutiveLosses >= maxConsec;
  if (cooldownActive) {
    blockedReasons.push(`CONSECUTIVE_LOSS_COOLDOWN: ${input.consecutiveLosses} consecutive losses reached limit (${maxConsec}).`);
  }
  if (totalExposure > maxExposure) {
    blockedReasons.push(`MAX_PORTFOLIO_EXPOSURE_EXCEEDED: $${totalExposure.toFixed(0)} > $${maxExposure.toFixed(0)} cap.`);
  }
  if (marginUtilPct >= maxMarginUtil) {
    blockedReasons.push(`MARGIN_UTILIZATION_LIMIT: ${marginUtilPct}% >= ${maxMarginUtil}% cap.`);
  }
  if (!capitalExposure.capitalReservationOk && capitalExposure.reservationRejectionReason) {
    blockedReasons.push(capitalExposure.reservationRejectionReason);
  }

  const hasBtc = input.openPositions.some((p) => p.symbol.toUpperCase().includes('BTC'));
  const hasEth = input.openPositions.some((p) => p.symbol.toUpperCase().includes('ETH'));
  const correlationConcentrationWarning =
    capitalExposure.correlationReliable &&
    hasBtc &&
    hasEth &&
    Number(input.btcEthCorrelation) >= 0.85;

  return {
    approved: blockedReasons.length === 0,
    blockedReasons,
    currentExposureUsd: totalExposure,
    marginUtilizationPct: marginUtilPct,
    dailyDrawdownPct: dailyDdPct,
    correlationConcentrationWarning,
    cooldownActive,
    capitalExposure,
  };
}

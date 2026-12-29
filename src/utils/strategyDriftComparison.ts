import type { ClosedTrade, TradingMode } from '../types';
import { filterTradesByMode } from './modeIsolation';
import { classifyCanonicalTradeStrategy } from './formatters.ts';

export type CalibrationStrategyKey =
  | 'EMA_9_21_MOMENTUM_5M'
  | 'PA_SNIPER_25'
  | 'CAMARILLA_SNAPBACK_25'
  | 'UNIFIED_MTF_PULLBACK'
  | 'SMC_FVG_SWEEP'
  | 'OPTIONS_LAB'
  | 'OTHER';

export interface StrategyScorecardRow {
  strategyKey: CalibrationStrategyKey;
  label: string;
  tierBadge: string;
  tradesCount: number;
  wins: number;
  losses: number;
  scratches: number;
  winRatePct: number;
  netPnlUsd: number;
  grossPnlUsd: number;
  totalFeesUsd: number;
  expectancyUsd: number;
  avgWinUsd: number;
  avgLossUsd: number;
  profitFactor: number;
  maxDrawdownUsd: number;
  avgHoldSec: number;
  sampleConfidence: 'INSUFFICIENT' | 'DEVELOPING' | 'HIGH';
  driftStatus: 'INSUFFICIENT_DATA' | 'HEALTHY' | 'WATCH' | 'DRIFT_ALERT';
  driftReason: string;
}

export interface BacktestBaselineInput {
  symbol: string;
  timeframe: string;
  days: number;
  strategyMode: string;
  totalTrades: number;
  wins: number;
  losses: number;
  winRatePct: number;
  profitFactor: number;
  netProfitUsd: number;
  maxDrawdownPct: number;
  maxDrawdownUsd: number;
  totalFeesUsd: number;
  totalGstUsd: number;
  totalSlippageUsd: number;
  expectancyUsd: number;
}

export interface BacktestVsLiveComparison {
  strategyKey: CalibrationStrategyKey;
  strategyLabel: string;
  symbolScope: string;
  hasBacktest: boolean;
  liveTradesCount: number;
  backtestTradesCount: number;
  liveWinRatePct: number;
  backtestWinRatePct: number;
  winRateDeltaPp: number;
  liveExpectancyUsd: number;
  backtestExpectancyUsd: number;
  expectancyDeltaUsd: number;
  liveProfitFactor: number;
  backtestProfitFactor: number;
  profitFactorDelta: number;
  liveFeeDragPerTradeUsd: number;
  backtestFeeDragPerTradeUsd: number;
  feeDragDeltaUsd: number;
  liveNetPnlUsd: number;
  backtestNetPnlUsd: number;
  calibrationStatus:
    | 'NO_BACKTEST'
    | 'INSUFFICIENT_SAMPLE'
    | 'ALIGNED'
    | 'OUTPERFORMING'
    | 'MILD_DRAG'
    | 'SIGNIFICANT_DRIFT';
  advisoryFindings: string[];
}

export const STRATEGY_CATALOG: Array<{
  key: CalibrationStrategyKey;
  label: string;
  tierBadge: string;
}> = [
  { key: 'EMA_9_21_MOMENTUM_5M', label: '$15 Micro · 5m EMA', tierBadge: '$15 MICRO' },
  { key: 'PA_SNIPER_25', label: '$25 PA SNIPER · Pure PA', tierBadge: '$25 PA SNIPER' },
  { key: 'CAMARILLA_SNAPBACK_25', label: '$25 Snapback (Legacy)', tierBadge: '$25 SNAPBACK' },
  { key: 'UNIFIED_MTF_PULLBACK', label: '$50 Swing · 15m MTF', tierBadge: '$50 SWING' },
  { key: 'SMC_FVG_SWEEP', label: 'SMC FVG Sweep', tierBadge: 'SMC FVG' },
  { key: 'OPTIONS_LAB', label: 'Options Lab', tierBadge: 'OPTIONS' },
];

export function resolveCalibrationStrategyKey(
  tradeOrMode: Partial<ClosedTrade> | string
): CalibrationStrategyKey {
  if (typeof tradeOrMode === 'string') {
    const raw = tradeOrMode.trim().toUpperCase();
    if (raw.includes('FVG') || raw.includes('CRT')) return 'SMC_FVG_SWEEP';
    if (raw.includes('15') || raw.includes('MICRO') || raw.includes('EMA_9_21') || raw.includes('EMA15')) {
      return 'EMA_9_21_MOMENTUM_5M';
    }
    if (raw.includes('PA_SNIPER') || raw.includes('PA SNIPER') || raw.includes('PA25') || raw.includes('PURE PRICE ACTION')) {
      return 'PA_SNIPER_25';
    }
    if (raw.includes('25') || raw.includes('CAMARILLA') || raw.includes('SNAPBACK') || raw.includes('CAM25')) {
      return 'CAMARILLA_SNAPBACK_25';
    }
    if (raw.includes('50') || raw.includes('SWING') || raw.includes('MTF') || raw.includes('PULLBACK')) {
      return 'UNIFIED_MTF_PULLBACK';
    }
    if (raw.includes('OPTION') || raw.includes('CONDOR') || raw.includes('STRANGLE') || raw.includes('STRADDLE')) {
      return 'OPTIONS_LAB';
    }
    return 'OTHER';
  }

  const trade = tradeOrMode as Partial<ClosedTrade> & Record<string, any>;
  const explicitStrat = `${trade.strategyType || ''} ${trade.strategyMode || ''} ${trade.strategy || ''}`.trim();
  if (explicitStrat) {
    const explicitMatch = resolveCalibrationStrategyKey(explicitStrat);
    if (explicitMatch !== 'OTHER') return explicitMatch;
  }

  const rawReason = String(trade.reason || '').toUpperCase();
  if (rawReason.includes('FVG') || rawReason.includes('CRT')) return 'SMC_FVG_SWEEP';

  const canonical = classifyCanonicalTradeStrategy({
    ...trade,
    strategyMode: trade.strategyMode || trade.strategyType || trade.strategy || null,
  });
  if (canonical.code === 'EMA_15') return 'EMA_9_21_MOMENTUM_5M';
  if (canonical.code === 'PA_SNIPER_25') return 'PA_SNIPER_25';
  if (canonical.code === 'CAMARILLA_25') return 'CAMARILLA_SNAPBACK_25';
  if (canonical.code === 'MTF_50') return 'UNIFIED_MTF_PULLBACK';
  if (canonical.code === 'OPTIONS_LAB') return 'OPTIONS_LAB';
  return 'OTHER';
}

function getTradeNetUsd(t: Partial<ClosedTrade> & Record<string, any>): number {
  const val = Number(t.netStrategyPnlUsd ?? t.linkedRealizedPnl ?? t.netPnlUsd ?? t.realisedPnl ?? 0);
  return Number.isFinite(val) ? val : 0;
}

function getTradeFeeUsd(t: Partial<ClosedTrade> & Record<string, any>): number {
  const val = Number(t.totalGroupFeesWithGstUsd ?? t.feesUsd ?? t.commission ?? 0);
  return Number.isFinite(val) ? Math.abs(val) : 0;
}

function normalizePairRoot(sym: string): string {
  return String(sym || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .replace(/USDT$/, 'USD');
}

export function computeStrategyStats(
  trades: Array<Partial<ClosedTrade> & Record<string, any>>
): Omit<StrategyScorecardRow, 'strategyKey' | 'label' | 'tierBadge' | 'sampleConfidence' | 'driftStatus' | 'driftReason'> {
  let netPnl = 0;
  let totalFees = 0;
  let grossProfit = 0;
  let grossLoss = 0;
  let wins = 0;
  let losses = 0;
  let scratches = 0;
  let equity = 0;
  let peak = 0;
  let maxDd = 0;
  let holdSecSum = 0;
  let holdCount = 0;

  const sortedAsc = [...trades].sort(
    (a, b) => Number(a.closedAt || a.openedAt || 0) - Number(b.closedAt || b.openedAt || 0)
  );

  for (const t of sortedAsc) {
    const net = getTradeNetUsd(t);
    const fee = getTradeFeeUsd(t);
    netPnl += net;
    totalFees += fee;

    if (net > 0.25) {
      wins += 1;
      grossProfit += net;
    } else if (net < -0.25) {
      losses += 1;
      grossLoss += Math.abs(net);
    } else {
      scratches += 1;
    }

    equity += net;
    if (equity > peak) peak = equity;
    const dd = peak - equity;
    if (dd > maxDd) maxDd = dd;

    const durSec = Number(t.durationSec || 0);
    if (Number.isFinite(durSec) && durSec > 0) {
      holdSecSum += durSec;
      holdCount += 1;
    } else if (Number(t.closedAt) > Number(t.openedAt) && Number(t.openedAt) > 0) {
      holdSecSum += Math.round((Number(t.closedAt) - Number(t.openedAt)) / 1000);
      holdCount += 1;
    }
  }

  const tradesCount = sortedAsc.length;
  const decided = wins + losses;
  const winRatePct = decided > 0 ? +((wins / decided) * 100).toFixed(1) : 0;
  const expectancyUsd = tradesCount > 0 ? +(netPnl / tradesCount).toFixed(2) : 0;
  const avgWinUsd = wins > 0 ? +(grossProfit / wins).toFixed(2) : 0;
  const avgLossUsd = losses > 0 ? +(grossLoss / losses).toFixed(2) : 0;
  const profitFactor =
    grossLoss > 0 ? +(grossProfit / grossLoss).toFixed(2) : grossProfit > 0 ? 9.99 : 0;
  const avgHoldSec = holdCount > 0 ? Math.round(holdSecSum / holdCount) : 0;

  return {
    tradesCount,
    wins,
    losses,
    scratches,
    winRatePct,
    netPnlUsd: +netPnl.toFixed(2),
    grossPnlUsd: +(netPnl + totalFees).toFixed(2),
    totalFeesUsd: +totalFees.toFixed(2),
    expectancyUsd,
    avgWinUsd,
    avgLossUsd,
    profitFactor,
    maxDrawdownUsd: +maxDd.toFixed(2),
    avgHoldSec,
  };
}

export function buildStrategyScorecards(
  closedTrades: ClosedTrade[],
  tradingMode: TradingMode,
  symbolFilter: string = 'ALL'
): StrategyScorecardRow[] {
  const modeScoped = filterTradesByMode(closedTrades || [], tradingMode);
  const symbolRoot = symbolFilter === 'ALL' ? 'ALL' : normalizePairRoot(symbolFilter);
  const scoped =
    symbolRoot === 'ALL'
      ? modeScoped
      : modeScoped.filter((t) => normalizePairRoot(String(t.symbol || '')) === symbolRoot);

  const buckets = new Map<CalibrationStrategyKey, ClosedTrade[]>();
  for (const entry of STRATEGY_CATALOG) {
    buckets.set(entry.key, []);
  }
  for (const t of scoped) {
    const key = resolveCalibrationStrategyKey(t);
    const list = buckets.get(key) || [];
    list.push(t);
    buckets.set(key, list);
  }

  return STRATEGY_CATALOG.map((meta) => {
    const rows = buckets.get(meta.key) || [];
    const stats = computeStrategyStats(rows);
    const sampleConfidence: StrategyScorecardRow['sampleConfidence'] =
      stats.tradesCount < 15 ? 'INSUFFICIENT' : stats.tradesCount < 30 ? 'DEVELOPING' : 'HIGH';

    let driftStatus: StrategyScorecardRow['driftStatus'] = 'INSUFFICIENT_DATA';
    let driftReason = `Need ${Math.max(0, 15 - stats.tradesCount)} more closed trades for statistical confidence.`;

    if (stats.tradesCount >= 15) {
      if (stats.expectancyUsd < 0 || (stats.profitFactor < 1.0 && stats.losses > 0)) {
        driftStatus = 'DRIFT_ALERT';
        driftReason =
          stats.expectancyUsd < 0
            ? `Negative expectancy ($${stats.expectancyUsd.toFixed(2)}/trade) across ${stats.tradesCount} trades.`
            : `Profit factor below 1.0 (${stats.profitFactor.toFixed(2)}).`;
      } else if (stats.winRatePct < 42 || stats.profitFactor < 1.2) {
        driftStatus = 'WATCH';
        driftReason = `Thin edge (Win ${stats.winRatePct.toFixed(1)}%, PF ${stats.profitFactor.toFixed(2)}). Monitor closely.`;
      } else {
        driftStatus = 'HEALTHY';
        driftReason = `Positive edge across ${stats.tradesCount} trades (Win ${stats.winRatePct.toFixed(1)}%, PF ${stats.profitFactor.toFixed(2)}).`;
      }
    }

    return {
      strategyKey: meta.key,
      label: meta.label,
      tierBadge: meta.tierBadge,
      ...stats,
      sampleConfidence,
      driftStatus,
      driftReason,
    };
  });
}

export function compareBacktestVsLive(params: {
  backtest: BacktestBaselineInput | null;
  closedTrades: ClosedTrade[];
  tradingMode: TradingMode;
  matchSymbol?: boolean;
}): BacktestVsLiveComparison {
  const { backtest, closedTrades, tradingMode, matchSymbol = true } = params;

  if (!backtest) {
    return {
      strategyKey: 'EMA_9_21_MOMENTUM_5M',
      strategyLabel: 'No Backtest Loaded',
      symbolScope: 'ALL',
      hasBacktest: false,
      liveTradesCount: 0,
      backtestTradesCount: 0,
      liveWinRatePct: 0,
      backtestWinRatePct: 0,
      winRateDeltaPp: 0,
      liveExpectancyUsd: 0,
      backtestExpectancyUsd: 0,
      expectancyDeltaUsd: 0,
      liveProfitFactor: 0,
      backtestProfitFactor: 0,
      profitFactorDelta: 0,
      liveFeeDragPerTradeUsd: 0,
      backtestFeeDragPerTradeUsd: 0,
      feeDragDeltaUsd: 0,
      liveNetPnlUsd: 0,
      backtestNetPnlUsd: 0,
      calibrationStatus: 'NO_BACKTEST',
      advisoryFindings: [
        'Run a historical backtest on the target pair and strategy to compare live/paper execution against simulated expectations.',
      ],
    };
  }

  const btStrat = String(backtest.strategyMode || '').toUpperCase();
  const isRouterOrReplay =
    btStrat === 'AI_AUTO_REGIME_ROUTER' || btStrat === 'WAREHOUSE_SIGNALS_REPLAY';
  const strategyKey: CalibrationStrategyKey = isRouterOrReplay
    ? 'OTHER'
    : resolveCalibrationStrategyKey(btStrat);
  const metaLabel = isRouterOrReplay
    ? 'AUTO REGIME Router (All Sniper Tiers)'
    : STRATEGY_CATALOG.find((s) => s.key === strategyKey)?.label || btStrat;

  const btSymRoot = normalizePairRoot(backtest.symbol);
  const modeScoped = filterTradesByMode(closedTrades || [], tradingMode);
  const matchedTrades = modeScoped.filter((t) => {
    if (matchSymbol && btSymRoot && normalizePairRoot(String(t.symbol || '')) !== btSymRoot) {
      return false;
    }
    if (isRouterOrReplay) {
      const k = resolveCalibrationStrategyKey(t);
      return (
        k === 'EMA_9_21_MOMENTUM_5M' ||
        k === 'CAMARILLA_SNAPBACK_25' ||
        k === 'UNIFIED_MTF_PULLBACK' ||
        k === 'SMC_FVG_SWEEP'
      );
    }
    return resolveCalibrationStrategyKey(t) === strategyKey;
  });

  const liveStats = computeStrategyStats(matchedTrades);
  const btTrades = Math.max(0, Number(backtest.totalTrades || 0));
  const btWinRate = Number(backtest.winRatePct || 0);
  const btExp = Number(backtest.expectancyUsd || 0);
  const btPf = Number(backtest.profitFactor || 0);
  const btTotalFriction =
    Number(backtest.totalFeesUsd || 0) +
    Number(backtest.totalGstUsd || 0) +
    Number(backtest.totalSlippageUsd || 0);
  const btFeePerTrade = btTrades > 0 ? +(btTotalFriction / btTrades).toFixed(2) : 0;
  const liveFeePerTrade =
    liveStats.tradesCount > 0 ? +(liveStats.totalFeesUsd / liveStats.tradesCount).toFixed(2) : 0;

  const winRateDeltaPp = +(liveStats.winRatePct - btWinRate).toFixed(1);
  const expectancyDeltaUsd = +(liveStats.expectancyUsd - btExp).toFixed(2);
  const profitFactorDelta = +(liveStats.profitFactor - btPf).toFixed(2);
  const feeDragDeltaUsd = +(liveFeePerTrade - btFeePerTrade).toFixed(2);

  const advisoryFindings: string[] = [];
  let calibrationStatus: BacktestVsLiveComparison['calibrationStatus'] = 'ALIGNED';

  if (liveStats.tradesCount < 15 || btTrades < 5) {
    calibrationStatus = 'INSUFFICIENT_SAMPLE';
    advisoryFindings.push(
      `Only ${liveStats.tradesCount} ${tradingMode} trades matched (${btTrades} backtest trades). Wait for >=15 closed trades before diagnosing drift.`
    );
  } else if (winRateDeltaPp <= -12 || expectancyDeltaUsd <= -Math.max(3, Math.abs(btExp) * 0.5) || liveStats.profitFactor < 1.0) {
    calibrationStatus = 'SIGNIFICANT_DRIFT';
    advisoryFindings.push(
      `Live win rate is ${winRateDeltaPp.toFixed(1)}pp vs backtest (${liveStats.winRatePct.toFixed(1)}% vs ${btWinRate.toFixed(1)}%) and PF delta is ${profitFactorDelta >= 0 ? '+' : ''}${profitFactorDelta.toFixed(2)}. Review Sniper Audit Log blockers and recent choppy-session fills.`
    );
  } else if (winRateDeltaPp >= 5 && expectancyDeltaUsd >= 0) {
    calibrationStatus = 'OUTPERFORMING';
    advisoryFindings.push(
      `${tradingMode} execution is outperforming backtest by +${winRateDeltaPp.toFixed(1)}pp win rate and +$${expectancyDeltaUsd.toFixed(2)}/trade expectancy.`
    );
  } else if (expectancyDeltaUsd < -1.5 || feeDragDeltaUsd > 0.5) {
    calibrationStatus = 'MILD_DRAG';
    advisoryFindings.push(
      `Mild real-world drag detected (${expectancyDeltaUsd >= 0 ? '+' : ''}$${expectancyDeltaUsd.toFixed(2)}/trade vs backtest).`
    );
  } else {
    calibrationStatus = 'ALIGNED';
    advisoryFindings.push(
      `${tradingMode} performance is closely aligned with the ${backtest.days}D ${backtest.timeframe} backtest baseline.`
    );
  }

  if (feeDragDeltaUsd > 0.35 && liveStats.tradesCount > 0) {
    advisoryFindings.push(
      `Real friction ($${liveFeePerTrade.toFixed(2)}/trade) exceeds backtest model ($${btFeePerTrade.toFixed(2)}/trade) by +$${feeDragDeltaUsd.toFixed(2)}/trade; favor Maker Limit entries when spreads permit.`
    );
  }

  if (liveStats.tradesCount > 0 && liveStats.avgLossUsd > 0 && backtest.totalTrades > 0) {
    const winLossRatio = liveStats.avgWinUsd / liveStats.avgLossUsd;
    if (winLossRatio < 1.0) {
      advisoryFindings.push(
        `Average live win ($${liveStats.avgWinUsd.toFixed(2)}) is smaller than average loss ($${liveStats.avgLossUsd.toFixed(2)}); inspect early exits or stop placement.`
      );
    }
  }

  return {
    strategyKey,
    strategyLabel: metaLabel,
    symbolScope: matchSymbol ? btSymRoot || 'ALL' : 'ALL',
    hasBacktest: true,
    liveTradesCount: liveStats.tradesCount,
    backtestTradesCount: btTrades,
    liveWinRatePct: liveStats.winRatePct,
    backtestWinRatePct: +btWinRate.toFixed(1),
    winRateDeltaPp,
    liveExpectancyUsd: liveStats.expectancyUsd,
    backtestExpectancyUsd: +btExp.toFixed(2),
    expectancyDeltaUsd,
    liveProfitFactor: liveStats.profitFactor,
    backtestProfitFactor: +btPf.toFixed(2),
    profitFactorDelta,
    liveFeeDragPerTradeUsd: liveFeePerTrade,
    backtestFeeDragPerTradeUsd: btFeePerTrade,
    feeDragDeltaUsd,
    liveNetPnlUsd: liveStats.netPnlUsd,
    backtestNetPnlUsd: +Number(backtest.netProfitUsd || 0).toFixed(2),
    calibrationStatus,
    advisoryFindings,
  };
}

import { ClosedTrade } from '../types';
import { classifyCanonicalTradeStrategy } from './formatters.ts';

export type LadderStrategyKey = 'MICRO_15' | 'SNAPBACK_25' | 'SWING_50' | 'SMC_FVG';

export interface LadderStepReachStat {
  stepKey: 'STEP_00' | 'STEP_01' | 'STEP_02' | 'STEP_03' | 'STEP_04';
  label: string;
  milestonePct: number;
  reachedCount: number;
  reachRatePct: number;
}

export interface StrategyLadderSummary {
  key: LadderStrategyKey;
  label: string;
  targetUsd: number;
  tradeCount: number;
  step00Pct: number;
  step01Pct: number;
  step02Pct: number;
  step03Pct: number;
  runnerCount: number;
  avgNetPnlUsd: number;
  avgGivebackUsd: number;
}

export interface ProfitLadderAnalyticsReport {
  totalEvaluatedTrades: number;
  stepReachFunnel: LadderStepReachStat[];
  runnerTradesCount: number;
  flatTargetExitsCount: number;
  runnerAvgRealisedUsd: number;
  runnerAvgPeakEstimateUsd: number;
  runnerAvgGivebackUsd: number;
  runnerAvgGivebackPct: number;
  runnerDeltaVsTargetUsd: number;
  earlyStopExitsCount: number;
  strategyBreakdown: StrategyLadderSummary[];
}

const STRATEGY_DEFS: Array<{ key: LadderStrategyKey; label: string; targetUsd: number }> = [
  { key: 'MICRO_15', label: '$15 Micro (EMA 9/21)', targetUsd: 15 },
  { key: 'SNAPBACK_25', label: '$25 PA SNIPER (Pure PA)', targetUsd: 25 },
  { key: 'SWING_50', label: '$50 Swing (15m/1H MTF)', targetUsd: 50 },
  { key: 'SMC_FVG', label: 'SMC FVG Sweep', targetUsd: 25 },
];

export function resolveLadderStrategyAndTarget(trade: ClosedTrade): {
  key: LadderStrategyKey;
  targetUsd: number;
} | null {
  const sym = String(trade.symbol || '').toUpperCase();
  if (sym.startsWith('C-') || sym.startsWith('P-')) return null;

  const text = `${trade.strategyMode || ''} ${trade.reason || ''} ${trade.notes || ''} ${(trade.tags || []).join(' ')}`.toUpperCase();
  if (text.includes('OPTION') || text.includes('STRADDLE') || text.includes('STRANGLE') || text.includes('IRON CONDOR')) {
    return null;
  }

  if (text.includes('FVG') || text.includes('SMC')) {
    const matchTarget = text.match(/\$?(15|25|50)\b/);
    return {
      key: 'SMC_FVG',
      targetUsd: matchTarget ? Number(matchTarget[1]) : 25,
    };
  }

  const canonical = classifyCanonicalTradeStrategy(trade);
  if (canonical.code === 'EMA_15') return { key: 'MICRO_15', targetUsd: 15 };
  if (canonical.code === 'PA_SNIPER_25' || canonical.code === 'CAMARILLA_25') return { key: 'SNAPBACK_25', targetUsd: 25 };
  if (canonical.code === 'MTF_50') return { key: 'SWING_50', targetUsd: 50 };

  if (text.includes('$15') || text.includes('MICRO')) return { key: 'MICRO_15', targetUsd: 15 };
  if (text.includes('$25') || text.includes('PA SNIPER') || text.includes('PA_SNIPER') || text.includes('SNAPBACK') || text.includes('CAMARILLA')) {
    return { key: 'SNAPBACK_25', targetUsd: 25 };
  }
  if (text.includes('$50') || text.includes('SWING') || text.includes('MTF')) {
    return { key: 'SWING_50', targetUsd: 50 };
  }
  return null;
}

function getExplicitMaxStepIndex(trade: ClosedTrade): number {
  const text = `${trade.reason || ''} ${trade.notes || ''} ${(trade.tags || []).join(' ')}`.toUpperCase();
  if (
    text.includes('RUNNER') ||
    text.includes('STEP_04') ||
    text.includes('TP4') ||
    text.includes('EXTENDED')
  ) {
    return 4;
  }
  if (
    text.includes('STEP 04') ||
    text.includes('FULL NET TARGET') ||
    text.includes('STEP 03') ||
    text.includes('STEP_03') ||
    text.includes('TP3') ||
    text.includes('TARGET EXIT')
  ) {
    return 3;
  }
  if (
    text.includes('STEP 02') ||
    text.includes('STEP_02') ||
    text.includes('MID PROFIT') ||
    text.includes('TP2') ||
    text.includes('PROFIT EXPANSION')
  ) {
    return 2;
  }
  if (
    text.includes('STEP 01') ||
    text.includes('STEP_01') ||
    text.includes('FIRST PROFIT') ||
    text.includes('TP1') ||
    text.includes('PROFIT LOCK')
  ) {
    return 1;
  }
  if (
    text.includes('STEP 00') ||
    text.includes('STEP_00') ||
    text.includes('FEE-BUFFERED') ||
    text.includes('BREAKEVEN') ||
    text.includes('BREAK-EVEN') ||
    text.includes('CAPITAL PROTECTION')
  ) {
    return 0;
  }
  return -1;
}

function isRunnerExit(trade: ClosedTrade): boolean {
  const text = `${trade.reason || ''} ${trade.notes || ''} ${(trade.tags || []).join(' ')}`.toUpperCase();
  return (
    text.includes('RUNNER') ||
    text.includes('STEP_04') ||
    text.includes('TRAIL_SL') ||
    text.includes('TRAIL SL') ||
    text.includes('TRAILING')
  );
}

function pct(count: number, total: number): number {
  if (total <= 0) return 0;
  return +((count / total) * 100).toFixed(1);
}

/**
 * Evaluates Profit Ladder milestone reach rates (STEP 01..04 + RUNNER) and Extended Runner giveback statistics.
 */
export function computeProfitLadderAnalytics(
  trades: readonly ClosedTrade[] | null | undefined
): ProfitLadderAnalyticsReport {
  const items = Array.isArray(trades) ? trades : [];

  interface EvaluatedTrade {
    trade: ClosedTrade;
    strategyKey: LadderStrategyKey;
    targetUsd: number;
    pnl: number;
    maxStep: number; // -1 none, 0..4 steps
    isRunner: boolean;
    peakEstimateUsd: number;
    givebackUsd: number;
  }

  const evaluated: EvaluatedTrade[] = [];

  for (const trade of items) {
    const strat = resolveLadderStrategyAndTarget(trade);
    if (!strat) continue;

    const pnl = Number(trade.linkedRealizedPnl ?? trade.realisedPnl ?? 0);
    if (!Number.isFinite(pnl)) continue;

    const progressRatio = strat.targetUsd > 0 ? pnl / strat.targetUsd : 0;
    const explicitStep = getExplicitMaxStepIndex(trade);

    let inferredStep = -1;
    if (progressRatio > 1.02) inferredStep = 4;
    else if (progressRatio >= 0.98) inferredStep = 3;
    else if (progressRatio >= 0.75) inferredStep = 2;
    else if (progressRatio >= 0.5) inferredStep = 1;
    else if (progressRatio >= 0.25) inferredStep = 0;

    const runnerFlag = isRunnerExit(trade) || (explicitStep === 4 && pnl >= strat.targetUsd * 0.95);
    const maxStep = Math.max(explicitStep, inferredStep);

    // For runner trades, estimate peak as max(realized, strategyTarget, any explicit peak tag)
    const peakCandidate = Number(
      (trade as any).peakUnrealizedUsd ??
        (trade as any).maxFavorableExcursionUsd ??
        (runnerFlag ? Math.max(pnl, strat.targetUsd) : Math.max(pnl, 0))
    );
    const peakEstimateUsd = Math.max(pnl, Number.isFinite(peakCandidate) ? peakCandidate : 0);
    const givebackUsd = maxStep >= 3 || runnerFlag ? Math.max(0, +(peakEstimateUsd - pnl).toFixed(2)) : 0;

    evaluated.push({
      trade,
      strategyKey: strat.key,
      targetUsd: strat.targetUsd,
      pnl,
      maxStep,
      isRunner: runnerFlag,
      peakEstimateUsd: +peakEstimateUsd.toFixed(2),
      givebackUsd,
    });
  }

  const total = evaluated.length;
  const reached0 = evaluated.filter((e) => e.maxStep >= 0).length;
  const reached1 = evaluated.filter((e) => e.maxStep >= 1).length;
  const reached2 = evaluated.filter((e) => e.maxStep >= 2).length;
  const reached3 = evaluated.filter((e) => e.maxStep >= 3).length;
  const reached4 = evaluated.filter((e) => e.maxStep >= 4 || e.isRunner).length;

  const stepReachFunnel: LadderStepReachStat[] = [
    { stepKey: 'STEP_00', label: 'STEP 01 · Fee-Buffered BE', milestonePct: 25, reachedCount: reached0, reachRatePct: pct(reached0, total) },
    { stepKey: 'STEP_01', label: 'STEP 02 · First Profit Lock', milestonePct: 50, reachedCount: reached1, reachRatePct: pct(reached1, total) },
    { stepKey: 'STEP_02', label: 'STEP 03 · Mid Profit Ratchet', milestonePct: 75, reachedCount: reached2, reachRatePct: pct(reached2, total) },
    { stepKey: 'STEP_03', label: 'STEP 04 · Full Net Target', milestonePct: 100, reachedCount: reached3, reachRatePct: pct(reached3, total) },
    { stepKey: 'STEP_04', label: 'RUNNER · Extended Runner', milestonePct: 100, reachedCount: reached4, reachRatePct: pct(reached4, total) },
  ];

  const runnerTrades = evaluated.filter((e) => e.isRunner || e.maxStep >= 4);
  const flatTargetExits = evaluated.filter((e) => !e.isRunner && e.maxStep === 3);
  const earlyStopExitsCount = evaluated.filter((e) => e.maxStep < 0 && e.pnl < 0).length;

  const runnerCount = runnerTrades.length;
  const runnerAvgRealisedUsd =
    runnerCount > 0 ? +(runnerTrades.reduce((s, e) => s + e.pnl, 0) / runnerCount).toFixed(2) : 0;
  const runnerAvgPeakEstimateUsd =
    runnerCount > 0
      ? +(runnerTrades.reduce((s, e) => s + e.peakEstimateUsd, 0) / runnerCount).toFixed(2)
      : 0;
  const runnerAvgGivebackUsd =
    runnerCount > 0 ? +(runnerTrades.reduce((s, e) => s + e.givebackUsd, 0) / runnerCount).toFixed(2) : 0;
  const runnerAvgGivebackPct =
    runnerAvgPeakEstimateUsd > 0
      ? +((runnerAvgGivebackUsd / runnerAvgPeakEstimateUsd) * 100).toFixed(1)
      : 0;
  const runnerAvgTargetUsd =
    runnerCount > 0 ? runnerTrades.reduce((s, e) => s + e.targetUsd, 0) / runnerCount : 0;
  const runnerDeltaVsTargetUsd =
    runnerCount > 0 ? +(runnerAvgRealisedUsd - runnerAvgTargetUsd).toFixed(2) : 0;

  const strategyBreakdown: StrategyLadderSummary[] = STRATEGY_DEFS.map((def) => {
    const group = evaluated.filter((e) => e.strategyKey === def.key);
    const n = group.length;
    const runners = group.filter((e) => e.isRunner || e.maxStep >= 4);
    return {
      key: def.key,
      label: def.label,
      targetUsd: def.targetUsd,
      tradeCount: n,
      step00Pct: pct(group.filter((e) => e.maxStep >= 0).length, n),
      step01Pct: pct(group.filter((e) => e.maxStep >= 1).length, n),
      step02Pct: pct(group.filter((e) => e.maxStep >= 2).length, n),
      step03Pct: pct(group.filter((e) => e.maxStep >= 3).length, n),
      runnerCount: runners.length,
      avgNetPnlUsd: n > 0 ? +(group.reduce((s, e) => s + e.pnl, 0) / n).toFixed(2) : 0,
      avgGivebackUsd:
        runners.length > 0
          ? +(runners.reduce((s, e) => s + e.givebackUsd, 0) / runners.length).toFixed(2)
          : 0,
    };
  });

  return {
    totalEvaluatedTrades: total,
    stepReachFunnel,
    runnerTradesCount: runnerCount,
    flatTargetExitsCount: flatTargetExits.length,
    runnerAvgRealisedUsd,
    runnerAvgPeakEstimateUsd,
    runnerAvgGivebackUsd,
    runnerAvgGivebackPct,
    runnerDeltaVsTargetUsd,
    earlyStopExitsCount,
    strategyBreakdown,
  };
}

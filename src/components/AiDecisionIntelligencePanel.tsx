import React, { useMemo, useState } from 'react';
import {
  Brain,
  ChevronDown,
  ChevronRight,
  Compass,
  Layers,
  AlertTriangle,
  CheckCircle2,
  XCircle,
  PauseCircle,
  BarChart3,
  Lightbulb,
  BookOpenCheck,
  Lock,
} from 'lucide-react';
import type { ClosedTrade, TradingMode } from '../types';
import { filterTradesByMode } from '../utils/modeIsolation';
import {
  STRATEGY_CONTEXT_PROFILES,
  normalizeStrategyContextId,
} from '../utils/strategyContext';

interface IntelSnapshotLike {
  openInterest?: {
    oiPriceRegime?: string;
    oiChange15mPct?: number;
    oiChange1hPct?: number;
  };
  orderFlow?: {
    liquidityGrade?: string;
    spreadBps?: number;
    imbalanceRatio?: number;
  };
  volatility?: {
    regime?: string;
    atrPct?: number;
  };
  funding?: {
    crowdingBias?: string;
    fundingRate?: number;
  };
  structure?: {
    trend?: string;
    adx14?: number;
    rsi14?: number;
    cprRegime?: string;
    liquiditySweep?: string;
    fvgZone?: string;
  };
}

interface RankedStrategyLike {
  rank: number;
  tier: string;
  strategyId: string;
  label: string;
  qualityScore: number;
  deterministicPassed: boolean;
  reason: string;
}

interface AiAnalysisLike {
  modelUsed?: string;
  mode?: string;
  facts?: string[];
  estimates?: string[];
  recommendations?: string[];
  noTradeReason?: string | null;
  riskWarnings?: string[];
}

interface JournalRowLike {
  journalId: string;
  timestampUtc: string;
  eventType: string;
  symbol: string;
  strategyId: string;
  mode: string;
  activeStopLoss?: number | null;
  ladderStage?: string | null;
  netPnlUsd?: number | null;
  exitReason?: string | null;
  summary: string;
}

interface AiDecisionIntelligencePanelProps {
  tradingMode: TradingMode;
  symbol: string;
  activeStrategyMode?: string;
  closedTrades?: ClosedTrade[];
  journalRows?: JournalRowLike[];
  intelSnapshot?: IntelSnapshotLike | null;
  rankedStrategies?: RankedStrategyLike[] | null;
  aiAnalysis?: AiAnalysisLike | null;
  adaptiveMode?: string;
  markPrice?: number | null;
}

type AiVerdict = 'SUPPORT' | 'CAUTION' | 'REJECT' | 'NO TRADE';

type MarketRegimeLabel =
  | 'Strong Bullish Trend'
  | 'Strong Bearish Trend'
  | 'Sideways Market'
  | 'High Volatility'
  | 'Low Volatility'
  | 'Breakout Conditions'
  | 'Reversal Conditions'
  | 'Unclear Market Conditions';

const CANONICAL_STRATEGIES = [
  'EMA_9_21_MOMENTUM_5M',
  'PA_SNIPER_25',
  'UNIFIED_MTF_PULLBACK',
  'SMC_FVG_SWEEP',
] as const;

const STRATEGY_SPECIFIC_SPEC_NOTES: Record<
  (typeof CANONICAL_STRATEGIES)[number],
  {
    coreRules: string;
    idealRegime: string;
    watchPoints: string;
  }
> = {
  EMA_9_21_MOMENTUM_5M: {
    coreRules: 'Closed 5m EMA 9/21 cross or pullback continuation + 5m CPR (<0.40%) · 0.5%–1.0% Risk Cap & 5m SL (0.25%–0.45%)',
    idealRegime: 'Clean directional 5m momentum with intraday CPR < 0.40%',
    watchPoints: 'Avoid dead chop (15m ADX < 15) and climax candles (>2.2x ATR)',
  },
  PA_SNIPER_25: {
    coreRules: '4H/1H/15M/5M Liquidity Sweep + BOS/CHoCH + Displacement + FVG + PD Zone (12-Gate · Zero ADX/RSI/EMA/Legacy Pivots)',
    idealRegime: 'Range sweeps with CHoCH shift or trend exhaustion reversals',
    watchPoints: 'Never enters unconfirmed forming candles or strong unbroken trends',
  },
  UNIFIED_MTF_PULLBACK: {
    coreRules: '1H HTF trend + 15m EMA pullback alignment + ADX(14) >= 20 + Wide/Trending CPR (4-Gate)',
    idealRegime: 'Institutional 15m/1H trend continuation pullbacks',
    watchPoints: 'Hard 1H bearish filter blocks counter-trend longs; trails on 15m EMA20',
  },
  SMC_FVG_SWEEP: {
    coreRules: '24H High/Low liquidity sweep + 50% Fair Value Gap (CE) retest + CHoCH/BOS shift',
    idealRegime: 'Stop-run sweeps followed by displacement back into structure',
    watchPoints: 'Runs independently (not ADX-routed); confirm sweep invalidation holds',
  },
};

const fmtOptUsd = (v: number | null): string =>
  v === null || !Number.isFinite(v) ? 'N/A' : `${v >= 0 ? '+' : '-'}$${Math.abs(v).toFixed(2)}`;

const fmtOptNum = (v: number | null, suffix = '', decimals = 2): string =>
  v === null || !Number.isFinite(v) ? 'N/A' : `${v.toFixed(decimals)}${suffix}`;

const fmtPrice = (v: number | null | undefined): string => {
  const num = Number(v);
  if (!Number.isFinite(num) || num <= 0) return 'N/A';
  const abs = Math.abs(num);
  const decimals = abs >= 100 ? 2 : abs >= 1 ? 3 : 5;
  return `$${num.toFixed(decimals)}`;
};

const getTradeNetPnlUsd = (t: ClosedTrade): number => {
  if (typeof t.netStrategyPnlUsd === 'number' && Number.isFinite(t.netStrategyPnlUsd)) {
    return t.netStrategyPnlUsd;
  }
  const raw = Number(t.realisedPnl || 0);
  if (t.feesAlreadyDeducted) return raw;
  return raw - Number(t.commission || 0);
};

const verdictBadgeClass = (verdict: AiVerdict): string => {
  switch (verdict) {
    case 'SUPPORT':
      return 'bg-[#062419] text-[#10B981] border-[#10B981]/40';
    case 'CAUTION':
      return 'bg-[#2E1A05] text-[#F59E0B] border-[#F59E0B]/40';
    case 'REJECT':
      return 'bg-[#450A0A] text-[#F87171] border-[#F87171]/40';
    default:
      return 'bg-[#1E293B] text-slate-300 border-slate-500/40';
  }
};

const verdictIcon = (verdict: AiVerdict) => {
  switch (verdict) {
    case 'SUPPORT':
      return <CheckCircle2 className="w-3.5 h-3.5" />;
    case 'CAUTION':
      return <AlertTriangle className="w-3.5 h-3.5" />;
    case 'REJECT':
      return <XCircle className="w-3.5 h-3.5" />;
    default:
      return <PauseCircle className="w-3.5 h-3.5" />;
  }
};

const inferTradeTimeframe = (trade: ClosedTrade): string => {
  const s = `${trade.strategyMode || ''} ${trade.reason || ''}`.toUpperCase();
  if (s.includes('5M') || s.includes('EMA') || s.includes('MICRO') || s.includes('$15')) return '5m';
  if (s.includes('CAMARILLA') || s.includes('$25')) return '5m (Trend & S/R)';
  if (s.includes('SMC') || s.includes('FVG')) return '15m / 1H';
  if (s.includes('15M') || s.includes('MTF') || s.includes('$50')) return '15m / 1H';
  return 'N/A';
};

export const AiDecisionIntelligencePanel: React.FC<AiDecisionIntelligencePanelProps> = ({
  tradingMode,
  symbol,
  activeStrategyMode,
  closedTrades = [],
  journalRows = [],
  intelSnapshot,
  rankedStrategies,
  aiAnalysis,
  adaptiveMode = 'ASSIST',
  markPrice,
}) => {
  const [explainExpanded, setExplainExpanded] = useState(false);
  const [perfFilter, setPerfFilter] = useState<'ALL' | (typeof CANONICAL_STRATEGIES)[number]>('ALL');
  const [selectedTradeId, setSelectedTradeId] = useState<string>('');

  const normalizedActiveStrategy = normalizeStrategyContextId(activeStrategyMode);
  const activeProfile = STRATEGY_CONTEXT_PROFILES[normalizedActiveStrategy];

  // Strictly isolate closed trades to active tradingMode & exclude opening-only fills
  const scopedClosedTrades = useMemo(() => {
    const modeFiltered = filterTradesByMode(closedTrades, tradingMode);
    return modeFiltered
      .filter((t) => t.reconciledStatus !== 'ACTIVE_OPEN' && !t.isOpeningFill)
      .filter((t) => Number.isFinite(Number(t.closedAt)) && Number(t.closedAt) > 0)
      .sort((a, b) => Number(b.closedAt || 0) - Number(a.closedAt || 0));
  }, [closedTrades, tradingMode]);

  const scopedJournal = useMemo(
    () => journalRows.filter((r) => String(r.mode || '').toUpperCase() === tradingMode),
    [journalRows, tradingMode]
  );

  // ── 2. Adaptive Market Regime Detection (Observational Only) ──
  const regimeEvaluation = useMemo((): {
    regime: MarketRegimeLabel;
    evidence: string[];
    caution: string;
  } => {
    const evidence: string[] = [];
    const volRegime = String(intelSnapshot?.volatility?.regime || '').toUpperCase();
    const oiRegime = String(intelSnapshot?.openInterest?.oiPriceRegime || '').toUpperCase();
    const oi15 = intelSnapshot?.openInterest?.oiChange15mPct;
    const spreadBps = intelSnapshot?.orderFlow?.spreadBps;
    const imbalance = intelSnapshot?.orderFlow?.imbalanceRatio;
    const adx = intelSnapshot?.structure?.adx14;
    const fundingBias = String(intelSnapshot?.funding?.crowdingBias || '').toUpperCase();

    if (!intelSnapshot) {
      return {
        regime: 'Unclear Market Conditions',
        evidence: ['Live intelligence snapshot not yet loaded — click Refresh Intel to observe current structure.'],
        caution: 'Observational only: no strategy parameters are modified.',
      };
    }

    if (oiRegime) evidence.push(`OI/Price Regime: ${oiRegime}`);
    if (typeof oi15 === 'number') evidence.push(`15m OI Change: ${oi15 >= 0 ? '+' : ''}${oi15.toFixed(2)}%`);
    if (volRegime) evidence.push(`Volatility Regime: ${volRegime}`);
    if (typeof spreadBps === 'number') evidence.push(`Order Flow Spread: ${spreadBps.toFixed(1)} bps`);
    if (typeof imbalance === 'number') evidence.push(`Book Imbalance Ratio: ${imbalance.toFixed(2)}`);
    if (typeof adx === 'number') evidence.push(`ADX(14): ${adx.toFixed(1)}`);
    if (fundingBias) evidence.push(`Funding Crowding: ${fundingBias}`);

    let regime: MarketRegimeLabel = 'Unclear Market Conditions';
    if (volRegime.includes('HIGH') || volRegime.includes('EXTREME') || volRegime.includes('EXPAND')) {
      regime = 'High Volatility';
    } else if (oiRegime.includes('BREAKOUT') || (typeof oi15 === 'number' && Math.abs(oi15) >= 2.5)) {
      regime = 'Breakout Conditions';
    } else if (oiRegime.includes('REVERSAL') || oiRegime.includes('SHORT_COVER') || oiRegime.includes('LONG_LIQ')) {
      regime = 'Reversal Conditions';
    } else if (
      oiRegime.includes('BULL') ||
      oiRegime.includes('LONG_BUILD') ||
      (typeof imbalance === 'number' && imbalance >= 1.35)
    ) {
      regime = 'Strong Bullish Trend';
    } else if (
      oiRegime.includes('BEAR') ||
      oiRegime.includes('SHORT_BUILD') ||
      (typeof imbalance === 'number' && imbalance <= 0.72)
    ) {
      regime = 'Strong Bearish Trend';
    } else if (volRegime.includes('LOW') || volRegime.includes('COMPRESS')) {
      regime = 'Low Volatility';
    } else if (oiRegime.includes('RANGE') || oiRegime.includes('CHOP') || (typeof adx === 'number' && adx < 18)) {
      regime = 'Sideways Market';
    }

    return {
      regime,
      evidence: evidence.length > 0 ? evidence : ['Insufficient market telemetry fields for classification.'],
      caution: 'Observational classification only — DeltaAI does not alter strategy parameters or trigger orders.',
    };
  }, [intelSnapshot]);

  // ── 1. AI Decision Explainability for Active Strategy & Symbol ──
  const explainability = useMemo(() => {
    const matchedRank = rankedStrategies?.find(
      (r) => normalizeStrategyContextId(r.strategyId) === normalizedActiveStrategy
    );

    let decision: AiVerdict = 'NO TRADE';
    if (aiAnalysis?.noTradeReason) {
      decision = 'NO TRADE';
    } else if (matchedRank) {
      if (!matchedRank.deterministicPassed) {
        decision = 'REJECT';
      } else if (matchedRank.qualityScore >= 70 && (!aiAnalysis?.riskWarnings || aiAnalysis.riskWarnings.length === 0)) {
        decision = 'SUPPORT';
      } else {
        decision = 'CAUTION';
      }
    } else if (intelSnapshot) {
      decision = 'CAUTION';
    }

    const indicatorSummary = intelSnapshot?.structure
      ? `ADX: ${intelSnapshot.structure.adx14 ?? 'N/A'} · RSI: ${intelSnapshot.structure.rsi14 ?? 'N/A'} · CPR: ${intelSnapshot.structure.cprRegime || 'N/A'}`
      : 'Live indicator readout pending snapshot refresh';

    const riskValidationText = matchedRank
      ? matchedRank.deterministicPassed
        ? 'Deterministic strategy & risk gates PASSED (1.0% equity risk cap enforced).'
        : `Deterministic gate BLOCKED: ${matchedRank.reason}`
      : 'Awaiting deterministic gate evaluation for active symbol.';

    const assessmentText = aiAnalysis?.noTradeReason
      ? `No-Trade advisory: ${aiAnalysis.noTradeReason}`
      : matchedRank?.reason
      ? matchedRank.reason
      : 'Run AI Analysis above to generate a live structured explanation grounded in current telemetry.';

    return {
      strategy: `${activeProfile.shortBadge}`,
      instrument: symbol,
      timeframe: activeProfile.timeframeContext,
      marketStructure: intelSnapshot?.structure?.trend || regimeEvaluation.regime,
      indicatorConditions: indicatorSummary,
      trend: intelSnapshot?.openInterest?.oiPriceRegime || 'N/A',
      momentum:
        typeof intelSnapshot?.orderFlow?.imbalanceRatio === 'number'
          ? `Order flow imbalance ${intelSnapshot.orderFlow.imbalanceRatio.toFixed(2)}`
          : 'N/A',
      liquidityContext: intelSnapshot?.orderFlow
        ? `Liquidity ${intelSnapshot.orderFlow.liquidityGrade || 'N/A'} · Spread ${
            typeof intelSnapshot.orderFlow.spreadBps === 'number'
              ? `${intelSnapshot.orderFlow.spreadBps.toFixed(1)} bps`
              : 'N/A'
          }${intelSnapshot?.structure?.fvgZone ? ` · FVG: ${intelSnapshot.structure.fvgZone}` : ''}${
            intelSnapshot?.structure?.liquiditySweep ? ` · Sweep: ${intelSnapshot.structure.liquiditySweep}` : ''
          }`
        : 'N/A',
      riskValidation: riskValidationText,
      aiAssessment: assessmentText,
      decision,
      rankScore: matchedRank ? matchedRank.qualityScore : null,
      riskWarnings: aiAnalysis?.riskWarnings || [],
    };
  }, [activeProfile, aiAnalysis, intelSnapshot, normalizedActiveStrategy, rankedStrategies, regimeEvaluation.regime, symbol]);

  // ── 4. Strategy Performance Intelligence (Actual Closed Trades Only) ──
  const filteredPerfTrades = useMemo(() => {
    if (perfFilter === 'ALL') return scopedClosedTrades;
    return scopedClosedTrades.filter(
      (t) => normalizeStrategyContextId(t.strategyMode || t.strategyDisplayLabel) === perfFilter
    );
  }, [perfFilter, scopedClosedTrades]);

  const perfMetrics = useMemo(() => {
    const trades = filteredPerfTrades;
    const total = trades.length;
    if (total === 0) {
      return {
        total: 0,
        wins: 0,
        losses: 0,
        winRatePct: null as number | null,
        avgProfit: null as number | null,
        avgLoss: null as number | null,
        profitFactor: null as number | null,
        expectancy: null as number | null,
        maxDrawdown: null as number | null,
        avgHoldMins: null as number | null,
        maxConsecWins: 0,
        maxConsecLosses: 0,
        totalFees: null as number | null,
        netPnl: null as number | null,
        hasFeeData: false,
        byInstrument: [] as Array<{ key: string; trades: number; wins: number; netPnl: number }>,
        byTimeframe: [] as Array<{ key: string; trades: number; wins: number; netPnl: number }>,
      };
    }

    const pnls = trades.map(getTradeNetPnlUsd);

    const winsArr = pnls.filter((p) => p > 0);
    const lossesArr = pnls.filter((p) => p < 0);
    const grossWin = winsArr.reduce((s, v) => s + v, 0);
    const grossLossAbs = Math.abs(lossesArr.reduce((s, v) => s + v, 0));
    const netPnl = pnls.reduce((s, v) => s + v, 0);

    const feesRecorded = trades.filter(
      (t) => typeof t.commission === 'number' || typeof t.totalGroupFeesUsd === 'number'
    );
    const totalFees =
      feesRecorded.length > 0
        ? feesRecorded.reduce((s, t) => s + Number(t.totalGroupFeesUsd ?? t.commission ?? 0), 0)
        : null;

    // Max drawdown on chronological closed-trade equity curve
    const chrono = [...trades].sort((a, b) => Number(a.closedAt) - Number(b.closedAt));
    let equity = 0;
    let peak = 0;
    let maxDd = 0;
    let curW = 0;
    let curL = 0;
    let maxW = 0;
    let maxL = 0;
    for (const t of chrono) {
      const p = getTradeNetPnlUsd(t);
      equity += p;
      if (equity > peak) peak = equity;
      const dd = peak - equity;
      if (dd > maxDd) maxDd = dd;
      if (p > 0) {
        curW += 1;
        curL = 0;
        if (curW > maxW) maxW = curW;
      } else if (p < 0) {
        curL += 1;
        curW = 0;
        if (curL > maxL) maxL = curL;
      }
    }

    const holdDurations = trades
      .map((t) => {
        const o = Number(t.openedAt || 0);
        const c = Number(t.closedAt || 0);
        return o > 0 && c > o ? (c - o) / 60_000 : null;
      })
      .filter((v): v is number => v !== null && Number.isFinite(v));

    const instMap = new Map<string, { key: string; trades: number; wins: number; netPnl: number }>();
    const tfMap = new Map<string, { key: string; trades: number; wins: number; netPnl: number }>();
    trades.forEach((t, idx) => {
      const p = pnls[idx];
      const sym = String(t.symbol || 'UNKNOWN').toUpperCase();
      const tf = inferTradeTimeframe(t);
      const curInst = instMap.get(sym) || { key: sym, trades: 0, wins: 0, netPnl: 0 };
      curInst.trades += 1;
      if (p > 0) curInst.wins += 1;
      curInst.netPnl += p;
      instMap.set(sym, curInst);

      const curTf = tfMap.get(tf) || { key: tf, trades: 0, wins: 0, netPnl: 0 };
      curTf.trades += 1;
      if (p > 0) curTf.wins += 1;
      curTf.netPnl += p;
      tfMap.set(tf, curTf);
    });

    return {
      total,
      wins: winsArr.length,
      losses: lossesArr.length,
      winRatePct: (winsArr.length / total) * 100,
      avgProfit: winsArr.length > 0 ? grossWin / winsArr.length : null,
      avgLoss: lossesArr.length > 0 ? -(grossLossAbs / lossesArr.length) : null,
      profitFactor: grossLossAbs > 0 ? grossWin / grossLossAbs : null,
      expectancy: netPnl / total,
      maxDrawdown: maxDd,
      avgHoldMins:
        holdDurations.length > 0
          ? holdDurations.reduce((s, v) => s + v, 0) / holdDurations.length
          : null,
      maxConsecWins: maxW,
      maxConsecLosses: maxL,
      totalFees,
      netPnl,
      hasFeeData: feesRecorded.length > 0,
      byInstrument: Array.from(instMap.values()).sort((a, b) => b.trades - a.trades).slice(0, 6),
      byTimeframe: Array.from(tfMap.values()).sort((a, b) => b.trades - a.trades),
    };
  }, [filteredPerfTrades]);

  // ── 5. AI Performance Feedback (Reviewable Suggestions Only) ──
  const feedbackSuggestions = useMemo(() => {
    const items: Array<{ severity: 'INFO' | 'CAUTION' | 'POSITIVE'; title: string; detail: string }> = [];
    if (perfMetrics.total < 10) {
      items.push({
        severity: 'INFO',
        title: 'Insufficient Closed-Trade Sample Size',
        detail: `${perfMetrics.total} closed ${tradingMode} trade(s) recorded under this filter. Collect at least 15–20 closed trades before drawing statistical conclusions.`,
      });
    } else {
      if (perfMetrics.profitFactor !== null && perfMetrics.profitFactor < 1.0) {
        items.push({
          severity: 'CAUTION',
          title: 'Negative Profit Factor Observed',
          detail: `Profit factor is ${perfMetrics.profitFactor.toFixed(2)} across ${perfMetrics.total} trades. Review whether entries occurred outside each strategy's intended regime (e.g. $25 PA SNIPER without confirmed sweep & BOS/CHoCH).`,
        });
      } else if (perfMetrics.profitFactor !== null && perfMetrics.profitFactor >= 1.5) {
        items.push({
          severity: 'POSITIVE',
          title: 'Favorable Risk-Adjusted Expectancy',
          detail: `Profit factor is ${perfMetrics.profitFactor.toFixed(2)} with expectancy ${fmtOptUsd(perfMetrics.expectancy)} per closed trade.`,
        });
      }
      if (perfMetrics.maxConsecLosses >= 3) {
        items.push({
          severity: 'CAUTION',
          title: 'Elevated Loss Streak Detected',
          detail: `Max consecutive losses reached ${perfMetrics.maxConsecLosses}. Verify cooldown compliance and post-SL re-entry discipline in the Trade Audit Timeline.`,
        });
      }
      if (perfMetrics.avgProfit !== null && perfMetrics.avgLoss !== null) {
        const rrRealized = Math.abs(perfMetrics.avgLoss) > 0 ? perfMetrics.avgProfit / Math.abs(perfMetrics.avgLoss) : null;
        if (rrRealized !== null && rrRealized < 1.0 && (perfMetrics.winRatePct ?? 0) < 55) {
          items.push({
            severity: 'CAUTION',
            title: 'Realized Win/Loss Ratio Below 1.0R',
            detail: `Avg win (${fmtOptUsd(perfMetrics.avgProfit)}) is smaller than avg loss (${fmtOptUsd(perfMetrics.avgLoss)}). Review Profit Ladder trailing behavior without altering fixed SL rules.`,
          });
        }
      }
    }
    if (regimeEvaluation.regime === 'Sideways Market') {
      items.push({
        severity: 'INFO',
        title: 'Range-Regime Advisory',
        detail: 'Current telemetry leans sideways. $25 PA SNIPER evaluates pure price-action sweeps, BOS/CHoCH, and FVG structure independently of ADX, whereas trend breakouts may experience whipsaw.',
      });
    }
    return items;
  }, [perfMetrics, regimeEvaluation.regime, tradingMode]);

  // ── 6. AI Post-Trade Review (Zero Lookahead Bias) ──
  const reviewTrade = useMemo(() => {
    if (scopedClosedTrades.length === 0) return null;
    if (selectedTradeId) {
      const found = scopedClosedTrades.find((t) => t.id === selectedTradeId);
      if (found) return found;
    }
    return scopedClosedTrades[0];
  }, [scopedClosedTrades, selectedTradeId]);

  const reviewJournalEvents = useMemo(() => {
    if (!reviewTrade) return [];
    const openT = Number(reviewTrade.openedAt || 0);
    const closeT = Number(reviewTrade.closedAt || 0);
    if (!(openT > 0) || !(closeT > 0)) return [];
    return scopedJournal.filter((j) => {
      if (String(j.symbol || '').toUpperCase() !== String(reviewTrade.symbol || '').toUpperCase()) return false;
      const jt = Date.parse(j.timestampUtc);
      if (!Number.isFinite(jt)) return false;
      return jt >= openT - 120_000 && jt <= closeT + 120_000;
    });
  }, [reviewTrade, scopedJournal]);

  const reviewInitialSl = useMemo(() => {
    const slEv = reviewJournalEvents.find(
      (e) =>
        (e.eventType.includes('ENTRY') || e.eventType.includes('STOP_SYNC') || e.eventType.includes('INITIAL')) &&
        typeof e.activeStopLoss === 'number' &&
        e.activeStopLoss > 0
    );
    return slEv?.activeStopLoss ?? null;
  }, [reviewJournalEvents]);

  const reviewTrailedSl = useMemo(() => {
    const trailEvs = reviewJournalEvents.filter(
      (e) =>
        (e.eventType.includes('TRAIL') || e.eventType.includes('LADDER') || e.eventType.includes('EXIT')) &&
        typeof e.activeStopLoss === 'number' &&
        e.activeStopLoss > 0
    );
    return trailEvs.length > 0 ? trailEvs[trailEvs.length - 1].activeStopLoss ?? null : null;
  }, [reviewJournalEvents]);

  return (
    <div className="space-y-4">
      {/* Authority Header Banner */}
      <div className="rounded-lg bg-[#141E30] border border-[#23324B] px-4 py-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Brain className="w-4 h-4 text-[#38BDF8]" />
          <div>
            <h4 className="text-sm font-semibold text-slate-100">
              AI Decision Intelligence &amp; Strategy Performance ({tradingMode})
            </h4>
            <p className="text-[11px] text-slate-400">
              Observational diagnostics, regime context, explainability &amp; post-trade reviews — zero lookahead, zero auto-mutation.
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2 text-[11px] font-mono">
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#0E1626] border border-[#23324B] text-[#38BDF8]">
            <Lock className="w-3 h-3" />
            AUTHORITY: {adaptiveMode}
          </span>
          <span className="px-2 py-0.5 rounded bg-[#0E1626] border border-[#23324B] text-slate-300">
            ASSIST + ADAPTIVE
          </span>
        </div>
      </div>

      {/* 1. AI Decision Explainability + 2. Adaptive Market Regime */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <div className="lg:col-span-2 rounded-lg bg-[#141E30] border border-[#23324B] p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#23324B] pb-2.5">
            <div>
              <h5 className="text-xs font-semibold text-slate-100 uppercase tracking-wide">
                AI Decision Explainability — {explainability.instrument}
              </h5>
              <div className="text-[11px] text-slate-400 mt-0.5">{explainability.strategy}</div>
            </div>
            <span
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded border text-[11px] font-mono font-semibold ${verdictBadgeClass(
                explainability.decision
              )}`}
            >
              {verdictIcon(explainability.decision)}
              {explainability.decision}
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
            <div className="rounded bg-[#0E1626] border border-[#23324B] p-2.5">
              <div className="text-[10px] text-slate-400 uppercase">Timeframe &amp; Structure</div>
              <div className="text-slate-100 font-medium mt-0.5">{explainability.marketStructure}</div>
              <div className="text-[11px] text-slate-400 mt-0.5 truncate" title={explainability.timeframe}>
                {explainability.timeframe}
              </div>
            </div>
            <div className="rounded bg-[#0E1626] border border-[#23324B] p-2.5">
              <div className="text-[10px] text-slate-400 uppercase">Indicator &amp; Momentum Conditions</div>
              <div className="text-slate-200 font-mono text-[11px] mt-0.5">{explainability.indicatorConditions}</div>
              <div className="text-[11px] text-slate-400 mt-0.5">{explainability.momentum}</div>
            </div>
            <div className="rounded bg-[#0E1626] border border-[#23324B] p-2.5">
              <div className="text-[10px] text-slate-400 uppercase">Trend &amp; Liquidity / FVG Context</div>
              <div className="text-slate-200 text-[11px] mt-0.5">{explainability.trend}</div>
              <div className="text-[11px] text-slate-400 mt-0.5">{explainability.liquidityContext}</div>
            </div>
            <div className="rounded bg-[#0E1626] border border-[#23324B] p-2.5">
              <div className="text-[10px] text-slate-400 uppercase">Risk Validation</div>
              <div className="text-slate-200 text-[11px] mt-0.5">{explainability.riskValidation}</div>
              {typeof markPrice === 'number' && markPrice > 0 && (
                <div className="text-[10px] font-mono text-slate-400 mt-0.5">
                  Ref Mark: ${markPrice.toLocaleString()}
                </div>
              )}
            </div>
          </div>

          <div className="rounded bg-[#0E1626] border border-[#23324B] p-2.5 text-xs">
            <div className="text-[10px] text-slate-400 uppercase mb-1">AI Assessment</div>
            <p className="text-slate-200 leading-relaxed">{explainability.aiAssessment}</p>
            <div className="mt-2 text-[10px] text-amber-300/90 flex items-center gap-1.5">
              <AlertTriangle className="w-3 h-3 shrink-0" />
              <span>
                Uncertainty notice: Quality scores ({explainability.rankScore !== null ? `${explainability.rankScore}/100` : 'N/A'}) reflect rule alignment only and are NOT calibrated probabilities of profit.
              </span>
            </div>
          </div>

          <button
            type="button"
            onClick={() => setExplainExpanded((v) => !v)}
            className="inline-flex items-center gap-1 text-[11px] text-[#38BDF8] hover:text-sky-300 transition-colors"
          >
            {explainExpanded ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
            {explainExpanded ? 'Hide detailed explanation & warnings' : 'Show detailed explanation & warnings'}
          </button>

          {explainExpanded && (
            <div className="rounded bg-[#0E1626] border border-[#23324B] p-3 space-y-2 text-[11px] text-slate-300">
              <div>
                <span className="text-slate-400">Entry Trigger Spec: </span>
                <span>{activeProfile.entryTriggerSpec}</span>
              </div>
              <div>
                <span className="text-slate-400">Hard SL &amp; Trail Basis: </span>
                <span className="font-mono">
                  {activeProfile.slAtrMultiplier}x ATR (floor {(activeProfile.slFloorPct * 100).toFixed(2)}%) · Trail: {activeProfile.trailBasis}
                </span>
              </div>
              <div>
                <span className="text-slate-400">Target Semantics: </span>
                <span className="font-mono">{activeProfile.tierLabel} (preserved per-trade target, never altered by AI)</span>
              </div>
              {explainability.riskWarnings.length > 0 && (
                <div className="pt-1 border-t border-[#23324B] text-amber-300 space-y-0.5">
                  {explainability.riskWarnings.map((w, i) => (
                    <div key={i}>• {w}</div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        {/* 2. Adaptive Market Regime Detection */}
        <div className="rounded-lg bg-[#141E30] border border-[#23324B] p-4 flex flex-col justify-between gap-3">
          <div className="space-y-2.5">
            <div className="flex items-center justify-between gap-2 border-b border-[#23324B] pb-2">
              <div className="flex items-center gap-1.5">
                <Compass className="w-4 h-4 text-[#38BDF8]" />
                <h5 className="text-xs font-semibold text-slate-100 uppercase tracking-wide">
                  Detected Regime
                </h5>
              </div>
              <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-[#0E1626] border border-[#23324B] text-slate-400">
                READ-ONLY
              </span>
            </div>
            <div className="text-base font-semibold text-slate-100">{regimeEvaluation.regime}</div>
            <ul className="space-y-1 text-[11px] text-slate-300 font-mono">
              {regimeEvaluation.evidence.map((line, i) => (
                <li key={i} className="flex items-start gap-1.5">
                  <span className="text-[#38BDF8]">·</span>
                  <span>{line}</span>
                </li>
              ))}
            </ul>
          </div>
          <p className="text-[10px] text-slate-400 border-t border-[#23324B] pt-2">
            {regimeEvaluation.caution}
          </p>
        </div>
      </div>

      {/* 3. Strategy-Specific Intelligence Cards (4 Canonical Strategies) */}
      <div className="rounded-lg bg-[#141E30] border border-[#23324B] p-4 space-y-3">
        <div className="flex items-center gap-2 border-b border-[#23324B] pb-2">
          <Layers className="w-4 h-4 text-[#38BDF8]" />
          <h5 className="text-xs font-semibold text-slate-100 uppercase tracking-wide">
            Strategy-Specific Intelligence (Canonical Rules Preserved)
          </h5>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3">
          {CANONICAL_STRATEGIES.map((sid) => {
            const prof = STRATEGY_CONTEXT_PROFILES[sid];
            const notes = STRATEGY_SPECIFIC_SPEC_NOTES[sid];
            const rankInfo = rankedStrategies?.find((r) => normalizeStrategyContextId(r.strategyId) === sid);
            const isActive = sid === normalizedActiveStrategy;
            return (
              <div
                key={sid}
                className={`rounded-lg bg-[#0E1626] border p-3 space-y-2 ${
                  isActive ? 'border-[#38BDF8]/60' : 'border-[#23324B]'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="text-xs font-semibold text-slate-100">{prof.tierLabel} · {prof.id === 'SMC_FVG_SWEEP' ? 'SMC FVG' : prof.id === 'EMA_9_21_MOMENTUM_5M' ? 'Micro' : prof.id === 'PA_SNIPER_25' ? 'PA Sniper' : prof.id === 'CAMARILLA_SNAPBACK_25' ? 'S/R Pivot' : 'Swing'}</div>
                    <div className="text-[10px] text-slate-400 font-mono">{prof.requiredGateCount}-Gate · {prof.adxRule.label}</div>
                  </div>
                  {rankInfo && (
                    <span
                      className={`text-[10px] font-mono px-1.5 py-0.5 rounded border ${
                        rankInfo.deterministicPassed
                          ? 'border-[#10B981]/40 text-[#10B981]'
                          : 'border-[#F87171]/40 text-[#F87171]'
                      }`}
                    >
                      {rankInfo.deterministicPassed ? 'PASS' : 'WAIT'}
                    </span>
                  )}
                </div>
                <p className="text-[11px] text-slate-300 leading-snug">{notes.coreRules}</p>
                <div className="text-[10px] text-slate-400 pt-1 border-t border-[#23324B]">
                  <span className="text-slate-300">Fit: </span>{notes.idealRegime}
                </div>
                <div className="text-[10px] text-amber-300/80">{notes.watchPoints}</div>
              </div>
            );
          })}
        </div>
      </div>

      {/* 4. Strategy Performance Intelligence (Closed Trades Only, Mode Isolated) */}
      <div className="rounded-lg bg-[#141E30] border border-[#23324B] p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#23324B] pb-2">
          <div className="flex items-center gap-2">
            <BarChart3 className="w-4 h-4 text-[#10B981]" />
            <div>
              <h5 className="text-xs font-semibold text-slate-100 uppercase tracking-wide">
                Strategy Performance Intelligence ({tradingMode} Closed Trades Only)
              </h5>
              <p className="text-[10px] text-slate-400">
                Excludes open positions · Displays N/A instead of 0 when data is unavailable ·{' '}
                {perfMetrics.hasFeeData ? 'Net after recorded fees' : 'Fee data unavailable in trade records'}
              </p>
            </div>
          </div>
          <select
            aria-label="Filter performance by strategy"
            value={perfFilter}
            onChange={(e) => setPerfFilter(e.target.value as any)}
            className="bg-[#0E1626] border border-[#23324B] rounded px-2.5 py-1 text-xs text-slate-200"
          >
            <option value="ALL">All Strategies</option>
            <option value="EMA_9_21_MOMENTUM_5M">$15 Micro (5m EMA)</option>
            <option value="PA_SNIPER_25">$25 PA SNIPER (Pure PA)</option>
            <option value="CAMARILLA_SNAPBACK_25">$25 Trend &amp; S/R Pivot</option>
            <option value="UNIFIED_MTF_PULLBACK">$50 Swing (15m MTF)</option>
            <option value="SMC_FVG_SWEEP">SMC FVG Sweep</option>
          </select>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5 text-xs font-mono">
          <div className="p-2.5 rounded bg-[#0E1626] border border-[#23324B]">
            <div className="text-[10px] text-slate-400 font-sans">Closed / W / L</div>
            <div className="text-sm text-slate-100 mt-0.5">
              {perfMetrics.total} / {perfMetrics.wins} / {perfMetrics.losses}
            </div>
          </div>
          <div className="p-2.5 rounded bg-[#0E1626] border border-[#23324B]">
            <div className="text-[10px] text-slate-400 font-sans">Win Rate</div>
            <div className="text-sm text-slate-100 mt-0.5">{fmtOptNum(perfMetrics.winRatePct, '%', 1)}</div>
          </div>
          <div className="p-2.5 rounded bg-[#0E1626] border border-[#23324B]">
            <div className="text-[10px] text-slate-400 font-sans">Net P&amp;L / Expectancy</div>
            <div
              className={`text-sm mt-0.5 ${
                perfMetrics.netPnl === null
                  ? 'text-slate-400'
                  : perfMetrics.netPnl >= 0
                  ? 'text-[#10B981]'
                  : 'text-[#F87171]'
              }`}
            >
              {fmtOptUsd(perfMetrics.netPnl)}
            </div>
            <div className="text-[10px] text-slate-400">Exp: {fmtOptUsd(perfMetrics.expectancy)}</div>
          </div>
          <div className="p-2.5 rounded bg-[#0E1626] border border-[#23324B]">
            <div className="text-[10px] text-slate-400 font-sans">Profit Factor</div>
            <div className="text-sm text-slate-100 mt-0.5">{fmtOptNum(perfMetrics.profitFactor, '', 2)}</div>
            <div className="text-[10px] text-slate-400">
              Avg W/L: {fmtOptUsd(perfMetrics.avgProfit)} / {fmtOptUsd(perfMetrics.avgLoss)}
            </div>
          </div>
          <div className="p-2.5 rounded bg-[#0E1626] border border-[#23324B]">
            <div className="text-[10px] text-slate-400 font-sans">Max Drawdown</div>
            <div className="text-sm text-[#F87171] mt-0.5">
              {perfMetrics.maxDrawdown === null ? 'N/A' : `-$${perfMetrics.maxDrawdown.toFixed(2)}`}
            </div>
            <div className="text-[10px] text-slate-400">Fees: {perfMetrics.totalFees === null ? 'N/A' : `$${perfMetrics.totalFees.toFixed(2)}`}</div>
          </div>
          <div className="p-2.5 rounded bg-[#0E1626] border border-[#23324B]">
            <div className="text-[10px] text-slate-400 font-sans">Hold / Streaks</div>
            <div className="text-sm text-slate-100 mt-0.5">{fmtOptNum(perfMetrics.avgHoldMins, 'm', 0)}</div>
            <div className="text-[10px] text-slate-400">
              W:{perfMetrics.maxConsecWins} / L:{perfMetrics.maxConsecLosses}
            </div>
          </div>
        </div>

        {(perfMetrics.byInstrument.length > 0 || perfMetrics.byTimeframe.length > 0) && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-1">
            <div className="rounded bg-[#0E1626] border border-[#23324B] p-3">
              <div className="text-[10px] text-slate-400 uppercase mb-2">Breakdown by Instrument</div>
              <div className="space-y-1 text-[11px] font-mono">
                {perfMetrics.byInstrument.map((row) => (
                  <div key={row.key} className="flex items-center justify-between gap-2">
                    <span className="text-slate-200">{row.key}</span>
                    <span className="text-slate-400">{row.trades}T · {((row.wins / row.trades) * 100).toFixed(0)}%</span>
                    <span className={row.netPnl >= 0 ? 'text-[#10B981]' : 'text-[#F87171]'}>
                      {fmtOptUsd(row.netPnl)}
                    </span>
                  </div>
                ))}
              </div>
            </div>
            <div className="rounded bg-[#0E1626] border border-[#23324B] p-3">
              <div className="text-[10px] text-slate-400 uppercase mb-2">Breakdown by Timeframe Context</div>
              <div className="space-y-1 text-[11px] font-mono">
                {perfMetrics.byTimeframe.map((row) => (
                  <div key={row.key} className="flex items-center justify-between gap-2">
                    <span className="text-slate-200">{row.key}</span>
                    <span className="text-slate-400">{row.trades}T · {((row.wins / row.trades) * 100).toFixed(0)}%</span>
                    <span className={row.netPnl >= 0 ? 'text-[#10B981]' : 'text-[#F87171]'}>
                      {fmtOptUsd(row.netPnl)}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* 5. AI Performance Feedback & 6. AI Post-Trade Review */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="rounded-lg bg-[#141E30] border border-[#23324B] p-4 space-y-2.5">
          <div className="flex items-center justify-between border-b border-[#23324B] pb-2">
            <div className="flex items-center gap-1.5">
              <Lightbulb className="w-4 h-4 text-[#F59E0B]" />
              <h5 className="text-xs font-semibold text-slate-100 uppercase tracking-wide">
                AI Performance Feedback (Review Only)
              </h5>
            </div>
            <span className="text-[10px] font-mono text-slate-400">NO AUTO-APPLY</span>
          </div>
          <div className="space-y-2">
            {feedbackSuggestions.map((s, idx) => (
              <div key={idx} className="rounded bg-[#0E1626] border border-[#23324B] p-2.5 text-xs">
                <div
                  className={`font-semibold ${
                    s.severity === 'CAUTION'
                      ? 'text-[#F59E0B]'
                      : s.severity === 'POSITIVE'
                      ? 'text-[#10B981]'
                      : 'text-[#38BDF8]'
                  }`}
                >
                  {s.title}
                </div>
                <p className="text-[11px] text-slate-300 mt-0.5 leading-relaxed">{s.detail}</p>
              </div>
            ))}
          </div>
        </div>

        <div className="rounded-lg bg-[#141E30] border border-[#23324B] p-4 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#23324B] pb-2">
            <div className="flex items-center gap-1.5">
              <BookOpenCheck className="w-4 h-4 text-[#38BDF8]" />
              <h5 className="text-xs font-semibold text-slate-100 uppercase tracking-wide">
                AI Trade Review (No Lookahead)
              </h5>
            </div>
            {scopedClosedTrades.length > 0 && (
              <select
                aria-label="Select closed trade for AI review"
                value={reviewTrade?.id || ''}
                onChange={(e) => setSelectedTradeId(e.target.value)}
                className="bg-[#0E1626] border border-[#23324B] rounded px-2 py-1 text-[11px] text-slate-200 max-w-[200px]"
              >
                {scopedClosedTrades.slice(0, 30).map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.symbol} {t.side} · {fmtOptUsd(getTradeNetPnlUsd(t))}
                  </option>
                ))}
              </select>
            )}
          </div>

          {reviewTrade ? (
            <div className="space-y-2 text-[11px]">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 font-mono">
                <div className="p-2 rounded bg-[#0E1626] border border-[#23324B]">
                  <div className="text-[10px] text-slate-400 font-sans">Entry / Exit</div>
                  <div className="text-slate-200 mt-0.5">
                    {fmtPrice(reviewTrade.entryPrice)} → {fmtPrice(reviewTrade.exitPrice)}
                  </div>
                </div>
                <div className="p-2 rounded bg-[#0E1626] border border-[#23324B]">
                  <div className="text-[10px] text-slate-400 font-sans">Initial SL (Fixed)</div>
                  <div className="text-slate-200 mt-0.5">{reviewInitialSl !== null ? fmtPrice(reviewInitialSl) : 'Not logged'}</div>
                </div>
                <div className="p-2 rounded bg-[#0E1626] border border-[#23324B]">
                  <div className="text-[10px] text-slate-400 font-sans">Trailed SL</div>
                  <div className="text-[#38BDF8] mt-0.5">{reviewTrailedSl !== null ? fmtPrice(reviewTrailedSl) : 'N/A'}</div>
                </div>
                <div className="p-2 rounded bg-[#0E1626] border border-[#23324B]">
                  <div className="text-[10px] text-slate-400 font-sans">Net Result</div>
                  <div className={getTradeNetPnlUsd(reviewTrade) >= 0 ? 'text-[#10B981] mt-0.5' : 'text-[#F87171] mt-0.5'}>
                    {fmtOptUsd(getTradeNetPnlUsd(reviewTrade))}
                  </div>
                </div>
              </div>
              <div className="rounded bg-[#0E1626] border border-[#23324B] p-2.5 space-y-1 text-slate-300">
                <div>
                  <span className="text-slate-400">Strategy / Timeframe: </span>
                  <span>{reviewTrade.strategyMode || reviewTrade.strategyDisplayLabel || 'Unclassified'} ({inferTradeTimeframe(reviewTrade)})</span>
                </div>
                <div>
                  <span className="text-slate-400">Recorded Exit Reason: </span>
                  <span>{reviewTrade.reason || 'N/A'}</span>
                </div>
                <div>
                  <span className="text-slate-400">Journal Events Captured: </span>
                  <span className="font-mono">{reviewJournalEvents.length}</span>
                  {reviewJournalEvents.length === 0 && (
                    <span className="text-slate-400"> (no matching runtime journal entries for this trade window)</span>
                  )}
                </div>
                {reviewTrade.lessonLearned && (
                  <div className="pt-1 border-t border-[#23324B] text-emerald-300">
                    Recorded Lesson: {reviewTrade.lessonLearned}
                  </div>
                )}
              </div>
            </div>
          ) : (
            <p className="text-xs text-slate-400 py-4 text-center">
              No closed {tradingMode} trades available yet for post-trade review.
            </p>
          )}
        </div>
      </div>
    </div>
  );
};

import React, { useMemo, useState } from 'react';
import { ClosedTrade, TradingMode } from '../types';
import { useTradingIntelligence, DispatchedAiSignal } from '../context/TradingIntelligenceContext';
import { isOpeningFillRecord, getPnlColorClass } from '../utils/formatters';
import { isSyntheticOrZeroFillTrade } from '../utils/dailyPnlBucketing';
import {
  Grid3X3,
  Award,
  TrendingUp,
  TrendingDown,
  Target,
  X,
  ArrowUpRight,
} from 'lucide-react';

export type ConvictionTierId = 'A+' | 'A' | 'B+' | 'B' | 'C' | 'UNSCORED';

export interface ConvictionTierSpec {
  id: ConvictionTierId;
  label: string;
  rangeLabel: string;
  minPct: number;
  maxPct: number;
  accentText: string;
}

export const CONVICTION_TIERS: ConvictionTierSpec[] = [
  { id: 'A+', label: 'Grade A+', rangeLabel: '88% – 100%', minPct: 88, maxPct: 100, accentText: 'text-[#F59E0B]' },
  { id: 'A', label: 'Grade A', rangeLabel: '78% – 87%', minPct: 78, maxPct: 87, accentText: 'text-[#10B981]' },
  { id: 'B+', label: 'Grade B+', rangeLabel: '68% – 77%', minPct: 68, maxPct: 77, accentText: 'text-[#38BDF8]' },
  { id: 'B', label: 'Grade B', rangeLabel: '55% – 67%', minPct: 55, maxPct: 67, accentText: 'text-[#38BDF8]' },
  { id: 'C', label: 'Grade C', rangeLabel: '< 55%', minPct: 0, maxPct: 54, accentText: 'text-[#94A3B8]' },
];

export type PnlOutcomeBucketId = 'DEEP_LOSS' | 'SMALL_LOSS' | 'BREAKEVEN' | 'SMALL_WIN' | 'STRONG_WIN';

interface PnlOutcomeBucketSpec {
  id: PnlOutcomeBucketId;
  label: string;
  shortRange: string;
  polarity: 'LOSS' | 'FLAT' | 'WIN';
}

const PNL_OUTCOME_BUCKETS: PnlOutcomeBucketSpec[] = [
  { id: 'DEEP_LOSS', label: 'Deep Loss', shortRange: '≤ -2.0%', polarity: 'LOSS' },
  { id: 'SMALL_LOSS', label: 'Small Loss', shortRange: '-2.0% to -0.15%', polarity: 'LOSS' },
  { id: 'BREAKEVEN', label: 'Breakeven', shortRange: '±0.15%', polarity: 'FLAT' },
  { id: 'SMALL_WIN', label: 'Small Win', shortRange: '+0.15% to +2.0%', polarity: 'WIN' },
  { id: 'STRONG_WIN', label: 'Strong Win', shortRange: '≥ +2.0%', polarity: 'WIN' },
];

interface ScoredRealizedTrade {
  trade: ClosedTrade;
  timestampMs: number;
  netPnlUsd: number;
  pnlPct: number;
  side: 'LONG' | 'SHORT';
  tierId: ConvictionTierId;
  convictionPct: number | null;
  matchSource: 'EXPLICIT_TEXT' | 'SIGNAL_MATCH' | 'UNSCORED';
  bucketId: PnlOutcomeBucketId;
  outcome: 'WIN' | 'LOSS' | 'BREAKEVEN';
}

interface HeatmapCellStats {
  count: number;
  wins: number;
  losses: number;
  netPnlUsd: number;
  avgPnlUsd: number;
  winRatePct: number | null;
  shareOfRowPct: number;
  trades: ScoredRealizedTrade[];
}

interface TierRowStats {
  spec: ConvictionTierSpec;
  totalTrades: number;
  wins: number;
  losses: number;
  breakevens: number;
  winRatePct: number | null;
  netPnlUsd: number;
  grossProfitUsd: number;
  grossLossUsd: number;
  profitFactor: number | null;
  expectancyUsd: number | null;
  avgConvictionPct: number | null;
  cellsByBucket: Record<PnlOutcomeBucketId, HeatmapCellStats>;
  longStats: HeatmapCellStats;
  shortStats: HeatmapCellStats;
  allStats: HeatmapCellStats;
}

interface ThresholdSummary {
  id: string;
  label: string;
  minPct: number;
  trades: number;
  wins: number;
  losses: number;
  winRatePct: number | null;
  netPnlUsd: number;
  expectancyUsd: number | null;
  profitFactor: number | null;
}

export interface ConvictionPnlHeatmapProps {
  history: ClosedTrade[];
  currencyPrefix: string;
  exchangeRate?: number;
  tradingMode?: TradingMode;
  onNavigateToDesk?: () => void;
  className?: string;
}

function resolveTierFromPct(pct: number): Exclude<ConvictionTierId, 'UNSCORED'> {
  if (pct >= 88) return 'A+';
  if (pct >= 78) return 'A';
  if (pct >= 68) return 'B+';
  if (pct >= 55) return 'B';
  return 'C';
}

function representativePctForGrade(grade: Exclude<ConvictionTierId, 'UNSCORED'>): number {
  if (grade === 'A+') return 92;
  if (grade === 'A') return 82;
  if (grade === 'B+') return 72;
  if (grade === 'B') return 61;
  return 45;
}

function normalizeExplicitGrade(raw: string): Exclude<ConvictionTierId, 'UNSCORED'> | null {
  const cleaned = raw.trim().toUpperCase();
  if (cleaned === 'A+' || cleaned.startsWith('A+')) return 'A+';
  if (cleaned === 'A') return 'A';
  if (cleaned === 'B+' || cleaned.startsWith('B+')) return 'B+';
  if (cleaned === 'B') return 'B';
  if (cleaned === 'C') return 'C';
  return null;
}

function resolveTradeTimestampMs(trade: ClosedTrade): number {
  if (typeof trade.closedAt === 'number' && Number.isFinite(trade.closedAt) && trade.closedAt > 0) {
    return trade.closedAt;
  }
  if (typeof trade.openedAt === 'number' && Number.isFinite(trade.openedAt) && trade.openedAt > 0) {
    return trade.openedAt;
  }
  if (typeof trade.created_at === 'string') {
    const parsed = Date.parse(trade.created_at);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return 0;
}

function inferConvictionForTrade(
  trade: ClosedTrade,
  signals: DispatchedAiSignal[]
): { tierId: ConvictionTierId; convictionPct: number | null; matchSource: ScoredRealizedTrade['matchSource'] } {
  const combinedText = `${trade.reason || ''} ${trade.notes || ''} ${(trade.tags || []).join(' ')}`;

  // 1. Explicit AI Matrix ratio (e.g. "158/180")
  const ratioMatch = combinedText.match(/(\d{2,3})\s*\/\s*180/);
  if (ratioMatch && ratioMatch[1]) {
    const score = Number(ratioMatch[1]);
    if (Number.isFinite(score) && score >= 0 && score <= 180) {
      const pct = Math.min(100, Math.max(0, Math.round((score / 180) * 100)));
      return { tierId: resolveTierFromPct(pct), convictionPct: pct, matchSource: 'EXPLICIT_TEXT' };
    }
  }

  // 2. Explicit conviction percentage (e.g. "86% conviction" or "conv 84%")
  const pctMatch = combinedText.match(/(?:conviction|conf(?:idence)?|matrix|score)[^0-9]{0,12}(\d{2,3})%/i) ||
    combinedText.match(/(\d{2,3})%\s*(?:conviction|conf(?:idence)?|matrix)/i);
  if (pctMatch && pctMatch[1]) {
    const pct = Number(pctMatch[1]);
    if (Number.isFinite(pct) && pct >= 1 && pct <= 100) {
      return { tierId: resolveTierFromPct(pct), convictionPct: pct, matchSource: 'EXPLICIT_TEXT' };
    }
  }

  // 3. Explicit Grade tag (e.g. "Grade A+", "Grade B")
  const gradeMatch = combinedText.match(/GRADE\s*(A\+|A|B\+|B|C)\b/i);
  if (gradeMatch && gradeMatch[1]) {
    const normalized = normalizeExplicitGrade(gradeMatch[1]);
    if (normalized) {
      return {
        tierId: normalized,
        convictionPct: representativePctForGrade(normalized),
        matchSource: 'EXPLICIT_TEXT',
      };
    }
  }

  // 4. Match nearest dispatched AI signal for same base symbol within ±45m of trade open/close
  const anchorTs =
    (typeof trade.openedAt === 'number' && trade.openedAt > 0
      ? trade.openedAt
      : resolveTradeTimestampMs(trade)) || 0;
  if (anchorTs > 0 && signals.length > 0) {
    const tradeBase = String(trade.symbol || '')
      .toUpperCase()
      .replace(/USDT$|USD$/i, '');
    let bestSig: DispatchedAiSignal | null = null;
    let bestDiff = 45 * 60 * 1000;
    for (const sig of signals) {
      const sigBase = String(sig.symbol || '')
        .toUpperCase()
        .replace(/USDT$|USD$/i, '');
      if (sigBase !== tradeBase) continue;
      const diff = Math.abs(anchorTs - sig.timestamp);
      if (diff <= bestDiff) {
        bestDiff = diff;
        bestSig = sig;
      }
    }
    if (bestSig) {
      const pct = Math.min(100, Math.max(0, Math.round(Number(bestSig.confidencePct) || 0)));
      const normalized = normalizeExplicitGrade(bestSig.grade || '') || resolveTierFromPct(pct);
      return {
        tierId: normalized,
        convictionPct: pct > 0 ? pct : representativePctForGrade(normalized),
        matchSource: 'SIGNAL_MATCH',
      };
    }
  }

  return { tierId: 'UNSCORED', convictionPct: null, matchSource: 'UNSCORED' };
}

function resolveOutcomeBucket(pnlPct: number, netPnlUsd: number): {
  bucketId: PnlOutcomeBucketId;
  outcome: 'WIN' | 'LOSS' | 'BREAKEVEN';
} {
  const isFlat = Math.abs(netPnlUsd) < 0.005 || Math.abs(pnlPct) < 0.15;
  if (isFlat) {
    return { bucketId: 'BREAKEVEN', outcome: 'BREAKEVEN' };
  }
  if (netPnlUsd > 0) {
    return {
      bucketId: pnlPct >= 2.0 ? 'STRONG_WIN' : 'SMALL_WIN',
      outcome: 'WIN',
    };
  }
  return {
    bucketId: pnlPct <= -2.0 ? 'DEEP_LOSS' : 'SMALL_LOSS',
    outcome: 'LOSS',
  };
}

function buildCellStats(trades: ScoredRealizedTrade[], rowTotal: number): HeatmapCellStats {
  const count = trades.length;
  let wins = 0;
  let losses = 0;
  let netPnlUsd = 0;
  for (const t of trades) {
    netPnlUsd += t.netPnlUsd;
    if (t.outcome === 'WIN') wins += 1;
    else if (t.outcome === 'LOSS') losses += 1;
  }
  const resolved = wins + losses;
  return {
    count,
    wins,
    losses,
    netPnlUsd,
    avgPnlUsd: count > 0 ? netPnlUsd / count : 0,
    winRatePct: resolved > 0 ? (wins / resolved) * 100 : null,
    shareOfRowPct: rowTotal > 0 ? (count / rowTotal) * 100 : 0,
    trades,
  };
}

function formatMoneyValue(
  usdValue: number,
  currencyPrefix: string,
  exchangeRate: number,
  signed = true
): string {
  const isInr = currencyPrefix === '₹';
  const converted = isInr ? usdValue * (exchangeRate > 1 ? exchangeRate : 85.04) : usdValue;
  const safe = Number.isFinite(converted) ? converted : 0;
  const isZero = Math.abs(safe) < 0.005;
  const sign = isZero || !signed ? '' : safe > 0 ? '+' : '-';
  const formatted = Math.abs(safe).toLocaleString(isInr ? 'en-IN' : 'en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return `${sign}${currencyPrefix}${formatted}`;
}

function formatProfitFactor(pf: number | null): string {
  if (pf === null || !Number.isFinite(pf)) return '—';
  if (pf === Infinity) return '∞';
  return pf.toFixed(2);
}

/**
 * Compute Tailwind-compatible inline cell background/border intensity strictly from real cell metrics.
 */
function getBucketCellTone(
  polarity: PnlOutcomeBucketSpec['polarity'],
  sharePct: number,
  count: number
): string {
  if (count === 0) {
    return 'bg-[#060B14] border-[#23324B] text-[#64748B]';
  }
  if (polarity === 'WIN') {
    if (sharePct >= 45) return 'bg-[#0E1626] border-[#23324B] text-[#10B981]';
    if (sharePct >= 25) return 'bg-[#0E1626] border-[#23324B] text-[#10B981]';
    return 'bg-[#0E1626] border-[#23324B] text-[#10B981]';
  }
  if (polarity === 'LOSS') {
    if (sharePct >= 45) return 'bg-[#0E1626] border-[#23324B] text-[#F87171]';
    if (sharePct >= 25) return 'bg-[#0E1626] border-[#23324B] text-[#F87171]';
    return 'bg-[#0E1626] border-[#23324B] text-[#F87171]';
  }
  return 'bg-[#1B283E] border-[#23324B] text-[#E2E8F0]';
}

function getWinRateCellTone(winRatePct: number | null, netPnlUsd: number, count: number): string {
  if (count === 0 || winRatePct === null) {
    return 'bg-[#060B14] border-[#23324B] text-[#64748B]';
  }
  if (winRatePct >= 65 && netPnlUsd >= 0) {
    return 'bg-[#0E1626] border-[#23324B] text-[#10B981]';
  }
  if (winRatePct >= 52 && netPnlUsd >= 0) {
    return 'bg-[#0E1626] border-[#23324B] text-[#10B981]';
  }
  if (winRatePct >= 45) {
    return 'bg-[#0E1626] border-[#23324B] text-[#F59E0B]';
  }
  return 'bg-[#0E1626] border-[#23324B] text-[#F87171]';
}

export const ConvictionPnlHeatmap: React.FC<ConvictionPnlHeatmapProps> = React.memo(
  ({
    history,
    currencyPrefix,
    exchangeRate = 1,
    tradingMode = 'PAPER',
    onNavigateToDesk,
    className = '',
  }) => {
    const { dispatchedHistory } = useTradingIntelligence();
    const [matrixView, setMatrixView] = useState<'PNL_BUCKETS' | 'SIDE_SPLIT'>('PNL_BUCKETS');
    const [sideFilter, setSideFilter] = useState<'ALL' | 'LONG' | 'SHORT'>('ALL');
    const [includeUnscored, setIncludeUnscored] = useState<boolean>(false);
    const [selectedCell, setSelectedCell] = useState<{
      title: string;
      subtitle: string;
      trades: ScoredRealizedTrade[];
    } | null>(null);

    // 1. Filter to true realized closing trades & score against conviction tiers
    const allScoredTrades = useMemo<ScoredRealizedTrade[]>(() => {
      const results: ScoredRealizedTrade[] = [];
      for (const trade of history) {
        if (!trade) continue;
        if (isOpeningFillRecord(trade) || isSyntheticOrZeroFillTrade(trade)) continue;

        const rawPnl = Number(trade.realisedPnl ?? 0);
        const fee = Math.abs(Number(trade.commission ?? 0));
        const netPnlUsd = trade.source === 'DELTA_FILL' && fee > 0 ? rawPnl - fee : rawPnl;
        const entry = Number(trade.entryPrice || 0);
        const exit = Number(trade.exitPrice || 0);
        const side: 'LONG' | 'SHORT' = String(trade.side || 'LONG').toUpperCase() === 'SHORT' ? 'SHORT' : 'LONG';

        let pnlPct = Number(trade.pnlPercent);
        if (!Number.isFinite(pnlPct) || (pnlPct === 0 && Math.abs(netPnlUsd) > 0.005 && entry > 0 && exit > 0)) {
          pnlPct = side === 'LONG' ? ((exit - entry) / entry) * 100 : ((entry - exit) / entry) * 100;
        }
        if (!Number.isFinite(pnlPct)) pnlPct = 0;

        const inferred = inferConvictionForTrade(trade, dispatchedHistory);
        const { bucketId, outcome } = resolveOutcomeBucket(pnlPct, netPnlUsd);

        results.push({
          trade,
          timestampMs: resolveTradeTimestampMs(trade),
          netPnlUsd,
          pnlPct,
          side,
          tierId: inferred.tierId,
          convictionPct: inferred.convictionPct,
          matchSource: inferred.matchSource,
          bucketId,
          outcome,
        });
      }
      return results.sort((a, b) => b.timestampMs - a.timestampMs);
    }, [history, dispatchedHistory]);

    const filteredTrades = useMemo(() => {
      return allScoredTrades.filter((t) => {
        if (sideFilter !== 'ALL' && t.side !== sideFilter) return false;
        if (!includeUnscored && t.tierId === 'UNSCORED') return false;
        return true;
      });
    }, [allScoredTrades, sideFilter, includeUnscored]);

    const unscoredCount = useMemo(
      () =>
        allScoredTrades.filter(
          (t) => t.tierId === 'UNSCORED' && (sideFilter === 'ALL' || t.side === sideFilter)
        ).length,
      [allScoredTrades, sideFilter]
    );

    const scoredCount = useMemo(
      () =>
        allScoredTrades.filter(
          (t) => t.tierId !== 'UNSCORED' && (sideFilter === 'ALL' || t.side === sideFilter)
        ).length,
      [allScoredTrades, sideFilter]
    );

    // 2. Aggregate rows per Conviction Tier
    const tierRows = useMemo<TierRowStats[]>(() => {
      const activeTiers: ConvictionTierSpec[] = includeUnscored && unscoredCount > 0
        ? [
            ...CONVICTION_TIERS,
            {
              id: 'UNSCORED',
              label: 'Manual / Unscored',
              rangeLabel: 'No grade tag',
              minPct: -1,
              maxPct: -1,
              accentText: 'text-[#94A3B8]',
            },
          ]
        : CONVICTION_TIERS;

      return activeTiers.map((spec) => {
        const tierTrades = filteredTrades.filter((t) => t.tierId === spec.id);
        const totalTrades = tierTrades.length;
        let wins = 0;
        let losses = 0;
        let breakevens = 0;
        let netPnlUsd = 0;
        let grossProfitUsd = 0;
        let grossLossUsd = 0;
        let convSum = 0;
        let convCount = 0;

        for (const t of tierTrades) {
          netPnlUsd += t.netPnlUsd;
          if (t.netPnlUsd > 0) grossProfitUsd += t.netPnlUsd;
          else if (t.netPnlUsd < 0) grossLossUsd += Math.abs(t.netPnlUsd);

          if (t.outcome === 'WIN') wins += 1;
          else if (t.outcome === 'LOSS') losses += 1;
          else breakevens += 1;

          if (typeof t.convictionPct === 'number') {
            convSum += t.convictionPct;
            convCount += 1;
          }
        }

        const resolved = wins + losses;
        const winRatePct = resolved > 0 ? (wins / resolved) * 100 : null;
        const profitFactor =
          grossLossUsd > 0 ? grossProfitUsd / grossLossUsd : grossProfitUsd > 0 ? Infinity : null;

        const cellsByBucket = {} as Record<PnlOutcomeBucketId, HeatmapCellStats>;
        for (const bucket of PNL_OUTCOME_BUCKETS) {
          const matching = tierTrades.filter((t) => t.bucketId === bucket.id);
          cellsByBucket[bucket.id] = buildCellStats(matching, totalTrades);
        }

        return {
          spec,
          totalTrades,
          wins,
          losses,
          breakevens,
          winRatePct,
          netPnlUsd,
          grossProfitUsd,
          grossLossUsd,
          profitFactor,
          expectancyUsd: totalTrades > 0 ? netPnlUsd / totalTrades : null,
          avgConvictionPct: convCount > 0 ? Math.round(convSum / convCount) : null,
          cellsByBucket,
          longStats: buildCellStats(
            tierTrades.filter((t) => t.side === 'LONG'),
            totalTrades
          ),
          shortStats: buildCellStats(
            tierTrades.filter((t) => t.side === 'SHORT'),
            totalTrades
          ),
          allStats: buildCellStats(tierTrades, totalTrades),
        };
      });
    }, [filteredTrades, includeUnscored, unscoredCount]);

    // 3. Cumulative Conviction Threshold Analysis (>=88%, >=78%, >=68%, >=55%)
    const thresholdSummaries = useMemo<ThresholdSummary[]>(() => {
      const scoredOnly = allScoredTrades.filter(
        (t) => t.tierId !== 'UNSCORED' && (sideFilter === 'ALL' || t.side === sideFilter)
      );
      const cutoffs = [
        { id: 'T88', label: '≥ 88% (A+)', minPct: 88 },
        { id: 'T78', label: '≥ 78% (A & A+)', minPct: 78 },
        { id: 'T68', label: '≥ 68% (B+ & up)', minPct: 68 },
        { id: 'T55', label: '≥ 55% (B & up)', minPct: 55 },
      ];

      return cutoffs.map((c) => {
        const subset = scoredOnly.filter((t) => (t.convictionPct ?? 0) >= c.minPct);
        let wins = 0;
        let losses = 0;
        let netPnlUsd = 0;
        let grossProfit = 0;
        let grossLoss = 0;
        for (const t of subset) {
          netPnlUsd += t.netPnlUsd;
          if (t.netPnlUsd > 0) grossProfit += t.netPnlUsd;
          else if (t.netPnlUsd < 0) grossLoss += Math.abs(t.netPnlUsd);
          if (t.outcome === 'WIN') wins += 1;
          else if (t.outcome === 'LOSS') losses += 1;
        }
        const resolved = wins + losses;
        return {
          id: c.id,
          label: c.label,
          minPct: c.minPct,
          trades: subset.length,
          wins,
          losses,
          winRatePct: resolved > 0 ? (wins / resolved) * 100 : null,
          netPnlUsd,
          expectancyUsd: subset.length > 0 ? netPnlUsd / subset.length : null,
          profitFactor: grossLoss > 0 ? grossProfit / grossLoss : grossProfit > 0 ? Infinity : null,
        };
      });
    }, [allScoredTrades, sideFilter]);

    // 4. Identify optimal conviction threshold (highest win rate among populated thresholds, tie-broken by net PnL)
    const optimalThreshold = useMemo<ThresholdSummary | null>(() => {
      const populated = thresholdSummaries.filter((t) => t.trades > 0 && t.winRatePct !== null);
      if (populated.length === 0) return null;
      return [...populated].sort((a, b) => {
        const wrDiff = (b.winRatePct ?? 0) - (a.winRatePct ?? 0);
        if (Math.abs(wrDiff) >= 0.5) return wrDiff;
        return b.netPnlUsd - a.netPnlUsd;
      })[0];
    }, [thresholdSummaries]);

    const bestIndividualTier = useMemo<TierRowStats | null>(() => {
      const populated = tierRows.filter(
        (r) => r.spec.id !== 'UNSCORED' && r.totalTrades > 0 && r.winRatePct !== null
      );
      if (populated.length === 0) return null;
      return [...populated].sort((a, b) => {
        const wrDiff = (b.winRatePct ?? 0) - (a.winRatePct ?? 0);
        if (Math.abs(wrDiff) >= 0.5) return wrDiff;
        return b.netPnlUsd - a.netPnlUsd;
      })[0];
    }, [tierRows]);

    const hasAnyVisibleTrades = filteredTrades.length > 0;

    return (
      <section
        aria-label="Signal Grade Conviction vs Realized PnL Heatmap"
        className={`rounded-lg bg-[#141E30] border border-[#23324B] p-4 sm:p-5 space-y-4 ${className}`}
      >
        {/* Header Bar */}
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3 pb-3 border-b border-[#23324B]">
          <div className="space-y-1 min-w-0">
            <div className="flex items-center gap-2">
              <Grid3X3 className="w-4 h-4 text-[#38BDF8] shrink-0" aria-hidden="true" />
              <h3 className="text-sm sm:text-base font-semibold text-[#E2E8F0] tracking-tight">
                Signal Grade Conviction vs. Realized PnL Heatmap
              </h3>
            </div>
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-[#94A3B8]">
              <span>Maps AI Matrix conviction bands to closed trade outcomes</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums text-[#E2E8F0]">
                {scoredCount} grade-matched {scoredCount === 1 ? 'trade' : 'trades'}
              </span>
              {unscoredCount > 0 && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums text-[#94A3B8]">
                    {unscoredCount} manual/unscored
                  </span>
                </>
              )}
              <span aria-hidden="true">·</span>
              <span>{tradingMode === 'LIVE' ? 'Live Ledger' : 'Paper Ledger'}</span>
            </div>
          </div>

          {/* Interactive Filter & Matrix View Controls */}
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {/* Matrix Dimension Toggle */}
            <div
              role="group"
              aria-label="Heatmap matrix layout"
              className="inline-flex items-center gap-1 p-1 rounded-md bg-[#060B14] border border-[#23324B] text-[11px]"
            >
              <button
                type="button"
                onClick={() => {
                  setMatrixView('PNL_BUCKETS');
                  setSelectedCell(null);
                }}
                className={`px-2.5 py-1 rounded font-medium transition-colors cursor-pointer whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#38BDF8]/60 ${
                  matrixView === 'PNL_BUCKETS'
                    ? 'bg-[#1B283E] text-[#38BDF8] border border-[#23324B]'
                    : 'text-[#94A3B8] hover:text-[#E2E8F0]'
                }`}
              >
                PnL Buckets
              </button>
              <button
                type="button"
                onClick={() => {
                  setMatrixView('SIDE_SPLIT');
                  setSelectedCell(null);
                }}
                className={`px-2.5 py-1 rounded font-medium transition-colors cursor-pointer whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#38BDF8]/60 ${
                  matrixView === 'SIDE_SPLIT'
                    ? 'bg-[#1B283E] text-[#38BDF8] border border-[#23324B]'
                    : 'text-[#94A3B8] hover:text-[#E2E8F0]'
                }`}
              >
                Side Split
              </button>
            </div>

            {/* Side Filter */}
            <div
              role="group"
              aria-label="Filter trades by direction"
              className="inline-flex items-center gap-1 p-1 rounded-md bg-[#060B14] border border-[#23324B] text-[11px]"
            >
              {(['ALL', 'LONG', 'SHORT'] as const).map((side) => (
                <button
                  key={side}
                  type="button"
                  onClick={() => {
                    setSideFilter(side);
                    setSelectedCell(null);
                  }}
                  className={`px-2.5 py-1 rounded font-medium transition-colors cursor-pointer whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#38BDF8]/60 ${
                    sideFilter === side
                      ? 'bg-[#1B283E] text-[#38BDF8] border border-[#23324B]'
                      : 'text-[#94A3B8] hover:text-[#E2E8F0]'
                  }`}
                >
                  {side === 'ALL' ? 'All Sides' : side === 'LONG' ? 'Long' : 'Short'}
                </button>
              ))}
            </div>

            {/* Include Manual / Unscored Toggle when relevant */}
            {unscoredCount > 0 && (
              <button
                type="button"
                onClick={() => {
                  setIncludeUnscored((prev) => !prev);
                  setSelectedCell(null);
                }}
                className={`px-2.5 py-1.5 rounded-md border text-[11px] font-medium transition-colors cursor-pointer whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#38BDF8]/60 ${
                  includeUnscored
                    ? 'bg-[#1B283E] border-[#38BDF8]/50 text-[#E2E8F0]'
                    : 'bg-[#060B14] border-[#23324B] text-[#94A3B8] hover:text-[#E2E8F0]'
                }`}
              >
                {includeUnscored ? 'Hiding Manual: Off' : `+ Include Manual (${unscoredCount})`}
              </button>
            )}
          </div>
        </div>

        {/* Optimal Conviction Threshold Summary Strip */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 pb-3 border-b border-[#23324B]">
          <div className="space-y-0.5">
            <div className="text-[11px] text-[#94A3B8]">Optimal Conviction Cutoff</div>
            <div className="text-base font-semibold font-mono tabular-nums text-[#F59E0B] flex items-center gap-1.5">
              <Award className="w-4 h-4 text-[#F59E0B] shrink-0" aria-hidden="true" />
              <span>{optimalThreshold ? optimalThreshold.label : 'Awaiting scored fills'}</span>
            </div>
            <div className="text-[11px] text-[#64748B] font-mono tabular-nums">
              {optimalThreshold
                ? `${optimalThreshold.trades} closed ${optimalThreshold.trades === 1 ? 'trade' : 'trades'} above cutoff`
                : 'Close AI-tagged trades to calibrate'}
            </div>
          </div>

          <div className="space-y-0.5">
            <div className="text-[11px] text-[#94A3B8]">Peak Threshold Win Rate</div>
            <div
              className={`text-base font-semibold font-mono tabular-nums ${
                optimalThreshold && (optimalThreshold.winRatePct ?? 0) >= 55
                  ? 'text-[#10B981]'
                  : optimalThreshold
                  ? 'text-[#F59E0B]'
                  : 'text-[#64748B]'
              }`}
            >
              {optimalThreshold && optimalThreshold.winRatePct !== null
                ? `${optimalThreshold.winRatePct.toFixed(1)}%`
                : '—'}
            </div>
            <div className="text-[11px] text-[#64748B] font-mono tabular-nums">
              {optimalThreshold
                ? `${optimalThreshold.wins}W / ${optimalThreshold.losses}L · PF ${formatProfitFactor(optimalThreshold.profitFactor)}`
                : 'No resolved outcomes yet'}
            </div>
          </div>

          <div className="space-y-0.5">
            <div className="text-[11px] text-[#94A3B8]">Cutoff Net Realized PnL</div>
            <div
              className={`text-base font-semibold font-mono tabular-nums ${
                optimalThreshold ? getPnlColorClass(optimalThreshold.netPnlUsd) : 'text-[#64748B]'
              }`}
            >
              {optimalThreshold
                ? formatMoneyValue(optimalThreshold.netPnlUsd, currencyPrefix, exchangeRate)
                : '—'}
            </div>
            <div className="text-[11px] text-[#64748B] font-mono tabular-nums">
              {optimalThreshold && optimalThreshold.expectancyUsd !== null
                ? `Avg ${formatMoneyValue(optimalThreshold.expectancyUsd, currencyPrefix, exchangeRate)} / trade`
                : 'Expectancy tracks per closed trade'}
            </div>
          </div>

          <div className="space-y-0.5">
            <div className="text-[11px] text-[#94A3B8]">Top Individual Grade Band</div>
            <div className="text-base font-semibold font-mono tabular-nums text-[#E2E8F0]">
              {bestIndividualTier
                ? `${bestIndividualTier.spec.label} (${bestIndividualTier.winRatePct?.toFixed(0)}%)`
                : '—'}
            </div>
            <div className="text-[11px] text-[#64748B] font-mono tabular-nums">
              {bestIndividualTier
                ? `${bestIndividualTier.spec.rangeLabel} · ${formatMoneyValue(
                    bestIndividualTier.netPnlUsd,
                    currencyPrefix,
                    exchangeRate
                  )}`
                : 'Highest single-tier win rate'}
            </div>
          </div>
        </div>

        {/* Main 2D Heatmap Matrix */}
        <div className="overflow-x-auto max-w-full min-w-0">
          {matrixView === 'PNL_BUCKETS' ? (
            <div className="min-w-[720px]">
              {/* Column Headers */}
              <div className="grid grid-cols-[152px_repeat(5,minmax(92px,1fr))_108px_112px] gap-1.5 items-end pb-2 text-[11px]">
                <div className="font-medium text-[#94A3B8] pl-1">Conviction Tier</div>
                {PNL_OUTCOME_BUCKETS.map((bucket) => (
                  <div key={bucket.id} className="text-center">
                    <div
                      className={`font-semibold ${
                        bucket.polarity === 'WIN'
                          ? 'text-[#10B981]'
                          : bucket.polarity === 'LOSS'
                          ? 'text-[#F87171]'
                          : 'text-[#E2E8F0]'
                      }`}
                    >
                      {bucket.label}
                    </div>
                    <div className="text-[10px] font-mono tabular-nums text-[#64748B]">
                      {bucket.shortRange}
                    </div>
                  </div>
                ))}
                <div className="text-right font-medium text-[#94A3B8] pr-1">Win Rate</div>
                <div className="text-right font-medium text-[#94A3B8] pr-1">Realized PnL</div>
              </div>

              {/* Rows */}
              <div className="space-y-1.5">
                {tierRows.map((row) => {
                  const isBestTier =
                    bestIndividualTier && bestIndividualTier.spec.id === row.spec.id;
                  return (
                    <div
                      key={row.spec.id}
                      className="grid grid-cols-[152px_repeat(5,minmax(92px,1fr))_108px_112px] gap-1.5 items-stretch"
                    >
                      {/* Y-Axis Tier Label */}
                      <button
                        type="button"
                        onClick={() => {
                          if (row.totalTrades === 0) return;
                          setSelectedCell({
                            title: `${row.spec.label} (${row.spec.rangeLabel})`,
                            subtitle: `${row.totalTrades} trades · ${row.wins}W/${row.losses}L · Net ${formatMoneyValue(
                              row.netPnlUsd,
                              currencyPrefix,
                              exchangeRate
                            )}`,
                            trades: row.allStats.trades,
                          });
                        }}
                        disabled={row.totalTrades === 0}
                        className={`flex flex-col justify-center text-left px-2.5 py-2 rounded-md border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#38BDF8]/60 ${
                          isBestTier
                            ? 'bg-[#0E1626] border-[#23324B]'
                            : 'bg-[#0E1626] border-[#23324B]'
                        } ${row.totalTrades > 0 ? 'hover:border-[#38BDF8]/50 cursor-pointer' : 'cursor-default opacity-75'}`}
                      >
                        <div className="flex items-center justify-between gap-1">
                          <span className={`text-xs font-semibold ${row.spec.accentText}`}>
                            {row.spec.label}
                          </span>
                          <span className="text-[10px] font-mono tabular-nums text-[#64748B]">
                            n={row.totalTrades}
                          </span>
                        </div>
                        <div className="text-[10px] font-mono tabular-nums text-[#94A3B8] mt-0.5">
                          {row.spec.rangeLabel}
                        </div>
                      </button>

                      {/* 5 Outcome Bucket Heatmap Cells */}
                      {PNL_OUTCOME_BUCKETS.map((bucket) => {
                        const cell = row.cellsByBucket[bucket.id];
                        const toneClass = getBucketCellTone(
                          bucket.polarity,
                          cell.shareOfRowPct,
                          cell.count
                        );
                        return (
                          <button
                            key={bucket.id}
                            type="button"
                            disabled={cell.count === 0}
                            onClick={() => {
                              if (cell.count === 0) return;
                              setSelectedCell({
                                title: `${row.spec.label} · ${bucket.label}`,
                                subtitle: `${cell.count} ${cell.count === 1 ? 'trade' : 'trades'} (${cell.shareOfRowPct.toFixed(
                                  0
                                )}% of tier) · ${formatMoneyValue(
                                  cell.netPnlUsd,
                                  currencyPrefix,
                                  exchangeRate
                                )}`,
                                trades: cell.trades,
                              });
                            }}
                            title={
                              cell.count > 0
                                ? `${row.spec.label} · ${bucket.label}: ${cell.count} trades (${cell.shareOfRowPct.toFixed(
                                    1
                                  )}%), Net ${formatMoneyValue(cell.netPnlUsd, currencyPrefix, exchangeRate)}`
                                : `${row.spec.label} · ${bucket.label}: No trades`
                            }
                            className={`flex flex-col items-center justify-center px-2 py-2 rounded-md border font-mono tabular-nums transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#38BDF8]/60 ${toneClass} ${
                              cell.count > 0 ? 'hover:border-[#38BDF8]/60 cursor-pointer' : 'cursor-default'
                            }`}
                          >
                            {cell.count > 0 ? (
                              <>
                                <span className="text-xs font-bold leading-tight">
                                  {formatMoneyValue(cell.netPnlUsd, currencyPrefix, exchangeRate)}
                                </span>
                                <span className="text-[10px] opacity-80 mt-0.5">
                                  {cell.count} ({cell.shareOfRowPct.toFixed(0)}%)
                                </span>
                              </>
                            ) : (
                              <span className="text-xs text-[#64748B]">—</span>
                            )}
                          </button>
                        );
                      })}

                      {/* Row Summary: Win Rate + Mini Bar */}
                      <div className="flex flex-col justify-center px-2.5 py-2 rounded-md bg-[#0E1626] border border-[#23324B] font-mono tabular-nums">
                        <div className="flex items-baseline justify-between gap-1">
                          <span
                            className={`text-xs font-bold ${
                              row.winRatePct === null
                                ? 'text-[#64748B]'
                                : row.winRatePct >= 60
                                ? 'text-[#10B981]'
                                : row.winRatePct >= 45
                                ? 'text-[#F59E0B]'
                                : 'text-[#F87171]'
                            }`}
                          >
                            {row.winRatePct !== null ? `${row.winRatePct.toFixed(1)}%` : '—'}
                          </span>
                          <span className="text-[10px] text-[#64748B]">
                            {row.totalTrades > 0 ? `${row.wins}W/${row.losses}L` : ''}
                          </span>
                        </div>
                        <div className="mt-1.5 h-1.5 w-full rounded-full bg-[#060B14] overflow-hidden">
                          <div
                            className={`h-full rounded-full ${
                              row.winRatePct === null
                                ? 'bg-[#23324B]'
                                : row.winRatePct >= 60
                                ? 'bg-[#10B981]'
                                : row.winRatePct >= 45
                                ? 'bg-[#F59E0B]'
                                : 'bg-[#F87171]'
                            }`}
                            style={{ width: `${row.winRatePct !== null ? Math.max(4, Math.min(100, row.winRatePct)) : 0}%` }}
                          />
                        </div>
                      </div>

                      {/* Row Summary: Net Realized PnL + PF */}
                      <div className="flex flex-col justify-center items-end px-2.5 py-2 rounded-md bg-[#0E1626] border border-[#23324B] font-mono tabular-nums">
                        <span
                          className={`text-xs font-bold whitespace-nowrap ${
                            row.totalTrades > 0 ? getPnlColorClass(row.netPnlUsd) : 'text-[#64748B]'
                          }`}
                        >
                          {row.totalTrades > 0
                            ? formatMoneyValue(row.netPnlUsd, currencyPrefix, exchangeRate)
                            : '—'}
                        </span>
                        <span className="text-[10px] text-[#64748B] mt-0.5 whitespace-nowrap">
                          {row.totalTrades > 0 ? `PF ${formatProfitFactor(row.profitFactor)}` : '0 fills'}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ) : (
            /* View 2: Direction Side Split Matrix (LONG vs SHORT vs COMBINED) */
            <div className="min-w-[640px]">
              <div className="grid grid-cols-[164px_repeat(3,minmax(145px,1fr))] gap-1.5 items-end pb-2 text-[11px]">
                <div className="font-medium text-[#94A3B8] pl-1">Conviction Tier</div>
                <div className="text-center font-semibold text-[#10B981] flex items-center justify-center gap-1">
                  <TrendingUp className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Long Setups</span>
                </div>
                <div className="text-center font-semibold text-[#F87171] flex items-center justify-center gap-1">
                  <TrendingDown className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Short Setups</span>
                </div>
                <div className="text-center font-semibold text-[#E2E8F0] flex items-center justify-center gap-1">
                  <Target className="w-3.5 h-3.5 text-[#38BDF8]" aria-hidden="true" />
                  <span>Combined All</span>
                </div>
              </div>

              <div className="space-y-1.5">
                {tierRows.map((row) => (
                  <div
                    key={row.spec.id}
                    className="grid grid-cols-[164px_repeat(3,minmax(145px,1fr))] gap-1.5 items-stretch"
                  >
                    <div className="flex flex-col justify-center px-2.5 py-2 rounded-md bg-[#0E1626] border border-[#23324B]">
                      <span className={`text-xs font-semibold ${row.spec.accentText}`}>
                        {row.spec.label}
                      </span>
                      <span className="text-[10px] font-mono tabular-nums text-[#94A3B8] mt-0.5">
                        {row.spec.rangeLabel}
                      </span>
                    </div>

                    {(
                      [
                        { label: 'LONG', stats: row.longStats },
                        { label: 'SHORT', stats: row.shortStats },
                        { label: 'ALL', stats: row.allStats },
                      ] as const
                    ).map(({ label, stats }) => {
                      const tone = getWinRateCellTone(
                        stats.winRatePct,
                        stats.netPnlUsd,
                        stats.count
                      );
                      return (
                        <button
                          key={label}
                          type="button"
                          disabled={stats.count === 0}
                          onClick={() => {
                            if (stats.count === 0) return;
                            setSelectedCell({
                              title: `${row.spec.label} · ${label === 'ALL' ? 'All Sides' : label}`,
                              subtitle: `${stats.count} trades (${stats.wins}W/${stats.losses}L) · Win Rate ${
                                stats.winRatePct !== null ? `${stats.winRatePct.toFixed(1)}%` : '—'
                              }`,
                              trades: stats.trades,
                            });
                          }}
                          className={`flex flex-col items-center justify-center px-3 py-2 rounded-md border font-mono tabular-nums transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#38BDF8]/60 ${tone} ${
                            stats.count > 0 ? 'hover:border-[#38BDF8]/60 cursor-pointer' : 'cursor-default'
                          }`}
                        >
                          {stats.count > 0 ? (
                            <>
                              <div className="flex items-baseline gap-2">
                                <span className="text-xs font-bold">
                                  {stats.winRatePct !== null ? `${stats.winRatePct.toFixed(1)}% WR` : '—'}
                                </span>
                                <span className="text-xs font-semibold">
                                  {formatMoneyValue(stats.netPnlUsd, currencyPrefix, exchangeRate)}
                                </span>
                              </div>
                              <div className="text-[10px] opacity-80 mt-0.5">
                                {stats.wins}W / {stats.losses}L · {stats.count} fills
                              </div>
                            </>
                          ) : (
                            <span className="text-xs text-[#64748B]">—</span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Cumulative Conviction Cutoff Comparison Strip */}
        <div className="pt-3 border-t border-[#23324B] space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="font-medium text-[#E2E8F0]">
              Cumulative Conviction Threshold Curve
            </span>
            <span className="text-[11px] text-[#64748B]">
              Compares win rate &amp; net PnL when filtering strictly above each conviction cutoff
            </span>
          </div>

          <div className="grid grid-cols-2 lg:grid-cols-4 gap-2 font-mono tabular-nums">
            {thresholdSummaries.map((item) => {
              const isOptimal = optimalThreshold?.id === item.id;
              return (
                <div
                  key={item.id}
                  className={`px-3 py-2 rounded-md border ${
                    isOptimal
                      ? 'bg-[#0E1626] border-[#23324B]'
                      : 'bg-[#060B14] border-[#23324B]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-1 text-[11px]">
                    <span className={isOptimal ? 'text-[#F59E0B] font-semibold' : 'text-[#E2E8F0] font-medium'}>
                      {item.label}
                    </span>
                    <span className="text-[10px] text-[#64748B]">n={item.trades}</span>
                  </div>
                  <div className="flex items-baseline justify-between gap-2 mt-1">
                    <span
                      className={`text-sm font-bold ${
                        item.winRatePct === null
                          ? 'text-[#64748B]'
                          : item.winRatePct >= 60
                          ? 'text-[#10B981]'
                          : item.winRatePct >= 45
                          ? 'text-[#F59E0B]'
                          : 'text-[#F87171]'
                      }`}
                    >
                      {item.winRatePct !== null ? `${item.winRatePct.toFixed(1)}%` : '—'}
                    </span>
                    <span
                      className={`text-xs font-semibold ${
                        item.trades > 0 ? getPnlColorClass(item.netPnlUsd) : 'text-[#64748B]'
                      }`}
                    >
                      {item.trades > 0
                        ? formatMoneyValue(item.netPnlUsd, currencyPrefix, exchangeRate)
                        : '—'}
                    </span>
                  </div>
                  <div className="text-[10px] text-[#64748B] mt-0.5">
                    {item.trades > 0
                      ? `${item.wins}W/${item.losses}L · PF ${formatProfitFactor(item.profitFactor)}`
                      : 'No closed trades yet'}
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Empty State Notice when no matching scored fills exist */}
        {!hasAnyVisibleTrades && (
          <div className="rounded-md bg-[#060B14] border border-[#23324B] px-4 py-3.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <div className="space-y-0.5">
              <div className="text-xs font-semibold text-[#E2E8F0]">
                {unscoredCount > 0 && !includeUnscored
                  ? `No grade-matched trades yet (${unscoredCount} manual fills available)`
                  : 'No closed trades recorded for this filter yet'}
              </div>
              <p className="text-xs text-[#94A3B8]">
                As AI Matrix and Sniper positions close, each fill is automatically bucketed by its
                signal conviction percentage so you can pinpoint your highest win-rate threshold.
              </p>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {unscoredCount > 0 && !includeUnscored && (
                <button
                  type="button"
                  onClick={() => setIncludeUnscored(true)}
                  className="px-3 py-1.5 rounded-md bg-[#1B283E] hover:bg-[#1B283E]/80 border border-[#23324B] text-xs font-medium text-[#E2E8F0] transition cursor-pointer whitespace-nowrap"
                >
                  Show Manual Fills ({unscoredCount})
                </button>
              )}
              {onNavigateToDesk && (
                <button
                  type="button"
                  onClick={onNavigateToDesk}
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-md bg-[#38BDF8] hover:bg-[#7DD3FC] border border-[#38BDF8] text-xs font-semibold text-[#082F49] transition cursor-pointer whitespace-nowrap"
                >
                  <span>Open Trading Desk</span>
                  <ArrowUpRight className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
              )}
            </div>
          </div>
        )}

        {/* Click-to-Inspect Cell Trade Drawer */}
        {selectedCell && (
          <div className="rounded-md bg-[#060B14] border border-[#38BDF8]/40 p-3 space-y-2.5">
            <div className="flex items-center justify-between gap-2 pb-2 border-b border-[#23324B]">
              <div className="min-w-0">
                <div className="text-xs font-semibold text-[#38BDF8] truncate">
                  {selectedCell.title}
                </div>
                <div className="text-[11px] font-mono tabular-nums text-[#94A3B8]">
                  {selectedCell.subtitle}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setSelectedCell(null)}
                aria-label="Close cell trade details"
                className="p-1 rounded-md text-[#94A3B8] hover:text-[#E2E8F0] hover:bg-[#1B283E] transition cursor-pointer"
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>

            <div className="overflow-x-auto max-h-52 overflow-y-auto">
              <table className="w-full text-left border-collapse text-xs font-mono tabular-nums">
                <thead>
                  <tr className="text-[10px] text-[#94A3B8] border-b border-[#23324B]">
                    <th className="py-1.5 pr-3 font-medium">Symbol</th>
                    <th className="py-1.5 px-2 font-medium">Side</th>
                    <th className="py-1.5 px-2 text-right font-medium">Conviction</th>
                    <th className="py-1.5 px-2 text-right font-medium">Entry → Exit</th>
                    <th className="py-1.5 px-2 text-right font-medium">Return %</th>
                    <th className="py-1.5 pl-2 text-right font-medium">Realized PnL</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#23324B]">
                  {selectedCell.trades.map((item) => (
                    <tr key={item.trade.fillId || item.trade.id}>
                      <td className="py-1.5 pr-3 font-semibold text-[#E2E8F0] whitespace-nowrap">
                        {item.trade.symbol}
                      </td>
                      <td
                        className={`py-1.5 px-2 font-semibold whitespace-nowrap ${
                          item.side === 'LONG' ? 'text-[#10B981]' : 'text-[#F87171]'
                        }`}
                      >
                        {item.side}
                      </td>
                      <td className="py-1.5 px-2 text-right text-[#E2E8F0] whitespace-nowrap">
                        {item.convictionPct !== null ? `${item.convictionPct}% (${item.tierId})` : 'Manual'}
                      </td>
                      <td className="py-1.5 px-2 text-right text-[#94A3B8] whitespace-nowrap">
                        {item.trade.entryPrice > 0 && item.trade.exitPrice > 0
                          ? `$${item.trade.entryPrice.toLocaleString()} → $${item.trade.exitPrice.toLocaleString()}`
                          : '—'}
                      </td>
                      <td
                        className={`py-1.5 px-2 text-right whitespace-nowrap ${
                          item.pnlPct >= 0 ? 'text-[#10B981]' : 'text-[#F87171]'
                        }`}
                      >
                        {item.pnlPct >= 0 ? '+' : ''}
                        {item.pnlPct.toFixed(2)}%
                      </td>
                      <td
                        className={`py-1.5 pl-2 text-right font-semibold whitespace-nowrap ${getPnlColorClass(
                          item.netPnlUsd
                        )}`}
                      >
                        {formatMoneyValue(item.netPnlUsd, currencyPrefix, exchangeRate)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* Compact Heatmap Color Scale Legend */}
        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#64748B] pt-1">
          <div className="flex items-center gap-3">
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-sm bg-[#1B283E] border border-[#23324B]" aria-hidden="true" />
              <span>Loss concentration</span>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-sm bg-[#1B283E] border border-[#23324B]" aria-hidden="true" />
              <span>Flat / Breakeven</span>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-sm bg-[#1B283E] border border-[#23324B]" aria-hidden="true" />
              <span>Profit concentration</span>
            </span>
          </div>
          <span>Click any populated cell or tier row to audit underlying fills</span>
        </div>
      </section>
    );
  }
);

ConvictionPnlHeatmap.displayName = 'ConvictionPnlHeatmap';

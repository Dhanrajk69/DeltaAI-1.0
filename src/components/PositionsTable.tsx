import React, { useState, useEffect, useMemo, useRef } from 'react';
import { Position, ClosedTrade, TradingMode } from '../types';
import {
  ArrowUpRight,
  ArrowDownRight,
  ShieldCheck,
  RefreshCw,
  TrendingUp,
  AlertTriangle,
  Flame,
  Zap,
  Play,
  Pause,
  ArrowUpDown,
  Sliders,
  ChevronDown,
  ChevronRight,
  Award,
  Filter,
  X
} from 'lucide-react';
import { getPnlColorClass, resolveTradeOutcomeStatusBadge } from '../utils/formatters';
import { filterTradesByMode } from '../utils/modeIsolation';
import {
  reconcileTradeHistoryWithPositions,
  normalizeSymbolForReconciliation,
} from '../utils/tradeHistoryReconciler';
import {
  groupMultiLegOptionsTrades,
  groupLiveOpenPositions,
  OPTIONS_USD_TO_INR_RATE,
  parseOptionContractSymbol,
} from '../utils/optionsStrategyGrouper';
import { OPTIONS_NO_SL_LABEL } from '../utils/optionsExpiryUtils';
import { computeStrategyTargetLadderLevels } from '../utils/profitLadder';
import { useGlobalTrading, getSideColorClasses } from '../context/GlobalTradingContext';
import { useControlState } from '../context/ControlStateContext';
import { PositionDurationCounter } from './PositionDurationCounter';
import { useSl70OptionRescueStatus } from '../hooks/useSl70OptionRescueStatus';
import {
  closeDeltaOptionsBasket,
  cancelLegacyDeltaOptionStopLosses,
  getStoredDeltaCredentials,
} from '../services/deltaExchangeService';

interface PositionsTableProps {
  positions: Position[];
  history: ClosedTrade[];
  onClosePosition: (positionId: string) => Promise<void>;
  onAutoHedge: (symbol: string) => Promise<void>;
  tradingMode: TradingMode;
  currencyPrefix: string;
  exchangeRate: number;
}

export type AutoSortRankingMode =
  | 'PROFIT_DESC'    // Most Profitable / Highest Realized or Unrealized PnL at the top
  | 'RISK_ASC'       // Highest Risk / Deepest Drawdown at the top for immediate oversight
  | 'MAGNITUDE_DESC' // Highest Dollar PnL Volatility / Impact
  | 'PERCENT_DESC'   // Highest ROI %
  | 'PERCENT_ASC';   // Worst Drawdown %

export const PositionsTable: React.FC<PositionsTableProps> = ({
  positions,
  history,
  onClosePosition,
  onAutoHedge,
  tradingMode,
  currencyPrefix,
  exchangeRate,
}) => {
  const { getConfirmedStopLossForSymbol, optionsProfitTargetPct } = useGlobalTrading();
  const { sniperStrategyMode } = useControlState();
  const { getActivePairForPosition: getActiveSl70RescuePair } = useSl70OptionRescueStatus(6000);
  const activeTableStrategyType =
    sniperStrategyMode === 'EMA_9_21_MOMENTUM_5M'
      ? 'PERP_MICRO_15'
      : sniperStrategyMode === 'PA_SNIPER_25'
      ? 'PERP_PA_SNIPER_25'
      : sniperStrategyMode === 'CAMARILLA_SNAPBACK_25'
      ? 'PERP_CAMARILLA_25'
      : sniperStrategyMode === 'SMC_FVG_SWEEP'
      ? 'PERP_SMC_FVG_SWEEP'
      : 'PERP_STANDARD_50';
  const [activeTab, setActiveTab] = useState<'POSITIONS' | 'HISTORY'>('POSITIONS');
  const [historySymbolFilter, setHistorySymbolFilter] = useState<string>('ALL');
  const [closingId, setClosingId] = useState<string | null>(null);
  const [hedgingSymbol, setHedgingSymbol] = useState<string | null>(null);
  const [expandedStrategyGroups, setExpandedStrategyGroups] = useState<Record<string, boolean>>({});

  const toggleStrategyGroup = (groupKey: string) => {
    setExpandedStrategyGroups((prev) => ({
      ...prev,
      [groupKey]: !prev[groupKey],
    }));
  };

  useEffect(() => {
    setHistorySymbolFilter('ALL');
  }, [tradingMode]);

  const reconciledHistory = useMemo(
    () => {
      const modeHistory = filterTradesByMode(history, tradingMode);
      const modePositions = Array.isArray(positions)
        ? positions.filter((p) => (tradingMode === 'PAPER' ? p.mode !== 'LIVE' : p.mode === 'LIVE'))
        : [];
      return filterTradesByMode(
        groupMultiLegOptionsTrades(
          reconcileTradeHistoryWithPositions(modeHistory, modePositions, {
            positionsAuthoritative: true,
          })
        ),
        tradingMode
      );
    },
    [history, positions, tradingMode]
  );

  const historySymbolOptions = useMemo(() => {
    const counts = new Map<string, number>();
    for (const row of reconciledHistory) {
      const norm = row.isStrategyGroupSummary
        ? `${row.underlyingSymbol || 'OPT'} OPTIONS`
        : normalizeSymbolForReconciliation(row.symbol);
      if (!norm) continue;
      counts.set(norm, (counts.get(norm) || 0) + 1);
    }
    return Array.from(counts.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([symbol, count]) => ({ symbol, count }));
  }, [reconciledHistory]);

  const filteredReconciledHistory = useMemo(() => {
    if (historySymbolFilter === 'ALL') return reconciledHistory;
    return reconciledHistory.filter((row) => {
      const key = row.isStrategyGroupSummary
        ? `${row.underlyingSymbol || 'OPT'} OPTIONS`
        : normalizeSymbolForReconciliation(row.symbol);
      return key === historySymbolFilter;
    });
  }, [reconciledHistory, historySymbolFilter]);

  // Auto-Sort State Configuration
  const [autoSortEnabled, setAutoSortEnabled] = useState<boolean>(true);
  const [rankingMode, setRankingMode] = useState<AutoSortRankingMode>('PROFIT_DESC');
  const [sortIntervalSec, setSortIntervalSec] = useState<number>(3);
  const [countdown, setCountdown] = useState<number>(3);
  const [isRankFlashing, setIsRankFlashing] = useState<boolean>(false);
  const [columnSortKey, setColumnSortKey] = useState<string | null>(null);
  const [columnSortDir, setColumnSortDir] = useState<'asc' | 'desc'>('desc');

  // Freeze order during active user interaction unless periodic tick applies
  const [rankedPositions, setRankedPositions] = useState<Position[]>(positions);

  // Sorting comparator implementation
  const sortComparator = useMemo(() => {
    return (a: Position, b: Position): number => {
      // If user clicked a specific column header
      if (columnSortKey) {
        if (columnSortKey === 'openedAt') {
          const nowMs = Date.now();
          const durA = a.openedAt && a.openedAt > 0 ? Math.max(0, nowMs - a.openedAt) : 0;
          const durB = b.openedAt && b.openedAt > 0 ? Math.max(0, nowMs - b.openedAt) : 0;
          return columnSortDir === 'asc' ? durA - durB : durB - durA;
        }
        let valA: any = (a as any)[columnSortKey];
        let valB: any = (b as any)[columnSortKey];
        if (typeof valA === 'string') {
          return columnSortDir === 'asc' ? valA.localeCompare(valB) : valB.localeCompare(valA);
        }
        return columnSortDir === 'asc' ? (valA || 0) - (valB || 0) : (valB || 0) - (valA || 0);
      }

      // Default ranking modes
      switch (rankingMode) {
        case 'PROFIT_DESC':
          // Most profitable first (highest positive PnL at top)
          return (b.unrealisedPnl || 0) - (a.unrealisedPnl || 0);
        case 'RISK_ASC':
          // Highest risk / largest loss first (deepest negative PnL at top)
          return (a.unrealisedPnl || 0) - (b.unrealisedPnl || 0);
        case 'MAGNITUDE_DESC':
          // Highest absolute exposure/PnL swing at top
          return Math.abs(b.unrealisedPnl || 0) - Math.abs(a.unrealisedPnl || 0);
        case 'PERCENT_DESC':
          return (b.unrealisedPnlPercent || 0) - (a.unrealisedPnlPercent || 0);
        case 'PERCENT_ASC':
          return (a.unrealisedPnlPercent || 0) - (b.unrealisedPnlPercent || 0);
        default:
          return (b.unrealisedPnl || 0) - (a.unrealisedPnl || 0);
      }
    };
  }, [rankingMode, columnSortKey, columnSortDir]);

  // Function to perform immediate re-rank
  const applySort = () => {
    const sorted = [...positions].sort(sortComparator);
    setRankedPositions(sorted);
    setIsRankFlashing(true);
    setTimeout(() => setIsRankFlashing(false), 600);
  };

  // Immediate sort when positions array size changes or ranking mode switches
  const prevPosLengthRef = useRef(positions.length);
  useEffect(() => {
    if (positions.length !== prevPosLengthRef.current) {
      prevPosLengthRef.current = positions.length;
      applySort();
    }
  }, [positions]);

  useEffect(() => {
    applySort();
    setCountdown(sortIntervalSec);
  }, [rankingMode, columnSortKey, columnSortDir]);

  // Periodic Auto-Sort Timer (ref-based countdown to avoid render-phase state updates)
  const applySortRef = useRef(applySort);
  applySortRef.current = applySort;
  const countdownRef = useRef(sortIntervalSec);
  useEffect(() => {
    countdownRef.current = sortIntervalSec;
  }, [sortIntervalSec]);

  useEffect(() => {
    if (!autoSortEnabled || positions.length <= 1) {
      return;
    }

    const timer = setInterval(() => {
      if (countdownRef.current <= 1) {
        countdownRef.current = sortIntervalSec;
        setCountdown(sortIntervalSec);
        applySortRef.current();
      } else {
        countdownRef.current -= 1;
        setCountdown(countdownRef.current);
      }
    }, 1000);

    return () => clearInterval(timer);
  }, [autoSortEnabled, positions.length, sortIntervalSec]);

  // Keep rankedPositions values (markPrice, notionalUsd, unrealisedPnl) live-updated on every tick while preserving current rank order
  useEffect(() => {
    setRankedPositions((prev) => {
      if (prev.length === 0 && positions.length === 0) return prev;
      if (prev.length !== positions.length) {
        return [...positions].sort(sortComparator);
      }
      const posMap = new Map(positions.map((p) => [p.id, p]));
      let changed = false;
      const next = prev.map((oldPos) => {
        const updated = posMap.get(oldPos.id) || oldPos;
        if (updated !== oldPos) changed = true;
        return updated;
      });
      return changed ? next : prev;
    });
  }, [positions, sortComparator]);

  // Calculate quick metrics for oversight banner
  const { topPerformer, highestRisk, totalUnrealized, totalNotionalUsd, totalMarginUsd } = useMemo(() => {
    if (positions.length === 0) {
      return {
        topPerformer: null,
        highestRisk: null,
        totalUnrealized: 0,
        totalNotionalUsd: 0,
        totalMarginUsd: 0,
      };
    }
    let top = positions[0];
    let risk = positions[0];
    let sum = 0;
    let notionalSum = 0;
    let marginSum = 0;
    positions.forEach((p) => {
      const upnl = p.unrealisedPnl || 0;
      const notional =
        Number.isFinite(p.notionalUsd) && (p.notionalUsd || 0) > 0
          ? (p.notionalUsd as number)
          : Math.abs((p.size || 0) * (p.markPrice || p.entryPrice || 0));
      sum += upnl;
      notionalSum += notional;
      marginSum += p.margin || 0;
      if (upnl > (top.unrealisedPnl || 0)) top = p;
      if (upnl < (risk.unrealisedPnl || 0)) risk = p;
    });
    return {
      topPerformer: top,
      highestRisk: risk,
      totalUnrealized: sum,
      totalNotionalUsd: +notionalSum.toFixed(2),
      totalMarginUsd: +marginSum.toFixed(2),
    };
  }, [positions]);

  // Handle column header clicks
  const handleColumnHeaderClick = (key: string) => {
    if (columnSortKey === key) {
      if (columnSortDir === 'desc') {
        setColumnSortDir('asc');
      } else {
        // Clear column sort and return to rankingMode
        setColumnSortKey(null);
        setColumnSortDir('desc');
      }
    } else {
      setColumnSortKey(key);
      setColumnSortDir('desc');
    }
  };

  const [closingGroupKey, setClosingGroupKey] = useState<string | null>(null);

  // Group open option positions under a shared strategyGroupId (or underlying + expiry when synced from exchange)
  // while keeping perpetual futures positions as individual rows.
  const openPositionDisplayItems = useMemo(() => {
    return groupLiveOpenPositions(rankedPositions);
  }, [rankedPositions]);

  const handleCloseEntireStrategy = async (groupKey: string, strategyName: string, legs: Position[]) => {
    setClosingGroupKey(groupKey);
    try {
      if (tradingMode === 'LIVE') {
        const storedCreds = getStoredDeltaCredentials();
        const res = await closeDeltaOptionsBasket(
          {
            strategyName,
            strategyGroupId: groupKey,
            reason: 'Manual Close Entire Strategy (Positions & Fills)',
            mode: 'LIVE',
            forceManual: true,
            legs: legs.map((l) => ({
              symbol: l.rawSymbol || l.symbol,
              action: l.side === 'LONG' ? 'BUY' : 'SELL',
              contracts: Math.max(1, Math.round(Number(l.contracts || 1))),
            })),
          },
          storedCreds
        );
        if (!res.ok) {
          // Fallback to simultaneous per-leg close via parent callback
          await Promise.allSettled(legs.map((l) => onClosePosition(l.id)));
        }
      } else {
        await Promise.allSettled(legs.map((l) => onClosePosition(l.id)));
      }
    } catch (err) {
      console.warn('Close Entire Strategy caught error:', err);
    } finally {
      setClosingGroupKey(null);
    }
  };

  const [cancellingSlGroupKey, setCancellingSlGroupKey] = useState<string | null>(null);
  const [optionSlCleanupNotice, setOptionSlCleanupNotice] = useState<string | null>(null);

  const handleCancelOptionSlForGroup = async (groupKey: string, legs: Position[]) => {
    if (cancellingSlGroupKey) return;
    setCancellingSlGroupKey(groupKey);
    setOptionSlCleanupNotice(null);
    try {
      const creds = getStoredDeltaCredentials();
      const res = await cancelLegacyDeltaOptionStopLosses(
        {
          mode: tradingMode === 'PAPER' ? 'PAPER' : 'LIVE',
          symbols: legs.map((l) => l.symbol).filter(Boolean),
        },
        creds
      );
      setOptionSlCleanupNotice(
        res.ok
          ? res.message ||
              (res.cancelledCount > 0
                ? `Cancelled ${res.cancelledCount} legacy option SL order(s) — SL: NONE enforced.`
                : '0 legacy option SL orders found — SL: NONE verified.')
          : res.error || 'Failed to cancel legacy option SL orders.'
      );
    } finally {
      setCancellingSlGroupKey(null);
    }
  };

  const handleClose = async (posId: string) => {
    setClosingId(posId);
    try {
      await onClosePosition(posId);
    } catch (err) {
      console.warn('Close position caught error:', err);
    } finally {
      setClosingId(null);
    }
  };

  const handleHedge = async (sym: string) => {
    setHedgingSymbol(sym);
    try {
      await onAutoHedge(sym);
    } catch (err) {
      console.warn('Auto hedge caught error:', err);
    } finally {
      setHedgingSymbol(null);
    }
  };

  return (
    <div className="w-full max-w-[1440px] mx-auto space-y-5 font-mono-numbers min-w-0">
      {/* Unboxed Editorial Page Header */}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4 font-sans">
        <div>
          <h1 className="text-2xl sm:text-[26px] font-semibold tracking-tight text-[#F8FAFC] leading-tight font-display">
            Positions &amp; Fills
          </h1>
          <p className="text-sm text-[#94A3B8] mt-1">
            Active perpetual and options positions with reconciled Delta Exchange execution history.
          </p>
        </div>

        <div className="segmented-track self-start lg:self-auto shrink-0">
          <button
            type="button"
            onClick={() => setActiveTab('POSITIONS')}
            className={`inline-flex items-center gap-1.5 ${
              activeTab === 'POSITIONS'
                ? 'segmented-tab-active'
                : 'segmented-tab'
            }`}
          >
            <span>Open Positions ({positions.length})</span>
            {positions.length > 0 && autoSortEnabled && (
              <span className={`w-1.5 h-1.5 rounded-full ${activeTab === 'POSITIONS' ? 'bg-[#082F49]' : 'bg-[#10B981]'}`} />
            )}
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('HISTORY')}
            className={
              activeTab === 'HISTORY'
                ? 'segmented-tab-active'
                : 'segmented-tab'
            }
          >
            Closed Trades History ({reconciledHistory.length})
          </button>
        </div>
      </div>

      {/* ROW 1: 3 Primary Summary Cards */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div className="panel-delta p-5 flex flex-col justify-between min-w-0">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-[#94A3B8]">
              Net Unrealized PnL
            </span>
            <span className={`badge-delta ${tradingMode === 'LIVE' ? 'badge-delta-live' : 'badge-delta-paper'}`}>
              {tradingMode}
            </span>
          </div>
          <div className={`text-3xl font-bold tracking-tight mt-2.5 tabular-nums ${getPnlColorClass(totalUnrealized)}`}>
            {totalUnrealized > 0 ? '+' : totalUnrealized < 0 ? '-' : ''}
            {currencyPrefix}
            {Math.abs(totalUnrealized * exchangeRate).toLocaleString(undefined, {
              minimumFractionDigits: 2,
              maximumFractionDigits: 2,
            })}
          </div>
          <div className="text-xs text-[#94A3B8] mt-2 font-sans">
            Live mark-to-market across {positions.length} active position{positions.length === 1 ? '' : 's'}
          </div>
        </div>

        <div className="panel-delta p-5 flex flex-col justify-between min-w-0">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-[#94A3B8]">
              Total Position Value
            </span>
            <span className="badge-delta badge-delta-armed">NOTIONAL</span>
          </div>
          <div className="text-3xl font-bold tracking-tight text-[#38BDF8] mt-2.5 tabular-nums">
            {currencyPrefix}
            {(totalNotionalUsd * exchangeRate).toLocaleString(undefined, {
              minimumFractionDigits: 2,
              maximumFractionDigits: 2,
            })}
          </div>
          <div className="text-xs text-[#94A3B8] mt-2 font-sans">
            Delta Exchange India live exposure
          </div>
        </div>

        <div className="panel-delta p-5 flex flex-col justify-between min-w-0">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-[#94A3B8]">
              Margin Used
            </span>
            <span className="badge-delta badge-delta-standby">COLLATERAL</span>
          </div>
          <div className="text-3xl font-bold tracking-tight text-[#F8FAFC] mt-2.5 tabular-nums">
            {currencyPrefix}
            {(totalMarginUsd * exchangeRate).toLocaleString(undefined, {
              minimumFractionDigits: 2,
              maximumFractionDigits: 2,
            })}
          </div>
          <div className="text-xs text-[#94A3B8] mt-2 font-sans">
            Allocated across open perpetual &amp; options books
          </div>
        </div>
      </div>

      {activeTab === 'POSITIONS' ? (
        <div className="space-y-5">
          {/* Full-Width Auto-Sort & Real-Time Oversight Control Bar */}
          <div className="panel-delta p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3 text-xs">
            {/* Left Section: Auto-Sort Status & Mode Selector */}
            <div className="flex flex-wrap items-center gap-2.5">
              {/* Auto-Sort Toggle Button */}
              <button
                type="button"
                onClick={() => {
                  setAutoSortEnabled(!autoSortEnabled);
                  if (!autoSortEnabled) {
                    setCountdown(sortIntervalSec);
                    applySort();
                  }
                }}
                className={`btn-delta select-none ${
                  autoSortEnabled
                    ? 'btn-toggle-active border-[#23324B] text-[#10B981] bg-[#1B283E]'
                    : 'btn-secondary'
                }`}
                title={autoSortEnabled ? 'Periodic Auto-Sort Active: ranks positions automatically' : 'Auto-Sort Paused: positions keep current order'}
              >
                {autoSortEnabled ? (
                  <>
                    <span className="w-2 h-2 rounded-full bg-[#10B981]" />
                    <span>AUTO-SORT: ACTIVE</span>
                  </>
                ) : (
                  <>
                    <Pause className="w-3 h-3 text-[#94A3B8]" />
                    <span>AUTO-SORT: PAUSED</span>
                  </>
                )}
              </button>

              {/* Ranking Mode Buttons */}
              <div className="flex flex-wrap items-center gap-1 bg-[#141E30] p-1 rounded-lg border border-[#23324B] max-w-full">
                <button
                  type="button"
                  onClick={() => {
                    setColumnSortKey(null);
                    setRankingMode('PROFIT_DESC');
                  }}
                  className={`btn-delta-sm select-none ${
                    rankingMode === 'PROFIT_DESC' && !columnSortKey
                      ? 'bg-[#0E1626] border-[#23324B] text-[#10B981]'
                      : 'bg-transparent border-transparent text-slate-400 hover:text-slate-200'
                  }`}
                  title="Rank top gainers and most profitable positions first"
                >
                  <TrendingUp className="w-3 h-3 text-[#10B981]" />
                  <span>Most Profitable</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setColumnSortKey(null);
                    setRankingMode('RISK_ASC');
                  }}
                  className={`btn-delta-sm select-none ${
                    rankingMode === 'RISK_ASC' && !columnSortKey
                      ? 'bg-[#0E1626] border-[#23324B] text-[#F87171]'
                      : 'bg-transparent border-transparent text-slate-400 hover:text-slate-200'
                  }`}
                  title="Rank deepest drawdowns and highest risk positions first for emergency oversight"
                >
                  <AlertTriangle className="w-3 h-3 text-[#F87171]" />
                  <span>Highest Risk</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setColumnSortKey(null);
                    setRankingMode('MAGNITUDE_DESC');
                  }}
                  className={`btn-delta-sm select-none ${
                    rankingMode === 'MAGNITUDE_DESC' && !columnSortKey
                      ? 'bg-[#38BDF8] text-[#082F49] border-[#38BDF8] font-semibold'
                      : 'bg-transparent border-transparent text-slate-400 hover:text-slate-200'
                  }`}
                  title="Rank by largest absolute dollar swing"
                >
                  <Zap className={`w-3 h-3 ${rankingMode === 'MAGNITUDE_DESC' && !columnSortKey ? 'text-[#082F49]' : 'text-[#38BDF8]'}`} />
                  <span>Volatility</span>
                </button>
              </div>

              {/* Cadence Selector (3s / 5s / 10s) */}
              <div className="flex items-center gap-1 text-[11px] text-slate-400 bg-[#141E30] px-2 py-1 rounded-lg border border-[#23324B]">
                <span className="text-slate-500">Cadence:</span>
                {[3, 5, 10].map((sec) => (
                  <button
                    key={sec}
                    type="button"
                    onClick={() => {
                      setSortIntervalSec(sec);
                      setCountdown(sec);
                    }}
                    className={`btn-delta-sm px-2 ${
                      sortIntervalSec === sec
                        ? 'bg-[#38BDF8] text-[#082F49] border-[#38BDF8] font-semibold'
                        : 'bg-transparent border-transparent text-slate-400 hover:text-white'
                    }`}
                  >
                    {sec}s
                  </button>
                ))}
              </div>
            </div>

            {/* Right Section: Telemetry & Manual Re-rank */}
            <div className="flex flex-wrap items-center gap-2 self-start lg:self-auto max-w-full">
              {autoSortEnabled && positions.length > 1 && (
                <div className="badge-delta badge-delta-armed">
                  <RefreshCw className={`w-3 h-3 text-[#38BDF8] ${countdown === 1 ? 'animate-spin' : ''}`} />
                  <span>Next rank: {countdown}s</span>
                </div>
              )}

              {/* Manual Re-rank Trigger */}
              <button
                type="button"
                onClick={applySort}
                className="btn-delta btn-toggle-active"
                title="Force immediate re-ranking of all open positions"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isRankFlashing ? 'animate-spin' : ''}`} />
                <span>Sort Now</span>
              </button>
            </div>
          </div>

          {/* Highlights Header Strip: Top Performer & Highest Risk Oversight */}
          {positions.length > 1 && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              {topPerformer && (
                <div className="panel-delta panel-delta-body border-[#23324B] bg-[#141E30] flex items-center justify-between shadow-none">
                  <div className="flex items-center gap-2">
                    <span className="p-1.5 rounded-lg bg-[#1B283E] text-[#10B981] border border-[#23324B]">
                      <Award className="w-3.5 h-3.5" />
                    </span>
                    <div>
                      <div className="text-[10px] text-[#10B981] font-bold uppercase tracking-wider">Top Performer</div>
                      <div className="text-white font-bold text-xs">{topPerformer.symbol} ({topPerformer.side})</div>
                    </div>
                  </div>
                  <div className="text-right">
                    <div className={`font-bold text-sm ${getPnlColorClass(topPerformer.unrealisedPnl)}`}>
                      {topPerformer.unrealisedPnl > 0 ? '+' : topPerformer.unrealisedPnl < 0 ? '-' : ''}
                      {currencyPrefix}
                      {Math.abs(topPerformer.unrealisedPnl * exchangeRate).toFixed(2)}
                    </div>
                    <div className={`text-[10px] opacity-85 ${getPnlColorClass(topPerformer.unrealisedPnlPercent)}`}>
                      {topPerformer.unrealisedPnlPercent > 0 ? '+' : topPerformer.unrealisedPnlPercent < 0 ? '-' : ''}
                      {Math.abs(topPerformer.unrealisedPnlPercent).toFixed(2)}%
                    </div>
                  </div>
                </div>
              )}

              {highestRisk && (
                <div className="panel-delta panel-delta-body border-[#23324B] bg-[#141E30] flex items-center justify-between shadow-none">
                  <div className="flex items-center gap-2">
                    <span className="p-1.5 rounded-lg bg-[#1B283E] text-[#F87171] border border-[#23324B]">
                      <AlertTriangle className="w-3.5 h-3.5" />
                    </span>
                    <div>
                      <div className="text-[10px] text-[#F87171] font-bold uppercase tracking-wider">Highest Risk / Drawdown</div>
                      <div className="text-white font-bold text-xs">{highestRisk.symbol} ({highestRisk.side})</div>
                    </div>
                  </div>
                  <div className="text-right">
                    <div className={`font-bold text-sm ${getPnlColorClass(highestRisk.unrealisedPnl)}`}>
                      {highestRisk.unrealisedPnl > 0 ? '+' : highestRisk.unrealisedPnl < 0 ? '-' : ''}
                      {currencyPrefix}
                      {Math.abs(highestRisk.unrealisedPnl * exchangeRate).toFixed(2)}
                    </div>
                    <div className={`text-[10px] opacity-85 ${getPnlColorClass(highestRisk.unrealisedPnlPercent)}`}>
                      {highestRisk.unrealisedPnlPercent > 0 ? '+' : highestRisk.unrealisedPnlPercent < 0 ? '-' : ''}
                      {Math.abs(highestRisk.unrealisedPnlPercent).toFixed(2)}%
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Active Positions Table */}
          <div className="panel-delta bg-[#060B14] border-[#23324B] overflow-hidden trading-card shadow-none">
            {positions.length === 0 ? (
              <div className="py-14 px-4 text-center flex flex-col items-center justify-center">
                <div className="w-10 h-10 rounded-full bg-[#141E30] border border-[#23324B] flex items-center justify-center text-slate-500 mb-3">
                  <ShieldCheck className="w-5 h-5 text-[#10B981]" />
                </div>
                <h3 className="text-white text-sm font-bold tracking-wide font-mono-numbers">
                  0 Active Positions · Portfolio Flat · Awaiting Execution
                </h3>
                <p className="text-slate-400 text-xs mt-1.5 max-w-md leading-relaxed">
                  No active positions open. Execute a trade via Execution Pad or arm Auto-Pilot to establish exposure.
                </p>
                <span className="text-[11px] text-slate-500 font-mono-numbers mt-2 px-2.5 py-1 rounded bg-[#141E30] border border-[#23324B]">
                  Zero capital at risk · Delta Exchange India Engine Standby
                </span>
              </div>
            ) : (
              <>
                {/* MOBILE (< 768px) STACKED POSITION CARDS — Grouped Options Strategies + Perpetuals */}
                <div className="md:hidden p-3 space-y-2.5 min-w-0 max-w-full">
                  {openPositionDisplayItems.map((item, index) => {
                    if (item.kind === 'OPTION_GROUP') {
                      const isExpanded = Boolean(expandedStrategyGroups[`open-${item.groupKey}`]);
                      const avgPnlPct = item.totalMargin > 0 ? +((item.totalUpnlUsd / item.totalMargin) * 100).toFixed(2) : 0;
                      return (
                        <div
                          key={`mob-opt-grp-${item.groupKey}`}
                          className="rounded-xl border border-[#23324B] bg-[#141E30] p-3 space-y-2.5 min-w-0 max-w-full cursor-pointer shadow-none"
                          onClick={(e) => {
                            if ((e.target as HTMLElement).closest('button')) return;
                            toggleStrategyGroup(`open-${item.groupKey}`);
                          }}
                        >
                          <div className="flex items-start justify-between gap-2 min-w-0">
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="text-xs font-extrabold text-white">
                                  {item.strategyName.toUpperCase()} · {item.underlying} {item.expiryFormatted} ({item.legs.length} LEGS)
                                </span>
                              </div>
                              <div className="text-[10px] text-slate-400 mt-0.5 break-all">
                                Group: {item.strategyGroupId}
                              </div>
                            </div>
                            <div className="text-right font-mono tabular-nums shrink-0">
                              <div className={`font-extrabold text-sm leading-tight ${getPnlColorClass(item.totalUpnlUsd)}`}>
                                {item.totalUpnlUsd > 0 ? '+' : item.totalUpnlUsd < 0 ? '-' : ''}
                                {currencyPrefix}
                                {Math.abs(item.totalUpnlUsd * exchangeRate).toLocaleString(undefined, {
                                  minimumFractionDigits: 2,
                                  maximumFractionDigits: 2,
                                })}
                              </div>
                              <div className={`text-[10px] opacity-85 ${getPnlColorClass(avgPnlPct)}`}>
                                ({avgPnlPct > 0 ? '+' : avgPnlPct < 0 ? '-' : ''}
                                {Math.abs(avgPnlPct).toFixed(2)}%)
                              </div>
                            </div>
                          </div>

                          <div className="flex flex-wrap items-center justify-between gap-1.5 pt-1.5 border-t border-[#23324B] text-[10px]">
                            <span className="px-1.5 py-0.5 rounded bg-[#1B283E] border border-[#23324B] text-[#10B981] font-bold">
                              {OPTIONS_NO_SL_LABEL}
                            </span>
                            <button
                              type="button"
                              onClick={() => toggleStrategyGroup(`open-${item.groupKey}`)}
                              className="inline-flex items-center gap-1 text-[#38BDF8] font-bold cursor-pointer"
                            >
                              {isExpanded ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                              <span>{isExpanded ? 'Hide Legs' : `View ${item.legs.length} Legs`}</span>
                            </button>
                          </div>

                          {isExpanded && (
                            <div className="space-y-1.5 pt-1 border-t border-[#23324B]">
                              {item.legs.map((leg) => (
                                <div
                                  key={`mob-opt-leg-${leg.id}`}
                                  className="flex items-center justify-between gap-2 px-2 py-1.5 rounded-lg bg-[#0E1626] border border-[#23324B] text-[10px]"
                                >
                                  <div className="min-w-0">
                                    <div className="font-bold text-white truncate">{leg.symbol}</div>
                                    <div className="text-slate-400">
                                      {leg.side === 'LONG' ? 'BUY' : 'SELL'} {leg.contracts ?? leg.size} cts · ${leg.entryPrice.toFixed(2)} → ${leg.markPrice.toFixed(2)}
                                    </div>
                                  </div>
                                  <div className={`font-bold tabular-nums shrink-0 ${getPnlColorClass(leg.unrealisedPnl)}`}>
                                    {leg.unrealisedPnl >= 0 ? '+' : '-'}
                                    {currencyPrefix}
                                    {Math.abs(leg.unrealisedPnl * exchangeRate).toFixed(2)}
                                  </div>
                                </div>
                              ))}
                            </div>
                          )}

                          <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[#23324B]">
                            <span className="text-[10px] text-slate-400">
                              Margin: {currencyPrefix}{(item.totalMargin * exchangeRate).toFixed(2)}
                            </span>
                            <div className="flex flex-wrap items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => void handleCancelOptionSlForGroup(item.strategyGroupId, item.legs)}
                                disabled={cancellingSlGroupKey === item.strategyGroupId}
                                title="Cancel any legacy exchange stop-loss orders on these option legs to match SL: NONE"
                                className="px-2.5 py-1.5 rounded-md bg-[#1B283E] hover:bg-[#23324B] disabled:opacity-50 border border-[#23324B] text-[10.5px] font-bold text-[#F59E0B] transition cursor-pointer whitespace-nowrap shadow-none"
                              >
                                {cancellingSlGroupKey === item.strategyGroupId ? 'Clearing SL...' : 'Cancel Option SL'}
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleCloseEntireStrategy(item.strategyGroupId, item.strategyName, item.legs)}
                                disabled={closingGroupKey === item.strategyGroupId}
                                className="btn-delta-sm btn-danger min-h-[34px] px-3 shadow-none"
                              >
                                {closingGroupKey === item.strategyGroupId ? 'Closing Strategy...' : 'Close Entire Strategy'}
                              </button>
                            </div>
                          </div>
                          {optionSlCleanupNotice && (
                            <div className="text-[10px] text-[#F59E0B] bg-[#1B283E] border border-[#23324B] rounded px-2 py-1">
                              {optionSlCleanupNotice}
                            </div>
                          )}
                        </div>
                      );
                    }

                    const pos = item.pos;
                    const isLong = pos.side === 'LONG';
                    const upnl = pos.unrealisedPnl || 0;
                    const isTopRanked = index === 0;
                    const posNotionalUsd =
                      Number.isFinite(pos.notionalUsd) && (pos.notionalUsd || 0) > 0
                        ? (pos.notionalUsd as number)
                        : Math.abs((pos.size || 0) * (pos.markPrice || pos.entryPrice || 0));
                    const posContracts =
                      Number(pos.contracts) > 0
                        ? Math.round(Number(pos.contracts))
                        : Math.max(1, Math.round(Math.abs(Number(pos.size || 0)) / 0.001));
                    const posStrategyLevels = computeStrategyTargetLadderLevels({
                      side: isLong ? 'LONG' : 'SHORT',
                      entryPrice: Number(pos.entryPrice || 0),
                      contracts: posContracts,
                      strategyType: activeTableStrategyType,
                      usdInrRate: exchangeRate || 85,
                    });
                    const effectiveTp = posStrategyLevels
                      ? posStrategyLevels.tp3
                      : pos.takeProfit && pos.takeProfit > 0
                      ? pos.takeProfit
                      : +(pos.entryPrice * (isLong ? 1.03 : 0.97)).toFixed(2);
                    const confirmedSl = getConfirmedStopLossForSymbol(pos.rawSymbol || pos.symbol);
                    const exchangeSl = Number(pos.exchangeStopLoss || 0);
                    const effectiveSl =
                      confirmedSl && confirmedSl > 0
                        ? confirmedSl
                        : Number.isFinite(exchangeSl) && exchangeSl > 0
                        ? exchangeSl
                        : pos.stopLoss && pos.stopLoss > 0
                        ? pos.stopLoss
                        : +(pos.entryPrice * (isLong ? 0.985 : 1.015)).toFixed(2);
                    const activeSl70Rescue = getActiveSl70RescuePair(pos.rawSymbol || pos.symbol, pos.side);

                    return (
                      <div
                        key={`mob-table-pos-${pos.id}`}
                        className={`rounded-xl border p-3 space-y-2.5 min-w-0 max-w-full shadow-none ${
                          isTopRanked
                            ? rankingMode === 'RISK_ASC'
                              ? 'bg-[#0E1626] border-[#23324B]'
                              : 'bg-[#0E1626] border-[#23324B]'
                            : 'bg-[#141E30] border-[#23324B]'
                        }`}
                      >
                        {/* Header: Symbol + Side + PnL */}
                        <div className="flex items-start justify-between gap-2 min-w-0">
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="text-xs font-extrabold text-white truncate">{pos.symbol}</span>
                              <span className={`px-1.5 py-0.5 rounded text-[10px] font-bold shrink-0 ${getSideColorClasses(pos.side).badge}`}>
                                {pos.side} {pos.leverage}x
                              </span>
                            </div>
                            <div className="text-[10px] text-slate-400 truncate mt-0.5">{pos.strategy}</div>
                          </div>
                          <div className="text-right font-mono tabular-nums shrink-0">
                            <div className={`font-extrabold text-sm leading-tight ${getPnlColorClass(upnl)}`}>
                              {upnl > 0 ? '+' : upnl < 0 ? '-' : ''}
                              {currencyPrefix}
                              {Math.abs(upnl * exchangeRate).toLocaleString(undefined, {
                                minimumFractionDigits: 2,
                                maximumFractionDigits: 2,
                              })}
                            </div>
                            <div className={`text-[10px] opacity-85 ${getPnlColorClass(pos.unrealisedPnlPercent)}`}>
                              ({pos.unrealisedPnlPercent > 0 ? '+' : pos.unrealisedPnlPercent < 0 ? '-' : ''}
                              {Math.abs(pos.unrealisedPnlPercent).toFixed(2)}%)
                            </div>
                          </div>
                        </div>

                        {/* Middle 2x2 Grid */}
                        <div className="grid grid-cols-2 gap-2 pt-2 border-t border-[#23324B] text-[11px] font-mono tabular-nums">
                          <div className="min-w-0">
                            <div className="text-[9.5px] uppercase text-slate-500 font-sans">Entry → Mark</div>
                            <div className="text-slate-200 font-semibold truncate">
                              ${pos.entryPrice.toLocaleString(undefined, { minimumFractionDigits: 2 })}{' '}
                              <span className="text-slate-500">→</span>{' '}
                              <span className="text-white">${pos.markPrice.toLocaleString(undefined, { minimumFractionDigits: 2 })}</span>
                            </div>
                          </div>
                          <div className="min-w-0 text-right">
                            <div className="text-[9.5px] uppercase text-slate-500 font-sans">Value · Size</div>
                            <div className="text-[#38BDF8] font-semibold truncate">
                              {currencyPrefix}
                              {(posNotionalUsd * exchangeRate).toLocaleString(undefined, {
                                minimumFractionDigits: 2,
                                maximumFractionDigits: 2,
                              })}{' '}
                              <span className="text-slate-400 font-normal">({pos.contracts ?? pos.size})</span>
                            </div>
                          </div>
                          <div className="min-w-0">
                            <div className="text-[9.5px] uppercase text-slate-500 font-sans">SL / TP Protection</div>
                            <div className="truncate">
                              <span className="text-[#F87171] font-semibold">
                                ${effectiveSl.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                              </span>
                              <span className="text-slate-600 mx-1">/</span>
                              <span className="text-[#10B981] font-semibold">
                                ${effectiveTp.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                              </span>
                            </div>
                          </div>
                          <div className="min-w-0 text-right">
                            <div className="text-[9.5px] uppercase text-slate-500 font-sans">Liq · Duration</div>
                            <div className="inline-flex items-center justify-end gap-1.5 text-[#F59E0B]">
                              <span>${pos.liquidationPrice.toLocaleString(undefined, { minimumFractionDigits: 2 })}</span>
                              <span className="text-slate-600">·</span>
                              <PositionDurationCounter openedAt={pos.openedAt} compact />
                            </div>
                          </div>
                        </div>

                        {activeSl70Rescue && (
                          <div className="px-2 py-1.5 rounded-lg bg-[#1B283E] border border-[#23324B] text-[10px] font-mono flex flex-wrap items-center justify-between gap-1">
                            <span className="text-[#F59E0B] font-bold">
                              {activeSl70Rescue.rescueType === 'COVERED_CALL' ? 'Covered Call' : 'Covered Put'}: {activeSl70Rescue.contracts}x {activeSl70Rescue.optionSymbol}
                            </span>
                            <span className="text-[#10B981] font-extrabold">
                              Adj BE: ${activeSl70Rescue.adjustedBreakevenPrice.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                            </span>
                          </div>
                        )}

                        <div className="flex items-center justify-between gap-2 pt-2 border-t border-[#23324B]">
                          <span className="badge-delta badge-delta-live text-[9.5px]">reduce_only ARMED</span>
                          <div className="flex items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              onClick={() => handleHedge(pos.symbol)}
                              disabled={hedgingSymbol === pos.symbol}
                              className="btn-delta-sm btn-toggle-active min-h-[44px] px-3.5"
                            >
                              Hedge
                            </button>
                            <button
                              type="button"
                              onClick={() => handleClose(pos.id)}
                              disabled={closingId === pos.id}
                              className="btn-delta-sm btn-danger min-h-[44px] px-3.5"
                            >
                              {closingId === pos.id ? 'Closing...' : 'Close'}
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>

                {/* DESKTOP (>= 768px) FULL ALIGNED POSITIONS TABLE */}
                <div className="hidden md:block overflow-x-auto">
                  <table className="w-full text-xs text-left">
                  <thead className="bg-[#0E1626] text-slate-400 border-b border-[#23324B] select-none">
                    <tr>
                      <th className="hidden sm:table-cell py-2.5 px-3 font-medium text-center w-12">Rank</th>
                      <th
                        onClick={() => handleColumnHeaderClick('symbol')}
                        className="sticky left-0 z-10 bg-[#0E1626] sm:bg-transparent py-2.5 px-3 sm:px-4 font-medium cursor-pointer hover:text-white transition border-r border-[#23324B] sm:border-r-0"
                      >
                        <div className="flex items-center gap-1 whitespace-nowrap">
                          <span>Position / Symbol</span>
                          {columnSortKey === 'symbol' && (
                            <ArrowUpDown className="w-3 h-3 text-[#38BDF8]" />
                          )}
                        </div>
                      </th>
                      <th
                        onClick={() => handleColumnHeaderClick('size')}
                        className="py-2.5 px-4 font-medium text-right cursor-pointer hover:text-white transition"
                      >
                        <div className="flex items-center justify-end gap-1">
                          <span>Size</span>
                          {columnSortKey === 'size' && (
                            <ArrowUpDown className="w-3 h-3 text-[#38BDF8]" />
                          )}
                        </div>
                      </th>
                      <th
                        onClick={() => handleColumnHeaderClick('notionalUsd')}
                        className="py-2.5 px-4 font-medium text-right cursor-pointer hover:text-white transition"
                      >
                        <div className="flex items-center justify-end gap-1">
                          <span className="text-[#38BDF8]">Position Value</span>
                          {columnSortKey === 'notionalUsd' && (
                            <ArrowUpDown className="w-3 h-3 text-[#38BDF8]" />
                          )}
                        </div>
                      </th>
                      <th
                        onClick={() => handleColumnHeaderClick('entryPrice')}
                        className="py-2.5 px-4 font-medium text-right cursor-pointer hover:text-white transition"
                      >
                        <div className="flex items-center justify-end gap-1">
                          <span>Entry Price</span>
                          {columnSortKey === 'entryPrice' && (
                            <ArrowUpDown className="w-3 h-3 text-[#38BDF8]" />
                          )}
                        </div>
                      </th>
                      <th
                        onClick={() => handleColumnHeaderClick('markPrice')}
                        className="py-2.5 px-4 font-medium text-right cursor-pointer hover:text-white transition"
                      >
                        <div className="flex items-center justify-end gap-1">
                          <span>Mark Price</span>
                          {columnSortKey === 'markPrice' && (
                            <ArrowUpDown className="w-3 h-3 text-[#38BDF8]" />
                          )}
                        </div>
                      </th>
                      <th className="py-2.5 px-4 font-medium text-right">Est. Liq Price</th>
                      <th
                        onClick={() => handleColumnHeaderClick('margin')}
                        className="py-2.5 px-4 font-medium text-right cursor-pointer hover:text-white transition"
                      >
                        <div className="flex items-center justify-end gap-1">
                          <span>Margin</span>
                          {columnSortKey === 'margin' && (
                            <ArrowUpDown className="w-3 h-3 text-[#38BDF8]" />
                          )}
                        </div>
                      </th>
                      <th
                        onClick={() => handleColumnHeaderClick('unrealisedPnl')}
                        className="py-2.5 px-4 font-medium text-right cursor-pointer hover:text-white transition"
                      >
                        <div className="flex items-center justify-end gap-1">
                          <span className="text-[#38BDF8] font-bold">Unrealised P&L</span>
                          {(!columnSortKey || columnSortKey === 'unrealisedPnl') && (
                            <ArrowUpDown className="w-3.5 h-3.5 text-[#38BDF8]" />
                          )}
                        </div>
                      </th>
                      <th className="py-2.5 px-4 font-medium text-right text-[#10B981]">TP / SL Protection</th>
                      <th
                        onClick={() => handleColumnHeaderClick('openedAt')}
                        className="py-2.5 px-4 font-medium text-right cursor-pointer hover:text-white transition whitespace-nowrap"
                        title="Click to sort by elapsed position duration"
                      >
                        <div className="flex items-center justify-end gap-1">
                          <span>Duration</span>
                          {columnSortKey === 'openedAt' && (
                            <ArrowUpDown className="w-3 h-3 text-[#38BDF8]" />
                          )}
                        </div>
                      </th>
                      <th className="py-2.5 px-4 font-medium text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#23324B]">
                    {openPositionDisplayItems.map((item, index) => {
                      if (item.kind === 'OPTION_GROUP') {
                        const isExpanded = Boolean(expandedStrategyGroups[`desk-open-${item.groupKey}`]);
                        const avgPnlPct = item.totalMargin > 0 ? +((item.totalUpnlUsd / item.totalMargin) * 100).toFixed(2) : 0;
                        return (
                          <React.Fragment key={`desk-opt-grp-${item.groupKey}`}>
                            <tr
                              onClick={(e) => {
                                if ((e.target as HTMLElement).closest('button')) return;
                                toggleStrategyGroup(`desk-open-${item.groupKey}`);
                              }}
                              className="bg-[#141E30] cursor-pointer"
                            >
                              <td className="hidden sm:table-cell py-3 px-3 text-center">
                                <span className="inline-flex items-center justify-center w-6 h-6 rounded-full bg-[#1B283E] border border-[#23324B] text-[#38BDF8]">
                                  {isExpanded ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                                </span>
                              </td>
                              <td className="sticky left-0 z-10 bg-[#0E1626] sm:bg-transparent py-3 px-3 sm:px-4 border-r border-[#23324B] sm:border-r-0 whitespace-nowrap">
                                <div className="flex items-center gap-1.5">
                                  <span className="font-extrabold text-white tracking-wide">
                                    {item.strategyName.toUpperCase()} · {item.underlying} {item.expiryFormatted} ({item.legs.length} LEGS)
                                  </span>
                                </div>
                                <div className="text-[10px] text-slate-400 mt-0.5">
                                  Group: {item.strategyGroupId}
                                </div>
                              </td>
                              <td className="py-3 px-4 text-right font-semibold text-white">
                                <div>{item.totalContracts} cont</div>
                                <div className="text-[10px] text-slate-400 font-normal">{item.legs.length} legs</div>
                              </td>
                              <td className="py-3 px-4 text-right font-bold text-[#38BDF8]">
                                {currencyPrefix}
                                {(item.totalNotional * exchangeRate).toLocaleString(undefined, {
                                  minimumFractionDigits: 2,
                                  maximumFractionDigits: 2,
                                })}
                              </td>
                              <td className="py-3 px-4 text-right text-slate-400 text-[11px]">Grouped</td>
                              <td className="py-3 px-4 text-right text-slate-300 text-[11px]">Live Mid</td>
                              <td className="py-3 px-4 text-right text-[#10B981] text-[10.5px] font-bold">Defined Risk</td>
                              <td className="py-3 px-4 text-right text-slate-300">
                                {currencyPrefix}
                                {(item.totalMargin * exchangeRate).toLocaleString(undefined, {
                                  minimumFractionDigits: 2,
                                  maximumFractionDigits: 2,
                                })}
                              </td>
                              <td className="py-3 px-4 text-right">
                                <div className={`font-bold text-sm ${getPnlColorClass(item.totalUpnlUsd)}`}>
                                  {item.totalUpnlUsd > 0 ? '+' : item.totalUpnlUsd < 0 ? '-' : ''}
                                  {currencyPrefix}
                                  {Math.abs(item.totalUpnlUsd * exchangeRate).toLocaleString(undefined, {
                                    minimumFractionDigits: 2,
                                    maximumFractionDigits: 2,
                                  })}
                                </div>
                                <div className={`text-[10px] opacity-85 ${getPnlColorClass(avgPnlPct)}`}>
                                  ({avgPnlPct > 0 ? '+' : avgPnlPct < 0 ? '-' : ''}
                                  {Math.abs(avgPnlPct).toFixed(2)}%)
                                </div>
                              </td>
                              <td className="py-3 px-4 text-right text-[10.5px] font-mono">
                                <div className="text-[#10B981] font-bold">
                                  {optionsProfitTargetPct >= 100
                                    ? 'Hold to 100% / Expiry'
                                    : `Unified +${optionsProfitTargetPct}% TP`}
                                </div>
                                <div className="text-[#38BDF8] font-bold">{OPTIONS_NO_SL_LABEL}</div>
                              </td>
                              <td className="py-3 px-4 text-right whitespace-nowrap">
                                <PositionDurationCounter openedAt={item.earliestOpenedAt || Date.now()} showOpenedTime />
                              </td>
                              <td className="py-3 px-4 text-right">
                                <div className="flex flex-wrap items-center justify-end gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() => void handleCancelOptionSlForGroup(item.strategyGroupId, item.legs)}
                                    disabled={cancellingSlGroupKey === item.strategyGroupId}
                                    className="px-2 py-1 rounded-md bg-[#1B283E] hover:bg-[#23324B] disabled:opacity-50 border border-[#23324B] text-[10px] font-bold text-[#F59E0B] transition cursor-pointer whitespace-nowrap shadow-none"
                                    title="Cancel any legacy exchange stop-loss orders on these option legs to match SL: NONE"
                                  >
                                    {cancellingSlGroupKey === item.strategyGroupId ? 'Clearing SL...' : 'Cancel Option SL'}
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => void handleCloseEntireStrategy(item.strategyGroupId, item.strategyName, item.legs)}
                                    disabled={closingGroupKey === item.strategyGroupId}
                                    className="btn-delta-sm btn-danger whitespace-nowrap shadow-none"
                                    title="Close ALL legs of this option strategy simultaneously"
                                  >
                                    {closingGroupKey === item.strategyGroupId ? 'Closing Strategy...' : 'Close Entire Strategy'}
                                  </button>
                                </div>
                                {optionSlCleanupNotice && (
                                  <div className="mt-1 text-[9.5px] text-[#F59E0B] text-right">
                                    {optionSlCleanupNotice}
                                  </div>
                                )}
                              </td>
                            </tr>
                            {isExpanded && item.legs.map((leg) => (
                              <tr key={`desk-opt-leg-${leg.id}`} className="bg-[#0E1626] text-[11px]">
                                <td className="hidden sm:table-cell py-2 px-3 text-center text-slate-600">↳</td>
                                <td className="sticky left-0 z-10 bg-[#0E1626] sm:bg-transparent py-2 px-3 sm:px-4 whitespace-nowrap">
                                  <div className="flex items-center gap-1.5">
                                    <span className="font-semibold text-slate-200">{leg.symbol}</span>
                                    <span className={`px-1.5 py-0.5 rounded text-[9.5px] font-bold ${getSideColorClasses(leg.side).badge}`}>
                                      {leg.side === 'LONG' ? 'BUY' : 'SELL'}
                                    </span>
                                  </div>
                                </td>
                                <td className="py-2 px-4 text-right text-slate-300">{leg.contracts ?? leg.size} cont</td>
                                <td className="py-2 px-4 text-right text-slate-400">—</td>
                                <td className="py-2 px-4 text-right text-slate-300">${leg.entryPrice.toFixed(2)}</td>
                                <td className="py-2 px-4 text-right text-white font-semibold">${leg.markPrice.toFixed(2)}</td>
                                <td className="py-2 px-4 text-right text-slate-500">—</td>
                                <td className="py-2 px-4 text-right text-slate-400">
                                  {currencyPrefix}{((leg.margin || 0) * exchangeRate).toFixed(2)}
                                </td>
                                <td className="py-2 px-4 text-right">
                                  <span className={`font-bold ${getPnlColorClass(leg.unrealisedPnl)}`}>
                                    {leg.unrealisedPnl >= 0 ? '+' : '-'}
                                    {currencyPrefix}
                                    {Math.abs((leg.unrealisedPnl || 0) * exchangeRate).toFixed(2)}
                                  </span>
                                </td>
                                <td className="py-2 px-4 text-right text-[10px] text-[#10B981] font-semibold">
                                  {OPTIONS_NO_SL_LABEL}
                                </td>
                                <td className="py-2 px-4 text-right text-slate-500">Grouped</td>
                                <td className="py-2 px-4 text-right text-[10px] text-slate-500">Part of Group</td>
                              </tr>
                            ))}
                          </React.Fragment>
                        );
                      }

                      const pos = item.pos;
                      const isLong = pos.side === 'LONG';
                      const upnl = pos.unrealisedPnl || 0;
                      const isTopRanked = index === 0;
                      const posNotionalUsd =
                        Number.isFinite(pos.notionalUsd) && (pos.notionalUsd || 0) > 0
                          ? (pos.notionalUsd as number)
                          : Math.abs((pos.size || 0) * (pos.markPrice || pos.entryPrice || 0));

                      const posContracts =
                        Number(pos.contracts) > 0
                          ? Math.round(Number(pos.contracts))
                          : Math.max(1, Math.round(Math.abs(Number(pos.size || 0)) / 0.001));
                      const posStrategyLevels = computeStrategyTargetLadderLevels({
                        side: isLong ? 'LONG' : 'SHORT',
                        entryPrice: Number(pos.entryPrice || 0),
                        contracts: posContracts,
                        strategyType: activeTableStrategyType,
                        usdInrRate: exchangeRate || 85,
                      });
                      const effectiveTp = posStrategyLevels
                        ? posStrategyLevels.tp3
                        : pos.takeProfit && pos.takeProfit > 0
                        ? pos.takeProfit
                        : +(pos.entryPrice * (isLong ? 1.03 : 0.97)).toFixed(2);
                      const confirmedSl = getConfirmedStopLossForSymbol(pos.rawSymbol || pos.symbol);
                      const exchangeSl = Number(pos.exchangeStopLoss || 0);
                      const effectiveSl =
                        confirmedSl && confirmedSl > 0
                          ? confirmedSl
                          : Number.isFinite(exchangeSl) && exchangeSl > 0
                          ? exchangeSl
                          : pos.stopLoss && pos.stopLoss > 0
                          ? pos.stopLoss
                          : +(pos.entryPrice * (isLong ? 0.985 : 1.015)).toFixed(2);
                      const activeSl70Rescue = getActiveSl70RescuePair(pos.rawSymbol || pos.symbol, pos.side);

                      return (
                        <tr
                          key={pos.id}
                          className={
                            isTopRanked
                              ? rankingMode === 'RISK_ASC'
                                ? 'bg-[#0E1626]'
                                : 'bg-[#0E1626]'
                              : ''
                          }
                        >
                          {/* Rank Column */}
                          <td className="hidden sm:table-cell py-3 px-3 text-center">
                            <span
                              className={`inline-flex items-center justify-center w-6 h-6 rounded-full text-[11px] font-bold font-mono border shadow-none ${
                                isTopRanked
                                  ? rankingMode === 'RISK_ASC'
                                    ? 'bg-[#0E1626] border-[#23324B] text-[#F87171]'
                                    : 'bg-[#0E1626] border-[#23324B] text-[#10B981]'
                                  : index === 1
                                  ? 'bg-[#1B283E] border-[#23324B] text-[#38BDF8]'
                                  : 'bg-[#141E30] border-[#23324B] text-slate-400'
                              }`}
                            >
                              #{index + 1}
                            </span>
                          </td>

                          {/* Position / Symbol Column */}
                          <td className="sticky left-0 z-10 bg-[#0E1626] sm:bg-transparent py-3 px-3 sm:px-4 border-r border-[#23324B] sm:border-r-0 whitespace-nowrap">
                            <div className="flex items-center gap-1.5">
                              <span className="font-bold text-white tracking-wide">{pos.symbol}</span>
                              <span className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${getSideColorClasses(pos.side).badge}`}>
                                {pos.side} {pos.leverage}x
                              </span>
                              {isTopRanked && (
                                <span className={`badge-delta ${
                                  rankingMode === 'RISK_ASC'
                                    ? 'badge-delta-danger'
                                    : 'badge-delta-live'
                                }`}>
                                  {rankingMode === 'RISK_ASC' ? 'PRIORITY RISK' : 'TOP GAINER'}
                                </span>
                              )}
                            </div>
                            <div className="text-[10px] text-slate-400 mt-0.5">{pos.strategy}</div>
                            {activeSl70Rescue && (
                              <div className="mt-1 inline-flex items-center gap-1.5 px-1.5 py-0.5 rounded bg-[#1B283E] border border-[#23324B] text-[10px] font-mono">
                                <span className="text-[#F59E0B] font-bold">
                                  {activeSl70Rescue.rescueType === 'COVERED_CALL' ? 'CC' : 'CP'} {activeSl70Rescue.contracts}x {activeSl70Rescue.optionSymbol}
                                </span>
                                <span className="text-[#10B981] font-extrabold">
                                  Adj BE ${activeSl70Rescue.adjustedBreakevenPrice.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                                </span>
                              </div>
                            )}
                          </td>

                          {/* Size */}
                          <td className="py-3 px-4 text-right font-semibold text-white">
                            <div>{pos.size} {pos.symbol.replace(/USDT|USD/g, '') || 'units'}</div>
                            {pos.contracts !== undefined && (
                              <div className="text-[10px] text-slate-400 font-normal">
                                {pos.contracts} cont
                              </div>
                            )}
                          </td>

                          {/* Position Value (Notional) */}
                          <td className="py-3 px-4 text-right font-bold text-[#38BDF8]">
                            <div>
                              {currencyPrefix}
                              {(posNotionalUsd * exchangeRate).toLocaleString(undefined, {
                                minimumFractionDigits: 2,
                                maximumFractionDigits: 2,
                              })}
                            </div>
                            {currencyPrefix === '₹' && (
                              <div className="text-[10px] text-slate-400 font-normal">
                                ${posNotionalUsd.toFixed(2)}
                              </div>
                            )}
                          </td>

                          {/* Entry Price */}
                          <td className="py-3 px-4 text-right text-slate-300">
                            ${pos.entryPrice.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                          </td>

                          {/* Mark Price */}
                          <td className="py-3 px-4 text-right font-bold text-white">
                            ${pos.markPrice.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                          </td>

                          {/* Est Liq Price */}
                          <td className="py-3 px-4 text-right text-[#F59E0B]">
                            ${pos.liquidationPrice.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                          </td>

                          {/* Margin */}
                          <td className="py-3 px-4 text-right text-slate-300">
                            {currencyPrefix}
                            {((pos.margin || 0) * exchangeRate).toLocaleString(undefined, {
                              minimumFractionDigits: 2,
                              maximumFractionDigits: 2,
                            })}
                          </td>

                          {/* Unrealised P&L */}
                          <td className="py-3 px-4 text-right">
                            <div className={`font-bold text-sm ${getPnlColorClass(upnl)}`}>
                              {upnl > 0 ? '+' : upnl < 0 ? '-' : ''}
                              {currencyPrefix}
                              {Math.abs(upnl * exchangeRate).toLocaleString(undefined, {
                                minimumFractionDigits: 2,
                                maximumFractionDigits: 2,
                              })}
                            </div>
                            <div className={`text-[10px] opacity-85 ${getPnlColorClass(pos.unrealisedPnlPercent)}`}>
                              ({pos.unrealisedPnlPercent > 0 ? '+' : pos.unrealisedPnlPercent < 0 ? '-' : ''}
                              {Math.abs(pos.unrealisedPnlPercent).toFixed(2)}%)
                            </div>
                          </td>

                          {/* TP / SL Protection */}
                          <td className="py-3 px-4 text-right text-[11px] font-mono">
                            <div className="text-[#10B981] font-bold">
                              TP: ${effectiveTp.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                            </div>
                            <div className="text-[#F87171] font-bold">
                              SL: ${effectiveSl.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                            </div>
                            <div className="mt-0.5 badge-delta badge-delta-live">
                              reduce_only ARMED
                            </div>
                          </td>

                          {/* Position Duration */}
                          <td className="py-3 px-4 text-right whitespace-nowrap">
                            <PositionDurationCounter openedAt={pos.openedAt} showOpenedTime />
                          </td>

                          {/* Actions */}
                          <td className="py-3 px-4 text-right">
                            <div className="inline-flex items-center justify-end gap-1.5">
                              <button
                                onClick={() => handleHedge(pos.symbol)}
                                disabled={hedgingSymbol === pos.symbol}
                                className="btn-delta-sm btn-toggle-active"
                                title="Auto Hedge: create delta neutral hedge"
                              >
                                Hedge
                              </button>
                              <button
                                onClick={() => handleClose(pos.id)}
                                disabled={closingId === pos.id}
                                className="btn-delta-sm btn-danger"
                                title="Market Close Position immediately"
                              >
                                {closingId === pos.id ? 'Closing...' : 'Close'}
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              </>
            )}
          </div>
        </div>
      ) : (
        /* Closed Trades History Table */
        <div className="panel-delta bg-[#060B14] border-[#23324B] overflow-hidden shadow-none">
          <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 border-b border-[#23324B] bg-[#0E1626]">
            <span className="text-[11px] uppercase tracking-wider text-slate-400 font-semibold">
              Closed Trades &amp; Executed Fills
            </span>
            <div className="flex items-center gap-2">
              <label className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-[#141E30] border border-[#23324B] text-xs text-slate-300">
                <Filter className="w-3.5 h-3.5 text-[#38BDF8] shrink-0" />
                <select
                  aria-label="Filter closed trades history by contract"
                  value={historySymbolFilter}
                  onChange={(e) => setHistorySymbolFilter(e.target.value)}
                  className="bg-transparent text-xs font-semibold text-slate-100 focus:outline-none cursor-pointer pr-1 font-mono-numbers"
                >
                  <option value="ALL" className="bg-[#0E1626] text-slate-100">
                    All Contracts ({reconciledHistory.length})
                  </option>
                  {historySymbolOptions.map((opt) => (
                    <option
                      key={opt.symbol}
                      value={opt.symbol}
                      className="bg-[#0E1626] text-slate-100"
                    >
                      {opt.symbol} ({opt.count})
                    </option>
                  ))}
                </select>
              </label>
              {historySymbolFilter !== 'ALL' && (
                <button
                  type="button"
                  onClick={() => setHistorySymbolFilter('ALL')}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded bg-[#141E30] hover:bg-[#1B283E] border border-[#23324B] text-[11px] text-slate-300 hover:text-white cursor-pointer"
                  title="Clear symbol filter"
                >
                  <X className="w-3 h-3" />
                  <span>Clear</span>
                </button>
              )}
            </div>
          </div>
          {filteredReconciledHistory.length === 0 ? (
            <div className="py-10 px-4 text-center text-xs text-slate-500 space-y-2">
              <div>
                {historySymbolFilter !== 'ALL'
                  ? `No closed trades found for ${historySymbolFilter}.`
                  : 'No closed trades or executed fills found.'}
              </div>
              {historySymbolFilter !== 'ALL' && (
                <button
                  type="button"
                  onClick={() => setHistorySymbolFilter('ALL')}
                  className="px-3 py-1 rounded bg-[#141E30] hover:bg-[#1B283E] border border-[#23324B] text-[11px] text-[#38BDF8] font-semibold cursor-pointer"
                >
                  Show All Contracts ({reconciledHistory.length})
                </button>
              )}
            </div>
          ) : (
          <>
          {/* MOBILE (< 768px) STACKED CLOSED TRADE CARDS — Zero Horizontal Overflow */}
          <div className="md:hidden p-3 space-y-2.5 min-w-0 max-w-full">
            {filteredReconciledHistory.map((tr) => {
              const isMultiLegGroup = Boolean(tr.isStrategyGroupSummary && tr.childLegs && tr.childLegs.length > 0);
              const isExpanded = isMultiLegGroup && Boolean(expandedStrategyGroups[tr.id]);
              const statusBadge = resolveTradeOutcomeStatusBadge(tr);
              const feeUsd = Math.abs(Number(tr.commission || 0));
              const netPnlUsd = isMultiLegGroup
                ? Number(tr.netStrategyPnlUsd ?? tr.realisedPnl ?? 0)
                : statusBadge.isOpeningFill
                ? 0
                : tr.source === 'DELTA_FILL' && feeUsd > 0 && !tr.feesAlreadyDeducted
                ? tr.realisedPnl - feeUsd
                : tr.realisedPnl;
              const netPnlInr = isMultiLegGroup
                ? Number(tr.netStrategyPnlInr ?? +(netPnlUsd * OPTIONS_USD_TO_INR_RATE).toFixed(2))
                : +(netPnlUsd * OPTIONS_USD_TO_INR_RATE).toFixed(2);
              const pnlClass = statusBadge.isOpeningFill ? 'text-slate-400' : getPnlColorClass(netPnlUsd);
              const hasLinkedExit =
                statusBadge.tone === 'CLOSED_ENTRY' &&
                typeof tr.linkedExitPrice === 'number' &&
                tr.linkedExitPrice > 0;
              return (
                <div
                  key={`mob-closed-${tr.id}`}
                  className={`rounded-xl bg-[#141E30] border p-3 space-y-2 min-w-0 max-w-full shadow-none ${
                    isMultiLegGroup ? 'border-[#38BDF8]/40' : 'border-[#23324B]'
                  }`}
                >
                  {/* Top Row: Symbol/Strategy + Side + Status Badge */}
                  <div
                    className={`flex items-start justify-between gap-2 min-w-0 ${isMultiLegGroup ? 'cursor-pointer' : ''}`}
                    onClick={isMultiLegGroup ? () => toggleStrategyGroup(tr.id) : undefined}
                  >
                    <div className="flex items-center gap-1.5 min-w-0">
                      {isMultiLegGroup && (
                        <span className="text-[#38BDF8] shrink-0">
                          {isExpanded ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                        </span>
                      )}
                      <span className="text-xs font-extrabold text-white truncate">
                        {isMultiLegGroup ? (tr.strategyDisplayLabel || tr.strategyGroupName || tr.symbol) : tr.symbol}
                      </span>
                      {isMultiLegGroup ? (
                        <span className="text-[9.5px] font-bold px-1.5 py-0.5 rounded bg-[#1B283E] text-[#38BDF8] border border-[#23324B] shrink-0">
                          {tr.underlyingSymbol || 'OPT'} · {tr.size} cts
                        </span>
                      ) : (
                        <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded shrink-0 ${getSideColorClasses(tr.side).badge}`}>
                          {tr.side}
                        </span>
                      )}
                    </div>
                    <span
                      className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-[10px] font-bold shrink-0 ${statusBadge.badgeClass}`}
                    >
                      <span className={`w-1.5 h-1.5 rounded-full ${statusBadge.dotClass}`} />
                      <span>{statusBadge.label}</span>
                    </span>
                  </div>

                  {/* Middle Grid: Entry -> Exit & Realized PnL */}
                  <div className="grid grid-cols-2 gap-2 pt-1.5 border-t border-[#23324B] text-[11px] font-mono tabular-nums">
                    <div className="min-w-0">
                      <div className="text-[9.5px] uppercase text-slate-500 font-sans">
                        {isMultiLegGroup ? 'Legs / Group Fees (+18% GST)' : 'Entry → Exit'}
                      </div>
                      <div className="text-slate-200 font-semibold truncate">
                        {isMultiLegGroup ? (
                          <span>
                            {tr.strategyLegCount || tr.childLegs?.length} legs · Fee ${Number(tr.totalGroupFeesWithGstUsd ?? feeUsd).toFixed(2)}
                          </span>
                        ) : (
                          <>
                            ${tr.entryPrice.toLocaleString(undefined, { minimumFractionDigits: 2 })}{' '}
                            <span className="text-slate-500">→</span>{' '}
                            {statusBadge.isOpeningFill
                              ? hasLinkedExit
                                ? `$${Number(tr.linkedExitPrice).toLocaleString(undefined, { minimumFractionDigits: 2 })}`
                                : '—'
                              : `$${tr.exitPrice.toLocaleString(undefined, { minimumFractionDigits: 2 })}`}
                          </>
                        )}
                      </div>
                    </div>
                    <div className="min-w-0 text-right">
                      <div className="text-[9.5px] uppercase text-slate-500 font-sans">
                        {isMultiLegGroup ? 'Net Strategy P&L (USD / INR)' : 'Realised P&L'}
                      </div>
                      <div className={`font-extrabold truncate ${pnlClass}`}>
                        {statusBadge.isOpeningFill ? (
                          statusBadge.tone === 'CLOSED_ENTRY' && typeof tr.linkedRealizedPnl === 'number'
                            ? `Exit ${tr.linkedRealizedPnl >= 0 ? '+$' : '-$'}${Math.abs(tr.linkedRealizedPnl).toFixed(2)}`
                            : '—'
                        ) : isMultiLegGroup ? (
                          <div className="leading-tight">
                            <div>
                              {netPnlUsd > 0 ? '+' : netPnlUsd < 0 ? '-' : ''}${Math.abs(netPnlUsd).toFixed(2)}
                            </div>
                            <div className="text-[10px] opacity-85">
                              {netPnlInr > 0 ? '+' : netPnlInr < 0 ? '-' : ''}₹{Math.abs(netPnlInr).toLocaleString('en-IN', { maximumFractionDigits: 0 })}
                            </div>
                          </div>
                        ) : (
                          <>
                            {netPnlUsd > 0 ? '+' : netPnlUsd < 0 ? '-' : ''}
                            {currencyPrefix}
                            {Math.abs(netPnlUsd * exchangeRate).toFixed(2)}
                            <span className="text-[10px] opacity-80 ml-1">
                              ({tr.pnlPercent > 0 ? '+' : tr.pnlPercent < 0 ? '-' : ''}
                              {Math.abs(tr.pnlPercent).toFixed(1)}%)
                            </span>
                          </>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Expanded Child Legs on Mobile */}
                  {isMultiLegGroup && isExpanded && tr.childLegs && (
                    <div className="pt-2 mt-1 border-t border-[#23324B] space-y-1.5 bg-[#0E1626] rounded-lg p-2">
                      <div className="text-[9.5px] uppercase tracking-wider text-[#38BDF8] font-semibold">
                        Individual Strategy Leg Fills ({tr.childLegs.length})
                      </div>
                      {tr.childLegs.map((leg, lIdx) => {
                        const legPnl = Number(leg.realisedPnl || 0);
                        return (
                          <div
                            key={`mob-leg-${tr.id}-${leg.id || lIdx}`}
                            className="flex items-center justify-between gap-2 text-[10.5px] font-mono tabular-nums py-1 border-b border-[#23324B] last:border-b-0"
                          >
                            <div className="min-w-0">
                              <div className="text-slate-200 font-semibold truncate">{leg.symbol}</div>
                              <div className="text-[9.5px] text-slate-400">
                                {leg.side} · {leg.size} cts · ${Number(leg.entryPrice || 0).toFixed(2)} → ${Number(leg.exitPrice || 0).toFixed(2)}
                              </div>
                            </div>
                            <div className={`text-right font-bold shrink-0 ${getPnlColorClass(legPnl)}`}>
                              <div>{legPnl >= 0 ? '+$' : '-$'}{Math.abs(legPnl).toFixed(2)}</div>
                              <div className="text-[9px] text-slate-500">Fee ${Math.abs(Number(leg.commission || 0)).toFixed(2)}</div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {/* Footer Row: Size + Timestamp + Reason */}
                  <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 pt-1.5 border-t border-[#23324B] text-[10px] font-mono tabular-nums text-slate-400">
                    <span>
                      Qty {tr.size} ·{' '}
                      {new Date(tr.closedAt).toLocaleString([], {
                        month: 'short',
                        day: 'numeric',
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    </span>
                    <span className="truncate max-w-full text-slate-500">{tr.reason}</span>
                  </div>
                </div>
              );
            })}
          </div>

          {/* DESKTOP (>= 768px) FULL ALIGNED CLOSED TRADES TABLE */}
          <div className="hidden md:block overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="bg-[#0E1626] text-slate-400 border-b border-[#23324B]">
                <tr>
                  <th className="sticky left-0 z-10 bg-[#0E1626] sm:bg-transparent py-2.5 px-3 sm:px-4 font-medium border-r border-[#23324B] sm:border-r-0 whitespace-nowrap">Symbol / Strategy</th>
                  <th className="py-2.5 px-4 font-medium text-right">Size</th>
                  <th className="py-2.5 px-4 font-medium text-right">Entry Price</th>
                  <th className="py-2.5 px-4 font-medium text-right">Exit Price</th>
                  <th className="py-2.5 px-4 font-medium text-right">Realised P&amp;L</th>
                  <th className="py-2.5 px-4 font-medium text-right">Return %</th>
                  <th className="py-2.5 px-4 font-medium">Status</th>
                  <th className="py-2.5 px-4 font-medium text-right">Closed Timestamp</th>
                  <th className="py-2.5 px-4 font-medium text-right">Exit Reason</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#23324B] font-mono-numbers">
                {filteredReconciledHistory.map((tr) => {
                  const isMultiLegGroup = Boolean(tr.isStrategyGroupSummary && tr.childLegs && tr.childLegs.length > 0);
                  const isExpanded = isMultiLegGroup && Boolean(expandedStrategyGroups[tr.id]);
                  const statusBadge = resolveTradeOutcomeStatusBadge(tr);
                  const feeUsd = Math.abs(Number(tr.commission || 0));
                  const netPnlUsd = isMultiLegGroup
                    ? Number(tr.netStrategyPnlUsd ?? tr.realisedPnl ?? 0)
                    : statusBadge.isOpeningFill
                    ? 0
                    : tr.source === 'DELTA_FILL' && feeUsd > 0 && !tr.feesAlreadyDeducted
                    ? tr.realisedPnl - feeUsd
                    : tr.realisedPnl;
                  const netPnlInr = isMultiLegGroup
                    ? Number(tr.netStrategyPnlInr ?? +(netPnlUsd * OPTIONS_USD_TO_INR_RATE).toFixed(2))
                    : +(netPnlUsd * OPTIONS_USD_TO_INR_RATE).toFixed(2);
                  const pnlClass = statusBadge.isOpeningFill ? 'text-slate-500' : getPnlColorClass(netPnlUsd);
                  const pctClass = statusBadge.isOpeningFill ? 'text-slate-500' : getPnlColorClass(tr.pnlPercent);
                  const hasLinkedExit =
                    statusBadge.tone === 'CLOSED_ENTRY' &&
                    typeof tr.linkedExitPrice === 'number' &&
                    tr.linkedExitPrice > 0;
                  return (
                    <React.Fragment key={tr.id}>
                      <tr
                        onClick={isMultiLegGroup ? () => toggleStrategyGroup(tr.id) : undefined}
                        className={
                          isMultiLegGroup
                            ? 'bg-[#141E30] cursor-pointer'
                            : ''
                        }
                        title={isMultiLegGroup ? 'Click to expand individual option legs' : undefined}
                      >
                        <td className="sticky left-0 z-10 bg-[#0E1626] sm:bg-transparent py-3 px-3 sm:px-4 border-r border-[#23324B] sm:border-r-0 whitespace-nowrap">
                          <div className="flex items-center gap-1.5">
                            {isMultiLegGroup && (
                              <span className="text-[#38BDF8] shrink-0">
                                {isExpanded ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                              </span>
                            )}
                            <div>
                              <div className="flex items-center gap-1.5">
                                <span className="font-bold text-white">
                                  {isMultiLegGroup
                                    ? (tr.strategyDisplayLabel || tr.strategyGroupName || tr.symbol)
                                    : tr.symbol}
                                </span>
                                {isMultiLegGroup ? (
                                  <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-[#1B283E] text-[#38BDF8] border border-[#23324B]">
                                    {tr.underlyingSymbol || 'OPT'} {tr.expiryDdMmYy ? `· ${tr.expiryDdMmYy}` : ''}
                                  </span>
                                ) : (
                                  <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded ${getSideColorClasses(tr.side).badge}`}>
                                    {tr.side}
                                  </span>
                                )}
                              </div>
                              {isMultiLegGroup && (
                                <div className="text-[10px] text-slate-400 font-sans">
                                  Grouped {tr.strategyLegCount || tr.childLegs?.length} legs · Click to {isExpanded ? 'hide' : 'inspect'} fills
                                </div>
                              )}
                            </div>
                          </div>
                        </td>
                        <td className="py-3 px-4 text-right text-slate-300">
                          {tr.size}
                          {isMultiLegGroup && <span className="block text-[9.5px] text-slate-500">total cts</span>}
                        </td>
                        <td className="py-3 px-4 text-right text-slate-400">
                          {isMultiLegGroup ? (
                            <span className="text-[11px] text-slate-400">
                              {tr.strategyLegCount || tr.childLegs?.length} Legs
                            </span>
                          ) : (
                            `$${tr.entryPrice.toLocaleString(undefined, { minimumFractionDigits: 2 })}`
                          )}
                        </td>
                        <td className="py-3 px-4 text-right font-semibold text-white">
                          {isMultiLegGroup ? (
                            <span className="text-[10.5px] text-[#F59E0B] font-normal">
                              Fee+GST ${Number(tr.totalGroupFeesWithGstUsd ?? feeUsd).toFixed(2)}
                            </span>
                          ) : statusBadge.isOpeningFill ? (
                            hasLinkedExit ? (
                              <span className="text-slate-400">${Number(tr.linkedExitPrice).toLocaleString(undefined, { minimumFractionDigits: 2 })}</span>
                            ) : (
                              '—'
                            )
                          ) : (
                            `$${tr.exitPrice.toLocaleString(undefined, { minimumFractionDigits: 2 })}`
                          )}
                        </td>
                        <td className="py-3 px-4 text-right font-bold">
                          <span className={pnlClass}>
                            {statusBadge.isOpeningFill ? (
                              statusBadge.tone === 'CLOSED_ENTRY' && typeof tr.linkedRealizedPnl === 'number'
                                ? <span className="text-[10px] text-slate-400">Exit {tr.linkedRealizedPnl >= 0 ? '+$' : '-$'}{Math.abs(tr.linkedRealizedPnl).toFixed(2)}</span>
                                : '—'
                            ) : isMultiLegGroup ? (
                              <div className="leading-tight">
                                <div>
                                  {netPnlUsd > 0 ? '+' : netPnlUsd < 0 ? '-' : ''}${Math.abs(netPnlUsd).toFixed(2)}
                                </div>
                                <div className="text-[10px] opacity-85 font-semibold">
                                  {netPnlInr > 0 ? '+' : netPnlInr < 0 ? '-' : ''}₹{Math.abs(netPnlInr).toLocaleString('en-IN', { maximumFractionDigits: 0 })}
                                </div>
                              </div>
                            ) : (
                              <>
                                {netPnlUsd > 0 ? '+' : netPnlUsd < 0 ? '-' : ''}
                                {currencyPrefix}
                                {Math.abs(netPnlUsd * exchangeRate).toFixed(2)}
                              </>
                            )}
                          </span>
                        </td>
                        <td className="py-3 px-4 text-right font-bold">
                          <span className={pctClass}>
                            {statusBadge.isOpeningFill ? (
                              '—'
                            ) : (
                              <>
                                {tr.pnlPercent > 0 ? '+' : tr.pnlPercent < 0 ? '-' : ''}
                                {Math.abs(tr.pnlPercent).toFixed(2)}%
                              </>
                            )}
                          </span>
                        </td>
                        <td className="py-3 px-4 whitespace-nowrap">
                          <span
                            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded border text-[10px] font-bold ${statusBadge.badgeClass}`}
                          >
                            <span className={`w-1.5 h-1.5 rounded-full ${statusBadge.dotClass}`} />
                            <span>{statusBadge.label}</span>
                          </span>
                        </td>
                        <td className="py-3 px-4 text-right text-slate-400 text-[11px]">
                          {new Date(tr.closedAt).toLocaleString([], {
                            month: 'short',
                            day: 'numeric',
                            hour: '2-digit',
                            minute: '2-digit',
                          })}
                        </td>
                        <td className="py-3 px-4 text-right text-slate-400 text-[11px]">
                          {tr.reason}
                        </td>
                      </tr>
                      {isMultiLegGroup && isExpanded && tr.childLegs?.map((leg, lIdx) => {
                        const legPnl = Number(leg.realisedPnl || 0);
                        const legInr = +(legPnl * OPTIONS_USD_TO_INR_RATE).toFixed(2);
                        return (
                          <tr
                            key={`leg-${tr.id}-${leg.id || lIdx}`}
                            className="bg-[#0E1626] text-[11px]"
                          >
                            <td className="py-2 pl-9 pr-4 whitespace-nowrap">
                              <div className="flex items-center gap-1.5">
                                <span className="text-slate-500">└</span>
                                <span className="font-semibold text-slate-200">{leg.symbol}</span>
                                <span className={`text-[9.5px] font-bold px-1.5 py-0.5 rounded ${getSideColorClasses(leg.side).badge}`}>
                                  {leg.side}
                                </span>
                              </div>
                            </td>
                            <td className="py-2 px-4 text-right text-slate-300">{leg.size}</td>
                            <td className="py-2 px-4 text-right text-slate-400">
                              ${Number(leg.entryPrice || 0).toLocaleString(undefined, { minimumFractionDigits: 2 })}
                            </td>
                            <td className="py-2 px-4 text-right text-slate-300">
                              ${Number(leg.exitPrice || 0).toLocaleString(undefined, { minimumFractionDigits: 2 })}
                            </td>
                            <td className={`py-2 px-4 text-right font-semibold ${getPnlColorClass(legPnl)}`}>
                              {legPnl >= 0 ? '+$' : '-$'}{Math.abs(legPnl).toFixed(2)}
                              <span className="block text-[9.5px] opacity-75">
                                {legInr >= 0 ? '+₹' : '-₹'}{Math.abs(legInr).toLocaleString('en-IN', { maximumFractionDigits: 0 })}
                              </span>
                            </td>
                            <td className="py-2 px-4 text-right text-slate-500">
                              Fee ${Math.abs(Number(leg.commission || 0)).toFixed(2)}
                            </td>
                            <td className="py-2 px-4 text-slate-500 text-[10px]">Leg #{lIdx + 1}</td>
                            <td className="py-2 px-4 text-right text-slate-500 text-[10.5px]">
                              {new Date(leg.closedAt || tr.closedAt).toLocaleString([], {
                                month: 'short',
                                day: 'numeric',
                                hour: '2-digit',
                                minute: '2-digit',
                              })}
                            </td>
                            <td className="py-2 px-4 text-right text-slate-500 text-[10.5px]">
                              {leg.reason || 'Option Leg Fill'}
                            </td>
                          </tr>
                        );
                      })}
                    </React.Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
          </>
          )}
        </div>
      )}
    </div>
  );
};


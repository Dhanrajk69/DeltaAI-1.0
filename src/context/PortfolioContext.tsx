import React, { createContext, useContext, useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { Position, ClosedTrade, TradeSentimentTag } from '../types';
import type {
  WalletAssetBalanceRow,
  TradeJournalMetadata,
  PortfolioTelemetryState,
  PortfolioContextType,
  HistoricalPnlData,
} from '../types/trading';
import {
  AUTHENTIC_DELTA_POSITIONS,
  DeltaWalletDiagnosticError,
  DeltaLiveWalletResponse,
  DeltaLivePositionsResponse,
  fetchDeltaAuthoritativeResync,
  fetchDeltaLiveWalletAndPositions,
  fetchDeltaTradeHistory,
  getStoredDeltaCredentials,
} from '../services/deltaExchangeService';
import { parseOptionSymbolExpiryUtcMs } from '../utils/optionsExpiryUtils';
import { computeReconciledDailyPnlSnapshot, collectReconciledClosedTrades } from '../utils/dailyPnlBucketing';
import { DEFAULT_USD_INR_RATE } from '../utils/frictionUtils';
import { matchesPositionIdentifier } from '../utils/positionMatcher';
import {
  POSITION_CLOSED_EVENT,
  PAPER_DATA_RESET_EVENT,
  isGlobalPositionSuppressed,
} from '../utils/modeStorage';
import {
  isOptionContractSymbol,
  resolveContractValue,
  isValidLiveMarkPrice,
  computePositionUnrealizedPnlUsd,
} from '../utils/optionPnlSanitizer';
import { authFetch } from '../services/firebaseClient';

export type { WalletAssetBalanceRow, TradeJournalMetadata, PortfolioTelemetryState, PortfolioContextType };

function isExpiredOptionPosition(p: any): boolean {
  if (!p) return false;
  const sym = String(p.product_symbol || p.rawSymbol || p.symbol || '').toUpperCase();
  const ctype = String(p.contract_type || '').toLowerCase();
  const isOpt = ctype === 'call_options' || ctype === 'put_options' || sym.startsWith('C-') || sym.startsWith('P-');
  if (!isOpt) return false;
  const expiryMs =
    typeof p.expiryTimestampUtc === 'number'
      ? p.expiryTimestampUtc
      : parseOptionSymbolExpiryUtcMs(sym);
  return expiryMs !== null && Date.now() >= expiryMs;
}



function getDefaultPortfolioState(): PortfolioContextType {
  return {
    sniperUnrealizedPnlUsd: 0,
    sniperUnrealizedPnlInr: 0,
    sniperRealizedPnlUsd: 0,
    sniperRealizedPnlInr: 0,

    optionsUnrealizedPnlUsd: 0,
    optionsUnrealizedPnlInr: 0,
    optionsRealizedPnlUsd: 0,
    optionsRealizedPnlInr: 0,

    basePositionsPnlUsd: 0,
    basePositionsPnlInr: 0,
    baseRealizedPnlUsd: 0,
    baseRealizedPnlInr: 0,

    totalPortfolioUnrealizedPnlUsd: 0,
    totalPortfolioUnrealizedPnlInr: 0,
    totalFeesAndCashflowsUsd: 0,
    totalFeesAndCashflowsInr: 0,
    totalPortfolioRealizedPnlUsd: 0,
    totalPortfolioRealizedPnlInr: 0,
    totalPortfolioNetPnlUsd: 0,
    totalPortfolioNetPnlInr: 0,

    totalEquity: 1000.0,
    walletBalance: 1000.0,
    availableMargin: 1000.0,
    availableBalance: 1000.0,
    marginUsed: 0.0,
    openPositionValueUsd: 0.0,
    walletBalances: [],
    walletLastUpdated: null,
    walletDiagnosticError: null,

    positions: [],
    openOrders: [],
    activeOpenPositionsCount: 0,
    totalUnrealizedPnl: 0.00,

    history: [],
    tradeJournalMap: {},

    usdInrRate: DEFAULT_USD_INR_RATE,
    netPnl30dUsd: 0,
    netPnl30dInr: 0,
    grossRealizedPnlUsd: 0,
    totalFeesUsd: 0,
    totalFills30d: 0,
    winRatePct: 0,
    todayReconciledRealizedUsd: 0,
    todayReconciledNetUsd: 0,
    todayReconciledFillsCount: 0,
    todayReconciledWins: 0,
    todayReconciledLosses: 0,
    todayReconciledBreakeven: 0,
    todayReconciledDateKey: '',
    historicalPnl: {
      ok: false,
      days: 30,
      summary: {
        totalRealizedPnlUsd: 0,
        totalFeesUsd: 0,
        totalFundingUsd: 0,
        netPnlUsd: 0,
        netPnlInr: 0,
        totalTrades: 0,
        wins: 0,
        losses: 0,
        winRatePct: 0,
        daysCount: 30,
        updatedAt: 0,
      },
      dailyBuckets: {},
      dailyBucketsIST: {},
      dailyBucketsUTC: {},
      closedTrades: [],
      updatedAt: 0,
      isLoading: false,
      error: null,
    },
    refreshPnl30d: async () => {},
    refreshHistoricalPnl: async () => {},

    setSniperPnl: () => {},
    setOptionsPnl: () => {},
    setBasePositionsPnl: () => {},
    setPositions: () => {},
    setOpenOrders: () => {},
    setHistory: () => {},
    setPortfolioBalances: () => {},
    refreshLiveWalletAndPositions: async () => null,
    refreshPositions: async () => [],
    refreshWallet: async () => null,
    syncNow: async () => {},
    isSyncingLive: false,
    updateTradeJournal: () => {},
    getTradeJournal: () => undefined,
    resetSniperPnl: () => {},
    resetOptionsPnl: () => {},
    setUsdInrRate: () => {},
    updatePositionStopLoss: () => {},
    positionMismatchWarning: null,
    clearPositionMismatchWarning: () => {},
  };
}

export const PortfolioContext = createContext<PortfolioContextType>(getDefaultPortfolioState());

export const PortfolioProvider: React.FC<{ children: React.ReactNode; initialRate?: number }> = ({
  children,
  initialRate = DEFAULT_USD_INR_RATE,
}) => {
  const [usdInrRate, setUsdInrRateState] = useState<number>(initialRate);
  const initialTradingMode: 'PAPER' | 'LIVE' =
    typeof window !== 'undefined' && window.localStorage.getItem('deltaai_trading_mode') === 'LIVE'
      ? 'LIVE'
      : 'PAPER';
  const [activeTradingMode, setActiveTradingMode] = useState<'PAPER' | 'LIVE'>(initialTradingMode);
  const tradingModeRef = useRef<'PAPER' | 'LIVE'>(initialTradingMode);
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleModeChange = (e: Event) => {
      const next = (e as CustomEvent)?.detail?.mode;
      if (next === 'LIVE' || next === 'PAPER') {
        tradingModeRef.current = next;
        setActiveTradingMode(next);
      }
    };
    window.addEventListener('delta:trading-mode-changed', handleModeChange);
    return () => window.removeEventListener('delta:trading-mode-changed', handleModeChange);
  }, []);

  // Raw USD values
  const [sniperUnrealizedPnlUsd, setSniperUnrealizedUsd] = useState<number>(0);
  const [sniperRealizedPnlUsd, setSniperRealizedUsd] = useState<number>(0);

  const [optionsUnrealizedPnlUsd, setOptionsUnrealizedUsd] = useState<number>(0);
  const [optionsRealizedPnlUsd, setOptionsRealizedUsd] = useState<number>(0);

  const [basePositionsPnlUsd, setBasePositionsUsd] = useState<number>(0);
  const [baseRealizedPnlUsd, setBaseRealizedUsd] = useState<number>(0);

  // Synchronized Margin & Equity Balances
  const [totalEquity, setTotalEquity] = useState<number>(1000.0);
  const [walletBalance, setWalletBalance] = useState<number>(1000.0);
  const [availableMargin, setAvailableMargin] = useState<number>(1000.0);
  const [availableBalance, setAvailableBalance] = useState<number>(1000.0);
  const [marginUsed, setMarginUsed] = useState<number>(0.0);
  const [openPositionValueUsd, setOpenPositionValueUsd] = useState<number>(0.0);
  const [walletBalances, setWalletBalances] = useState<WalletAssetBalanceRow[]>([]);
  const [walletLastUpdated, setWalletLastUpdated] = useState<number | null>(null);
  const [walletDiagnosticError, setWalletDiagnosticError] = useState<DeltaWalletDiagnosticError | null>(null);

  const [netPnl30dUsd, setNetPnl30dUsd] = useState<number>(0);
  const [netPnl30dInr, setNetPnl30dInr] = useState<number>(0);
  const [grossRealizedPnlUsd, setGrossRealizedPnlUsd] = useState<number>(0);
  const [totalFeesUsd, setTotalFeesUsd] = useState<number>(0);
  const [totalFills30d, setTotalFills30d] = useState<number>(0);
  const [winRatePct, setWinRatePct] = useState<number>(0);

  const [historicalPnl, setHistoricalPnl] = useState<HistoricalPnlData>({
    ok: false,
    days: 30,
    summary: {
      totalRealizedPnlUsd: 0,
      totalFeesUsd: 0,
      totalFundingUsd: 0,
      netPnlUsd: 0,
      netPnlInr: 0,
      totalTrades: 0,
      wins: 0,
      losses: 0,
      winRatePct: 0,
      daysCount: 30,
      updatedAt: 0,
    },
    dailyBuckets: {},
    dailyBucketsIST: {},
    dailyBucketsUTC: {},
    closedTrades: [],
    updatedAt: 0,
    isLoading: false,
    error: null,
  });

  const refreshHistoricalPnl = useCallback(async (force = false) => {
    queueMicrotask(() => {
      setHistoricalPnl((prev) => ({ ...prev, isLoading: true, error: null }));
    });
    try {
      const creds = getStoredDeltaCredentials();
      const headers: Record<string, string> = {};
      if (creds?.apiKey && creds?.apiSecret) {
        headers['x-delta-api-key'] = creds.apiKey;
        headers['x-delta-api-secret'] = creds.apiSecret;
      }
      const res = await authFetch(`/api/delta/pnl-30d?days=30${force ? '&force=true' : ''}`, {
        cache: 'no-store',
        headers,
      });
      if (res.ok) {
        const json = await res.json();
        if (json && json.ok) {
          const canonicalRate =
            Number.isFinite(Number(json.usdInrRate)) && Number(json.usdInrRate) > 50
              ? Number(json.usdInrRate)
              : DEFAULT_USD_INR_RATE;
          const resolvedNetUsd = Number(
            json.cumulativeNetPnl30dUsd ?? json.netPnl30dUsd ?? json.summary?.netPnlUsd ?? 0
          );
          const resolvedNetInr = Number(
            json.cumulativeNetPnl30dInr ??
              json.netPnl30dInr ??
              json.summary?.netPnlInr ??
              +(resolvedNetUsd * canonicalRate).toFixed(2)
          );

          queueMicrotask(() => {
            setUsdInrRateState(canonicalRate);
            setHistoricalPnl({
              ok: true,
              days: json.days || 30,
              summary: {
                ...(json.summary || {}),
                netPnlUsd: resolvedNetUsd,
                netPnlInr: resolvedNetInr,
              },
              dailyBuckets: json.dailyBuckets || json.dailyBucketsIST || {},
              dailyBucketsIST: json.dailyBucketsIST || json.dailyBuckets || {},
              dailyBucketsUTC: json.dailyBucketsUTC || json.dailyBuckets || {},
              closedTrades: Array.isArray(json.closedTrades) ? json.closedTrades : [],
              updatedAt: json.updatedAt || Date.now(),
              isLoading: false,
              error: null,
            });
            setNetPnl30dUsd(resolvedNetUsd);
            setNetPnl30dInr(resolvedNetInr);
            if (json.summary) {
              const sum = json.summary;
              setGrossRealizedPnlUsd(Number(sum.totalRealizedPnlUsd || 0));
              setTotalFeesUsd(Number(sum.totalFeesUsd || 0));
              setTotalFills30d(Number(sum.totalTrades || json.totalFills || 0));
              setWinRatePct(Number(sum.winRatePct || 0));
            }
            if (Array.isArray(json.closedTrades) && json.closedTrades.length > 0) {
              setHistoryState(json.closedTrades as ClosedTrade[]);
            }
          });
        } else {
          queueMicrotask(() => {
            setHistoricalPnl((prev) => ({ ...prev, isLoading: false, error: json?.error || 'Failed to fetch 30D PnL' }));
          });
        }
      } else {
        queueMicrotask(() => {
          setHistoricalPnl((prev) => ({ ...prev, isLoading: false, error: `HTTP ${res.status}` }));
        });
      }
    } catch (err: any) {
      queueMicrotask(() => {
        setHistoricalPnl((prev) => ({ ...prev, isLoading: false, error: err?.message || 'Network error' }));
      });
    }
  }, []);

  const refreshPnl30d = useCallback(async () => {
    await refreshHistoricalPnl(false);
  }, [refreshHistoricalPnl]);

  useEffect(() => {
    const t = setTimeout(() => {
      refreshHistoricalPnl(false);
    }, 0);
    const interval = setInterval(() => refreshHistoricalPnl(false), 45000);
    const handleSync = () => refreshHistoricalPnl(true);
    window.addEventListener('delta:full-history-synced', handleSync);
    window.addEventListener('delta:positions-reconciled', handleSync);
    return () => {
      clearTimeout(t);
      clearInterval(interval);
      window.removeEventListener('delta:full-history-synced', handleSync);
      window.removeEventListener('delta:positions-reconciled', handleSync);
    };
  }, [refreshHistoricalPnl]);

  const setUsdInrRate = useCallback((rate: number) => {
    if (rate > 0 && !isNaN(rate)) {
      setTimeout(() => {
        setUsdInrRateState(rate);
      }, 0);
    }
  }, []);

  const setPortfolioBalances = useCallback(
    (balances: {
      totalEquity: number;
      walletBalance?: number;
      availableMargin: number;
      availableBalance?: number;
      marginUsed?: number;
      openPositionValueUsd?: number;
      diagnosticError?: DeltaWalletDiagnosticError | null;
    }) => {
      const nextAvail = Number.isFinite(balances.availableMargin)
        ? +balances.availableMargin.toFixed(2)
        : Number.isFinite(balances.availableBalance)
        ? +(balances.availableBalance as number).toFixed(2)
        : 0;
      const nextBal = Number.isFinite(balances.availableBalance)
        ? +(balances.availableBalance as number).toFixed(2)
        : nextAvail;
      const nextEq = Number.isFinite(balances.totalEquity) ? +balances.totalEquity.toFixed(2) : nextAvail;
      const nextWalletBal = Number.isFinite(balances.walletBalance)
        ? +(balances.walletBalance as number).toFixed(2)
        : nextEq;
      const nextMargin = Number.isFinite(balances.marginUsed) ? +(balances.marginUsed as number).toFixed(2) : 0;
      const nextPosVal = Number.isFinite(balances.openPositionValueUsd)
        ? +(balances.openPositionValueUsd as number).toFixed(2)
        : 0;
      const nextDiag = balances.diagnosticError;

      setTimeout(() => {
        setAvailableMargin((prev) => (Math.abs(prev - nextAvail) < 0.001 ? prev : nextAvail));
        setAvailableBalance((prev) => (Math.abs(prev - nextBal) < 0.001 ? prev : nextBal));
        setTotalEquity((prev) => (Math.abs(prev - nextEq) < 0.001 ? prev : nextEq));
        setWalletBalance((prev) => (Math.abs(prev - nextWalletBal) < 0.001 ? prev : nextWalletBal));
        setMarginUsed((prev) => (Math.abs(prev - nextMargin) < 0.001 ? prev : nextMargin));
        setOpenPositionValueUsd((prev) => (Math.abs(prev - nextPosVal) < 0.001 ? prev : nextPosVal));
        if (nextDiag !== undefined) {
          setWalletDiagnosticError(nextDiag);
        }
      }, 0);
    },
    []
  );

  const setSniperPnl = useCallback((unrealizedUsd: number, realizedUsd?: number) => {
    setTimeout(() => {
      const cleanUnrealized = isNaN(unrealizedUsd) ? 0 : +unrealizedUsd.toFixed(2);
      setSniperUnrealizedUsd((prev) => (Math.abs(prev - cleanUnrealized) < 0.0001 ? prev : cleanUnrealized));
      if (realizedUsd !== undefined && !isNaN(realizedUsd)) {
        const cleanRealized = +realizedUsd.toFixed(2);
        setSniperRealizedUsd((prev) => (Math.abs(prev - cleanRealized) < 0.0001 ? prev : cleanRealized));
      }
    }, 0);
  }, []);

  const setOptionsPnl = useCallback((unrealizedUsd: number, realizedUsd?: number) => {
    setTimeout(() => {
      const cleanUnrealized = isNaN(unrealizedUsd) ? 0 : +unrealizedUsd.toFixed(4);
      setOptionsUnrealizedUsd((prev) => (Math.abs(prev - cleanUnrealized) < 0.0001 ? prev : cleanUnrealized));
      if (realizedUsd !== undefined && !isNaN(realizedUsd)) {
        const cleanRealized = +realizedUsd.toFixed(2);
        setOptionsRealizedUsd((prev) => (Math.abs(prev - cleanRealized) < 0.0001 ? prev : cleanRealized));
      }
    }, 0);
  }, []);

  const setBasePositionsPnl = useCallback((unrealizedUsd: number, realizedUsd?: number) => {
    setTimeout(() => {
      const cleanUnrealized = isNaN(unrealizedUsd) ? 0 : +unrealizedUsd.toFixed(2);
      setBasePositionsUsd((prev) => (Math.abs(prev - cleanUnrealized) < 0.0001 ? prev : cleanUnrealized));
      if (realizedUsd !== undefined && !isNaN(realizedUsd)) {
        const cleanRealized = +realizedUsd.toFixed(2);
        setBaseRealizedUsd((prev) => (Math.abs(prev - cleanRealized) < 0.0001 ? prev : cleanRealized));
      }
    }, 0);
  }, []);

  const resetSniperPnl = useCallback(() => {
    setTimeout(() => {
      setSniperUnrealizedUsd((prev) => (prev === 0 ? prev : 0));
    }, 0);
  }, []);

  const resetOptionsPnl = useCallback(() => {
    setTimeout(() => {
      setOptionsUnrealizedUsd((prev) => (prev === 0 ? prev : 0));
    }, 0);
  }, []);

  // Strict rule: NEVER hydrate active positions from cache or localStorage without live exchange validation
  const [positions, setPositionsState] = useState<Position[]>([]);
  const [positionMismatchWarning, setPositionMismatchWarning] = useState<string | null>(null);
  const mismatchTimerRef = useRef<NodeJS.Timeout | null>(null);

  const clearPositionMismatchWarning = useCallback(() => {
    if (mismatchTimerRef.current) clearTimeout(mismatchTimerRef.current);
    setPositionMismatchWarning(null);
  }, []);

  const [openOrders, setOpenOrdersState] = useState<any[]>([]);
  const [history, setHistoryState] = useState<ClosedTrade[]>([]);
  const positionsRef = useRef<Position[]>(positions);
  const historyRef = useRef<ClosedTrade[]>(history);
  const positionsRequestIdRef = useRef<number>(0);

  useEffect(() => {
    positionsRef.current = positions;
  }, [positions]);

  // Immediately purge closed positions from PortfolioContext when close/kill-switch finishes
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handlePositionClosed = () => {
      positionsRequestIdRef.current += 1;
      const mode: 'PAPER' | 'LIVE' = tradingModeRef.current === 'LIVE' ? 'LIVE' : 'PAPER';
      if (mode === 'LIVE') {
        const next = positionsRef.current.filter((p) => !isGlobalPositionSuppressed(p, 'LIVE'));
        if (next.length !== positionsRef.current.length) {
          positionsRef.current = next;
          setPositionsState(next);
        }
      } else {
        const next = positionsRef.current.filter((p) => !isGlobalPositionSuppressed(p, 'PAPER'));
        if (next.length !== positionsRef.current.length) {
          positionsRef.current = next;
          setPositionsState(next);
        }
      }
    };
    window.addEventListener(POSITION_CLOSED_EVENT, handlePositionClosed);
    return () => window.removeEventListener(POSITION_CLOSED_EVENT, handlePositionClosed);
  }, []);

  useEffect(() => {
    historyRef.current = history;
  }, [history]);

  // In-memory Trade Journal metadata mapping (never persisted to localStorage)
  const [tradeJournalMap, setTradeJournalMap] = useState<Record<string, TradeJournalMetadata>>({});

  // Strict boot purge: remove any legacy trading, position, order, fill, or PnL keys from localStorage
  useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      const legacyTradingKeys = [
        'delta_positions_v3',
        'delta_positions_v3_migrated',
        'delta_trade_journal_metadata_v1',
        'delta_sniper_active_trade_v1',
        'delta_active_sniper_trade',
        'delta_options_active_position_v1',
        'delta_active_options_strategy',
        'delta_sniper_closed_ex_sigs_v1',
        'delta_reconciled_closed_orders_v1',
        'delta_options_closed_ex_sigs_v1',
        'delta_rescue_circuit_breaker_v1',
        'delta_signal_history_v1',
        'delta_volatility_breach_history_v1',
      ];
      legacyTradingKeys.forEach((k) => window.localStorage.removeItem(k));
    } catch {}
  }, []);

  const setHistory = useCallback((updater: ClosedTrade[] | ((prev: ClosedTrade[]) => ClosedTrade[])) => {
    setHistoryState((prev: ClosedTrade[]) => {
      const next = typeof updater === 'function' ? updater(prev) : updater;
      let changed = next.length !== prev.length;
      const mapped = next.map((trade: ClosedTrade, idx: number) => {
        const journal = tradeJournalMap[trade.id];
        let resolved = trade;
        if (
          journal &&
          ((journal.notes !== undefined && journal.notes !== trade.notes) ||
            (journal.sentimentTag !== undefined && journal.sentimentTag !== trade.sentimentTag) ||
            (journal.tags !== undefined && journal.tags !== trade.tags) ||
            (journal.lessonLearned !== undefined && journal.lessonLearned !== trade.lessonLearned) ||
            (journal.journalUpdatedAt !== undefined && journal.journalUpdatedAt !== trade.journalUpdatedAt))
        ) {
          resolved = {
            ...trade,
            notes: journal.notes ?? trade.notes,
            sentimentTag: journal.sentimentTag ?? trade.sentimentTag,
            tags: journal.tags ?? trade.tags,
            lessonLearned: journal.lessonLearned ?? trade.lessonLearned,
            journalUpdatedAt: journal.journalUpdatedAt ?? trade.journalUpdatedAt,
          };
        }
        if (!changed && prev[idx] !== resolved) {
          changed = true;
        }
        return resolved;
      });
      return changed ? mapped : prev;
    });
  }, [tradeJournalMap]);

  const updateTradeJournal = useCallback(
    (
      tradeId: string,
      metadata: {
        notes?: string;
        sentimentTag?: TradeSentimentTag;
        tags?: string[];
        lessonLearned?: string;
      }
    ) => {
      setTradeJournalMap((prev: Record<string, TradeJournalMetadata>) => {
        const existing = prev[tradeId] || {};
        const updated: TradeJournalMetadata = {
          ...existing,
          ...metadata,
          journalUpdatedAt: Date.now(),
        };
        return { ...prev, [tradeId]: updated };
      });

      setHistoryState((prev: ClosedTrade[]) =>
        prev.map((trade: ClosedTrade) => {
          if (trade.id === tradeId) {
            return {
              ...trade,
              ...metadata,
              journalUpdatedAt: Date.now(),
            };
          }
          return trade;
        })
      );
    },
    []
  );

  const getTradeJournal = useCallback(
    (tradeId: string): TradeJournalMetadata | undefined => {
      return tradeJournalMap[tradeId];
    },
    [tradeJournalMap]
  );

  const setPositions = useCallback((updater: Position[] | ((prev: Position[]) => Position[])) => {
    setPositionsState((prev: Position[]) => {
      const rawNext = typeof updater === 'function' ? updater(prev) : updater;
      const next = Array.isArray(rawNext) ? rawNext.filter((p) => !isExpiredOptionPosition(p)) : [];
      if (
        prev.length === next.length &&
        prev.every((item, idx) => item === next[idx])
      ) {
        return prev;
      }
      return next;
    });
  }, []);

  const setOpenOrders = useCallback((updater: any[] | ((prev: any[]) => any[])) => {
    setOpenOrdersState(updater);
  }, []);

  const updatePositionStopLoss = useCallback((posIdOrSymbol: string, newStopLoss: number) => {
    setPositionsState((prev) =>
      prev.map((p) => {
        if (!matchesPositionIdentifier(p, posIdOrSymbol)) return p;
        const prevSl = Number(p.stopLoss || 0);
        const monotonicSl =
          prevSl > 0
            ? p.side === 'SHORT'
              ? Math.min(prevSl, newStopLoss)
              : Math.max(prevSl, newStopLoss)
            : newStopLoss;
        return { ...p, stopLoss: +monotonicSl.toFixed(2), exchangeStopLoss: +monotonicSl.toFixed(2) };
      })
    );
  }, []);

  const [isSyncingLive, setIsSyncingLive] = useState<boolean>(false);
  const hasCachedLiveWalletRef = useRef(false);
  const walletLastUpdatedRef = useRef(0);
  const consecutiveFailuresRef = useRef(0);

  const refreshLiveWalletAndPositions = useCallback(
    async (
      creds?: { apiKey?: string; apiSecret?: string; environment?: 'PROD' | 'TESTNET' } | null,
      options?: { forceRefresh?: boolean }
    ): Promise<{
      walletResponse: DeltaLiveWalletResponse;
      positionsResponse: DeltaLivePositionsResponse;
    } | null> => {
      const effectiveCreds =
        creds && creds.apiKey && creds.apiSecret ? creds : getStoredDeltaCredentials();

      const reqId = ++positionsRequestIdRef.current;
      setIsSyncingLive(true);
      try {
        const result = await fetchDeltaLiveWalletAndPositions(effectiveCreds, options);
        const { walletResponse, positionsResponse } = result;

        if (walletResponse.status === 'success' && walletResponse.wallet) {
          const w = walletResponse.wallet as any;
          const nextEq = Number(w.netEquityUsd ?? w.totalEquity ?? 0);
          const nextAvail = Number(w.availableMarginUsd ?? w.availableMargin ?? 0);
          const nextBal = Number(w.walletBalanceUsd ?? w.walletBalance ?? nextEq);
          const hasRows = Array.isArray(w.balances) && w.balances.length > 0;

          if (hasRows || nextEq > 0 || nextAvail > 0) {
            hasCachedLiveWalletRef.current = true;
            const syncedTs = Number(w.timestamp) > 0 ? Number(w.timestamp) : Date.now();
            walletLastUpdatedRef.current = syncedTs;
            setAvailableMargin(nextAvail);
            setAvailableBalance(Number(w.availableBalance ?? nextAvail));
            setTotalEquity(nextEq);
            setWalletBalance(nextBal);
            setMarginUsed(Number(w.marginUsed ?? 0));
            setOpenPositionValueUsd(Number(w.openPositionValueUsd ?? 0));
            if (hasRows) {
              setWalletBalances(w.balances);
            }
            setWalletLastUpdated(syncedTs);
          }
          consecutiveFailuresRef.current = 0;
          setWalletDiagnosticError(null);
          if (typeof w.usdInrRate === 'number' && w.usdInrRate > 0) {
            setUsdInrRateState(w.usdInrRate);
          }
        } else if (walletResponse.diagnosticError && walletResponse.diagnosticError.code !== 'MISSING_API_CREDENTIALS') {
          consecutiveFailuresRef.current += 1;
          const isRateLimited429 = walletResponse.diagnosticError.code === 'HTTP_429_RATE_LIMITED';
          const cacheAgeMs =
            walletLastUpdatedRef.current > 0
              ? Math.max(0, Date.now() - walletLastUpdatedRef.current)
              : Infinity;
          const suppress429 =
            isRateLimited429 && hasCachedLiveWalletRef.current && cacheAgeMs <= 120_000;
          if (!suppress429 && (!hasCachedLiveWalletRef.current || consecutiveFailuresRef.current >= 3)) {
            setWalletDiagnosticError(walletResponse.diagnosticError);
          }
        }

        if (reqId !== positionsRequestIdRef.current) {
          return result;
        }
        if (tradingModeRef.current === 'LIVE' && positionsResponse.status === 'success' && Array.isArray(positionsResponse.positions)) {
          const activeOnly = positionsResponse.positions.filter(
            (p) =>
              !isExpiredOptionPosition(p) &&
              !isGlobalPositionSuppressed(p, 'LIVE') &&
              Math.abs(Number(p.size || (p as any).contracts || 0)) > 0
          );

          const prevPositions = positionsRef.current;
          const normSym = (s?: string) => String(s || '').toUpperCase().trim();
          const closedPositions = prevPositions.filter((prevPos) => {
            const prevSym = normSym(prevPos.product_symbol || prevPos.rawSymbol || prevPos.symbol);
            const match = activeOnly.find((active) => {
              const activeSym = normSym(active.product_symbol || active.rawSymbol || active.symbol);
              return (
                (active.id && prevPos.id && active.id === prevPos.id) ||
                (activeSym && prevSym && activeSym === prevSym)
              );
            });
            return !match || Math.abs(Number(match.size || (match as any).contracts || 0)) === 0;
          });

          positionsRef.current = activeOnly;
          setPositionsState(activeOnly);

          if (closedPositions.length > 0) {
            const closedSyms = closedPositions.map((p) => p.rawSymbol || p.symbol).join(', ');
            const mismatchAlertText =
              `Position mismatch resolved: Delta Exchange India reported [${closedSyms}] closed (size === 0). Purged from in-memory state.`;
            console.warn(`[Delta Reconciliation Mismatch] ${mismatchAlertText}`);
            setPositionMismatchWarning(mismatchAlertText);
            if (mismatchTimerRef.current) clearTimeout(mismatchTimerRef.current);
            mismatchTimerRef.current = setTimeout(() => {
              setPositionMismatchWarning(null);
            }, 10000);

            if (activeOnly.length === 0) {
              setSniperUnrealizedUsd(0);
              setOptionsUnrealizedUsd(0);
            }

            closedPositions.forEach((pos) => {
              const sym = pos.rawSymbol || pos.symbol;
              authFetch('/api/delta/purge-stale-positions', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ symbol: sym }),
              }).catch(() => {});
            });

            if (typeof window !== 'undefined') {
              window.dispatchEvent(
                new CustomEvent('delta:position-mismatch-detected', {
                  detail: {
                    closedPositions,
                    message: mismatchAlertText,
                  },
                })
              );
            }

            // Reconcile each closed position via /api/delta/reconcile-closed-position to cancel lingering brackets & fetch exact /v2/fills PnL
            closedPositions.forEach((pos) => {
              const reqHeaders: Record<string, string> = {
                'Content-Type': 'application/json',
              };
              if (effectiveCreds?.apiKey && effectiveCreds?.apiSecret) {
                reqHeaders['x-delta-api-key'] = effectiveCreds.apiKey;
                reqHeaders['x-delta-api-secret'] = effectiveCreds.apiSecret;
              }
              authFetch('/api/delta/reconcile-closed-position', {
                method: 'POST',
                headers: reqHeaders,
                body: JSON.stringify({
                  symbol: pos.rawSymbol || pos.symbol,
                  productId: pos.product_id,
                  entryPrice: pos.entryPrice,
                  openedAt: pos.openedAt,
                  fallbackPnlUsd: pos.unrealisedPnl || 0,
                  side: pos.side,
                  size: pos.size,
                  cancelOpenBrackets: true,
                }),
                cache: 'no-store',
              })
                .then((r) => (r.ok ? r.json() : null))
                .then((rec) => {
                  if (rec?.success && rec?.closedTrade) {
                    const targetId = rec.closedTrade.id;
                    const without = historyRef.current.filter((t) => t.id !== targetId);
                    const nextList = [rec.closedTrade, ...without];
                    const realizedSum = +nextList.reduce((s, item) => s + Number(item.realisedPnl || 0), 0).toFixed(2);
                    historyRef.current = nextList;
                    setHistoryState(nextList);
                    setBaseRealizedUsd(realizedSum);
                  }
                })
                .catch(() => {});
            });
          }

          if (typeof window !== 'undefined') {
            try {
              window.dispatchEvent(
                new CustomEvent('delta:positions-reconciled', {
                  detail: {
                    activePositions: activeOnly,
                    closedPositions,
                  },
                })
              );
            } catch {}
          }
        }

        return result;
      } catch (err: any) {
        consecutiveFailuresRef.current += 1;
        if (!hasCachedLiveWalletRef.current || consecutiveFailuresRef.current >= 3) {
          const diag: DeltaWalletDiagnosticError = {
            code: 'NETWORK_ERROR',
            message: err?.message || 'Failed to reach /api/delta/wallet',
            timestamp: Date.now(),
          };
          setWalletDiagnosticError(diag);
        }
        return null;
      } finally {
        setIsSyncingLive(false);
      }
    },
    []
  );

  const isSyncingInFlightRef = useRef(false);
  const optionConsecutiveZeroChecksRef = useRef<Map<string, number>>(new Map());

  // Full Authoritative REST Resync (/v2/positions/margined, /v2/orders?state=open, /v2/fills, /v2/wallet/balances)
  // Overwrites in-memory positions, openOrders, fills history, realized PnL, and wallet cleanly on mount & WS reconnect
  const resyncAuthoritativeState = useCallback(async () => {
    if (tradingModeRef.current !== 'LIVE') return;
    if (isSyncingInFlightRef.current) return;
    isSyncingInFlightRef.current = true;
    const creds = getStoredDeltaCredentials();
    setIsSyncingLive(true);
    try {
      const snapshot = await fetchDeltaAuthoritativeResync(creds);
      if (!snapshot || !snapshot.authenticated || !snapshot.success) {
        consecutiveFailuresRef.current += 1;
        if (consecutiveFailuresRef.current >= 3) {
          await refreshLiveWalletAndPositions(creds);
        }
        return;
      }
      consecutiveFailuresRef.current = 0;

      if (snapshot.wallet) {
        const w = snapshot.wallet;
        const nextEq = Number(w.netEquityUsd ?? w.totalEquity ?? 0);
        const nextAvail = Number(w.availableMarginUsd ?? w.availableMargin ?? 0);
        const nextBal = Number(w.walletBalanceUsd ?? w.walletBalance ?? nextEq);
        const hasRows = Array.isArray(w.balances) && w.balances.length > 0;

        if (hasRows || nextEq > 0 || nextAvail > 0) {
          hasCachedLiveWalletRef.current = true;
          setAvailableMargin(nextAvail);
          setAvailableBalance(Number(w.availableBalance ?? nextAvail));
          setTotalEquity(nextEq);
          setWalletBalance(nextBal);
          setMarginUsed(Number(w.marginUsed ?? 0));
          setOpenPositionValueUsd(Number(w.openPositionValueUsd ?? 0));
          if (hasRows) {
            setWalletBalances(w.balances);
          }
          setWalletLastUpdated(Date.now());
        }
      }
      if (snapshot.diagnosticError && snapshot.diagnosticError.code !== 'MISSING_API_CREDENTIALS') {
        consecutiveFailuresRef.current += 1;
        if (!hasCachedLiveWalletRef.current || consecutiveFailuresRef.current >= 3) {
          setWalletDiagnosticError(snapshot.diagnosticError);
        }
      } else if (snapshot.wallet) {
        setWalletDiagnosticError(null);
      }

      if (typeof snapshot.usdInrRate === 'number' && snapshot.usdInrRate > 0) {
        setUsdInrRateState(snapshot.usdInrRate);
      }

      const activeOnly = (Array.isArray(snapshot.positions) ? snapshot.positions : []).filter(
        (p) => !isExpiredOptionPosition(p) && Math.abs(Number(p.size || (p as any).contracts || 0)) > 0
      );

      // Overwrite open orders cleanly and log if stale orders were purged
      const freshOpenOrders = Array.isArray(snapshot.openOrders) ? snapshot.openOrders : [];
      setOpenOrdersState((prevOrders) => {
        if (prevOrders.length > 0) {
          const freshIds = new Set(freshOpenOrders.map((o: any) => String(o.id ?? o.order_id)));
          const purgedOrders = prevOrders.filter((o: any) => !freshIds.has(String(o.id ?? o.order_id)));
          if (purgedOrders.length > 0) {
            console.warn(
              `[Delta Order Mismatch] Purged ${purgedOrders.length} omitted/closed order(s) during authoritative resync.`
            );
          }
        }
        return freshOpenOrders;
      });

      // Overwrite fills & Booked Profit (Realized P&L) cleanly from Delta Exchange /v2/fills + /v2/orders/history
      let mappedFills: ClosedTrade[] = Array.isArray(snapshot.fills)
        ? (snapshot.fills as ClosedTrade[])
        : [];
      if (mappedFills.length === 0) {
        const directHistory = await fetchDeltaTradeHistory(creds, 'LIVE').catch(() => null);
        if (directHistory && directHistory.success && Array.isArray(directHistory.tradeHistory) && directHistory.tradeHistory.length > 0) {
          mappedFills = directHistory.tradeHistory as ClosedTrade[];
        }
      }
      mappedFills = mappedFills
        .filter((f: any) => f && f.mode !== 'PAPER' && f.source !== 'PAPER_SIM')
        .map((f) => ({ ...f, mode: 'LIVE' as const }));
      if (mappedFills.length > 0) {
        setHistoryState(mappedFills);
        const totalBookedUsd = +mappedFills
          .reduce((sum, f) => sum + Number(f.realisedPnl || 0), 0)
          .toFixed(2);
        setBaseRealizedUsd(totalBookedUsd);
        if (typeof window !== 'undefined') {
          window.dispatchEvent(
            new CustomEvent('delta:full-history-synced', {
              detail: {
                mode: 'LIVE',
                tradeHistory: mappedFills,
                pairedTradesCount: mappedFills.length,
                warehouseAddedCount: 0,
              },
            })
          );
        }
      }

      // Reconcile & overwrite open positions cleanly (outside state updater to prevent setState-in-render)
      // For option symbols (P-BTC-..., C-BTC-..., P-ETH-..., C-ETH-...), enforce 20-second post-fill grace period
      // and require 3 consecutive confirmed 0-size checks before marking an option leg closed.
      const OPTION_SYM_RE = /^(?:C|P)-[A-Z0-9]+-/i;
      const OPTION_GRACE_MS = 20_000;
      const OPTION_CONSECUTIVE_ZEROS = 3;
      const nowReconcileMs = Date.now();
      const prevPositions = positionsRef.current;
      const normSym = (s?: string) => String(s || '').toUpperCase().trim();
      const retainedGraceOptions: Position[] = [];

      const closedPositions = prevPositions.filter((prevPos) => {
        const prevSym = normSym(prevPos.product_symbol || prevPos.rawSymbol || prevPos.symbol);
        const match = activeOnly.find((active) => {
          const activeSym = normSym(active.product_symbol || active.rawSymbol || active.symbol);
          return (
            (active.id && prevPos.id && active.id === prevPos.id) ||
            (activeSym && prevSym && activeSym === prevSym)
          );
        });
        const isStillOpen = Boolean(match && Math.abs(Number(match.size || (match as any).contracts || 0)) > 0);
        if (isStillOpen) {
          if (prevSym) optionConsecutiveZeroChecksRef.current.delete(prevSym);
          return false;
        }

        const isOptionPos =
          OPTION_SYM_RE.test(prevSym) ||
          String((prevPos as any).contract_type || '').toLowerCase().includes('option');
        if (isOptionPos && prevSym) {
          const openedAtMs = Number(prevPos.openedAt || 0);
          if (openedAtMs > 0 && nowReconcileMs - openedAtMs < OPTION_GRACE_MS) {
            optionConsecutiveZeroChecksRef.current.delete(prevSym);
            retainedGraceOptions.push(prevPos);
            return false;
          }
          const nextMissingCount = (optionConsecutiveZeroChecksRef.current.get(prevSym) || 0) + 1;
          if (nextMissingCount < OPTION_CONSECUTIVE_ZEROS) {
            optionConsecutiveZeroChecksRef.current.set(prevSym, nextMissingCount);
            retainedGraceOptions.push(prevPos);
            return false;
          }
          optionConsecutiveZeroChecksRef.current.delete(prevSym);
        }
        return true;
      });

      const mergedActiveOnly = (
        retainedGraceOptions.length > 0 ? [...activeOnly, ...retainedGraceOptions] : activeOnly
      ).filter((p) => !isGlobalPositionSuppressed(p, 'LIVE'));
      positionsRef.current = mergedActiveOnly;
      setPositionsState(mergedActiveOnly);

      if (closedPositions.length > 0) {
        const closedSyms = closedPositions.map((p) => p.rawSymbol || p.symbol).join(', ');
        const mismatchMsg = `Position mismatch resolved: Delta Exchange India reported [${closedSyms}] closed/omitted. Purged immediately.`;
        console.warn(`[Delta Reconciliation Mismatch] ${mismatchMsg}`);
        setPositionMismatchWarning(mismatchMsg);
        if (mismatchTimerRef.current) clearTimeout(mismatchTimerRef.current);
        mismatchTimerRef.current = setTimeout(() => setPositionMismatchWarning(null), 10000);

        if (activeOnly.length === 0) {
          setSniperUnrealizedUsd(0);
          setOptionsUnrealizedUsd(0);
        }

        if (typeof window !== 'undefined') {
          window.dispatchEvent(
            new CustomEvent('delta:position-mismatch-detected', {
              detail: { closedPositions, message: mismatchMsg },
            })
          );
        }
      } else if (activeOnly.length === 0) {
        setSniperUnrealizedUsd(0);
        setOptionsUnrealizedUsd(0);
      }

      if (typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent('delta:positions-reconciled', {
            detail: { activePositions: activeOnly, closedPositions },
          })
        );
      }
    } catch (err: any) {
      consecutiveFailuresRef.current += 1;
    } finally {
      isSyncingInFlightRef.current = false;
      setIsSyncingLive(false);
    }
  }, [refreshLiveWalletAndPositions]);

  // WebSocket-first live updates; background REST reconciliation spaced every 15 seconds (manual Sync Now remains instant)
  useEffect(() => {
    const t = setTimeout(() => {
      void resyncAuthoritativeState();
    }, 0);
    const timer = setInterval(() => {
      void resyncAuthoritativeState();
    }, 15000);
    return () => {
      clearTimeout(t);
      clearInterval(timer);
    };
  }, [resyncAuthoritativeState]);

  // Real-time WebSocket stream handlers (wss://socket.india.delta.exchange) + full REST resync on WS reconnect
  useEffect(() => {
    const handleWsReconnectResync = () => {
      void resyncAuthoritativeState();
    };

    const handleWsPositions = (e: any) => {
      if (tradingModeRef.current !== 'LIVE') return;
      const payload = e?.detail;
      if (!payload) return;
      const items = Array.isArray(payload.result)
        ? payload.result
        : Array.isArray(payload.positions)
        ? payload.positions
        : payload.symbol || payload.product_symbol || payload.product_id
        ? [payload]
        : [];

      if (items.length === 0) return;

      const next = [...positionsRef.current];
      const newlyClosed: Position[] = [];
      const norm = (s?: string) => String(s || '').toUpperCase().trim();

      for (const raw of items) {
        const rawSym = norm(raw.product_symbol || raw.symbol);
        const prodId = raw.product_id ? Number(raw.product_id) : undefined;
        const signedContracts = Number(raw.size ?? 0);

        const matchIdx = next.findIndex((p) => {
          const pSym = norm(p.product_symbol || p.rawSymbol || p.symbol);
          return (prodId && p.product_id === prodId) || (rawSym && (pSym === rawSym || pSym === `${rawSym}T`));
        });

        if (!Number.isFinite(signedContracts) || Math.abs(signedContracts) === 0 || raw.action === 'delete') {
          if (matchIdx !== -1) {
            const removed = next[matchIdx];
            newlyClosed.push(removed);
            next.splice(matchIdx, 1);
            console.warn(
              `[Delta WS Position Closed] ${rawSym || removed.symbol} reported size === 0 on WebSocket. Purged immediately.`
            );
          }
        } else {
          const isOpt = isOptionContractSymbol(rawSym, raw.contract_type ?? raw.product?.contract_type);
          const rawCVal =
            raw.product?.contract_value ??
            raw.contract_value ??
            (matchIdx !== -1 ? next[matchIdx].contractValue : undefined);
          const cVal = resolveContractValue(rawSym, rawCVal, raw.contract_type ?? raw.product?.contract_type);
          const absContracts = Math.abs(signedContracts);
          const coinSize = isOpt ? absContracts : +(absContracts * cVal).toFixed(6);
          const side: 'LONG' | 'SHORT' = signedContracts < 0 ? 'SHORT' : 'LONG';
          const entryPx = Number(raw.entry_price ?? (matchIdx !== -1 ? next[matchIdx].entryPrice : 0));
          const prevMarkPx = matchIdx !== -1 ? Number(next[matchIdx].markPrice || 0) : 0;
          const incomingMarkPx = Number(raw.mark_price ?? 0);
          const markPx = isValidLiveMarkPrice(incomingMarkPx, prevMarkPx > 0 ? prevMarkPx : undefined)
            ? incomingMarkPx
            : prevMarkPx > 0
            ? prevMarkPx
            : entryPx;
          const uPnl =
            entryPx > 0 && markPx > 0
              ? computePositionUnrealizedPnlUsd({
                  entryPrice: entryPx,
                  markPrice: markPx,
                  side,
                  size: coinSize,
                  signedSize: signedContracts,
                  contracts: absContracts,
                  contractValue: cVal,
                  productContractValue: raw.product?.contract_value ?? raw.contract_value,
                  symbol: rawSym,
                  contractType: raw.contract_type ?? raw.product?.contract_type,
                }).unrealizedPnlUsd
              : raw.unrealized_pnl !== undefined && Number.isFinite(Number(raw.unrealized_pnl))
              ? Number(raw.unrealized_pnl)
              : 0;

          const updatedPos: Position = {
            ...(matchIdx !== -1 ? next[matchIdx] : ({} as Position)),
            id: prodId ? String(prodId) : rawSym,
            product_id: prodId,
            symbol: isOpt ? rawSym : rawSym.endsWith('USD') ? `${rawSym}T` : rawSym,
            rawSymbol: rawSym,
            product_symbol: rawSym,
            contract_type: isOpt
              ? rawSym.startsWith('C-')
                ? 'call_options'
                : 'put_options'
              : 'perpetual_futures',
            side,
            size: coinSize,
            signedSize: signedContracts,
            contracts: absContracts,
            contractValue: cVal,
            entryPrice: entryPx,
            entry_price: entryPx,
            markPrice: markPx,
            mark_price: markPx,
            liquidationPrice: Number(raw.liquidation_price ?? (matchIdx !== -1 ? next[matchIdx].liquidationPrice : 0)),
            leverage: Number(raw.leverage ?? (matchIdx !== -1 ? next[matchIdx].leverage : 10)),
            margin: Number(raw.margin ?? (matchIdx !== -1 ? next[matchIdx].margin : 0)),
            unrealisedPnl: +uPnl.toFixed(4),
            unrealized_pnl: +uPnl.toFixed(4),
            unrealisedPnlPercent:
              Number(raw.margin || 0) > 0 ? +((uPnl / Number(raw.margin)) * 100).toFixed(2) : 0,
            openedAt: matchIdx !== -1 ? next[matchIdx].openedAt : Date.now(),
            strategy: matchIdx !== -1 ? next[matchIdx].strategy : 'Delta Exchange Live',
            mode: 'LIVE',
          };

          if (matchIdx !== -1) {
            next[matchIdx] = updatedPos;
          } else {
            next.push(updatedPos);
          }
        }
      }

      positionsRef.current = next;
      setPositionsState(next);

      if (newlyClosed.length > 0) {
        if (next.length === 0) {
          setSniperUnrealizedUsd(0);
          setOptionsUnrealizedUsd(0);
        }
        if (typeof window !== 'undefined') {
          window.dispatchEvent(
            new CustomEvent('delta:position-mismatch-detected', {
              detail: {
                closedPositions: newlyClosed,
                message: 'Position closed on Delta Exchange India (WebSocket size === 0).',
              },
            })
          );
          window.dispatchEvent(
            new CustomEvent('delta:positions-reconciled', {
              detail: { activePositions: next, closedPositions: newlyClosed },
            })
          );
        }
        void resyncAuthoritativeState();
      }
    };

    const handleWsOrders = (e: any) => {
      const payload = e?.detail;
      if (!payload) return;
      const items = Array.isArray(payload.result)
        ? payload.result
        : payload.id || payload.order_id
        ? [payload]
        : [];
      if (items.length === 0) return;

      setOpenOrdersState((prev) => {
        let next = [...prev];
        for (const ord of items) {
          const idStr = String(ord.id ?? ord.order_id ?? '');
          if (!idStr) continue;
          const st = String(ord.state || '').toLowerCase();
          const isOpen = st === 'open' || st === 'pending';
          const idx = next.findIndex((o) => String(o.id ?? o.order_id) === idStr);
          if (!isOpen || ord.action === 'delete') {
            if (idx !== -1) next.splice(idx, 1);
          } else if (idx !== -1) {
            next[idx] = { ...next[idx], ...ord };
          } else {
            next.unshift(ord);
          }
        }
        return next;
      });
    };

    const handleWsUserTrades = () => {
      // Immediately resync fills, realized P&L, and positions on any live execution fill
      void resyncAuthoritativeState();
    };

    const handleWsMargins = (e: any) => {
      const m = e?.detail;
      if (!m) return;
      const avail = Number(m.available_balance ?? m.availableMarginUsd);
      const bal = Number(m.balance ?? m.walletBalanceUsd);
      const posMargin = Number(m.position_margin ?? m.order_margin);
      if (Number.isFinite(avail) && avail >= 0) {
        setAvailableMargin(+avail.toFixed(2));
        setAvailableBalance(+avail.toFixed(2));
      }
      if (Number.isFinite(bal) && bal >= 0) {
        setWalletBalance(+bal.toFixed(2));
      }
      if (Number.isFinite(posMargin) && posMargin >= 0) {
        setMarginUsed(+posMargin.toFixed(2));
      }
    };

    // Live tick-by-tick mark-to-market unrealized P&L recalculation across BOTH perpetuals & options
    const handleLiveTickMarkUpdate = (e: any) => {
      const d = e?.detail;
      const tickMark = Number(d?.markPrice);
      if (!d || !d.symbol || !Number.isFinite(tickMark) || tickMark <= 0) return;
      const tickSym = String(d.symbol).toUpperCase().trim();

      setPositionsState((prev) => {
        if (prev.length === 0) return prev;
        let mutated = false;
        const updated = prev.map((p) => {
          const pSym = String(p.product_symbol || p.rawSymbol || p.symbol || '').toUpperCase().trim();
          const canonicalPSym = pSym.endsWith('USD') ? `${pSym}T` : pSym;
          if (pSym !== tickSym && canonicalPSym !== tickSym && p.symbol?.toUpperCase() !== tickSym) {
            return p;
          }
          const prevMark = Number(p.markPrice ?? p.mark_price ?? 0);
          // Reject <=0, NaN, or >80% single-tick mark_price spikes for BOTH perpetuals and options
          if (!isValidLiveMarkPrice(tickMark, prevMark > 0 ? prevMark : undefined)) {
            return p;
          }
          if (Math.abs(prevMark - tickMark) < 0.0001) return p;
          mutated = true;

          const entryPx = Number(p.entry_price ?? p.entryPrice ?? 0);
          const pnlCalc = computePositionUnrealizedPnlUsd({
            entryPrice: entryPx,
            markPrice: tickMark,
            side: p.side,
            size: p.size,
            signedSize: p.signedSize,
            contracts: p.contracts,
            contractValue: d.contractValue ?? d.contract_value ?? p.contractValue,
            productContractValue: (p as any).product?.contract_value,
            symbol: pSym,
            contractType: p.contract_type,
          });
          const nextUpnl = entryPx > 0 ? pnlCalc.unrealizedPnlUsd : p.unrealisedPnl || 0;
          const nextUpnlPct = p.margin > 0 ? +((nextUpnl / p.margin) * 100).toFixed(2) : p.unrealisedPnlPercent;
          return {
            ...p,
            contractValue: pnlCalc.contractValue,
            markPrice: tickMark,
            mark_price: tickMark,
            unrealisedPnl: nextUpnl,
            unrealized_pnl: nextUpnl,
            unrealisedPnlPercent: nextUpnlPct,
          };
        });
        return mutated ? updated : prev;
      });
    };

    window.addEventListener('delta:ws-reconnected-resync', handleWsReconnectResync);
    window.addEventListener('delta:ws-positions', handleWsPositions);
    window.addEventListener('delta:ws-orders', handleWsOrders);
    window.addEventListener('delta:ws-user-trades', handleWsUserTrades);
    window.addEventListener('delta:ws-margins', handleWsMargins);
    window.addEventListener('delta:ws-ticker', handleLiveTickMarkUpdate);
    window.addEventListener('delta:ws-option-ticker', handleLiveTickMarkUpdate);

    return () => {
      window.removeEventListener('delta:ws-reconnected-resync', handleWsReconnectResync);
      window.removeEventListener('delta:ws-positions', handleWsPositions);
      window.removeEventListener('delta:ws-orders', handleWsOrders);
      window.removeEventListener('delta:ws-user-trades', handleWsUserTrades);
      window.removeEventListener('delta:ws-margins', handleWsMargins);
      window.removeEventListener('delta:ws-ticker', handleLiveTickMarkUpdate);
      window.removeEventListener('delta:ws-option-ticker', handleLiveTickMarkUpdate);
    };
  }, [resyncAuthoritativeState]);

  // Immediate Ratchet Breakeven / Exchange-Confirmed Stop-Loss update listener
  useEffect(() => {
    const handleSlUpdate = (e: any) => {
      const sym = e?.detail?.symbol;
      const newSl = e?.detail?.confirmedStopLoss ?? e?.detail?.newStopLoss ?? e?.detail?.lockedStopLoss;
      if (sym && typeof newSl === 'number' && Number.isFinite(newSl) && newSl > 0) {
        updatePositionStopLoss(sym, newSl);
      }
    };
    const handleModeSwitch = () => {
      setHistoryState([]);
      setSniperUnrealizedUsd(0);
      setSniperRealizedUsd(0);
      setOptionsUnrealizedUsd(0);
      setOptionsRealizedUsd(0);
      setBasePositionsUsd(0);
      setBaseRealizedUsd(0);
    };
    const handlePaperDataReset = () => {
      if (tradingModeRef.current !== 'PAPER') return;
      positionsRef.current = [];
      setPositionsState([]);
      setOpenOrdersState([]);
      setHistoryState([]);
      setSniperUnrealizedUsd(0);
      setSniperRealizedUsd(0);
      setOptionsUnrealizedUsd(0);
      setOptionsRealizedUsd(0);
      setBasePositionsUsd(0);
      setBaseRealizedUsd(0);
      setTotalEquity(1000.0);
      setWalletBalance(1000.0);
      setAvailableMargin(1000.0);
      setAvailableBalance(1000.0);
      setMarginUsed(0.0);
      setOpenPositionValueUsd(0.0);
    };
    window.addEventListener('delta:update-position-sl', handleSlUpdate);
    window.addEventListener('delta:sl-ratchet-synced', handleSlUpdate);
    window.addEventListener('delta:trading-mode-changed', handleModeSwitch);
    window.addEventListener(PAPER_DATA_RESET_EVENT, handlePaperDataReset);
    return () => {
      window.removeEventListener('delta:update-position-sl', handleSlUpdate);
      window.removeEventListener('delta:sl-ratchet-synced', handleSlUpdate);
      window.removeEventListener('delta:trading-mode-changed', handleModeSwitch);
      window.removeEventListener(PAPER_DATA_RESET_EVENT, handlePaperDataReset);
    };
  }, [updatePositionStopLoss]);

  const syncNow = useCallback(async () => {
    await resyncAuthoritativeState();
  }, [resyncAuthoritativeState]);

  const refreshPositions = useCallback(
    async (
      creds?: { apiKey?: string; apiSecret?: string; environment?: 'PROD' | 'TESTNET' } | null
    ): Promise<Position[]> => {
      const res = await refreshLiveWalletAndPositions(creds);
      return res?.positionsResponse?.positions || [];
    },
    [refreshLiveWalletAndPositions]
  );

  const refreshWallet = useCallback(
    async (
      creds?: { apiKey?: string; apiSecret?: string; environment?: 'PROD' | 'TESTNET' } | null
    ): Promise<DeltaLiveWalletResponse | null> => {
      const res = await refreshLiveWalletAndPositions(creds);
      return res?.walletResponse || null;
    },
    [refreshLiveWalletAndPositions]
  );

  // Separate live option contracts (call_options / put_options) from futures positions
  const liveOptionPositions = useMemo(
    () =>
      positions.filter((p) => {
        const sym = String(p.rawSymbol || p.symbol || '').toUpperCase();
        return (
          p.contract_type === 'call_options' ||
          p.contract_type === 'put_options' ||
          sym.startsWith('C-') ||
          sym.startsWith('P-')
        );
      }),
    [positions]
  );

  const liveFuturesPositions = useMemo(
    () =>
      positions.filter((p) => {
        const sym = String(p.rawSymbol || p.symbol || '').toUpperCase();
        return !(
          p.contract_type === 'call_options' ||
          p.contract_type === 'put_options' ||
          sym.startsWith('C-') ||
          sym.startsWith('P-')
        );
      }),
    [positions]
  );

  const liveOptionsUpnlFromExchangeUsd = useMemo(
    () => +liveOptionPositions.reduce((acc, p) => acc + (p.unrealisedPnl ?? p.unrealized_pnl ?? 0), 0).toFixed(4),
    [liveOptionPositions]
  );

  const effectiveOptionsUnrealizedUsd =
    liveOptionPositions.length > 0 ? liveOptionsUpnlFromExchangeUsd : optionsUnrealizedPnlUsd;

  // INR values computed dynamically from USD values using current rate
  const sniperUnrealizedPnlInr = +(sniperUnrealizedPnlUsd * usdInrRate).toFixed(2);
  const sniperRealizedPnlInr = +(sniperRealizedPnlUsd * usdInrRate).toFixed(2);

  const optionsUnrealizedPnlInr = +(effectiveOptionsUnrealizedUsd * usdInrRate).toFixed(2);
  const optionsRealizedPnlInr = +(optionsRealizedPnlUsd * usdInrRate).toFixed(2);

  const basePositionsPnlInr = +(basePositionsPnlUsd * usdInrRate).toFixed(2);
  const baseRealizedPnlInr = +(baseRealizedPnlUsd * usdInrRate).toFixed(2);

  // Live mark-to-market UPNL across open positions without double-counting
  const rawPositionsUpnlUsd = +positions
    .reduce((acc, p) => acc + (p.unrealisedPnl ?? p.unrealized_pnl ?? 0), 0)
    .toFixed(4);
  const rawPositionsUpnlInr = +(rawPositionsUpnlUsd * usdInrRate).toFixed(2);

  const rawFuturesUpnlUsd = +liveFuturesPositions
    .reduce((acc, p) => acc + (p.unrealisedPnl ?? p.unrealized_pnl ?? 0), 0)
    .toFixed(4);
  const rawFuturesUpnlInr = +(rawFuturesUpnlUsd * usdInrRate).toFixed(2);

  const computedOpenPosValueUsd = useMemo(() => {
    if (positions.length === 0) return 0;
    return +positions
      .reduce(
        (acc, p) =>
          acc +
          (Number.isFinite(p.notionalUsd) && (p.notionalUsd || 0) > 0
            ? (p.notionalUsd as number)
            : Math.abs(p.size || 0) * (p.contractValue || 1) * (p.markPrice || p.entryPrice || 0)),
        0
      )
      .toFixed(2);
  }, [positions]);

  const effectiveOpenPositionValueUsd =
    positions.length > 0 ? computedOpenPosValueUsd : openPositionValueUsd;

  const effectiveBaseUpnlUsd =
    liveFuturesPositions.length > 0 ? rawFuturesUpnlUsd : positions.length > 0 ? rawPositionsUpnlUsd : basePositionsPnlUsd;
  const effectiveBaseUpnlInr =
    liveFuturesPositions.length > 0 ? rawFuturesUpnlInr : positions.length > 0 ? rawPositionsUpnlInr : basePositionsPnlInr;

  // Unified Computed Totals (strictly mode-isolated: PAPER never adds stale Options Lab MTM or legacy realized caches)
  const isPaperModeActive = activeTradingMode === 'PAPER';
  const paperOpenPositions = useMemo(
    () => (isPaperModeActive ? positions.filter((p) => p && p.mode !== 'LIVE') : []),
    [isPaperModeActive, positions]
  );
  const paperPerpPositions = useMemo(
    () =>
      paperOpenPositions.filter((p) => {
        const sym = String(p.rawSymbol || p.symbol || '').toUpperCase();
        return !(
          p.contract_type === 'call_options' ||
          p.contract_type === 'put_options' ||
          sym.startsWith('C-') ||
          sym.startsWith('P-')
        );
      }),
    [paperOpenPositions]
  );
  const paperOptionPositionsInStore = useMemo(
    () =>
      paperOpenPositions.filter((p) => {
        const sym = String(p.rawSymbol || p.symbol || '').toUpperCase();
        return (
          p.contract_type === 'call_options' ||
          p.contract_type === 'put_options' ||
          sym.startsWith('C-') ||
          sym.startsWith('P-')
        );
      }),
    [paperOpenPositions]
  );
  const paperPerpUpnlUsd = useMemo(
    () =>
      +paperPerpPositions
        .reduce((acc, p) => acc + (Number(p.unrealisedPnl ?? p.unrealized_pnl ?? 0) || 0), 0)
        .toFixed(4),
    [paperPerpPositions]
  );
  const paperOptionFallbackUpnlUsd = useMemo(
    () =>
      +paperOptionPositionsInStore
        .reduce((acc, p) => acc + (Number(p.unrealisedPnl ?? p.unrealized_pnl ?? 0) || 0), 0)
        .toFixed(4),
    [paperOptionPositionsInStore]
  );
  const paperOptionsUpnlUsd =
    Math.abs(optionsUnrealizedPnlUsd) > 0.00001
      ? +optionsUnrealizedPnlUsd.toFixed(4)
      : paperOptionFallbackUpnlUsd;
  const paperLivePositionsUpnlUsd = +(paperPerpUpnlUsd + paperOptionsUpnlUsd).toFixed(4);
  const totalPortfolioUnrealizedPnlUsd = isPaperModeActive
    ? paperLivePositionsUpnlUsd
    : positions.length > 0
    ? +(rawPositionsUpnlUsd + (liveOptionPositions.length === 0 ? optionsUnrealizedPnlUsd : 0)).toFixed(4)
    : +optionsUnrealizedPnlUsd.toFixed(4);

  const totalPortfolioUnrealizedPnlInr = +(totalPortfolioUnrealizedPnlUsd * usdInrRate).toFixed(2);

  const totalFeesAndCashflowsUsd = +positions
    .reduce(
      (acc, p) =>
        acc +
        (p.fees_and_cashflows_usd ??
          ((p.realized_cashflow ?? 0) + ((p.fees ?? 0) > 0 ? -(p.fees ?? 0) : (p.fees ?? 0)))),
      0
    )
    .toFixed(6);
  const totalFeesAndCashflowsInr = +(totalFeesAndCashflowsUsd * usdInrRate).toFixed(2);

  // Authoritative PAPER realized P&L strictly from reconciled PAPER trade history (0 trades => $0.00)
  const paperAuthoritativeRealizedStats = useMemo(() => {
    if (!isPaperModeActive) return { realizedUsd: 0, count: 0 };
    const paperTrades = collectReconciledClosedTrades({
      history,
      historicalClosedTrades: [],
      tradingMode: 'PAPER',
      instrumentScope: 'ALL',
      symbolFilter: 'ALL',
    });
    const realizedUsd = +paperTrades
      .reduce(
        (sum, t) =>
          sum + (Number(t.isStrategyGroupSummary ? (t.netStrategyPnlUsd ?? t.realisedPnl) : t.realisedPnl) || 0),
        0
      )
      .toFixed(2);
    return { realizedUsd, count: paperTrades.length };
  }, [isPaperModeActive, history]);

  // Reconciled TODAY LIVE & 30-Day daily PnL store (strictly mode-isolated: never leaks LIVE historicalPnl into PAPER)
  const reconciledDailySnapshot = useMemo(() => {
    if (isPaperModeActive) {
      return computeReconciledDailyPnlSnapshot({
        portfolio: {
          initialCapital: totalEquity > 0 ? totalEquity : 1000,
          dailyPnl: 0,
          unrealisedPnlTotal: paperLivePositionsUpnlUsd,
          tradesToday: 0,
          winRate: 0,
        },
        history,
        positions: paperOpenPositions,
        tradingMode: 'PAPER',
        isLiveApiAuthenticated: false,
        days: 30,
        timezone: 'IST',
        historicalPnl: undefined,
        instrumentScope: 'ALL',
      });
    }
    const isLiveContext =
      historicalPnl.ok ||
      positions.some((p) => p.mode === 'LIVE') ||
      history.some((h) => h.mode === 'LIVE' || h.source === 'DELTA_FILL');
    return computeReconciledDailyPnlSnapshot({
      portfolio: {
        initialCapital: totalEquity > 0 ? totalEquity : 1000,
        dailyPnl: 0,
        unrealisedPnlTotal: totalPortfolioUnrealizedPnlUsd,
        tradesToday: 0,
        winRate: 0,
      },
      history,
      positions,
      tradingMode: isLiveContext ? 'LIVE' : 'PAPER',
      isLiveApiAuthenticated: isLiveContext,
      days: 30,
      timezone: 'IST',
      historicalPnl,
      instrumentScope: 'ALL',
    });
  }, [
    isPaperModeActive,
    paperLivePositionsUpnlUsd,
    paperOpenPositions,
    historicalPnl,
    history,
    positions,
    totalEquity,
    totalPortfolioUnrealizedPnlUsd,
  ]);

  const legacyCombinedRealizedPnlUsd = +(
    baseRealizedPnlUsd +
    sniperRealizedPnlUsd +
    optionsRealizedPnlUsd
  ).toFixed(2);

  // Sync Header NET P&L strictly:
  // - PAPER: authoritative PAPER trade history realized + live open PAPER positions uPnL ($0.00 when both are 0)
  // - LIVE: strictly untouched existing reconciled LIVE derivation
  const totalPortfolioRealizedPnlUsd = isPaperModeActive
    ? paperAuthoritativeRealizedStats.realizedUsd
    : historicalPnl.ok || reconciledDailySnapshot.todayFillsCount > 0
    ? reconciledDailySnapshot.todayRealizedUsd
    : legacyCombinedRealizedPnlUsd;

  // Derive INR strictly from ONE signed USD float so INR & USD signs never diverge
  const totalPortfolioRealizedPnlInr = +(totalPortfolioRealizedPnlUsd * usdInrRate).toFixed(2);

  const totalPortfolioNetPnlUsd = +(
    totalPortfolioUnrealizedPnlUsd + totalPortfolioRealizedPnlUsd
  ).toFixed(2);

  const totalPortfolioNetPnlInr = +(totalPortfolioNetPnlUsd * usdInrRate).toFixed(2);

  const value = useMemo<PortfolioContextType>(
    () => ({
      sniperUnrealizedPnlUsd,
      sniperUnrealizedPnlInr,
      sniperRealizedPnlUsd,
      sniperRealizedPnlInr,

      optionsUnrealizedPnlUsd: effectiveOptionsUnrealizedUsd,
      optionsUnrealizedPnlInr,
      optionsRealizedPnlUsd,
      optionsRealizedPnlInr,

      basePositionsPnlUsd: effectiveBaseUpnlUsd,
      basePositionsPnlInr: effectiveBaseUpnlInr,
      baseRealizedPnlUsd,
      baseRealizedPnlInr,

      totalPortfolioUnrealizedPnlUsd,
      totalPortfolioUnrealizedPnlInr,
      totalFeesAndCashflowsUsd,
      totalFeesAndCashflowsInr,
      totalPortfolioRealizedPnlUsd,
      totalPortfolioRealizedPnlInr,
      totalPortfolioNetPnlUsd,
      totalPortfolioNetPnlInr,

      totalEquity,
      walletBalance,
      availableMargin,
      availableBalance,
      marginUsed,
      openPositionValueUsd: effectiveOpenPositionValueUsd,
      walletBalances,
      walletLastUpdated,
      walletDiagnosticError,

      positions,
      openOrders,
      activeOpenPositionsCount: isPaperModeActive ? paperOpenPositions.length : positions.length,
      totalUnrealizedPnl: isPaperModeActive
        ? totalPortfolioUnrealizedPnlUsd
        : positions.length === 0 && effectiveOptionsUnrealizedUsd === 0
        ? 0.0
        : totalPortfolioUnrealizedPnlUsd,

      history,
      tradeJournalMap,

      usdInrRate,
      netPnl30dUsd,
      netPnl30dInr,
      grossRealizedPnlUsd,
      totalFeesUsd,
      totalFills30d,
      winRatePct,
      todayReconciledRealizedUsd: reconciledDailySnapshot.todayRealizedUsd,
      todayReconciledNetUsd: reconciledDailySnapshot.todayNetPnlUsd,
      todayReconciledFillsCount: reconciledDailySnapshot.todayFillsCount,
      todayReconciledWins: reconciledDailySnapshot.todayWins,
      todayReconciledLosses: reconciledDailySnapshot.todayLosses,
      todayReconciledBreakeven: reconciledDailySnapshot.todayBreakeven,
      todayReconciledDateKey: reconciledDailySnapshot.todayDateKey,
      historicalPnl,
      refreshPnl30d,
      refreshHistoricalPnl,

      setSniperPnl,
      setOptionsPnl,
      setBasePositionsPnl,
      setPositions,
      setOpenOrders,
      setHistory,
      setPortfolioBalances,
      refreshLiveWalletAndPositions,
      refreshPositions,
      refreshWallet,
      syncNow,
      isSyncingLive,
      updateTradeJournal,
      getTradeJournal,
      resetSniperPnl,
      resetOptionsPnl,
      setUsdInrRate,
      updatePositionStopLoss,
      positionMismatchWarning,
      clearPositionMismatchWarning,
    }),
    [
      sniperUnrealizedPnlUsd,
      sniperUnrealizedPnlInr,
      sniperRealizedPnlUsd,
      sniperRealizedPnlInr,
      effectiveOptionsUnrealizedUsd,
      optionsUnrealizedPnlInr,
      optionsRealizedPnlUsd,
      optionsRealizedPnlInr,
      effectiveBaseUpnlUsd,
      effectiveBaseUpnlInr,
      baseRealizedPnlUsd,
      baseRealizedPnlInr,
      totalPortfolioUnrealizedPnlUsd,
      totalPortfolioUnrealizedPnlInr,
      totalFeesAndCashflowsUsd,
      totalFeesAndCashflowsInr,
      totalPortfolioRealizedPnlUsd,
      totalPortfolioRealizedPnlInr,
      totalPortfolioNetPnlUsd,
      totalPortfolioNetPnlInr,
      totalEquity,
      walletBalance,
      availableMargin,
      availableBalance,
      marginUsed,
      effectiveOpenPositionValueUsd,
      walletBalances,
      walletLastUpdated,
      walletDiagnosticError,
      positions,
      openOrders,
      history,
      tradeJournalMap,
      usdInrRate,
      setSniperPnl,
      setOptionsPnl,
      setBasePositionsPnl,
      setPositions,
      setOpenOrders,
      setHistory,
      setPortfolioBalances,
      refreshLiveWalletAndPositions,
      refreshPositions,
      refreshWallet,
      syncNow,
      isSyncingLive,
      updateTradeJournal,
      getTradeJournal,
      resetSniperPnl,
      resetOptionsPnl,
      setUsdInrRate,
      updatePositionStopLoss,
      positionMismatchWarning,
      clearPositionMismatchWarning,
      reconciledDailySnapshot,
      historicalPnl,
      refreshHistoricalPnl,
      isPaperModeActive,
      paperOpenPositions,
    ]
  );

  return <PortfolioContext.Provider value={value}>{children}</PortfolioContext.Provider>;
};

export const usePortfolio = (): PortfolioContextType => {
  const context = useContext(PortfolioContext);
  return context || getDefaultPortfolioState();
};

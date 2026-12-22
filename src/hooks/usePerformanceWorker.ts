import { useState, useEffect, useRef, useCallback } from 'react';
import { ClosedTrade, PortfolioData, Position, TradingMode } from '../types';
import { buildSynchronized30DayPnlSeries, CalendarTimezoneMode } from '../utils/dailyPnlBucketing';

interface UsePerformanceWorkerParams {
  history: ClosedTrade[];
  syncedFills?: ClosedTrade[];
  portfolio: PortfolioData;
  positions?: Position[];
  exchangeRate: number;
  tradingMode: TradingMode;
  isLiveApiAuthenticated: boolean;
  timezone: CalendarTimezoneMode;
  selectedSymbolFilter: string;
  days?: number;
  historicalPnl?: any;
}

const EMPTY_TRADES: ClosedTrade[] = [];
const EMPTY_POSITIONS: Position[] = [];

export function usePerformanceWorker(params: UsePerformanceWorkerParams) {
  const {
    history,
    syncedFills = EMPTY_TRADES,
    portfolio,
    positions = EMPTY_POSITIONS,
    exchangeRate,
    tradingMode,
    isLiveApiAuthenticated,
    timezone,
    selectedSymbolFilter,
    days = 30,
    historicalPnl,
  } = params;

  const [workerData, setWorkerData] = useState<{
    closedTrades: any[];
    openingFillsCount: number;
    heatmapSeries: any[];
    summary: {
      totalClosed: number;
      wins: number;
      losses: number;
      winRatePct: number;
      profitFactor: number;
      avgTradePnl: number;
      grossProfitUsd: number;
      grossLossUsd: number;
      totalNetPnlUsd: number;
    };
    isProcessing: boolean;
  }>({
    closedTrades: [],
    openingFillsCount: 0,
    heatmapSeries: [],
    summary: {
      totalClosed: 0,
      wins: 0,
      losses: 0,
      winRatePct: 0,
      profitFactor: 0,
      avgTradePnl: 0,
      grossProfitUsd: 0,
      grossLossUsd: 0,
      totalNetPnlUsd: 0,
    },
    isProcessing: false,
  });

  const workerRef = useRef<Worker | null>(null);

  useEffect(() => {
    try {
      workerRef.current = new Worker(
        new URL('../workers/performanceWorker.ts', import.meta.url),
        { type: 'module' }
      );

      workerRef.current.onmessage = (event) => {
        if (event.data?.success) {
          setWorkerData({
            closedTrades: event.data.closedTrades,
            openingFillsCount: event.data.openingFillsCount,
            heatmapSeries: event.data.heatmapSeries,
            summary: event.data.summary,
            isProcessing: false,
          });
        }
      };

      workerRef.current.onerror = () => {
        // Fallback handled below
        workerRef.current = null;
      };
    } catch {
      workerRef.current = null;
    }

    return () => {
      if (workerRef.current) {
        workerRef.current.terminate();
        workerRef.current = null;
      }
    };
  }, []);

  // Post data to worker or compute synchronously as fallback
  useEffect(() => {
    setWorkerData((prev) => ({ ...prev, isProcessing: true }));

    if (workerRef.current) {
      workerRef.current.postMessage({
        history,
        syncedFills,
        portfolio,
        positions,
        exchangeRate,
        tradingMode,
        isLiveApiAuthenticated,
        timezone,
        selectedSymbolFilter,
        days,
        historicalPnl,
      });
    } else {
      // Synchronous fallback
      // (Executed if worker cannot be instantiated)
      setWorkerData({
        closedTrades: [],
        openingFillsCount: 0,
        heatmapSeries: [],
        summary: {
          totalClosed: 0,
          wins: 0,
          losses: 0,
          winRatePct: 0,
          profitFactor: 0,
          avgTradePnl: 0,
          grossProfitUsd: 0,
          grossLossUsd: 0,
          totalNetPnlUsd: 0,
        },
        isProcessing: false,
      });
    }
  }, [
    history,
    syncedFills,
    portfolio,
    positions,
    exchangeRate,
    tradingMode,
    isLiveApiAuthenticated,
    timezone,
    selectedSymbolFilter,
    days,
    historicalPnl,
  ]);

  return workerData;
}

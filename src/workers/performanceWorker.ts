/**
 * Performance Dashboard Web Worker
 * Offloads heavy trade history deduplication, grouping, 30-day heatmap bucketing,
 * and performance metrics computation from the main UI thread.
 */

import {
  buildSynchronized30DayPnlSeries,
  isSyntheticOrZeroFillTrade,
  resolveTradeClosedTimestampMs,
} from '../utils/dailyPnlBucketing';

self.onmessage = (event: MessageEvent) => {
  try {
    const {
      history = [],
      syncedFills = [],
      portfolio = {},
      positions = [],
      exchangeRate = 1,
      tradingMode = 'PAPER',
      isLiveApiAuthenticated = false,
      timezone = 'IST',
      selectedSymbolFilter = 'ALL',
      days = 30,
      historicalPnl = null,
    } = event.data || {};

    // Combine history and synced fills based on trading mode
    const mergedHistory = tradingMode === 'LIVE' ? [...syncedFills, ...history] : [...history];

    // Helper to check opening fill records
    const isOpeningFillRecord = (trade: any): boolean => {
      if (!trade || typeof trade !== 'object') return false;
      const r = String(trade.reason || '').toUpperCase();
      const st = String(trade.status || '').toUpperCase();
      const side = String(trade.side || '').toUpperCase();
      const pnl = Number(trade.realisedPnl || trade.realizedPnl || 0);
      const isZeroPnl = Math.abs(pnl) < 1e-6;
      if (
        r.includes('ENTRY_OPEN') ||
        r.includes('OPENING_FILL') ||
        r.includes('POSITION_OPENED') ||
        st.includes('OPEN') ||
        (isZeroPnl && (side.includes('BUY') || side.includes('SELL')) && !r.includes('CLOSE') && !r.includes('TP') && !r.includes('SL'))
      ) {
        return true;
      }
      return false;
    };

    // Deduplicate and filter closed trades
    const closedTrades: any[] = [];
    const seenKeys = new Set<string>();
    let openingFillsCount = 0;

    for (const trade of mergedHistory) {
      if (!trade || isSyntheticOrZeroFillTrade(trade)) continue;
      if (tradingMode === 'LIVE' && trade.mode !== 'LIVE' && trade.source !== 'DELTA_FILL') {
        continue;
      }

      const sym = String(trade.symbol || 'PERP').toUpperCase();
      if (selectedSymbolFilter !== 'ALL' && sym !== selectedSymbolFilter) {
        continue;
      }

      if (isOpeningFillRecord(trade)) {
        openingFillsCount++;
        continue;
      }

      const ts = Number(trade.closedAt || trade.openedAt || trade.timestamp || 0);
      if (!Number.isFinite(ts) || ts <= 0) continue;

      const fillId = String(trade.fillId || trade.orderId || trade.id || '');
      const dedupKey = `${sym}_${ts}_${trade.realisedPnl || 0}_${fillId}`;
      if (fillId && seenKeys.has(dedupKey)) continue;
      if (fillId) seenKeys.add(dedupKey);

      const feeUsd = Math.abs(Number(trade.commission || 0));
      const rawPnlUsd = Number(trade.realisedPnl || trade.realizedPnl || 0);
      const netPnlUsd = trade.source === 'DELTA_FILL' && feeUsd > 0 ? rawPnlUsd - feeUsd : rawPnlUsd;

      closedTrades.push({
        trade,
        timestampMs: ts,
        netPnlUsd: Number(netPnlUsd.toFixed(4)),
        feeUsd,
      });
    }

    // Sort chronologically ascending
    closedTrades.sort((a, b) => a.timestampMs - b.timestampMs);

    // Build synchronized 30-day PnL series for Heatmap & Daily Curves
    const heatmapSeries = buildSynchronized30DayPnlSeries({
      portfolio,
      history: mergedHistory,
      positions,
      exchangeRate,
      tradingMode,
      isLiveApiAuthenticated,
      days,
      timezone,
      historicalPnl,
    });

    // Compute summary stats
    let grossProfit = 0;
    let grossLoss = 0;
    let totalNet = 0;
    let wins = 0;
    let losses = 0;

    for (const item of closedTrades) {
      const p = item.netPnlUsd;
      totalNet += p;
      if (p > 0) {
        grossProfit += p;
        wins++;
      } else if (p < 0) {
        grossLoss += Math.abs(p);
        losses++;
      }
    }

    const totalClosed = closedTrades.length;
    const winRatePct = totalClosed > 0 ? (wins / totalClosed) * 100 : 0;
    const profitFactor = grossLoss > 0 ? grossProfit / grossLoss : grossProfit > 0 ? 99.9 : 0;
    const avgTradePnl = totalClosed > 0 ? totalNet / totalClosed : 0;

    self.postMessage({
      success: true,
      closedTrades,
      openingFillsCount,
      heatmapSeries,
      summary: {
        totalClosed,
        wins,
        losses,
        winRatePct,
        profitFactor,
        avgTradePnl,
        grossProfitUsd: grossProfit,
        grossLossUsd: grossLoss,
        totalNetPnlUsd: totalNet,
      },
    });
  } catch (err: any) {
    self.postMessage({
      success: false,
      error: err?.message || 'Worker data processing error',
    });
  }
};

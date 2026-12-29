import type { Request, Response } from 'express';
import { loadSignalLedger } from './signalLedger';
import {
  extractStrategyGroupFromClientOrderId,
  groupMultiLegOptionsTrades,
  OPTIONS_USD_TO_INR_RATE,
} from '../utils/optionsStrategyGrouper';

export function initAnalyticsEndpoints(
  app: any,
  DATA_DIR: string,
  resolveDeltaApiCredentials: (req: Request) => { apiKey: string; apiSecret: string; environment: string; hasCredentials: boolean },
  fetchSignedDeltaGetEndpoint: (key: string, secret: string, endpoint: string, ttlMs?: number) => Promise<any>
) {
  // 1. Signal Ledger API Endpoint (Read-Only Observability)
  app.get('/api/analytics/signals', (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    const allRecords = loadSignalLedger(DATA_DIR);
    const limit = Math.max(1, Math.min(2000, Number(req.query.limit || 200)));
    const statusFilter = String(req.query.status || 'ALL').trim().toUpperCase();
    const modeFilter = String(req.query.mode || 'ALL').trim().toUpperCase();

    const modeScoped =
      modeFilter === 'LIVE' || modeFilter === 'PAPER'
        ? allRecords.filter((r) => String(r.mode || '').toUpperCase() === modeFilter)
        : allRecords;

    const filtered = modeScoped
      .filter((r) => {
        if (statusFilter === 'EXECUTED' && r.status !== 'EXECUTED') return false;
        if (statusFilter === 'BLOCKED_GATE' && r.status !== 'BLOCKED_GATE') return false;
        return true;
      })
      .slice(-limit)
      .reverse();

    const totalSignals = modeScoped.length;
    const executedCount = modeScoped.filter((r) => r.status === 'EXECUTED').length;
    const blockedCount = modeScoped.filter((r) => r.status === 'BLOCKED_GATE').length;

    const reasonCounts = new Map<string, number>();
    for (const r of modeScoped) {
      if (r.status === 'BLOCKED_GATE' && r.blockedReason) {
        const key = String(r.blockedReason).trim();
        reasonCounts.set(key, (reasonCounts.get(key) || 0) + 1);
      }
    }
    const blockedReasonSummary = Array.from(reasonCounts.entries())
      .map(([reason, count]) => ({ reason, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 10);

    res.json({
      success: true,
      mode: modeFilter,
      totalSignals,
      executedCount,
      blockedCount,
      blockedReasonSummary,
      signals: filtered,
    });
  });

  // 2. Signal Ledger CSV Export
  app.get('/api/analytics/signals.csv', (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    const allRecords = loadSignalLedger(DATA_DIR);
    const modeFilter = String(req.query.mode || '').trim().toUpperCase();
    const records =
      modeFilter === 'LIVE' || modeFilter === 'PAPER'
        ? allRecords.filter((r) => String(r.mode || '').toUpperCase() === modeFilter)
        : allRecords;
    const columns = [
      'id',
      'isoTime',
      'mode',
      'tier',
      'strategy',
      'direction',
      'aiBias',
      'atr15mPct',
      'entryPrice',
      'stopLoss',
      'tp1',
      'status',
      'blockedReason',
      'linkedOrderId',
    ];

    const header = columns.join(',');
    const rows = records.map((r) =>
      columns.map((col) => {
        const val = (r as any)[col];
        if (val === null || val === undefined) return '';
        const str = String(val);
        if (str.includes(',') || str.includes('"') || str.includes('\n')) {
          return `"${str.replace(/"/g, '""')}"`;
        }
        return str;
      }).join(',')
    );

    const csvContent = [header, ...rows].join('\n');
    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', 'attachment; filename="signal-history.csv"');
    res.send(csvContent);
  });

  // 3. On-Demand Live Trade History from Delta Exchange India (/v2/fills)
  app.get('/api/analytics/live-history', async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const { apiKey, apiSecret, hasCredentials } = resolveDeltaApiCredentials(req);
      if (!hasCredentials || !apiKey || !apiSecret) {
        return res.status(401).json({
          success: false,
          error: 'Delta Exchange India API credentials not configured.',
        });
      }

      const limit = Math.max(1, Math.min(500, Number(req.query.limit || 100)));
      let allFills: any[] = [];
      let afterCursor: string | undefined = undefined;

      // Paginate up to 10 pages (500 fills)
      for (let page = 0; page < 10; page++) {
        let endpoint = '/v2/fills?page_size=50';
        if (afterCursor) endpoint += `&after=${encodeURIComponent(afterCursor)}`;

        const fillRes = await fetchSignedDeltaGetEndpoint(apiKey, apiSecret, endpoint, 0).catch(() => null);
        if (!fillRes || !fillRes.ok || !fillRes.json) break;

        const json = fillRes.json;
        const resultList = Array.isArray(json?.result) ? json.result : Array.isArray(json) ? json : [];
        if (resultList.length === 0) break;

        allFills.push(...resultList);
        if (allFills.length >= limit) break;

        const metaAfter = json?.meta?.after || json?.pagination?.after;
        if (!metaAfter) break;
        afterCursor = String(metaAfter);
      }

      // Pair entry and exit fills into round-trip trades
      const roundTrips: any[] = [];
      const openFillsBySymbol: Record<string, any[]> = {};

      for (const fill of allFills.sort((a, b) => Number(a.created_at || a.timestamp || 0) - Number(b.created_at || b.timestamp || 0))) {
        const sym = String(fill.product_symbol || fill.symbol || 'BTCUSDT').toUpperCase();
        const side = String(fill.side || '').toLowerCase(); // 'buy' or 'sell'
        const size = Number(fill.size || fill.contracts || 0);
        const price = Number(fill.price || fill.average_fill_price || 0);
        const fee = Number(fill.fee || fill.commission || 0);
        const timeMs = Number(fill.created_at_timestamp || fill.timestamp || Date.now());
        const clientOrderId = String(fill.client_order_id || '');

        if (size <= 0 || price <= 0) continue;

        if (!openFillsBySymbol[sym]) openFillsBySymbol[sym] = [];
        const queue = openFillsBySymbol[sym];

        if (queue.length > 0 && queue[0].side !== side) {
          // Pair with existing opposite fill
          const entry = queue.shift()!;
          const isLong = entry.side === 'buy';
          const entryPx = entry.price;
          const exitPx = price;
          const matchedSize = Math.min(entry.size, size);
          const grossPdl = isLong ? (exitPx - entryPx) * matchedSize : (entryPx - exitPx) * matchedSize;
          const totalFees = entry.fee + fee;
          const netPnlUsd = grossPdl - totalFees;
          const netPnlInr = netPnlUsd * 85;
          const durationSec = Math.max(1, Math.round((timeMs - entry.timeMs) / 1000));

          // Decode client_order_id tag (DAI|TIER|STRAT|BIAS|TS) or srv-sniper-entry tags
          let decodedTier = 'LEGACY';
          let decodedStrat = 'Legacy / Unclassified';
          let decodedBias = 'NEUTRAL';
          let strategyMode = 'Legacy / Unclassified';
          const combinedOrdTag = `${entry.clientOrderId || ''} ${clientOrderId || ''}`.toUpperCase();
          if (clientOrderId.startsWith('DAI|')) {
            const parts = clientOrderId.split('|');
            if (parts.length >= 4) {
              decodedTier = parts[1] === 'MICRO' ? 'MICRO_15' : (parts[1] === 'CAM25' || parts[1] === 'PA25') ? 'TIER_25' : 'STANDARD_50';
              decodedStrat = parts[2];
              decodedBias = parts[3];
            }
          }
          if (combinedOrdTag.includes('MTF50') || combinedOrdTag.includes('STANDARD_50') || combinedOrdTag.includes('TIER_50') || decodedTier === 'STANDARD_50') {
            strategyMode = '$50 Target · 15m MTF';
          } else if (combinedOrdTag.includes('PA25') || combinedOrdTag.includes('PA_SNIPER') || combinedOrdTag.includes('|P25|')) {
            strategyMode = '$25 PA SNIPER';
          } else if (combinedOrdTag.includes('CAM25') || combinedOrdTag.includes('CAMARILLA') || combinedOrdTag.includes('TIER_25') || decodedTier === 'TIER_25') {
            strategyMode = '$25 PA SNIPER';
          } else if (combinedOrdTag.includes('EMA15') || combinedOrdTag.includes('MICRO_15') || combinedOrdTag.includes('TIER_15') || decodedTier === 'MICRO_15') {
            strategyMode = '$15 Target · 5m EMA';
          }

          const extractedGroupId =
            extractStrategyGroupFromClientOrderId(entry.clientOrderId) ||
            extractStrategyGroupFromClientOrderId(clientOrderId) ||
            undefined;

          roundTrips.push({
            id: `rt-${entry.timeMs}-${timeMs}`,
            symbol: sym,
            side: isLong ? 'LONG' : 'SHORT',
            size: matchedSize,
            entryPrice: entryPx,
            exitPrice: exitPx,
            grossPnlUsd: +grossPdl.toFixed(4),
            feesUsd: +totalFees.toFixed(4),
            commission: +totalFees.toFixed(4),
            realisedPnl: +netPnlUsd.toFixed(4),
            netPnlUsd: +netPnlUsd.toFixed(4),
            netPnlInr: +(netPnlUsd * OPTIONS_USD_TO_INR_RATE).toFixed(2),
            feesAlreadyDeducted: true,
            pnlPercent: 0,
            openedAt: entry.timeMs,
            closedAt: timeMs,
            durationSec,
            tier: decodedTier,
            strategy: decodedStrat,
            strategyMode,
            reason: `${strategyMode} · Delta Live Fill`,
            aiBias: decodedBias,
            clientOrderId: entry.clientOrderId || clientOrderId,
            strategyGroupId: extractedGroupId,
            isClosingFill: true,
            isOpeningFill: false,
          });
        } else {
          queue.push({ side, size, price, fee, timeMs, clientOrderId });
        }
      }

      const groupedRoundTrips = groupMultiLegOptionsTrades(roundTrips as any[]).map((rt: any) => ({
        ...rt,
        netPnlUsd: Number((rt.isStrategyGroupSummary ? rt.netStrategyPnlUsd : rt.netPnlUsd ?? rt.realisedPnl ?? 0).toFixed(2)),
        netPnlInr: Number(
          (
            rt.isStrategyGroupSummary
              ? rt.netStrategyPnlInr
              : (rt.netPnlUsd ?? rt.realisedPnl ?? 0) * OPTIONS_USD_TO_INR_RATE
          ).toFixed(2)
        ),
        feesUsd: Number((rt.isStrategyGroupSummary ? rt.totalGroupFeesWithGstUsd : rt.feesUsd ?? rt.commission ?? 0).toFixed(4)),
      }));

      res.json({
        success: true,
        fillsCount: allFills.length,
        roundTripsCount: groupedRoundTrips.length,
        roundTrips: groupedRoundTrips, // Newest first
      });
    } catch (err: any) {
      res.status(500).json({
        success: false,
        error: err?.message || 'Failed to fetch Delta live trade history',
      });
    }
  });

  // 4. Live Trade History CSV Export
  app.get('/api/analytics/live-history.csv', async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const { apiKey, apiSecret, hasCredentials } = resolveDeltaApiCredentials(req);
      if (!hasCredentials || !apiKey || !apiSecret) {
        return res.status(401).send('Unauthorized: API credentials required.');
      }

      // Quick fetch of recent round-trips
      const fillRes = await fetchSignedDeltaGetEndpoint(apiKey, apiSecret, '/v2/fills?page_size=100', 0).catch(() => null);
      const allFills = fillRes?.ok && fillRes?.json ? (Array.isArray(fillRes.json?.result) ? fillRes.json.result : []) : [];

      const columns = [
        'symbol',
        'side',
        'size',
        'entryPrice',
        'exitPrice',
        'netPnlUsd',
        'netPnlInr',
        'durationSec',
        'tier',
        'strategy',
        'aiBias',
      ];
      const header = columns.join(',');
      const rows = allFills.map((f: any) =>
        columns.map((col) => f[col] || '').join(',')
      );

      const csvContent = [header, ...rows].join('\n');
      res.setHeader('Content-Type', 'text/csv');
      res.setHeader('Content-Disposition', 'attachment; filename="live-trade-history.csv"');
      res.send(csvContent);
    } catch (err: any) {
      res.status(500).send(err?.message || 'Failed to export CSV');
    }
  });
}

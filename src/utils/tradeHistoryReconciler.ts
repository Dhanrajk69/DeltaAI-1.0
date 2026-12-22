import type { ClosedTrade } from '../types';
import { isOpeningFillRecord, resolveTradeOutcomeStatusBadge } from './formatters';
import { toDeltaExchangeSymbol } from './pairSpecs';

export interface ActivePositionLike {
  symbol?: string;
  rawSymbol?: string;
  product_symbol?: string;
  size?: number | string;
  signedSize?: number | string;
  contracts?: number | string;
  side?: string;
}

/**
 * Normalizes any perpetual or option symbol for cross-referencing fills against `/v2/positions`.
 * - Perpetuals: PAXGUSDT / PAXGUSD -> PAXGUSD, BTCUSDT / BTCUSD -> BTCUSD, NVDAXUSD -> NVDAXUSD
 * - Options: C-BTC-90000-150526 -> C-BTC-90000-150526
 */
export function normalizeSymbolForReconciliation(rawSymbol?: string): string {
  const upper = String(rawSymbol || '').trim().toUpperCase();
  if (!upper) return '';
  if (upper.startsWith('C-') || upper.startsWith('P-')) return upper;
  return toDeltaExchangeSymbol(upper);
}

function getTradeTimestampMs(trade: Partial<ClosedTrade>): number {
  const closed = Number(trade.closedAt || 0);
  if (Number.isFinite(closed) && closed > 0) return closed;
  const opened = Number(trade.openedAt || 0);
  if (Number.isFinite(opened) && opened > 0) return opened;
  if (trade.created_at) {
    const parsed = Date.parse(trade.created_at);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return 0;
}

function isFillBackedRecord(trade: ClosedTrade): boolean {
  if (trade.fillId && String(trade.fillId).trim().length > 0) return true;
  if (String(trade.id || '').startsWith('delta-fill-')) return true;
  return false;
}

function mergeFillCluster(cluster: ClosedTrade[], orderFallback?: ClosedTrade): ClosedTrade {
  if (cluster.length === 1 && !orderFallback) {
    return cluster[0];
  }

  // Sort ascending so first is earliest and last is latest
  const sorted = [...cluster].sort((a, b) => getTradeTimestampMs(a) - getTradeTimestampMs(b));
  const primary = sorted[sorted.length - 1];
  const earliest = sorted[0];

  let totalSize = 0;
  let weightedEntrySum = 0;
  let weightedExitSum = 0;
  let totalCommission = 0;
  let totalRealisedPnl = 0;
  let totalPartialCount = 0;

  for (const item of sorted) {
    const sz = Math.abs(Number(item.size || 0));
    const entryPx = Number(item.entryPrice || item.exitPrice || 0);
    const exitPx = Number(item.exitPrice || item.entryPrice || 0);
    totalSize += sz;
    weightedEntrySum += entryPx * (sz > 0 ? sz : 1);
    weightedExitSum += exitPx * (sz > 0 ? sz : 1);
    totalCommission += Math.abs(Number(item.commission || 0));
    totalRealisedPnl += Number(item.realisedPnl || 0);
    totalPartialCount += Math.max(1, Number(item.partialFillCount || 1));
  }

  const weightDenom = totalSize > 0 ? totalSize : sorted.length;
  const avgEntry = weightDenom > 0 ? +(weightedEntrySum / weightDenom).toFixed(6) : primary.entryPrice;
  const avgExit = weightDenom > 0 ? +(weightedExitSum / weightDenom).toFixed(6) : primary.exitPrice;
  const isClosing = sorted.some((x) => x.isClosingFill === true || x.reduceOnly === true) || Boolean(orderFallback?.isClosingFill || orderFallback?.reduceOnly);
  const isOpening = !isClosing && sorted.every((x) => x.isOpeningFill !== false);

  const mergedOrderId = primary.orderId || orderFallback?.orderId;
  const mergedFillIds = Array.from(
    new Set(
      sorted.flatMap((x) => {
        const ids: string[] = [];
        if (x.fillId && String(x.fillId).trim()) ids.push(String(x.fillId).trim());
        if (Array.isArray(x.mergedFillIds)) {
          for (const mid of x.mergedFillIds) {
            if (mid && String(mid).trim()) ids.push(String(mid).trim());
          }
        }
        return ids;
      })
    )
  );

  return {
    ...orderFallback,
    ...primary,
    id: mergedOrderId ? `delta-order-${mergedOrderId}` : primary.id,
    orderId: mergedOrderId,
    fillId: mergedFillIds.length > 0 ? mergedFillIds[0] : primary.fillId,
    mergedFillIds: mergedFillIds.length > 0 ? mergedFillIds : primary.mergedFillIds,
    size: +totalSize.toFixed(6),
    entryPrice: avgEntry,
    exitPrice: avgExit,
    commission: +totalCommission.toFixed(4),
    realisedPnl: +totalRealisedPnl.toFixed(4),
    openedAt: getTradeTimestampMs(earliest) || primary.openedAt,
    closedAt: getTradeTimestampMs(primary) || primary.closedAt,
    created_at: primary.created_at || orderFallback?.created_at,
    isClosingFill: isClosing,
    isOpeningFill: isOpening,
    reduceOnly: Boolean(primary.reduceOnly || orderFallback?.reduceOnly),
    partialFillCount: totalPartialCount,
    notes: primary.notes ?? orderFallback?.notes,
    sentimentTag: primary.sentimentTag ?? orderFallback?.sentimentTag,
    tags: primary.tags ?? orderFallback?.tags,
    lessonLearned: primary.lessonLearned ?? orderFallback?.lessonLearned,
    journalUpdatedAt: primary.journalUpdatedAt ?? orderFallback?.journalUpdatedAt,
  };
}

/**
 * Deduplicates and aggregates split partial fills that share the same `order_id`
 * and execution window (such as split fills for `#1769277409` on `PAXGUSD`) into
 * a single clean row with summed `size`, summed `commission` (fees), summed `realisedPnl`,
 * and size-weighted average fill price—without double-counting `/v2/orders/history` shadows
 * or duplicate `fillId` rows. Strictly idempotent across repeated backend + frontend passes.
 */
export function aggregateSplitPartialFills(trades: ClosedTrade[]): ClosedTrade[] {
  if (!Array.isArray(trades) || trades.length === 0) return [];

  // 1. Pre-seed seenFillIds from any already-aggregated records (preferring pre-aggregated authoritative rows)
  const orderedInput = [...trades].sort(
    (a, b) => Number(b?.partialFillCount || 1) - Number(a?.partialFillCount || 1)
  );
  const seenFillIds = new Set<string>();
  const uniqueByFill: ClosedTrade[] = [];
  for (const item of orderedInput) {
    if (!item || typeof item !== 'object') continue;
    const fillId = item.fillId ? String(item.fillId).trim() : '';
    const childIds = Array.isArray(item.mergedFillIds)
      ? item.mergedFillIds.map((id) => String(id).trim()).filter(Boolean)
      : [];

    if (fillId && seenFillIds.has(fillId)) continue;
    if (childIds.length > 0 && childIds.every((cid) => seenFillIds.has(cid))) continue;

    if (fillId) seenFillIds.add(fillId);
    for (const cid of childIds) seenFillIds.add(cid);
    uniqueByFill.push(item);
  }

  // 2. Group records that have an orderId by (normalizedSymbol + orderId + closing/opening role)
  const orderGroups = new Map<string, { fills: ClosedTrade[]; orders: ClosedTrade[] }>();
  const noOrderRecords = new Map<string, ClosedTrade>();

  for (const item of uniqueByFill) {
    const orderId = item.orderId ? String(item.orderId).trim() : '';
    if (!orderId) {
      const fallbackKey = String(item.id || `${normalizeSymbolForReconciliation(item.symbol)}-${getTradeTimestampMs(item)}-${item.size}`);
      if (!noOrderRecords.has(fallbackKey)) {
        noOrderRecords.set(fallbackKey, item);
      }
      continue;
    }

    const normSym = normalizeSymbolForReconciliation(item.symbol);
    const groupKey = `${normSym}::${orderId}`;
    let bucket = orderGroups.get(groupKey);
    if (!bucket) {
      bucket = { fills: [], orders: [] };
      orderGroups.set(groupKey, bucket);
    }
    if (isFillBackedRecord(item)) {
      bucket.fills.push(item);
    } else {
      bucket.orders.push(item);
    }
  }

  const aggregated: ClosedTrade[] = [];

  for (const bucket of orderGroups.values()) {
    const orderFallback = bucket.orders[0];
    if (bucket.fills.length > 0) {
      // Cluster fills sharing the same order_id and same/nearby timestamp (<= 5s apart, or exact same timestamp)
      const sortedFills = [...bucket.fills].sort((a, b) => getTradeTimestampMs(a) - getTradeTimestampMs(b));
      const clusters: ClosedTrade[][] = [];
      for (const fill of sortedFills) {
        const ts = getTradeTimestampMs(fill);
        const lastCluster = clusters[clusters.length - 1];
        if (lastCluster && lastCluster.length > 0) {
          const prevTs = getTradeTimestampMs(lastCluster[lastCluster.length - 1]);
          const sameRole = isOpeningFillRecord(fill) === isOpeningFillRecord(lastCluster[0]);
          if (sameRole && Math.abs(ts - prevTs) <= 5000) {
            lastCluster.push(fill);
            continue;
          }
        }
        clusters.push([fill]);
      }

      for (let i = 0; i < clusters.length; i++) {
        aggregated.push(mergeFillCluster(clusters[i], i === 0 ? orderFallback : undefined));
      }
    } else if (orderFallback) {
      aggregated.push(orderFallback);
    }
  }

  for (const item of noOrderRecords.values()) {
    aggregated.push(item);
  }

  return aggregated.sort((a, b) => getTradeTimestampMs(b) - getTradeTimestampMs(a));
}

/**
 * Reconciles Delta Exchange India trade history rows against:
 *  (a) subsequent closing fills (`Profit Booked`, `SL Hit / Loss`, `Breakeven`, manual/reduce-only close)
 *      on the same `product_symbol` with timestamp >= entry.timestamp, AND
 *  (b) live active open positions from `/v2/positions` (`size !== 0`).
 *
 * Opening fills that already have a subsequent closing fill OR whose symbol currently has 0 open
 * contracts in `/v2/positions` are transitioned from `Entry Open` to `reconciledStatus: 'CLOSED_ENTRY'`
 * (rendered as a muted slate `Closed` badge) with linked exit price & realized PnL summary.
 * Only opening fills for positions that are genuinely still open right now retain `ACTIVE_OPEN`.
 */
export function reconcileTradeHistoryWithPositions(
  trades: ClosedTrade[],
  activePositions?: ActivePositionLike[] | null,
  options?: { positionsAuthoritative?: boolean }
): ClosedTrade[] {
  const deduped = aggregateSplitPartialFills(trades);
  if (deduped.length === 0) return [];

  const positionsAuthoritative = Boolean(options?.positionsAuthoritative);
  const openSymbols = new Set<string>();
  if (Array.isArray(activePositions)) {
    for (const pos of activePositions) {
      if (!pos) continue;
      const absSize = Math.abs(Number(pos.size ?? pos.signedSize ?? 0));
      const absContracts = Math.abs(Number(pos.contracts ?? 0));
      if (absSize <= 0 && absContracts <= 0) continue;
      const normSym = normalizeSymbolForReconciliation(pos.product_symbol || pos.rawSymbol || pos.symbol);
      if (normSym) openSymbols.add(normSym);
    }
  }

  // Group indices by normalized symbol to cross-reference entries against subsequent closes
  const bySymbol = new Map<string, number[]>();
  for (let i = 0; i < deduped.length; i++) {
    const normSym = normalizeSymbolForReconciliation(deduped[i].symbol);
    const list = bySymbol.get(normSym) || [];
    list.push(i);
    bySymbol.set(normSym, list);
  }

  const result: ClosedTrade[] = deduped.map((t) => ({ ...t }));

  for (const [normSym, indices] of bySymbol.entries()) {
    // Chronological ascending order for accurate entry -> close matching
    const chronoIndices = [...indices].sort(
      (a, b) => getTradeTimestampMs(result[a]) - getTradeTimestampMs(result[b])
    );

    const closingIndices: number[] = [];
    const openingIndices: number[] = [];

    for (const idx of chronoIndices) {
      if (isOpeningFillRecord(result[idx])) {
        openingIndices.push(idx);
      } else {
        closingIndices.push(idx);
        result[idx].reconciledStatus = 'CLOSED';
      }
    }

    const isSymbolCurrentlyOpen = openSymbols.has(normSym);

    for (let oi = 0; oi < openingIndices.length; oi++) {
      const entryIdx = openingIndices[oi];
      const entry = result[entryIdx];
      const entryTs = getTradeTimestampMs(entry);
      const nextEntryTs =
        oi + 1 < openingIndices.length ? getTradeTimestampMs(result[openingIndices[oi + 1]]) : Infinity;

      // (a) Find subsequent closing fills on the same symbol with timestamp >= entry.timestamp
      // First look inside the current trade cycle [entryTs - 1000ms, nextEntryTs]
      let matchedCloses = closingIndices
        .map((cIdx) => result[cIdx])
        .filter((closeRow) => {
          const closeTs = getTradeTimestampMs(closeRow);
          if (closeRow.orderId && entry.orderId && closeRow.orderId === entry.orderId) return false;
          return closeTs >= entryTs - 1000 && closeTs <= nextEntryTs + 1000;
        });

      // If user scaled in multiple times before a single closing fill after the last scale-in,
      // also allow matching the earliest subsequent closing fill after nextEntryTs
      if (matchedCloses.length === 0) {
        const laterClose = closingIndices
          .map((cIdx) => result[cIdx])
          .find((closeRow) => {
            const closeTs = getTradeTimestampMs(closeRow);
            if (closeRow.orderId && entry.orderId && closeRow.orderId === entry.orderId) return false;
            return closeTs >= entryTs - 1000;
          });
        if (laterClose) {
          matchedCloses = [laterClose];
        }
      }

      if (matchedCloses.length > 0) {
        let weightedExitNum = 0;
        let exitWeightDenom = 0;
        let summedNetPnl = 0;

        for (const c of matchedCloses) {
          const sz = Math.abs(Number(c.size || 0)) || 1;
          const px = Number(c.exitPrice || c.entryPrice || 0);
          if (px > 0) {
            weightedExitNum += px * sz;
            exitWeightDenom += sz;
          }
          const rawPnl = Number(c.realisedPnl || 0);
          const fee = Math.abs(Number(c.commission || 0));
          summedNetPnl += c.source === 'DELTA_FILL' && fee > 0 ? rawPnl - fee : rawPnl;
        }

        const lastClose = matchedCloses[matchedCloses.length - 1];
        const linkedExitPrice =
          exitWeightDenom > 0
            ? +(weightedExitNum / exitWeightDenom).toFixed(4)
            : Number(lastClose.exitPrice || lastClose.entryPrice || 0);
        const closeBadge = resolveTradeOutcomeStatusBadge({
          ...lastClose,
          realisedPnl: summedNetPnl,
          commission: 0,
          source: 'LOCAL_EXECUTION',
          isClosingFill: true,
        });

        result[entryIdx] = {
          ...entry,
          reconciledStatus: 'CLOSED_ENTRY',
          linkedExitPrice: linkedExitPrice > 0 ? linkedExitPrice : entry.linkedExitPrice,
          linkedRealizedPnl: +summedNetPnl.toFixed(2),
          linkedCloseOrderId: lastClose.orderId || entry.linkedCloseOrderId,
          linkedClosedAt: getTradeTimestampMs(lastClose) || entry.linkedClosedAt,
          linkedCloseLabel: closeBadge.label,
        };
      } else if (positionsAuthoritative && !isSymbolCurrentlyOpen) {
        // (b) Symbol currently has 0 open contracts in /v2/positions -> never leave stuck as Entry Open
        result[entryIdx] = {
          ...entry,
          reconciledStatus: 'CLOSED_ENTRY',
        };
      } else if (isSymbolCurrentlyOpen) {
        // Position is genuinely still open right now with no subsequent closing fill
        result[entryIdx] = {
          ...entry,
          reconciledStatus: 'ACTIVE_OPEN',
        };
      } else {
        // Preserve backend-reconciled status if already computed
        result[entryIdx] = {
          ...entry,
          reconciledStatus: entry.reconciledStatus || 'CLOSED_ENTRY',
        };
      }
    }
  }

  return result.sort((a, b) => getTradeTimestampMs(b) - getTradeTimestampMs(a));
}

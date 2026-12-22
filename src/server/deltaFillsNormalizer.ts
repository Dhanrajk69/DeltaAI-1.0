import type { ClosedTrade } from '../types.ts';
import { aggregateSplitPartialFills } from '../utils/tradeHistoryReconciler.ts';
import { extractStrategyGroupFromClientOrderId } from '../utils/optionsStrategyGrouper.ts';

export interface RawDeltaFill {
  id?: string | number;
  order_id?: string | number;
  product_id?: number;
  product_symbol?: string;
  symbol?: string;
  product?: {
    id?: number;
    symbol?: string;
    contract_type?: string;
    contract_value?: string | number;
  };
  side?: string;
  size?: string | number;
  price?: string | number;
  commission?: string | number;
  realized_pnl?: string | number | null;
  settled_pnl?: string | number | null;
  fill_type?: string;
  role?: string;
  created_at?: string | number;
  timestamp?: string | number;
  meta_data?: {
    pnl?: string | number | null;
    realized_pnl?: string | number | null;
    entry_price?: string | number | null;
    avg_entry_price?: string | number | null;
    position_side?: string;
    reduce_only?: boolean;
    is_closing?: boolean;
    source?: string;
    cashflow?: string | number;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

/**
 * Parses an exchange timestamp (ISO-8601 string, epoch seconds, ms, or microseconds)
 * into { ms, iso }. Returns null if invalid or absent so timestamp-less records
 * are never fabricated as "now".
 */
export function parseExchangeTimestamp(raw: unknown): { ms: number; iso: string } | null {
  if (raw === null || raw === undefined || raw === '') return null;

  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    let ms = raw;
    if (raw > 1e14) {
      // Microseconds (Delta Exchange often returns µs in `timestamp`)
      ms = Math.floor(raw / 1000);
    } else if (raw < 1e12) {
      // Seconds
      ms = Math.floor(raw * 1000);
    }
    const d = new Date(ms);
    if (!Number.isFinite(d.getTime())) return null;
    return { ms: d.getTime(), iso: d.toISOString() };
  }

  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    if (/^\d+(\.\d+)?$/.test(trimmed)) {
      return parseExchangeTimestamp(Number(trimmed));
    }
    const parsedMs = Date.parse(trimmed);
    if (!Number.isFinite(parsedMs) || parsedMs <= 0) return null;
    return { ms: parsedMs, iso: new Date(parsedMs).toISOString() };
  }

  return null;
}

function toFiniteNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function detectContractType(symbol: string, rawType?: string): string {
  const upperType = String(rawType || '').toLowerCase();
  if (upperType.includes('call')) return 'call_options';
  if (upperType.includes('put')) return 'put_options';
  if (upperType.includes('perpetual') || upperType.includes('future')) return 'perpetual_futures';

  const upperSym = symbol.toUpperCase();
  if (/^C-[A-Z0-9]+-\d+-\d+/.test(upperSym)) return 'call_options';
  if (/^P-[A-Z0-9]+-\d+-\d+/.test(upperSym)) return 'put_options';
  return 'perpetual_futures';
}

function normalizeInstrumentSymbol(rawSymbol: string): string {
  return String(rawSymbol || '')
    .trim()
    .toUpperCase();
}

function inferFillPositionSide(fill: RawDeltaFill, isClosingFill: boolean): 'LONG' | 'SHORT' {
  const explicitPosSide = String(fill.meta_data?.position_side || '').toUpperCase();
  if (explicitPosSide === 'LONG' || explicitPosSide === 'BUY') return 'LONG';
  if (explicitPosSide === 'SHORT' || explicitPosSide === 'SELL') return 'SHORT';

  const fillSide = String(fill.side || '').toLowerCase();
  // On Delta Exchange, closing a LONG is a 'sell' fill (closing SHORT is 'buy').
  // Opening a LONG is a 'buy' fill (opening SHORT is 'sell').
  if (isClosingFill) {
    return fillSide === 'buy' ? 'SHORT' : 'LONG';
  }
  return fillSide === 'sell' ? 'SHORT' : 'LONG';
}

/**
 * Normalizes raw Delta Exchange India `/v2/fills` records into canonical `ClosedTrade` records
 * with guaranteed full ISO-8601 `created_at` timestamps and deterministic `fillId`/`orderId` keys.
 *
 * Captures every closed BTCUSD, ETHUSD, SOLUSD, other perpetual, and Option fill.
 */
export function normalizeDeltaExchangeFills(rawFills: RawDeltaFill[]): ClosedTrade[] {
  if (!Array.isArray(rawFills) || rawFills.length === 0) return [];

  const normalized: ClosedTrade[] = [];

  for (const fill of rawFills) {
    if (!fill || typeof fill !== 'object') continue;

    const rawSymbol = String(fill.product_symbol || fill.product?.symbol || fill.symbol || '').trim();
    if (!rawSymbol) continue;
    const symbol = normalizeInstrumentSymbol(rawSymbol);

    const ts =
      parseExchangeTimestamp(fill.created_at) ||
      parseExchangeTimestamp(fill.timestamp);
    if (!ts) continue;

    const rawRealizedPnl =
      toFiniteNumber(fill.realized_pnl) ??
      toFiniteNumber(fill.meta_data?.realized_pnl) ??
      toFiniteNumber(fill.meta_data?.pnl) ??
      toFiniteNumber(fill.settled_pnl);

    const fillType = String(fill.fill_type || 'normal').toLowerCase();
    const exitPrice = toFiniteNumber(fill.price) ?? 0;
    const explicitEntryPrice =
      toFiniteNumber(fill.meta_data?.entry_price) ??
      toFiniteNumber(fill.meta_data?.avg_entry_price);
    const entryPrice = explicitEntryPrice ?? exitPrice;
    const size = Math.abs(toFiniteNumber(fill.size) ?? 0);
    if (size <= 0 && exitPrice <= 0) {
      continue;
    }

    const commission = Math.abs(toFiniteNumber(fill.commission) ?? 0);
    const realisedPnl = Number((rawRealizedPnl ?? 0).toFixed(4));
    const contractType = detectContractType(symbol, fill.product?.contract_type);

    const contractValue =
      toFiniteNumber(fill.product?.contract_value) ??
      (symbol.startsWith('BTC') ? 0.001 : symbol.startsWith('ETH') ? 0.01 : 1);
    const notionalUsd = Math.max(1, entryPrice * Math.max(1, size) * contractValue);
    const pnlPercent = Number(((realisedPnl / notionalUsd) * 100).toFixed(2));

    const fillId = fill.id !== undefined && fill.id !== null ? String(fill.id).trim() : undefined;
    const orderId =
      fill.order_id !== undefined && fill.order_id !== null ? String(fill.order_id).trim() : undefined;
    const id = fillId
      ? `delta-fill-${fillId}`
      : orderId
      ? `delta-order-${orderId}`
      : `delta-fill-${symbol}-${ts.ms}-${size}`;

    const isOption = contractType === 'call_options' || contractType === 'put_options';
    const hasDistinctEntryAndExit =
      explicitEntryPrice !== null &&
      explicitEntryPrice > 0 &&
      exitPrice > 0 &&
      Math.abs(explicitEntryPrice - exitPrice) > 1e-8;
    const isReduceOnly = fill.meta_data?.reduce_only === true || fill.meta_data?.is_closing === true;
    const hasExplicitCloseSignal =
      fillType === 'settlement' ||
      fillType === 'liquidation' ||
      fillType === 'adl' ||
      fillType === 'close' ||
      isReduceOnly ||
      hasDistinctEntryAndExit ||
      (rawRealizedPnl !== null && Math.abs(rawRealizedPnl) > 1e-8);
    const isClosingFill = hasExplicitCloseSignal;
    const isOpeningFill = !isClosingFill;
    const side = inferFillPositionSide(fill, isClosingFill);
    const reasonLabel =
      fillType === 'liquidation'
        ? 'Delta Exchange Liquidation Fill'
        : fillType === 'settlement'
        ? 'Delta Exchange Option Settlement'
        : isOption
        ? isClosingFill
          ? 'Delta Exchange Option Close Fill'
          : 'Delta Exchange Option Entry Fill'
        : isClosingFill
        ? 'Delta Exchange Perpetual Close Fill'
        : `Delta Exchange ${String(fill.side || '').toUpperCase() || 'ORDER'} Entry Open Fill`;

    const clientOrderId =
      String((fill as any).client_order_id || fill.meta_data?.client_order_id || '').trim() || undefined;
    const strategyGroupId = extractStrategyGroupFromClientOrderId(clientOrderId) || undefined;

    normalized.push({
      id,
      fillId,
      orderId,
      clientOrderId,
      strategyGroupId,
      symbol,
      side,
      size,
      entryPrice,
      exitPrice,
      realisedPnl: Number(realisedPnl.toFixed(2)),
      pnlPercent,
      openedAt: ts.ms,
      closedAt: ts.ms,
      created_at: ts.iso,
      commission: Number(commission.toFixed(4)),
      contractType,
      source: 'DELTA_FILL',
      reason: reasonLabel,
      mode: 'LIVE',
      isOpeningFill,
      isClosingFill,
      reduceOnly: isReduceOnly,
    });
  }

  return aggregateSplitPartialFills(normalized).sort((a, b) => b.closedAt - a.closedAt);
}

/**
 * Normalizes filled/closed orders from Delta Exchange India `/v2/orders/history`
 * into canonical `ClosedTrade` records so trade history stays complete even when
 * fills lack explicit closing metadata.
 */
export function normalizeDeltaOrderHistory(rawOrders: any[]): ClosedTrade[] {
  if (!Array.isArray(rawOrders) || rawOrders.length === 0) return [];

  const normalized: ClosedTrade[] = [];
  for (const ord of rawOrders) {
    if (!ord || typeof ord !== 'object') continue;
    const state = String(ord.state || '').toLowerCase();
    const totalSize = Math.abs(toFiniteNumber(ord.size) ?? 0);
    const unfilledSize = Math.abs(toFiniteNumber(ord.unfilled_size) ?? 0);
    const filledSize = Math.max(0, totalSize - unfilledSize);
    const avgFillPx =
      toFiniteNumber(ord.average_fill_price) ??
      toFiniteNumber(ord.limit_price) ??
      toFiniteNumber(ord.stop_price) ??
      0;

    // Only include executed/filled closed orders (ignore purely cancelled orders with 0 fills)
    if (filledSize <= 0 || (state !== 'closed' && state !== 'filled')) continue;

    const rawSymbol = String(ord.product_symbol || ord.product?.symbol || ord.symbol || '').trim();
    if (!rawSymbol) continue;
    const symbol = normalizeInstrumentSymbol(rawSymbol);

    const ts =
      parseExchangeTimestamp(ord.updated_at) ||
      parseExchangeTimestamp(ord.created_at) ||
      parseExchangeTimestamp(ord.timestamp);
    if (!ts) continue;

    const orderId = ord.id !== undefined && ord.id !== null ? String(ord.id).trim() : undefined;
    const sideRaw = String(ord.side || '').toLowerCase();
    const side: 'LONG' | 'SHORT' = ord.reduce_only
      ? sideRaw === 'buy'
        ? 'SHORT'
        : 'LONG'
      : sideRaw === 'sell'
      ? 'SHORT'
      : 'LONG';
    const contractType = detectContractType(symbol, ord.product?.contract_type);
    const commission = Math.abs(toFiniteNumber(ord.paid_commission) ?? toFiniteNumber(ord.commission) ?? 0);
    const rawOrderPnl = toFiniteNumber(ord.meta_data?.pnl) ?? toFiniteNumber(ord.realized_pnl);
    const realisedPnl = Number((rawOrderPnl ?? 0).toFixed(2));
    const explicitOrderEntry = toFiniteNumber(ord.meta_data?.entry_price);
    const entryPrice = explicitOrderEntry ?? avgFillPx;
    const hasDistinctOrderEntryExit =
      explicitOrderEntry !== null &&
      explicitOrderEntry > 0 &&
      avgFillPx > 0 &&
      Math.abs(explicitOrderEntry - avgFillPx) > 1e-8;
    const isReduceOnlyOrder = Boolean(ord.reduce_only);
    const isClosingOrder =
      isReduceOnlyOrder ||
      hasDistinctOrderEntryExit ||
      (rawOrderPnl !== null && Math.abs(rawOrderPnl) > 1e-8);
    const isOpeningOrder = !isClosingOrder;
    const contractValue =
      toFiniteNumber(ord.product?.contract_value) ??
      (symbol.startsWith('BTC') ? 0.001 : symbol.startsWith('ETH') ? 0.01 : 1);
    const notionalUsd = Math.max(1, entryPrice * Math.max(1, filledSize) * contractValue);
    const pnlPercent = Number(((realisedPnl / notionalUsd) * 100).toFixed(2));

    const orderClientId = String(ord.client_order_id || ord.meta_data?.client_order_id || '').trim() || undefined;
    const orderStrategyGroupId = extractStrategyGroupFromClientOrderId(orderClientId) || undefined;

    normalized.push({
      id: orderId ? `delta-order-${orderId}` : `delta-order-${symbol}-${ts.ms}-${filledSize}`,
      orderId,
      clientOrderId: orderClientId,
      strategyGroupId: orderStrategyGroupId,
      symbol,
      side,
      size: filledSize,
      entryPrice,
      exitPrice: avgFillPx,
      realisedPnl,
      pnlPercent,
      openedAt: parseExchangeTimestamp(ord.created_at)?.ms ?? ts.ms,
      closedAt: ts.ms,
      created_at: ts.iso,
      commission: Number(commission.toFixed(4)),
      contractType,
      source: 'DELTA_FILL',
      reason: isClosingOrder
        ? `Delta Exchange Close Order (${String(ord.order_type || 'market').toUpperCase()})`
        : `Delta Exchange Entry Open Order (${String(ord.order_type || 'market').toUpperCase()})`,
      mode: 'LIVE',
      isOpeningFill: isOpeningOrder,
      isClosingFill: isClosingOrder,
      reduceOnly: isReduceOnlyOrder,
    });
  }

  return normalized.sort((a, b) => b.closedAt - a.closedAt);
}

/**
 * Normalizes a persisted trade record so `created_at` (ISO-8601) and `closedAt` (epoch ms)
 * are always synchronized when a valid timestamp exists.
 */
export function ensureTradeTimestampFields(trade: any): ClosedTrade | null {
  if (!trade || typeof trade !== 'object') return null;
  const ts =
    parseExchangeTimestamp(trade.created_at) ||
    parseExchangeTimestamp(trade.closedAt) ||
    parseExchangeTimestamp(trade.timestamp);

  const normalized: any = {
    ...trade,
  };

  if (ts) {
    normalized.closedAt = ts.ms;
    normalized.created_at = ts.iso;
    if (!normalized.openedAt || !Number.isFinite(Number(normalized.openedAt))) {
      normalized.openedAt = ts.ms;
    }
  }

  if (normalized.fill_id && !normalized.fillId) {
    normalized.fillId = String(normalized.fill_id);
  }
  if (normalized.order_id && !normalized.orderId) {
    normalized.orderId = String(normalized.order_id);
  }
  if (!normalized.id) {
    normalized.id = normalized.fillId
      ? `delta-fill-${normalized.fillId}`
      : normalized.orderId
      ? `delta-order-${normalized.orderId}`
      : `th-${normalized.closedAt || 0}-${normalized.symbol || 'UNKNOWN'}`;
  }

  return normalized as ClosedTrade;
}

/**
 * Merges incoming Delta Exchange fills with persisted trades from `~/.deltaai-data/trades.json`,
 * deduplicating by `fillId` (`fill.id`), `orderId` (`order_id`), and `id`, while preserving
 * user journal metadata (`notes`, `sentimentTag`, `tags`, `lessonLearned`).
 */
export function mergeTradesDeduplicated(
  existingTrades: any[],
  incomingFills: ClosedTrade[],
  maxRecords = 2000
): ClosedTrade[] {
  const byCanonicalKey = new Map<string, ClosedTrade>();
  const fillIdToKey = new Map<string, string>();
  const orderIdToKey = new Map<string, string>();

  const registerRecord = (raw: any, preferIncomingFinancials: boolean) => {
    const rec = ensureTradeTimestampFields(raw);
    if (!rec) return;

    const fillId = rec.fillId ? String(rec.fillId).trim() : '';
    const orderId = rec.orderId ? String(rec.orderId).trim() : '';
    const id = String(rec.id || '').trim();

    let existingKey: string | undefined;
    if (fillId && fillIdToKey.has(fillId)) {
      existingKey = fillIdToKey.get(fillId);
    } else if (orderId && orderIdToKey.has(orderId)) {
      // Only match by orderId if fillIds don't explicitly conflict (a single order can have multiple partial fills)
      const candidateKey = orderIdToKey.get(orderId)!;
      const candidate = byCanonicalKey.get(candidateKey);
      if (!candidate?.fillId || !fillId || candidate.fillId === fillId) {
        existingKey = candidateKey;
      }
    } else if (id && byCanonicalKey.has(id)) {
      existingKey = id;
    }

    if (existingKey && byCanonicalKey.has(existingKey)) {
      const prev = byCanonicalKey.get(existingKey)!;
      const merged: ClosedTrade = preferIncomingFinancials
        ? {
            ...prev,
            ...rec,
            id: prev.id || rec.id,
            fillId: rec.fillId || prev.fillId,
            orderId: rec.orderId || prev.orderId,
            clientOrderId: rec.clientOrderId || prev.clientOrderId,
            strategyGroupId: rec.strategyGroupId || prev.strategyGroupId,
            strategyGroupName: rec.strategyGroupName || prev.strategyGroupName,
            // Always preserve user journal fields from local record
            notes: prev.notes ?? rec.notes,
            sentimentTag: prev.sentimentTag ?? rec.sentimentTag,
            tags: prev.tags ?? rec.tags,
            lessonLearned: prev.lessonLearned ?? rec.lessonLearned,
            journalUpdatedAt: prev.journalUpdatedAt ?? rec.journalUpdatedAt,
            created_at: rec.created_at || prev.created_at,
            closedAt: rec.closedAt || prev.closedAt,
          }
        : {
            ...rec,
            ...prev,
            fillId: prev.fillId || rec.fillId,
            orderId: prev.orderId || rec.orderId,
            clientOrderId: prev.clientOrderId || rec.clientOrderId,
            strategyGroupId: prev.strategyGroupId || rec.strategyGroupId,
            strategyGroupName: prev.strategyGroupName || rec.strategyGroupName,
            created_at: prev.created_at || rec.created_at,
            closedAt: prev.closedAt || rec.closedAt,
          };

      byCanonicalKey.set(existingKey, merged);
      if (merged.fillId) fillIdToKey.set(String(merged.fillId), existingKey);
      if (merged.orderId && !orderIdToKey.has(String(merged.orderId))) {
        orderIdToKey.set(String(merged.orderId), existingKey);
      }
    } else {
      const key = fillId ? `delta-fill-${fillId}` : id || `delta-order-${orderId}`;
      const stored: ClosedTrade = { ...rec, id: rec.id || key };
      byCanonicalKey.set(key, stored);
      if (fillId) fillIdToKey.set(fillId, key);
      if (orderId && !orderIdToKey.has(orderId)) orderIdToKey.set(orderId, key);
    }
  };

  for (const item of Array.isArray(existingTrades) ? existingTrades : []) {
    registerRecord(item, false);
  }
  for (const fill of Array.isArray(incomingFills) ? incomingFills : []) {
    registerRecord(fill, true);
  }

  return aggregateSplitPartialFills(Array.from(byCanonicalKey.values()))
    .sort((a, b) => Number(b.closedAt || 0) - Number(a.closedAt || 0))
    .slice(0, maxRecords);
}

import fs from 'fs';
import path from 'path';

export type OrderSafetyState =
  | 'CREATED'
  | 'SUBMITTED'
  | 'OPEN'
  | 'PARTIALLY_FILLED'
  | 'FILLED'
  | 'CANCELLED'
  | 'EXPIRED'
  | 'FAILED'
  | 'RECONCILING_UNCERTAIN';

export interface OrderSafetyTransition {
  from: OrderSafetyState | null;
  to: OrderSafetyState;
  timestampMs: number;
  note?: string;
}

export interface TrackedOrderSafetyRecord {
  idempotencyKey: string;
  clientOrderId: string;
  exchangeOrderId: string | null;
  accountScope: string;
  symbol: string;
  tradingMode?: 'PAPER' | 'LIVE';
  strategyId: string;
  signalId?: string | null;
  side: 'LONG' | 'SHORT' | 'BUY' | 'SELL';
  requestedContracts: number;
  filledContracts: number;
  remainingContracts: number;
  avgFillPrice: number | null;
  orderType: string;
  limitPrice: number | null;
  state: OrderSafetyState;
  retryCount: number;
  uncertainTimeoutCount: number;
  lastError: string | null;
  createdAtMs: number;
  updatedAtMs: number;
  lastExchangeUpdateMs?: number | null;
  expiresAtMs: number | null;
  history: OrderSafetyTransition[];
}

export interface OrderSafetyRegistrationInput {
  idempotencyKey: string;
  clientOrderId?: string;
  accountScope?: string;
  symbol: string;
  tradingMode?: 'PAPER' | 'LIVE';
  strategyId?: string;
  signalId?: string | null;
  side: 'LONG' | 'SHORT' | 'BUY' | 'SELL';
  requestedContracts: number;
  orderType: string;
  limitPrice?: number | null;
  ttlMs?: number | null;
  nowMs?: number;
}

export interface ExchangeOrderProbeRecord {
  id?: string | number;
  order_id?: string | number;
  client_order_id?: string | null;
  product_symbol?: string;
  symbol?: string;
  state?: string;
  size?: number | string;
  unfilled_size?: number | string;
  filled_size?: number | string;
  average_fill_price?: number | string | null;
  limit_price?: number | string | null;
}

const VALID_TRANSITIONS: Record<OrderSafetyState, ReadonlySet<OrderSafetyState>> = {
  CREATED: new Set([
    'SUBMITTED',
    'OPEN',
    'PARTIALLY_FILLED',
    'FILLED',
    'CANCELLED',
    'EXPIRED',
    'FAILED',
    'RECONCILING_UNCERTAIN',
  ]),
  SUBMITTED: new Set([
    'OPEN',
    'PARTIALLY_FILLED',
    'FILLED',
    'CANCELLED',
    'EXPIRED',
    'FAILED',
    'RECONCILING_UNCERTAIN',
  ]),
  OPEN: new Set([
    'PARTIALLY_FILLED',
    'FILLED',
    'CANCELLED',
    'EXPIRED',
    'FAILED',
    'RECONCILING_UNCERTAIN',
  ]),
  PARTIALLY_FILLED: new Set([
    'PARTIALLY_FILLED',
    'FILLED',
    'CANCELLED',
    'EXPIRED',
    'FAILED',
    'RECONCILING_UNCERTAIN',
  ]),
  RECONCILING_UNCERTAIN: new Set([
    'OPEN',
    'PARTIALLY_FILLED',
    'FILLED',
    'CANCELLED',
    'EXPIRED',
    'FAILED',
  ]),
  FILLED: new Set([]),
  CANCELLED: new Set([]),
  EXPIRED: new Set([]),
  FAILED: new Set(['SUBMITTED', 'CREATED']),
};

const ACTIVE_DEDUP_STATES: ReadonlySet<OrderSafetyState> = new Set([
  'CREATED',
  'SUBMITTED',
  'OPEN',
  'PARTIALLY_FILLED',
  'FILLED',
  'RECONCILING_UNCERTAIN',
]);

function normalizeExchangeOrderState(rawState: unknown, unfilled: number, total: number): OrderSafetyState {
  const s = String(rawState || '').trim().toLowerCase();
  if (s === 'closed' || s === 'filled') {
    return unfilled > 0 && unfilled < total ? 'PARTIALLY_FILLED' : 'FILLED';
  }
  if (s === 'cancelled' || s === 'canceled') return 'CANCELLED';
  if (s === 'expired') return 'EXPIRED';
  if (s === 'rejected' || s === 'failed') return 'FAILED';
  if (unfilled > 0 && unfilled < total) return 'PARTIALLY_FILLED';
  if (unfilled === 0 && total > 0 && s !== 'open' && s !== 'pending') return 'FILLED';
  return 'OPEN';
}

export class OrderSafetyEngine {
  private readonly filePath: string;
  private records = new Map<string, TrackedOrderSafetyRecord>();
  private symbolLocks = new Map<string, Promise<void>>();
  private duplicateBlocksCount = 0;
  private uncertainReconciliationsCount = 0;
  private rateLimitUntilMs = 0;
  private consecutive429Count = 0;

  constructor(dataDir: string) {
    this.filePath = path.join(dataDir, 'order_safety_state.json');
    this.loadFromDisk();
  }

  private loadFromDisk() {
    try {
      if (!fs.existsSync(this.filePath)) return;
      const raw = fs.readFileSync(this.filePath, 'utf8');
      if (!raw.trim()) return;
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed?.records)) {
        for (const r of parsed.records) {
          if (r && typeof r.idempotencyKey === 'string' && r.idempotencyKey) {
            this.records.set(r.idempotencyKey, r);
          }
        }
      }
      if (typeof parsed?.duplicateBlocksCount === 'number') {
        this.duplicateBlocksCount = parsed.duplicateBlocksCount;
      }
      if (typeof parsed?.uncertainReconciliationsCount === 'number') {
        this.uncertainReconciliationsCount = parsed.uncertainReconciliationsCount;
      }
    } catch {}
  }

  private persistToDisk() {
    try {
      const dir = path.dirname(this.filePath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      const all = Array.from(this.records.values())
        .sort((a, b) => b.updatedAtMs - a.updatedAtMs)
        .slice(0, 300);
      const tmp = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
      fs.writeFileSync(
        tmp,
        JSON.stringify(
          {
            records: all,
            duplicateBlocksCount: this.duplicateBlocksCount,
            uncertainReconciliationsCount: this.uncertainReconciliationsCount,
            updatedAtMs: Date.now(),
          },
          null,
          2
        ),
        'utf8'
      );
      fs.renameSync(tmp, this.filePath);
    } catch {}
  }

  /**
   * Serializes concurrent order submissions for the same accountScope + symbol
   * (e.g. Mac + Android + AutoPilot racing simultaneously).
   */
  async acquireSymbolOrderLock(accountScope: string, symbol: string): Promise<() => void> {
    const lockKey = `${accountScope.toUpperCase()}::${symbol.toUpperCase()}`;
    const prev = this.symbolLocks.get(lockKey) || Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const nextChain = prev.then(() => gate, () => gate);
    this.symbolLocks.set(lockKey, nextChain);
    await prev;
    return () => {
      release();
      if (this.symbolLocks.get(lockKey) === nextChain) {
        this.symbolLocks.delete(lockKey);
      }
    };
  }

  recordRateLimit429(retryAfterMs?: number, nowMs: number = Date.now()): number {
    this.consecutive429Count += 1;
    const expDelay = Math.min(30_000, 1000 * 2 ** Math.min(4, this.consecutive429Count - 1));
    const delayMs =
      typeof retryAfterMs === 'number' && Number.isFinite(retryAfterMs) && retryAfterMs > 0
        ? Math.min(60_000, retryAfterMs)
        : expDelay;
    this.rateLimitUntilMs = Math.max(this.rateLimitUntilMs, nowMs + delayMs);
    return delayMs;
  }

  clearRateLimit429() {
    this.consecutive429Count = 0;
    this.rateLimitUntilMs = 0;
  }

  getRateLimitBackoffRemainingMs(nowMs: number = Date.now()): number {
    return Math.max(0, this.rateLimitUntilMs - nowMs);
  }

  registerOrDeduplicateOrder(input: OrderSafetyRegistrationInput): {
    duplicate: boolean;
    record: TrackedOrderSafetyRecord;
    reason: string;
  } {
    const nowMs = input.nowMs ?? Date.now();
    const existing = this.records.get(input.idempotencyKey);
    if (existing && ACTIVE_DEDUP_STATES.has(existing.state)) {
      const notExpired = !existing.expiresAtMs || existing.expiresAtMs > nowMs;
      if (notExpired || existing.state === 'FILLED' || existing.state === 'OPEN' || existing.state === 'PARTIALLY_FILLED') {
        this.duplicateBlocksCount += 1;
        this.persistToDisk();
        return {
          duplicate: true,
          record: existing,
          reason: `Idempotency deduplication blocked duplicate order for key ${input.idempotencyKey} (current state: ${existing.state})`,
        };
      }
    }

    const reqContracts = Math.max(1, Math.round(Number(input.requestedContracts) || 1));
    const clientOrderId = input.clientOrderId || `ord-${input.idempotencyKey.slice(0, 28)}`;
    const record: TrackedOrderSafetyRecord = {
      idempotencyKey: input.idempotencyKey,
      clientOrderId,
      exchangeOrderId: null,
      accountScope: input.accountScope || 'DEFAULT',
      symbol: String(input.symbol || 'BTCUSD').toUpperCase(),
      tradingMode: input.tradingMode,
      strategyId: input.strategyId || 'MANUAL',
      signalId: input.signalId ?? null,
      side: input.side,
      requestedContracts: reqContracts,
      filledContracts: 0,
      remainingContracts: reqContracts,
      avgFillPrice: null,
      orderType: input.orderType,
      limitPrice: typeof input.limitPrice === 'number' && Number.isFinite(input.limitPrice) ? input.limitPrice : null,
      state: 'CREATED',
      retryCount: existing ? existing.retryCount + 1 : 0,
      uncertainTimeoutCount: existing ? existing.uncertainTimeoutCount : 0,
      lastError: null,
      createdAtMs: nowMs,
      updatedAtMs: nowMs,
      lastExchangeUpdateMs: null,
      expiresAtMs:
        typeof input.ttlMs === 'number' && Number.isFinite(input.ttlMs) && input.ttlMs > 0
          ? nowMs + input.ttlMs
          : null,
      history: [{ from: null, to: 'CREATED', timestampMs: nowMs, note: 'Order registered' }],
    };

    this.records.set(input.idempotencyKey, record);
    this.persistToDisk();
    return {
      duplicate: false,
      record,
      reason: 'Registered new order lifecycle record',
    };
  }

  transitionState(
    idempotencyKey: string,
    nextState: OrderSafetyState,
    patch?: {
      exchangeOrderId?: string | number | null;
      filledContracts?: number;
      avgFillPrice?: number | null;
      lastError?: string | null;
      note?: string;
      nowMs?: number;
    }
  ): TrackedOrderSafetyRecord | null {
    const rec = this.records.get(idempotencyKey);
    if (!rec) return null;

    const nowMs = patch?.nowMs ?? Date.now();
    const allowed = VALID_TRANSITIONS[rec.state];
    if (rec.state !== nextState && !allowed.has(nextState)) {
      return rec;
    }

    const prevState = rec.state;
    rec.state = nextState;
    rec.updatedAtMs = nowMs;

    if (patch?.exchangeOrderId !== undefined && patch.exchangeOrderId !== null) {
      rec.exchangeOrderId = String(patch.exchangeOrderId);
      rec.lastExchangeUpdateMs = nowMs;
    }
    if (typeof patch?.filledContracts === 'number' && Number.isFinite(patch.filledContracts)) {
      const filled = Math.max(0, Math.min(rec.requestedContracts, Math.round(patch.filledContracts)));
      rec.filledContracts = filled;
      rec.remainingContracts = Math.max(0, rec.requestedContracts - filled);
    } else if (nextState === 'FILLED') {
      rec.filledContracts = rec.requestedContracts;
      rec.remainingContracts = 0;
    }
    if (typeof patch?.avgFillPrice === 'number' && Number.isFinite(patch.avgFillPrice) && patch.avgFillPrice > 0) {
      rec.avgFillPrice = patch.avgFillPrice;
    }
    if (patch?.lastError !== undefined) {
      rec.lastError = patch.lastError;
    }
    if (nextState === 'RECONCILING_UNCERTAIN') {
      rec.uncertainTimeoutCount += 1;
    }

    rec.history.push({
      from: prevState,
      to: nextState,
      timestampMs: nowMs,
      note: patch?.note,
    });
    if (rec.history.length > 30) {
      rec.history = rec.history.slice(-30);
    }

    this.persistToDisk();
    return rec;
  }

  /**
   * Resolves uncertain timeouts / 5xx network errors by checking live exchange orders
   * and recent order history BEFORE permitting any retry.
   */
  async reconcileUncertainOrderTimeout(params: {
    idempotencyKey: string;
    fetchOpenOrders: () => Promise<ExchangeOrderProbeRecord[]>;
    fetchOrderHistory?: () => Promise<ExchangeOrderProbeRecord[]>;
    nowMs?: number;
  }): Promise<{
    foundOnExchange: boolean;
    resolvedState: OrderSafetyState;
    allowRetry: boolean;
    record: TrackedOrderSafetyRecord | null;
    summary: string;
  }> {
    const nowMs = params.nowMs ?? Date.now();
    const rec = this.records.get(params.idempotencyKey);
    if (!rec) {
      return {
        foundOnExchange: false,
        resolvedState: 'FAILED',
        allowRetry: false,
        record: null,
        summary: `No order safety record found for key ${params.idempotencyKey}`,
      };
    }

    if (rec.state !== 'RECONCILING_UNCERTAIN') {
      this.transitionState(params.idempotencyKey, 'RECONCILING_UNCERTAIN', {
        note: 'Timeout/uncertain response triggered mandatory exchange reconciliation',
        nowMs,
      });
    }
    this.uncertainReconciliationsCount += 1;

    let openList: ExchangeOrderProbeRecord[] = [];
    let historyList: ExchangeOrderProbeRecord[] = [];
    try {
      openList = await params.fetchOpenOrders();
    } catch {}
    if (params.fetchOrderHistory) {
      try {
        historyList = await params.fetchOrderHistory();
      } catch {}
    }

    const candidates = [...(openList || []), ...(historyList || [])];
    const matched = candidates.find((ord) => {
      const exId = ord.id != null ? String(ord.id) : ord.order_id != null ? String(ord.order_id) : '';
      const clId = String(ord.client_order_id || '');
      return (
        (rec.exchangeOrderId && exId === rec.exchangeOrderId) ||
        (rec.clientOrderId && clId === rec.clientOrderId)
      );
    });

    if (!matched) {
      this.transitionState(params.idempotencyKey, 'FAILED', {
        lastError: 'Order not found on exchange after timeout reconciliation — safe to retry with fresh key or bounded retry',
        note: 'Exchange probe found zero matching live/history order',
        nowMs,
      });
      return {
        foundOnExchange: false,
        resolvedState: 'FAILED',
        allowRetry: true,
        record: this.records.get(params.idempotencyKey) || null,
        summary: `Reconciled uncertain timeout for ${rec.clientOrderId}: not present on exchange; safe to retry.`,
      };
    }

    const total = Number(matched.size || rec.requestedContracts);
    const unfilled =
      matched.unfilled_size !== undefined
        ? Number(matched.unfilled_size)
        : matched.filled_size !== undefined
        ? Math.max(0, total - Number(matched.filled_size))
        : 0;
    const filled = Math.max(0, total - unfilled);
    const resolvedState = normalizeExchangeOrderState(matched.state, unfilled, total);
    const exId = matched.id ?? matched.order_id ?? rec.exchangeOrderId;
    const avgFill = matched.average_fill_price ? Number(matched.average_fill_price) : null;

    this.transitionState(params.idempotencyKey, resolvedState, {
      exchangeOrderId: exId,
      filledContracts: filled,
      avgFillPrice: avgFill,
      note: `Exchange timeout reconciliation matched order #${exId} (${resolvedState}, filled ${filled}/${total})`,
      nowMs,
    });

    const allowRetry = resolvedState === 'CANCELLED' || resolvedState === 'EXPIRED' || resolvedState === 'FAILED';
    return {
      foundOnExchange: true,
      resolvedState,
      allowRetry,
      record: this.records.get(params.idempotencyKey) || null,
      summary: `Reconciled uncertain timeout for ${rec.clientOrderId}: found on exchange #${exId} in state ${resolvedState} (${filled}/${total} filled). Retry ${allowRetry ? 'permitted' : 'blocked'}.`,
    };
  }

  getRecord(idempotencyKey: string): TrackedOrderSafetyRecord | null {
    return this.records.get(idempotencyKey) || null;
  }

  getOrdersByMode(mode: 'PAPER' | 'LIVE'): TrackedOrderSafetyRecord[] {
    const target = mode === 'LIVE' ? 'LIVE' : 'PAPER';
    return Array.from(this.records.values())
      .filter((r) => {
        if (r.tradingMode) return r.tradingMode === target;
        const scope = String(r.accountScope || '').toUpperCase();
        if (scope.includes('PAPER')) return target === 'PAPER';
        if (scope.includes('LIVE')) return target === 'LIVE';
        return target === 'LIVE';
      })
      .sort((a, b) => b.updatedAtMs - a.updatedAtMs);
  }

  /**
   * Development 2: Compares local open positions against authoritative exchange positions
   * to surface quantity mismatches, missing local records, or phantom local records.
   * Never performs blind order retries or destroys protective orders.
   */
  reconcilePositionsAgainstExchange(params: {
    mode: 'PAPER' | 'LIVE';
    localPositions: ReadonlyArray<{
      symbol: string;
      side: 'LONG' | 'SHORT';
      contracts: number;
      strategyId?: string;
    }>;
    exchangePositions: ReadonlyArray<{
      symbol: string;
      side: 'LONG' | 'SHORT';
      contracts: number;
    }>;
    nowMs?: number;
  }): {
    mode: 'PAPER' | 'LIVE';
    inSync: boolean;
    checkedAtMs: number;
    discrepancies: Array<{
      symbol: string;
      type: 'QTY_MISMATCH' | 'SIDE_MISMATCH' | 'MISSING_LOCAL' | 'PHANTOM_LOCAL';
      localSide: 'LONG' | 'SHORT' | null;
      localContracts: number;
      exchangeSide: 'LONG' | 'SHORT' | null;
      exchangeContracts: number;
      action: 'UPDATE_LOCAL_FROM_EXCHANGE' | 'IMPORT_EXCHANGE_POSITION' | 'FLAG_RECONCILIATION_REQUIRED';
      summary: string;
    }>;
  } {
    const nowMs = params.nowMs ?? Date.now();
    const normSym = (s: string) =>
      String(s || '')
        .toUpperCase()
        .replace(/[^A-Z0-9]/g, '')
        .replace(/USDT$/, 'USD');

    const localMap = new Map<string, { side: 'LONG' | 'SHORT'; contracts: number; strategyId?: string }>();
    for (const lp of params.localPositions || []) {
      const qty = Math.abs(Number(lp.contracts || 0));
      if (qty <= 0) continue;
      localMap.set(normSym(lp.symbol), { side: lp.side, contracts: qty, strategyId: lp.strategyId });
    }
    const exMap = new Map<string, { side: 'LONG' | 'SHORT'; contracts: number }>();
    for (const ep of params.exchangePositions || []) {
      const qty = Math.abs(Number(ep.contracts || 0));
      if (qty <= 0) continue;
      exMap.set(normSym(ep.symbol), { side: ep.side, contracts: qty });
    }

    const allSymbols = new Set<string>([...localMap.keys(), ...exMap.keys()]);
    const discrepancies: Array<{
      symbol: string;
      type: 'QTY_MISMATCH' | 'SIDE_MISMATCH' | 'MISSING_LOCAL' | 'PHANTOM_LOCAL';
      localSide: 'LONG' | 'SHORT' | null;
      localContracts: number;
      exchangeSide: 'LONG' | 'SHORT' | null;
      exchangeContracts: number;
      action: 'UPDATE_LOCAL_FROM_EXCHANGE' | 'IMPORT_EXCHANGE_POSITION' | 'FLAG_RECONCILIATION_REQUIRED';
      summary: string;
    }> = [];

    for (const symbol of allSymbols) {
      const loc = localMap.get(symbol);
      const ex = exMap.get(symbol);
      if (loc && !ex) {
        discrepancies.push({
          symbol,
          type: 'PHANTOM_LOCAL',
          localSide: loc.side,
          localContracts: loc.contracts,
          exchangeSide: null,
          exchangeContracts: 0,
          action: 'FLAG_RECONCILIATION_REQUIRED',
          summary: `${params.mode} ${symbol}: local shows ${loc.side} ${loc.contracts} cts, exchange shows flat`,
        });
      } else if (!loc && ex) {
        discrepancies.push({
          symbol,
          type: 'MISSING_LOCAL',
          localSide: null,
          localContracts: 0,
          exchangeSide: ex.side,
          exchangeContracts: ex.contracts,
          action: 'IMPORT_EXCHANGE_POSITION',
          summary: `${params.mode} ${symbol}: exchange holds ${ex.side} ${ex.contracts} cts missing locally`,
        });
      } else if (loc && ex) {
        if (loc.side !== ex.side) {
          discrepancies.push({
            symbol,
            type: 'SIDE_MISMATCH',
            localSide: loc.side,
            localContracts: loc.contracts,
            exchangeSide: ex.side,
            exchangeContracts: ex.contracts,
            action: 'FLAG_RECONCILIATION_REQUIRED',
            summary: `${params.mode} ${symbol}: local ${loc.side} ${loc.contracts} vs exchange ${ex.side} ${ex.contracts}`,
          });
        } else if (Math.abs(loc.contracts - ex.contracts) > 1e-6) {
          discrepancies.push({
            symbol,
            type: 'QTY_MISMATCH',
            localSide: loc.side,
            localContracts: loc.contracts,
            exchangeSide: ex.side,
            exchangeContracts: ex.contracts,
            action: 'UPDATE_LOCAL_FROM_EXCHANGE',
            summary: `${params.mode} ${symbol}: qty mismatch local ${loc.contracts} vs exchange ${ex.contracts}`,
          });
        }
      }
    }

    return {
      mode: params.mode,
      inSync: discrepancies.length === 0,
      checkedAtMs: nowMs,
      discrepancies,
    };
  }

  getPublicSnapshot(nowMs: number = Date.now()) {
    const all = Array.from(this.records.values()).sort((a, b) => b.updatedAtMs - a.updatedAtMs);
    const activeOrders = all.filter((r) => ACTIVE_DEDUP_STATES.has(r.state) && r.state !== 'FILLED');
    return {
      totalTracked: all.length,
      activeOrderCount: activeOrders.length,
      duplicateBlocksCount: this.duplicateBlocksCount,
      uncertainReconciliationsCount: this.uncertainReconciliationsCount,
      rateLimitBackoffRemainingMs: this.getRateLimitBackoffRemainingMs(nowMs),
      activeOrders: activeOrders.slice(0, 20),
      recentOrders: all.slice(0, 25),
    };
  }
}

const safetyEngineByDir = new Map<string, OrderSafetyEngine>();

export function getOrCreateOrderSafetyEngine(dataDir: string): OrderSafetyEngine {
  const existing = safetyEngineByDir.get(dataDir);
  if (existing) return existing;
  const created = new OrderSafetyEngine(dataDir);
  safetyEngineByDir.set(dataDir, created);
  return created;
}

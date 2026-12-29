import {
  DEFAULT_MAX_CONSECUTIVE_LOSSES,
  DEFAULT_MAX_DAILY_PERP_TRADES,
} from './pairSpecs.ts';
import {
  aggregateTradeLifecycles,
  classifyCompletedTradeOutcome,
  computeDailyLossMetricsFromLifecycles,
  computeNetRealizedPnlBreakdown,
  type TradeLifecycleLegInput,
} from './dailyGuardLossClassifier.ts';

export const PAPER_DAILY_GUARD_MAX_TRADES = DEFAULT_MAX_DAILY_PERP_TRADES; // 3
export const PAPER_DAILY_GUARD_MAX_LOSSES = DEFAULT_MAX_CONSECUTIVE_LOSSES; // 2

export const PAPER_DAILY_GUARD_SOURCE_LABEL = 'Authoritative Daily Guard';
export const PAPER_DAILY_GUARD_EVENT_NAME = 'PAPER_DAILY_GUARD_UPDATED';
export const PAPER_DAILY_GUARD_SSE_EVENT = 'paper-daily-guard';

const NON_QUALIFYING_STATUS_TOKENS = new Set([
  'SKIPPED',
  'REJECTED',
  'BLOCKED',
  'CANCELLED',
  'CANCELED',
  'FAILED',
  'EXPIRED',
  'NO_ORDER',
  'UNFILLED',
  'DRY_RUN',
  'SIGNAL_GENERATED',
  'TRIGGER_APPROVED',
  'ORDER_SUBMITTED',
  'PENDING',
  'INVALIDATED_BY_RESET',
]);

export interface PaperDailyGuardTradeEntry {
  id: string;
  positionId?: string;
  orderId?: string;
  tradeGroupId?: string;
  symbol?: string;
  submittedAt?: number;
  timestamp: number;
  mode: 'PAPER';
  status?: string;
  isOrderPlaced?: boolean;
  isPartialFill?: boolean;
}

export interface PaperDailyGuardOutcomeEntry {
  id: string;
  eventId?: string;
  fillId?: string;
  positionId?: string;
  orderId?: string;
  tradeGroupId?: string;
  symbol?: string;
  timestamp: number;
  pnl: number;
  grossPnl?: number;
  fees?: number;
  fundingCosts?: number;
  signedFunding?: number;
  otherCosts?: number;
  netRealizedPnl?: number;
  isPartial?: boolean;
  isFinalClose?: boolean;
  isLifecycleComplete?: boolean;
  processedEventIds?: string[];
  reason?: string;
  mode: 'PAPER';
  status?: string;
}

export interface PaperDailyGuardPendingOrder {
  orderId: string;
  symbol?: string;
  submittedAt: number;
  mode: 'PAPER';
}

export interface PaperDailyGuardPersistedState {
  version: number;
  guardVersion: number;
  mode: 'PAPER';
  utcDate: string;
  dailyGuardResetAt: number | null;
  resetInProgress: boolean;
  pendingOrders: PaperDailyGuardPendingOrder[];
  invalidatedOrderIds: string[];
  executedTrades: PaperDailyGuardTradeEntry[];
  closedOutcomes: PaperDailyGuardOutcomeEntry[];
  updatedAt: number;
  lastUpdated: string;
}

export interface PaperDailyGuardArchivedTradeLike {
  id?: string;
  eventId?: string;
  fillId?: string;
  positionId?: string;
  orderId?: string;
  tradeGroupId?: string;
  symbol?: string;
  openedAt?: number | string | null;
  closedAt?: number | string | null;
  created_at?: string | null;
  realisedPnl?: number | null;
  netRealizedPnl?: number | null;
  grossPnl?: number | null;
  fees?: number | null;
  commission?: number | null;
  fundingCosts?: number | null;
  fundingUsd?: number | null;
  otherCosts?: number | null;
  pnl?: number | null;
  reason?: string | null;
  status?: string | null;
  mode?: string | null;
  isOrderPlaced?: boolean;
  isPartial?: boolean;
  isFinalClose?: boolean;
  isLifecycleComplete?: boolean;
}

export interface PaperDailyGuardSnapshot {
  mode: 'PAPER';
  utcDate: string;
  utcDateKey: string;
  guardVersion: number;
  dailyGuardResetAt: number;
  dailyGuardResetAtIso: string | null;
  tradesToday: number;
  maxDailyTrades: number;
  remainingTrades: number;
  lossesToday: number;
  dailyLosses: number;
  maxDailyLosses: number;
  consecutiveLosses: number;
  maxConsecutiveLosses: number;
  isDailyCapReached: boolean;
  isLossStreakLocked: boolean;
  isLocked: boolean;
  resetInProgress: boolean;
  status: 'READY' | 'BLOCKED' | 'RESETTING';
  lockType: 'NONE' | 'DAILY_TRADE_CAP' | 'CONSECUTIVE_LOSS_LIMIT' | 'BOTH' | 'RESET_IN_PROGRESS';
  lockReason: string | null;
  blockingReason: string | null;
  source: typeof PAPER_DAILY_GUARD_SOURCE_LABEL;
  qualifyingTradeIds: string[];
  qualifyingLossIds: string[];
  pendingOrderIds: string[];
  todayRealisedPnl: number;
  resetsInLabel: string;
  cacheValid: boolean;
  updatedAt: number;
  lastUpdated: string;
}

function toTimestampMs(val: unknown): number {
  if (typeof val === 'number' && Number.isFinite(val) && val > 0) {
    return val < 1e12 ? Math.floor(val * 1000) : Math.floor(val);
  }
  if (typeof val === 'string' && val.trim().length > 0) {
    const parsed = Date.parse(val);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return 0;
}

export function getPaperGuardUtcDateKey(ms: number = Date.now()): string {
  const d = new Date(ms);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function formatTimeUntilNextUtcMidnight(nowMs: number): string {
  const now = new Date(nowMs);
  const nextMidnight = Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate() + 1,
    0,
    0,
    0,
    0
  );
  const diffMs = Math.max(0, nextMidnight - nowMs);
  const totalMinutes = Math.ceil(diffMs / 60_000);
  const hours = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  return `${hours}h ${String(mins).padStart(2, '0')}m`;
}

export function isQualifyingPaperGuardRecord(input: {
  mode?: string | null;
  status?: string | null;
  isOrderPlaced?: boolean;
}): boolean {
  if (String(input.mode || '').toUpperCase() !== 'PAPER') return false;
  if (input.isOrderPlaced === false) return false;
  if (input.status) {
    const upper = String(input.status).trim().toUpperCase();
    if (NON_QUALIFYING_STATUS_TOKENS.has(upper)) return false;
    if (
      upper.includes('SKIPPED') ||
      upper.includes('REJECTED') ||
      upper.includes('BLOCKED') ||
      upper.includes('NO_ORDER') ||
      upper.includes('CANCEL') ||
      upper.includes('SIGNAL_GENERATED') ||
      upper.includes('TRIGGER_APPROVED') ||
      upper.includes('ORDER_SUBMITTED') ||
      upper.includes('INVALIDATED_BY_RESET')
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Resolves the canonical deduplication key so partial fills or repeated events
 * for the same tradeGroup / position / order only ever count ONCE.
 */
function getCanonicalKey(entry: {
  id?: string;
  positionId?: string;
  orderId?: string;
  tradeGroupId?: string;
}): string {
  const groupId = String(entry.tradeGroupId || '').trim();
  if (groupId) return `grp:${groupId}`;
  const posId = String(entry.positionId || '').trim();
  if (posId) return `pos:${posId}`;
  const id = String(entry.id || '').trim();
  if (id) return `id:${id}`;
  const ordId = String(entry.orderId || '').trim();
  if (ordId) return `ord:${ordId}`;
  return '';
}

function getEffectiveResetMs(state: Pick<PaperDailyGuardPersistedState, 'dailyGuardResetAt'>): number {
  const raw = Number(state.dailyGuardResetAt || 0);
  return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 0;
}

export function createEmptyPaperDailyGuardState(
  nowMs: number = Date.now(),
  resetAt: number | null = null,
  guardVersion: number = 1
): PaperDailyGuardPersistedState {
  const safeReset =
    typeof resetAt === 'number' && Number.isFinite(resetAt) && resetAt > 0
      ? Math.floor(resetAt)
      : null;
  return {
    version: 2,
    guardVersion: Math.max(1, Math.floor(Number(guardVersion) || 1)),
    mode: 'PAPER',
    utcDate: getPaperGuardUtcDateKey(nowMs),
    dailyGuardResetAt: safeReset,
    resetInProgress: false,
    pendingOrders: [],
    invalidatedOrderIds: [],
    executedTrades: [],
    closedOutcomes: [],
    updatedAt: nowMs,
    lastUpdated: new Date(nowMs).toISOString(),
  };
}

function prunePaperDailyGuardTrades(
  trades: readonly PaperDailyGuardTradeEntry[],
  utcDate: string,
  resetAt: number,
  invalidatedOrderIds: ReadonlySet<string>
): PaperDailyGuardTradeEntry[] {
  const seen = new Set<string>();
  const out: PaperDailyGuardTradeEntry[] = [];
  for (const t of trades) {
    if (!isQualifyingPaperGuardRecord(t)) continue;
    if (t.orderId && invalidatedOrderIds.has(t.orderId)) continue;
    if (t.submittedAt && t.submittedAt > 0 && t.submittedAt <= resetAt) continue;
    if (t.timestamp <= resetAt) continue;
    if (getPaperGuardUtcDateKey(t.timestamp) !== utcDate) continue;
    const key = getCanonicalKey(t);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(t);
  }
  return out.slice(-500);
}

function prunePaperDailyGuardOutcomes(
  outcomes: readonly PaperDailyGuardOutcomeEntry[],
  utcDate: string,
  resetAt: number,
  invalidatedOrderIds: ReadonlySet<string>
): PaperDailyGuardOutcomeEntry[] {
  const seen = new Set<string>();
  const out: PaperDailyGuardOutcomeEntry[] = [];
  for (const o of outcomes) {
    if (!isQualifyingPaperGuardRecord(o)) continue;
    if (o.orderId && invalidatedOrderIds.has(o.orderId)) continue;
    if (o.timestamp <= resetAt) continue;
    if (getPaperGuardUtcDateKey(o.timestamp) !== utcDate) continue;
    const key = getCanonicalKey(o);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(o);
  }
  return out.slice(-500);
}

export function normalizePaperDailyGuardState(
  raw: unknown,
  nowMs: number = Date.now()
): PaperDailyGuardPersistedState {
  const utcDate = getPaperGuardUtcDateKey(nowMs);
  if (!raw || typeof raw !== 'object') {
    return createEmptyPaperDailyGuardState(nowMs, null, 1);
  }
  const obj = raw as Record<string, unknown>;
  const rawReset = Number(obj.dailyGuardResetAt || 0);
  const dailyGuardResetAt = Number.isFinite(rawReset) && rawReset > 0 ? Math.floor(rawReset) : null;
  const resetMs = dailyGuardResetAt ?? 0;
  const guardVersion = Math.max(1, Math.floor(Number(obj.guardVersion || 1)));

  const invalidatedOrderIds = Array.isArray(obj.invalidatedOrderIds)
    ? Array.from(
        new Set(
          obj.invalidatedOrderIds
            .map((id) => String(id || '').trim())
            .filter(Boolean)
        )
      ).slice(-200)
    : [];
  const invalidatedSet = new Set(invalidatedOrderIds);

  const pendingOrders: PaperDailyGuardPendingOrder[] = Array.isArray(obj.pendingOrders)
    ? obj.pendingOrders
        .filter((p): p is Record<string, unknown> => Boolean(p && typeof p === 'object'))
        .map((p) => ({
          orderId: String(p.orderId || '').trim(),
          symbol: p.symbol ? String(p.symbol).trim().toUpperCase() : undefined,
          submittedAt: toTimestampMs(p.submittedAt) || nowMs,
          mode: 'PAPER' as const,
        }))
        .filter((p) => p.orderId.length > 0 && !invalidatedSet.has(p.orderId) && p.submittedAt > resetMs)
        .slice(-100)
    : [];

  const executedTrades: PaperDailyGuardTradeEntry[] = Array.isArray(obj.executedTrades)
    ? obj.executedTrades
        .filter((t): t is Record<string, unknown> => Boolean(t && typeof t === 'object'))
        .map((t) => ({
          id: String(t.id || t.positionId || t.orderId || '').trim(),
          positionId: t.positionId ? String(t.positionId).trim() : undefined,
          orderId: t.orderId ? String(t.orderId).trim() : undefined,
          tradeGroupId: t.tradeGroupId ? String(t.tradeGroupId).trim() : undefined,
          symbol: t.symbol ? String(t.symbol).trim().toUpperCase() : undefined,
          submittedAt: toTimestampMs(t.submittedAt) || undefined,
          timestamp: toTimestampMs(t.timestamp),
          mode: 'PAPER' as const,
          status: t.status ? String(t.status) : 'EXECUTED',
          isOrderPlaced: t.isOrderPlaced !== false,
          isPartialFill: Boolean(t.isPartialFill),
        }))
        .filter((t) => t.id.length > 0 && t.timestamp > 0)
    : [];

  const closedOutcomes: PaperDailyGuardOutcomeEntry[] = Array.isArray(obj.closedOutcomes)
    ? obj.closedOutcomes
        .filter((t): t is Record<string, unknown> => Boolean(t && typeof t === 'object'))
        .map((t) => {
          const breakdown = computeNetRealizedPnlBreakdown({
            netRealizedPnl: t.netRealizedPnl as number | undefined,
            grossPnl: t.grossPnl as number | undefined,
            pnl: Number(t.pnl ?? 0),
            fees: t.fees as number | undefined,
            fundingCosts: t.fundingCosts as number | undefined,
            signedFunding: t.signedFunding as number | undefined,
            otherCosts: t.otherCosts as number | undefined,
          });
          return {
            id: String(t.id || t.positionId || '').trim(),
            eventId: t.eventId ? String(t.eventId).trim() : undefined,
            fillId: t.fillId ? String(t.fillId).trim() : undefined,
            positionId: t.positionId ? String(t.positionId).trim() : undefined,
            orderId: t.orderId ? String(t.orderId).trim() : undefined,
            tradeGroupId: t.tradeGroupId ? String(t.tradeGroupId).trim() : undefined,
            symbol: t.symbol ? String(t.symbol).trim().toUpperCase() : undefined,
            timestamp: toTimestampMs(t.timestamp),
            pnl: breakdown.netRealizedPnl,
            grossPnl: breakdown.grossPnl,
            fees: breakdown.fees,
            fundingCosts: breakdown.fundingCosts,
            signedFunding: breakdown.signedFunding,
            otherCosts: breakdown.otherCosts,
            netRealizedPnl: breakdown.netRealizedPnl,
            isPartial: typeof t.isPartial === 'boolean' ? t.isPartial : undefined,
            isFinalClose: typeof t.isFinalClose === 'boolean' ? t.isFinalClose : undefined,
            isLifecycleComplete: typeof t.isLifecycleComplete === 'boolean' ? t.isLifecycleComplete : true,
            processedEventIds: Array.isArray(t.processedEventIds)
              ? t.processedEventIds.map((x) => String(x || '').trim()).filter(Boolean)
              : undefined,
            reason: t.reason ? String(t.reason) : undefined,
            mode: 'PAPER' as const,
            status: t.status ? String(t.status) : 'CLOSED',
          };
        })
        .filter((t) => t.id.length > 0 && t.timestamp > 0)
    : [];

  const updatedAt = toTimestampMs(obj.updatedAt) || nowMs;

  return {
    version: 2,
    guardVersion,
    mode: 'PAPER',
    utcDate: String(obj.utcDate || utcDate),
    dailyGuardResetAt,
    resetInProgress: Boolean(obj.resetInProgress),
    pendingOrders,
    invalidatedOrderIds,
    executedTrades: prunePaperDailyGuardTrades(executedTrades, utcDate, resetMs, invalidatedSet),
    closedOutcomes: prunePaperDailyGuardOutcomes(closedOutcomes, utcDate, resetMs, invalidatedSet),
    updatedAt,
    lastUpdated: new Date(updatedAt).toISOString(),
  };
}

export function shouldAcceptIncomingGuardVersion(
  currentVersion: number | null | undefined,
  incomingVersion: number | null | undefined
): boolean {
  const cur = Number.isFinite(Number(currentVersion)) ? Number(currentVersion) : 0;
  const inc = Number.isFinite(Number(incomingVersion)) ? Number(incomingVersion) : 0;
  if (inc <= 0) return cur <= 0;
  return inc >= cur;
}

/**
 * Computes the single authoritative Paper Daily Guard snapshot from persisted state
 * plus optional archived Paper trades. Strictly enforces:
 * - Current UTC day only (automatic rollover at 00:00 UTC without deleting archives)
 * - Persistent `dailyGuardResetAt` watermark (excludes pre-reset records even if archived)
 * - Invalidated pre-reset pending order exclusion (prevents reset race condition)
 * - Deduplication by canonical tradeGroupId / positionId / id / orderId (no double counting partial fills)
 * - Exclusion of signal-only / submitted-only / skipped / rejected / blocked / non-order records
 * - Limits unchanged at 3 daily trades and 2 consecutive losses
 */
export function computePaperDailyGuardSnapshot(
  state: PaperDailyGuardPersistedState,
  options: {
    nowMs?: number;
    archivedPaperTrades?: readonly PaperDailyGuardArchivedTradeLike[] | null;
    maxDailyTrades?: number;
    maxConsecutiveLosses?: number;
    cacheValid?: boolean;
  } = {}
): PaperDailyGuardSnapshot {
  const nowMs =
    typeof options.nowMs === 'number' && Number.isFinite(options.nowMs) && options.nowMs > 0
      ? options.nowMs
      : Date.now();
  const utcDate = getPaperGuardUtcDateKey(nowMs);
  const resetAt = getEffectiveResetMs(state);
  const invalidatedSet = new Set(state.invalidatedOrderIds || []);

  const maxDailyTrades = Math.max(
    1,
    Math.floor(Number(options.maxDailyTrades ?? PAPER_DAILY_GUARD_MAX_TRADES))
  );
  const maxConsecutiveLosses = Math.max(
    1,
    Math.floor(Number(options.maxConsecutiveLosses ?? PAPER_DAILY_GUARD_MAX_LOSSES))
  );

  const executedKeys = new Set<string>();
  const qualifyingTrades: PaperDailyGuardTradeEntry[] = [];

  for (const t of state.executedTrades || []) {
    if (!isQualifyingPaperGuardRecord(t)) continue;
    if (t.orderId && invalidatedSet.has(t.orderId)) continue;
    if (t.submittedAt && t.submittedAt > 0 && t.submittedAt <= resetAt) continue;
    if (t.timestamp <= resetAt) continue;
    if (getPaperGuardUtcDateKey(t.timestamp) !== utcDate) continue;
    const key = getCanonicalKey(t);
    if (!key || executedKeys.has(key)) continue;
    executedKeys.add(key);
    qualifyingTrades.push(t);
  }

  const outcomeByKey = new Map<string, PaperDailyGuardOutcomeEntry>();
  for (const o of state.closedOutcomes || []) {
    if (!isQualifyingPaperGuardRecord(o)) continue;
    if (o.orderId && invalidatedSet.has(o.orderId)) continue;
    if (o.timestamp <= resetAt) continue;
    if (getPaperGuardUtcDateKey(o.timestamp) !== utcDate) continue;
    const key = getCanonicalKey(o);
    if (!key || outcomeByKey.has(key)) continue;
    outcomeByKey.set(key, o);
  }

  const archivedLegsByKey = new Map<string, TradeLifecycleLegInput[]>();
  if (Array.isArray(options.archivedPaperTrades)) {
    for (const raw of options.archivedPaperTrades) {
      if (!raw || typeof raw !== 'object') continue;
      if (
        !isQualifyingPaperGuardRecord({
          mode: raw.mode,
          status: raw.status ?? raw.reason,
          isOrderPlaced: raw.isOrderPlaced,
        })
      ) {
        continue;
      }
      if (raw.orderId && invalidatedSet.has(raw.orderId)) continue;
      const openedMs = toTimestampMs(raw.openedAt);
      const closedMs = toTimestampMs(raw.closedAt) || toTimestampMs(raw.created_at) || openedMs;
      const tradeEntryMs = openedMs || closedMs;
      const canonicalKey = getCanonicalKey({
        id: raw.id,
        positionId: raw.positionId,
        orderId: raw.orderId,
        tradeGroupId: raw.tradeGroupId,
      });
      if (!canonicalKey) continue;

      if (
        tradeEntryMs > resetAt &&
        getPaperGuardUtcDateKey(tradeEntryMs) === utcDate &&
        !executedKeys.has(canonicalKey)
      ) {
        if (closedMs > resetAt || openedMs > resetAt) {
          executedKeys.add(canonicalKey);
          qualifyingTrades.push({
            id: String(raw.id || raw.positionId || raw.orderId),
            positionId: raw.positionId ? String(raw.positionId) : undefined,
            orderId: raw.orderId ? String(raw.orderId) : undefined,
            tradeGroupId: raw.tradeGroupId ? String(raw.tradeGroupId) : undefined,
            symbol: raw.symbol ? String(raw.symbol).toUpperCase() : undefined,
            timestamp: tradeEntryMs,
            mode: 'PAPER',
            status: raw.status ? String(raw.status) : 'CLOSED',
            isOrderPlaced: true,
          });
        }
      }

      if (
        closedMs > resetAt &&
        getPaperGuardUtcDateKey(closedMs) === utcDate &&
        !outcomeByKey.has(canonicalKey)
      ) {
        const legList = archivedLegsByKey.get(canonicalKey) || [];
        legList.push({
          id: String(raw.id || raw.positionId || raw.orderId),
          eventId: raw.eventId ? String(raw.eventId) : undefined,
          fillId: raw.fillId ? String(raw.fillId) : undefined,
          positionId: raw.positionId ? String(raw.positionId) : undefined,
          orderId: raw.orderId ? String(raw.orderId) : undefined,
          tradeGroupId: raw.tradeGroupId ? String(raw.tradeGroupId) : undefined,
          symbol: raw.symbol ? String(raw.symbol).toUpperCase() : undefined,
          timestamp: closedMs,
          netRealizedPnl: raw.netRealizedPnl,
          grossPnl: raw.grossPnl,
          realisedPnl: raw.realisedPnl,
          pnl: raw.pnl,
          fees: raw.fees,
          commission: raw.commission,
          fundingCosts: raw.fundingCosts,
          fundingUsd: raw.fundingUsd,
          otherCosts: raw.otherCosts,
          reason: raw.reason ? String(raw.reason) : undefined,
          mode: 'PAPER',
          status: raw.status ? String(raw.status) : 'CLOSED',
          isPartial: raw.isPartial,
          isFinalClose: raw.isFinalClose,
          isLifecycleComplete: raw.isLifecycleComplete,
        });
        archivedLegsByKey.set(canonicalKey, legList);
      }
    }
  }

  for (const [canonicalKey, legs] of archivedLegsByKey.entries()) {
    const aggregated = aggregateTradeLifecycles(legs);
    const first = aggregated[0];
    if (!first) continue;
    outcomeByKey.set(canonicalKey, {
      id: first.id,
      positionId: first.positionId,
      orderId: first.orderId,
      tradeGroupId: first.tradeGroupId,
      symbol: first.symbol,
      timestamp: first.timestamp,
      pnl: first.netRealizedPnl,
      grossPnl: first.grossPnl,
      fees: first.fees,
      fundingCosts: first.fundingCosts,
      signedFunding: first.signedFunding,
      otherCosts: first.otherCosts,
      netRealizedPnl: first.netRealizedPnl,
      isLifecycleComplete: first.isLifecycleComplete,
      processedEventIds: first.processedEventIds,
      reason: first.exitReason,
      mode: 'PAPER',
      status: first.status || (first.isLifecycleComplete ? 'CLOSED' : 'OPEN'),
    });
  }

  const orderedLifecycles = Array.from(outcomeByKey.values())
    .map((o) => {
      const breakdown = computeNetRealizedPnlBreakdown({
        netRealizedPnl: o.netRealizedPnl ?? o.pnl,
        grossPnl: o.grossPnl,
        pnl: o.pnl,
        fees: o.fees,
        fundingCosts: o.fundingCosts,
        signedFunding: o.signedFunding,
        otherCosts: o.otherCosts,
      });
      const isComplete = o.isLifecycleComplete !== false;
      return {
        entry: o,
        netRealizedPnl: breakdown.netRealizedPnl,
        isComplete,
        classification: classifyCompletedTradeOutcome({
          isLifecycleComplete: isComplete,
          netRealizedPnl: breakdown.netRealizedPnl,
          exitReason: o.reason,
        }),
      };
    })
    .filter((item) => item.isComplete)
    .sort((a, b) => b.entry.timestamp - a.entry.timestamp);

  const lossOutcomes = orderedLifecycles
    .filter((item) => item.classification.countsAsDailyLoss)
    .map((item) => item.entry);
  const lossesToday = lossOutcomes.length;

  let consecutiveLosses = 0;
  for (const item of orderedLifecycles) {
    if (item.classification.countsAsDailyLoss) {
      consecutiveLosses += 1;
    } else if (item.classification.resetsConsecutiveStreak) {
      break;
    }
    // Break-even (netRealizedPnl === 0) leaves consecutiveLosses unchanged
  }

  const todayRealisedPnl = +orderedLifecycles.reduce((sum, item) => sum + item.netRealizedPnl, 0).toFixed(2);
  const tradesToday = qualifyingTrades.length;
  const isDailyCapReached = tradesToday >= maxDailyTrades;
  const isLossStreakLocked = consecutiveLosses >= maxConsecutiveLosses;
  const isResetting = Boolean(state.resetInProgress);
  const isLocked = isResetting || isDailyCapReached || isLossStreakLocked;

  let lockType: PaperDailyGuardSnapshot['lockType'] = 'NONE';
  let lockReason: string | null = null;
  if (isResetting) {
    lockType = 'RESET_IN_PROGRESS';
    lockReason = 'Paper Daily Guard reset in progress — new entries paused briefly';
  } else if (isDailyCapReached && isLossStreakLocked) {
    lockType = 'BOTH';
    lockReason = `Daily cap (${tradesToday}/${maxDailyTrades}) & loss streak (${consecutiveLosses}/${maxConsecutiveLosses}) hit`;
  } else if (isDailyCapReached) {
    lockType = 'DAILY_TRADE_CAP';
    lockReason = `UTC daily trade limit reached (${tradesToday}/${maxDailyTrades})`;
  } else if (isLossStreakLocked) {
    lockType = 'CONSECUTIVE_LOSS_LIMIT';
    lockReason = `Consecutive loss lockout (${consecutiveLosses}/${maxConsecutiveLosses} losses)`;
  }

  const status: PaperDailyGuardSnapshot['status'] = isResetting
    ? 'RESETTING'
    : isLocked
    ? 'BLOCKED'
    : 'READY';
  const updatedAt = state.updatedAt || nowMs;

  return {
    mode: 'PAPER',
    utcDate,
    utcDateKey: utcDate,
    guardVersion: Math.max(1, Math.floor(Number(state.guardVersion || 1))),
    dailyGuardResetAt: resetAt,
    dailyGuardResetAtIso: resetAt > 0 ? new Date(resetAt).toISOString() : null,
    tradesToday,
    maxDailyTrades,
    remainingTrades: Math.max(0, maxDailyTrades - tradesToday),
    lossesToday,
    dailyLosses: lossesToday,
    maxDailyLosses: maxConsecutiveLosses,
    consecutiveLosses,
    maxConsecutiveLosses,
    isDailyCapReached,
    isLossStreakLocked,
    isLocked,
    resetInProgress: isResetting,
    status,
    lockType,
    lockReason,
    blockingReason: lockReason,
    source: PAPER_DAILY_GUARD_SOURCE_LABEL,
    qualifyingTradeIds: qualifyingTrades.map((t) => t.positionId || t.id).slice(-20),
    qualifyingLossIds: lossOutcomes.map((o) => o.positionId || o.id).slice(-20),
    pendingOrderIds: (state.pendingOrders || []).map((p) => p.orderId).slice(-20),
    todayRealisedPnl,
    resetsInLabel: formatTimeUntilNextUtcMidnight(nowMs),
    cacheValid: options.cacheValid !== false,
    updatedAt,
    lastUpdated: new Date(updatedAt).toISOString(),
  };
}

export function applyPaperDailyGuardReset(
  nowMs: number = Date.now(),
  explicitResetAt?: number,
  prevState?: PaperDailyGuardPersistedState | null
): PaperDailyGuardPersistedState {
  const safeResetAt =
    typeof explicitResetAt === 'number' && Number.isFinite(explicitResetAt) && explicitResetAt > 0
      ? Math.max(Math.floor(explicitResetAt), nowMs)
      : nowMs;
  const prevVersion = Math.max(0, Math.floor(Number(prevState?.guardVersion || 0)));
  // Invalidate any pending pre-reset Paper orders so delayed fills cannot flip 0/3 back to 1/3
  const prevPendingIds = Array.isArray(prevState?.pendingOrders)
    ? prevState!.pendingOrders.map((p) => p.orderId).filter(Boolean)
    : [];
  const mergedInvalidated = Array.from(
    new Set([...(prevState?.invalidatedOrderIds || []), ...prevPendingIds])
  ).slice(-200);

  return {
    version: 2,
    guardVersion: prevVersion + 1,
    mode: 'PAPER',
    utcDate: getPaperGuardUtcDateKey(safeResetAt),
    dailyGuardResetAt: safeResetAt,
    resetInProgress: false,
    pendingOrders: [],
    invalidatedOrderIds: mergedInvalidated,
    executedTrades: [],
    closedOutcomes: [],
    updatedAt: safeResetAt,
    lastUpdated: new Date(safeResetAt).toISOString(),
  };
}

export function registerPaperGuardPendingOrder(
  state: PaperDailyGuardPersistedState,
  order: { orderId: string; symbol?: string; submittedAt?: number; mode?: string },
  nowMs: number = Date.now()
): PaperDailyGuardPersistedState {
  if (String(order.mode || 'PAPER').toUpperCase() !== 'PAPER') return state;
  const orderId = String(order.orderId || '').trim();
  if (!orderId) return state;
  if (state.resetInProgress) return state;
  const submittedAt = toTimestampMs(order.submittedAt) || nowMs;
  const resetAt = getEffectiveResetMs(state);
  if (submittedAt <= resetAt) return state;
  if ((state.invalidatedOrderIds || []).includes(orderId)) return state;
  if ((state.pendingOrders || []).some((p) => p.orderId === orderId)) return state;

  return {
    ...state,
    guardVersion: state.guardVersion + 1,
    pendingOrders: [
      ...(state.pendingOrders || []),
      {
        orderId,
        symbol: order.symbol ? String(order.symbol).toUpperCase() : undefined,
        submittedAt,
        mode: 'PAPER' as const,
      },
    ].slice(-100),
    updatedAt: nowMs,
    lastUpdated: new Date(nowMs).toISOString(),
  };
}

export function recordPaperGuardExecutedTrade(
  state: PaperDailyGuardPersistedState,
  entry: {
    id: string;
    positionId?: string;
    orderId?: string;
    tradeGroupId?: string;
    symbol?: string;
    submittedAt?: number;
    timestamp?: number;
    mode?: string;
    status?: string;
    isOrderPlaced?: boolean;
    isPartialFill?: boolean;
  },
  nowMs: number = Date.now()
): PaperDailyGuardPersistedState {
  if (
    !isQualifyingPaperGuardRecord({
      mode: entry.mode ?? 'PAPER',
      status: entry.status,
      isOrderPlaced: entry.isOrderPlaced,
    })
  ) {
    return state;
  }
  const utcDate = getPaperGuardUtcDateKey(nowMs);
  const resetAt = getEffectiveResetMs(state);
  const ts = toTimestampMs(entry.timestamp) || nowMs;
  const submittedAt = toTimestampMs(entry.submittedAt) || undefined;
  const invalidatedSet = new Set(state.invalidatedOrderIds || []);

  // Reject late-arriving fills from orders submitted before reset or explicitly invalidated by reset
  if (entry.orderId && invalidatedSet.has(entry.orderId)) return state;
  if (submittedAt && submittedAt <= resetAt) return state;
  if (ts <= resetAt) return state;

  // Late-arriving event from a prior UTC date stays scoped to its own UTC day and does not pollute today's count
  const eventUtcDate = getPaperGuardUtcDateKey(ts);
  if (eventUtcDate !== utcDate) {
    return state;
  }

  const remainingPending = entry.orderId
    ? (state.pendingOrders || []).filter((p) => p.orderId !== entry.orderId)
    : state.pendingOrders || [];

  const nextEntry: PaperDailyGuardTradeEntry = {
    id: String(entry.id || entry.positionId || entry.orderId || '').trim(),
    positionId: entry.positionId ? String(entry.positionId).trim() : undefined,
    orderId: entry.orderId ? String(entry.orderId).trim() : undefined,
    tradeGroupId: entry.tradeGroupId ? String(entry.tradeGroupId).trim() : undefined,
    symbol: entry.symbol ? String(entry.symbol).trim().toUpperCase() : undefined,
    submittedAt,
    timestamp: ts,
    mode: 'PAPER',
    status: entry.status ? String(entry.status) : 'EXECUTED',
    isOrderPlaced: true,
    isPartialFill: Boolean(entry.isPartialFill),
  };
  if (!nextEntry.id) return state;

  const baseTrades = prunePaperDailyGuardTrades(state.executedTrades || [], utcDate, resetAt, invalidatedSet);
  const baseOutcomes = prunePaperDailyGuardOutcomes(state.closedOutcomes || [], utcDate, resetAt, invalidatedSet);
  const nextKey = getCanonicalKey(nextEntry);
  if (!nextKey || baseTrades.some((t) => getCanonicalKey(t) === nextKey)) {
    return {
      ...state,
      utcDate,
      pendingOrders: remainingPending,
      executedTrades: baseTrades,
      closedOutcomes: baseOutcomes,
    };
  }

  return {
    version: 2,
    guardVersion: state.guardVersion + 1,
    mode: 'PAPER',
    utcDate,
    dailyGuardResetAt: state.dailyGuardResetAt,
    resetInProgress: false,
    pendingOrders: remainingPending,
    invalidatedOrderIds: state.invalidatedOrderIds || [],
    executedTrades: [...baseTrades, nextEntry].slice(-500),
    closedOutcomes: baseOutcomes,
    updatedAt: nowMs,
    lastUpdated: new Date(nowMs).toISOString(),
  };
}

export function recordPaperGuardClosedOutcome(
  state: PaperDailyGuardPersistedState,
  entry: {
    id: string;
    eventId?: string;
    fillId?: string;
    positionId?: string;
    orderId?: string;
    tradeGroupId?: string;
    symbol?: string;
    timestamp?: number;
    pnl?: number;
    grossPnl?: number;
    netRealizedPnl?: number;
    fees?: number;
    commission?: number;
    fundingCosts?: number;
    fundingUsd?: number;
    signedFunding?: number;
    otherCosts?: number;
    isPartial?: boolean;
    isFinalClose?: boolean;
    isLifecycleComplete?: boolean;
    reason?: string;
    mode?: string;
    status?: string;
  },
  nowMs: number = Date.now()
): PaperDailyGuardPersistedState {
  if (!isQualifyingPaperGuardRecord({ mode: entry.mode ?? 'PAPER', status: entry.status })) {
    return state;
  }
  const utcDate = getPaperGuardUtcDateKey(nowMs);
  const resetAt = getEffectiveResetMs(state);
  const ts = toTimestampMs(entry.timestamp) || nowMs;
  const invalidatedSet = new Set(state.invalidatedOrderIds || []);
  if (entry.orderId && invalidatedSet.has(entry.orderId)) return state;
  if (ts <= resetAt || getPaperGuardUtcDateKey(ts) !== utcDate) {
    return state;
  }

  const breakdown = computeNetRealizedPnlBreakdown({
    netRealizedPnl: entry.netRealizedPnl,
    grossPnl: entry.grossPnl,
    pnl: entry.pnl,
    fees: entry.fees,
    commission: entry.commission,
    fundingCosts: entry.fundingCosts,
    fundingUsd: entry.fundingUsd,
    signedFunding: entry.signedFunding,
    otherCosts: entry.otherCosts,
  });

  const entryId = String(entry.id || entry.positionId || entry.orderId || '').trim();
  if (!entryId) return state;
  const eventToken = String(entry.eventId || entry.fillId || entryId).trim();
  const isIncomingPartial = entry.isPartial === true || entry.isLifecycleComplete === false;
  const isIncomingFinal =
    entry.isFinalClose === true ||
    entry.isLifecycleComplete === true ||
    !isIncomingPartial;

  const nextOutcome: PaperDailyGuardOutcomeEntry = {
    id: entryId,
    eventId: entry.eventId ? String(entry.eventId).trim() : undefined,
    fillId: entry.fillId ? String(entry.fillId).trim() : undefined,
    positionId: entry.positionId ? String(entry.positionId).trim() : undefined,
    orderId: entry.orderId ? String(entry.orderId).trim() : undefined,
    tradeGroupId: entry.tradeGroupId ? String(entry.tradeGroupId).trim() : undefined,
    symbol: entry.symbol ? String(entry.symbol).trim().toUpperCase() : undefined,
    timestamp: ts,
    pnl: breakdown.netRealizedPnl,
    grossPnl: breakdown.grossPnl,
    fees: breakdown.fees,
    fundingCosts: breakdown.fundingCosts,
    signedFunding: breakdown.signedFunding,
    otherCosts: breakdown.otherCosts,
    netRealizedPnl: breakdown.netRealizedPnl,
    isPartial: isIncomingPartial,
    isFinalClose: isIncomingFinal,
    isLifecycleComplete: isIncomingFinal,
    processedEventIds: [eventToken],
    reason: entry.reason ? String(entry.reason) : undefined,
    mode: 'PAPER',
    status: entry.status ? String(entry.status) : isIncomingFinal ? 'CLOSED' : 'PARTIAL',
  };

  const baseTrades = prunePaperDailyGuardTrades(state.executedTrades || [], utcDate, resetAt, invalidatedSet);
  const baseOutcomes = prunePaperDailyGuardOutcomes(state.closedOutcomes || [], utcDate, resetAt, invalidatedSet);
  const nextKey = getCanonicalKey(nextOutcome);
  if (!nextKey) {
    return {
      ...state,
      utcDate,
      executedTrades: baseTrades,
      closedOutcomes: baseOutcomes,
    };
  }

  const existingIdx = baseOutcomes.findIndex((o) => getCanonicalKey(o) === nextKey);
  if (existingIdx !== -1) {
    const existing = baseOutcomes[existingIdx];
    const seenEvents = new Set<string>(
      existing.processedEventIds && existing.processedEventIds.length > 0
        ? existing.processedEventIds
        : [String(existing.eventId || existing.fillId || existing.id)]
    );

    // Deduplicate identical fill / close events
    if (seenEvents.has(eventToken)) {
      return {
        ...state,
        utcDate,
        executedTrades: baseTrades,
        closedOutcomes: baseOutcomes,
      };
    }

    // If the lifecycle is already finalized as a single full close and another non-partial duplicate close arrives
    // without a distinct fillId, do not double-count the same closed position.
    if (existing.isLifecycleComplete !== false && !isIncomingPartial && !entry.fillId && !entry.eventId) {
      return {
        ...state,
        utcDate,
        executedTrades: baseTrades,
        closedOutcomes: baseOutcomes,
      };
    }

    const existingBreakdown = computeNetRealizedPnlBreakdown({
      netRealizedPnl: existing.netRealizedPnl ?? existing.pnl,
      grossPnl: existing.grossPnl,
      pnl: existing.pnl,
      fees: existing.fees,
      fundingCosts: existing.fundingCosts,
      signedFunding: existing.signedFunding,
      otherCosts: existing.otherCosts,
    });

    const combinedGross = +(existingBreakdown.grossPnl + breakdown.grossPnl).toFixed(6);
    const combinedFees = +(existingBreakdown.fees + breakdown.fees).toFixed(6);
    const combinedFundingCosts = +(existingBreakdown.fundingCosts + breakdown.fundingCosts).toFixed(6);
    const combinedSignedFunding = +(existingBreakdown.signedFunding + breakdown.signedFunding).toFixed(6);
    const combinedOtherCosts = +(existingBreakdown.otherCosts + breakdown.otherCosts).toFixed(6);
    const combinedNet = +(existingBreakdown.netRealizedPnl + breakdown.netRealizedPnl).toFixed(6);
    const mergedComplete = existing.isLifecycleComplete === true || isIncomingFinal;

    const mergedOutcome: PaperDailyGuardOutcomeEntry = {
      ...existing,
      id: nextOutcome.id,
      timestamp: Math.max(existing.timestamp, nextOutcome.timestamp),
      pnl: combinedNet,
      grossPnl: combinedGross,
      fees: combinedFees,
      fundingCosts: combinedFundingCosts,
      signedFunding: combinedSignedFunding,
      otherCosts: combinedOtherCosts,
      netRealizedPnl: combinedNet,
      isPartial: !mergedComplete,
      isFinalClose: mergedComplete,
      isLifecycleComplete: mergedComplete,
      processedEventIds: [...Array.from(seenEvents), eventToken].slice(-50),
      reason: nextOutcome.reason || existing.reason,
      status: mergedComplete ? 'CLOSED' : 'PARTIAL',
    };

    const nextOutcomes = [...baseOutcomes];
    nextOutcomes[existingIdx] = mergedOutcome;
    return {
      version: 2,
      guardVersion: state.guardVersion + 1,
      mode: 'PAPER',
      utcDate,
      dailyGuardResetAt: state.dailyGuardResetAt,
      resetInProgress: false,
      pendingOrders: state.pendingOrders || [],
      invalidatedOrderIds: state.invalidatedOrderIds || [],
      executedTrades: baseTrades,
      closedOutcomes: nextOutcomes.slice(-500),
      updatedAt: nowMs,
      lastUpdated: new Date(nowMs).toISOString(),
    };
  }

  return {
    version: 2,
    guardVersion: state.guardVersion + 1,
    mode: 'PAPER',
    utcDate,
    dailyGuardResetAt: state.dailyGuardResetAt,
    resetInProgress: false,
    pendingOrders: state.pendingOrders || [],
    invalidatedOrderIds: state.invalidatedOrderIds || [],
    executedTrades: baseTrades,
    closedOutcomes: [...baseOutcomes, nextOutcome].slice(-500),
    updatedAt: nowMs,
    lastUpdated: new Date(nowMs).toISOString(),
  };
}

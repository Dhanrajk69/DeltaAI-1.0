export const NET_REALIZED_PNL_EPSILON = 1e-6;

export interface NetRealizedPnlInput {
  netRealizedPnl?: number | null;
  grossPnl?: number | null;
  realisedPnl?: number | null;
  realizedPnl?: number | null;
  pnl?: number | null;
  fees?: number | null;
  tradingFees?: number | null;
  commission?: number | null;
  fee?: number | null;
  fundingCosts?: number | null;
  fundingCost?: number | null;
  fundingUsd?: number | null;
  signedFunding?: number | null;
  realized_funding?: number | null;
  otherCosts?: number | null;
  executionCosts?: number | null;
  isNetPnl?: boolean;
}

export interface NetRealizedPnlBreakdown {
  grossPnl: number;
  fees: number;
  fundingCosts: number;
  otherCosts: number;
  signedFunding: number;
  netRealizedPnl: number;
}

export type CompletedTradeOutcomeKind = 'OPEN_OR_PARTIAL' | 'LOSS' | 'WIN' | 'BREAKEVEN';

export interface CompletedTradeOutcomeClassification {
  isCompleted: boolean;
  netRealizedPnl: number;
  outcome: CompletedTradeOutcomeKind;
  countsAsDailyLoss: boolean;
  resetsConsecutiveStreak: boolean;
  leavesStreakUnchanged: boolean;
  preservedExitReason?: string;
}

export interface TradeLifecycleLegInput extends NetRealizedPnlInput {
  id?: string;
  eventId?: string;
  fillId?: string;
  lifecycleId?: string;
  tradeGroupId?: string;
  positionId?: string;
  orderId?: string;
  symbol?: string;
  mode?: string;
  timestamp?: number;
  reason?: string;
  exitReason?: string;
  status?: string;
  isPartial?: boolean;
  isFinalClose?: boolean;
  isLifecycleComplete?: boolean;
}

export interface AggregatedTradeLifecycle {
  lifecycleKey: string;
  id: string;
  positionId?: string;
  orderId?: string;
  tradeGroupId?: string;
  symbol?: string;
  mode?: string;
  timestamp: number;
  grossPnl: number;
  fees: number;
  fundingCosts: number;
  otherCosts: number;
  signedFunding: number;
  netRealizedPnl: number;
  isLifecycleComplete: boolean;
  exitReason?: string;
  status?: string;
  processedEventIds: string[];
  legCount: number;
  classification: CompletedTradeOutcomeClassification;
}

function finiteOrZero(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function hasFiniteNumber(value: unknown): value is number {
  return value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value));
}

export function roundUsd(value: number, decimals: number = 6): number {
  if (!Number.isFinite(value)) return 0;
  const factor = Math.pow(10, decimals);
  const rounded = Math.round(value * factor) / factor;
  return Object.is(rounded, -0) ? 0 : rounded;
}

/**
 * Computes net realized P&L for a closed trade or exit fill:
 * Net Realized P&L = Gross Realized P&L - Trading Fees - Funding Costs - Other Execution Costs (+ signed funding cashflows).
 */
export function computeNetRealizedPnlBreakdown(input: NetRealizedPnlInput): NetRealizedPnlBreakdown {
  const feeMag = Math.abs(
    finiteOrZero(input.fees ?? input.tradingFees ?? input.commission ?? input.fee ?? 0)
  );
  const fundingCostMag = Math.abs(
    finiteOrZero(input.fundingCosts ?? input.fundingCost ?? input.fundingUsd ?? 0)
  );
  const signedFunding = finiteOrZero(input.signedFunding ?? input.realized_funding ?? 0);
  const otherCostMag = Math.abs(finiteOrZero(input.otherCosts ?? input.executionCosts ?? 0));

  const hasExplicitNet = hasFiniteNumber(input.netRealizedPnl);
  const hasExplicitGross = hasFiniteNumber(input.grossPnl);
  const fallbackPnl = finiteOrZero(input.realisedPnl ?? input.realizedPnl ?? input.pnl ?? 0);

  if (hasExplicitNet) {
    const net = roundUsd(Number(input.netRealizedPnl));
    const gross = hasExplicitGross
      ? roundUsd(Number(input.grossPnl))
      : roundUsd(net + feeMag + fundingCostMag + otherCostMag - signedFunding);
    return {
      grossPnl: gross,
      fees: roundUsd(feeMag),
      fundingCosts: roundUsd(fundingCostMag),
      otherCosts: roundUsd(otherCostMag),
      signedFunding: roundUsd(signedFunding),
      netRealizedPnl: net,
    };
  }

  const hasCostAdjustments =
    hasFiniteNumber(input.fees) ||
    hasFiniteNumber(input.tradingFees) ||
    hasFiniteNumber(input.commission) ||
    hasFiniteNumber(input.fee) ||
    hasFiniteNumber(input.fundingCosts) ||
    hasFiniteNumber(input.fundingCost) ||
    hasFiniteNumber(input.fundingUsd) ||
    hasFiniteNumber(input.signedFunding) ||
    hasFiniteNumber(input.realized_funding) ||
    hasFiniteNumber(input.otherCosts) ||
    hasFiniteNumber(input.executionCosts);

  if (input.isNetPnl && !hasExplicitGross) {
    const net = roundUsd(fallbackPnl);
    return {
      grossPnl: roundUsd(net + feeMag + fundingCostMag + otherCostMag - signedFunding),
      fees: roundUsd(feeMag),
      fundingCosts: roundUsd(fundingCostMag),
      otherCosts: roundUsd(otherCostMag),
      signedFunding: roundUsd(signedFunding),
      netRealizedPnl: net,
    };
  }

  const gross = hasExplicitGross ? finiteOrZero(input.grossPnl) : fallbackPnl;
  const net = hasCostAdjustments || hasExplicitGross
    ? roundUsd(gross - feeMag - fundingCostMag - otherCostMag + signedFunding)
    : roundUsd(gross);

  return {
    grossPnl: roundUsd(gross),
    fees: roundUsd(feeMag),
    fundingCosts: roundUsd(fundingCostMag),
    otherCosts: roundUsd(otherCostMag),
    signedFunding: roundUsd(signedFunding),
    netRealizedPnl: net,
  };
}

export function computeNetRealizedPnl(input: NetRealizedPnlInput): number {
  return computeNetRealizedPnlBreakdown(input).netRealizedPnl;
}

/**
 * Classifies a completed trade strictly by its Net Realized P&L.
 * Exit reason (e.g. RATCHET_SL, TRAILING_STOP, INITIAL_SL, TP, MANUAL_CLOSE)
 * is preserved for reporting only and NEVER determines whether a trade counts as a loss.
 */
export function classifyCompletedTradeOutcome(params: {
  isLifecycleComplete?: boolean;
  netRealizedPnl: number;
  exitReason?: string;
}): CompletedTradeOutcomeClassification {
  const isCompleted = params.isLifecycleComplete !== false;
  const net = roundUsd(Number.isFinite(params.netRealizedPnl) ? params.netRealizedPnl : 0);

  if (!isCompleted) {
    return {
      isCompleted: false,
      netRealizedPnl: net,
      outcome: 'OPEN_OR_PARTIAL',
      countsAsDailyLoss: false,
      resetsConsecutiveStreak: false,
      leavesStreakUnchanged: true,
      preservedExitReason: params.exitReason,
    };
  }

  if (net < -NET_REALIZED_PNL_EPSILON) {
    return {
      isCompleted: true,
      netRealizedPnl: net,
      outcome: 'LOSS',
      countsAsDailyLoss: true,
      resetsConsecutiveStreak: false,
      leavesStreakUnchanged: false,
      preservedExitReason: params.exitReason,
    };
  }

  if (net > NET_REALIZED_PNL_EPSILON) {
    return {
      isCompleted: true,
      netRealizedPnl: net,
      outcome: 'WIN',
      countsAsDailyLoss: false,
      resetsConsecutiveStreak: true,
      leavesStreakUnchanged: false,
      preservedExitReason: params.exitReason,
    };
  }

  return {
    isCompleted: true,
    netRealizedPnl: 0,
    outcome: 'BREAKEVEN',
    countsAsDailyLoss: false,
    resetsConsecutiveStreak: false,
    leavesStreakUnchanged: true,
    preservedExitReason: params.exitReason,
  };
}

export function resolveTradeLifecycleKey(entry: {
  lifecycleId?: string;
  tradeGroupId?: string;
  positionId?: string;
  id?: string;
  orderId?: string;
}): string {
  const lifecycleId = String(entry.lifecycleId || '').trim();
  if (lifecycleId) return `lc:${lifecycleId}`;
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

function resolveLegEventId(leg: TradeLifecycleLegInput): string {
  const explicitEvent = String(leg.eventId || leg.fillId || '').trim();
  if (explicitEvent) return explicitEvent;
  const id = String(leg.id || '').trim();
  if (id) return id;
  const orderId = String(leg.orderId || '').trim();
  const ts = Number(leg.timestamp || 0);
  if (orderId) return `${orderId}:${ts}`;
  return `leg:${ts}:${roundUsd(finiteOrZero(leg.netRealizedPnl ?? leg.grossPnl ?? leg.realisedPnl ?? leg.pnl))}`;
}

/**
 * Aggregates partial-exit legs and duplicate fill events per trade lifecycle
 * so partial TP + runner exits are evaluated on total lifecycle net realized P&L,
 * incomplete/open positions do not count early, and duplicate fills are ignored.
 */
export function aggregateTradeLifecycles(
  legs: readonly TradeLifecycleLegInput[]
): AggregatedTradeLifecycle[] {
  interface MutableBucket {
    lifecycleKey: string;
    id: string;
    positionId?: string;
    orderId?: string;
    tradeGroupId?: string;
    symbol?: string;
    mode?: string;
    timestamp: number;
    grossPnl: number;
    fees: number;
    fundingCosts: number;
    otherCosts: number;
    signedFunding: number;
    netRealizedPnl: number;
    hasFinalLeg: boolean;
    explicitIncompleteOnly: boolean;
    exitReason?: string;
    status?: string;
    seenEventIds: Set<string>;
    processedEventIds: string[];
    legCount: number;
  }

  const buckets = new Map<string, MutableBucket>();

  for (const leg of legs) {
    if (!leg || typeof leg !== 'object') continue;
    const key = resolveTradeLifecycleKey(leg);
    if (!key) continue;

    const eventId = resolveLegEventId(leg);
    const breakdown = computeNetRealizedPnlBreakdown(leg);
    const ts = Number.isFinite(Number(leg.timestamp)) && Number(leg.timestamp) > 0 ? Number(leg.timestamp) : 0;
    const legIsFinal =
      leg.isFinalClose === true ||
      leg.isLifecycleComplete === true ||
      (leg.isPartial !== true && leg.isLifecycleComplete !== false);
    const legIsOpenOrPartialOnly = leg.isLifecycleComplete === false || leg.isPartial === true;

    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = {
        lifecycleKey: key,
        id: String(leg.id || leg.positionId || leg.orderId || key),
        positionId: leg.positionId ? String(leg.positionId).trim() : undefined,
        orderId: leg.orderId ? String(leg.orderId).trim() : undefined,
        tradeGroupId: leg.tradeGroupId ? String(leg.tradeGroupId).trim() : undefined,
        symbol: leg.symbol ? String(leg.symbol).trim().toUpperCase() : undefined,
        mode: leg.mode ? String(leg.mode).trim().toUpperCase() : undefined,
        timestamp: ts,
        grossPnl: breakdown.grossPnl,
        fees: breakdown.fees,
        fundingCosts: breakdown.fundingCosts,
        otherCosts: breakdown.otherCosts,
        signedFunding: breakdown.signedFunding,
        netRealizedPnl: breakdown.netRealizedPnl,
        hasFinalLeg: legIsFinal,
        explicitIncompleteOnly: !legIsFinal && legIsOpenOrPartialOnly,
        exitReason: leg.exitReason || leg.reason,
        status: leg.status,
        seenEventIds: new Set([eventId]),
        processedEventIds: [eventId],
        legCount: 1,
      };
      buckets.set(key, bucket);
      continue;
    }

    if (bucket.seenEventIds.has(eventId)) {
      continue;
    }
    bucket.seenEventIds.add(eventId);
    bucket.processedEventIds.push(eventId);
    bucket.legCount += 1;

    bucket.grossPnl = roundUsd(bucket.grossPnl + breakdown.grossPnl);
    bucket.fees = roundUsd(bucket.fees + breakdown.fees);
    bucket.fundingCosts = roundUsd(bucket.fundingCosts + breakdown.fundingCosts);
    bucket.otherCosts = roundUsd(bucket.otherCosts + breakdown.otherCosts);
    bucket.signedFunding = roundUsd(bucket.signedFunding + breakdown.signedFunding);
    bucket.netRealizedPnl = roundUsd(bucket.netRealizedPnl + breakdown.netRealizedPnl);

    if (ts >= bucket.timestamp) {
      bucket.timestamp = ts;
      if (leg.exitReason || leg.reason) bucket.exitReason = leg.exitReason || leg.reason;
      if (leg.status) bucket.status = leg.status;
      if (leg.id) bucket.id = String(leg.id);
    }
    if (!bucket.positionId && leg.positionId) bucket.positionId = String(leg.positionId).trim();
    if (!bucket.orderId && leg.orderId) bucket.orderId = String(leg.orderId).trim();
    if (!bucket.tradeGroupId && leg.tradeGroupId) bucket.tradeGroupId = String(leg.tradeGroupId).trim();
    if (!bucket.symbol && leg.symbol) bucket.symbol = String(leg.symbol).trim().toUpperCase();

    if (legIsFinal) {
      bucket.hasFinalLeg = true;
      bucket.explicitIncompleteOnly = false;
    }
  }

  return Array.from(buckets.values())
    .map((b) => {
      const isLifecycleComplete = b.hasFinalLeg && !b.explicitIncompleteOnly;
      const classification = classifyCompletedTradeOutcome({
        isLifecycleComplete,
        netRealizedPnl: b.netRealizedPnl,
        exitReason: b.exitReason,
      });
      return {
        lifecycleKey: b.lifecycleKey,
        id: b.id,
        positionId: b.positionId,
        orderId: b.orderId,
        tradeGroupId: b.tradeGroupId,
        symbol: b.symbol,
        mode: b.mode,
        timestamp: b.timestamp,
        grossPnl: b.grossPnl,
        fees: b.fees,
        fundingCosts: b.fundingCosts,
        otherCosts: b.otherCosts,
        signedFunding: b.signedFunding,
        netRealizedPnl: b.netRealizedPnl,
        isLifecycleComplete,
        exitReason: b.exitReason,
        status: b.status,
        processedEventIds: b.processedEventIds,
        legCount: b.legCount,
        classification,
      };
    })
    .sort((a, b) => b.timestamp - a.timestamp);
}

export interface DailyLossLifecycleSummary {
  lossesToday: number;
  dailyLosses: number;
  consecutiveLosses: number;
  todayRealisedPnl: number;
  completedCount: number;
  qualifyingLossIds: string[];
}

export function computeDailyLossMetricsFromLifecycles(
  lifecycles: readonly AggregatedTradeLifecycle[]
): DailyLossLifecycleSummary {
  const completed = [...lifecycles]
    .filter((l) => l.isLifecycleComplete)
    .sort((a, b) => b.timestamp - a.timestamp);

  const losing = completed.filter((l) => l.classification.countsAsDailyLoss);
  let consecutiveLosses = 0;
  for (const item of completed) {
    if (item.classification.countsAsDailyLoss) {
      consecutiveLosses += 1;
    } else if (item.classification.resetsConsecutiveStreak) {
      break;
    }
    // Break-even (net === 0) leaves consecutive loss streak unchanged
  }

  const todayRealisedPnl = roundUsd(
    completed.reduce((sum, l) => sum + l.netRealizedPnl, 0),
    2
  );

  return {
    lossesToday: losing.length,
    dailyLosses: losing.length,
    consecutiveLosses,
    todayRealisedPnl,
    completedCount: completed.length,
    qualifyingLossIds: losing.map((l) => l.positionId || l.id),
  };
}

export interface ExtractedExchangeFillMetrics {
  fillId: string;
  symbol: string;
  positionId?: string;
  orderId?: string;
  tradeGroupId?: string;
  grossPnl: number;
  fees: number;
  fundingCosts: number;
  signedFunding: number;
  otherCosts: number;
  netRealizedPnl: number;
  isClosingFill: boolean;
  exitReason: string;
  timestampMs: number;
}

export function extractExchangeFillNetMetrics(
  fill: Record<string, any>,
  fallbackSymbol: string = 'BTCUSD',
  nowMs: number = Date.now()
): ExtractedExchangeFillMetrics | null {
  if (!fill || typeof fill !== 'object') return null;
  const fillId = String(fill.id || fill.fill_id || fill.order_id || '').trim();
  if (!fillId) return null;

  const symbol = String(fill.product_symbol || fill.symbol || fallbackSymbol).trim().toUpperCase();
  const grossPnl = finiteOrZero(fill.gross_pnl ?? fill.grossPnl ?? fill.realized_pnl ?? fill.pnl ?? fill.realizedPnl ?? 0);
  const fees = Math.abs(finiteOrZero(fill.fees ?? fill.fee ?? fill.commission ?? 0));
  const fundingCosts = Math.abs(finiteOrZero(fill.funding_cost ?? fill.fundingCosts ?? 0));
  const signedFunding = finiteOrZero(fill.realized_funding ?? fill.funding ?? 0);
  const otherCosts = Math.abs(finiteOrZero(fill.other_costs ?? fill.otherCosts ?? 0));

  const explicitNet = hasFiniteNumber(fill.net_realized_pnl ?? fill.netRealizedPnl)
    ? Number(fill.net_realized_pnl ?? fill.netRealizedPnl)
    : undefined;

  const netRealizedPnl =
    explicitNet !== undefined
      ? roundUsd(explicitNet)
      : roundUsd(grossPnl - fees - fundingCosts - otherCosts + signedFunding);

  const isClosingFlag = Boolean(
    fill.reduce_only ||
      fill.is_closing ||
      fill.meta_data?.reduce_only ||
      String(fill.role || '').toLowerCase() === 'close' ||
      String(fill.exit_reason || fill.exitReason || '').trim().length > 0
  );
  const isClosingFill = isClosingFlag || Math.abs(grossPnl) > NET_REALIZED_PNL_EPSILON || Math.abs(netRealizedPnl) > NET_REALIZED_PNL_EPSILON;

  const rawTs =
    typeof fill.created_at === 'number'
      ? (fill.created_at < 1e12 ? fill.created_at * 1000 : fill.created_at)
      : fill.created_at
      ? Date.parse(String(fill.created_at))
      : Number(fill.timestamp || nowMs);
  const timestampMs = Number.isFinite(rawTs) && rawTs > 0 ? rawTs : nowMs;

  const exitReason = String(
    fill.exit_reason ||
      fill.exitReason ||
      fill.reason ||
      fill.meta_data?.exit_reason ||
      fill.order_type ||
      fill.type ||
      'EXCHANGE_FILL'
  );

  return {
    fillId,
    symbol,
    positionId: fill.position_id ? String(fill.position_id) : fill.positionId ? String(fill.positionId) : undefined,
    orderId: fill.order_id ? String(fill.order_id) : fill.orderId ? String(fill.orderId) : undefined,
    tradeGroupId: fill.trade_group_id
      ? String(fill.trade_group_id)
      : fill.tradeGroupId
      ? String(fill.tradeGroupId)
      : undefined,
    grossPnl: roundUsd(grossPnl),
    fees: roundUsd(fees),
    fundingCosts: roundUsd(fundingCosts),
    signedFunding: roundUsd(signedFunding),
    otherCosts: roundUsd(otherCosts),
    netRealizedPnl,
    isClosingFill,
    exitReason,
    timestampMs,
  };
}

export interface PendingLiveLifecycleAccumulator {
  lifecycleKey: string;
  pairKey: string;
  grossPnl: number;
  fees: number;
  fundingCosts: number;
  signedFunding: number;
  otherCosts: number;
  netRealizedPnl: number;
  lastTs: number;
  fillIds: string[];
  exitReason: string;
  explicitIncomplete?: boolean;
}

export interface LiveFinalizedLifecycleEvent {
  lifecycleKey: string;
  pairKey: string;
  grossPnl: number;
  fees: number;
  fundingCosts: number;
  signedFunding: number;
  otherCosts: number;
  netRealizedPnl: number;
  exitReason: string;
  timestampMs: number;
  fillIds: string[];
  classification: CompletedTradeOutcomeClassification;
}

export interface ProcessLiveExchangeFillsInput {
  rawFills: readonly Record<string, any>[];
  openPerpSymbols: ReadonlySet<string>;
  normalizePair: (rawSymbol: string) => string;
  isOptionSymbol?: (rawSymbol: string) => boolean;
  processedFillIds: readonly string[];
  lastProcessedFillId?: string | null;
  todayUtcDate: string;
  dailyLossesUtcDate?: string | null;
  dailyLosses?: number;
  consecutiveSlCount?: number;
  maxConsecutiveLosses?: number;
  dailySlCountByPair?: Record<string, number>;
  slTimestamps24h?: readonly number[];
  dailyRealizedPnlUsd?: number;
  lastStopLossTs?: number;
  lastTakeProfitTs?: number;
  postSlCooldownByPair?: Record<string, number>;
  lastClosedPerpTradeByPair?: Record<string, number>;
  pendingLifecycles?: Record<string, PendingLiveLifecycleAccumulator>;
  nowMs?: number;
}

export interface ProcessLiveExchangeFillsResult {
  stateChanged: boolean;
  cooldownMapChanged: boolean;
  processedFillIds: string[];
  lastProcessedFillId: string;
  dailyLossesUtcDate: string;
  dailyLosses: number;
  consecutiveSlCount: number;
  dailySlCountByPair: Record<string, number>;
  slTimestamps24h: number[];
  dailyRealizedPnlUsd: number;
  lastStopLossTs: number;
  lastTakeProfitTs: number;
  postSlCooldownByPair: Record<string, number>;
  lastClosedPerpTradeByPair: Record<string, number>;
  pendingLifecycles: Record<string, PendingLiveLifecycleAccumulator>;
  finalizedLifecycles: LiveFinalizedLifecycleEvent[];
}

function getUtcDateFromMs(ms: number): string {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
}

export function processLiveExchangeFills(
  input: ProcessLiveExchangeFillsInput
): ProcessLiveExchangeFillsResult {
  const nowMs =
    typeof input.nowMs === 'number' && Number.isFinite(input.nowMs) && input.nowMs > 0
      ? input.nowMs
      : Date.now();
  const todayUtcDate = input.todayUtcDate || getUtcDateFromMs(nowMs);
  const maxConsec = Math.max(1, Math.round(Number(input.maxConsecutiveLosses ?? 2)));

  const processedSet = new Set<string>(input.processedFillIds || []);
  let lastProcessedFillId = String(input.lastProcessedFillId || '');
  let dailyLossesUtcDate = input.dailyLossesUtcDate ? String(input.dailyLossesUtcDate) : todayUtcDate;
  let dailyLosses =
    dailyLossesUtcDate === todayUtcDate ? Math.max(0, Math.round(Number(input.dailyLosses ?? 0))) : 0;
  let consecutiveSlCount = Math.max(0, Math.round(Number(input.consecutiveSlCount ?? 0)));
  if (dailyLossesUtcDate !== todayUtcDate) {
    dailyLossesUtcDate = todayUtcDate;
    dailyLosses = 0;
  }

  const dailySlCountByPair: Record<string, number> = { ...(input.dailySlCountByPair || {}) };
  let slTimestamps24h: number[] = (input.slTimestamps24h || []).filter(
    (ts) => typeof ts === 'number' && ts >= nowMs - 86_400_000
  );
  let dailyRealizedPnlUsd = Number.isFinite(Number(input.dailyRealizedPnlUsd))
    ? Number(input.dailyRealizedPnlUsd)
    : 0;
  let lastStopLossTs = Number(input.lastStopLossTs || 0);
  let lastTakeProfitTs = Number(input.lastTakeProfitTs || 0);
  const postSlCooldownByPair: Record<string, number> = { ...(input.postSlCooldownByPair || {}) };
  const lastClosedPerpTradeByPair: Record<string, number> = { ...(input.lastClosedPerpTradeByPair || {}) };
  const pendingLifecycles: Record<string, PendingLiveLifecycleAccumulator> = {};
  for (const [k, v] of Object.entries(input.pendingLifecycles || {})) {
    if (v && typeof v === 'object') {
      pendingLifecycles[k] = { ...v, fillIds: [...(v.fillIds || [])] };
    }
  }

  let stateChanged = input.dailyLossesUtcDate !== todayUtcDate;
  let cooldownMapChanged = false;
  const finalizedLifecycles: LiveFinalizedLifecycleEvent[] = [];

  const isOptionSym = input.isOptionSymbol || ((s: string) => s.startsWith('C-') || s.startsWith('P-'));

  // Extract & sort chronologically (oldest -> newest)
  const parsedFills = (Array.isArray(input.rawFills) ? input.rawFills : [])
    .map((raw) => {
      const metrics = extractExchangeFillNetMetrics(raw, 'BTCUSD', nowMs);
      if (!metrics) return null;
      if (metrics.symbol && isOptionSym(metrics.symbol)) return null;
      if (processedSet.has(metrics.fillId) || metrics.fillId === lastProcessedFillId) return null;
      const pairKey = input.normalizePair(metrics.symbol || 'BTCUSD');
      const isPartialFlag =
        raw.isPartial === true || raw.is_partial === true || raw.isLifecycleComplete === false;
      const isFinalFlag = raw.isFinalClose === true || raw.isLifecycleComplete === true;
      const explicitLifecycleId = metrics.tradeGroupId || metrics.positionId || '';
      return {
        raw,
        metrics,
        pairKey,
        isPartialFlag,
        isFinalFlag,
        explicitLifecycleId,
      };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null)
    .sort((a, b) => a.metrics.timestampMs - b.metrics.timestampMs);

  const finalizeBucket = (bucket: PendingLiveLifecycleAccumulator) => {
    const classification = classifyCompletedTradeOutcome({
      isLifecycleComplete: true,
      netRealizedPnl: bucket.netRealizedPnl,
      exitReason: bucket.exitReason,
    });
    const pairKey = bucket.pairKey;
    const hitTs = bucket.lastTs;
    const fillUtcDate = getUtcDateFromMs(hitTs);

    lastClosedPerpTradeByPair[pairKey] = Math.max(Number(lastClosedPerpTradeByPair[pairKey] || 0), hitTs);
    cooldownMapChanged = true;

    if (classification.countsAsDailyLoss) {
      lastStopLossTs = Math.max(lastStopLossTs, hitTs);
      postSlCooldownByPair[pairKey] = Math.max(Number(postSlCooldownByPair[pairKey] || 0), hitTs);
      dailySlCountByPair[pairKey] = Number(dailySlCountByPair[pairKey] || 0) + 1;
      slTimestamps24h = [...slTimestamps24h.filter((t) => t >= hitTs - 86_400_000), hitTs];
      if (fillUtcDate === todayUtcDate) {
        dailyLosses += 1;
      }
      consecutiveSlCount = Math.min(maxConsec, consecutiveSlCount + 1);
    } else if (classification.resetsConsecutiveStreak) {
      lastTakeProfitTs = Math.max(lastTakeProfitTs, hitTs);
      consecutiveSlCount = 0;
    }
    // Break-even (classification.leavesStreakUnchanged): leave dailyLosses, consecutiveSlCount, slTimestamps24h unchanged

    finalizedLifecycles.push({
      lifecycleKey: bucket.lifecycleKey,
      pairKey,
      grossPnl: bucket.grossPnl,
      fees: bucket.fees,
      fundingCosts: bucket.fundingCosts,
      signedFunding: bucket.signedFunding,
      otherCosts: bucket.otherCosts,
      netRealizedPnl: bucket.netRealizedPnl,
      exitReason: bucket.exitReason,
      timestampMs: hitTs,
      fillIds: bucket.fillIds,
      classification,
    });
    delete pendingLifecycles[bucket.lifecycleKey];
    stateChanged = true;
  };

  for (let i = 0; i < parsedFills.length; i++) {
    const item = parsedFills[i];
    const { metrics, pairKey, isPartialFlag, isFinalFlag, explicitLifecycleId } = item;
    const hitTs =
      Number.isFinite(metrics.timestampMs) &&
      metrics.timestampMs > 0 &&
      Math.abs(nowMs - metrics.timestampMs) < 86_400_000
        ? metrics.timestampMs
        : nowMs;

    processedSet.add(metrics.fillId);
    lastProcessedFillId = metrics.fillId;
    stateChanged = true;

    if (!metrics.isClosingFill) {
      continue;
    }

    dailyRealizedPnlUsd = +(dailyRealizedPnlUsd + metrics.netRealizedPnl).toFixed(2);

    const lifecycleKey = explicitLifecycleId ? `${pairKey}:${explicitLifecycleId}` : pairKey;
    const existing = pendingLifecycles[lifecycleKey];
    const bucket: PendingLiveLifecycleAccumulator = existing
      ? {
          ...existing,
          grossPnl: roundUsd(existing.grossPnl + metrics.grossPnl),
          fees: roundUsd(existing.fees + metrics.fees),
          fundingCosts: roundUsd(existing.fundingCosts + metrics.fundingCosts),
          signedFunding: roundUsd(existing.signedFunding + metrics.signedFunding),
          otherCosts: roundUsd(existing.otherCosts + metrics.otherCosts),
          netRealizedPnl: roundUsd(existing.netRealizedPnl + metrics.netRealizedPnl),
          lastTs: Math.max(existing.lastTs, hitTs),
          fillIds: [...existing.fillIds, metrics.fillId].slice(-50),
          exitReason: metrics.exitReason || existing.exitReason,
          explicitIncomplete: isFinalFlag ? false : isPartialFlag ? true : existing.explicitIncomplete,
        }
      : {
          lifecycleKey,
          pairKey,
          grossPnl: metrics.grossPnl,
          fees: metrics.fees,
          fundingCosts: metrics.fundingCosts,
          signedFunding: metrics.signedFunding,
          otherCosts: metrics.otherCosts,
          netRealizedPnl: metrics.netRealizedPnl,
          lastTs: hitTs,
          fillIds: [metrics.fillId],
          exitReason: metrics.exitReason,
          explicitIncomplete: !isFinalFlag && isPartialFlag,
        };

    pendingLifecycles[lifecycleKey] = bucket;

    const hasLaterLegSameGroup =
      Boolean(explicitLifecycleId) &&
      parsedFills.slice(i + 1).some((later) => later.explicitLifecycleId === explicitLifecycleId);
    const hasLaterLegSamePairPartialChain =
      !explicitLifecycleId &&
      Boolean(bucket.explicitIncomplete) &&
      parsedFills.slice(i + 1).some((later) => later.pairKey === pairKey && later.metrics.isClosingFill);
    const isPositionStillOpen = input.openPerpSymbols.has(pairKey);

    if (
      !isPositionStillOpen &&
      !bucket.explicitIncomplete &&
      !hasLaterLegSameGroup &&
      !hasLaterLegSamePairPartialChain
    ) {
      finalizeBucket(bucket);
    }
  }

  // Also finalize any previously open lifecycle whose pair is now flat and not explicitly marked incomplete
  for (const key of Object.keys(pendingLifecycles)) {
    const bucket = pendingLifecycles[key];
    if (!bucket) continue;
    if (!input.openPerpSymbols.has(bucket.pairKey) && !bucket.explicitIncomplete) {
      finalizeBucket(bucket);
    }
  }

  return {
    stateChanged,
    cooldownMapChanged,
    processedFillIds: Array.from(processedSet).slice(-500),
    lastProcessedFillId,
    dailyLossesUtcDate,
    dailyLosses,
    consecutiveSlCount,
    dailySlCountByPair,
    slTimestamps24h,
    dailyRealizedPnlUsd,
    lastStopLossTs,
    lastTakeProfitTs,
    postSlCooldownByPair,
    lastClosedPerpTradeByPair,
    pendingLifecycles,
    finalizedLifecycles,
  };
}

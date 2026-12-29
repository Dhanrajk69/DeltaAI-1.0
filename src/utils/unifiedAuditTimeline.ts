import type {
  ClosedTrade,
  OptionAuditLog,
  OptionsTradeDnaRecord,
  TradingMode,
} from '../types';

export interface OptionStrategyLockLegInput {
  symbol: string;
  status: string;
  filledQty?: number;
  orderedQty?: number;
}

export interface OptionStrategyLockState {
  status: 'LOCKED' | 'RELEASED';
  lifecycleState: string;
  mode?: 'PAPER' | 'LIVE' | string;
  underlying?: string | null;
  strategyGroupId: string | null;
  activeStrategyName: string | null;
  lastError?: string | null;
  legs?: OptionStrategyLockLegInput[];
}

export type UnifiedAuditDomain = 'FUTURES' | 'OPTIONS' | 'SYSTEM';

export type UnifiedAuditCategory =
  | 'ORDER'
  | 'FILL'
  | 'SL_TP_RATCHET'
  | 'RECONCILE'
  | 'BLOCKER'
  | 'SETTLEMENT';

export type UnifiedSuggestedActionId =
  | 'RECONCILE_EXCHANGE'
  | 'RETRY_OPTIONS_EXIT'
  | 'REFRESH_OPTIONS_CHAIN'
  | 'VIEW_GUARD'
  | 'SYNC_ACCOUNT'
  | 'OPEN_OPTIONS_LAB';

export interface UnifiedSuggestedAction {
  actionId: UnifiedSuggestedActionId;
  label: string;
  reason: string;
}

export interface UnifiedAuditTimelineEntry {
  id: string;
  timestampMs: number;
  timestampUtc: string;
  timestampIst: string;
  domain: UnifiedAuditDomain;
  category: UnifiedAuditCategory;
  eventType: string;
  mode: TradingMode;
  symbol: string;
  strategyId: string;
  side?: 'LONG' | 'SHORT' | 'NEUTRAL';
  contracts?: number | null;
  price?: number | null;
  initialStopLoss?: number | null;
  activeStopLoss?: number | null;
  ladderStage?: string | null;
  orderId?: string | null;
  clientOrderId?: string | null;
  orderState?: string | null;
  feeUsd?: number | null;
  fundingUsd?: number | null;
  netPnlUsd?: number | null;
  exitReason?: string | null;
  summary: string;
  isActionableBlocker?: boolean;
  actionSpec?: UnifiedSuggestedAction | null;
}

export interface CombinedSyncBlocker {
  id: string;
  domain: 'FUTURES' | 'OPTIONS';
  severity: 'CRITICAL' | 'WARNING';
  code: string;
  title: string;
  detail: string;
  actionId: UnifiedSuggestedActionId;
  actionLabel: string;
}

export interface CombinedExchangeSyncHealth {
  mode: TradingMode;
  evaluatedAt: number;
  overallState: 'SYNCED' | 'ACTION_REQUIRED' | 'UNAVAILABLE';
  futures: {
    openCount: number;
    protectedStopsCount: number;
    discrepancyCount: number;
    status: 'CLEAN' | 'DISCREPANCY_PAUSED' | 'EXCHANGE_UNAVAILABLE' | 'IDLE';
    summary: string;
  };
  options: {
    activeLocksCount: number;
    recoveryRequired: boolean;
    trackedLegsCount: number;
    exchangeLegsCount: number;
    residualSymbols: string[];
    status: 'SYNCED' | 'RECOVERY_REQUIRED' | 'DESYNC' | 'IDLE';
    summary: string;
    activeStrategyName: string | null;
    activeUnderlying: string | null;
    strategyGroupId: string | null;
  };
  blockers: CombinedSyncBlocker[];
}

export interface UnifiedJournalRowInput {
  journalId: string;
  timestampMs?: number;
  timestampUtc: string;
  timestampIst?: string;
  eventType: string;
  symbol: string;
  strategyId: string;
  side?: string;
  mode: string;
  signalId?: string | null;
  orderId?: string | null;
  clientOrderId?: string | null;
  price?: number | null;
  contracts?: number | null;
  initialStopLoss?: number | null;
  activeStopLoss?: number | null;
  ladderStage?: string | null;
  feeUsd?: number | null;
  fundingUsd?: number | null;
  netPnlUsd?: number | null;
  exitReason?: string | null;
  summary: string;
  metadata?: Record<string, unknown>;
}

export interface OrderSafetyRecordInput {
  idempotencyKey?: string;
  clientOrderId?: string;
  exchangeOrderId?: string | number | null;
  symbol: string;
  mode?: string;
  tradingMode?: string;
  side?: string;
  requestedContracts?: number;
  filledContracts?: number;
  avgFillPrice?: number | null;
  state: string;
  strategyId?: string;
  lastError?: string | null;
  createdAtMs?: number;
  updatedAtMs?: number;
}

export interface UnifiedAnalyticsEventInput {
  id?: string;
  eventId?: string;
  timestamp?: number;
  timestampMs?: number;
  isoTime?: string;
  type?: string;
  category?: string;
  title?: string;
  description?: string;
  message?: string;
  symbol?: string | null;
  mode?: string;
  strategy?: string;
}

const IST_OFFSET_MS = 19_800_000;

export function formatUtcTimestamp(tsMs: number): string {
  const safe = Number.isFinite(tsMs) && tsMs > 0 ? tsMs : Date.now();
  return new Date(safe).toISOString();
}

export function formatIstTimestamp(tsMs: number): string {
  const safe = Number.isFinite(tsMs) && tsMs > 0 ? tsMs : Date.now();
  return new Date(safe + IST_OFFSET_MS).toISOString().replace('Z', '+05:30');
}

export function isOptionSymbolLike(symbol?: string | null): boolean {
  const s = String(symbol || '').trim().toUpperCase();
  return /^(?:C|P)-[A-Z0-9]+-/i.test(s);
}

function normalizeRecordMode(rawMode: unknown): TradingMode | null {
  const up = String(rawMode || '').trim().toUpperCase();
  if (up === 'PAPER') return 'PAPER';
  if (up === 'LIVE') return 'LIVE';
  return null;
}

export function inferEntryDomain(params: {
  symbol?: string | null;
  strategyId?: string | null;
  summary?: string | null;
  eventType?: string | null;
}): UnifiedAuditDomain {
  const sym = String(params.symbol || '').trim().toUpperCase();
  const strat = String(params.strategyId || '').trim().toUpperCase();
  const sum = String(params.summary || '').trim().toUpperCase();
  const ev = String(params.eventType || '').trim().toUpperCase();

  if (
    isOptionSymbolLike(sym) ||
    strat.includes('OPTION') ||
    strat.includes('IRON_CONDOR') ||
    strat.includes('CONDOR') ||
    strat.includes('STRADDLE') ||
    strat.includes('STRANGLE') ||
    strat.includes('SPREAD') ||
    strat.includes('AUTO_CPR') ||
    sum.includes('[OPTIONS') ||
    sum.includes('OPTIONS LAB') ||
    sum.includes('IRON CONDOR') ||
    sum.includes('COORDINATED EXIT') ||
    sum.includes('0.50 DELTA') ||
    ev.includes('OPTION')
  ) {
    return 'OPTIONS';
  }

  if (
    sym === 'SYSTEM' ||
    sym === 'ALL' ||
    ev === 'CONFIG_CHANGE' ||
    (ev === 'RECONCILIATION_EVENT' && !sym.includes('USD'))
  ) {
    return 'SYSTEM';
  }

  return 'FUTURES';
}

export function inferEntryCategory(params: {
  eventType?: string | null;
  summary?: string | null;
  orderState?: string | null;
}): UnifiedAuditCategory {
  const ev = String(params.eventType || '').trim().toUpperCase();
  const sum = String(params.summary || '').trim().toUpperCase();
  const st = String(params.orderState || '').trim().toUpperCase();

  if (
    ev.includes('RECONCIL') ||
    sum.includes('RECONCIL')
  ) {
    return 'RECONCILE';
  }

  if (
    ev.includes('BLOCK') ||
    ev.includes('REJECT') ||
    ev.includes('EMERGENCY') ||
    ev.includes('DISCREPANCY') ||
    ev.includes('RECOVERY_REQUIRED') ||
    ev.includes('RISK_TRIGGER') ||
    st === 'FAILED' ||
    st === 'UNCERTAIN' ||
    st === 'REJECTED' ||
    sum.includes('BLOCKED') ||
    sum.includes('RECOVERY_REQUIRED') ||
    sum.includes('MISSING_PROTECTIVE_STOP')
  ) {
    return 'BLOCKER';
  }

  if (
    ev.includes('STOP') ||
    ev.includes('LADDER') ||
    ev.includes('RATCHET') ||
    ev === 'ROLL' ||
    sum.includes('RATCHET') ||
    sum.includes('AUTO-ROLL') ||
    sum.includes('PROFIT_LOCK')
  ) {
    return 'SL_TP_RATCHET';
  }

  if (
    ev.includes('SETTLE') ||
    ev.includes('EXPIR') ||
    ev === 'EXIT_CLOSED' ||
    ev === 'TRADE_CLOSED' ||
    ev === 'OPTIONS_CLOSED'
  ) {
    return 'SETTLEMENT';
  }

  if (
    ev === 'ORDER_SUBMITTED' ||
    st === 'SUBMITTED' ||
    st === 'OPEN' ||
    st === 'CANCELLED'
  ) {
    return 'ORDER';
  }

  if (
    ev === 'FILL' ||
    ev === 'EXECUTION' ||
    ev.includes('EXECUTED') ||
    st === 'FILLED' ||
    st === 'PARTIALLY_FILLED'
  ) {
    return 'FILL';
  }

  return 'ORDER';
}

export function inferSuggestedAction(params: {
  domain: UnifiedAuditDomain;
  eventType?: string | null;
  summary?: string | null;
  orderState?: string | null;
}): UnifiedSuggestedAction | null {
  const text = `${params.eventType || ''} ${params.summary || ''} ${params.orderState || ''}`.toUpperCase();

  if (
    text.includes('RECOVERY_REQUIRED') ||
    text.includes('INCOMPLETE COORDINATED EXIT') ||
    text.includes('RESIDUAL') ||
    text.includes('ORPHAN OPTION LEG')
  ) {
    return {
      actionId: 'RETRY_OPTIONS_EXIT',
      label: 'Retry Coordinated Exit',
      reason: 'Close residual option legs and verify flat state before unlocking 1/1 lock',
    };
  }

  if (
    text.includes('MISSING_PROTECTIVE_STOP') ||
    text.includes('DISCREPANCY') ||
    text.includes('POSITION_MISSING_ON_EXCHANGE') ||
    text.includes('UNTRACKED_EXCHANGE_POSITION') ||
    text.includes('UNCERTAIN') ||
    text.includes('QUANTITY_MISMATCH') ||
    text.includes('SIDE_MISMATCH')
  ) {
    return {
      actionId: 'RECONCILE_EXCHANGE',
      label: 'Reconcile Exchange',
      reason: 'Re-verify positions, open stops, and order IDs directly against Delta Exchange',
    };
  }

  if (
    text.includes('SPREAD_GUARD') ||
    text.includes('SPREAD GUARD') ||
    text.includes('STALE_QUOTE') ||
    text.includes('STALE QUOTE') ||
    text.includes('CHAIN_UNAVAILABLE') ||
    text.includes('BID-ASK SPREAD') ||
    text.includes('BID/ASK SPREAD')
  ) {
    return {
      actionId: 'REFRESH_OPTIONS_CHAIN',
      label: 'Refresh Chain',
      reason: 'Fetch fresh live option bid/ask quotes and Greeks from exchange',
    };
  }

  if (
    text.includes('DAILY_GUARD') ||
    text.includes('DAILY_LOSS') ||
    text.includes('COOLDOWN') ||
    text.includes('MAX TRADES') ||
    text.includes('3/3') ||
    text.includes('2/2') ||
    text.includes('KILL SWITCH') ||
    text.includes('CIRCUIT BREAKER')
  ) {
    return {
      actionId: 'VIEW_GUARD',
      label: 'View Guard',
      reason: 'Inspect Daily Guard limits, loss counter, and active cooldown timer',
    };
  }

  if (
    text.includes('FAILED') ||
    text.includes('REJECTED') ||
    text.includes('API') ||
    text.includes('TIMEOUT') ||
    text.includes('RATE_LIMIT')
  ) {
    return {
      actionId: params.domain === 'OPTIONS' ? 'REFRESH_OPTIONS_CHAIN' : 'SYNC_ACCOUNT',
      label: params.domain === 'OPTIONS' ? 'Refresh Chain' : 'Sync Account',
      reason: 'Refresh exchange wallet, positions, and order state',
    };
  }

  return null;
}

export function buildUnifiedAuditTimeline(params: {
  mode: TradingMode;
  journalRows?: UnifiedJournalRowInput[];
  orderSafetyOrders?: OrderSafetyRecordInput[];
  closedTrades?: ClosedTrade[];
  optionsDnaRecords?: OptionsTradeDnaRecord[];
  optionsAuditLogs?: Array<OptionAuditLog & { mode?: string }>;
  analyticsEvents?: UnifiedAnalyticsEventInput[];
  discrepancies?: Array<{
    id: string;
    code: string;
    severity: 'CRITICAL' | 'WARNING';
    symbol: string;
    message: string;
    detectedAt?: number;
  }>;
  limit?: number;
}): UnifiedAuditTimelineEntry[] {
  const targetMode = params.mode;
  const entries: UnifiedAuditTimelineEntry[] = [];
  const seenKeys = new Set<string>();

  const pushUnique = (entry: UnifiedAuditTimelineEntry) => {
    const dedupeKey = `${entry.mode}:${entry.domain}:${entry.id}`;
    if (seenKeys.has(dedupeKey)) return;
    seenKeys.add(dedupeKey);
    entries.push(entry);
  };

  // 1. Backend reliability journal rows
  for (const row of params.journalRows || []) {
    const rowMode = normalizeRecordMode(row.mode);
    if (rowMode !== targetMode) continue;
    const tsMs = row.timestampMs || Date.parse(row.timestampUtc) || Date.now();
    const domain = inferEntryDomain({
      symbol: row.symbol,
      strategyId: row.strategyId,
      summary: row.summary,
      eventType: row.eventType,
    });
    const category = inferEntryCategory({
      eventType: row.eventType,
      summary: row.summary,
    });
    const actionSpec = inferSuggestedAction({
      domain,
      eventType: row.eventType,
      summary: row.summary,
    });
    const rawSide = String(row.side || '').toUpperCase();
    const side: UnifiedAuditTimelineEntry['side'] =
      rawSide === 'LONG' || rawSide === 'SHORT' || rawSide === 'NEUTRAL' ? rawSide : undefined;

    pushUnique({
      id: `jrn-${row.journalId}`,
      timestampMs: tsMs,
      timestampUtc: row.timestampUtc || formatUtcTimestamp(tsMs),
      timestampIst: row.timestampIst || formatIstTimestamp(tsMs),
      domain,
      category,
      eventType: String(row.eventType || 'EVENT').toUpperCase(),
      mode: targetMode,
      symbol: String(row.symbol || 'SYSTEM').toUpperCase(),
      strategyId: String(row.strategyId || 'ENGINE'),
      side,
      contracts: row.contracts ?? null,
      price: row.price ?? null,
      initialStopLoss: domain === 'OPTIONS' ? null : row.initialStopLoss ?? null,
      activeStopLoss: domain === 'OPTIONS' ? null : row.activeStopLoss ?? null,
      ladderStage: row.ladderStage ?? null,
      orderId: row.orderId ?? null,
      clientOrderId: row.clientOrderId ?? null,
      feeUsd: row.feeUsd ?? null,
      fundingUsd: row.fundingUsd ?? null,
      netPnlUsd: row.netPnlUsd ?? null,
      exitReason: row.exitReason ?? null,
      summary: row.summary,
      isActionableBlocker: category === 'BLOCKER' || Boolean(actionSpec),
      actionSpec,
    });
  }

  // 2. OrderSafetyEngine order lifecycle records (strictly mode-scoped)
  for (const ord of params.orderSafetyOrders || []) {
    const ordMode = normalizeRecordMode(ord.mode || ord.tradingMode);
    if (ordMode !== targetMode) continue;
    const tsMs = ord.updatedAtMs || ord.createdAtMs || Date.now();
    const domain = isOptionSymbolLike(ord.symbol) ? 'OPTIONS' : 'FUTURES';
    const stateUp = String(ord.state || 'SUBMITTED').toUpperCase();
    const category = inferEntryCategory({
      eventType: stateUp,
      orderState: stateUp,
      summary: ord.lastError || '',
    });
    const actionSpec = inferSuggestedAction({
      domain,
      eventType: stateUp,
      summary: ord.lastError || '',
      orderState: stateUp,
    });
    const sideNorm =
      String(ord.side || '').toLowerCase() === 'buy' || String(ord.side || '').toUpperCase() === 'LONG'
        ? 'LONG'
        : String(ord.side || '').toLowerCase() === 'sell' || String(ord.side || '').toUpperCase() === 'SHORT'
        ? 'SHORT'
        : 'NEUTRAL';

    const filledDesc =
      ord.filledContracts && ord.filledContracts > 0
        ? `${ord.filledContracts}/${ord.requestedContracts ?? ord.filledContracts} cts`
        : `${ord.requestedContracts ?? 0} cts`;
    const priceDesc = ord.avgFillPrice && ord.avgFillPrice > 0 ? ` @ $${Number(ord.avgFillPrice).toFixed(2)}` : '';
    const errDesc = ord.lastError ? ` · ${ord.lastError}` : '';

    pushUnique({
      id: `ord-${ord.idempotencyKey || ord.clientOrderId || `${ord.symbol}-${tsMs}`}`,
      timestampMs: tsMs,
      timestampUtc: formatUtcTimestamp(tsMs),
      timestampIst: formatIstTimestamp(tsMs),
      domain,
      category,
      eventType: `ORDER_${stateUp}`,
      mode: targetMode,
      symbol: String(ord.symbol || 'UNKNOWN').toUpperCase(),
      strategyId: ord.strategyId || (domain === 'OPTIONS' ? 'OPTIONS_LAB' : 'ORDER_GATEWAY'),
      side: sideNorm,
      contracts: ord.filledContracts || ord.requestedContracts || null,
      price: ord.avgFillPrice ?? null,
      initialStopLoss: null,
      activeStopLoss: null,
      orderId: ord.exchangeOrderId ? String(ord.exchangeOrderId) : null,
      clientOrderId: ord.clientOrderId || null,
      orderState: stateUp,
      summary: `${sideNorm} ${filledDesc}${priceDesc} [${stateUp}]${errDesc}`,
      isActionableBlocker: category === 'BLOCKER' || Boolean(actionSpec),
      actionSpec,
    });
  }

  // 3. Closed Futures trades (preserving Initial SL vs Active Trailed SL)
  for (const t of params.closedTrades || []) {
    const tMode = normalizeRecordMode((t as any).mode || (String(t.id || '').includes('paper') ? 'PAPER' : targetMode));
    if (tMode !== targetMode) continue;
    const isOpt = isOptionSymbolLike(t.symbol) || String((t as any).strategyMode || '').toUpperCase().includes('OPTION');
    const tsMs = Number(t.closedAt || t.openedAt || Date.now());
    const netPnl = Number(t.realisedPnl ?? 0);
    const initialSl = Number((t as any).initialStopLoss ?? (t as any).initialSL ?? 0) || null;
    const activeSl = Number((t as any).activeStopLoss ?? (t as any).trailingStopLoss ?? (t as any).stopLoss ?? 0) || null;
    const fees = Number((t as any).feeUsd ?? (t as any).feesUsd ?? 0);

    pushUnique({
      id: `trd-${t.id}`,
      timestampMs: tsMs,
      timestampUtc: formatUtcTimestamp(tsMs),
      timestampIst: formatIstTimestamp(tsMs),
      domain: isOpt ? 'OPTIONS' : 'FUTURES',
      category: 'SETTLEMENT',
      eventType: isOpt ? 'OPTIONS_TRADE_CLOSED' : 'EXIT_CLOSED',
      mode: targetMode,
      symbol: String(t.symbol || 'UNKNOWN').toUpperCase(),
      strategyId: String((t as any).strategyMode || (t as any).strategy || (isOpt ? 'OPTIONS_LAB' : 'SNIPER')),
      side: t.side === 'SHORT' ? 'SHORT' : 'LONG',
      contracts: Number((t as any).contracts ?? t.size ?? 0) || null,
      price: Number(t.exitPrice || t.entryPrice || 0) || null,
      initialStopLoss: isOpt ? null : initialSl,
      activeStopLoss: isOpt ? null : activeSl,
      feeUsd: Number.isFinite(fees) ? fees : null,
      netPnlUsd: Number.isFinite(netPnl) ? netPnl : null,
      exitReason: t.reason || null,
      summary: `Entry $${Number(t.entryPrice || 0).toLocaleString()} -> Exit $${Number(t.exitPrice || 0).toLocaleString()} · ${t.reason || 'Closed'}`,
      isActionableBlocker: false,
      actionSpec: null,
    });
  }

  // 4. Options Trade DNA records (baskets, fills, fees, recovery triggers, settlements)
  for (const dna of params.optionsDnaRecords || []) {
    const dMode = normalizeRecordMode(dna.mode);
    if (dMode !== targetMode) continue;
    const isClosed = Boolean(dna.closedAt);
    const tsMs = Number(dna.closedAt || dna.openedAt || Date.now());
    const legsSummary = (dna.legs || [])
      .map((l) => `${l.action === 'SELL' ? '-' : '+'}${l.contracts}x ${l.symbol}`)
      .join(', ');
    const eventType = dna.recoveryTriggered
      ? 'OPTIONS_RECOVERY_EXIT'
      : isClosed
      ? 'OPTIONS_BASKET_SETTLED'
      : 'OPTIONS_BASKET_OPENED';
    const summary = isClosed
      ? `${dna.strategyName} (${dna.underlying} ${dna.expiry}) closed via ${dna.triggerReason || 'Target/Expiry'} · ${dna.legs?.length || 0} legs${legsSummary ? ` [${legsSummary}]` : ''}`
      : `${dna.strategyName} (${dna.underlying} ${dna.expiry}) opened · ${dna.legs?.length || 0} legs · NO SL (Defined Risk)`;

    pushUnique({
      id: `dna-${dna.dnaId || dna.strategyGroupId}-${isClosed ? 'closed' : 'open'}`,
      timestampMs: tsMs,
      timestampUtc: formatUtcTimestamp(tsMs),
      timestampIst: formatIstTimestamp(tsMs),
      domain: 'OPTIONS',
      category: dna.recoveryTriggered ? 'BLOCKER' : isClosed ? 'SETTLEMENT' : 'FILL',
      eventType,
      mode: targetMode,
      symbol: `${dna.underlying || 'BTC'} · ${dna.strategyName}`,
      strategyId: dna.strategyName || 'OPTIONS_LAB',
      side: 'NEUTRAL',
      contracts: (dna.legs || []).reduce((sum, l) => sum + Number(l.contracts || 0), 0) || null,
      price: isClosed ? dna.exitSpot || dna.entrySpot || null : dna.entrySpot || null,
      initialStopLoss: null,
      activeStopLoss: null,
      orderId: dna.strategyGroupId || null,
      feeUsd: dna.totalFeesAndGstUsd ?? null,
      netPnlUsd: isClosed ? dna.realizedNetPnlUsd : null,
      exitReason: dna.triggerReason || null,
      summary,
      isActionableBlocker: Boolean(dna.recoveryTriggered),
      actionSpec: dna.recoveryTriggered
        ? {
            actionId: 'RETRY_OPTIONS_EXIT',
            label: 'Inspect Recovery',
            reason: 'Verify all legs of this Options basket are reconciled flat',
          }
        : null,
    });
  }

  // 5. Options Lab session/persisted auditLogs
  for (const log of params.optionsAuditLogs || []) {
    const logMode = normalizeRecordMode(log.mode) || targetMode;
    if (logMode !== targetMode) continue;
    const tsMs = Number(log.timestamp || Date.now());
    const evUp = String(log.type || 'EXECUTION').toUpperCase();
    const category = inferEntryCategory({
      eventType: evUp,
      summary: `${log.title} ${log.description}`,
    });
    const actionSpec = inferSuggestedAction({
      domain: 'OPTIONS',
      eventType: evUp,
      summary: `${log.title} ${log.description}`,
    });

    pushUnique({
      id: `optlog-${log.id}`,
      timestampMs: tsMs,
      timestampUtc: formatUtcTimestamp(tsMs),
      timestampIst: formatIstTimestamp(tsMs),
      domain: 'OPTIONS',
      category,
      eventType: evUp,
      mode: targetMode,
      symbol: 'OPTIONS',
      strategyId: 'OPTIONS_LAB',
      side: 'NEUTRAL',
      summary: `${log.title} — ${log.description}`,
      isActionableBlocker: category === 'BLOCKER' || Boolean(actionSpec),
      actionSpec,
    });
  }

  // 6. Analytics warehouse / Sniper & Options audit events
  for (const ev of params.analyticsEvents || []) {
    const evMode = normalizeRecordMode(ev.mode) || targetMode;
    if (evMode !== targetMode) continue;
    const tsMs = Number(ev.timestampMs || ev.timestamp || (ev.isoTime ? Date.parse(ev.isoTime) : Date.now()));
    const title = String(ev.title || ev.category || ev.type || 'EVENT');
    const desc = String(ev.description || ev.message || '');
    const domain = inferEntryDomain({
      symbol: ev.symbol,
      strategyId: ev.strategy || title,
      summary: `${title} ${desc}`,
      eventType: ev.type || ev.category,
    });
    const category = inferEntryCategory({
      eventType: ev.type || ev.category,
      summary: `${title} ${desc}`,
    });
    const actionSpec = inferSuggestedAction({
      domain,
      eventType: ev.type || ev.category,
      summary: `${title} ${desc}`,
    });

    pushUnique({
      id: `ana-${ev.eventId || ev.id || `${tsMs}-${title}`}`,
      timestampMs: tsMs,
      timestampUtc: formatUtcTimestamp(tsMs),
      timestampIst: formatIstTimestamp(tsMs),
      domain,
      category,
      eventType: String(ev.category || ev.type || 'AUDIT').toUpperCase(),
      mode: targetMode,
      symbol: String(ev.symbol || (domain === 'OPTIONS' ? 'OPTIONS' : 'SYSTEM')).toUpperCase(),
      strategyId: String(ev.strategy || (domain === 'OPTIONS' ? 'OPTIONS_LAB' : 'SNIPER')),
      summary: desc ? `${title}: ${desc}` : title,
      isActionableBlocker: category === 'BLOCKER' || Boolean(actionSpec),
      actionSpec,
    });
  }

  // 7. Live active exchange discrepancies
  for (const disc of params.discrepancies || []) {
    const tsMs = Number(disc.detectedAt || Date.now());
    const domain = isOptionSymbolLike(disc.symbol) ? 'OPTIONS' : 'FUTURES';
    const actionSpec = inferSuggestedAction({
      domain,
      eventType: disc.code,
      summary: disc.message,
    }) || {
      actionId: 'RECONCILE_EXCHANGE',
      label: 'Reconcile Exchange',
      reason: disc.message,
    };

    pushUnique({
      id: `disc-${disc.id}`,
      timestampMs: tsMs,
      timestampUtc: formatUtcTimestamp(tsMs),
      timestampIst: formatIstTimestamp(tsMs),
      domain,
      category: 'BLOCKER',
      eventType: disc.code,
      mode: targetMode,
      symbol: String(disc.symbol || 'SYSTEM').toUpperCase(),
      strategyId: 'EXCHANGE_RECONCILIATION',
      summary: disc.message,
      isActionableBlocker: true,
      actionSpec,
    });
  }

  entries.sort((a, b) => b.timestampMs - a.timestampMs);
  const maxItems = Math.max(1, Math.min(500, Number(params.limit || 200)));
  return entries.slice(0, maxItems);
}

export function evaluateCombinedExchangeSyncHealth(params: {
  mode: TradingMode;
  reconciliation?: {
    status: 'CLEAN' | 'DISCREPANCY_PAUSED' | 'EXCHANGE_UNAVAILABLE';
    reconciledAt?: number;
    newEntriesPaused?: boolean;
    pauseReason?: string | null;
    internalPositionCount?: number;
    exchangePositionCount?: number;
    protectiveStopCount?: number;
    discrepancies?: Array<{
      id: string;
      code: string;
      severity: 'CRITICAL' | 'WARNING';
      symbol: string;
      message: string;
    }>;
  } | null;
  futuresPositions?: Array<{ symbol: string; rawSymbol?: string }>;
  optionsLocks?: Array<OptionStrategyLockState | null | undefined>;
  exchangeOptionLegs?: Array<{
    symbol: string;
    contracts: number;
    side?: string;
  }>;
  nowMs?: number;
}): CombinedExchangeSyncHealth {
  const nowMs = params.nowMs ?? Date.now();
  const mode = params.mode;
  const rec = params.reconciliation;
  const blockers: CombinedSyncBlocker[] = [];

  // Futures Evaluation
  const futuresOnly = (params.futuresPositions || []).filter((p) => !isOptionSymbolLike(p.rawSymbol || p.symbol));
  const recDiscs = rec?.discrepancies || [];
  const futOpenCount = Math.max(futuresOnly.length, rec?.exchangePositionCount ?? 0);
  const futProtectedCount = rec?.protectiveStopCount ?? 0;

  let futuresStatus: CombinedExchangeSyncHealth['futures']['status'] = 'IDLE';
  if (rec?.status === 'EXCHANGE_UNAVAILABLE') {
    futuresStatus = 'EXCHANGE_UNAVAILABLE';
  } else if (rec?.status === 'DISCREPANCY_PAUSED' || recDiscs.length > 0) {
    futuresStatus = 'DISCREPANCY_PAUSED';
  } else if (rec?.status === 'CLEAN' || futOpenCount > 0) {
    futuresStatus = 'CLEAN';
  }

  for (const d of recDiscs) {
    const isOpt = isOptionSymbolLike(d.symbol);
    blockers.push({
      id: d.id,
      domain: isOpt ? 'OPTIONS' : 'FUTURES',
      severity: d.severity,
      code: d.code,
      title: `${d.symbol} · ${d.code}`,
      detail: d.message,
      actionId: d.code.includes('OPTION') ? 'RETRY_OPTIONS_EXIT' : 'RECONCILE_EXCHANGE',
      actionLabel: d.code.includes('OPTION') ? 'Retry Coordinated Exit' : 'Reconcile Exchange',
    });
  }

  const futuresSummary =
    futuresStatus === 'EXCHANGE_UNAVAILABLE'
      ? 'Delta Exchange API unreachable during Futures reconciliation.'
      : futuresStatus === 'DISCREPANCY_PAUSED'
      ? rec?.pauseReason || `${recDiscs.length} Futures discrepancy detected.`
      : futOpenCount > 0
      ? `${futOpenCount} live Futures pos · ${futProtectedCount} protective stop(s) verified.`
      : '0 open Futures positions · synced clean.';

  // Options Lab Evaluation (strictly scoped to requested mode)
  const modeLocks = (params.optionsLocks || []).filter(
    (l): l is OptionStrategyLockState =>
      Boolean(l && (!l.mode || String(l.mode).toUpperCase() === mode) && (l.status === 'LOCKED' || l.lifecycleState === 'RECOVERY_REQUIRED'))
  );
  const recoveryLocks = modeLocks.filter((l) => l.lifecycleState === 'RECOVERY_REQUIRED');
  const activeLock = recoveryLocks[0] || modeLocks[0] || null;
  const trackedLegs = modeLocks.flatMap((l) =>
    (l.legs || []).filter((leg) => leg.status !== 'CLOSED' && Math.max(0, Number(leg.filledQty || leg.orderedQty || 0)) > 0)
  );
  const exchangeOptLegs = (params.exchangeOptionLegs || []).filter(
    (l) => isOptionSymbolLike(l.symbol) && Math.abs(Number(l.contracts || 0)) > 0
  );

  const residualSymbols = Array.from(
    new Set([
      ...recoveryLocks.flatMap((l) => (l.legs || []).filter((leg) => leg.status !== 'CLOSED').map((leg) => leg.symbol)),
      ...exchangeOptLegs.map((l) => String(l.symbol).toUpperCase()),
    ])
  ).filter(Boolean);

  let optionsStatus: CombinedExchangeSyncHealth['options']['status'] = 'IDLE';
  if (recoveryLocks.length > 0) {
    optionsStatus = 'RECOVERY_REQUIRED';
    blockers.push({
      id: `opt-rec-${activeLock?.strategyGroupId || 'lock'}`,
      domain: 'OPTIONS',
      severity: 'CRITICAL',
      code: 'OPTIONS_RECOVERY_REQUIRED',
      title: `Options 1/1 Lock Held (${mode})`,
      detail:
        activeLock?.lastError ||
        'Coordinated all-leg exit left residual exposure or requires flat verification on exchange.',
      actionId: 'RETRY_OPTIONS_EXIT',
      actionLabel: 'Retry Coordinated Exit',
    });
  } else if (mode === 'LIVE' && modeLocks.length === 0 && exchangeOptLegs.length > 0) {
    optionsStatus = 'DESYNC';
    blockers.push({
      id: `opt-untracked-${nowMs}`,
      domain: 'OPTIONS',
      severity: 'CRITICAL',
      code: 'OPTIONS_UNTRACKED_EXCHANGE_LEGS',
      title: `${exchangeOptLegs.length} Exchange Option Leg(s) Without Active Lock`,
      detail: `Exchange holds open option leg(s) (${exchangeOptLegs.map((l) => l.symbol).join(', ')}) not matched to an active Options Lab lock.`,
      actionId: 'RECONCILE_EXCHANGE',
      actionLabel: 'Reconcile Exchange',
    });
  } else if (mode === 'LIVE' && modeLocks.length > 0 && trackedLegs.length > 0 && exchangeOptLegs.length === 0 && rec?.status !== 'EXCHANGE_UNAVAILABLE') {
    // Only flag desync if exchange positions snapshot was actually supplied/checked and showed 0 legs while a LIVE lock is ACTIVE
    if (Array.isArray(params.exchangeOptionLegs)) {
      optionsStatus = 'DESYNC';
      blockers.push({
        id: `opt-phantom-${nowMs}`,
        domain: 'OPTIONS',
        severity: 'WARNING',
        code: 'OPTIONS_LOCAL_EXCHANGE_MISMATCH',
        title: `Options Lock Active With 0 Live Exchange Legs`,
        detail: `${activeLock?.activeStrategyName || 'Options basket'} holds a ${mode} lock, but Delta Exchange reports 0 open option contracts.`,
        actionId: 'RETRY_OPTIONS_EXIT',
        actionLabel: 'Reconcile & Release Lock',
      });
    } else {
      optionsStatus = 'SYNCED';
    }
  } else if (modeLocks.length > 0 || exchangeOptLegs.length > 0) {
    optionsStatus = 'SYNCED';
  }

  const optionsSummary =
    optionsStatus === 'RECOVERY_REQUIRED'
      ? activeLock?.lastError || 'RECOVERY_REQUIRED — Retry Coordinated Exit to reconcile residual legs flat.'
      : optionsStatus === 'DESYNC'
      ? blockers.find((b) => b.domain === 'OPTIONS')?.detail || 'Options Lab lock vs exchange legs mismatch.'
      : optionsStatus === 'SYNCED'
      ? `${activeLock?.activeStrategyName || 'Options Basket'} (${activeLock?.underlying || 'BTC'}) · ${Math.max(trackedLegs.length, exchangeOptLegs.length)} leg(s) synced.`
      : '0 active Options baskets · 1/1 lock free.';

  const overallState: CombinedExchangeSyncHealth['overallState'] =
    futuresStatus === 'EXCHANGE_UNAVAILABLE'
      ? 'UNAVAILABLE'
      : blockers.length > 0
      ? 'ACTION_REQUIRED'
      : 'SYNCED';

  return {
    mode,
    evaluatedAt: nowMs,
    overallState,
    futures: {
      openCount: futOpenCount,
      protectedStopsCount: futProtectedCount,
      discrepancyCount: recDiscs.length,
      status: futuresStatus,
      summary: futuresSummary,
    },
    options: {
      activeLocksCount: modeLocks.length,
      recoveryRequired: recoveryLocks.length > 0,
      trackedLegsCount: trackedLegs.length,
      exchangeLegsCount: exchangeOptLegs.length,
      residualSymbols,
      status: optionsStatus,
      summary: optionsSummary,
      activeStrategyName: activeLock?.activeStrategyName || null,
      activeUnderlying: activeLock?.underlying || null,
      strategyGroupId: activeLock?.strategyGroupId || null,
    },
    blockers,
  };
}

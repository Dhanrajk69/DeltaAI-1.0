import type { ClosedTrade, PortfolioData, Position, TradingMode } from '../types.ts';
import { groupMultiLegOptionsTrades } from './optionsStrategyGrouper.ts';
import { isPaperTradeRecord } from './modeIsolation.ts';

export type CalendarTimezoneMode = 'IST' | 'UTC';
export type InstrumentScopeFilter = 'ALL' | 'PERPS_ONLY' | 'OPTIONS_ONLY';

export const WIN_PNL_THRESHOLD_USD = 0.05;
export const LOSS_PNL_THRESHOLD_USD = -0.05;

export interface DailyPnlBucketPoint {
  date: Date;
  dateKey: string; // Canonical YYYY-MM-DD in selected timezone (IST or UTC)
  dateStr: string; // e.g., "Dec 11, 2026"
  shortDate: string; // e.g., "Dec 11"
  isToday: boolean;
  dailyPnl: number; // Scaled by exchangeRate (past days = realized only; today = realized + floating unrealized)
  realizedPnl: number; // Scaled by exchangeRate (closed fills only, net of fees)
  unrealizedPnl: number; // Scaled by exchangeRate (strictly 0 for past days; floating PnL strictly on TODAY LIVE)
  dailyPnlPct: number;
  cumulativePnl: number;
  tradesCount: number;
  fillsCount: number;
  wins: number;
  losses: number;
  breakeven: number;
  winRate: number;
  openPositionsCount: number; // Strictly 0 for past days; active positions count strictly on TODAY LIVE
  topStrategy: string;
}

export interface ReconciledDailyPnlSnapshot {
  series: DailyPnlBucketPoint[];
  todayBucket: DailyPnlBucketPoint | null;
  todayDateKey: string;
  todayRealizedUsd: number;
  todayUnrealizedUsd: number;
  todayNetPnlUsd: number;
  todayFillsCount: number;
  todayWins: number;
  todayLosses: number;
  todayBreakeven: number;
  total30dRealizedUsd: number;
  total30dNetUsd: number;
  total30dFillsCount: number;
  total30dWins: number;
  total30dLosses: number;
  total30dBreakeven: number;
  winRate30dPct: number;
}

const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * Formats an epoch timestamp (ms) into canonical `YYYY-MM-DD` in IST (`Asia/Kolkata`) or `UTC`.
 */
export function formatDateKeyInTimezone(ms: number, timezone: CalendarTimezoneMode = 'IST'): string {
  const tz = timezone === 'UTC' ? 'UTC' : 'Asia/Kolkata';
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(ms));

  const year = parts.find((p) => p.type === 'year')?.value || '1970';
  const month = parts.find((p) => p.type === 'month')?.value || '01';
  const day = parts.find((p) => p.type === 'day')?.value || '01';
  return `${year}-${month}-${day}`;
}

/**
 * Resolves a trade's exact completion timestamp in epoch milliseconds.
 * Returns `null` when a trade lacks a valid timestamp so it is NEVER dumped into TODAY.
 */
export function resolveTradeClosedTimestampMs(trade: Partial<ClosedTrade> & Record<string, any>): number | null {
  if (!trade || typeof trade !== 'object') return null;

  const candidates = [trade.created_at, trade.closedAt, trade.timestamp, trade.timestampMs];
  for (const raw of candidates) {
    if (raw === null || raw === undefined || raw === '') continue;
    if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
      if (raw > 1e14) return Math.floor(raw / 1000); // microseconds
      if (raw < 1e12) return Math.floor(raw * 1000); // seconds
      return raw;
    }
    if (typeof raw === 'string') {
      const trimmed = raw.trim();
      if (!trimmed) continue;
      if (/^\d+(\.\d+)?$/.test(trimmed)) {
        const num = Number(trimmed);
        if (Number.isFinite(num) && num > 0) {
          if (num > 1e14) return Math.floor(num / 1000);
          if (num < 1e12) return Math.floor(num * 1000);
          return num;
        }
      }
      const parsed = Date.parse(trimmed);
      if (Number.isFinite(parsed) && parsed > 0) return parsed;
    }
  }

  return null;
}

function buildDateKeyOffset(baseDateKey: string, offsetDays: number): {
  dateKey: string;
  date: Date;
  shortDate: string;
  dateStr: string;
} {
  const [y, m, d] = baseDateKey.split('-').map(Number);
  const utcDate = new Date(Date.UTC(y, (m || 1) - 1, (d || 1) + offsetDays, 12, 0, 0));
  const year = utcDate.getUTCFullYear();
  const monthIdx = utcDate.getUTCMonth();
  const day = utcDate.getUTCDate();
  const dateKey = `${year}-${String(monthIdx + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  const shortDate = `${MONTH_SHORT[monthIdx]} ${day}`;
  const dateStr = `${MONTH_SHORT[monthIdx]} ${day}, ${year}`;
  return { dateKey, date: utcDate, shortDate, dateStr };
}

export function isOptionsContractTrade(trade: Partial<ClosedTrade> & Record<string, any>): boolean {
  if (!trade || typeof trade !== 'object') return false;
  if (trade.isStrategyGroupSummary) return true;
  const ct = String(trade.contractType || '').toLowerCase();
  if (ct.includes('option') || ct === 'call_options' || ct === 'put_options' || ct === 'options_strategy') return true;
  const sym = String(trade.symbol || '').trim().toUpperCase();
  return sym.startsWith('C-') || sym.startsWith('P-');
}

/**
 * Normalizes any Delta Exchange India symbol (perpetual, option contract, or grouped option strategy)
 * into a canonical pair key (e.g. `BTCUSDT` -> `BTCUSD`, `C-BTC-92000-201126` -> `BTCUSD`,
 * `BTC 15 May 26 · 4-Leg Iron Condor` -> `BTCUSD`).
 */
export function normalizeAnalyticsPairKey(rawSymbol?: string | null): string {
  if (!rawSymbol) return '';
  const rawUpper = String(rawSymbol).trim().toUpperCase();
  if (!rawUpper) return '';
  // Handle grouped options strategy summary symbols like "BTC 15 MAY 26 · 4-LEG IRON CONDOR"
  if (rawUpper.includes('·') && (rawUpper.includes('LEG') || rawUpper.includes('CONDOR') || rawUpper.includes('SPREAD') || rawUpper.includes('STRANGLE') || rawUpper.includes('STRADDLE'))) {
    const firstToken = rawUpper.split(/\s+/)[0]?.replace(/[^A-Z0-9]/g, '');
    if (firstToken) return firstToken.endsWith('USD') ? firstToken : `${firstToken}USD`;
  }
  const cleaned = rawUpper.replace(/\s+/g, '');
  const optMatch = cleaned.match(/^[CP]-([A-Z0-9]+)-/);
  if (optMatch && optMatch[1]) {
    return `${optMatch[1]}USD`;
  }
  const stripped = cleaned.replace(/[/-]/g, '').replace(/PERP$/, '');
  if (stripped.endsWith('USDT')) {
    return `${stripped.slice(0, -4)}USD`;
  }
  return stripped;
}

export function matchesAnalyticsPairFilter(rawSymbol?: string | null, symbolFilter?: string): boolean {
  if (!symbolFilter || symbolFilter.trim().toUpperCase() === 'ALL') return true;
  const targetKey = normalizeAnalyticsPairKey(symbolFilter);
  if (!targetKey || targetKey === 'ALL') return true;
  return normalizeAnalyticsPairKey(rawSymbol) === targetKey;
}

export function isExpiredZeroOptionLeg(trade: Partial<ClosedTrade> & Record<string, any>): boolean {
  if (!isOptionsContractTrade(trade)) return false;
  if (trade.isStrategyGroupSummary) return false;
  const pnl = Number(trade.realisedPnl ?? 0);
  const isZeroPnl = !Number.isFinite(pnl) || Math.abs(pnl) <= 0.005;
  if (!isZeroPnl) return false;
  const reason = String(trade.reason || '').toUpperCase();
  const entry = Number(trade.entryPrice ?? 0);
  const exit = Number(trade.exitPrice ?? 0);
  // Exclude $0.00 expired / worthless settlement option legs
  return (
    reason.includes('SETTLEMENT') ||
    reason.includes('EXPIR') ||
    exit <= 0 ||
    Math.abs(entry - exit) < 1e-8 ||
    isZeroPnl
  );
}

export function classifyRealizedPnlOutcome(pnlUsd: number): 'WIN' | 'LOSS' | 'BREAKEVEN' {
  if (!Number.isFinite(pnlUsd)) return 'BREAKEVEN';
  if (pnlUsd > WIN_PNL_THRESHOLD_USD) return 'WIN';
  if (pnlUsd < LOSS_PNL_THRESHOLD_USD) return 'LOSS';
  return 'BREAKEVEN';
}

function inferTopStrategyForDay(trades: ClosedTrade[], isLiveMode: boolean): string {
  if (trades.length === 0) {
    return isLiveMode ? 'No Closed Fills' : 'No Closed Trades';
  }
  const counts = new Map<string, number>();
  for (const t of trades) {
    const label =
      (t as any).strategyMode && String((t as any).strategyMode).trim().length > 0 && !String((t as any).strategyMode).toLowerCase().includes('legacy')
        ? String((t as any).strategyMode).trim()
        : t.reason && t.reason.trim().length > 0
        ? t.reason.trim()
        : isOptionsContractTrade(t)
        ? 'Delta Options Execution'
        : 'Delta Perpetual Execution';
    counts.set(label, (counts.get(label) || 0) + 1);
  }
  let bestLabel = trades[0].reason || 'Live Delta Execution';
  let bestCount = -1;
  for (const [label, cnt] of counts.entries()) {
    if (cnt > bestCount) {
      bestCount = cnt;
      bestLabel = label;
    }
  }
  return bestLabel;
}

export interface BuildDailyPnlSeriesParams {
  portfolio: Pick<PortfolioData, 'initialCapital' | 'dailyPnl' | 'unrealisedPnlTotal' | 'tradesToday' | 'winRate'> & { historicalPnl?: any };
  history: ClosedTrade[];
  positions?: Position[];
  exchangeRate: number;
  tradingMode: TradingMode;
  isLiveApiAuthenticated: boolean;
  days?: number;
  timezone?: CalendarTimezoneMode;
  nowMs?: number;
  historicalPnl?: any;
  instrumentScope?: InstrumentScopeFilter;
  symbolFilter?: string;
}

export function isSyntheticOrZeroFillTrade(trade: Partial<ClosedTrade> & Record<string, any>): boolean {
  if (!trade || typeof trade !== 'object') return true;
  const size = Math.abs(Number(trade.size ?? (trade as any).contracts ?? 0));
  const pnl = Number(trade.realisedPnl ?? 0);
  const entry = Number(trade.entryPrice ?? 0);
  const exit = Number(trade.exitPrice ?? 0);
  const reason = String(trade.reason ?? '').toUpperCase();
  const id = String(trade.id ?? '').toUpperCase();

  // Exclude zero-size synthetic or ghost records
  if (!Number.isFinite(size) || size <= 0) return true;

  // Exclude pure opening entry fills (not closing trades)
  if (trade.isOpeningFill === true && trade.isClosingFill !== true && Math.abs(pnl) < 1e-6) {
    return true;
  }

  // Exclude $0.00 expired / worthless option legs
  if (isExpiredZeroOptionLeg(trade)) {
    return true;
  }

  // Exclude synthetic reconciliation / purge / zero-fill entries with $0 realized PnL
  const isZeroPnl = !Number.isFinite(pnl) || Math.abs(pnl) < 1e-6;
  if (
    isZeroPnl &&
    (reason.includes('CLOSED_EXCHANGE_SYNC') ||
      reason.includes('EXCHANGE_SYNC') ||
      reason.includes('PURGED') ||
      reason.includes('RECONCIL') ||
      reason.includes('ENTRY OPEN FILL') ||
      id.includes('RECON') ||
      id.includes('SYNC'))
  ) {
    return true;
  }

  // Exclude duplicate/opening fills with identical entry === exit and $0.00 PnL
  if (isZeroPnl && entry > 0 && exit > 0 && Math.abs(entry - exit) < 1e-8) {
    return true;
  }

  return false;
}

/**
 * Merges and deduplicates reconciled closed trades across `historicalPnl.closedTrades` and `history`,
 * excluding synthetic/zero-fill/opening rows and `$0.00` expired option legs, and applying
 * optional instrument scope (`ALL`, `PERPS_ONLY`, `OPTIONS_ONLY`).
 */
export function collectReconciledClosedTrades(params: {
  history?: ClosedTrade[];
  historicalClosedTrades?: ClosedTrade[];
  tradingMode: TradingMode;
  instrumentScope?: InstrumentScopeFilter;
  symbolFilter?: string;
}): ClosedTrade[] {
  const { history = [], historicalClosedTrades = [], tradingMode, instrumentScope = 'ALL', symbolFilter = 'ALL' } = params;
  const isLiveMode = tradingMode === 'LIVE';
  const combinedRaw: ClosedTrade[] = isLiveMode
    ? [...(Array.isArray(historicalClosedTrades) ? historicalClosedTrades : []), ...(Array.isArray(history) ? history : [])]
    : Array.isArray(history)
    ? history
    : [];

  const seenKeys = new Set<string>();
  const deduped: ClosedTrade[] = [];

  const registerSeenChildLegs = (summary: ClosedTrade) => {
    if (!summary.isStrategyGroupSummary || !Array.isArray(summary.childLegs)) return;
    for (const leg of summary.childLegs) {
      if (!leg) continue;
      const legFillId = (leg as any).fillId ? String((leg as any).fillId).trim() : '';
      const legOrderId = leg.orderId ? String(leg.orderId).trim() : '';
      const legSym = String(leg.symbol || '').trim().toUpperCase().replace(/USDT$/, 'USD');
      const legPnl = Number(leg.realisedPnl || 0).toFixed(2);
      if (legFillId) seenKeys.add(`fill:${legFillId}`);
      if (legOrderId) seenKeys.add(`ord:${legSym}:${legOrderId}:${legPnl}`);
      if (leg.id) seenKeys.add(`id:${String(leg.id)}`);
    }
  };

  for (const t of combinedRaw) {
    if (!t || isSyntheticOrZeroFillTrade(t)) continue;
    if (isLiveMode) {
      if (isPaperTradeRecord(t)) continue;
      if (t.mode !== 'LIVE' && t.source !== 'DELTA_FILL' && t.mode !== undefined) continue;
    } else {
      if (t.mode === 'LIVE' || t.source === 'DELTA_FILL' || !isPaperTradeRecord(t)) continue;
    }

    const isOpt = isOptionsContractTrade(t);
    if (instrumentScope === 'PERPS_ONLY' && isOpt) continue;
    if (instrumentScope === 'OPTIONS_ONLY' && !isOpt) continue;
    if (!matchesAnalyticsPairFilter(t.underlyingSymbol || t.symbol, symbolFilter)) continue;

    const fillId = (t as any).fillId ? String((t as any).fillId).trim() : '';
    const orderId = t.orderId ? String(t.orderId).trim() : '';
    const closedMs = resolveTradeClosedTimestampMs(t);
    const symKey = String(t.symbol || '').trim().toUpperCase().replace(/USDT$/, 'USD');
    const pnlKey = Number(t.realisedPnl || 0).toFixed(2);
    const key = t.isStrategyGroupSummary
      ? `optgrp:${String(t.strategyGroupId || t.id)}`
      : fillId
      ? `fill:${fillId}`
      : orderId
      ? `ord:${symKey}:${orderId}:${pnlKey}`
      : `id:${String(t.id || `${symKey}-${closedMs ?? 0}-${pnlKey}`)}`;

    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    registerSeenChildLegs(t);
    deduped.push(t);
  }

  return groupMultiLegOptionsTrades(deduped);
}

/**
 * Builds a synchronized 30-day calendar PnL series for the 30-Day Heatmap, Daily Bar Curve,
 * Cumulative Line Chart, Trade Summary, and Header NET P&L:
 * - Groups real reconciled closed trades by their exact `YYYY-MM-DD` date in IST/UTC (never dumping
 *   timestamp-less trades into TODAY).
 * - Never fabricates synthetic/placeholder PnL on days with 0 closed trades (renders exact $0.00 · 0 fills).
 * - Uses strict thresholds: wins (`pnl > 0.05`), losses (`pnl < -0.05`), breakeven (`Math.abs(pnl) <= 0.05`).
 * - Reserves floating unrealized PnL (and open position count) strictly for `TODAY LIVE`.
 */
export function buildSynchronized30DayPnlSeries(params: BuildDailyPnlSeriesParams): DailyPnlBucketPoint[] {
  const {
    portfolio,
    history,
    positions = [],
    exchangeRate,
    tradingMode,
    isLiveApiAuthenticated,
    days = 30,
    timezone = 'IST',
    nowMs = Date.now(),
    instrumentScope = 'ALL',
    symbolFilter = 'ALL',
  } = params;

  const isLiveMode = tradingMode === 'LIVE';
  const isLiveInactive = isLiveMode && !isLiveApiAuthenticated;
  const normalizedSymbolFilter = !symbolFilter || symbolFilter.trim().toUpperCase() === 'ALL' ? 'ALL' : normalizeAnalyticsPairKey(symbolFilter);
  const isAllSymbols = normalizedSymbolFilter === 'ALL';
  const todayKey = formatDateKeyInTimezone(nowMs, timezone);
  const baseCap = portfolio.initialCapital > 0 ? portfolio.initialCapital : 1000;

  const hist = params.historicalPnl || (portfolio as any)?.historicalPnl;
  const authBuckets =
    timezone === 'UTC'
      ? (hist?.dailyBucketsUTC || hist?.dailyBuckets)
      : (hist?.dailyBucketsIST || hist?.dailyBuckets);
  const hasAuthBuckets =
    isLiveMode &&
    instrumentScope === 'ALL' &&
    isAllSymbols &&
    authBuckets &&
    typeof authBuckets === 'object' &&
    Object.keys(authBuckets).length > 0;

  // Group valid reconciled closed fills by canonical YYYY-MM-DD date key
  const bucketMap = new Map<string, ClosedTrade[]>();
  const relevantHistory = isLiveInactive
    ? []
    : collectReconciledClosedTrades({
        history,
        historicalClosedTrades: Array.isArray(hist?.closedTrades) ? hist.closedTrades : [],
        tradingMode,
        instrumentScope,
        symbolFilter: normalizedSymbolFilter,
      });

  for (const trade of relevantHistory) {
    const closedMs = resolveTradeClosedTimestampMs(trade);
    // Strictly skip timestamp-less trades rather than dumping them into TODAY
    if (closedMs === null) continue;
    const key = formatDateKeyInTimezone(closedMs, timezone);
    const list = bucketMap.get(key);
    if (list) list.push(trade);
    else bucketMap.set(key, [trade]);
  }

  // Filter live open positions to match instrumentScope & symbolFilter when computing TODAY LIVE floating uPnL
  const scopedPositions = isLiveInactive
    ? []
    : positions.filter((p) => {
        if (!p) return false;
        const sym = String(p.symbol || '').trim().toUpperCase();
        const isOpt = sym.startsWith('C-') || sym.startsWith('P-');
        if (instrumentScope === 'PERPS_ONLY' && isOpt) return false;
        if (instrumentScope === 'OPTIONS_ONLY' && !isOpt) return false;
        if (!matchesAnalyticsPairFilter(p.symbol, normalizedSymbolFilter)) return false;
        return true;
      });

  const openPositionsCount = scopedPositions.length;
  const liveFloatingUnrealizedUsd = isLiveInactive
    ? 0
    : instrumentScope === 'ALL' &&
      isAllSymbols &&
      typeof portfolio.unrealisedPnlTotal === 'number' &&
      Number.isFinite(portfolio.unrealisedPnlTotal) &&
      (scopedPositions.length === positions.length)
    ? portfolio.unrealisedPnlTotal
    : scopedPositions.reduce((sum, p) => sum + (Number(p.unrealisedPnl) || 0), 0);

  const points: DailyPnlBucketPoint[] = [];
  let runningCumulative = 0;

  for (let i = days - 1; i >= 0; i--) {
    const { dateKey, date, shortDate, dateStr } = buildDateKeyOffset(todayKey, -i);
    const isToday = i === 0;
    const dayTrades = isLiveInactive ? [] : bucketMap.get(dateKey) || [];
    const authBucket = hasAuthBuckets ? authBuckets[dateKey] : null;
    const authBucketFills = Number(authBucket?.fillsCount ?? authBucket?.tradesCount ?? 0);

    let realizedUsd = 0;
    let unrealizedUsd = 0;
    let tradesCount = 0;
    let wins = 0;
    let losses = 0;
    let breakeven = 0;
    let winRate = 0;
    let topStrategy = isLiveMode ? 'No Closed Fills' : 'No Closed Trades';

    if (isLiveInactive) {
      realizedUsd = 0;
      unrealizedUsd = 0;
    } else if (dayTrades.length > 0) {
      // Always prefer exact reconciled closed trades for this calendar day
      tradesCount = dayTrades.length;
      for (const t of dayTrades) {
        const pnl = Number(t.isStrategyGroupSummary ? (t.netStrategyPnlUsd ?? t.realisedPnl) : t.realisedPnl) || 0;
        realizedUsd += pnl;
        if (t.isStrategyGroupSummary) {
          if (pnl > 0) wins += 1;
          else losses += 1;
        } else {
          const outcome = classifyRealizedPnlOutcome(pnl);
          if (outcome === 'WIN') wins += 1;
          else if (outcome === 'LOSS') losses += 1;
          else breakeven += 1;
        }
      }
      realizedUsd = Number(realizedUsd.toFixed(2));
      const decided = wins + losses;
      winRate = decided > 0 ? Math.round((wins / decided) * 100) : 0;
      topStrategy = inferTopStrategyForDay(dayTrades, isLiveMode);
    } else if (authBucket && typeof authBucket === 'object' && authBucketFills > 0) {
      // Only trust backend bucket when it actually has > 0 closed fills (never turn 0-fill days red!)
      const netB = Number(authBucket.netPnlUsd ?? authBucket.realizedPnlUsd ?? 0);
      realizedUsd = Number(netB.toFixed(2));
      tradesCount = authBucketFills;
      wins = Number(authBucket.wins || 0);
      losses = Number(authBucket.losses || 0);
      breakeven = Number(authBucket.breakeven ?? Math.max(0, tradesCount - wins - losses));
      const decided = wins + losses;
      winRate = decided > 0 ? Math.round((wins / decided) * 100) : 0;
      topStrategy = 'Delta Exchange India Settled Ledger';
    } else {
      // Strictly 0 fills -> $0.00 neutral dark-slate cell (never synthetic red/green!)
      realizedUsd = 0;
      tradesCount = 0;
      wins = 0;
      losses = 0;
      breakeven = 0;
      winRate = 0;
      topStrategy = isLiveMode ? 'No Closed Fills' : 'No Closed Trades';
    }

    if (isToday && !isLiveInactive) {
      // Reserve floating unrealized PnL strictly for TODAY LIVE
      unrealizedUsd = Number(liveFloatingUnrealizedUsd.toFixed(2));
      if (tradesCount === 0 && openPositionsCount > 0) {
        topStrategy = `${openPositionsCount} Open Live Position${openPositionsCount === 1 ? '' : 's'}`;
      }
    }

    const netUsd = Number((realizedUsd + unrealizedUsd).toFixed(2));
    const scaledNet = Number((netUsd * exchangeRate).toFixed(2));
    const scaledRealized = Number((realizedUsd * exchangeRate).toFixed(2));
    const scaledUnrealized = Number((unrealizedUsd * exchangeRate).toFixed(2));
    runningCumulative = Number((runningCumulative + scaledNet).toFixed(2));
    const dailyPct =
      isLiveInactive || baseCap <= 0 ? 0 : Number(((netUsd / baseCap) * 100).toFixed(2));

    points.push({
      date,
      dateKey,
      dateStr,
      shortDate,
      isToday,
      dailyPnl: scaledNet,
      realizedPnl: scaledRealized,
      unrealizedPnl: scaledUnrealized,
      dailyPnlPct: dailyPct,
      cumulativePnl: runningCumulative,
      tradesCount,
      fillsCount: tradesCount,
      wins,
      losses,
      breakeven,
      winRate,
      openPositionsCount: isToday ? openPositionsCount : 0,
      topStrategy,
    });
  }

  return points;
}

/**
 * Computes a single unified reconciled daily & 30-day PnL snapshot in USD so the
 * Header `NET P&L` badge, `TODAY LIVE` Heatmap cell, `30-Day Cumulative Curve`,
 * and `Trade Summary` cards all read from the exact same reconciled daily PnL store.
 */
export function computeReconciledDailyPnlSnapshot(
  params: Omit<BuildDailyPnlSeriesParams, 'exchangeRate'>
): ReconciledDailyPnlSnapshot {
  const series = buildSynchronized30DayPnlSeries({
    ...params,
    exchangeRate: 1,
  });
  const todayBucket = series.length > 0 ? series[series.length - 1] : null;
  let total30dRealizedUsd = 0;
  let total30dFillsCount = 0;
  let total30dWins = 0;
  let total30dLosses = 0;
  let total30dBreakeven = 0;

  for (const pt of series) {
    total30dRealizedUsd += pt.realizedPnl;
    total30dFillsCount += pt.fillsCount;
    total30dWins += pt.wins;
    total30dLosses += pt.losses;
    total30dBreakeven += pt.breakeven;
  }

  total30dRealizedUsd = Number(total30dRealizedUsd.toFixed(2));
  const todayUnrealizedUsd = Number((todayBucket?.unrealizedPnl ?? 0).toFixed(2));
  const total30dNetUsd = Number((total30dRealizedUsd + todayUnrealizedUsd).toFixed(2));
  const decided30d = total30dWins + total30dLosses;
  const winRate30dPct = decided30d > 0 ? Number(((total30dWins / decided30d) * 100).toFixed(1)) : 0;

  return {
    series,
    todayBucket,
    todayDateKey: todayBucket?.dateKey || formatDateKeyInTimezone(params.nowMs ?? Date.now(), params.timezone ?? 'IST'),
    todayRealizedUsd: Number((todayBucket?.realizedPnl ?? 0).toFixed(2)),
    todayUnrealizedUsd,
    todayNetPnlUsd: Number((todayBucket?.dailyPnl ?? 0).toFixed(2)),
    todayFillsCount: todayBucket?.fillsCount ?? 0,
    todayWins: todayBucket?.wins ?? 0,
    todayLosses: todayBucket?.losses ?? 0,
    todayBreakeven: todayBucket?.breakeven ?? 0,
    total30dRealizedUsd,
    total30dNetUsd,
    total30dFillsCount,
    total30dWins,
    total30dLosses,
    total30dBreakeven,
    winRate30dPct,
  };
}

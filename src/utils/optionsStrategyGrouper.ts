import type { ClosedTrade, Position } from '../types';
import { DEFAULT_USD_INR_RATE } from './frictionUtils';

export const OPTIONS_USD_TO_INR_RATE = DEFAULT_USD_INR_RATE;
export const OPTIONS_INDIA_GST_RATE = 0.18;
export const OPTIONS_INDIA_GST_MULTIPLIER = 1 + OPTIONS_INDIA_GST_RATE; // 1.18

// Cluster option fills sharing the same underlying + expiry within the same 24h close cycle
const SAME_CYCLE_CLOSE_WINDOW_MS = 24 * 60 * 60 * 1000;

export interface ParsedOptionSymbol {
  optionType: 'C' | 'P';
  underlying: string;
  strike: number;
  expiryDdMmYy: string;
  expiryLabel: string;
}

const MONTH_ABBR = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
];

/**
 * Parses Delta Exchange India option symbols like:
 * - C-BTC-90000-150526
 * - P-ETH-3200-220526
 */
export function parseOptionContractSymbol(symbol?: string | null): ParsedOptionSymbol | null {
  const clean = String(symbol || '').trim().toUpperCase();
  const match = clean.match(/^(C|P)-([A-Z0-9]+)-(\d+(?:\.\d+)?)-(\d{6})$/);
  if (!match) return null;

  const optionType = match[1] as 'C' | 'P';
  const underlying = match[2];
  const strike = Number(match[3]);
  const expiryDdMmYy = match[4];

  const dd = expiryDdMmYy.slice(0, 2);
  const mmIdx = Number(expiryDdMmYy.slice(2, 4)) - 1;
  const yy = expiryDdMmYy.slice(4, 6);
  const monthName = MONTH_ABBR[mmIdx] || expiryDdMmYy.slice(2, 4);
  const expiryLabel = `${dd} ${monthName} ${yy}`;

  return {
    optionType,
    underlying,
    strike: Number.isFinite(strike) ? strike : 0,
    expiryDdMmYy,
    expiryLabel,
  };
}

export function isOptionTradeRecord(trade?: Partial<ClosedTrade> | null): boolean {
  if (!trade) return false;
  if (trade.isStrategyGroupSummary) return true;
  if (parseOptionContractSymbol(trade.symbol)) return true;
  const ct = String(trade.contractType || '').toLowerCase();
  return ct.includes('option');
}

/**
 * Extracts a shared strategyGroupId embedded inside client_order_id by
 * executeMultiLegOptionsAtomic / serverAutoEngine / Options Lab deploy.
 * Supported formats:
 * - `optcpr-g<tag>-l<idx>`
 * - `lab2w-g<tag>-l<idx>`
 * - `ap2w-g<tag>-l<idx>`
 * - `optall-all-<idx>-<waveTs>` (shares prefix + waveTs!)
 */
export function extractStrategyGroupFromClientOrderId(clientOrderId?: string | null): string | null {
  const raw = String(clientOrderId || '').trim();
  if (!raw) return null;

  const explicitGrp = raw.match(/^[a-z0-9]+-(g[a-z0-9]+)-l\d+$/i);
  if (explicitGrp) {
    return `optgrp-${explicitGrp[1].toLowerCase()}`;
  }

  const waveMatch = raw.match(/^([a-z0-9]+)-all-\d+-(\d{10,14})$/i);
  if (waveMatch) {
    return `optgrp-${waveMatch[1].toLowerCase()}-${waveMatch[2]}`;
  }

  return null;
}

/**
 * Generates a short, Delta-safe client_order_id tag for a multi-leg strategy deployment.
 */
export function generateOptionsStrategyGroupId(
  strategyName: string,
  underlying?: string,
  expiryDdMmYy?: string,
  timestampMs: number = Date.now()
): { strategyGroupId: string; compactGroupTag: string } {
  const slug = String(strategyName || 'options')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 18);
  const u = String(underlying || 'OPT').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
  const exp = String(expiryDdMmYy || '').replace(/[^0-9]/g, '').slice(0, 6);
  const tsBase36 = Math.floor(timestampMs / 1000).toString(36);
  const rand = Math.floor(Math.random() * 1296).toString(36).padStart(2, '0');
  const compactGroupTag = `g${tsBase36}${rand}`.slice(0, 11);
  const strategyGroupId = `optgrp-${u}${exp ? `-${exp}` : ''}-${slug}-${compactGroupTag}`;
  return { strategyGroupId, compactGroupTag };
}

export function normalizeCanonicalOptionsStrategyName(rawName?: string | null): string | null {
  const upper = String(rawName || '').toUpperCase();
  if (!upper) return null;
  if (upper.includes('IRON CONDOR') || upper.includes('IRON_CONDOR')) return 'Iron Condor';
  if (upper.includes('IRON BUTTERFLY') || upper.includes('IRON_BUTTERFLY')) return 'Iron Butterfly';
  if (upper.includes('BULL CALL SPREAD') || upper.includes('BULL_CALL_SPREAD')) return 'Bull Call Spread';
  if (upper.includes('BEAR PUT SPREAD') || upper.includes('BEAR_PUT_SPREAD')) return 'Bear Put Spread';
  if (upper.includes('BULL PUT SPREAD') || upper.includes('BULL_PUT_SPREAD')) return 'Bull Put Spread';
  if (upper.includes('BEAR CALL SPREAD') || upper.includes('BEAR_CALL_SPREAD')) return 'Bear Call Spread';
  if (upper.includes('SHORT STRANGLE') || upper.includes('SHORT_STRANGLE')) return 'Short Strangle';
  if (upper.includes('LONG STRANGLE') || upper.includes('LONG_STRANGLE')) return 'Long Strangle';
  if (upper.includes('SHORT STRADDLE') || upper.includes('SHORT_STRADDLE')) return 'Short Straddle';
  if (upper.includes('LONG STRADDLE') || upper.includes('LONG_STRADDLE')) return 'Long Straddle';
  return null;
}

export function inferOptionsStrategyName(legs: ClosedTrade[], explicitName?: string | null): string {
  const canonicalExplicit = normalizeCanonicalOptionsStrategyName(explicitName);
  if (canonicalExplicit) return canonicalExplicit;

  // Check if any leg's metadata/reason mentions a known strategy
  for (const leg of legs) {
    const fromMeta = normalizeCanonicalOptionsStrategyName(
      `${leg.strategyGroupName || ''} ${leg.strategyMode || ''} ${leg.reason || ''}`
    );
    if (fromMeta) return fromMeta;
  }

  // Deduplicate by contract symbol to analyze structural legs
  const legBySym = new Map<string, { parsed: ParsedOptionSymbol; side: 'LONG' | 'SHORT' }>();
  for (const leg of legs) {
    const parsed = parseOptionContractSymbol(leg.symbol);
    if (!parsed) continue;
    const symKey = String(leg.symbol).toUpperCase();
    if (!legBySym.has(symKey)) {
      legBySym.set(symKey, { parsed, side: leg.side });
    }
  }

  const struct = Array.from(legBySym.values());
  const calls = struct.filter((s) => s.parsed.optionType === 'C');
  const puts = struct.filter((s) => s.parsed.optionType === 'P');
  const longs = struct.filter((s) => s.side === 'LONG');
  const shorts = struct.filter((s) => s.side === 'SHORT');

  if (struct.length >= 4 && calls.length >= 2 && puts.length >= 2 && longs.length >= 1 && shorts.length >= 1) {
    const shortCall = calls.find((c) => c.side === 'SHORT');
    const shortPut = puts.find((p) => p.side === 'SHORT');
    if (shortCall && shortPut && shortCall.parsed.strike === shortPut.parsed.strike) {
      return 'Iron Butterfly';
    }
    return 'Iron Condor';
  }

  if (struct.length === 2) {
    if (calls.length === 2 && longs.length === 1 && shorts.length === 1) {
      return longs[0].parsed.strike < shorts[0].parsed.strike ? 'Bull Call Spread' : 'Bear Call Spread';
    }
    if (puts.length === 2 && longs.length === 1 && shorts.length === 1) {
      return longs[0].parsed.strike > shorts[0].parsed.strike ? 'Bear Put Spread' : 'Bull Put Spread';
    }
    if (calls.length === 1 && puts.length === 1) {
      const sameStrike = calls[0].parsed.strike === puts[0].parsed.strike;
      if (shorts.length === 2) return sameStrike ? 'Short Straddle' : 'Short Strangle';
      if (longs.length === 2) return sameStrike ? 'Long Straddle' : 'Long Strangle';
      return 'Option Combo';
    }
  }

  if (calls.length >= 1 && puts.length >= 1) {
    if (shorts.length === struct.length) return 'Short Strangle';
    if (longs.length === struct.length) return 'Long Strangle';
    if (struct.length >= 4) return 'Iron Condor';
  }

  return `${Math.max(2, struct.length || legs.length)}-Leg Options Strategy`;
}

export function formatStrategyDisplayLabel(strategyName: string, legCount: number): string {
  const clean = String(strategyName || 'Options Strategy').trim();
  if (/^\d+-Leg\b/i.test(clean)) return clean;
  return `${Math.max(2, legCount)}-Leg ${clean}`;
}

function inferStrategyDirectionSide(strategyName: string, legs: ClosedTrade[]): 'LONG' | 'SHORT' {
  const upper = strategyName.toUpperCase();
  if (upper.includes('BULL') || upper.includes('LONG')) return 'LONG';
  if (upper.includes('BEAR') || upper.includes('SHORT') || upper.includes('CONDOR') || upper.includes('BUTTERFLY')) {
    return 'SHORT';
  }
  const longCount = legs.filter((l) => l.side === 'LONG').length;
  return longCount > legs.length / 2 ? 'LONG' : 'SHORT';
}

function isOpeningOnlyZeroFill(trade: ClosedTrade): boolean {
  return (
    trade.isOpeningFill === true &&
    trade.isClosingFill !== true &&
    Math.abs(Number(trade.realisedPnl || 0)) < 1e-6
  );
}

/**
 * Consolidates a cluster of 2+ multi-leg option fills into ONE strategy-level ClosedTrade summary.
 *
 * Net Strategy PnL formula:
 *   sum(leg.grossRealizedPnl) - totalGroupFeesWithGST
 * where totalGroupFeesWithGST = sum(abs(leg.commission)) * 1.18 (18% GST).
 * If individual legs already deducted base fee (`feesAlreadyDeducted: true`),
 * we reconstruct gross leg PnL first so base fees are NEVER double-subtracted.
 *
 * Win / Loss scoring:
 *   Net Strategy PnL > 0  => 1 WIN
 *   Net Strategy PnL <= 0 => 1 LOSS
 */
function buildStrategyGroupSummary<T extends ClosedTrade>(
  legs: T[],
  explicitGroupId?: string | null
): T {
  const sortedLegs = [...legs].sort((a, b) => {
    const pa = parseOptionContractSymbol(a.symbol);
    const pb = parseOptionContractSymbol(b.symbol);
    if (pa && pb) {
      if (pa.optionType !== pb.optionType) return pa.optionType === 'C' ? -1 : 1;
      if (pa.strike !== pb.strike) return pa.strike - pb.strike;
    }
    return (a.closedAt || 0) - (b.closedAt || 0);
  });

  const firstParsed = sortedLegs
    .map((l) => parseOptionContractSymbol(l.symbol))
    .find((p): p is ParsedOptionSymbol => Boolean(p));

  const underlying = firstParsed?.underlying || 'OPT';
  const expiryDdMmYy = firstParsed?.expiryDdMmYy || '';
  const expiryLabel = firstParsed?.expiryLabel || expiryDdMmYy;

  const distinctSymbols = new Set(sortedLegs.map((l) => String(l.symbol || '').toUpperCase()));
  const legCount = Math.max(distinctSymbols.size, sortedLegs.length);

  const explicitName = sortedLegs.find((l) => l.strategyGroupName)?.strategyGroupName || null;
  const strategyGroupName = inferOptionsStrategyName(sortedLegs, explicitName);
  const strategyDisplayLabel = formatStrategyDisplayLabel(strategyGroupName, legCount);

  let totalGrossRealizedUsd = 0;
  let totalBaseFeesUsd = 0;
  let totalContracts = 0;
  let totalUsedMarginUsd = 0;
  let weightedEntryNum = 0;
  let weightedExitNum = 0;

  let earliestOpenedAt = Number.POSITIVE_INFINITY;
  let latestClosedAt = 0;

  for (const leg of sortedLegs) {
    const legPnl = Number(leg.realisedPnl || 0);
    const legFee = Math.abs(Number(leg.commission || 0));
    const legSize = Math.abs(Number(leg.size || 0));

    // Reconstruct gross realized PnL cleanly so base fees are never double-subtracted
    const legGrossPnl = leg.feesAlreadyDeducted ? legPnl + legFee : legPnl;

    totalGrossRealizedUsd += legGrossPnl;
    totalBaseFeesUsd += legFee;
    totalContracts += legSize;

    const legMargin = Number(leg.usedMarginUsd || 0);
    if (Number.isFinite(legMargin) && legMargin > 0) {
      totalUsedMarginUsd += legMargin;
    }

    weightedEntryNum += Number(leg.entryPrice || 0) * Math.max(1, legSize);
    weightedExitNum += Number(leg.exitPrice || leg.entryPrice || 0) * Math.max(1, legSize);

    const oAt = Number(leg.openedAt || leg.closedAt || 0);
    const cAt = Number(leg.closedAt || leg.openedAt || 0);
    if (oAt > 0 && oAt < earliestOpenedAt) earliestOpenedAt = oAt;
    if (cAt > latestClosedAt) latestClosedAt = cAt;
  }

  if (!Number.isFinite(earliestOpenedAt)) earliestOpenedAt = latestClosedAt || Date.now();
  if (latestClosedAt <= 0) latestClosedAt = earliestOpenedAt;

  const totalGroupFeesUsd = +totalBaseFeesUsd.toFixed(4);
  const totalGroupFeesWithGstUsd = +(totalBaseFeesUsd * OPTIONS_INDIA_GST_MULTIPLIER).toFixed(4);
  const netStrategyPnlUsd = +(totalGrossRealizedUsd - totalGroupFeesWithGstUsd).toFixed(2);
  const netStrategyPnlInr = +(netStrategyPnlUsd * OPTIONS_USD_TO_INR_RATE).toFixed(2);
  const strategyOutcome: 'WIN' | 'LOSS' = netStrategyPnlUsd > 0 ? 'WIN' : 'LOSS';

  const safeGroupId =
    explicitGroupId ||
    sortedLegs.find((l) => l.strategyGroupId)?.strategyGroupId ||
    `optgrp-${underlying}-${expiryDdMmYy || 'EXP'}-${latestClosedAt}`;

  const avgEntry = totalContracts > 0 ? +(weightedEntryNum / totalContracts).toFixed(2) : 0;
  const avgExit = totalContracts > 0 ? +(weightedExitNum / totalContracts).toFixed(2) : 0;
  const romPct =
    totalUsedMarginUsd > 0 ? +((netStrategyPnlUsd / totalUsedMarginUsd) * 100).toFixed(2) : 0;

  const summarySymbol = expiryLabel
    ? `${underlying} ${expiryLabel} · ${strategyDisplayLabel}`
    : `${underlying} · ${strategyDisplayLabel}`;

  const sign = netStrategyPnlUsd >= 0 ? '+' : '-';
  const summaryReason = `${strategyDisplayLabel} (${underlying}${expiryLabel ? ` ${expiryLabel}` : ''}) · ${strategyOutcome} · Net ${sign}$${Math.abs(netStrategyPnlUsd).toFixed(2)} (${sign}₹${Math.abs(netStrategyPnlInr).toFixed(0)}) after 18% GST`;

  const baseLeg = sortedLegs[0];
  const summary: ClosedTrade = {
    ...baseLeg,
    id: `opt-strategy-${safeGroupId}`,
    fillId: undefined,
    orderId: sortedLegs.map((l) => l.orderId).filter(Boolean).join(',') || baseLeg.orderId,
    symbol: summarySymbol,
    side: inferStrategyDirectionSide(strategyGroupName, sortedLegs),
    size: totalContracts,
    entryPrice: avgEntry,
    exitPrice: avgExit,
    realisedPnl: netStrategyPnlUsd,
    pnlPercent: romPct,
    openedAt: earliestOpenedAt,
    closedAt: latestClosedAt,
    created_at: new Date(latestClosedAt).toISOString(),
    commission: totalGroupFeesWithGstUsd,
    contractType: 'options_strategy',
    source: baseLeg.source || 'DELTA_FILL',
    reason: summaryReason,
    mode: baseLeg.mode || 'LIVE',
    strategyMode: `Options Lab · ${strategyGroupName}`,
    usedMarginUsd: totalUsedMarginUsd > 0 ? +totalUsedMarginUsd.toFixed(2) : undefined,
    usedMarginInr:
      totalUsedMarginUsd > 0
        ? +(totalUsedMarginUsd * OPTIONS_USD_TO_INR_RATE).toFixed(2)
        : undefined,
    romPct: totalUsedMarginUsd > 0 ? romPct : undefined,
    isOpeningFill: false,
    isClosingFill: true,
    feesAlreadyDeducted: true,
    strategyGroupId: safeGroupId,
    strategyGroupName,
    strategyDisplayLabel,
    strategyLegCount: legCount,
    underlyingSymbol: underlying,
    expiryDdMmYy,
    isStrategyGroupSummary: true,
    childLegs: sortedLegs,
    totalGroupFeesUsd,
    totalGroupFeesWithGstUsd,
    netStrategyPnlUsd,
    netStrategyPnlInr,
    strategyOutcome,
  };

  return summary as T;
}

/**
 * Groups multi-leg option fills (2-leg spreads/strangles and 4-leg Iron Condors)
 * into ONE consolidated strategy-level ClosedTrade record while leaving perpetuals,
 * single-leg options, and opening-only entries untouched.
 *
 * Strictly idempotent: pre-grouped summary rows (`isStrategyGroupSummary: true`) are preserved as-is.
 */
export function groupMultiLegOptionsTrades<T extends ClosedTrade>(trades: T[]): T[] {
  if (!Array.isArray(trades) || trades.length === 0) return [];

  const passThrough: T[] = [];
  const explicitGroups = new Map<string, T[]>();
  const implicitByUnderlyingExpiry = new Map<string, T[]>();

  for (const trade of trades) {
    if (!trade) continue;

    // Already grouped — preserve idempotently
    if (trade.isStrategyGroupSummary) {
      passThrough.push(trade);
      continue;
    }

    // Keep pure opening fills (zero realized PnL) out of closed-strategy grouping
    if (isOpeningOnlyZeroFill(trade)) {
      passThrough.push(trade);
      continue;
    }

    const parsedOpt = parseOptionContractSymbol(trade.symbol);
    if (!parsedOpt) {
      passThrough.push(trade);
      continue;
    }

    const explicitId =
      (trade.strategyGroupId && String(trade.strategyGroupId).trim()) ||
      extractStrategyGroupFromClientOrderId(trade.clientOrderId);

    if (explicitId) {
      const list = explicitGroups.get(explicitId) || [];
      list.push(trade);
      explicitGroups.set(explicitId, list);
    } else {
      const cycleKey = `${parsedOpt.underlying}:${parsedOpt.expiryDdMmYy}`;
      const list = implicitByUnderlyingExpiry.get(cycleKey) || [];
      list.push(trade);
      implicitByUnderlyingExpiry.set(cycleKey, list);
    }
  }

  const groupedResults: T[] = [...passThrough];

  // 1. Process explicit strategyGroupId buckets
  for (const [groupId, legs] of explicitGroups.entries()) {
    if (legs.length >= 2) {
      groupedResults.push(buildStrategyGroupSummary(legs, groupId));
    } else if (legs.length === 1) {
      // If only 1 leg matched explicit group ID, keep as single trade
      groupedResults.push(legs[0]);
    }
  }

  // 2. Process implicit underlying + expiry buckets clustered by close timestamp cycle
  for (const [, bucketLegs] of implicitByUnderlyingExpiry.entries()) {
    if (bucketLegs.length < 2) {
      groupedResults.push(...bucketLegs);
      continue;
    }

    const chronological = [...bucketLegs].sort(
      (a, b) => Number(a.closedAt || a.openedAt || 0) - Number(b.closedAt || b.openedAt || 0)
    );

    const clusters: T[][] = [];
    let currentCluster: T[] = [];
    let clusterAnchorTs = 0;

    for (const leg of chronological) {
      const ts = Number(leg.closedAt || leg.openedAt || 0);
      if (currentCluster.length === 0) {
        currentCluster = [leg];
        clusterAnchorTs = ts;
      } else if (ts - clusterAnchorTs <= SAME_CYCLE_CLOSE_WINDOW_MS) {
        currentCluster.push(leg);
      } else {
        clusters.push(currentCluster);
        currentCluster = [leg];
        clusterAnchorTs = ts;
      }
    }
    if (currentCluster.length > 0) clusters.push(currentCluster);

    for (const cluster of clusters) {
      const distinctContracts = new Set(cluster.map((l) => String(l.symbol || '').toUpperCase()));
      if (distinctContracts.size >= 2) {
        groupedResults.push(buildStrategyGroupSummary(cluster));
      } else {
        // Repeated trades on the exact same single option strike/contract are NOT a multi-leg strategy
        groupedResults.push(...cluster);
      }
    }
  }

  return groupedResults.sort(
    (a, b) => Number(b.closedAt || b.openedAt || 0) - Number(a.closedAt || a.openedAt || 0)
  );
}

export interface StrategyWinLossMetrics {
  groupedTrades: ClosedTrade[];
  totalTrades: number;
  wins: number;
  losses: number;
  winRatePct: number;
  totalNetPnlUsd: number;
  totalNetPnlInr: number;
  grossProfitUsd: number;
  grossLossUsd: number;
  profitFactor: number;
  expectancyUsd: number;
}

/**
 * Scores trades with multi-leg options strictly counted as ONE trade per strategy group:
 *   Net Strategy PnL > 0  => 1 WIN
 *   Net Strategy PnL <= 0 => 1 LOSS
 */
export function computeStrategyWinLossMetrics(trades: ClosedTrade[]): StrategyWinLossMetrics {
  const groupedTrades = groupMultiLegOptionsTrades(trades).filter((t) => !isOpeningOnlyZeroFill(t));
  let wins = 0;
  let losses = 0;
  let grossProfitUsd = 0;
  let grossLossUsd = 0;
  let totalNetPnlUsd = 0;

  for (const t of groupedTrades) {
    const net = Number(t.isStrategyGroupSummary ? (t.netStrategyPnlUsd ?? t.realisedPnl) : (t.realisedPnl || 0));
    totalNetPnlUsd += net;
    if (net > 0) {
      wins += 1;
      grossProfitUsd += net;
    } else {
      losses += 1;
      grossLossUsd += Math.abs(net);
    }
  }

  const totalTrades = groupedTrades.length;
  const winRatePct = totalTrades > 0 ? +((wins / totalTrades) * 100).toFixed(1) : 0;
  const profitFactor =
    grossLossUsd > 0 ? +(grossProfitUsd / grossLossUsd).toFixed(2) : grossProfitUsd > 0 ? 99 : 0;
  const expectancyUsd = totalTrades > 0 ? +(totalNetPnlUsd / totalTrades).toFixed(2) : 0;

  return {
    groupedTrades,
    totalTrades,
    wins,
    losses,
    winRatePct,
    totalNetPnlUsd: +totalNetPnlUsd.toFixed(2),
    totalNetPnlInr: +(totalNetPnlUsd * OPTIONS_USD_TO_INR_RATE).toFixed(2),
    grossProfitUsd: +grossProfitUsd.toFixed(2),
    grossLossUsd: +grossLossUsd.toFixed(2),
    profitFactor,
    expectancyUsd,
  };
}

export interface OpenOptionStrategyGroup {
  kind: 'OPTION_GROUP';
  groupKey: string;
  strategyGroupId: string;
  strategyName: string;
  strategyBadge: string;
  underlying: string;
  expiryDdMmYy: string;
  expiryFormatted: string;
  legs: Position[];
  totalContracts: number;
  totalNotional: number;
  totalMargin: number;
  totalUpnlUsd: number;
  netEntryUsd: number;
  netEntryIsCredit: boolean;
  netEntryLabel: string;
  earliestOpenedAt: number;
}

export type DisplayPositionItem =
  | { kind: 'SINGLE'; pos: Position }
  | OpenOptionStrategyGroup;

export function formatExpiryDdMmYyUpper(expiryDdMmYy: string): string {
  if (!expiryDdMmYy || expiryDdMmYy.length < 6) return expiryDdMmYy || 'LIVE';
  const dd = expiryDdMmYy.slice(0, 2);
  const mmIdx = Number(expiryDdMmYy.slice(2, 4)) - 1;
  const yy = expiryDdMmYy.slice(4, 6);
  const monthAbbr = [
    'JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN',
    'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC',
  ][mmIdx] || expiryDdMmYy.slice(2, 4);
  return `${dd}-${monthAbbr}-${yy}`;
}

/**
 * Detect the exact strategy name automatically from the leg structure:
 * - 4 legs (2 Calls + 2 Puts) → IRON CONDOR
 * - 3 legs (e.g., 1 Short Call + 1 Short Put + 1 Long Put) → IRON CONDOR (3 LEGS) / RATIO SPREAD
 * - 2 legs same type (e.g., 2 Puts or 2 Calls) → BEAR PUT SPREAD / BULL CALL SPREAD / CREDIT SPREAD
 * - 2 legs opposite type (1 Call + 1 Put) → SHORT STRANGLE / STRADDLE
 * - Single standalone option leg → render as a normal single row.
 */
export function detectOpenOptionStrategyName(legs: Position[]): string {
  if (!legs || legs.length <= 1) {
    const p = parseOptionContractSymbol(legs?.[0]?.symbol);
    return p ? `${p.underlying} ${p.optionType === 'C' ? 'Call' : 'Put'}` : 'Single Option';
  }

  const calls = legs.filter((l) => /^(C-)/i.test(l.symbol) || l.contract_type === 'call_options');
  const puts = legs.filter((l) => /^(P-)/i.test(l.symbol) || l.contract_type === 'put_options');
  const longs = legs.filter((l) => l.side === 'LONG');
  const shorts = legs.filter((l) => l.side === 'SHORT');

  // 4 legs (2 Calls + 2 Puts) → IRON CONDOR
  if (legs.length === 4 && calls.length === 2 && puts.length === 2) {
    const shortCall = calls.find((c) => c.side === 'SHORT');
    const shortPut = puts.find((p) => p.side === 'SHORT');
    const scParsed = shortCall ? parseOptionContractSymbol(shortCall.symbol) : null;
    const spParsed = shortPut ? parseOptionContractSymbol(shortPut.symbol) : null;
    if (scParsed && spParsed && scParsed.strike === spParsed.strike) {
      return 'IRON BUTTERFLY';
    }
    return 'IRON CONDOR';
  }

  // 3 legs (e.g., 1 Short Call + 1 Short Put + 1 Long Put) → IRON CONDOR (3 LEGS) / RATIO SPREAD
  if (legs.length === 3) {
    if (calls.length > 0 && puts.length > 0) {
      return 'IRON CONDOR (3 LEGS)';
    }
    return 'RATIO SPREAD';
  }

  // 2 legs same type (e.g., 2 Puts or 2 Calls) → BEAR PUT SPREAD / BULL CALL SPREAD / CREDIT SPREAD
  if (legs.length === 2) {
    if (puts.length === 2) {
      const longPut = puts.find((p) => p.side === 'LONG');
      const shortPut = puts.find((p) => p.side === 'SHORT');
      if (longPut && shortPut) {
        const lpParsed = parseOptionContractSymbol(longPut.symbol);
        const spParsed = parseOptionContractSymbol(shortPut.symbol);
        if (lpParsed && spParsed) {
          return lpParsed.strike > spParsed.strike ? 'BEAR PUT SPREAD' : 'BULL PUT SPREAD';
        }
      }
      return 'BEAR PUT SPREAD';
    }

    if (calls.length === 2) {
      const longCall = calls.find((c) => c.side === 'LONG');
      const shortCall = calls.find((c) => c.side === 'SHORT');
      if (longCall && shortCall) {
        const lcParsed = parseOptionContractSymbol(longCall.symbol);
        const scParsed = parseOptionContractSymbol(shortCall.symbol);
        if (lcParsed && scParsed) {
          return lcParsed.strike < scParsed.strike ? 'BULL CALL SPREAD' : 'BEAR CALL SPREAD';
        }
      }
      return 'BULL CALL SPREAD';
    }

    // 2 legs opposite type (1 Call + 1 Put) → SHORT STRANGLE / STRADDLE
    if (calls.length === 1 && puts.length === 1) {
      const cParsed = parseOptionContractSymbol(calls[0].symbol);
      const pParsed = parseOptionContractSymbol(puts[0].symbol);
      const sameStrike = Boolean(cParsed && pParsed && cParsed.strike === pParsed.strike);
      if (shorts.length === 2) {
        return sameStrike ? 'SHORT STRADDLE' : 'SHORT STRANGLE';
      }
      if (longs.length === 2) {
        return sameStrike ? 'LONG STRADDLE' : 'LONG STRANGLE';
      }
      return sameStrike ? 'STRADDLE' : 'SHORT STRANGLE';
    }
  }

  if (calls.length >= 2 && puts.length >= 2) {
    return `IRON CONDOR (${legs.length} LEGS)`;
  }

  return `${legs.length}-LEG OPTION COMBO`;
}

/**
 * Groups open option legs strategy-wise into single collapsible parent rows
 * while keeping all perpetual futures as standalone normal rows.
 */
export function groupLiveOpenPositions(positions: Position[]): DisplayPositionItem[] {
  if (!Array.isArray(positions) || positions.length === 0) return [];

  const optionGroupsMap = new Map<string, {
    groupKey: string;
    strategyGroupId: string;
    underlying: string;
    expiryDdMmYy: string;
    expiryFormatted: string;
    legs: Position[];
  }>();

  const perpAndSingleItems: DisplayPositionItem[] = [];

  for (const pos of positions) {
    const isOption = /^(C|P)-/i.test(pos.symbol) ||
      pos.contract_type === 'call_options' ||
      pos.contract_type === 'put_options';

    // 3. KEEP PERPETUAL FUTURES UNGROUPED:
    // Never group perpetual futures (BTCUSD, ETHUSD, SOLUSD, etc.)—always render them as standard standalone rows.
    if (!isOption) {
      perpAndSingleItems.push({ kind: 'SINGLE', pos });
      continue;
    }

    const parsed = parseOptionContractSymbol(pos.symbol);
    const underlying = parsed?.underlying || 'BTC';
    const expiryDdMmYy = parsed?.expiryDdMmYy || 'LIVE';
    const expiryFormatted = formatExpiryDdMmYyUpper(expiryDdMmYy);

    const rawGroupId = String((pos as any).strategyGroupId || (pos as any).strategy_group_id || '').trim();
    // Group by strategyGroupId OR automatically by matching underlying + expiry
    const groupKey = rawGroupId || `OPT-${underlying}-${expiryDdMmYy}`;

    const existing = optionGroupsMap.get(groupKey);
    if (existing) {
      existing.legs.push(pos);
    } else {
      optionGroupsMap.set(groupKey, {
        groupKey,
        strategyGroupId: rawGroupId || groupKey,
        underlying,
        expiryDdMmYy,
        expiryFormatted,
        legs: [pos],
      });
    }
  }

  const groupedOptionItems: DisplayPositionItem[] = [];

  for (const group of optionGroupsMap.values()) {
    // Single standalone option leg → render as a normal single row.
    if (group.legs.length === 1) {
      perpAndSingleItems.push({ kind: 'SINGLE', pos: group.legs[0] });
      continue;
    }

    // Sort legs: calls first by strike ascending, then puts by strike descending
    const sortedLegs = [...group.legs].sort((a, b) => {
      const pa = parseOptionContractSymbol(a.symbol);
      const pb = parseOptionContractSymbol(b.symbol);
      if (pa && pb) {
        if (pa.optionType !== pb.optionType) return pa.optionType === 'C' ? -1 : 1;
        return pa.strike - pb.strike;
      }
      return (a.openedAt || 0) - (b.openedAt || 0);
    });

    const strategyName = detectOpenOptionStrategyName(sortedLegs);
    // e.g. "IRON CONDOR · BTC 16-DEC-26 (3 LEGS)"
    const strategyBadge = `${strategyName} · ${group.underlying} ${group.expiryFormatted} (${sortedLegs.length} LEGS)`;

    const totalUpnlUsd = +sortedLegs.reduce((sum, l) => sum + Number(l.unrealisedPnl ?? l.unrealized_pnl ?? 0), 0).toFixed(4);
    const totalMargin = +sortedLegs.reduce((sum, l) => sum + Number(l.margin || 0), 0).toFixed(4);
    const totalNotional = +sortedLegs.reduce((sum, l) => {
      const notional = Number.isFinite(l.notionalUsd) && (l.notionalUsd || 0) > 0
        ? Number(l.notionalUsd)
        : Math.abs(Number(l.size || 0) * Number(l.markPrice || l.entryPrice || 0));
      return sum + notional;
    }, 0).toFixed(2);

    const totalContracts = sortedLegs.reduce((sum, l) => {
      const cts = Number(l.contracts) > 0
        ? Math.round(Number(l.contracts))
        : Math.max(1, Math.round(Math.abs(Number(l.size || 0)) / 0.001));
      return sum + cts;
    }, 0);

    // Calculate Net Entry Credit/Debit
    let netPremiumCashflow = 0;
    for (const leg of sortedLegs) {
      const sizeMultiplier = Math.abs(Number(leg.size || 0)) || (Number(leg.contracts || 1) * 0.001);
      const price = Number(leg.entryPrice || leg.entry_price || 0);
      if (leg.side === 'SHORT') {
        netPremiumCashflow += price * sizeMultiplier;
      } else {
        netPremiumCashflow -= price * sizeMultiplier;
      }
    }
    const netEntryUsd = +Math.abs(netPremiumCashflow).toFixed(2);
    const netEntryIsCredit = netPremiumCashflow >= 0;
    const netEntryLabel = netEntryIsCredit ? `Credit $${netEntryUsd.toFixed(2)}` : `Debit $${netEntryUsd.toFixed(2)}`;

    const earliestOpenedAt = sortedLegs.reduce((minTs, l) => {
      const ts = Number(l.openedAt || 0);
      return ts > 0 && (minTs === 0 || ts < minTs) ? ts : minTs;
    }, 0);

    groupedOptionItems.push({
      kind: 'OPTION_GROUP',
      groupKey: group.groupKey,
      strategyGroupId: group.strategyGroupId,
      strategyName,
      strategyBadge,
      underlying: group.underlying,
      expiryDdMmYy: group.expiryDdMmYy,
      expiryFormatted: group.expiryFormatted,
      legs: sortedLegs,
      totalContracts,
      totalNotional,
      totalMargin,
      totalUpnlUsd,
      netEntryUsd,
      netEntryIsCredit,
      netEntryLabel,
      earliestOpenedAt,
    });
  }

  // Return option groups first, then standalone perpetual futures and single options
  return [...groupedOptionItems, ...perpAndSingleItems];
}

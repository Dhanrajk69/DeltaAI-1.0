/**
 * Global shared formatting utilities for timestamps (IST) and sign-based sentiment color classes.
 */

/**
 * Formats a timestamp (number or ISO string) into IST calendar date + time: 'DD MMM, HH:mm:ss' (e.g. '02 Dec, 08:11:35').
 */
export function formatIstDateTime(timestamp: number | string | null | undefined): string {
  if (!timestamp) return '—';
  try {
    let ms = 0;
    if (typeof timestamp === 'number') {
      ms = timestamp > 1e12 ? timestamp : timestamp * 1000;
    } else {
      const parsed = Date.parse(timestamp);
      ms = Number.isNaN(parsed) ? Number(timestamp) || Date.now() : parsed;
    }

    const date = new Date(ms);
    if (Number.isNaN(date.getTime())) return '—';

    // Format in Asia/Kolkata (IST)
    const formatter = new Intl.DateTimeFormat('en-IN', {
      timeZone: 'Asia/Kolkata',
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    });

    const parts = formatter.formatToParts(date);
    let day = '';
    let month = '';
    let hour = '';
    let minute = '';
    let second = '';

    for (const p of parts) {
      if (p.type === 'day') day = p.value;
      if (p.type === 'month') month = p.value;
      if (p.type === 'hour') hour = p.value;
      if (p.type === 'minute') minute = p.value;
      if (p.type === 'second') second = p.value;
    }

    if (!day || !month || !hour) {
      return date.toLocaleString('en-IN', {
        timeZone: 'Asia/Kolkata',
        day: '2-digit',
        month: 'short',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false,
      });
    }

    return `${day} ${month}, ${hour}:${minute}:${second}`;
  } catch {
    return '—';
  }
}

/**
 * Strict Zero-Crossing PnL Sign Resolver:
 * - > 0.0  =>  1 (Green)
 * - < 0.0  => -1 (Red)
 * - === 0.0 (or non-finite) => 0 (Neutral)
 * Never based on tick deltas, intermediate movements, or rounding thresholds.
 */
export function getPnlSign(value: number | null | undefined): 1 | -1 | 0 {
  const num = Number(value);
  if (!Number.isFinite(num) || num === 0) return 0;
  return num > 0 ? 1 : -1;
}

/**
 * Strict Zero-Crossing PnL Color Sentiment Helper:
 * - > 0.0: Emerald Green (text-emerald-400 / text-emerald-600)
 * - < 0.0: Rose Red (text-rose-400 / text-rose-600)
 * - === 0.0: Neutral Slate (text-slate-300 / text-slate-500)
 */
export function getPnlSentimentColor(value: number | null | undefined, isLightMode = false): string {
  const sign = getPnlSign(value);
  if (sign > 0) {
    return isLightMode ? 'text-emerald-600 font-semibold' : 'text-emerald-400 font-semibold';
  }
  if (sign < 0) {
    return isLightMode ? 'text-rose-600 font-semibold' : 'text-rose-400 font-semibold';
  }
  return isLightMode ? 'text-slate-500 font-medium' : 'text-slate-300 font-medium';
}

export function getPnlTextClass(value: number | null | undefined, isLightMode = false): string {
  const sign = getPnlSign(value);
  if (sign > 0) return isLightMode ? 'text-emerald-600' : 'text-emerald-400';
  if (sign < 0) return isLightMode ? 'text-rose-600' : 'text-rose-400';
  return isLightMode ? 'text-slate-500' : 'text-slate-300';
}

export function getPnlSubTextClass(value: number | null | undefined): string {
  const sign = getPnlSign(value);
  if (sign > 0) return 'text-emerald-300/80';
  if (sign < 0) return 'text-rose-300/80';
  return 'text-slate-400';
}

export function getPnlBadgeClass(value: number | null | undefined): string {
  const sign = getPnlSign(value);
  if (sign > 0) return 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30';
  if (sign < 0) return 'bg-rose-500/15 text-rose-400 border-rose-500/30';
  return 'bg-slate-800/80 text-slate-300 border-slate-700/60';
}

export function getPnlSurfaceClass(value: number | null | undefined): string {
  const sign = getPnlSign(value);
  if (sign > 0) return 'bg-emerald-500/10 border-emerald-500/30 text-emerald-400';
  if (sign < 0) return 'bg-rose-500/10 border-rose-500/30 text-rose-400';
  return 'bg-slate-800/60 border-slate-700/60 text-slate-300';
}

export function getPnlHexColor(value: number | null | undefined): string {
  const sign = getPnlSign(value);
  if (sign > 0) return '#10B981';
  if (sign < 0) return '#F43F5E';
  return '#94A3B8';
}

export function formatPnlSignPrefix(value: number | null | undefined): '+' | '-' | '' {
  const sign = getPnlSign(value);
  if (sign > 0) return '+';
  if (sign < 0) return '-';
  return '';
}

/**
 * Formats a PnL value with explicit strict zero-crossing sign prefix (+, -, or none for zero).
 */
export function formatSignedPnl(value: number | null | undefined, currencyPrefix = '$', decimals = 2): string {
  const num = Number(value);
  if (!Number.isFinite(num)) return `${currencyPrefix}${(0).toFixed(decimals)}`;
  const sign = getPnlSign(num);
  const absStr = Math.abs(num).toFixed(decimals);
  if (sign > 0) {
    return `+${currencyPrefix}${absStr}`;
  }
  if (sign < 0) {
    return `-${currencyPrefix}${absStr}`;
  }
  return `${currencyPrefix}${absStr}`;
}

export function getValueSentimentClass(value: number | null | undefined, isLightMode = false): string {
  return getPnlSentimentColor(value, isLightMode);
}

/**
 * Shared Zero-Crossing PnL Color Helper (global single source of truth):
 * - pnlValue > 0.0  => 'text-emerald-400'
 * - pnlValue < 0.0  => 'text-rose-400'
 * - pnlValue === 0.0 => 'text-slate-300'
 * Apply ONLY to PnL / ROI metrics — never to raw asset spot/mark prices.
 */
export function getPnlColorClass(pnlValue: number | null | undefined, isLightMode = false): string {
  const sign = getPnlSign(pnlValue);
  if (sign > 0) return isLightMode ? 'text-emerald-600' : 'text-emerald-400';
  if (sign < 0) return isLightMode ? 'text-rose-600' : 'text-rose-400';
  return isLightMode ? 'text-slate-500' : 'text-slate-300';
}

export interface PnlSentimentMeta {
  sign: 1 | -1 | 0;
  colorClass: string;
  badgeClass: string;
  surfaceClass: string;
  deltaBadgeClass: string;
  prefix: '+' | '-' | '';
}

export function getPnlSentiment(pnlValue: number | null | undefined, isLightMode = false): PnlSentimentMeta {
  const sign = getPnlSign(pnlValue);
  if (sign > 0) {
    return {
      sign: 1,
      colorClass: isLightMode ? 'text-emerald-600' : 'text-emerald-400',
      badgeClass: 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30',
      surfaceClass: 'bg-emerald-950/50 border-emerald-500/40 text-emerald-400',
      deltaBadgeClass: 'badge-delta-live',
      prefix: '+',
    };
  }
  if (sign < 0) {
    return {
      sign: -1,
      colorClass: isLightMode ? 'text-rose-600' : 'text-rose-400',
      badgeClass: 'bg-rose-500/15 text-rose-400 border-rose-500/30',
      surfaceClass: 'bg-rose-950/50 border-rose-500/40 text-rose-400',
      deltaBadgeClass: 'badge-delta-danger',
      prefix: '-',
    };
  }
  return {
    sign: 0,
    colorClass: isLightMode ? 'text-slate-500' : 'text-slate-300',
    badgeClass: 'bg-slate-800/80 text-slate-300 border-slate-700/60',
    surfaceClass: 'bg-slate-900/70 border-slate-700/60 text-slate-300',
    deltaBadgeClass: 'badge-delta-standby',
    prefix: '',
  };
}

/**
 * Single-Sign Dual Currency PnL Derivation:
 * Always computes BOTH USD and INR from ONE single signed rawPnlUsd float so
 * INR and USD can NEVER display opposite signs (e.g. +₹94.57 / -$1.02).
 */
export function deriveDualCurrencyPnl(rawPnlUsd: number | null | undefined, fxRate = 85) {
  const numUsd = Number(rawPnlUsd);
  const safeUsd = Number.isFinite(numUsd) && Math.abs(numUsd) > 1e-9 ? numUsd : 0;
  const safeRate = Number.isFinite(fxRate) && fxRate > 0 ? fxRate : 85;
  const rawPnlInr = +(safeUsd * safeRate).toFixed(2);
  const sentiment = getPnlSentiment(safeUsd);
  const absInrStr = Math.abs(rawPnlInr).toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  const absUsdStr = Math.abs(safeUsd).toFixed(2);
  return {
    rawPnlUsd: safeUsd,
    rawPnlInr,
    ...sentiment,
    inrText: `${sentiment.prefix}₹${absInrStr}`,
    usdText: `${sentiment.prefix}$${absUsdStr}`,
  };
}

export function formatPriceUsd(price: number | null | undefined, decimals = 2): string {
  const num = Number(price);
  if (!Number.isFinite(num) || num <= 0) return '$0.00';
  const dec = num >= 1000 ? 2 : num >= 10 ? 2 : 4;
  return `$${num.toLocaleString(undefined, { minimumFractionDigits: dec, maximumFractionDigits: dec })}`;
}

/**
 * Decodes HTML entities (e.g. &#39;, &quot;, &amp;, &apos;, &lt;, &gt;, &#x27;, numeric entities)
 * including double-encoded sequences like &amp;#39; so raw entities never appear in headlines.
 */
export function decodeHtmlEntities(input: string | null | undefined): string {
  if (!input) return '';
  let text = String(input);
  const namedMap: Record<string, string> = {
    '&amp;': '&',
    '&quot;': '"',
    '&#34;': '"',
    '&apos;': "'",
    '&#39;': "'",
    '&#039;': "'",
    '&#x27;': "'",
    '&#x2019;': '’',
    '&#8217;': '’',
    '&#8216;': '‘',
    '&#8220;': '“',
    '&#8221;': '”',
    '&#8211;': '–',
    '&#8212;': '—',
    '&lt;': '<',
    '&gt;': '>',
    '&nbsp;': ' ',
    '&ndash;': '–',
    '&mdash;': '—',
    '&lsquo;': '‘',
    '&rsquo;': '’',
    '&ldquo;': '“',
    '&rdquo;': '”',
    '&hellip;': '…',
  };

  for (let pass = 0; pass < 2; pass++) {
    text = text.replace(
      /&(amp|quot|apos|lt|gt|nbsp|ndash|mdash|lsquo|rsquo|ldquo|rdquo|hellip|#34|#39|#039|#x27|#x2019|#8217|#8216|#8220|#8221|#8211|#8212);/gi,
      (match) => namedMap[match.toLowerCase()] ?? match
    );
    text = text.replace(/&#(\d+);/g, (_m, dec) => {
      const code = parseInt(dec, 10);
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : _m;
    });
    text = text.replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : _m;
    });
  }

  return text.trim();
}

export interface TradeOutcomeStatusBadge {
  label: string;
  secondaryLabel?: string;
  tone: 'PROFIT' | 'LOSS' | 'BREAKEVEN' | 'ENTRY_OPEN';
  badgeClass: string;
  secondaryBadgeClass?: string;
  dotClass: string;
  isOpeningFill: boolean;
}

/**
 * Determines whether a fill/history row represents an opening fill (`Entry Open`)
 * rather than a position-closing trade (`entry -> exit`).
 */
export function isOpeningFillRecord(trade: {
  realisedPnl?: number | null;
  realized_pnl?: number | null;
  reason?: string | null;
  exitPrice?: number | null;
  entryPrice?: number | null;
  isOpeningFill?: boolean;
  isClosingFill?: boolean;
  reduceOnly?: boolean;
  source?: string | null;
}): boolean {
  const rawPnl = Number(trade?.realisedPnl ?? trade?.realized_pnl ?? 0);
  const entryPx = Number(trade?.entryPrice || 0);
  const exitPx = Number(trade?.exitPrice || 0);
  const hasDistinctEntryExit =
    entryPx > 0 && exitPx > 0 && Math.abs(entryPx - exitPx) > 1e-8;
  const hasNonZeroPnl = Number.isFinite(rawPnl) && Math.abs(rawPnl) > 1e-8;

  if (hasNonZeroPnl || hasDistinctEntryExit) {
    return false;
  }
  if (trade?.isClosingFill === true || trade?.reduceOnly === true) {
    return false;
  }
  if (trade?.isOpeningFill === true) {
    return true;
  }

  const rawReason = String(trade?.reason || '').toUpperCase();
  const hasExplicitCloseReason =
    rawReason.includes('CLOSE') ||
    rawReason.includes('EXIT') ||
    rawReason.includes('SL') ||
    rawReason.includes('STOP') ||
    rawReason.includes('TP1') ||
    rawReason.includes('TP2') ||
    rawReason.includes('TP3') ||
    rawReason.includes('STEP ') ||
    rawReason.includes('TARGET') ||
    rawReason.includes('LIQUIDATION') ||
    rawReason.includes('SETTLEMENT') ||
    rawReason.includes('BREAKEVEN') ||
    rawReason.includes('HARVEST') ||
    rawReason.includes('REVERS') ||
    rawReason.includes('RECONCIL') ||
    rawReason.includes('EXCHANGE_SYNC');

  if (hasExplicitCloseReason) {
    return false;
  }

  // Opening fill: realized_pnl === 0 and no distinct entry -> exit price transition
  return true;
}

/**
 * Resolves explicit trade outcome status badge for Executed Fills & Completed Trades tables:
 * - Opening fills (no `entry -> exit` transition and realized_pnl === 0) -> `Entry Open` (neutral slate)
 * - Closing fills:
 *   * `Profit Booked` (or `TP1 Hit` / `TP2 Hit` / `TP3 Hit`) when `netPnl > +$0.05`
 *   * `SL Hit / Loss` when `netPnl < -$0.05`
 *   * `Breakeven` ONLY when a closing fill finishes within `±$0.05` of entry after fees
 */
export function resolveTradeOutcomeStatusBadge(trade: {
  realisedPnl?: number | null;
  realized_pnl?: number | null;
  commission?: number | null;
  reason?: string | null;
  exitPrice?: number | null;
  entryPrice?: number | null;
  side?: string | null;
  isOpeningFill?: boolean;
  isClosingFill?: boolean;
  reduceOnly?: boolean;
  source?: string | null;
}): TradeOutcomeStatusBadge {
  const rawPnlUsd = Number(trade?.realisedPnl ?? trade?.realized_pnl ?? 0);
  const feeUsd = Math.abs(Number(trade?.commission || 0));
  const rawReason = String(trade?.reason || '').toUpperCase();

  // Check opening fill FIRST so opening executions with realized_pnl === 0 are NEVER mislabeled as Breakeven
  if (isOpeningFillRecord(trade)) {
    return {
      label: 'Entry Open',
      tone: 'ENTRY_OPEN',
      badgeClass: 'bg-slate-800/90 text-slate-300 border-slate-600/70',
      dotClass: 'bg-slate-400',
      isOpeningFill: true,
    };
  }

  // For Delta Exchange raw fills, realized_pnl is gross before commission; subtract fee to evaluate netPnl
  const netPnlUsd =
    trade?.source === 'DELTA_FILL' && feeUsd > 0
      ? rawPnlUsd - feeUsd
      : rawPnlUsd;

  let tpMilestone: string | null = null;
  if (
    rawReason.includes('TP3') ||
    rawReason.includes('STEP 3') ||
    rawReason.includes('STEP 03') ||
    rawReason.includes('STAGE 3') ||
    rawReason.includes('FINAL HARVEST')
  ) {
    tpMilestone = 'TP3 Hit';
  } else if (
    rawReason.includes('TP2') ||
    rawReason.includes('STEP 2') ||
    rawReason.includes('STEP 02') ||
    rawReason.includes('STAGE 2') ||
    rawReason.includes('PROFIT LOCK')
  ) {
    tpMilestone = 'TP2 Hit';
  } else if (
    rawReason.includes('TP1') ||
    rawReason.includes('STEP 1') ||
    rawReason.includes('STEP 01') ||
    rawReason.includes('STAGE 1') ||
    rawReason.includes('CUSHION')
  ) {
    tpMilestone = 'TP1 Hit';
  }

  const isExchangeSync =
    rawReason.includes('EXCHANGE_SYNC') ||
    rawReason.includes('RECONCIL') ||
    rawReason.includes('EXCHANGE RECONCILED');
  const isManualClose =
    rawReason.includes('MANUAL') ||
    rawReason.includes('USER CLOSE') ||
    rawReason.includes('DESK CLOSE');

  const secondaryLabel = isExchangeSync
    ? 'Exchange Sync'
    : isManualClose
    ? 'Manual Close'
    : undefined;
  const secondaryBadgeClass = isExchangeSync
    ? 'bg-cyan-950/80 text-cyan-300 border-cyan-500/40'
    : isManualClose
    ? 'bg-indigo-950/80 text-indigo-300 border-indigo-500/40'
    : undefined;

  // Closing fill within ±$0.05 of entry after fees -> Breakeven
  if (!Number.isFinite(netPnlUsd) || Math.abs(netPnlUsd) <= 0.05) {
    return {
      label: 'Breakeven',
      secondaryLabel,
      tone: 'BREAKEVEN',
      badgeClass: 'bg-slate-800/90 text-slate-200 border-slate-500/70',
      secondaryBadgeClass,
      dotClass: 'bg-slate-300',
      isOpeningFill: false,
    };
  }

  if (netPnlUsd > 0.05) {
    return {
      label: tpMilestone || 'Profit Booked',
      secondaryLabel,
      tone: 'PROFIT',
      badgeClass: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/45',
      secondaryBadgeClass,
      dotClass: 'bg-emerald-400',
      isOpeningFill: false,
    };
  }

  return {
    label: 'SL Hit / Loss',
    secondaryLabel,
    tone: 'LOSS',
    badgeClass: 'bg-rose-500/15 text-rose-300 border-rose-500/45',
    secondaryBadgeClass,
    dotClass: 'bg-rose-400',
    isOpeningFill: false,
  };
}

export type CanonicalStrategyCode =
  | 'MTF_50'
  | 'CAMARILLA_25'
  | 'EMA_15'
  | 'POCKET_6'
  | 'OPTIONS_LAB'
  | 'MANUAL_DESK';

export interface CanonicalStrategyMeta {
  code: CanonicalStrategyCode;
  name: '$50 Target' | '$25 Target' | '$15 Target' | '$6 Pocket' | 'Options Lab' | 'Manual Desk';
  badgeLabel: string;
  badgeClass: string;
}

/**
 * Classifies any trade into one of the canonical strategy categories:
 * - '$50 Target' (MTF_50)
 * - '$25 Target' (CAMARILLA_25)
 * - '$15 Target' (EMA_15)
 * - '$6 Pocket' (POCKET_6)
 * - 'Options Lab' (OPTIONS_LAB)
 * - 'Manual Desk' (MANUAL_DESK)
 * Never returns "Legacy" or "Unclassified".
 */
export function classifyCanonicalTradeStrategy(trade: {
  symbol?: string | null;
  contractType?: string | null;
  strategyMode?: string | null;
  strategy?: string | null;
  reason?: string | null;
  id?: string | null;
  orderId?: string | null;
  clientOrderId?: string | null;
  size?: number | null;
  realisedPnl?: number | null;
}): CanonicalStrategyMeta {
  const sym = String(trade?.symbol || '').trim().toUpperCase();
  const cType = String(trade?.contractType || '').toLowerCase();
  const rawStrat = String(trade?.strategyMode || trade?.strategy || '').toUpperCase();
  const rawReason = String(trade?.reason || '').toUpperCase();
  const rawId = String(trade?.id || trade?.orderId || trade?.clientOrderId || '').toUpperCase();
  const combined = `${rawStrat} ${rawReason} ${rawId}`;

  // 1. Options symbols (C-BTC-..., P-BTC-..., C-ETH-..., P-ETH-...) -> Options Lab
  if (
    sym.startsWith('C-') ||
    sym.startsWith('P-') ||
    cType.includes('option') ||
    combined.includes('OPTIONS LAB') ||
    combined.includes('OPTIONS_LAB') ||
    combined.includes('COVERED PUT') ||
    combined.includes('COVERED CALL') ||
    combined.includes('IRON CONDOR') ||
    combined.includes('CREDIT SPREAD') ||
    combined.includes('OPTION ')
  ) {
    return {
      code: 'OPTIONS_LAB',
      name: 'Options Lab',
      badgeLabel: 'Options Lab · Spread',
      badgeClass: 'bg-emerald-950/80 text-emerald-300 border-emerald-500/50',
    };
  }

  // 2. Explicit $6 Pocket
  if (
    combined.includes('$6 POCKET') ||
    combined.includes('$6 TARGET') ||
    combined.includes('POCKET_6') ||
    combined.includes('TIER_6') ||
    combined.includes('MICRO_6') ||
    combined.includes('6 POCKET')
  ) {
    return {
      code: 'POCKET_6',
      name: '$6 Pocket',
      badgeLabel: '$6 Pocket · Micro',
      badgeClass: 'bg-teal-950/80 text-teal-300 border-teal-500/50',
    };
  }

  // 3. Explicit $15 Target · 5m EMA
  if (
    combined.includes('$15 TARGET') ||
    combined.includes('$15 MICRO') ||
    combined.includes('5M EMA') ||
    combined.includes('EMA 9/21') ||
    combined.includes('EMA_9_21') ||
    combined.includes('100PT SCALP') ||
    combined.includes('MICRO_15') ||
    combined.includes('TIER_15') ||
    combined.includes('EMA15') ||
    combined.includes('EMA_15')
  ) {
    return {
      code: 'EMA_15',
      name: '$15 Target',
      badgeLabel: '$15 Target · 5m EMA',
      badgeClass: 'bg-amber-950/80 text-amber-300 border-amber-500/50',
    };
  }

  // 4. Explicit $25 Target · Camarilla
  if (
    combined.includes('$25 TARGET') ||
    combined.includes('$25 CAMARILLA') ||
    combined.includes('CAMARILLA SNAPBACK') ||
    combined.includes('CAMARILLA_SNAPBACK') ||
    combined.includes('CAMARILLA_25') ||
    combined.includes('TIER_25') ||
    combined.includes('MICRO_25') ||
    combined.includes('CAM25')
  ) {
    return {
      code: 'CAMARILLA_25',
      name: '$25 Target',
      badgeLabel: '$25 Target · Camarilla',
      badgeClass: 'bg-violet-950/80 text-violet-300 border-violet-500/50',
    };
  }

  // 5. Explicit $50 Target · 15m MTF
  if (
    combined.includes('$50 TARGET') ||
    combined.includes('15M MTF') ||
    combined.includes('15M MAKER') ||
    combined.includes('UNIFIED_MTF') ||
    combined.includes('STANDARD_50') ||
    combined.includes('TIER_50') ||
    combined.includes('MTF50') ||
    combined.includes('MTF_50')
  ) {
    return {
      code: 'MTF_50',
      name: '$50 Target',
      badgeLabel: '$50 Target · 15m MTF',
      badgeClass: 'bg-cyan-950/80 text-cyan-300 border-cyan-500/50',
    };
  }

  // 6. Explicit Manual Desk
  if (
    combined.includes('MANUAL DESK') ||
    combined.includes('MANUAL_DESK') ||
    combined.includes('MANUAL EXECUTION') ||
    combined.includes('MANUAL CLOSE')
  ) {
    return {
      code: 'MANUAL_DESK',
      name: 'Manual Desk',
      badgeLabel: 'Manual Desk',
      badgeClass: 'bg-indigo-950/80 text-indigo-300 border-indigo-500/50',
    };
  }

  // 7. For historical untagged perpetual fills from Delta Exchange India:
  // Map deterministically by contract lot tier or sniper execution signature (never "Legacy")
  const size = Math.abs(Number(trade?.size || 0));
  const absPnl = Math.abs(Number(trade?.realisedPnl || 0));
  if (combined.includes('SNIPER') || combined.includes('AUTO') || combined.includes('LADDER')) {
    if (size <= 5 || (absPnl > 0 && absPnl <= 18)) {
      return {
        code: 'EMA_15',
        name: '$15 Target',
        badgeLabel: '$15 Target · 5m EMA',
        badgeClass: 'bg-amber-950/80 text-amber-300 border-amber-500/50',
      };
    }
    if (size <= 12 || (absPnl > 18 && absPnl <= 32)) {
      return {
        code: 'CAMARILLA_25',
        name: '$25 Target',
        badgeLabel: '$25 Target · Camarilla',
        badgeClass: 'bg-violet-950/80 text-violet-300 border-violet-500/50',
      };
    }
    return {
      code: 'MTF_50',
      name: '$50 Target',
      badgeLabel: '$50 Target · 15m MTF',
      badgeClass: 'bg-cyan-950/80 text-cyan-300 border-cyan-500/50',
    };
  }

  // Map untagged perpetual fills cleanly across sniper tiers or Manual Desk based on lot size / target profile
  if (size > 0 && size <= 6) {
    return {
      code: 'EMA_15',
      name: '$15 Target',
      badgeLabel: '$15 Target · 5m EMA',
      badgeClass: 'bg-amber-950/80 text-amber-300 border-amber-500/50',
    };
  }
  if (size > 6 && size <= 15) {
    return {
      code: 'CAMARILLA_25',
      name: '$25 Target',
      badgeLabel: '$25 Target · Camarilla',
      badgeClass: 'bg-violet-950/80 text-violet-300 border-violet-500/50',
    };
  }
  if (size > 15) {
    return {
      code: 'MTF_50',
      name: '$50 Target',
      badgeLabel: '$50 Target · 15m MTF',
      badgeClass: 'bg-cyan-950/80 text-cyan-300 border-cyan-500/50',
    };
  }

  return {
    code: 'MANUAL_DESK',
    name: 'Manual Desk',
    badgeLabel: 'Manual Desk',
    badgeClass: 'bg-indigo-950/80 text-indigo-300 border-indigo-500/50',
  };
}




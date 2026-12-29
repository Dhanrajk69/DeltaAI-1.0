/**
 * Global shared formatting utilities for timestamps (IST) and sign-based sentiment color classes.
 */
import { DEFAULT_USD_INR_RATE } from './frictionUtils';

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
    return isLightMode ? 'text-emerald-600 font-semibold' : 'text-[#34D399] font-semibold';
  }
  if (sign < 0) {
    return isLightMode ? 'text-rose-600 font-semibold' : 'text-[#F87171] font-semibold';
  }
  return isLightMode ? 'text-slate-500 font-medium' : 'text-[#94A3B8] font-medium';
}

export function getPnlTextClass(value: number | null | undefined, isLightMode = false): string {
  const sign = getPnlSign(value);
  if (sign > 0) return isLightMode ? 'text-emerald-600' : 'text-[#34D399]';
  if (sign < 0) return isLightMode ? 'text-rose-600' : 'text-[#F87171]';
  return isLightMode ? 'text-slate-500' : 'text-[#94A3B8]';
}

export function getPnlSubTextClass(value: number | null | undefined): string {
  const sign = getPnlSign(value);
  if (sign > 0) return 'text-[#34D399]';
  if (sign < 0) return 'text-[#F87171]';
  return 'text-[#94A3B8]';
}

export function getPnlBadgeClass(value: number | null | undefined): string {
  const sign = getPnlSign(value);
  if (sign > 0) return 'bg-[#1B283E] text-[#10B981] border-[#23324B]';
  if (sign < 0) return 'bg-[#1B283E] text-[#F87171] border-[#23324B]';
  return 'bg-[#141E30] text-[#94A3B8] border-[#23324B]';
}

export function getPnlSurfaceClass(value: number | null | undefined): string {
  const sign = getPnlSign(value);
  if (sign > 0) return 'bg-[#141E30] border-[#23324B] text-[#10B981]';
  if (sign < 0) return 'bg-[#141E30] border-[#23324B] text-[#F87171]';
  return 'bg-[#141E30] border-[#23324B] text-[#94A3B8]';
}

export function getPnlHexColor(value: number | null | undefined): string {
  const sign = getPnlSign(value);
  if (sign > 0) return '#34D399';
  if (sign < 0) return '#F87171';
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
 * - pnlValue > 0.0  => 'text-[#3BB386]'
 * - pnlValue < 0.0  => 'text-[#DF6F73]'
 * - pnlValue === 0.0 => 'text-[#93A0B4]'
 * Apply ONLY to PnL / ROI metrics — never to raw asset spot/mark prices.
 */
export function getPnlColorClass(pnlValue: number | null | undefined, isLightMode = false): string {
  const sign = getPnlSign(pnlValue);
  if (sign > 0) return isLightMode ? 'text-emerald-600' : 'text-[#34D399]';
  if (sign < 0) return isLightMode ? 'text-rose-600' : 'text-[#F87171]';
  return isLightMode ? 'text-slate-500' : 'text-[#94A3B8]';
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
      colorClass: isLightMode ? 'text-emerald-600' : 'text-[#10B981]',
      badgeClass: 'bg-[#1B283E] text-[#10B981] border-[#23324B]',
      surfaceClass: 'bg-[#141E30] border-[#23324B] text-[#10B981]',
      deltaBadgeClass: 'badge-delta-live',
      prefix: '+',
    };
  }
  if (sign < 0) {
    return {
      sign: -1,
      colorClass: isLightMode ? 'text-rose-600' : 'text-[#F87171]',
      badgeClass: 'bg-[#1B283E] text-[#F87171] border-[#23324B]',
      surfaceClass: 'bg-[#141E30] border-[#23324B] text-[#F87171]',
      deltaBadgeClass: 'badge-delta-danger',
      prefix: '-',
    };
  }
  return {
    sign: 0,
    colorClass: isLightMode ? 'text-slate-500' : 'text-[#94A3B8]',
    badgeClass: 'bg-[#141E30] text-[#94A3B8] border-[#23324B]',
    surfaceClass: 'bg-[#141E30] border-[#23324B] text-[#94A3B8]',
    deltaBadgeClass: 'badge-delta-standby',
    prefix: '',
  };
}

/**
 * Single-Sign Dual Currency PnL Derivation:
 * Always computes BOTH USD and INR from ONE single signed rawPnlUsd float so
 * INR and USD can NEVER display opposite signs (e.g. +₹94.57 / -$1.02).
 */
export function deriveDualCurrencyPnl(rawPnlUsd: number | null | undefined, fxRate = DEFAULT_USD_INR_RATE) {
  const numUsd = Number(rawPnlUsd);
  const safeUsd = Number.isFinite(numUsd) && Math.abs(numUsd) > 1e-9 ? numUsd : 0;
  const safeRate = Number.isFinite(fxRate) && fxRate > 0 ? fxRate : DEFAULT_USD_INR_RATE;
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
  tone: 'PROFIT' | 'LOSS' | 'BREAKEVEN' | 'ENTRY_OPEN' | 'CLOSED_ENTRY';
  badgeClass: string;
  secondaryBadgeClass?: string;
  dotClass: string;
  isOpeningFill: boolean;
  isClosedEntry?: boolean;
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
 * - Opening fills whose position has since closed (`reconciledStatus === 'CLOSED_ENTRY'`) -> muted slate `Closed`
 * - Opening fills still genuinely open right now -> green `Active Open`
 * - Closing fills:
 *   * `Profit Booked` / `TP1 Hit` / `TP2 Hit` / `TP3 Hit` (or `Basket Close · Profit` / `Expiry · Profit` / `Closed · Profit` for option legs) when `netPnl > +$0.05`
 *   * `SL Hit` ONLY when the exit reason/order type explicitly indicates a stop-loss order
 *   * For non-SL losses (including option legs closed via basket, manual flatten, expiry, or MARKET_ORDER): `Basket Close · Loss`, `Expiry · Loss`, or `Closed · Loss`
 *   * `Breakeven` ONLY when a closing fill finishes within `±$0.05` of entry after fees
 */
export function resolveTradeOutcomeStatusBadge(trade: {
  realisedPnl?: number | null;
  realized_pnl?: number | null;
  commission?: number | null;
  reason?: string | null;
  exitReason?: string | null;
  orderType?: string | null;
  exitOrderType?: string | null;
  symbol?: string | null;
  contractType?: string | null;
  strategyMode?: string | null;
  strategy?: string | null;
  id?: string | null;
  orderId?: string | null;
  clientOrderId?: string | null;
  strategyGroupId?: string | null;
  strategyGroupName?: string | null;
  strategyDisplayLabel?: string | null;
  exitPrice?: number | null;
  entryPrice?: number | null;
  side?: string | null;
  isOpeningFill?: boolean;
  isClosingFill?: boolean;
  reduceOnly?: boolean;
  source?: string | null;
  reconciledStatus?: 'ACTIVE_OPEN' | 'CLOSED_ENTRY' | 'CLOSED';
  linkedExitPrice?: number | null;
  linkedRealizedPnl?: number | null;
  linkedCloseLabel?: string | null;
  feesAlreadyDeducted?: boolean;
  isStrategyGroupSummary?: boolean;
  netStrategyPnlUsd?: number | null;
  strategyOutcome?: 'WIN' | 'LOSS';
}): TradeOutcomeStatusBadge {
  const rawPnlUsd = Number(trade?.realisedPnl ?? trade?.realized_pnl ?? 0);
  const feeUsd = Math.abs(Number(trade?.commission || 0));
  const rawReason = String(trade?.exitReason || trade?.reason || '').toUpperCase();
  const rawOrderType = String(trade?.exitOrderType || trade?.orderType || '').toUpperCase();
  const sym = String(trade?.symbol || '').trim().toUpperCase();
  const cType = String(trade?.contractType || '').toLowerCase();
  const rawStrat = String(trade?.strategyMode || trade?.strategy || '').toUpperCase();
  const rawId = String(trade?.id || trade?.orderId || trade?.clientOrderId || '').toUpperCase();
  const rawGroup = String(trade?.strategyGroupName || trade?.strategyDisplayLabel || '').toUpperCase();
  const combinedMeta = `${rawStrat} ${rawGroup} ${rawId} ${rawReason}`;

  const isOptionLeg =
    sym.startsWith('C-') ||
    sym.startsWith('P-') ||
    cType.includes('option') ||
    Boolean(trade?.strategyGroupId) ||
    combinedMeta.includes('OPTIONS LAB') ||
    combinedMeta.includes('OPTIONS_LAB') ||
    combinedMeta.includes('COVERED PUT') ||
    combinedMeta.includes('COVERED CALL') ||
    combinedMeta.includes('IRON CONDOR') ||
    combinedMeta.includes('BULL CALL SPREAD') ||
    combinedMeta.includes('BEAR PUT SPREAD') ||
    combinedMeta.includes('SHORT STRANGLE') ||
    combinedMeta.includes('CREDIT SPREAD') ||
    combinedMeta.includes('DEBIT SPREAD') ||
    combinedMeta.includes('OPTION ');

  // Multi-leg options strategy summary rows score strictly as ONE trade: Net Strategy PnL > 0 = WIN, <= 0 = LOSS
  if (trade?.isStrategyGroupSummary) {
    const netStrategyUsd = Number(trade.netStrategyPnlUsd ?? rawPnlUsd);
    const isWin = trade.strategyOutcome ? trade.strategyOutcome === 'WIN' : netStrategyUsd > 0;
    return isWin
      ? {
          label: 'WIN',
          tone: 'PROFIT',
          badgeClass: 'bg-[#1B283E] text-[#10B981] border-[#23324B]',
          dotClass: 'bg-[#10B981]',
          isOpeningFill: false,
          isClosedEntry: false,
        }
      : {
          label: 'LOSS',
          tone: 'LOSS',
          badgeClass: 'bg-[#1B283E] text-[#F87171] border-[#23324B]',
          dotClass: 'bg-[#F87171]',
          isOpeningFill: false,
          isClosedEntry: false,
        };
  }

  // Check opening fill FIRST so opening executions with realized_pnl === 0 are NEVER mislabeled as Breakeven
  if (isOpeningFillRecord(trade)) {
    if (trade?.reconciledStatus === 'CLOSED_ENTRY') {
      return {
        label: 'Closed',
        tone: 'CLOSED_ENTRY',
        badgeClass: 'bg-[#141E30] text-[#94A3B8] border-[#23324B]',
        dotClass: 'bg-[#94A3B8]',
        isOpeningFill: true,
        isClosedEntry: true,
      };
    }
    return {
      label: 'Active Open',
      tone: 'ENTRY_OPEN',
      badgeClass: 'bg-[#1B283E] text-[#10B981] border-[#23324B]',
      dotClass: 'bg-[#10B981]',
      isOpeningFill: true,
      isClosedEntry: false,
    };
  }

  // For Delta Exchange raw fills, realized_pnl is gross before commission; subtract fee unless already deducted
  const netPnlUsd =
    trade?.source === 'DELTA_FILL' && feeUsd > 0 && !trade?.feesAlreadyDeducted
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

  const exitText = `${rawReason} ${rawOrderType}`;
  const isExplicitStopLossExit =
    /(?:^|[\s_:/-])(STOP[\s_-]?LOSS|SL[\s_-]*HIT|SL[\s_-]*TRIGGER|STOP[\s_-]*ORDER|STOP[\s_-]*MARKET|STOP[\s_-]*LIMIT|TRAILING?[\s_-]*SL|PROTECTIVE[\s_-]*STOP|BRACKET[\s_-]*SL|INITIAL[\s_-]*SL)(?:$|[\s_:/-])/i.test(
      exitText
    ) && !/(?:^|[\s_:/-])(NO|WITHOUT)[\s_-]*SL(?:$|[\s_:/-])/i.test(exitText);

  const isBasketClose =
    Boolean(trade?.strategyGroupId) ||
    /\bBASKET\b|\bMULTI[\s_-]*LEG\b|\bGROUP[\s_-]*CLOSE\b|\bSPREAD[\s_-]*CLOSE\b|\bCONDOR\b|\bSTRANGLE\b|\bSTRADDLE\b/i.test(
      `${rawReason} ${rawId}`
    );
  const isExpiryClose = /\bEXPIR|\bSETTLEMENT\b|\bAUTO[\s_-]*SETTLE/i.test(rawReason);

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
    ? 'bg-[#1B283E] text-[#38BDF8] border-[#23324B]'
    : isManualClose
    ? 'bg-[#141E30] text-[#E2E8F0] border-[#23324B]'
    : undefined;

  // Closing fill within ±$0.05 of entry after fees -> Breakeven
  if (!Number.isFinite(netPnlUsd) || Math.abs(netPnlUsd) <= 0.05) {
    return {
      label: 'Breakeven',
      secondaryLabel,
      tone: 'BREAKEVEN',
      badgeClass: 'bg-[#141E30] text-[#E2E8F0] border-[#23324B]',
      secondaryBadgeClass,
      dotClass: 'bg-[#94A3B8]',
      isOpeningFill: false,
    };
  }

  if (netPnlUsd > 0.05) {
    const profitLabel =
      tpMilestone ||
      (isOptionLeg
        ? isBasketClose
          ? 'Basket Close · Profit'
          : isExpiryClose
          ? 'Expiry · Profit'
          : 'Closed · Profit'
        : 'Profit Booked');
    return {
      label: profitLabel,
      secondaryLabel,
      tone: 'PROFIT',
      badgeClass: 'bg-[#1B283E] text-[#10B981] border-[#23324B]',
      secondaryBadgeClass,
      dotClass: 'bg-[#10B981]',
      isOpeningFill: false,
    };
  }

  const lossLabel = isExplicitStopLossExit
    ? 'SL Hit'
    : isOptionLeg
    ? isBasketClose
      ? 'Basket Close · Loss'
      : isExpiryClose
      ? 'Expiry · Loss'
      : 'Closed · Loss'
    : 'Closed · Loss';

  return {
    label: lossLabel,
    secondaryLabel,
    tone: 'LOSS',
    badgeClass: 'bg-[#1B283E] text-[#F87171] border-[#23324B]',
    secondaryBadgeClass,
    dotClass: 'bg-[#F87171]',
    isOpeningFill: false,
  };
}

export type CanonicalStrategyCode =
  | 'MTF_50'
  | 'PA_SNIPER_25'
  | 'CAMARILLA_25'
  | 'EMA_15'
  | 'POCKET_6'
  | 'OPTIONS_LAB'
  | 'MANUAL_DESK';

export interface CanonicalStrategyMeta {
  code: CanonicalStrategyCode;
  name: '$50 Target' | '$25 PA SNIPER' | '$25 Target' | '$15 Target' | '$6 Pocket' | 'Options Lab' | 'Manual Desk';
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
  isStrategyGroupSummary?: boolean;
  strategyDisplayLabel?: string | null;
  strategyGroupName?: string | null;
}): CanonicalStrategyMeta {
  const sym = String(trade?.symbol || '').trim().toUpperCase();
  const cType = String(trade?.contractType || '').toLowerCase();
  const rawStrat = String(trade?.strategyMode || trade?.strategy || '').toUpperCase();
  const rawReason = String(trade?.reason || '').toUpperCase();
  const rawId = String(trade?.id || trade?.orderId || trade?.clientOrderId || '').toUpperCase();
  const combined = `${rawStrat} ${rawReason} ${rawId}`;

  // 1. Grouped multi-leg options strategy or individual option symbols -> Options Lab
  if (trade?.isStrategyGroupSummary) {
    return {
      code: 'OPTIONS_LAB',
      name: 'Options Lab',
      badgeLabel: trade.strategyDisplayLabel || trade.strategyGroupName || 'Options Lab · Spread',
      badgeClass: 'bg-[#1B283E] text-[#10B981] border-[#23324B]',
    };
  }

  if (
    sym.startsWith('C-') ||
    sym.startsWith('P-') ||
    cType.includes('option') ||
    combined.includes('OPTIONS LAB') ||
    combined.includes('OPTIONS_LAB') ||
    combined.includes('COVERED PUT') ||
    combined.includes('COVERED CALL') ||
    combined.includes('IRON CONDOR') ||
    combined.includes('BULL CALL SPREAD') ||
    combined.includes('BEAR PUT SPREAD') ||
    combined.includes('SHORT STRANGLE') ||
    combined.includes('CREDIT SPREAD') ||
    combined.includes('OPTION ')
  ) {
    return {
      code: 'OPTIONS_LAB',
      name: 'Options Lab',
      badgeLabel: 'Options Lab · Spread',
      badgeClass: 'bg-[#1B283E] text-[#10B981] border-[#23324B]',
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
      badgeClass: 'bg-[#1B283E] text-[#10B981] border-[#23324B]',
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
      badgeClass: 'bg-[#1B283E] text-[#F59E0B] border-[#23324B]',
    };
  }

  // 4. Explicit $25 PA SNIPER — Pure Price Action
  if (
    combined.includes('PA SNIPER') ||
    combined.includes('PA_SNIPER') ||
    combined.includes('PA25') ||
    combined.includes('PURE PRICE ACTION')
  ) {
    return {
      code: 'PA_SNIPER_25',
      name: '$25 PA SNIPER',
      badgeLabel: '$25 PA SNIPER · Pure PA',
      badgeClass: 'bg-[#1B283E] text-[#38BDF8] border-[#38BDF8]/40',
    };
  }

  // 4b. Legacy $25 Target · Camarilla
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
      badgeLabel: '$25 Target · Trend & S/R',
      badgeClass: 'bg-[#1B283E] text-[#38BDF8] border-[#38BDF8]/40',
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
      badgeClass: 'bg-[#1B283E] text-[#38BDF8] border-[#38BDF8]/40',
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
      badgeClass: 'bg-[#141E30] text-[#E2E8F0] border-[#23324B]',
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
        badgeClass: 'bg-[#1B283E] text-[#F59E0B] border-[#23324B]',
      };
    }
    if (size <= 12 || (absPnl > 18 && absPnl <= 32)) {
      return {
        code: 'CAMARILLA_25',
        name: '$25 Target',
        badgeLabel: '$25 Target · Trend & S/R',
        badgeClass: 'bg-[#1B283E] text-[#38BDF8] border-[#23324B]',
      };
    }
    return {
      code: 'MTF_50',
      name: '$50 Target',
      badgeLabel: '$50 Target · 15m MTF',
      badgeClass: 'bg-[#1B283E] text-[#38BDF8] border-[#23324B]',
    };
  }

  // Map untagged perpetual fills cleanly across sniper tiers or Manual Desk based on lot size / target profile
  if (size > 0 && size <= 6) {
    return {
      code: 'EMA_15',
      name: '$15 Target',
      badgeLabel: '$15 Target · 5m EMA',
      badgeClass: 'bg-[#1B283E] text-[#F59E0B] border-[#23324B]',
    };
  }
  if (size > 6 && size <= 15) {
    return {
      code: 'CAMARILLA_25',
      name: '$25 Target',
      badgeLabel: '$25 Target · Trend & S/R',
      badgeClass: 'bg-[#1B283E] text-[#38BDF8] border-[#23324B]',
    };
  }
  if (size > 15) {
    return {
      code: 'MTF_50',
      name: '$50 Target',
      badgeLabel: '$50 Target · 15m MTF',
      badgeClass: 'bg-[#1B283E] text-[#38BDF8] border-[#23324B]',
    };
  }

  return {
    code: 'MANUAL_DESK',
    name: 'Manual Desk',
    badgeLabel: 'Manual Desk',
    badgeClass: 'bg-[#141E30] text-[#E2E8F0] border-[#23324B]',
  };
}




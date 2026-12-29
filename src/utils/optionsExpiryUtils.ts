/**
 * Options Expiry and DTE Utility
 * Dynamically computes real-time upcoming crypto options expiry cycles
 * conforming strictly to Delta Exchange India standards (12:00 UTC / 17:30 IST).
 */

import { evaluateMarketRegime, type UnifiedMarketRegime } from './regimeGates';

const MONTH_NAMES = [
  'JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN',
  'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'
];

export const DELTA_INDIA_EXPIRY_UTC_HOUR = 12; // 12:00 UTC = 17:30 IST (5:30 PM IST)
export const MIN_SAFE_OPTION_DTE_DAYS = 2; // Roll-forward target (2-DTE) when <12h remain before today's 0-DTE settlement
export const OPTIONS_ZERO_DTE_MIN_HOURS = 12; // >=12h before today's 12:00 UTC -> 0-DTE; <12h -> auto-roll to 2-DTE
export const OPTIONS_ROLL_FORWARD_DTE_DAYS = 2;
export const OPTIONS_NO_SL_LABEL = 'SL: NONE (DEFINED RISK / EXPIRY)';
export const OPTIONS_SINGLE_STRATEGY_LOCK_MSG = 'LOCKED: 1 ACTIVE STRATEGY IN PROGRESS — WAITING FOR EXIT/EXPIRY';

export function formatOptionPerSymbolLockMsg(
  symbol: string,
  mode: 'PAPER' | 'LIVE' | string = 'PAPER'
): string {
  const sym = String(symbol || 'BTCUSD').trim().toUpperCase();
  const modeLabel = String(mode || 'PAPER').trim().toUpperCase() === 'LIVE' ? 'LIVE' : 'PAPER';
  return `Per-symbol lock: active ${sym} option already open in ${modeLabel} mode`;
}

export interface OptionsExpiryInfo {
  timestamp: number;
  dateStr: string;   // e.g. "17-NOV-2026"
  dte: number;       // e.g. 0 or 2
  display: string;   // e.g. "17-NOV-2026 (0-DTE)"
  type: 'CURRENT_WEEK' | 'NEXT_WEEK' | 'MONTHLY' | 'CUSTOM';
}

export interface ResolvedOptionsLabExpiry {
  expiry: OptionsExpiryInfo;
  targetDdMmYy: string;
  isZeroDte: boolean;
  rolledTo2Dte: boolean;
  dteLabel: '0-DTE' | '2-DTE';
  hoursUntilTodayExpiry: number;
  hoursUntilSelectedExpiry: number;
  badgeText: string;
}

/**
 * Authoritative Options Lab Expiry Resolver:
 * - Default to 0-DTE (today's 12:00 UTC / 17:30 IST settlement).
 * - If >= 12 hours remain before today's 0-DTE settlement -> select 0-DTE.
 * - If < 12 hours remain before today's 0-DTE settlement (or past 12:00 UTC) ->
 *   automatically roll forward to 2-DTE (+2 days at 12:00 UTC / 17:30 IST) and
 *   surface `EXPIRY: 2-DTE (<12H TO 0-DTE EXPIRY)` in the pre-flight badge.
 */
export function resolveOptionsLabTargetExpiry(refTimeMs: number = Date.now()): ResolvedOptionsLabExpiry {
  const now = new Date(refTimeMs);
  const todayExpiryUtcMs = Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate(),
    DELTA_INDIA_EXPIRY_UTC_HOUR,
    0,
    0,
    0
  );
  const hoursUntilTodayExpiry = (todayExpiryUtcMs - refTimeMs) / 3_600_000;

  if (hoursUntilTodayExpiry >= OPTIONS_ZERO_DTE_MIN_HOURS) {
    const dateStr = formatExpiryDate(new Date(todayExpiryUtcMs));
    const dd = String(new Date(todayExpiryUtcMs).getUTCDate()).padStart(2, '0');
    const mm = String(new Date(todayExpiryUtcMs).getUTCMonth() + 1).padStart(2, '0');
    const yy = String(new Date(todayExpiryUtcMs).getUTCFullYear()).slice(-2);
    return {
      expiry: {
        timestamp: todayExpiryUtcMs,
        dateStr,
        dte: 0,
        display: `${dateStr} (0-DTE)`,
        type: 'CUSTOM',
      },
      targetDdMmYy: `${dd}${mm}${yy}`,
      isZeroDte: true,
      rolledTo2Dte: false,
      dteLabel: '0-DTE',
      hoursUntilTodayExpiry: +hoursUntilTodayExpiry.toFixed(2),
      hoursUntilSelectedExpiry: +hoursUntilTodayExpiry.toFixed(2),
      badgeText: `EXPIRY: 0-DTE (${hoursUntilTodayExpiry.toFixed(1)}H TO 17:30 IST)`,
    };
  }

  // < 12 hours remain until today's 0-DTE settlement (or already passed) -> roll forward to 2-DTE (+2 days)
  const twoDteUtcMs = todayExpiryUtcMs + OPTIONS_ROLL_FORWARD_DTE_DAYS * 86_400_000;
  const twoDteDate = new Date(twoDteUtcMs);
  const dateStr = formatExpiryDate(twoDteDate);
  const dd = String(twoDteDate.getUTCDate()).padStart(2, '0');
  const mm = String(twoDteDate.getUTCMonth() + 1).padStart(2, '0');
  const yy = String(twoDteDate.getUTCFullYear()).slice(-2);
  const hoursUntilSelectedExpiry = (twoDteUtcMs - refTimeMs) / 3_600_000;

  return {
    expiry: {
      timestamp: twoDteUtcMs,
      dateStr,
      dte: OPTIONS_ROLL_FORWARD_DTE_DAYS,
      display: `${dateStr} (2-DTE)`,
      type: 'CUSTOM',
    },
    targetDdMmYy: `${dd}${mm}${yy}`,
    isZeroDte: false,
    rolledTo2Dte: true,
    dteLabel: '2-DTE',
    hoursUntilTodayExpiry: +hoursUntilTodayExpiry.toFixed(2),
    hoursUntilSelectedExpiry: +hoursUntilSelectedExpiry.toFixed(2),
    badgeText: 'EXPIRY: 2-DTE (<12H TO 0-DTE EXPIRY)',
  };
}

/**
 * Checks whether an option expiry timestamp satisfies the 0-DTE (>=12h) / 2-DTE (<12h) execution rule.
 */
export function isOptionsLabExpiryAllowed(expiryUtcMs: number, refTimeMs: number = Date.now()): boolean {
  if (!Number.isFinite(expiryUtcMs) || expiryUtcMs <= refTimeMs) return false;
  const hoursRemaining = (expiryUtcMs - refTimeMs) / 3_600_000;
  return hoursRemaining >= OPTIONS_ZERO_DTE_MIN_HOURS;
}

/**
 * Format a Date to "DD-MMM-YYYY" in UTC (e.g. 17-NOV-2026)
 */
export function formatExpiryDate(d: Date): string {
  const day = String(d.getUTCDate()).padStart(2, '0');
  const month = MONTH_NAMES[d.getUTCMonth()];
  const year = d.getUTCFullYear();
  return `${day}-${month}-${year}`;
}

/**
 * Calculate DTE using the exact formula:
 * max(0, ceil((expiryTimestamp - now) / 86,400,000))
 */
export function calculateDte(expiryTimestamp: number, now: number = Date.now()): number {
  return Math.max(0, Math.ceil((expiryTimestamp - now) / 86400000));
}

/**
 * Format display string as [DD-MMM-YYYY] ([DTE]d)
 */
export function formatExpiryWithDte(dateStr: string, dte: number): string {
  if (dateStr.includes('(') && dateStr.includes('d)')) return dateStr;
  return `${dateStr} (${dte}d)`;
}

/**
 * Parse a standard expiry date string ("17-NOV-2026", "2026-11-17", or "171126")
 * into a Date object strictly anchored at 12:00:00 UTC (17:30 IST).
 */
export function parseExpiryString(dateStr: string): Date | null {
  try {
    const cleanStr = dateStr.replace(/\s*\(.*?\)/g, '').trim();
    if (/^\d{6}$/.test(cleanStr)) {
      const dd = parseInt(cleanStr.slice(0, 2), 10);
      const mm = parseInt(cleanStr.slice(2, 4), 10) - 1;
      const yy = 2000 + parseInt(cleanStr.slice(4, 6), 10);
      if (!isNaN(dd) && !isNaN(mm) && !isNaN(yy) && mm >= 0 && mm <= 11) {
        return new Date(Date.UTC(yy, mm, dd, DELTA_INDIA_EXPIRY_UTC_HOUR, 0, 0, 0));
      }
    }
    const isoMatch = cleanStr.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (isoMatch) {
      const yr = parseInt(isoMatch[1], 10);
      const mo = parseInt(isoMatch[2], 10) - 1;
      const dy = parseInt(isoMatch[3], 10);
      if (!isNaN(yr) && !isNaN(mo) && !isNaN(dy)) {
        return new Date(Date.UTC(yr, mo, dy, DELTA_INDIA_EXPIRY_UTC_HOUR, 0, 0, 0));
      }
    }
    const parts = cleanStr.split('-');
    if (parts.length !== 3) return null;
    const day = parseInt(parts[0], 10);
    const monthIdx = MONTH_NAMES.indexOf(parts[1].toUpperCase());
    const year = parseInt(parts[2], 10);
    if (isNaN(day) || monthIdx === -1 || isNaN(year)) return null;
    return new Date(Date.UTC(year, monthIdx, day, DELTA_INDIA_EXPIRY_UTC_HOUR, 0, 0, 0));
  } catch {
    return null;
  }
}

/**
 * Parse an option contract symbol suffix (DDMMYY, e.g., P-BTC-64200-171126 -> 2026-11-17T12:00:00Z)
 * or fallback expiry string into its exact UTC settlement timestamp (12:00 UTC / 5:30 PM IST).
 */
export function parseOptionSymbolExpiryUtcMs(
  symbol?: string | null,
  fallbackExpiry?: string | null
): number | null {
  const sym = String(symbol || '').trim().toUpperCase();
  const symMatch = sym.match(/^[CP]-[A-Z0-9]+-\d+(?:\.\d+)?-(\d{6})$/);
  if (symMatch) {
    const code = symMatch[1];
    const dd = code.slice(0, 2);
    const mm = code.slice(2, 4);
    const yy = code.slice(4, 6);
    const ms = Date.parse(`20${yy}-${mm}-${dd}T12:00:00Z`);
    if (Number.isFinite(ms)) return ms;
  }
  if (fallbackExpiry) {
    const parsed = parseExpiryString(fallbackExpiry);
    if (parsed && Number.isFinite(parsed.getTime())) {
      return parsed.getTime();
    }
  }
  return null;
}

/**
 * Helper to find the last Friday of a given month at 12:00:00 UTC (17:30 IST)
 */
function findLastFridayOfMonth(year: number, month: number): number {
  const lastDay = new Date(Date.UTC(year, month + 1, 0, DELTA_INDIA_EXPIRY_UTC_HOUR, 0, 0, 0));
  const dayOfWeek = lastDay.getUTCDay(); // 0 = Sun ... 5 = Fri ... 6 = Sat
  const diff = (dayOfWeek - 5 + 7) % 7;
  lastDay.setUTCDate(lastDay.getUTCDate() - diff);
  return lastDay.getTime();
}

/**
 * Cycle 1: Weekly
 * Closest upcoming Friday at 12:00 UTC (17:30 IST)
 */
export function getClosestFridayExpiry(refTime: number = Date.now()): OptionsExpiryInfo {
  const now = new Date(refTime);
  const currentUtcDay = now.getUTCDay(); // 0 = Sun, 1 = Mon, ..., 5 = Fri, 6 = Sat

  let daysUntilFriday = (5 - currentUtcDay + 7) % 7;

  // If today is Friday, check if 12:00 UTC (17:30 IST) has passed
  if (daysUntilFriday === 0) {
    const todayCutoff = Date.UTC(
      now.getUTCFullYear(),
      now.getUTCMonth(),
      now.getUTCDate(),
      DELTA_INDIA_EXPIRY_UTC_HOUR,
      0,
      0,
      0
    );
    if (refTime >= todayCutoff) {
      daysUntilFriday = 7;
    }
  }

  const expiryDate = new Date(refTime + daysUntilFriday * 86400000);
  const expiryTimestamp = Date.UTC(
    expiryDate.getUTCFullYear(),
    expiryDate.getUTCMonth(),
    expiryDate.getUTCDate(),
    DELTA_INDIA_EXPIRY_UTC_HOUR,
    0,
    0,
    0
  );

  const dte = calculateDte(expiryTimestamp, refTime);
  const dateStr = formatExpiryDate(new Date(expiryTimestamp));

  return {
    timestamp: expiryTimestamp,
    dateStr,
    dte,
    display: formatExpiryWithDte(dateStr, dte),
    type: 'CURRENT_WEEK',
  };
}

/**
 * Cycle 0: 0-DTE (Today before 12:00 UTC / 17:30 IST)
 */
export function getTodayExpiry(refTime: number = Date.now()): OptionsExpiryInfo | null {
  const now = new Date(refTime);
  const expiryTimestamp = Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate(),
    DELTA_INDIA_EXPIRY_UTC_HOUR,
    0,
    0,
    0
  );

  if (refTime >= expiryTimestamp) {
    return null;
  }

  const dte = calculateDte(expiryTimestamp, refTime);
  const dateStr = formatExpiryDate(new Date(expiryTimestamp));

  return {
    timestamp: expiryTimestamp,
    dateStr,
    dte,
    display: `${dateStr} (${dte}d / Today)`,
    type: 'CUSTOM',
  };
}

/**
 * Next valid active daily expiry strictly > 12:00 UTC (today before 12:00 UTC, else tomorrow 12:00 UTC)
 */
export function getNextValidDailyExpiry(refTime: number = Date.now()): OptionsExpiryInfo {
  const today = getTodayExpiry(refTime);
  if (today) return today;
  const now = new Date(refTime);
  const tomorrowTimestamp = Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate() + 1,
    DELTA_INDIA_EXPIRY_UTC_HOUR,
    0,
    0,
    0
  );
  const dte = calculateDte(tomorrowTimestamp, refTime);
  const dateStr = formatExpiryDate(new Date(tomorrowTimestamp));
  return {
    timestamp: tomorrowTimestamp,
    dateStr,
    dte,
    display: formatExpiryWithDte(dateStr, dte),
    type: 'CUSTOM',
  };
}

/**
 * Generate the clean list starting strictly from the active non-expired contract:
 */
export function getActiveExpiryList(refTime: number = Date.now()): OptionsExpiryInfo[] {
  const now = new Date(refTime);

  // Calculate today's settlement cutoff: 12:00:00 UTC (17:30 IST)
  const todayExpiryUtc = Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate(),
    DELTA_INDIA_EXPIRY_UTC_HOUR,
    0,
    0,
    0
  );

  // If current UTC time has passed 12:00 UTC, today's contract has already expired and settled!
  const hasTodayExpired = refTime >= todayExpiryUtc;

  const expiries: OptionsExpiryInfo[] = [];
  const seenDates = new Set<string>();
  const addUnique = (info: OptionsExpiryInfo | null) => {
    if (info && !seenDates.has(info.dateStr)) {
      seenDates.add(info.dateStr);
      expiries.push(info);
    }
  };

  if (!hasTodayExpired) {
    addUnique(getTodayExpiry(refTime));
  } else {
    addUnique(getNextValidDailyExpiry(refTime));
  }

  addUnique(getClosestFridayExpiry(refTime));
  addUnique(getNextWeekFridayExpiry(refTime));
  addUnique(getMonthlyOptionsExpiry(refTime));

  return expiries;
}

/**
 * Cycle 2: Weekly / Bi-Weekly
 * Next Friday at 12:00 UTC (17:30 IST)
 */
export function getNextWeekFridayExpiry(refTime: number = Date.now()): OptionsExpiryInfo {
  const currentWeek = getClosestFridayExpiry(refTime);
  const nextFridayTimestamp = currentWeek.timestamp + 7 * 86400000;
  const dte = calculateDte(nextFridayTimestamp, refTime);
  const dateStr = formatExpiryDate(new Date(nextFridayTimestamp));

  return {
    timestamp: nextFridayTimestamp,
    dateStr,
    dte,
    display: formatExpiryWithDte(dateStr, dte),
    type: 'NEXT_WEEK',
  };
}

/**
 * Cycle 3: Monthly
 * Last Friday of the active or next calendar month at 12:00 UTC (17:30 IST)
 */
export function getMonthlyOptionsExpiry(refTime: number = Date.now()): OptionsExpiryInfo {
  const now = new Date(refTime);
  const currentYear = now.getUTCFullYear();
  const currentMonth = now.getUTCMonth();

  let lastFridayTimestamp = findLastFridayOfMonth(currentYear, currentMonth);

  // If the last Friday of this month is past or within 4 days, roll to next month's last Friday
  if (lastFridayTimestamp <= refTime + 4 * 86400000) {
    const nextMonthYear = currentMonth === 11 ? currentYear + 1 : currentYear;
    const nextMonth = (currentMonth + 1) % 12;
    lastFridayTimestamp = findLastFridayOfMonth(nextMonthYear, nextMonth);
  }

  const dte = calculateDte(lastFridayTimestamp, refTime);
  const dateStr = formatExpiryDate(new Date(lastFridayTimestamp));

  return {
    timestamp: lastFridayTimestamp,
    dateStr,
    dte,
    display: formatExpiryWithDte(dateStr, dte),
    type: 'MONTHLY',
  };
}

/**
 * Get all 3 standard upcoming option expiry cycles at once
 */
export function getStandardExpiryCycles(refTime: number = Date.now()): {
  currentWeek: OptionsExpiryInfo;
  nextWeek: OptionsExpiryInfo;
  monthly: OptionsExpiryInfo;
} {
  return {
    currentWeek: getClosestFridayExpiry(refTime),
    nextWeek: getNextWeekFridayExpiry(refTime),
    monthly: getMonthlyOptionsExpiry(refTime),
  };
}

/**
 * Exact fractional Days-To-Expiry (DTE) remaining until an expiry timestamp.
 */
export function calculateExactDteDays(expiryTimestamp: number, now: number = Date.now()): number {
  return (expiryTimestamp - now) / 86400000;
}

/**
 * Return the earliest standard Delta Exchange India expiry cycle whose exact
 * remaining time is strictly >= minDteDays (default 2 days), preventing 0DTE/1DTE gamma blowups.
 */
export function getNextSafeMinDteExpiry(
  refTime: number = Date.now(),
  minDteDays: number = MIN_SAFE_OPTION_DTE_DAYS
): OptionsExpiryInfo {
  const cycles = getStandardExpiryCycles(refTime);
  const candidates: OptionsExpiryInfo[] = [cycles.currentWeek, cycles.nextWeek, cycles.monthly];

  for (const cycle of candidates) {
    if (calculateExactDteDays(cycle.timestamp, refTime) >= minDteDays) {
      return cycle;
    }
  }

  // Fallback: next Friday after nextWeek
  const fallbackTs = cycles.nextWeek.timestamp + 7 * 86400000;
  const dte = calculateDte(fallbackTs, refTime);
  const dateStr = formatExpiryDate(new Date(fallbackTs));
  return {
    timestamp: fallbackTs,
    dateStr,
    dte,
    display: formatExpiryWithDte(dateStr, dte),
    type: 'CUSTOM',
  };
}

/**
 * Advance an expiry cycle forward for the Rolling Engine
 * When user clicks [Roll Forward], advances active legs to the following weekly/monthly series
 */
export function advanceExpiryCycle(
  currentExpiryStr?: string,
  refTime: number = Date.now()
): OptionsExpiryInfo {
  const cycles = getStandardExpiryCycles(refTime);
  
  if (!currentExpiryStr) {
    return cycles.nextWeek;
  }

  const cleanCurrent = currentExpiryStr.replace(/\s*\(.*?\)/g, '').trim().toUpperCase();

  // If currently on currentWeek, advance to nextWeek
  if (cleanCurrent === cycles.currentWeek.dateStr) {
    return cycles.nextWeek;
  }

  // If currently on nextWeek, advance to 3rd week (or monthly)
  if (cleanCurrent === cycles.nextWeek.dateStr) {
    const thirdFridayTimestamp = cycles.nextWeek.timestamp + 7 * 86400000;
    const dte = calculateDte(thirdFridayTimestamp, refTime);
    const dateStr = formatExpiryDate(new Date(thirdFridayTimestamp));
    return {
      timestamp: thirdFridayTimestamp,
      dateStr,
      dte,
      display: formatExpiryWithDte(dateStr, dte),
      type: 'CUSTOM',
    };
  }

  // Try parsing custom expiry date and advancing by 7 days
  const parsed = parseExpiryString(cleanCurrent);
  if (parsed) {
    const nextTimestamp = parsed.getTime() + 7 * 86400000;
    const dte = calculateDte(nextTimestamp, refTime);
    const dateStr = formatExpiryDate(new Date(nextTimestamp));
    return {
      timestamp: nextTimestamp,
      dateStr,
      dte,
      display: formatExpiryWithDte(dateStr, dte),
      type: 'CUSTOM',
    };
  }

  return cycles.nextWeek;
}

export type OptionsUnderlyingAsset = 'BTC' | 'ETH';
export type RangeThetaStrategyChoice = 'Iron Condor' | 'Short Straddle';
export type MarketRegimeState = 'TREND' | 'RANGE_THETA';

export interface IstCutoffExpiryResult {
  dteLabel: '0DTE' | '1DTE';
  expiryInfo: OptionsExpiryInfo;
  ddMmYy: string;
  isAfter3PmIst: boolean;
  istHour: number;
  istMinute: number;
}

export interface RangeThetaOptionsRecommendation {
  marketRegime: 'RANGE_THETA';
  unifiedRegime: UnifiedMarketRegime;
  regimeLabel: string;
  optionsRecommendation: string;
  sourcePair: string;
  adx14: number;
  prevAdx14?: number;
  underlying: OptionsUnderlyingAsset;
  underlyingPair: 'BTCUSDT' | 'ETHUSDT';
  strategyName: RangeThetaStrategyChoice;
  dteLabel: string;
  expiryInfo: OptionsExpiryInfo;
  expiryDdMmYy: string;
  isAfter3PmIst: boolean;
  walletEquityUsd: number;
  spotPrice: number;
  strikeStep: number;
  shortCallStrike: number;
  shortPutStrike: number;
  longCallStrike?: number;
  longPutStrike?: number;
  recommendedLots: number;
  maxRiskBudgetUsd: number;
  deltaRollThreshold: number;
  bannerText: string;
  rationale: string;
}

/**
 * Resolve current IST (UTC+5:30) hour and minute for Delta Exchange India's 5:30 PM IST settlement rules.
 */
export function getIstTimeParts(refTime: number = Date.now()): {
  istHour: number;
  istMinute: number;
  isAfter3PmIst: boolean;
} {
  const istDate = new Date(refTime + 5.5 * 60 * 60 * 1000);
  const istHour = istDate.getUTCHours();
  const istMinute = istDate.getUTCMinutes();
  return {
    istHour,
    istMinute,
    isAfter3PmIst: istHour >= 15,
  };
}

/**
 * Format UTC timestamp into Delta India contract suffix DDMMYY (e.g. 071226).
 */
export function formatExpiryDdMmYy(expiryTimestamp: number): string {
  const d = new Date(expiryTimestamp);
  const dd = String(d.getUTCDate()).padStart(2, '0');
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const yy = String(d.getUTCFullYear()).slice(-2);
  return `${dd}${mm}${yy}`;
}

/**
 * 5:30 PM IST Expiry Safety:
 * - Select today's 0DTE expiry ONLY strictly before 3:00 PM IST (istHour < 15) and before 12:00 UTC settlement.
 * - Automatically switch to next-day 1DTE expiry at or after 3:00 PM IST to avoid settlement gamma risk.
 */
export function getSafeOptionsExpiryForIstCutoff(refTime: number = Date.now()): IstCutoffExpiryResult {
  const { istHour, istMinute, isAfter3PmIst } = getIstTimeParts(refTime);
  const today = getTodayExpiry(refTime);

  if (!isAfter3PmIst && today) {
    return {
      dteLabel: '0DTE',
      expiryInfo: today,
      ddMmYy: formatExpiryDdMmYy(today.timestamp),
      isAfter3PmIst: false,
      istHour,
      istMinute,
    };
  }

  const now = new Date(refTime);
  const baseDayOffset = today ? 1 : 1;
  const tomorrowTimestamp = Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate() + baseDayOffset,
    DELTA_INDIA_EXPIRY_UTC_HOUR,
    0,
    0,
    0
  );
  // Ensure strictly in the future (at least 3h ahead)
  const safeTs = tomorrowTimestamp > refTime + 3 * 3600_000 ? tomorrowTimestamp : tomorrowTimestamp + 86400_000;
  const dte = calculateDte(safeTs, refTime);
  const dateStr = formatExpiryDate(new Date(safeTs));
  const expiryInfo: OptionsExpiryInfo = {
    timestamp: safeTs,
    dateStr,
    dte: Math.max(1, dte),
    display: `${dateStr} (${Math.max(1, dte)}d / Next Day)`,
    type: 'CUSTOM',
  };

  return {
    dteLabel: '1DTE',
    expiryInfo,
    ddMmYy: formatExpiryDdMmYy(safeTs),
    isAfter3PmIst: true,
    istHour,
    istMinute,
  };
}

/**
 * Map any perpetual pair to Delta Exchange India's liquid Options underlying:
 * ETHUSD -> ETH; BTCUSD or any non-option altcoin (SOL/XRP/DOGE/AVAX/PAXG) -> BTC.
 */
export function mapPairToOptionsUnderlying(symbol?: string): OptionsUnderlyingAsset {
  const clean = String(symbol || 'BTCUSD')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
  if (clean.startsWith('ETH')) return 'ETH';
  return 'BTC';
}

/**
 * Extract the clean base symbol from a trading pair (e.g., SOLUSDT -> SOL, BTCUSD -> BTC).
 */
export function extractPairBaseSymbol(symbol?: string): string {
  const clean = String(symbol || 'BTCUSDT')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
  if (!clean) return 'BTC';
  if (clean.endsWith('USDT') && clean.length > 4) return clean.slice(0, -4);
  if (clean.endsWith('USDC') && clean.length > 4) return clean.slice(0, -4);
  if (clean.endsWith('USD') && clean.length > 3) return clean.slice(0, -3);
  return clean;
}

/**
 * Strictly resolve Delta Exchange India options support for the active UI pair:
 * BTC* -> 'BTC', ETH* -> 'ETH', all other pairs (SOL, AVAX, XRP, DOGE, etc.) -> null.
 * Never falls back silently to BTC for unsupported pairs.
 */
export function resolveSupportedOptionsUnderlying(symbol?: string): OptionsUnderlyingAsset | null {
  const base = extractPairBaseSymbol(symbol);
  if (base === 'BTC') return 'BTC';
  if (base === 'ETH') return 'ETH';
  return null;
}

/**
 * Auto-select Iron Condor vs. Short Straddle when unified evaluateMarketRegime classifies RANGE_THETA:
 * - Triggered strictly when regime === 'RANGE_THETA' (adx < 15 || (adx < 18 && adx <= prevAdx)).
 * - Short Straddle: ADX < 15 AND walletEquity >= $250 AND price within 0.25% of VWAP / Central Pivot.
 * - Iron Condor: Default in RANGE_THETA (1-strike OTM shorts outside H3/L3 + 2-strike protective wings).
 */
export function computeRangeThetaOptionsRecommendation(params: {
  activePair: string;
  adx14: number;
  prevAdx14?: number;
  walletEquityUsd: number;
  spotPrice: number;
  vwap?: number;
  centralPivot?: number;
  camarillaH3?: number;
  camarillaL3?: number;
  refTime?: number;
}): RangeThetaOptionsRecommendation | null {
  const adx = Number(params.adx14);
  if (!Number.isFinite(adx) || adx <= 0) {
    return null;
  }
  const regimeEval = evaluateMarketRegime({
    adx,
    prevAdx: params.prevAdx14,
  });
  if (regimeEval.regime !== 'RANGE_THETA') {
    return null;
  }

  const underlying = mapPairToOptionsUnderlying(params.activePair);
  const underlyingPair: 'BTCUSDT' | 'ETHUSDT' = underlying === 'ETH' ? 'ETHUSDT' : 'BTCUSDT';
  const safeSpot =
    Number.isFinite(params.spotPrice) && params.spotPrice > 0
      ? params.spotPrice
      : underlying === 'ETH'
      ? 2400
      : 85000;
  const walletEquityUsd = Math.max(0, Number(params.walletEquityUsd || 0));
  const strikeStep = underlying === 'ETH' ? 20 : 200;
  const atmStrike = Math.round(safeSpot / strikeStep) * strikeStep;

  const anchorPivot =
    params.vwap && params.vwap > 0
      ? params.vwap
      : params.centralPivot && params.centralPivot > 0
      ? params.centralPivot
      : 0;
  const distToPivotPct =
    anchorPivot > 0 && safeSpot > 0 ? (Math.abs(safeSpot - anchorPivot) / anchorPivot) * 100 : 999;
  const isNearPivotOrVwap = distToPivotPct <= 0.25;

  const chooseStraddle = adx < 15 && walletEquityUsd >= 250 && isNearPivotOrVwap;
  const strategyName: RangeThetaStrategyChoice = chooseStraddle ? 'Short Straddle' : 'Iron Condor';

  const refTimeMs = params.refTime ?? Date.now();
  const targetExpiryPolicy = resolveOptionsLabTargetExpiry(refTimeMs);
  const safeExpiry = targetExpiryPolicy.expiry;
  const safeDteLabel = targetExpiryPolicy.rolledTo2Dte
    ? '2-DTE (<12H)'
    : '0-DTE';
  const safeDdMmYy = targetExpiryPolicy.targetDdMmYy;
  const istParts = getIstTimeParts(refTimeMs);

  // For Iron Condor, sell 1-strike OTM Call/Put outside Camarilla H3/L3, buy 2-strike protective wings
  const h3Bound =
    params.camarillaH3 && params.camarillaH3 > safeSpot * 0.9 && params.camarillaH3 < safeSpot * 1.15
      ? params.camarillaH3
      : atmStrike;
  const l3Bound =
    params.camarillaL3 && params.camarillaL3 > safeSpot * 0.85 && params.camarillaL3 < safeSpot * 1.1
      ? params.camarillaL3
      : atmStrike;

  const rawShortCall = chooseStraddle
    ? atmStrike
    : Math.max(atmStrike + strikeStep, Math.ceil(h3Bound / strikeStep) * strikeStep);
  const rawShortPut = chooseStraddle
    ? atmStrike
    : Math.min(atmStrike - strikeStep, Math.floor(l3Bound / strikeStep) * strikeStep);

  const shortCallStrike = Math.max(strikeStep, rawShortCall);
  const shortPutStrike = Math.max(strikeStep, rawShortPut);
  const longCallStrike = chooseStraddle ? undefined : shortCallStrike + strikeStep * 2;
  const longPutStrike = chooseStraddle ? undefined : Math.max(strikeStep, shortPutStrike - strikeStep * 2);

  // Size lots so max defined risk stays <= 1% of equity (min 1 lot)
  const maxRiskBudgetUsd = Math.max(1, +(Math.max(walletEquityUsd, 100) * 0.01).toFixed(2));
  const contractMult = underlying === 'ETH' ? 0.01 : 0.001;
  const wingWidthUsd = strikeStep * 2 * contractMult;
  const estNetRiskPerLotUsd = chooseStraddle
    ? Math.max(0.5, safeSpot * 0.008 * contractMult)
    : Math.max(0.15, wingWidthUsd * 0.65);
  const recommendedLots = Math.max(1, Math.min(50, Math.floor(maxRiskBudgetUsd / estNetRiskPerLotUsd) || 1));

  const hoursRemaining = Math.max(0, Number(targetExpiryPolicy.hoursUntilTodayExpiry || 0));
  const expiryRollNote = targetExpiryPolicy.rolledTo2Dte
    ? `${safeDteLabel} — ${hoursRemaining.toFixed(1)}h < ${OPTIONS_ZERO_DTE_MIN_HOURS}h to 0-DTE settlement`
    : `${safeDteLabel} — ${hoursRemaining.toFixed(1)}h >= ${OPTIONS_ZERO_DTE_MIN_HOURS}h to 12:00 UTC settlement`;
  const bannerText = `${regimeEval.regimeLabel} · ADX ${adx.toFixed(1)}: Perps paused -> ${regimeEval.optionsRecommendation} (${underlying} ${safeDteLabel})`;
  const rationale = chooseStraddle
    ? `${regimeEval.regimeLabel} (ADX ${adx.toFixed(1)}), Equity $${walletEquityUsd.toFixed(0)} >= $250 & Spot within ${distToPivotPct.toFixed(2)}% of VWAP/Pivot -> ATM Short Straddle ($${atmStrike}, ${expiryRollNote}) · ${OPTIONS_NO_SL_LABEL}.`
    : `${regimeEval.regimeLabel} (ADX ${adx.toFixed(1)}) -> Defined-risk Iron Condor selling ${shortPutStrike}P/${shortCallStrike}C outside L3/H3 with ${longPutStrike}P/${longCallStrike}C wings (${expiryRollNote}) · ${OPTIONS_NO_SL_LABEL}.`;

  return {
    marketRegime: 'RANGE_THETA',
    unifiedRegime: regimeEval.regime,
    regimeLabel: regimeEval.regimeLabel,
    optionsRecommendation: regimeEval.optionsRecommendation,
    sourcePair: String(params.activePair || 'BTCUSD').toUpperCase(),
    adx14: +adx.toFixed(1),
    prevAdx14: +regimeEval.prevAdx.toFixed(1),
    underlying,
    underlyingPair,
    strategyName,
    dteLabel: safeDteLabel,
    expiryInfo: safeExpiry,
    expiryDdMmYy: safeDdMmYy,
    isAfter3PmIst: istParts.isAfter3PmIst,
    walletEquityUsd,
    spotPrice: safeSpot,
    strikeStep,
    shortCallStrike,
    shortPutStrike,
    longCallStrike,
    longPutStrike,
    recommendedLots,
    maxRiskBudgetUsd,
    deltaRollThreshold: 0.5,
    bannerText,
    rationale,
  };
}

export const OPTIONS_LAB_CPR_THRESHOLDS = {
  narrowMaxPct: 0.25,
  wideMinPct: 0.45,
  maxBidAskSpreadPct: 1.5,
  zeroDteMinHours: 12,
  rollForwardDteDays: 2,
  preExpiryGammaExitHours: 0, // Disabled: hold until expiry unless Profit Target is reached
  profitTargetPct: 50, // Simultaneous all-leg close when combined Net Strategy PnL reaches target
  profitLadderPct: [50, 50, 50, 50] as const,
  basketStopLossPct: null as number | null, // NO SL on all option legs
  noStopLoss: true,
} as const;

export type OptionsLabCprRegime = 'NARROW_BREAKOUT' | 'WIDE_RANGE' | 'MODERATE_NEUTRAL';

export interface OptionsLabCprRoutingResult {
  regime: OptionsLabCprRegime;
  cprWidthPct: number;
  spotPrice: number;
  tc: number;
  bc: number;
  pivot: number;
  r1: number;
  s1: number;
  recommendedStrategy: 'Bull Call Spread' | 'Bear Put Spread' | 'Iron Condor' | null;
  direction: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  allowAutoPilot: boolean;
  statusBadge: string;
  statusMessage: string;
}

/**
 * Isolated CPR-Only Options Lab Router (1D / 4H CPR Width %):
 * - Narrow CPR (< 0.25%):
 *     • Spot > TC -> Bull Call Spread (Auto-Pilot & 2-Wave Atomic enabled)
 *     • Spot < BC -> Bear Put Spread (Auto-Pilot & 2-Wave Atomic enabled)
 *     • Spot inside [BC, TC] -> Hold awaiting breakout above TC or below BC
 * - Wide CPR (>= 0.45%):
 *     • Iron Condor framed outside R1/S1 (Auto-Pilot & 2-Wave Atomic enabled)
 * - Moderate CPR (0.25% <= width < 0.45%):
 *     • Hold Auto-Pilot ("CPR NEUTRAL — AWAITING NARROW (<0.25%) OR WIDE (>=0.45%) CPR")
 */
export function evaluateOptionsLabCprRouting(params: {
  cprWidthPct: number;
  spotPrice: number;
  tc: number;
  bc: number;
  pivot?: number;
  r1?: number;
  s1?: number;
}): OptionsLabCprRoutingResult {
  const cprWidthPct = Number.isFinite(params.cprWidthPct) && params.cprWidthPct > 0 ? +params.cprWidthPct.toFixed(4) : 0;
  const spotPrice = Number.isFinite(params.spotPrice) && params.spotPrice > 0 ? params.spotPrice : 0;
  const rawTc = Number.isFinite(params.tc) && params.tc > 0 ? params.tc : spotPrice;
  const rawBc = Number.isFinite(params.bc) && params.bc > 0 ? params.bc : spotPrice;
  const tc = Math.max(rawTc, rawBc);
  const bc = Math.min(rawTc, rawBc);
  const pivot = Number.isFinite(params.pivot) && (params.pivot || 0) > 0 ? Number(params.pivot) : (tc + bc) / 2;
  const r1 = Number.isFinite(params.r1) && (params.r1 || 0) > 0 ? Number(params.r1) : tc * 1.012;
  const s1 = Number.isFinite(params.s1) && (params.s1 || 0) > 0 ? Number(params.s1) : bc * 0.988;

  if (cprWidthPct <= 0 || spotPrice <= 0) {
    return {
      regime: 'MODERATE_NEUTRAL',
      cprWidthPct,
      spotPrice,
      tc,
      bc,
      pivot,
      r1,
      s1,
      recommendedStrategy: null,
      direction: 'NEUTRAL',
      allowAutoPilot: false,
      statusBadge: 'CPR NEUTRAL — STANDBY',
      statusMessage: 'CPR NEUTRAL — AWAITING NARROW (<0.25%) OR WIDE (>=0.45%) CPR',
    };
  }

  if (cprWidthPct < OPTIONS_LAB_CPR_THRESHOLDS.narrowMaxPct) {
    if (spotPrice > tc) {
      return {
        regime: 'NARROW_BREAKOUT',
        cprWidthPct,
        spotPrice,
        tc,
        bc,
        pivot,
        r1,
        s1,
        recommendedStrategy: 'Bull Call Spread',
        direction: 'BULLISH',
        allowAutoPilot: true,
        statusBadge: `NARROW CPR (${cprWidthPct.toFixed(2)}%) · BULL CALL SPREAD`,
        statusMessage: `Narrow CPR (${cprWidthPct.toFixed(2)}% < 0.25%) + Spot > TC ($${tc.toLocaleString(undefined, { maximumFractionDigits: 1 })}) -> Bull Call Spread active`,
      };
    }
    if (spotPrice < bc) {
      return {
        regime: 'NARROW_BREAKOUT',
        cprWidthPct,
        spotPrice,
        tc,
        bc,
        pivot,
        r1,
        s1,
        recommendedStrategy: 'Bear Put Spread',
        direction: 'BEARISH',
        allowAutoPilot: true,
        statusBadge: `NARROW CPR (${cprWidthPct.toFixed(2)}%) · BEAR PUT SPREAD`,
        statusMessage: `Narrow CPR (${cprWidthPct.toFixed(2)}% < 0.25%) + Spot < BC ($${bc.toLocaleString(undefined, { maximumFractionDigits: 1 })}) -> Bear Put Spread active`,
      };
    }
    return {
      regime: 'NARROW_BREAKOUT',
      cprWidthPct,
      spotPrice,
      tc,
      bc,
      pivot,
      r1,
      s1,
      recommendedStrategy: spotPrice >= pivot ? 'Bull Call Spread' : 'Bear Put Spread',
      direction: 'NEUTRAL',
      allowAutoPilot: false,
      statusBadge: `NARROW CPR (${cprWidthPct.toFixed(2)}%) · INSIDE TC/BC`,
      statusMessage: `Narrow CPR (${cprWidthPct.toFixed(2)}%) — awaiting breakout Spot > TC ($${tc.toFixed(1)}) or Spot < BC ($${bc.toFixed(1)})`,
    };
  }

  if (cprWidthPct >= OPTIONS_LAB_CPR_THRESHOLDS.wideMinPct) {
    return {
      regime: 'WIDE_RANGE',
      cprWidthPct,
      spotPrice,
      tc,
      bc,
      pivot,
      r1,
      s1,
      recommendedStrategy: 'Iron Condor',
      direction: 'NEUTRAL',
      allowAutoPilot: true,
      statusBadge: `WIDE CPR (${cprWidthPct.toFixed(2)}%) · IRON CONDOR`,
      statusMessage: `Wide CPR (${cprWidthPct.toFixed(2)}% >= 0.45%) -> Iron Condor framed outside R1/S1 active`,
    };
  }

  return {
    regime: 'MODERATE_NEUTRAL',
    cprWidthPct,
    spotPrice,
    tc,
    bc,
    pivot,
    r1,
    s1,
    recommendedStrategy: null,
    direction: 'NEUTRAL',
    allowAutoPilot: false,
    statusBadge: `CPR NEUTRAL (${cprWidthPct.toFixed(2)}%)`,
    statusMessage: 'CPR NEUTRAL — AWAITING NARROW (<0.25%) OR WIDE (>=0.45%) CPR',
  };
}

export interface LiveOptionChainTicker {
  symbol: string;
  productId: number;
  contractType: 'call_options' | 'put_options';
  underlying: OptionsUnderlyingAsset;
  strikePrice: number;
  expiryDdMmYy: string;
  markPrice: number;
  spotPrice: number;
  bestBid: number;
  bestAsk: number;
  midPrice?: number;
  spreadPct?: number;
  openInterest?: number;
  volume?: number;
  bidSize?: number;
  askSize?: number;
  delta: number;
  gamma: number;
  theta: number;
  vega: number;
  contractValue: number;
}

export function computeOptionMidPrice(t: Pick<LiveOptionChainTicker, 'bestBid' | 'bestAsk' | 'markPrice' | 'midPrice'>): number {
  const bid = Number(t.bestBid || 0);
  const ask = Number(t.bestAsk || 0);
  if (bid > 0 && ask > 0 && ask >= bid) {
    return +((bid + ask) / 2).toFixed(2);
  }
  if (Number(t.midPrice || 0) > 0) return +Number(t.midPrice).toFixed(2);
  if (Number(t.markPrice || 0) > 0) return +Number(t.markPrice).toFixed(2);
  return Math.max(bid, ask, 0);
}

export function computeOptionBidAskSpreadPct(t: Pick<LiveOptionChainTicker, 'bestBid' | 'bestAsk' | 'markPrice' | 'midPrice' | 'spreadPct'>): number {
  const bid = Number(t.bestBid || 0);
  const ask = Number(t.bestAsk || 0);
  if (bid > 0 && ask >= bid) {
    const mid = (bid + ask) / 2;
    if (mid > 0) return +(((ask - bid) / mid) * 100).toFixed(3);
  }
  if (typeof t.spreadPct === 'number' && Number.isFinite(t.spreadPct) && t.spreadPct >= 0) {
    return +t.spreadPct.toFixed(3);
  }
  return 999;
}

/**
 * Liquidity guard for Delta Exchange India option strikes:
 * - Active two-sided orderbook (`bestBid > 0 && bestAsk >= bestBid`)
 * - Bid-Ask Spread `<= maxSpreadPct` (default 1.5%)
 * - Active OI / orderbook depth when reported by `/v2/tickers`
 */
export function isOptionTickerLiquid(
  t: LiveOptionChainTicker,
  maxSpreadPct: number = OPTIONS_LAB_CPR_THRESHOLDS.maxBidAskSpreadPct
): boolean {
  const bid = Number(t.bestBid || 0);
  const ask = Number(t.bestAsk || 0);
  if (!(bid > 0 && ask >= bid)) return false;
  const spreadPct = computeOptionBidAskSpreadPct(t);
  if (!Number.isFinite(spreadPct) || spreadPct > maxSpreadPct) return false;
  // Enforce active OI / depth whenever telemetry fields are explicitly present
  const hasExplicitLiquidityFields =
    typeof t.openInterest === 'number' ||
    typeof t.volume === 'number' ||
    typeof t.bidSize === 'number' ||
    typeof t.askSize === 'number';
  if (hasExplicitLiquidityFields) {
    const oi = Number(t.openInterest || 0);
    const vol = Number(t.volume || 0);
    const depth = Number(t.bidSize || 0) + Number(t.askSize || 0);
    if (oi <= 0 && vol <= 0 && depth <= 0) return false;
  }
  return true;
}

export interface SelectedIronCondorLeg {
  role: 'SHORT_CALL' | 'LONG_CALL_HEDGE' | 'SHORT_PUT' | 'LONG_PUT_HEDGE';
  label: string;
  symbol: string;
  productId: number;
  optionType: 'CALL' | 'PUT';
  action: 'BUY' | 'SELL';
  strike: number;
  delta: number;
  markPrice: number;
  bestBid: number;
  bestAsk: number;
  midPrice: number;
  bidAskSpreadPct: number;
  openInterest: number;
  netMarginRequiredUsd: number;
  limitPrice: number;
  contracts: number;
}

export interface LiveIronCondorSetup {
  underlying: OptionsUnderlyingAsset;
  expiryDdMmYy: string;
  expiryDisplay: string;
  spotPrice: number;
  contractMultiplier: number;
  lots: number;
  walletEquityUsd: number;
  maxRiskBudgetUsd: number;
  netCreditPts: number;
  netCreditUsd: number;
  maxDefinedLossUsd: number;
  maxDefinedLossPerLotUsd: number;
  maxRiskPctOfEquity: number;
  exceedsOnePctRiskCap: boolean;
  requiredMarginUsd: number;
  lowerBreakeven: number;
  upperBreakeven: number;
  shortCallStrike: number;
  longCallStrike: number;
  shortPutStrike: number;
  longPutStrike: number;
  shortCallDelta: number;
  shortPutDelta: number;
  maxLegSpreadPct: number;
  liquidityGuardPassed: boolean;
  legs: SelectedIronCondorLeg[];
  fetchedAt: number;
}

export interface SelectedDebitSpreadLeg {
  role: 'LONG_PRIMARY' | 'SHORT_CAP';
  label: string;
  symbol: string;
  productId: number;
  optionType: 'CALL' | 'PUT';
  action: 'BUY' | 'SELL';
  strike: number;
  delta: number;
  markPrice: number;
  bestBid: number;
  bestAsk: number;
  midPrice: number;
  bidAskSpreadPct: number;
  openInterest: number;
  netMarginRequiredUsd: number;
  limitPrice: number;
  contracts: number;
}

export interface LiveDebitSpreadSetup {
  strategyName: 'Bull Call Spread' | 'Bear Put Spread';
  underlying: OptionsUnderlyingAsset;
  expiryDdMmYy: string;
  expiryDisplay: string;
  spotPrice: number;
  contractMultiplier: number;
  lots: number;
  walletEquityUsd: number;
  maxRiskBudgetUsd: number;
  netDebitPts: number;
  netDebitUsd: number;
  maxProfitUsd: number;
  maxDefinedLossUsd: number;
  maxRiskPctOfEquity: number;
  exceedsOnePctRiskCap: boolean;
  requiredMarginUsd: number;
  breakevenPrice: number;
  longStrike: number;
  shortStrike: number;
  longDelta: number;
  shortDelta: number;
  maxLegSpreadPct: number;
  liquidityGuardPassed: boolean;
  legs: SelectedDebitSpreadLeg[];
  fetchedAt: number;
}

/**
 * Parse a Delta Exchange India option symbol (e.g. C-BTC-92000-081226) into parts.
 */
export function parseDeltaOptionSymbol(symbol: string): {
  optionType: 'CALL' | 'PUT';
  underlying: OptionsUnderlyingAsset;
  strike: number;
  expiryDdMmYy: string;
} | null {
  const m = String(symbol || '')
    .trim()
    .toUpperCase()
    .match(/^([CP])-(BTC|ETH)-(\d+(?:\.\d+)?)-(\d{6})$/);
  if (!m) return null;
  const strike = Number(m[3]);
  if (!Number.isFinite(strike) || strike <= 0) return null;
  return {
    optionType: m[1] === 'C' ? 'CALL' : 'PUT',
    underlying: m[2] as OptionsUnderlyingAsset,
    strike,
    expiryDdMmYy: m[4],
  };
}

function parseDdMmYyToUtcMs(ddMmYy: string): number {
  if (!/^\d{6}$/.test(ddMmYy)) return Number.MAX_SAFE_INTEGER;
  const dd = Number(ddMmYy.slice(0, 2));
  const mm = Number(ddMmYy.slice(2, 4)) - 1;
  const yy = 2000 + Number(ddMmYy.slice(4, 6));
  return Date.UTC(yy, mm, dd, DELTA_INDIA_EXPIRY_UTC_HOUR, 0, 0, 0);
}

/**
 * Select a liquidity-filtered, defined-risk 4-leg Iron Condor from live Delta Exchange India option chain tickers:
 * - Strictly >= 2 DTE floor
 * - Liquidity filter: Bid-Ask Spread <= 1.5% + active orderbook liquidity
 * - Short Call (0.16Δ–0.20Δ, framed >= R1 when supplied) + protective Long Call wing (~$1,000 BTC / ~$50 ETH)
 * - Short Put (-0.16Δ to -0.20Δ, framed <= S1 when supplied) + protective Long Put wing (~$1,000 BTC / ~$50 ETH)
 * - Sizes lots so maxDefinedLoss <= walletEquityUsd * 0.01 (<= 1% account risk)
 */
export function selectLiveIronCondorFromChain(params: {
  tickers: LiveOptionChainTicker[];
  underlying: OptionsUnderlyingAsset;
  preferredExpiryDdMmYy?: string;
  walletEquityUsd: number;
  fallbackSpotPrice?: number;
  r1?: number;
  s1?: number;
  maxBidAskSpreadPct?: number;
  nowMs?: number;
}): LiveIronCondorSetup | null {
  const nowMs = params.nowMs ?? Date.now();
  const underlying = params.underlying;
  const contractMultiplier = underlying === 'ETH' ? 0.01 : 0.001;
  const maxSpreadPct =
    typeof params.maxBidAskSpreadPct === 'number' && params.maxBidAskSpreadPct > 0
      ? params.maxBidAskSpreadPct
      : OPTIONS_LAB_CPR_THRESHOLDS.maxBidAskSpreadPct;
  const targetWingWidthUsd = underlying === 'ETH' ? 50 : 1000;

  const validTickers = (params.tickers || []).filter((t) => {
    if (!t || t.underlying !== underlying) return false;
    if (!Number.isFinite(t.strikePrice) || t.strikePrice <= 0) return false;
    if (!t.expiryDdMmYy || !/^\d{6}$/.test(t.expiryDdMmYy)) return false;
    return true;
  });

  if (validTickers.length < 4) return null;

  // Resolve spot price from chain tickers or fallback
  let spotPrice = 0;
  for (const t of validTickers) {
    if (Number.isFinite(t.spotPrice) && t.spotPrice > 0) {
      spotPrice = t.spotPrice;
      break;
    }
  }
  if (spotPrice <= 0 && params.fallbackSpotPrice && params.fallbackSpotPrice > 0) {
    spotPrice = params.fallbackSpotPrice;
  }
  if (spotPrice <= 0) return null;

  // Group tickers by expiryDdMmYy
  const byExpiry = new Map<string, LiveOptionChainTicker[]>();
  for (const t of validTickers) {
    const arr = byExpiry.get(t.expiryDdMmYy) || [];
    arr.push(t);
    byExpiry.set(t.expiryDdMmYy, arr);
  }

  const resolvedTarget = resolveOptionsLabTargetExpiry(nowMs);
  const minAllowedUtcMs = resolvedTarget.isZeroDte
    ? nowMs + OPTIONS_ZERO_DTE_MIN_HOURS * 3_600_000
    : resolvedTarget.expiry.timestamp - 3_600_000; // Allow exact 2-DTE (+2d 12:00 UTC) or later

  const candidateExpiries = Array.from(byExpiry.keys())
    .map((exp) => {
      const utcMs = parseDdMmYyToUtcMs(exp);
      const hoursLeft = (utcMs - nowMs) / 3_600_000;
      const dteDays = hoursLeft / 24;
      return { exp, utcMs, hoursLeft, dteDays };
    })
    // Allow 0-DTE when >= 12h remain before today's settlement; otherwise require >= 2-DTE
    .filter((item) => item.hoursLeft >= OPTIONS_ZERO_DTE_MIN_HOURS && item.utcMs >= minAllowedUtcMs)
    .sort((a, b) => a.utcMs - b.utcMs);

  const filterLiquidPool = (list: LiveOptionChainTicker[], strictLiquid: boolean) => {
    const pool = strictLiquid ? list.filter((t) => isOptionTickerLiquid(t, maxSpreadPct)) : list;
    const otmCalls = pool.filter((t) => t.contractType === 'call_options' && t.strikePrice > spotPrice);
    const otmPuts = pool.filter((t) => t.contractType === 'put_options' && t.strikePrice < spotPrice);
    return { otmCalls, otmPuts };
  };

  const hasValidWings = (list: LiveOptionChainTicker[], strictLiquid: boolean) => {
    const { otmCalls, otmPuts } = filterLiquidPool(list, strictLiquid);
    return otmCalls.length >= 2 && otmPuts.length >= 2;
  };

  let chosenExpiry = '';
  let usedStrictLiquidity = true;

  // Pass 1: Strict liquidity guard (Bid-Ask Spread <= 1.5% + active orderbook)
  const desiredExpiryCode = params.preferredExpiryDdMmYy || resolvedTarget.targetDdMmYy;
  if (desiredExpiryCode && byExpiry.has(desiredExpiryCode)) {
    const prefUtcMs = parseDdMmYyToUtcMs(desiredExpiryCode);
    const prefHoursLeft = (prefUtcMs - nowMs) / 3_600_000;
    const prefList = byExpiry.get(desiredExpiryCode)!;
    if (prefHoursLeft >= OPTIONS_ZERO_DTE_MIN_HOURS && prefUtcMs >= minAllowedUtcMs && hasValidWings(prefList, true)) {
      chosenExpiry = desiredExpiryCode;
    }
  }
  if (!chosenExpiry) {
    for (const item of candidateExpiries) {
      const list = byExpiry.get(item.exp)!;
      if (hasValidWings(list, true)) {
        chosenExpiry = item.exp;
        break;
      }
    }
  }

  // Pass 2 (strictly fails if no liquid wings exist when quotes are present):
  // Only allow fallback for quotes-less synthetic/offline previews where bestBid/bestAsk are all 0.
  if (!chosenExpiry) {
    const anyQuotesExist = validTickers.some((t) => Number(t.bestBid || 0) > 0 && Number(t.bestAsk || 0) > 0);
    if (anyQuotesExist) {
      // Live chain quotes exist, but zero expiries pass <= 1.5% bid-ask spread guard -> block illiquid strikes!
      return null;
    }
    usedStrictLiquidity = false;
    for (const item of candidateExpiries) {
      const list = byExpiry.get(item.exp)!;
      if (hasValidWings(list, false)) {
        chosenExpiry = item.exp;
        break;
      }
    }
  }
  if (!chosenExpiry) return null;

  const expiryList = usedStrictLiquidity
    ? byExpiry.get(chosenExpiry)!.filter((t) => isOptionTickerLiquid(t, maxSpreadPct))
    : byExpiry.get(chosenExpiry)!;

  // Deduplicate by strike for calls (ascending) and puts (descending)
  const callMap = new Map<number, LiveOptionChainTicker>();
  const putMap = new Map<number, LiveOptionChainTicker>();
  for (const t of expiryList) {
    if (t.contractType === 'call_options' && t.strikePrice > spotPrice) {
      if (!callMap.has(t.strikePrice)) callMap.set(t.strikePrice, t);
    } else if (t.contractType === 'put_options' && t.strikePrice < spotPrice) {
      if (!putMap.has(t.strikePrice)) putMap.set(t.strikePrice, t);
    }
  }

  const otmCalls = Array.from(callMap.values()).sort((a, b) => a.strikePrice - b.strikePrice);
  const otmPuts = Array.from(putMap.values()).sort((a, b) => b.strikePrice - a.strikePrice);

  if (otmCalls.length < 2 || otmPuts.length < 2) return null;

  const r1Floor = Number.isFinite(params.r1) && (params.r1 || 0) > spotPrice ? Number(params.r1) : spotPrice;
  const s1Ceiling = Number.isFinite(params.s1) && (params.s1 || 0) > 0 && (params.s1 || 0) < spotPrice ? Number(params.s1) : spotPrice;

  // Pick Short Call in 0.16Δ–0.20Δ framed outside R1 (with at least 1 protective wing strike above it)
  const pickShortIndex = (
    pool: LiveOptionChainTicker[],
    isCall: boolean,
    boundaryPrice: number
  ): number => {
    const maxIdx = pool.length - 2;
    const meetsBoundary = (t: LiveOptionChainTicker) =>
      isCall ? t.strikePrice >= boundaryPrice : t.strikePrice <= boundaryPrice;

    const scoreCandidate = (t: LiveOptionChainTicker, requireBand: boolean, requireBoundary: boolean) => {
      if (requireBoundary && !meetsBoundary(t)) return Number.POSITIVE_INFINITY;
      const absD = Math.abs(Number(t.delta));
      if (!Number.isFinite(absD) || absD <= 0.04 || absD >= 0.45) return Number.POSITIVE_INFINITY;
      if (requireBand && (absD < 0.16 || absD > 0.205)) return Number.POSITIVE_INFINITY;
      return Math.abs(absD - 0.18);
    };

    for (const [reqBand, reqBoundary] of [
      [true, true],
      [false, true],
      [true, false],
      [false, false],
    ] as const) {
      let bestIdx = -1;
      let bestScore = Number.POSITIVE_INFINITY;
      for (let i = 0; i <= maxIdx; i++) {
        const sc = scoreCandidate(pool[i], reqBand, reqBoundary);
        if (sc < bestScore) {
          bestScore = sc;
          bestIdx = i;
        }
      }
      if (bestIdx >= 0) return bestIdx;
    }

    // Fallback by strike target (~1.8% OTM or outside R1/S1)
    const fallbackTarget = isCall ? Math.max(boundaryPrice, spotPrice * 1.018) : Math.min(boundaryPrice, spotPrice * 0.982);
    let bestIdx = 0;
    let bestDiff = Number.POSITIVE_INFINITY;
    for (let i = 0; i <= maxIdx; i++) {
      const diff = Math.abs(pool[i].strikePrice - fallbackTarget);
      if (diff < bestDiff) {
        bestDiff = diff;
        bestIdx = i;
      }
    }
    return bestIdx;
  };

  const pickProtectiveWing = (
    pool: LiveOptionChainTicker[],
    shortIdx: number,
    isCall: boolean
  ): LiveOptionChainTicker => {
    const shortStrike = pool[shortIdx].strikePrice;
    const desiredStrike = isCall ? shortStrike + targetWingWidthUsd : shortStrike - targetWingWidthUsd;
    let bestWing = pool[Math.min(pool.length - 1, shortIdx + 1)];
    let bestDiff = Number.POSITIVE_INFINITY;
    for (let i = shortIdx + 1; i < pool.length; i++) {
      const cand = pool[i];
      const diff = Math.abs(cand.strikePrice - desiredStrike);
      if (diff < bestDiff) {
        bestDiff = diff;
        bestWing = cand;
      }
    }
    return bestWing;
  };

  const shortCallIdx = pickShortIndex(otmCalls, true, r1Floor);
  const shortCall = otmCalls[shortCallIdx];
  const longCall = pickProtectiveWing(otmCalls, shortCallIdx, true);

  const shortPutIdx = pickShortIndex(otmPuts, false, s1Ceiling);
  const shortPut = otmPuts[shortPutIdx];
  const longPut = pickProtectiveWing(otmPuts, shortPutIdx, false);

  const scMid = computeOptionMidPrice(shortCall);
  const lcMid = computeOptionMidPrice(longCall);
  const spMid = computeOptionMidPrice(shortPut);
  const lpMid = computeOptionMidPrice(longPut);

  const scPrice = shortCall.bestBid > 0 ? shortCall.bestBid : scMid;
  const lcPrice = longCall.bestAsk > 0 ? longCall.bestAsk : lcMid;
  const spPrice = shortPut.bestBid > 0 ? shortPut.bestBid : spMid;
  const lpPrice = longPut.bestAsk > 0 ? longPut.bestAsk : lpMid;

  let netCreditPts = (scMid - lcMid) + (spMid - lpMid);
  if (!Number.isFinite(netCreditPts) || netCreditPts <= 0) {
    netCreditPts = (scPrice - lcPrice) + (spPrice - lpPrice);
  }
  if (!Number.isFinite(netCreditPts) || netCreditPts <= 0) {
    const markCredit = (shortCall.markPrice - longCall.markPrice) + (shortPut.markPrice - longPut.markPrice);
    netCreditPts =
      Number.isFinite(markCredit) && markCredit > 0
        ? markCredit
        : Math.max(1, (shortCall.markPrice + shortPut.markPrice) * 0.45);
  }

  const callWingPts = Math.max(1, longCall.strikePrice - shortCall.strikePrice);
  const putWingPts = Math.max(1, shortPut.strikePrice - longPut.strikePrice);
  const maxWingPts = Math.max(callWingPts, putWingPts);
  const maxLossPts = Math.max(1, maxWingPts - netCreditPts);

  const mult = shortCall.contractValue > 0 ? shortCall.contractValue : contractMultiplier;
  const netCreditPerLotUsd = netCreditPts * mult;
  const maxDefinedLossPerLotUsd = Math.max(0.01, maxLossPts * mult);

  const walletEquityUsd = Math.max(0, Number(params.walletEquityUsd || 0));
  const maxRiskBudgetUsd = walletEquityUsd > 0 ? +(walletEquityUsd * 0.01).toFixed(2) : 0;

  let lots = 1;
  if (walletEquityUsd > 0 && maxRiskBudgetUsd > 0) {
    const maxSafeLots = Math.floor(maxRiskBudgetUsd / maxDefinedLossPerLotUsd);
    lots = Math.max(1, Math.min(50, maxSafeLots));
  }

  const netCreditUsd = +(netCreditPerLotUsd * lots).toFixed(2);
  const maxDefinedLossUsd = +(maxDefinedLossPerLotUsd * lots).toFixed(2);
  const exceedsOnePctRiskCap = walletEquityUsd > 0 && maxDefinedLossUsd > maxRiskBudgetUsd + 0.01;
  const maxRiskPctOfEquity = walletEquityUsd > 0 ? +((maxDefinedLossUsd / walletEquityUsd) * 100).toFixed(2) : 0;
  const requiredMarginUsd = +(maxDefinedLossUsd * 1.1).toFixed(2);

  const callSideMarginUsd = +(Math.max(0.25, (callWingPts - Math.max(0, scMid - lcMid)) * mult * lots)).toFixed(2);
  const putSideMarginUsd = +(Math.max(0.25, (putWingPts - Math.max(0, spMid - lpMid)) * mult * lots)).toFixed(2);

  const lowerBreakeven = +(shortPut.strikePrice - netCreditPts).toFixed(2);
  const upperBreakeven = +(shortCall.strikePrice + netCreditPts).toFixed(2);

  const expMs = parseDdMmYyToUtcMs(chosenExpiry);
  const expDateStr = formatExpiryDate(new Date(expMs));
  const dte = calculateDte(expMs, nowMs);
  const expiryDisplay = formatExpiryWithDte(expDateStr, dte);

  const scSpread = computeOptionBidAskSpreadPct(shortCall);
  const lcSpread = computeOptionBidAskSpreadPct(longCall);
  const spSpread = computeOptionBidAskSpreadPct(shortPut);
  const lpSpread = computeOptionBidAskSpreadPct(longPut);
  const maxLegSpreadPct = +Math.max(scSpread, lcSpread, spSpread, lpSpread).toFixed(2);

  const legs: SelectedIronCondorLeg[] = [
    {
      role: 'SHORT_CALL',
      label: `Short Call (${(shortCall.delta || 0.18).toFixed(2)}Δ)`,
      symbol: shortCall.symbol,
      productId: shortCall.productId,
      optionType: 'CALL',
      action: 'SELL',
      strike: shortCall.strikePrice,
      delta: Number.isFinite(shortCall.delta) ? +shortCall.delta.toFixed(3) : 0.18,
      markPrice: +shortCall.markPrice.toFixed(2),
      bestBid: +shortCall.bestBid.toFixed(2),
      bestAsk: +shortCall.bestAsk.toFixed(2),
      midPrice: scMid,
      bidAskSpreadPct: scSpread >= 999 ? 0 : +scSpread.toFixed(2),
      openInterest: Number(shortCall.openInterest || 0),
      netMarginRequiredUsd: callSideMarginUsd,
      limitPrice: scMid > 0 ? scMid : +scPrice.toFixed(2),
      contracts: lots,
    },
    {
      role: 'LONG_CALL_HEDGE',
      label: `Long Call Wing (+$${callWingPts.toLocaleString()})`,
      symbol: longCall.symbol,
      productId: longCall.productId,
      optionType: 'CALL',
      action: 'BUY',
      strike: longCall.strikePrice,
      delta: Number.isFinite(longCall.delta) ? +longCall.delta.toFixed(3) : 0.08,
      markPrice: +longCall.markPrice.toFixed(2),
      bestBid: +longCall.bestBid.toFixed(2),
      bestAsk: +longCall.bestAsk.toFixed(2),
      midPrice: lcMid,
      bidAskSpreadPct: lcSpread >= 999 ? 0 : +lcSpread.toFixed(2),
      openInterest: Number(longCall.openInterest || 0),
      netMarginRequiredUsd: +(lcMid * mult * lots).toFixed(2),
      limitPrice: lcMid > 0 ? lcMid : +lcPrice.toFixed(2),
      contracts: lots,
    },
    {
      role: 'SHORT_PUT',
      label: `Short Put (${(shortPut.delta || -0.18).toFixed(2)}Δ)`,
      symbol: shortPut.symbol,
      productId: shortPut.productId,
      optionType: 'PUT',
      action: 'SELL',
      strike: shortPut.strikePrice,
      delta: Number.isFinite(shortPut.delta) ? +shortPut.delta.toFixed(3) : -0.18,
      markPrice: +shortPut.markPrice.toFixed(2),
      bestBid: +shortPut.bestBid.toFixed(2),
      bestAsk: +shortPut.bestAsk.toFixed(2),
      midPrice: spMid,
      bidAskSpreadPct: spSpread >= 999 ? 0 : +spSpread.toFixed(2),
      openInterest: Number(shortPut.openInterest || 0),
      netMarginRequiredUsd: putSideMarginUsd,
      limitPrice: spMid > 0 ? spMid : +spPrice.toFixed(2),
      contracts: lots,
    },
    {
      role: 'LONG_PUT_HEDGE',
      label: `Long Put Wing (-$${putWingPts.toLocaleString()})`,
      symbol: longPut.symbol,
      productId: longPut.productId,
      optionType: 'PUT',
      action: 'BUY',
      strike: longPut.strikePrice,
      delta: Number.isFinite(longPut.delta) ? +longPut.delta.toFixed(3) : -0.08,
      markPrice: +longPut.markPrice.toFixed(2),
      bestBid: +longPut.bestBid.toFixed(2),
      bestAsk: +longPut.bestAsk.toFixed(2),
      midPrice: lpMid,
      bidAskSpreadPct: lpSpread >= 999 ? 0 : +lpSpread.toFixed(2),
      openInterest: Number(longPut.openInterest || 0),
      netMarginRequiredUsd: +(lpMid * mult * lots).toFixed(2),
      limitPrice: lpMid > 0 ? lpMid : +lpPrice.toFixed(2),
      contracts: lots,
    },
  ];

  return {
    underlying,
    expiryDdMmYy: chosenExpiry,
    expiryDisplay,
    spotPrice,
    contractMultiplier: mult,
    lots,
    walletEquityUsd,
    maxRiskBudgetUsd,
    netCreditPts: +netCreditPts.toFixed(2),
    netCreditUsd,
    maxDefinedLossUsd,
    maxDefinedLossPerLotUsd: +maxDefinedLossPerLotUsd.toFixed(2),
    maxRiskPctOfEquity,
    exceedsOnePctRiskCap,
    requiredMarginUsd,
    lowerBreakeven,
    upperBreakeven,
    shortCallStrike: shortCall.strikePrice,
    longCallStrike: longCall.strikePrice,
    shortPutStrike: shortPut.strikePrice,
    longPutStrike: longPut.strikePrice,
    shortCallDelta: Number.isFinite(shortCall.delta) ? +shortCall.delta.toFixed(3) : 0.18,
    shortPutDelta: Number.isFinite(shortPut.delta) ? +shortPut.delta.toFixed(3) : -0.18,
    maxLegSpreadPct: maxLegSpreadPct >= 999 ? 0 : maxLegSpreadPct,
    liquidityGuardPassed: usedStrictLiquidity && maxLegSpreadPct <= maxSpreadPct,
    legs,
    fetchedAt: nowMs,
  };
}

/**
 * Select a liquidity-filtered, defined-risk 2-leg Debit Spread (`Bull Call Spread` or `Bear Put Spread`)
 * from live Delta Exchange India option chain tickers:
 * - Strictly >= 2 DTE floor
 * - Liquidity filter: Bid-Ask Spread <= 1.5% + active orderbook liquidity
 * - Long Leg: 0.45Δ–0.55Δ (target 0.50Δ)
 * - Short Leg: 0.20Δ–0.30Δ (target 0.25Δ), strictly further OTM than Long Leg
 * - Sizes lots so netDebitUsd <= walletEquityUsd * 0.01 (<= 1% account risk)
 */
export function selectLiveDebitSpreadFromChain(params: {
  tickers: LiveOptionChainTicker[];
  underlying: OptionsUnderlyingAsset;
  strategyName: 'Bull Call Spread' | 'Bear Put Spread';
  preferredExpiryDdMmYy?: string;
  walletEquityUsd: number;
  fallbackSpotPrice?: number;
  maxBidAskSpreadPct?: number;
  nowMs?: number;
}): LiveDebitSpreadSetup | null {
  const nowMs = params.nowMs ?? Date.now();
  const underlying = params.underlying;
  const isBullCall = params.strategyName === 'Bull Call Spread';
  const targetContractType: 'call_options' | 'put_options' = isBullCall ? 'call_options' : 'put_options';
  const optionType: 'CALL' | 'PUT' = isBullCall ? 'CALL' : 'PUT';
  const contractMultiplier = underlying === 'ETH' ? 0.01 : 0.001;
  const maxSpreadPct =
    typeof params.maxBidAskSpreadPct === 'number' && params.maxBidAskSpreadPct > 0
      ? params.maxBidAskSpreadPct
      : OPTIONS_LAB_CPR_THRESHOLDS.maxBidAskSpreadPct;

  const validTickers = (params.tickers || []).filter((t) => {
    if (!t || t.underlying !== underlying) return false;
    if (t.contractType !== targetContractType) return false;
    if (!Number.isFinite(t.strikePrice) || t.strikePrice <= 0) return false;
    if (!t.expiryDdMmYy || !/^\d{6}$/.test(t.expiryDdMmYy)) return false;
    return true;
  });

  if (validTickers.length < 2) return null;

  let spotPrice = 0;
  for (const t of validTickers) {
    if (Number.isFinite(t.spotPrice) && t.spotPrice > 0) {
      spotPrice = t.spotPrice;
      break;
    }
  }
  if (spotPrice <= 0 && params.fallbackSpotPrice && params.fallbackSpotPrice > 0) {
    spotPrice = params.fallbackSpotPrice;
  }
  if (spotPrice <= 0) return null;

  const byExpiry = new Map<string, LiveOptionChainTicker[]>();
  for (const t of validTickers) {
    const arr = byExpiry.get(t.expiryDdMmYy) || [];
    arr.push(t);
    byExpiry.set(t.expiryDdMmYy, arr);
  }

  const resolvedTarget = resolveOptionsLabTargetExpiry(nowMs);
  const minAllowedUtcMs = resolvedTarget.isZeroDte
    ? nowMs + OPTIONS_ZERO_DTE_MIN_HOURS * 3_600_000
    : resolvedTarget.expiry.timestamp - 3_600_000;

  const candidateExpiries = Array.from(byExpiry.keys())
    .map((exp) => {
      const utcMs = parseDdMmYyToUtcMs(exp);
      const hoursLeft = (utcMs - nowMs) / 3_600_000;
      const dteDays = hoursLeft / 24;
      return { exp, utcMs, hoursLeft, dteDays };
    })
    .filter((item) => item.hoursLeft >= OPTIONS_ZERO_DTE_MIN_HOURS && item.utcMs >= minAllowedUtcMs)
    .sort((a, b) => a.utcMs - b.utcMs);

  const hasValidPair = (list: LiveOptionChainTicker[], strictLiquid: boolean) => {
    const pool = strictLiquid ? list.filter((t) => isOptionTickerLiquid(t, maxSpreadPct)) : list;
    const uniqueStrikes = new Set(pool.map((t) => t.strikePrice));
    return uniqueStrikes.size >= 2;
  };

  let chosenExpiry = '';
  let usedStrictLiquidity = true;

  const desiredExpiryCode = params.preferredExpiryDdMmYy || resolvedTarget.targetDdMmYy;
  if (desiredExpiryCode && byExpiry.has(desiredExpiryCode)) {
    const prefUtcMs = parseDdMmYyToUtcMs(desiredExpiryCode);
    const prefHoursLeft = (prefUtcMs - nowMs) / 3_600_000;
    const prefList = byExpiry.get(desiredExpiryCode)!;
    if (prefHoursLeft >= OPTIONS_ZERO_DTE_MIN_HOURS && prefUtcMs >= minAllowedUtcMs && hasValidPair(prefList, true)) {
      chosenExpiry = desiredExpiryCode;
    }
  }
  if (!chosenExpiry) {
    for (const item of candidateExpiries) {
      const list = byExpiry.get(item.exp)!;
      if (hasValidPair(list, true)) {
        chosenExpiry = item.exp;
        break;
      }
    }
  }
  if (!chosenExpiry) {
    const anyQuotesExist = validTickers.some((t) => Number(t.bestBid || 0) > 0 && Number(t.bestAsk || 0) > 0);
    if (anyQuotesExist) return null;
    usedStrictLiquidity = false;
    for (const item of candidateExpiries) {
      const list = byExpiry.get(item.exp)!;
      if (hasValidPair(list, false)) {
        chosenExpiry = item.exp;
        break;
      }
    }
  }
  if (!chosenExpiry) return null;

  const expiryList = usedStrictLiquidity
    ? byExpiry.get(chosenExpiry)!.filter((t) => isOptionTickerLiquid(t, maxSpreadPct))
    : byExpiry.get(chosenExpiry)!;

  const strikeMap = new Map<number, LiveOptionChainTicker>();
  for (const t of expiryList) {
    if (!strikeMap.has(t.strikePrice)) strikeMap.set(t.strikePrice, t);
  }
  // Calls sorted ascending by strike; Puts sorted descending by strike (ATM -> further OTM)
  const ordered = Array.from(strikeMap.values()).sort((a, b) =>
    isBullCall ? a.strikePrice - b.strikePrice : b.strikePrice - a.strikePrice
  );
  if (ordered.length < 2) return null;

  // Pick Long Leg closest to 0.50Δ within [0.45, 0.55] (ensuring at least 1 further-OTM strike for Short Leg)
  let longIdx = -1;
  let bestLongDiff = Number.POSITIVE_INFINITY;
  for (const requireStrictBand of [true, false]) {
    for (let i = 0; i < ordered.length - 1; i++) {
      const absD = Math.abs(Number(ordered[i].delta));
      if (!Number.isFinite(absD) || absD <= 0.05 || absD >= 0.9) continue;
      if (requireStrictBand && (absD < 0.45 || absD > 0.55)) continue;
      const diff = Math.abs(absD - 0.5);
      if (diff < bestLongDiff) {
        bestLongDiff = diff;
        longIdx = i;
      }
    }
    if (longIdx >= 0) break;
  }
  if (longIdx < 0) {
    // Fallback to strike closest to spot
    let bestStrikeDiff = Number.POSITIVE_INFINITY;
    for (let i = 0; i < ordered.length - 1; i++) {
      const diff = Math.abs(ordered[i].strikePrice - spotPrice);
      if (diff < bestStrikeDiff) {
        bestStrikeDiff = diff;
        longIdx = i;
      }
    }
  }
  if (longIdx < 0) longIdx = 0;

  // Pick Short Leg closest to 0.25Δ within [0.20, 0.30] strictly further OTM than Long Leg
  let shortIdx = -1;
  let bestShortDiff = Number.POSITIVE_INFINITY;
  for (const requireStrictBand of [true, false]) {
    for (let i = longIdx + 1; i < ordered.length; i++) {
      const absD = Math.abs(Number(ordered[i].delta));
      if (!Number.isFinite(absD) || absD <= 0.04 || absD >= 0.6) continue;
      if (requireStrictBand && (absD < 0.2 || absD > 0.3)) continue;
      const diff = Math.abs(absD - 0.25);
      if (diff < bestShortDiff) {
        bestShortDiff = diff;
        shortIdx = i;
      }
    }
    if (shortIdx >= 0) break;
  }
  if (shortIdx < 0) {
    shortIdx = Math.min(ordered.length - 1, longIdx + 2);
  }

  const longLeg = ordered[longIdx];
  const shortLeg = ordered[shortIdx];
  if (!longLeg || !shortLeg || longLeg.symbol === shortLeg.symbol) return null;

  const longMid = computeOptionMidPrice(longLeg);
  const shortMid = computeOptionMidPrice(shortLeg);
  const spreadWidthPts = Math.abs(shortLeg.strikePrice - longLeg.strikePrice);
  const netDebitPts = Math.max(1, +(longMid - shortMid).toFixed(2));
  const maxProfitPts = Math.max(1, +(spreadWidthPts - netDebitPts).toFixed(2));

  const mult = longLeg.contractValue > 0 ? longLeg.contractValue : contractMultiplier;
  const netDebitPerLotUsd = Math.max(0.01, netDebitPts * mult);
  const maxProfitPerLotUsd = Math.max(0.01, maxProfitPts * mult);

  const walletEquityUsd = Math.max(0, Number(params.walletEquityUsd || 0));
  const maxRiskBudgetUsd = walletEquityUsd > 0 ? +(walletEquityUsd * 0.01).toFixed(2) : 0;

  let lots = 1;
  if (walletEquityUsd > 0 && maxRiskBudgetUsd > 0) {
    const maxSafeLots = Math.floor(maxRiskBudgetUsd / netDebitPerLotUsd);
    lots = Math.max(1, Math.min(50, maxSafeLots));
  }

  const netDebitUsd = +(netDebitPerLotUsd * lots).toFixed(2);
  const maxProfitUsd = +(maxProfitPerLotUsd * lots).toFixed(2);
  const maxDefinedLossUsd = netDebitUsd;
  const exceedsOnePctRiskCap = walletEquityUsd > 0 && maxDefinedLossUsd > maxRiskBudgetUsd + 0.01;
  const maxRiskPctOfEquity = walletEquityUsd > 0 ? +((maxDefinedLossUsd / walletEquityUsd) * 100).toFixed(2) : 0;
  const requiredMarginUsd = +(netDebitUsd * 1.05).toFixed(2);
  const breakevenPrice = isBullCall
    ? +(longLeg.strikePrice + netDebitPts).toFixed(2)
    : +(longLeg.strikePrice - netDebitPts).toFixed(2);

  const expMs = parseDdMmYyToUtcMs(chosenExpiry);
  const expDateStr = formatExpiryDate(new Date(expMs));
  const dte = calculateDte(expMs, nowMs);
  const expiryDisplay = formatExpiryWithDte(expDateStr, dte);

  const longSpread = computeOptionBidAskSpreadPct(longLeg);
  const shortSpread = computeOptionBidAskSpreadPct(shortLeg);
  const maxLegSpreadPct = +Math.max(longSpread, shortSpread).toFixed(2);

  const legs: SelectedDebitSpreadLeg[] = [
    {
      role: 'LONG_PRIMARY',
      label: `Long ${optionType === 'CALL' ? 'Call' : 'Put'} (${(longLeg.delta || (isBullCall ? 0.5 : -0.5)).toFixed(2)}Δ)`,
      symbol: longLeg.symbol,
      productId: longLeg.productId,
      optionType,
      action: 'BUY',
      strike: longLeg.strikePrice,
      delta: Number.isFinite(longLeg.delta) ? +longLeg.delta.toFixed(3) : isBullCall ? 0.5 : -0.5,
      markPrice: +longLeg.markPrice.toFixed(2),
      bestBid: +longLeg.bestBid.toFixed(2),
      bestAsk: +longLeg.bestAsk.toFixed(2),
      midPrice: longMid,
      bidAskSpreadPct: longSpread >= 999 ? 0 : +longSpread.toFixed(2),
      openInterest: Number(longLeg.openInterest || 0),
      netMarginRequiredUsd: +(longMid * mult * lots).toFixed(2),
      limitPrice: longMid > 0 ? longMid : +longLeg.bestAsk.toFixed(2),
      contracts: lots,
    },
    {
      role: 'SHORT_CAP',
      label: `Short ${optionType === 'CALL' ? 'Call' : 'Put'} (${(shortLeg.delta || (isBullCall ? 0.25 : -0.25)).toFixed(2)}Δ)`,
      symbol: shortLeg.symbol,
      productId: shortLeg.productId,
      optionType,
      action: 'SELL',
      strike: shortLeg.strikePrice,
      delta: Number.isFinite(shortLeg.delta) ? +shortLeg.delta.toFixed(3) : isBullCall ? 0.25 : -0.25,
      markPrice: +shortLeg.markPrice.toFixed(2),
      bestBid: +shortLeg.bestBid.toFixed(2),
      bestAsk: +shortLeg.bestAsk.toFixed(2),
      midPrice: shortMid,
      bidAskSpreadPct: shortSpread >= 999 ? 0 : +shortSpread.toFixed(2),
      openInterest: Number(shortLeg.openInterest || 0),
      netMarginRequiredUsd: +(Math.max(0, netDebitUsd - longMid * mult * lots)).toFixed(2),
      limitPrice: shortMid > 0 ? shortMid : +shortLeg.bestBid.toFixed(2),
      contracts: lots,
    },
  ];

  return {
    strategyName: params.strategyName,
    underlying,
    expiryDdMmYy: chosenExpiry,
    expiryDisplay,
    spotPrice,
    contractMultiplier: mult,
    lots,
    walletEquityUsd,
    maxRiskBudgetUsd,
    netDebitPts,
    netDebitUsd,
    maxProfitUsd,
    maxDefinedLossUsd,
    maxRiskPctOfEquity,
    exceedsOnePctRiskCap,
    requiredMarginUsd,
    breakevenPrice,
    longStrike: longLeg.strikePrice,
    shortStrike: shortLeg.strikePrice,
    longDelta: Number.isFinite(longLeg.delta) ? +longLeg.delta.toFixed(3) : isBullCall ? 0.5 : -0.5,
    shortDelta: Number.isFinite(shortLeg.delta) ? +shortLeg.delta.toFixed(3) : isBullCall ? 0.25 : -0.25,
    maxLegSpreadPct: maxLegSpreadPct >= 999 ? 0 : maxLegSpreadPct,
    liquidityGuardPassed: usedStrictLiquidity && maxLegSpreadPct <= maxSpreadPct,
    legs,
    fetchedAt: nowMs,
  };
}

export interface LiveSingleLegOptionSetup {
  strategyName: 'Long Call' | 'Long Put';
  underlying: 'BTC' | 'ETH';
  expiryDdMmYy: string;
  expiryDisplay: string;
  spotPrice: number;
  contractMultiplier: number;
  lots: number;
  walletEquityUsd: number;
  riskPercent: number;
  maxRiskBudgetUsd: number;
  entryPremium: number;
  maxDefinedLossUsd: number;
  oneLotMaxLossUsd: number;
  actualRiskPctOfBalance: number;
  exceedsTwoPctForOneLot: boolean;
  exceedsSelectedCapForOneLot: boolean;
  canExecute: boolean;
  blockReason: string | null;
  breakevenPrice: number;
  strike: number;
  delta: number;
  maxLegSpreadPct: number;
  liquidityGuardPassed: boolean;
  suggestedStopLossPct: number;
  suggestedStopPremium: number;
  suggestedTwoRTargetPremium: number;
  suggestedTwoRTargetProfitUsd: number;
  fullDefinedTwoRTargetPremium: number;
  fullDefinedTwoRProfitUsd: number;
  recommendedPremiumRoiTargetPct: number;
  leg: {
    role: 'LONG_PRIMARY';
    label: string;
    symbol: string;
    productId?: number;
    optionType: 'CALL' | 'PUT';
    action: 'BUY';
    strike: number;
    delta: number;
    markPrice: number;
    bestBid: number;
    bestAsk: number;
    midPrice: number;
    bidAskSpreadPct: number;
    openInterest: number;
    netMarginRequiredUsd: number;
    limitPrice: number;
    contracts: number;
    contractValue: number;
  };
  fetchedAt: number;
}

/**
 * Selects a liquid single-leg Long Call or Long Put from live Delta Exchange India option chain
 * using exact contractMultiplier from the feed and automatic 1%-2% risk-based integer lot sizing.
 */
export function selectLiveSingleLegOptionFromChain(params: {
  tickers: LiveOptionChainTicker[];
  underlying: OptionsUnderlyingAsset;
  strategyName: 'Long Call' | 'Long Put';
  preferredExpiryDdMmYy?: string;
  accountBalanceUsd?: number;
  riskPercent?: number;
  fallbackSpotPrice?: number;
  maxBidAskSpreadPct?: number;
  nowMs?: number;
}): LiveSingleLegOptionSetup | null {
  const underlying = params.underlying === 'ETH' ? 'ETH' : 'BTC';
  const isLongCall = params.strategyName === 'Long Call';
  const targetContractType: 'call_options' | 'put_options' = isLongCall ? 'call_options' : 'put_options';
  const optionType: 'CALL' | 'PUT' = isLongCall ? 'CALL' : 'PUT';
  const nowMs = params.nowMs ?? Date.now();
  const maxSpreadPct = params.maxBidAskSpreadPct ?? OPTIONS_LAB_CPR_THRESHOLDS.maxBidAskSpreadPct;

  const defaultMult = underlying === 'ETH' ? 0.01 : 0.001;
  const validTickers = (params.tickers || []).filter((t) => {
    if (!t || t.underlying !== underlying) return false;
    if (t.contractType !== targetContractType) return false;
    if (!Number.isFinite(t.strikePrice) || t.strikePrice <= 0) return false;
    if (!t.expiryDdMmYy || !/^\d{6}$/.test(t.expiryDdMmYy)) return false;
    const expMs = parseDdMmYyToUtcMs(t.expiryDdMmYy);
    const hoursLeft = (expMs - nowMs) / 3_600_000;
    return hoursLeft >= OPTIONS_ZERO_DTE_MIN_HOURS && Number(t.markPrice || 0) > 0;
  });
  if (validTickers.length === 0) return null;

  const spotFromFeed = validTickers.find((t) => Number(t.spotPrice || 0) > 0)?.spotPrice || 0;
  const spotPrice = spotFromFeed > 0 ? spotFromFeed : Number(params.fallbackSpotPrice || 0);
  if (spotPrice <= 0) return null;

  const byExpiry = new Map<string, LiveOptionChainTicker[]>();
  for (const t of validTickers) {
    const list = byExpiry.get(t.expiryDdMmYy) || [];
    list.push(t);
    byExpiry.set(t.expiryDdMmYy, list);
  }

  const resolvedTarget = resolveOptionsLabTargetExpiry(nowMs);
  const minAllowedUtcMs = resolvedTarget.isZeroDte
    ? nowMs + OPTIONS_ZERO_DTE_MIN_HOURS * 3_600_000
    : resolvedTarget.expiry.timestamp - 3_600_000;

  const candidateExpiries = Array.from(byExpiry.keys())
    .map((exp) => {
      const utcMs = parseDdMmYyToUtcMs(exp);
      return { exp, utcMs, hoursLeft: (utcMs - nowMs) / 3_600_000 };
    })
    .filter((item) => item.hoursLeft >= OPTIONS_ZERO_DTE_MIN_HOURS && item.utcMs >= minAllowedUtcMs)
    .sort((a, b) => a.utcMs - b.utcMs);

  let chosenExpiry = '';
  let usedStrictLiquidity = true;
  const desiredExpiryCode = params.preferredExpiryDdMmYy || resolvedTarget.targetDdMmYy;
  if (desiredExpiryCode && byExpiry.has(desiredExpiryCode)) {
    const prefUtcMs = parseDdMmYyToUtcMs(desiredExpiryCode);
    const prefHoursLeft = (prefUtcMs - nowMs) / 3_600_000;
    const prefList = byExpiry.get(desiredExpiryCode)!.filter((t) => isOptionTickerLiquid(t, maxSpreadPct));
    if (prefHoursLeft >= OPTIONS_ZERO_DTE_MIN_HOURS && prefUtcMs >= minAllowedUtcMs && prefList.length > 0) {
      chosenExpiry = desiredExpiryCode;
    }
  }
  if (!chosenExpiry) {
    for (const item of candidateExpiries) {
      const list = byExpiry.get(item.exp)!.filter((t) => isOptionTickerLiquid(t, maxSpreadPct));
      if (list.length > 0) {
        chosenExpiry = item.exp;
        break;
      }
    }
  }
  if (!chosenExpiry) {
    const anyQuotesExist = validTickers.some((t) => Number(t.bestBid || 0) > 0 && Number(t.bestAsk || 0) > 0);
    if (anyQuotesExist) return null;
    usedStrictLiquidity = false;
    for (const item of candidateExpiries) {
      if ((byExpiry.get(item.exp) || []).length > 0) {
        chosenExpiry = item.exp;
        break;
      }
    }
  }
  if (!chosenExpiry) return null;

  const pool = usedStrictLiquidity
    ? byExpiry.get(chosenExpiry)!.filter((t) => isOptionTickerLiquid(t, maxSpreadPct))
    : byExpiry.get(chosenExpiry)!;
  if (pool.length === 0) return null;

  // Prefer delta near ~0.50 (0.42–0.58 band first), else strike closest to spotPrice
  let selected: LiveOptionChainTicker | null = null;
  let bestDeltaDiff = Number.POSITIVE_INFINITY;
  for (const strictBand of [true, false]) {
    for (const t of pool) {
      const absD = Math.abs(Number(t.delta));
      if (!Number.isFinite(absD) || absD <= 0.1 || absD >= 0.85) continue;
      if (strictBand && (absD < 0.42 || absD > 0.58)) continue;
      const diff = Math.abs(absD - 0.5);
      if (diff < bestDeltaDiff) {
        bestDeltaDiff = diff;
        selected = t;
      }
    }
    if (selected) break;
  }
  if (!selected) {
    selected = [...pool].sort(
      (a, b) => Math.abs(a.strikePrice - spotPrice) - Math.abs(b.strikePrice - spotPrice)
    )[0];
  }
  if (!selected) return null;

  const midPrice = computeOptionMidPrice(selected);
  const entryPremium = midPrice > 0 ? midPrice : +selected.markPrice.toFixed(2);
  const mult = selected.contractValue > 0 ? selected.contractValue : defaultMult;
  const walletEquityUsd = Math.max(0, Number(params.accountBalanceUsd || 0));

  const riskPercent = Math.min(2, Math.max(1, Number(params.riskPercent ?? 1) || 1));
  const maxRiskBudgetUsd = +(walletEquityUsd * (riskPercent / 100)).toFixed(2);
  const twoPctCapUsd = walletEquityUsd * 0.02;
  const riskPerContractUsd = +(entryPremium * mult).toFixed(6);
  const rawLots =
    walletEquityUsd > 0 && riskPerContractUsd > 0
      ? Math.floor((walletEquityUsd * (riskPercent / 100)) / riskPerContractUsd)
      : 0;
  const oneLotMaxLossUsd = +riskPerContractUsd.toFixed(2);
  const exceedsTwoPctForOneLot =
    walletEquityUsd <= 0 || riskPerContractUsd <= 0 || riskPerContractUsd > twoPctCapUsd + 1e-6;
  const exceedsSelectedCapForOneLot =
    walletEquityUsd <= 0 || riskPerContractUsd <= 0 || rawLots < 1;

  let blockReason: string | null = null;
  if (walletEquityUsd <= 0) {
    blockReason = 'Insufficient active account balance for single-leg lot sizing.';
  } else if (riskPerContractUsd <= 0) {
    blockReason = 'Valid option entry premium and contract multiplier are required.';
  } else if (exceedsTwoPctForOneLot) {
    blockReason = 'Risk exceeds 2% cap for 1 lot';
  } else if (rawLots < 1) {
    blockReason = `Risk exceeds ${riskPercent.toFixed(1)}% cap for 1 lot ($${riskPerContractUsd.toFixed(2)} > $${maxRiskBudgetUsd.toFixed(2)}). Increase risk cap up to 2% or select a lower-premium strike.`;
  }

  const canExecute = !exceedsTwoPctForOneLot && !exceedsSelectedCapForOneLot && rawLots >= 1;
  const maxDefinedLossUsd = +(rawLots * riskPerContractUsd).toFixed(2);
  const rrRiskBaseUsd = +(Math.max(1, rawLots) * riskPerContractUsd).toFixed(2);
  const actualRiskPctOfBalance =
    walletEquityUsd > 0 ? +((maxDefinedLossUsd / walletEquityUsd) * 100).toFixed(2) : 0;

  const suggestedStopLossPct = 50;
  const suggestedStopPremium = +(entryPremium * 0.5).toFixed(2);
  const suggestedTwoRTargetPremium = +(entryPremium * 2).toFixed(2);
  const suggestedTwoRTargetProfitUsd = +rrRiskBaseUsd.toFixed(2);
  const fullDefinedTwoRTargetPremium = +(entryPremium * 3).toFixed(2);
  const fullDefinedTwoRProfitUsd = +(rrRiskBaseUsd * 2).toFixed(2);

  const legSpread = computeOptionBidAskSpreadPct(selected);
  const normalizedSpread = legSpread >= 999 ? 0 : +legSpread.toFixed(2);
  const breakevenPrice = isLongCall
    ? +(selected.strikePrice + entryPremium).toFixed(2)
    : +(selected.strikePrice - entryPremium).toFixed(2);

  const expMs = parseDdMmYyToUtcMs(chosenExpiry);
  const expDateStr = formatExpiryDate(new Date(expMs));
  const dte = calculateDte(expMs, nowMs);
  const expiryDisplay = formatExpiryWithDte(expDateStr, dte);

  return {
    strategyName: params.strategyName,
    underlying,
    expiryDdMmYy: chosenExpiry,
    expiryDisplay,
    spotPrice,
    contractMultiplier: mult,
    lots: rawLots,
    walletEquityUsd: +walletEquityUsd.toFixed(2),
    riskPercent: +riskPercent.toFixed(2),
    maxRiskBudgetUsd,
    entryPremium: +entryPremium.toFixed(2),
    maxDefinedLossUsd,
    oneLotMaxLossUsd,
    actualRiskPctOfBalance,
    exceedsTwoPctForOneLot,
    exceedsSelectedCapForOneLot,
    canExecute,
    blockReason,
    breakevenPrice,
    strike: selected.strikePrice,
    delta: Number.isFinite(selected.delta) ? +selected.delta.toFixed(3) : isLongCall ? 0.5 : -0.5,
    maxLegSpreadPct: normalizedSpread,
    liquidityGuardPassed: usedStrictLiquidity && normalizedSpread <= maxSpreadPct,
    suggestedStopLossPct,
    suggestedStopPremium,
    suggestedTwoRTargetPremium,
    suggestedTwoRTargetProfitUsd,
    fullDefinedTwoRTargetPremium,
    fullDefinedTwoRProfitUsd,
    recommendedPremiumRoiTargetPct: 200,
    leg: {
      role: 'LONG_PRIMARY',
      label: `Long ${optionType === 'CALL' ? 'Call' : 'Put'} (${(selected.delta || (isLongCall ? 0.5 : -0.5)).toFixed(2)}Δ)`,
      symbol: selected.symbol,
      productId: selected.productId,
      optionType,
      action: 'BUY',
      strike: selected.strikePrice,
      delta: Number.isFinite(selected.delta) ? +selected.delta.toFixed(3) : isLongCall ? 0.5 : -0.5,
      markPrice: +selected.markPrice.toFixed(2),
      bestBid: +selected.bestBid.toFixed(2),
      bestAsk: +selected.bestAsk.toFixed(2),
      midPrice: +midPrice.toFixed(2),
      bidAskSpreadPct: normalizedSpread,
      openInterest: Number(selected.openInterest || 0),
      netMarginRequiredUsd: maxDefinedLossUsd > 0 ? maxDefinedLossUsd : oneLotMaxLossUsd,
      limitPrice: midPrice > 0 ? +midPrice.toFixed(2) : +selected.bestAsk.toFixed(2),
      contracts: rawLots,
      contractValue: mult,
    },
    fetchedAt: nowMs,
  };
}

/**
 * Computes real-time Net Spread Mid-Price MTM PnL and ROI % across open option legs.
 * Uses live `(bestBid + bestAsk) / 2` when both quotes exist, falling back to live markPrice.
 * - Credit spreads: ROI = netMidPnlUsd / max(netEntryCreditUsd, 1) * 100
 * - Debit spreads: ROI = netMidPnlUsd / max(netEntryDebitUsd, 1) * 100
 */
export function computeOptionsBasketMidMtm(legs: Array<{
  action: 'BUY' | 'SELL';
  contracts: number;
  contractValue?: number;
  symbol?: string;
  entryPrice: number;
  bestBid?: number;
  bestAsk?: number;
  markPrice?: number;
}>): {
  netMidPnlUsd: number;
  netEntryCashflowUsd: number;
  baseCapitalUsd: number;
  midPriceRoiPct: number;
  isCreditBasket: boolean;
} {
  let netMidPnlUsd = 0;
  let netEntryCashflowUsd = 0;
  let grossEntryExposureUsd = 0;

  for (const leg of legs) {
    const qty = Math.abs(Number(leg.contracts || 0));
    if (qty <= 0) continue;
    const mult =
      Number(leg.contractValue || 0) > 0
        ? Number(leg.contractValue)
        : /ETH/i.test(String(leg.symbol || ''))
        ? 0.01
        : 0.001;
    const entry = Math.max(0, Number(leg.entryPrice || 0));
    const bid = Number(leg.bestBid || 0);
    const ask = Number(leg.bestAsk || 0);
    const currentMid =
      bid > 0 && ask >= bid
        ? (bid + ask) / 2
        : Number(leg.markPrice || 0) > 0
        ? Number(leg.markPrice)
        : entry;

    const direction = leg.action === 'BUY' ? 1 : -1;
    netMidPnlUsd += (currentMid - entry) * direction * qty * mult;
    // Positive = credit collected (SELL > BUY), Negative = debit paid (BUY > SELL)
    netEntryCashflowUsd += (leg.action === 'SELL' ? entry : -entry) * qty * mult;
    grossEntryExposureUsd += entry * qty * mult;
  }

  const isCreditBasket = netEntryCashflowUsd > 0;
  const baseCapitalUsd = Math.max(
    0.5,
    Math.abs(netEntryCashflowUsd) > 0.05 ? Math.abs(netEntryCashflowUsd) : grossEntryExposureUsd * 0.5
  );
  const midPriceRoiPct = +((netMidPnlUsd / baseCapitalUsd) * 100).toFixed(2);

  return {
    netMidPnlUsd: +netMidPnlUsd.toFixed(2),
    netEntryCashflowUsd: +netEntryCashflowUsd.toFixed(2),
    baseCapitalUsd: +baseCapitalUsd.toFixed(2),
    midPriceRoiPct,
    isCreditBasket,
  };
}

export interface StrictContractCheckLegInput {
  symbol?: string;
  productId?: number;
  type: 'CALL' | 'PUT';
  action: 'BUY' | 'SELL';
  strike: number;
  expiryDdMmYy?: string;
  contracts: number;
}

export interface StrictChainTickerInput {
  symbol: string;
  productId?: number;
  strikePrice: number;
  optionType: 'CALL' | 'PUT';
  expiryDdMmYy: string;
  contractValue?: number;
  bestBid: number;
  bestAsk: number;
  markPrice: number;
  bidSize?: number;
  askSize?: number;
  openInterest?: number;
  volume24h?: number;
  quoteTimestampMs?: number;
}

export interface StrictOptionsContractVerificationResult {
  valid: boolean;
  resolvedTargetExpiry: ResolvedOptionsLabExpiry;
  matchedContracts: Array<{
    requested: StrictContractCheckLegInput;
    matched: StrictChainTickerInput;
    spreadPct: number;
    hoursToExpiry: number;
  }>;
  rejectionReasons: string[];
  warnings: string[];
}

/**
 * Module 3 — Strict Expiry, Rollover & Contract Verification Safeguard:
 * - Preserves <12h -> 2-DTE / >=12h -> 0-DTE rule using authoritative server time.
 * - Rejects missing expiry contracts and missing/mismatched strikes explicitly (NO silent expiry or strike substitution).
 * - Checks quote freshness, bid/ask liquidity, OI, and volume.
 */
export function verifyOptionsContractsStrict(params: {
  requestedLegs: StrictContractCheckLegInput[];
  liveChain: StrictChainTickerInput[];
  nowMs?: number;
  maxSpreadPct?: number;
  maxQuoteStalenessMs?: number;
  strikeTolerance?: number; // exact match by default (0) unless tiny float rounding
}): StrictOptionsContractVerificationResult {
  const nowMs = params.nowMs ?? Date.now();
  const maxSpreadPct = params.maxSpreadPct ?? 12.0;
  const maxStaleMs = params.maxQuoteStalenessMs ?? 45_000;
  const strikeTol = params.strikeTolerance ?? 0.01;

  const resolvedTargetExpiry = resolveOptionsLabTargetExpiry(nowMs);
  const expectedDdMmYy = resolvedTargetExpiry.targetDdMmYy;

  const rejectionReasons: string[] = [];
  const warnings: string[] = [];
  const matchedContracts: StrictOptionsContractVerificationResult['matchedContracts'] = [];

  if (!Array.isArray(params.requestedLegs) || params.requestedLegs.length === 0) {
    return {
      valid: false,
      resolvedTargetExpiry,
      matchedContracts: [],
      rejectionReasons: ['No strategy legs supplied for contract verification.'],
      warnings,
    };
  }

  if (!Array.isArray(params.liveChain) || params.liveChain.length === 0) {
    return {
      valid: false,
      resolvedTargetExpiry,
      matchedContracts: [],
      rejectionReasons: ['Exchange options chain is empty or unavailable — rejecting execution.'],
      warnings,
    };
  }

  for (const req of params.requestedLegs) {
    const reqExpiry = (req.expiryDdMmYy || expectedDdMmYy).trim();

    // Enforce >=12h rule: any leg expiry must have >= 12h remaining
    const expMs = parseOptionSymbolExpiryUtcMs(req.symbol, reqExpiry);
    if (!expMs || !Number.isFinite(expMs)) {
      rejectionReasons.push(`Invalid or unparseable expiry (${reqExpiry}) for ${req.type} ${req.strike}.`);
      continue;
    }
    const hoursToExpiry = (expMs - nowMs) / 3_600_000;
    if (hoursToExpiry < OPTIONS_ZERO_DTE_MIN_HOURS) {
      rejectionReasons.push(
        `Expiry ${reqExpiry} has only ${hoursToExpiry.toFixed(1)}h remaining (< 12h threshold) — must use 2-DTE contract.`
      );
      continue;
    }

    // Strict expiry match (NO silent substitution to another expiry!)
    const sameExpiryPool = params.liveChain.filter(
      (c) => c.expiryDdMmYy === reqExpiry && c.optionType === req.type
    );
    if (sameExpiryPool.length === 0) {
      rejectionReasons.push(
        `Requested ${req.type} contracts for expiry ${reqExpiry} are unavailable on exchange — silent expiry substitution prohibited.`
      );
      continue;
    }

    // Strict symbol or exact strike match (NO silent substitution to a distant strike!)
    const exactMatch = sameExpiryPool.find((c) => {
      if (req.symbol && c.symbol.toUpperCase() === req.symbol.toUpperCase()) return true;
      return Math.abs(Number(c.strikePrice) - Number(req.strike)) <= strikeTol;
    });

    if (!exactMatch) {
      rejectionReasons.push(
        `Requested strike ${req.strike} ${req.type} (${reqExpiry}) is unavailable on exchange — silent strike substitution prohibited.`
      );
      continue;
    }

    if (!Number.isFinite(Number(exactMatch.contractValue)) || Number(exactMatch.contractValue) <= 0) {
      rejectionReasons.push(
        `Missing verified contractValue specification on ${exactMatch.symbol}.`
      );
      continue;
    }

    if (
      Number.isFinite(Number(exactMatch.quoteTimestampMs)) &&
      Number(exactMatch.quoteTimestampMs) > 0 &&
      nowMs - Number(exactMatch.quoteTimestampMs) > maxStaleMs
    ) {
      const ageSec = Math.round((nowMs - Number(exactMatch.quoteTimestampMs)) / 1000);
      rejectionReasons.push(
        `Stale contract quote on ${exactMatch.symbol} (${ageSec}s old > ${Math.round(maxStaleMs / 1000)}s limit).`
      );
      continue;
    }

    const bid = Number(exactMatch.bestBid) || 0;
    const ask = Number(exactMatch.bestAsk) || 0;
    const mid = bid > 0 && ask >= bid ? (bid + ask) / 2 : Number(exactMatch.markPrice) || 0;
    if (bid <= 0 || ask <= 0 || ask < bid || mid <= 0) {
      rejectionReasons.push(
        `Illiquid two-sided quote on ${exactMatch.symbol} (bid=${bid}, ask=${ask}).`
      );
      continue;
    }

    const spreadPct = +(((ask - bid) / mid) * 100).toFixed(2);
    if (spreadPct > maxSpreadPct) {
      rejectionReasons.push(
        `Bid/ask spread ${spreadPct}% on ${exactMatch.symbol} exceeds ${maxSpreadPct}% ceiling.`
      );
      continue;
    }

    if (
      (exactMatch.openInterest !== undefined && exactMatch.openInterest <= 0) &&
      (exactMatch.volume24h !== undefined && exactMatch.volume24h <= 0)
    ) {
      warnings.push(`Zero OI and 24h volume reported on ${exactMatch.symbol}.`);
    }

    matchedContracts.push({
      requested: req,
      matched: exactMatch,
      spreadPct,
      hoursToExpiry: +hoursToExpiry.toFixed(2),
    });
  }

  return {
    valid: rejectionReasons.length === 0 && matchedContracts.length === params.requestedLegs.length,
    resolvedTargetExpiry,
    matchedContracts,
    rejectionReasons,
    warnings,
  };
}





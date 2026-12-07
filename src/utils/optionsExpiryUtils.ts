/**
 * Options Expiry and DTE Utility
 * Dynamically computes real-time upcoming crypto options expiry cycles
 * conforming strictly to Delta Exchange India standards (12:00 UTC / 17:30 IST).
 */

const MONTH_NAMES = [
  'JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN',
  'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'
];

export const DELTA_INDIA_EXPIRY_UTC_HOUR = 12; // 12:00 UTC = 17:30 IST (5:30 PM IST)

export interface OptionsExpiryInfo {
  timestamp: number;
  dateStr: string;   // e.g. "17-NOV-2026"
  dte: number;       // e.g. 0 or 5
  display: string;   // e.g. "17-NOV-2026 (0d)"
  type: 'CURRENT_WEEK' | 'NEXT_WEEK' | 'MONTHLY' | 'CUSTOM';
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
  sourcePair: string;
  adx14: number;
  underlying: OptionsUnderlyingAsset;
  underlyingPair: 'BTCUSDT' | 'ETHUSDT';
  strategyName: RangeThetaStrategyChoice;
  dteLabel: '0DTE' | '1DTE';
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
 * Auto-select Iron Condor vs. Short Straddle when Auto-Regime detects ADX(14) < 20 chop:
 * - Short Straddle: ADX < 16 AND walletEquity >= $250 AND price within 0.25% of VWAP / Central Pivot
 * - Iron Condor: Default when 16 <= ADX < 20 OR walletEquity < $250 (1-strike OTM shorts outside H3/L3 + 2-strike protective wings)
 */
export function computeRangeThetaOptionsRecommendation(params: {
  activePair: string;
  adx14: number;
  walletEquityUsd: number;
  spotPrice: number;
  vwap?: number;
  centralPivot?: number;
  camarillaH3?: number;
  camarillaL3?: number;
  refTime?: number;
}): RangeThetaOptionsRecommendation | null {
  const adx = Number(params.adx14);
  if (!Number.isFinite(adx) || adx <= 0 || adx >= 20) {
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

  const chooseStraddle = adx < 16 && walletEquityUsd >= 250 && isNearPivotOrVwap;
  const strategyName: RangeThetaStrategyChoice = chooseStraddle ? 'Short Straddle' : 'Iron Condor';

  const expiryCut = getSafeOptionsExpiryForIstCutoff(params.refTime ?? Date.now());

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

  const bannerText = `RANGE REGIME (ADX ${adx.toFixed(1)} < 20): Perpetual breakout paused -> Recommended: ${underlying} ${expiryCut.dteLabel} ${strategyName}`;
  const rationale = chooseStraddle
    ? `ADX ${adx.toFixed(1)} < 16, Equity $${walletEquityUsd.toFixed(0)} >= $250 & Spot within ${distToPivotPct.toFixed(2)}% of VWAP/Pivot -> ATM Short Straddle ($${atmStrike}) with 0.50 Δ auto-roll armed.`
    : `Low-ADX chop (${adx.toFixed(1)} < 20) -> Defined-risk Iron Condor selling ${shortPutStrike}P/${shortCallStrike}C outside L3/H3 with ${longPutStrike}P/${longCallStrike}C wings (${expiryCut.dteLabel} IST safety).`;

  return {
    marketRegime: 'RANGE_THETA',
    sourcePair: String(params.activePair || 'BTCUSD').toUpperCase(),
    adx14: +adx.toFixed(1),
    underlying,
    underlyingPair,
    strategyName,
    dteLabel: expiryCut.dteLabel,
    expiryInfo: expiryCut.expiryInfo,
    expiryDdMmYy: expiryCut.ddMmYy,
    isAfter3PmIst: expiryCut.isAfter3PmIst,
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


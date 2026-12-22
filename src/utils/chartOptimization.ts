/**
 * High-performance chart math, nice axis tick generation, and timeframe formatting utilities.
 */

export const DEFAULT_CHART_ZOOM = 80;
/**
 * Default TradingView-style right-edge breathing buffer (6 bar slots of future space)
 * so the live rightmost candle never collides with right-aligned level pills or Y-axis badges.
 */
export const DEFAULT_PAN_OFFSET = -6;

export interface NicePriceTicksResult {
  majorTicks: number[];
  minorTicks: number[];
  step: number;
}

/**
 * Generates institutional "nice" round price intervals (1, 2, 2.5, 5 × 10^n)
 * within [minPrice, maxPrice], avoiding arbitrary fractional gridlines.
 */
export function computeNicePriceTicks(
  minPrice: number,
  maxPrice: number,
  targetCount: number = 6
): NicePriceTicksResult {
  if (
    !Number.isFinite(minPrice) ||
    !Number.isFinite(maxPrice) ||
    maxPrice <= minPrice
  ) {
    return { majorTicks: [], minorTicks: [], step: 1 };
  }

  const span = maxPrice - minPrice;
  const safeTarget = Math.max(3, Math.min(10, targetCount));
  const roughStep = span / safeTarget;
  const magnitude = Math.pow(10, Math.floor(Math.log10(roughStep)));
  const normalized = roughStep / magnitude;

  let niceNormalized: number;
  if (normalized <= 1.2) niceNormalized = 1;
  else if (normalized <= 2.2) niceNormalized = 2;
  else if (normalized <= 3.2) niceNormalized = 2.5;
  else if (normalized <= 6.5) niceNormalized = 5;
  else niceNormalized = 10;

  const step = niceNormalized * magnitude;
  if (!(step > 0) || !Number.isFinite(step)) {
    return { majorTicks: [], minorTicks: [], step: 1 };
  }

  // Leave a small 3% top/bottom inset so tick labels don't clip the SVG edges
  const inset = span * 0.03;
  const lowerBound = minPrice + inset;
  const upperBound = maxPrice - inset;

  const firstTick = Math.ceil(lowerBound / step) * step;
  const majorTicks: number[] = [];
  const minorTicks: number[] = [];

  // Guard against floating-point infinite loops
  const maxIterations = 20;
  for (let i = 0; i < maxIterations; i++) {
    const tick = Number((firstTick + i * step).toPrecision(10));
    if (tick > upperBound) break;
    if (tick >= lowerBound) {
      majorTicks.push(tick);
    }
  }

  // Compute subtle half-step minor gridlines between adjacent major ticks
  const halfStep = step / 2;
  if (majorTicks.length > 0) {
    const beforeFirst = Number((majorTicks[0] - halfStep).toPrecision(10));
    if (beforeFirst >= lowerBound && beforeFirst <= upperBound) {
      minorTicks.push(beforeFirst);
    }
    for (let i = 0; i < majorTicks.length; i++) {
      const mid = Number((majorTicks[i] + halfStep).toPrecision(10));
      if (mid >= lowerBound && mid <= upperBound) {
        minorTicks.push(mid);
      }
    }
  }

  return { majorTicks, minorTicks, step };
}

const SHORT_MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];

/**
 * Formats crisp, timeframe-aware X-axis timestamps:
 * - Intraday (< 1h): `HH:MM` (or `DD MMM` on midnight day rollover)
 * - Swing (1h / 2h / 4h): `DD MMM HH:MM` (compact)
 * - Daily / Weekly (1D / 1W): `DD MMM`
 */
export function formatChartTimeLabel(
  timestampMs: number,
  timeframe: string,
  includeDateOnHover: boolean = false
): string {
  if (!Number.isFinite(timestampMs)) return '';
  const d = new Date(timestampMs);
  const tf = (timeframe || '15m').toLowerCase();
  const dd = d.getDate().toString().padStart(2, '0');
  const mon = SHORT_MONTHS[d.getMonth()] ?? '';
  const hh = d.getHours().toString().padStart(2, '0');
  const mm = d.getMinutes().toString().padStart(2, '0');

  if (tf === '1d' || tf === '1w' || tf === 'd' || tf === 'w') {
    return `${dd} ${mon}`;
  }

  if (tf === '4h' || tf === '2h' || tf === '1h' || tf === '60m' || includeDateOnHover) {
    if (hh === '00' && mm === '00' && !includeDateOnHover) {
      return `${dd} ${mon}`;
    }
    return `${dd} ${mon} ${hh}:${mm}`;
  }

  // Intraday (1m, 3m, 5m, 15m, 30m): mark midnight boundary with date
  if (hh === '00' && mm === '00') {
    return `${dd} ${mon}`;
  }
  return `${hh}:${mm}`;
}

/**
 * Snap a 1px SVG stroke coordinate to the half-pixel grid for crisp Retina hairlines.
 */
export function snapHairline(coord: number): number {
  return Math.round(coord) + 0.5;
}

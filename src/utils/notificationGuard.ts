/**
 * DeltaAI Notification Deduplication, Cooldown & Whitelist Guard
 *
 * Enforces a single persistent gate before any toast popup, bell drawer entry,
 * or Web Speech voice callout is dispatched:
 *  1. Strict 5-category actionable whitelist (silences all routine sync, FVG,
 *     Auto-Regime, intra-bar flicker, and Grade B/C/Standby noise).
 *  2. Candle-Lock Deduplication: Grade A/A+ setups fire AT MOST ONCE per closed
 *     candle (`symbol + timeframe + direction + candleOpenTimestamp + roundedEntryBucket`),
 *     and are suppressed whenever the 2R Daily Circuit Breaker is tripped or Auto-Pilot is locked.
 *  3. Minimum 5-Minute Cooldown per `symbol + direction` signal unless a real
 *     position executes or closes (`recordTradeLifecycleEvent`).
 *  4. 10-Minute Hash Deduplication on normalized `type + title + keyMetric`.
 */

import { AppNotification } from '../types';

export type ActionableEventCategory =
  | 'GRADE_A_SETUP'
  | 'ORDER_FILLED'
  | 'PROFIT_MILESTONE'
  | 'STOP_LOSS_OR_BREAKER'
  | 'HIGH_IMPACT_MACRO'
  | 'CRITICAL_EXCHANGE_ERROR';

export const MAX_BELL_NOTIFICATIONS = 100;
export const SIGNAL_DIRECTION_COOLDOWN_MS = 5 * 60 * 1000; // 5 minutes
export const HASH_DEDUPE_TTL_MS = 10 * 60 * 1000; // 10 minutes
export const DEFAULT_CANDLE_MS = 5 * 60 * 1000; // 5m default candle window

const STORAGE_KEY = 'deltaai_notification_guard_registry_v1';
const MAX_STORED_KEYS = 300;

interface SeenAlertRecord {
  ts: number;
  expiresAt: number;
}

const seenAlertKeys = new Map<string, SeenAlertRecord>();
let isHydrated = false;

function hydrateRegistry(): void {
  if (isHydrated || typeof window === 'undefined') return;
  isHydrated = true;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as Record<string, SeenAlertRecord>;
    const now = Date.now();
    Object.entries(parsed).forEach(([k, v]) => {
      if (v && typeof v.expiresAt === 'number' && v.expiresAt > now) {
        seenAlertKeys.set(k, v);
      }
    });
  } catch {
    // Ignore storage parse failures
  }
}

function persistRegistry(): void {
  if (typeof window === 'undefined') return;
  try {
    const now = Date.now();
    for (const [k, rec] of seenAlertKeys.entries()) {
      if (rec.expiresAt <= now) {
        seenAlertKeys.delete(k);
      }
    }
    if (seenAlertKeys.size > MAX_STORED_KEYS) {
      const sorted = Array.from(seenAlertKeys.entries()).sort((a, b) => b[1].ts - a[1].ts);
      seenAlertKeys.clear();
      sorted.slice(0, MAX_STORED_KEYS).forEach(([k, v]) => seenAlertKeys.set(k, v));
    }
    const obj: Record<string, SeenAlertRecord> = {};
    seenAlertKeys.forEach((v, k) => {
      obj[k] = v;
    });
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(obj));
  } catch {
    // Ignore storage quota errors
  }
}

export function timeframeToMs(tf?: string): number {
  const clean = String(tf || '5m').trim().toLowerCase();
  if (clean === '1m') return 60_000;
  if (clean === '3m') return 3 * 60_000;
  if (clean === '5m') return 5 * 60_000;
  if (clean === '15m') return 15 * 60_000;
  if (clean === '30m') return 30 * 60_000;
  if (clean === '1h') return 60 * 60_000;
  if (clean === '4h') return 4 * 60 * 60_000;
  if (clean === '1d') return 24 * 60 * 60_000;
  return DEFAULT_CANDLE_MS;
}

export function getCandleOpenTimestamp(nowMs = Date.now(), timeframe = '5m'): number {
  const tfMs = timeframeToMs(timeframe);
  return Math.floor(nowMs / tfMs) * tfMs;
}

export function roundEntryBucket(entryPrice?: number): string {
  if (typeof entryPrice !== 'number' || !Number.isFinite(entryPrice) || entryPrice <= 0) {
    return '0';
  }
  if (entryPrice >= 10_000) return String(Math.round(entryPrice / 25) * 25);
  if (entryPrice >= 1_000) return String(Math.round(entryPrice / 5) * 5);
  if (entryPrice >= 100) return String(Math.round(entryPrice));
  if (entryPrice >= 1) return entryPrice.toFixed(1);
  return entryPrice.toFixed(3);
}

function normalizeSymbolKey(raw?: string): string {
  const clean = String(raw || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!clean) return 'GLOBAL';
  if (clean.endsWith('USDT')) return clean.slice(0, -1);
  return clean;
}

function extractSymbolFromText(text: string): string {
  const match = text.match(/\b((?:C|P)-[A-Z]{2,5}-\d+-\d+|[A-Z]{2,6}USD(?:T)?)\b/i);
  return match ? normalizeSymbolKey(match[1]) : 'GLOBAL';
}

function extractDirectionFromText(text: string): 'LONG' | 'SHORT' | null {
  if (/\b(?:BUY_LONG|LONG|BULLISH)\b/i.test(text)) return 'LONG';
  if (/\b(?:SELL_SHORT|SHORT|BEARISH)\b/i.test(text)) return 'SHORT';
  return null;
}

function extractKeyMetric(title: string, message: string): string {
  const combined = `${title} ${message}`;
  const sym = extractSymbolFromText(combined);
  const dir = extractDirectionFromText(combined) || '';
  const stageMatch = combined.match(/\b(TP[1-4]|STEP\s*0?[1-4]|STAGE\s*[1-4]|BREAKEVEN|FEE-BUFFERED BE|2R|3-SL|CIRCUIT BREAKER|KILL SWITCH|INSUFFICIENT[_\s]MARGIN|AUTH|401|403|REJECTED)\b/i);
  const stage = stageMatch ? stageMatch[1].toUpperCase().replace(/\s+/g, '') : '';
  const gradeMatch = combined.match(/\bGRADE\s*(A\+|A)\b/i);
  const grade = gradeMatch ? `GRADE_${gradeMatch[1].toUpperCase()}` : '';
  return [sym, dir, grade, stage].filter(Boolean).join(':');
}

function normalizeTextForHash(input: string): string {
  return String(input || '')
    .toLowerCase()
    .replace(/\$[\d,]+(?:\.\d+)?/g, '$#')
    .replace(/₹[\d,]+(?:\.\d+)?/g, '₹#')
    .replace(/\b\d{1,2}:\d{2}(?::\d{2})?\b/g, 't#')
    .replace(/\b\d+(?:\.\d+)?%/g, '#%')
    .replace(/\b\d+(?:\.\d+)?x\b/g, '#x')
    .replace(/[^a-z0-9$₹%#]+/g, ' ')
    .trim();
}

function computeHash(str: string): string {
  let h = 2166136261;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

/**
 * Explicit noise patterns that MUST always be muted across bell, toast, and voice.
 */
const NOISE_BLACKLIST_PATTERNS: RegExp[] = [
  /\bsync\s*now\b/i,
  /\bwallet\s+synced\b/i,
  /\bgateway\s+online\b/i,
  /\bcloud\s+server\s+synced\b/i,
  /\bheartbeat\b/i,
  /\btrading\s+mode:\s*(?:live|paper)/i,
  /\bauto-?regime\b/i,
  /\bfvg\b.*\bdetect/i,
  /\bfair\s+value\s+gap\b.*\bdetect/i,
  /\bai\s+setup\s+updated\b/i,
  /\bsetup\s+applied\b/i,
  /\btrading\s+intelligence\s+synchronized\b/i,
  /\bai\s+command\s+signal\s+validator\b/i,
  /\bgrade\s*[bc]\b/i,
  /\bno\s+trade\b/i,
  /\bhourly\s+transition\b/i,
  /\baging\s+signal\b/i,
  /\bchop\s+(?:zone|filter|risk)\b/i,
  /\banti-?chase\b/i,
  /\bgate\s*#?8\b/i,
  /\bcopied\s+to\s+clipboard\b/i,
  /\borigin\s+copied\b/i,
  /\brescue\s+threshold\s+guard\b/i,
  /\bsingle-adjustment\s+lock\b/i,
  /\bauto\s+pilot\s+(?:armed|disarmed)\b/i,
  /\bgrade\s+a\s+alerts?\s+paused\b/i,
];

/**
 * Classifies an incoming notification against the strict 5-category actionable whitelist.
 * Returns `null` if the event is non-actionable noise and should be silenced.
 */
export function classifyNotificationEvent(
  title: string,
  message: string,
  type: AppNotification['type'] = 'INFO'
): ActionableEventCategory | null {
  const combined = `${title} ${message}`.trim();
  if (!combined) return null;

  // Hard block all blacklisted noise first
  for (const rx of NOISE_BLACKLIST_PATTERNS) {
    if (rx.test(combined)) {
      return null;
    }
  }

  // Category 6: High-Impact Macro & Crypto Market Shock Warnings (FOMC, CPI, NFP, SEC/Spot ETF, BTC >=2.5% 15m Spike, Extreme Funding)
  if (
    /\b(?:high-?impact\s+event|fomc|fed\s+rate|us\s+cpi|non-?farm\s+payrolls|\bnfp\b|spot\s+etf|sec\s+decision|crypto\s+shock|volatility\s+spike|funding\s+anomaly)\b/i.test(
      combined
    )
  ) {
    return 'HIGH_IMPACT_MACRO';
  }

  // Category 4: Stop-Loss Hit, Invalidation Breach, or 2R/3-SL Circuit Breaker / Kill Switch Tripped
  if (
    /\b(?:stop[\s-]*loss\s+(?:hit|triggered|level\s+breached)|hard\s+sl\s+exit|stopped\s+out|sl\s+hit|signal\s+invalidated.*stop\s+loss|2r\s+daily\s+circuit\s+breaker|daily\s+circuit\s+breaker|3-sl\s+(?:lock|24h\s+circuit\s+breaker)|2\s+consecutive\s+sl\s+halt|circuit\s+breaker\s+(?:tripped|active|halt)|emergency\s+kill\s+switch|kill\s+switch\s+(?:activated|triggered|executed))\b/i.test(
      combined
    )
  ) {
    return 'STOP_LOSS_OR_BREAKER';
  }

  // Category 3: Profit Ladder Milestone Hit (TP1-TP4, STEP 01-04, Trailing/Ratchet SL, Break-Even, Profit Booked/Locked)
  if (
    /\b(?:tp1|tp2|tp3|tp4|step\s*0?[1-4]|stage\s*[1-4]|be\s+stop|fee-?buffered\s+be|breakeven|break-?even\s+stop\s+(?:hit|triggered)|trailing\s+stop\s+triggered|locked\s+profit\s+stop\s+hit|profit\s+(?:booked|locked)|partial\s+profit|9-ema\s+runner|runner\s+active|harvest\s+goal\s+reached|full-?position\s+ratchet|target\s+[1-4]\s+reached|sl\s*(?:→|->|moved\s+to|ratchet))\b/i.test(
      combined
    )
  ) {
    return 'PROFIT_MILESTONE';
  }

  // Category 2: Live/Paper Order Filled / Maker / Sniper / Options Execution / Position Closed / Opposite Cross
  if (
    /\b(?:order\s+(?:filled|executed|entry\s+placed)|(?:maker|sniper)\s+(?:long|short)\s+executed|sniper\s+maker\s+limit\s+filled|auto-?pilot\s+bracket\s+order\s+executed|position\s+(?:opened|closed|exit)|manual\s+close|opposite\s+(?:closed\s+)?(?:5m\s+)?ema.*cross|coordinated\s+exit\s+triggered|options\s+exit|all-?leg\s+batch|bracket\s+order\s+executed|strategy\s+closed|options\s+(?:position|delta\s+roll)\s+(?:opened|closed|rolled|executed)|options\s+(?:auto-?pilot|strategy[^.]*?)\s+executed|options\s+contract\s+expired\s*(?:&|and)\s*settled|(?:iron\s+condor|bull\s+call\s+spread|bear\s+call\s+spread|bear\s+put\s+spread|bull\s+put\s+spread|short\s+straddle|short\s+strangle|long\s+call|long\s+put)\s+(?:executed|armed)|(?:options\s+lab|intraday\s+0-dte)\s+[^.]*\barmed)\b/i.test(
      combined
    )
  ) {
    return 'ORDER_FILLED';
  }

  // Category 1: Confirmed Grade A / A+ Setup Ready or Confirmed Directional Signal Alert
  if (
    (/\bgrade\s*a\+?\b/i.test(combined) &&
      (/\b(?:gates?\s+passed|setup\s+ready|signal|ready)\b/i.test(combined) || type === 'AI')) ||
    /\bnew\s+[a-z0-9\s]+\s+(?:long|short)\s+signal\s+identified\b/i.test(combined) ||
    /\bai\s+conduit\s+signal\s+dispatched\b/i.test(combined)
  ) {
    return 'GRADE_A_SETUP';
  }

  // Category 5: Critical Exchange / Margin / Auth Error
  if (
    type === 'RISK' &&
    /\b(?:api\s+(?:key|keys|error|auth|credentials)|authentication\s+fail|unauthorized|401|403|insufficient[_\s]+margin|margin\s+(?:error|insufficient|exceeded)|order\s+rejected|execution\s+(?:failed|error)|bracket\s+warning|failed\s+to\s+(?:open|close|execute)|exchange\s+error|delta\s+\/v2\/orders\s+rejected)\b/i.test(
      combined
    )
  ) {
    return 'CRITICAL_EXCHANGE_ERROR';
  }

  return null;
}

export interface NotificationGuardParams {
  title: string;
  message: string;
  type: AppNotification['type'];
  categoryOverride?: ActionableEventCategory;
  bypassWhitelist?: boolean;
  symbol?: string;
  timeframe?: string;
  direction?: 'LONG' | 'SHORT';
  entryPrice?: number;
  candleOpenTimestamp?: number;
  gatesPassedCount?: number;
  totalGates?: number;
  isCircuitBreakerTripped?: boolean;
  isAutoPilotLocked?: boolean;
  nowMs?: number;
}

export interface NotificationGuardResult {
  allowed: boolean;
  category: ActionableEventCategory | null;
  reason?: string;
}

/**
 * Call whenever a position actually opens or closes so the 5-minute signal direction
 * cooldown for that symbol resets cleanly.
 */
export function recordTradeLifecycleEvent(symbol?: string): void {
  hydrateRegistry();
  const sym = normalizeSymbolKey(symbol);
  let changed = false;
  for (const key of Array.from(seenAlertKeys.keys())) {
    if (key.startsWith(`sigdir:${sym}:`)) {
      seenAlertKeys.delete(key);
      changed = true;
    }
  }
  if (changed) {
    persistRegistry();
  }
}

/**
 * Evaluates whitelist, Grade A candle-lock + circuit-breaker/autopilot lock suppression,
 * 5-minute signal direction cooldown, and 10-minute normalized hash deduplication.
 */
export function shouldDispatchNotification(params: NotificationGuardParams): NotificationGuardResult {
  hydrateRegistry();
  const now = params.nowMs ?? Date.now();

  if (params.bypassWhitelist) {
    return { allowed: true, category: params.categoryOverride ?? 'GRADE_A_SETUP' };
  }

  const category =
    params.categoryOverride ?? classifyNotificationEvent(params.title, params.message, params.type);

  if (!category) {
    return { allowed: false, category: null, reason: 'NON_ACTIONABLE_NOISE' };
  }

  const combined = `${params.title} ${params.message}`;
  const sym = normalizeSymbolKey(params.symbol || extractSymbolFromText(combined));
  const dir = params.direction || extractDirectionFromText(combined);

  // If a real fill/close occurs, clear any 5-min signal direction cooldown for this symbol
  if (category === 'ORDER_FILLED' || category === 'STOP_LOSS_OR_BREAKER') {
    recordTradeLifecycleEvent(sym);
  }

  // Category 1 (Grade A / A+ Setup Ready) strict gates:
  if (category === 'GRADE_A_SETUP') {
    if (params.isCircuitBreakerTripped || params.isAutoPilotLocked) {
      return { allowed: false, category, reason: 'BREAKER_OR_AUTOPILOT_LOCKED' };
    }
    if (
      typeof params.gatesPassedCount === 'number' &&
      typeof params.totalGates === 'number' &&
      params.gatesPassedCount < params.totalGates
    ) {
      return { allowed: false, category, reason: 'GATES_NOT_7_OF_7' };
    }

    const tf = params.timeframe || '5m';
    const tfMs = timeframeToMs(tf);
    const candleTs = params.candleOpenTimestamp ?? getCandleOpenTimestamp(now, tf);
    const entryBucket = roundEntryBucket(params.entryPrice);
    const candleKey = `candle:${sym}:${tf.toLowerCase()}:${dir || 'ANY'}:${candleTs}:${entryBucket}`;

    const existingCandle = seenAlertKeys.get(candleKey);
    if (existingCandle && existingCandle.expiresAt > now) {
      return { allowed: false, category, reason: 'CANDLE_LOCK_DUPLICATE' };
    }

    const dirKey = `sigdir:${sym}:${dir || 'ANY'}`;
    const existingDir = seenAlertKeys.get(dirKey);
    if (existingDir && existingDir.expiresAt > now) {
      return { allowed: false, category, reason: 'SIGNAL_5M_COOLDOWN' };
    }

    seenAlertKeys.set(candleKey, {
      ts: now,
      expiresAt: now + Math.max(tfMs, SIGNAL_DIRECTION_COOLDOWN_MS),
    });
    seenAlertKeys.set(dirKey, {
      ts: now,
      expiresAt: now + SIGNAL_DIRECTION_COOLDOWN_MS,
    });
  }

  // Global 10-minute normalized hash deduplication (type + normalizedTitle + keyMetric)
  const normTitle = normalizeTextForHash(params.title);
  const keyMetric = extractKeyMetric(params.title, params.message);
  const hashSignature = `${params.type}|${category}|${normTitle}|${keyMetric}`;
  const hashKey = `hash:${computeHash(hashSignature)}`;

  const existingHash = seenAlertKeys.get(hashKey);
  if (existingHash && existingHash.expiresAt > now) {
    return { allowed: false, category, reason: 'HASH_10M_DUPLICATE' };
  }

  seenAlertKeys.set(hashKey, {
    ts: now,
    expiresAt: now + HASH_DEDUPE_TTL_MS,
  });
  persistRegistry();

  return { allowed: true, category };
}

function readNotificationGuardMode(explicitMode?: string): 'PAPER' | 'LIVE' {
  const norm = String(explicitMode || '').trim().toUpperCase();
  if (norm === 'LIVE') return 'LIVE';
  if (norm === 'PAPER') return 'PAPER';
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage.getItem('deltaai_trading_mode') === 'LIVE' ? 'LIVE' : 'PAPER';
    }
  } catch {
    // Ignore storage read failure
  }
  return 'PAPER';
}

/**
 * Speech synthesis guard: allows ONLY the 5 actionable categories (unless explicit user test `force`),
 * and deduplicates voice callouts for 10 minutes by mode-isolated normalized text/eventKey.
 */
export function shouldDispatchVoiceAlert(params: {
  text: string;
  eventKey?: string;
  mode?: 'PAPER' | 'LIVE' | string;
  force?: boolean;
  bypassCooldown?: boolean;
  nowMs?: number;
}): boolean {
  hydrateRegistry();
  if (params.force || params.bypassCooldown) return true;

  const cleanText = String(params.text || '').trim();
  if (!cleanText) return false;

  // Classify speech text against the strict 5-category whitelist
  const category = classifyNotificationEvent(cleanText, '', 'RISK');
  if (!category) {
    return false;
  }

  const now = params.nowMs ?? Date.now();
  const activeMode = readNotificationGuardMode(params.mode);
  const rawEv = params.eventKey ? params.eventKey.trim().toLowerCase() : '';
  const hasModePrefix = rawEv.startsWith('paper:') || rawEv.startsWith('live:');
  const keySource = rawEv
    ? `voice:ev:${hasModePrefix ? rawEv : `${activeMode.toLowerCase()}:${rawEv}`}`
    : `voice:hash:${activeMode.toLowerCase()}:${computeHash(`${category}|${normalizeTextForHash(cleanText)}|${extractKeyMetric(cleanText, '')}`)}`;

  const existing = seenAlertKeys.get(keySource);
  if (existing && existing.expiresAt > now) {
    return false;
  }

  seenAlertKeys.set(keySource, {
    ts: now,
    expiresAt: now + HASH_DEDUPE_TTL_MS,
  });
  persistRegistry();
  return true;
}

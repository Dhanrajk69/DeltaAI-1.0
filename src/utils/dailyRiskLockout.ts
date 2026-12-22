import {
  DEFAULT_MAX_CONSECUTIVE_LOSSES,
  DEFAULT_MAX_DAILY_PERP_TRADES,
} from './pairSpecs.ts';

export interface DailyRiskLockoutTradeInput {
  id?: string;
  closedAt?: number | string | null;
  openedAt?: number | string | null;
  created_at?: string | null;
  realisedPnl?: number | null;
  pnl?: number | null;
  reason?: string | null;
  symbol?: string | null;
  mode?: string | null;
}

export interface DailyRiskLockoutInput {
  trades: readonly DailyRiskLockoutTradeInput[] | null | undefined;
  maxDailyTrades?: number;
  maxConsecutiveLosses?: number;
  serverConsecutiveSlCount?: number;
  serverThreeSlLocked?: boolean;
  nowMs?: number;
}

export interface DailyRiskLockoutResult {
  utcDateKey: string;
  tradesToday: number;
  maxDailyTrades: number;
  remainingTrades: number;
  consecutiveLosses: number;
  maxConsecutiveLosses: number;
  isDailyCapReached: boolean;
  isLossStreakLocked: boolean;
  isLocked: boolean;
  lockType: 'NONE' | 'DAILY_TRADE_CAP' | 'CONSECUTIVE_LOSS_LIMIT' | 'BOTH';
  lockReason: string | null;
  todayRealisedPnl: number;
  resetsInLabel: string;
}

function toTimestampMs(val: unknown): number {
  if (typeof val === 'number' && Number.isFinite(val) && val > 0) {
    return val < 1e12 ? Math.floor(val * 1000) : Math.floor(val);
  }
  if (typeof val === 'string' && val.trim().length > 0) {
    const parsed = Date.parse(val);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return 0;
}

function getUtcDateKey(ms: number): string {
  const d = new Date(ms);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function formatTimeUntilNextUtcMidnight(nowMs: number): string {
  const now = new Date(nowMs);
  const nextMidnight = Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate() + 1,
    0,
    0,
    0,
    0
  );
  const diffMs = Math.max(0, nextMidnight - nowMs);
  const totalMinutes = Math.ceil(diffMs / 60_000);
  const hours = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  return `${hours}h ${String(mins).padStart(2, '0')}m`;
}

/**
 * Computes UTC-day trade count and trailing consecutive loss streak for the active mode.
 */
export function evaluateDailyRiskLockout(
  input: DailyRiskLockoutInput
): DailyRiskLockoutResult {
  const nowMs =
    typeof input.nowMs === 'number' && Number.isFinite(input.nowMs) && input.nowMs > 0
      ? input.nowMs
      : Date.now();
  const utcDateKey = getUtcDateKey(nowMs);

  const maxDailyTrades = Math.max(
    1,
    Math.floor(Number(input.maxDailyTrades ?? DEFAULT_MAX_DAILY_PERP_TRADES))
  );
  const maxConsecutiveLosses = Math.max(
    1,
    Math.floor(Number(input.maxConsecutiveLosses ?? DEFAULT_MAX_CONSECUTIVE_LOSSES))
  );

  const normalized = (Array.isArray(input.trades) ? input.trades : [])
    .filter((t): t is DailyRiskLockoutTradeInput => Boolean(t && typeof t === 'object'))
    .map((t) => {
      const closedMs =
        toTimestampMs(t.closedAt) ||
        toTimestampMs(t.created_at) ||
        toTimestampMs(t.openedAt);
      const pnl = Number(t.realisedPnl ?? t.pnl ?? 0);
      return {
        closedMs,
        pnl: Number.isFinite(pnl) ? pnl : 0,
      };
    })
    .filter((t) => t.closedMs > 0)
    .sort((a, b) => b.closedMs - a.closedMs);

  const todayTrades = normalized.filter((t) => getUtcDateKey(t.closedMs) === utcDateKey);
  const tradesToday = todayTrades.length;
  const todayRealisedPnl = +todayTrades
    .reduce((sum, t) => sum + t.pnl, 0)
    .toFixed(2);

  let tradeStreak = 0;
  for (const t of todayTrades) {
    if (t.pnl < -0.0001) {
      tradeStreak += 1;
    } else if (t.pnl > 0.0001) {
      break;
    }
  }

  const serverStreak = Math.max(0, Math.floor(Number(input.serverConsecutiveSlCount || 0)));
  const consecutiveLosses = Math.max(tradeStreak, serverStreak);

  const isDailyCapReached = tradesToday >= maxDailyTrades;
  const isLossStreakLocked =
    Boolean(input.serverThreeSlLocked) || consecutiveLosses >= maxConsecutiveLosses;
  const isLocked = isDailyCapReached || isLossStreakLocked;

  let lockType: DailyRiskLockoutResult['lockType'] = 'NONE';
  let lockReason: string | null = null;

  if (isDailyCapReached && isLossStreakLocked) {
    lockType = 'BOTH';
    lockReason = `Daily cap (${tradesToday}/${maxDailyTrades}) & loss streak (${consecutiveLosses}/${maxConsecutiveLosses}) hit`;
  } else if (isDailyCapReached) {
    lockType = 'DAILY_TRADE_CAP';
    lockReason = `Daily trade cap reached (${tradesToday}/${maxDailyTrades} UTC)`;
  } else if (isLossStreakLocked) {
    lockType = 'CONSECUTIVE_LOSS_LIMIT';
    lockReason = `Consecutive loss lockout (${consecutiveLosses}/${maxConsecutiveLosses} losses)`;
  }

  return {
    utcDateKey,
    tradesToday,
    maxDailyTrades,
    remainingTrades: Math.max(0, maxDailyTrades - tradesToday),
    consecutiveLosses,
    maxConsecutiveLosses,
    isDailyCapReached,
    isLossStreakLocked,
    isLocked,
    lockType,
    lockReason,
    todayRealisedPnl,
    resetsInLabel: formatTimeUntilNextUtcMidnight(nowMs),
  };
}

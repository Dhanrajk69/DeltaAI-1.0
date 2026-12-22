import fs from 'fs';
import path from 'path';

export type AutoPilotDisarmReason =
  | 'CONSECUTIVE_STOPOUTS'
  | 'DAILY_DRAWDOWN_LIMIT'
  | 'API_ERROR'
  | 'MANUAL'
  | null;

import type {
  OptionProfitTargetBasis,
  OptionStrategyLifecycleState,
} from '../types';

export interface OptionsLockLegRecord {
  legId: string;
  symbol: string;
  productId?: number;
  side: 'buy' | 'sell';
  orderedQty: number;
  filledQty: number;
  exitOrderedQty?: number;
  exitFilledQty?: number;
  orderId?: string | number | null;
  exitOrderId?: string | number | null;
  status: 'PENDING' | 'PARTIAL' | 'FILLED' | 'EXITING' | 'CLOSED' | 'FAILED' | 'UNCERTAIN';
}

export interface OptionsStrategyLockState {
  activeStrategyName: string | null;
  strategyGroupId: string | null;
  acquiredAt: number | null;
  status: 'LOCKED' | 'RELEASED';
  lifecycleState: OptionStrategyLifecycleState;
  mode?: 'PAPER' | 'LIVE';
  underlying?: string | null;
  expiry?: string | null;
  targetBasis?: OptionProfitTargetBasis;
  targetPct?: number;
  targetUsd?: number | null;
  maxPossibleNetProfitUsd?: number | null;
  configSnapshot?: Record<string, unknown> | null;
  legs?: OptionsLockLegRecord[];
  recoveryAttempts?: number;
  lastError?: string | null;
  updatedAt?: number | null;
  releasedAt?: number | null;
}

export interface PersistedEngineState {
  autoPilotArmed: boolean;
  armedPairs: string[];
  lastArmedPairs: string[];
  killSwitchActive: boolean;
  consecutiveStopouts: number;
  disarmReason: AutoPilotDisarmReason;
  disarmedAt: number | null;
  autoRearm1hEnabled: boolean;
  nextRearmUtcMs: number | null;
  nextRearmUtcLabel: string | null;
  nextRearmIstLabel: string | null;
  recoveryRiskCapActive: boolean;
  recoveryMaxRiskPct: number;
  lastRearmedAt: number | null;
  dailyLossPct: number;
  sessionDate: string;
  optionsStrategyLock: OptionsStrategyLockState;
  activeStrategyMode?: string;
  autoRegimeEnabled?: boolean;
  strategyTargets?: {
    micro15Usd: number;
    snapback25Usd: number;
    swing50Usd: number;
    fvgSweepUsd: number;
    extendedRunnerEnabled: boolean;
  };
  updatedAt: number;
}

export const CONSECUTIVE_STOPOUTS_DISARM_THRESHOLD = 2;
export const HARD_DAILY_DRAWDOWN_CAP_PCT = -2.5;
export const RECOVERY_MAX_RISK_PCT = 0.5;
const ONE_HOUR_MS = 3_600_000;
const IST_OFFSET_MS = 19_800_000; // UTC + 5h 30m

export function format1HRearmTimestamps(utcMs: number): {
  utcLabel: string;
  istLabel: string;
  badgeLabel: string;
} {
  const safeMs = Number.isFinite(utcMs) && utcMs > 0 ? utcMs : computeNext1HCloseUtcMs(Date.now());
  const dUtc = new Date(safeMs);
  const utcHH = String(dUtc.getUTCHours()).padStart(2, '0');
  const utcMM = String(dUtc.getUTCMinutes()).padStart(2, '0');
  const dIst = new Date(safeMs + IST_OFFSET_MS);
  const istHH = String(dIst.getUTCHours()).padStart(2, '0');
  const istMM = String(dIst.getUTCMinutes()).padStart(2, '0');
  const utcLabel = `${utcHH}:${utcMM} UTC`;
  const istLabel = `${istHH}:${istMM} IST`;
  return {
    utcLabel,
    istLabel,
    badgeLabel: `AUTO-RE-ARM AT ${utcLabel} (${istLabel})`,
  };
}

/**
 * Computes the exact timestamp of the very next 1H candle close (MM === 00 UTC).
 */
export function computeNext1HCloseUtcMs(nowMs: number = Date.now()): number {
  const floorHour = Math.floor(nowMs / ONE_HOUR_MS) * ONE_HOUR_MS;
  return floorHour + ONE_HOUR_MS;
}

export function getEngineStateFilePath(dataDir: string): string {
  return path.join(dataDir, 'engine_state.json');
}

export function createDefaultOptionsLockState(): OptionsStrategyLockState {
  return {
    activeStrategyName: null,
    strategyGroupId: null,
    acquiredAt: null,
    status: 'RELEASED',
    lifecycleState: 'IDLE',
    mode: 'LIVE',
    underlying: null,
    expiry: null,
    targetBasis: 'PCT_OF_MAX_PROFIT',
    targetPct: 50,
    targetUsd: null,
    maxPossibleNetProfitUsd: null,
    configSnapshot: null,
    legs: [],
    recoveryAttempts: 0,
    lastError: null,
    updatedAt: null,
    releasedAt: null,
  };
}

export function createDefaultEngineState(nowMs: number = Date.now()): PersistedEngineState {
  return {
    autoPilotArmed: false,
    armedPairs: [],
    lastArmedPairs: [],
    killSwitchActive: false,
    consecutiveStopouts: 0,
    disarmReason: null,
    disarmedAt: null,
    autoRearm1hEnabled: true,
    nextRearmUtcMs: null,
    nextRearmUtcLabel: null,
    nextRearmIstLabel: null,
    recoveryRiskCapActive: false,
    recoveryMaxRiskPct: RECOVERY_MAX_RISK_PCT,
    lastRearmedAt: null,
    dailyLossPct: 0,
    sessionDate: new Date(nowMs).toISOString().slice(0, 10),
    optionsStrategyLock: createDefaultOptionsLockState(),
    activeStrategyMode: 'UNIFIED_MTF_PULLBACK',
    autoRegimeEnabled: true,
    strategyTargets: {
      micro15Usd: 15,
      snapback25Usd: 25,
      swing50Usd: 50,
      fvgSweepUsd: 25,
      extendedRunnerEnabled: true,
    },
    updatedAt: nowMs,
  };
}

const ACTIVE_LOCK_STATES = new Set<OptionStrategyLifecycleState>([
  'VALIDATING',
  'LOCKED',
  'ORDER_PENDING',
  'PARTIALLY_FILLED',
  'POSITION_ACTIVE',
  'EXIT_PENDING',
  'RECONCILING',
  'RECOVERY_REQUIRED',
]);

export function loadEngineState(dataDir: string, nowMs: number = Date.now()): PersistedEngineState {
  const filePath = getEngineStateFilePath(dataDir);
  const defaults = createDefaultEngineState(nowMs);
  try {
    if (!fs.existsSync(filePath)) {
      return defaults;
    }
    const raw = fs.readFileSync(filePath, 'utf8');
    if (!raw.trim()) return defaults;
    const parsed = JSON.parse(raw);
    const validReasons: AutoPilotDisarmReason[] = [
      'CONSECUTIVE_STOPOUTS',
      'DAILY_DRAWDOWN_LIMIT',
      'API_ERROR',
      'MANUAL',
      null,
    ];
    const disarmReason: AutoPilotDisarmReason = validReasons.includes(parsed?.disarmReason)
      ? parsed.disarmReason
      : null;

    const nextRearmUtcMs =
      typeof parsed?.nextRearmUtcMs === 'number' && Number.isFinite(parsed.nextRearmUtcMs) && parsed.nextRearmUtcMs > 0
        ? parsed.nextRearmUtcMs
        : null;
    const formatted = nextRearmUtcMs ? format1HRearmTimestamps(nextRearmUtcMs) : null;

    const rawLock = parsed?.optionsStrategyLock || {};
    const parsedLifecycle: OptionStrategyLifecycleState =
      typeof rawLock.lifecycleState === 'string'
        ? (rawLock.lifecycleState as OptionStrategyLifecycleState)
        : rawLock.status === 'LOCKED'
        ? 'POSITION_ACTIVE'
        : 'IDLE';
    const isLockedStatus =
      rawLock.status === 'LOCKED' || ACTIVE_LOCK_STATES.has(parsedLifecycle);

    const optionsStrategyLock: OptionsStrategyLockState = {
      activeStrategyName:
        typeof rawLock.activeStrategyName === 'string' ? rawLock.activeStrategyName : null,
      strategyGroupId:
        typeof rawLock.strategyGroupId === 'string' ? rawLock.strategyGroupId : null,
      acquiredAt:
        typeof rawLock.acquiredAt === 'number' && Number.isFinite(rawLock.acquiredAt)
          ? rawLock.acquiredAt
          : null,
      status: isLockedStatus ? 'LOCKED' : 'RELEASED',
      lifecycleState: parsedLifecycle,
      mode: rawLock.mode === 'PAPER' ? 'PAPER' : 'LIVE',
      underlying: typeof rawLock.underlying === 'string' ? rawLock.underlying : null,
      expiry: typeof rawLock.expiry === 'string' ? rawLock.expiry : null,
      targetBasis:
        typeof rawLock.targetBasis === 'string'
          ? (rawLock.targetBasis as OptionProfitTargetBasis)
          : 'PCT_OF_MAX_PROFIT',
      targetPct:
        typeof rawLock.targetPct === 'number' && Number.isFinite(rawLock.targetPct)
          ? rawLock.targetPct
          : 50,
      targetUsd:
        typeof rawLock.targetUsd === 'number' && Number.isFinite(rawLock.targetUsd)
          ? rawLock.targetUsd
          : null,
      maxPossibleNetProfitUsd:
        typeof rawLock.maxPossibleNetProfitUsd === 'number' &&
        Number.isFinite(rawLock.maxPossibleNetProfitUsd)
          ? rawLock.maxPossibleNetProfitUsd
          : null,
      configSnapshot:
        rawLock.configSnapshot && typeof rawLock.configSnapshot === 'object'
          ? rawLock.configSnapshot
          : null,
      legs: Array.isArray(rawLock.legs) ? rawLock.legs : [],
      recoveryAttempts: Math.max(0, Math.round(Number(rawLock.recoveryAttempts || 0))),
      lastError: typeof rawLock.lastError === 'string' ? rawLock.lastError : null,
      updatedAt:
        typeof rawLock.updatedAt === 'number' && Number.isFinite(rawLock.updatedAt)
          ? rawLock.updatedAt
          : null,
      releasedAt:
        typeof rawLock.releasedAt === 'number' && Number.isFinite(rawLock.releasedAt)
          ? rawLock.releasedAt
          : null,
    };

    return {
      ...defaults,
      autoPilotArmed: Boolean(parsed?.autoPilotArmed),
      armedPairs: Array.isArray(parsed?.armedPairs)
        ? parsed.armedPairs.map((s: any) => String(s).toUpperCase()).filter(Boolean)
        : [],
      lastArmedPairs: Array.isArray(parsed?.lastArmedPairs)
        ? parsed.lastArmedPairs.map((s: any) => String(s).toUpperCase()).filter(Boolean)
        : [],
      killSwitchActive: Boolean(parsed?.killSwitchActive),
      consecutiveStopouts: Math.max(0, Math.round(Number(parsed?.consecutiveStopouts || 0))),
      disarmReason,
      disarmedAt:
        typeof parsed?.disarmedAt === 'number' && Number.isFinite(parsed.disarmedAt) ? parsed.disarmedAt : null,
      autoRearm1hEnabled:
        typeof parsed?.autoRearm1hEnabled === 'boolean' ? parsed.autoRearm1hEnabled : true,
      nextRearmUtcMs,
      nextRearmUtcLabel: formatted ? formatted.utcLabel : null,
      nextRearmIstLabel: formatted ? formatted.istLabel : null,
      recoveryRiskCapActive: Boolean(parsed?.recoveryRiskCapActive),
      recoveryMaxRiskPct:
        typeof parsed?.recoveryMaxRiskPct === 'number' && parsed.recoveryMaxRiskPct > 0
          ? +parsed.recoveryMaxRiskPct.toFixed(2)
          : RECOVERY_MAX_RISK_PCT,
      lastRearmedAt:
        typeof parsed?.lastRearmedAt === 'number' && Number.isFinite(parsed.lastRearmedAt)
          ? parsed.lastRearmedAt
          : null,
      dailyLossPct:
        typeof parsed?.dailyLossPct === 'number' && Number.isFinite(parsed.dailyLossPct)
          ? +parsed.dailyLossPct.toFixed(3)
          : 0,
      sessionDate:
        typeof parsed?.sessionDate === 'string' && parsed.sessionDate.length >= 10
          ? parsed.sessionDate
          : defaults.sessionDate,
      optionsStrategyLock,
      activeStrategyMode:
        typeof parsed?.activeStrategyMode === 'string'
          ? parsed.activeStrategyMode
          : defaults.activeStrategyMode,
      autoRegimeEnabled:
        typeof parsed?.autoRegimeEnabled === 'boolean'
          ? parsed.autoRegimeEnabled
          : defaults.autoRegimeEnabled,
      strategyTargets: {
        micro15Usd:
          Number.isFinite(Number(parsed?.strategyTargets?.micro15Usd)) && Number(parsed.strategyTargets.micro15Usd) >= 5
            ? +Number(parsed.strategyTargets.micro15Usd).toFixed(2)
            : 15,
        snapback25Usd:
          Number.isFinite(Number(parsed?.strategyTargets?.snapback25Usd)) && Number(parsed.strategyTargets.snapback25Usd) >= 5
            ? +Number(parsed.strategyTargets.snapback25Usd).toFixed(2)
            : 25,
        swing50Usd:
          Number.isFinite(Number(parsed?.strategyTargets?.swing50Usd)) && Number(parsed.strategyTargets.swing50Usd) >= 5
            ? +Number(parsed.strategyTargets.swing50Usd).toFixed(2)
            : 50,
        fvgSweepUsd:
          Number.isFinite(Number(parsed?.strategyTargets?.fvgSweepUsd)) && Number(parsed.strategyTargets.fvgSweepUsd) >= 5
            ? +Number(parsed.strategyTargets.fvgSweepUsd).toFixed(2)
            : 25,
        extendedRunnerEnabled:
          typeof parsed?.strategyTargets?.extendedRunnerEnabled === 'boolean'
            ? parsed.strategyTargets.extendedRunnerEnabled
            : true,
      },
      updatedAt:
        typeof parsed?.updatedAt === 'number' && Number.isFinite(parsed.updatedAt) ? parsed.updatedAt : nowMs,
    };
  } catch {
    return defaults;
  }
}

export function isOptionsLockActive(lock?: OptionsStrategyLockState | null): boolean {
  if (!lock) return false;
  return lock.status === 'LOCKED' || ACTIVE_LOCK_STATES.has(lock.lifecycleState);
}

// In-process mutex guard to eliminate check-then-act races before async exchange dispatches
const inFlightOptionsLockDirs = new Set<string>();

export function tryAcquireOptionsLockAtomic(
  dataDir: string,
  params: {
    activeStrategyName: string;
    strategyGroupId: string;
    mode: 'PAPER' | 'LIVE';
    underlying?: string | null;
    expiry?: string | null;
    targetBasis?: OptionProfitTargetBasis;
    targetPct?: number;
    targetUsd?: number | null;
    maxPossibleNetProfitUsd?: number | null;
    configSnapshot?: Record<string, unknown> | null;
    legs?: OptionsLockLegRecord[];
    nowMs?: number;
  }
): { acquired: boolean; lock: OptionsStrategyLockState; reason?: string } {
  const key = path.resolve(dataDir);
  if (inFlightOptionsLockDirs.has(key)) {
    const existing = loadEngineState(dataDir).optionsStrategyLock;
    return {
      acquired: false,
      lock: existing,
      reason: `LOCKED: Concurrent submission blocked (${existing.activeStrategyName || 'strategy in flight'}).`,
    };
  }

  inFlightOptionsLockDirs.add(key);
  try {
    const nowMs = params.nowMs ?? Date.now();
    const current = loadEngineState(dataDir, nowMs);
    if (isOptionsLockActive(current.optionsStrategyLock)) {
      return {
        acquired: false,
        lock: current.optionsStrategyLock,
        reason:
          current.optionsStrategyLock.lifecycleState === 'RECOVERY_REQUIRED'
            ? `RECOVERY_REQUIRED: Previous strategy (${current.optionsStrategyLock.activeStrategyName}) has unresolved leg exit. Resolve recovery before launching a new strategy.`
            : `LOCKED: 1 ACTIVE STRATEGY IN PROGRESS (${current.optionsStrategyLock.activeStrategyName || 'active'}) — WAITING FOR EXIT/EXPIRY.`,
      };
    }

    const nextLock: OptionsStrategyLockState = {
      activeStrategyName: params.activeStrategyName,
      strategyGroupId: params.strategyGroupId,
      acquiredAt: nowMs,
      status: 'LOCKED',
      lifecycleState: 'ORDER_PENDING',
      mode: params.mode,
      underlying: params.underlying ?? null,
      expiry: params.expiry ?? null,
      targetBasis: params.targetBasis ?? 'PCT_OF_MAX_PROFIT',
      targetPct: params.targetPct ?? 50,
      targetUsd: params.targetUsd ?? null,
      maxPossibleNetProfitUsd: params.maxPossibleNetProfitUsd ?? null,
      configSnapshot: params.configSnapshot ?? null,
      legs: params.legs ?? [],
      recoveryAttempts: 0,
      lastError: null,
      updatedAt: nowMs,
      releasedAt: null,
    };
    const saved = saveEngineState(dataDir, { optionsStrategyLock: nextLock }, nowMs);
    return { acquired: true, lock: saved.optionsStrategyLock };
  } finally {
    inFlightOptionsLockDirs.delete(key);
  }
}

export function updateOptionsLockState(
  dataDir: string,
  patch: Partial<OptionsStrategyLockState>,
  nowMs: number = Date.now()
): OptionsStrategyLockState {
  const current = loadEngineState(dataDir, nowMs).optionsStrategyLock;
  const merged: OptionsStrategyLockState = {
    ...current,
    ...patch,
    updatedAt: nowMs,
  };
  const saved = saveEngineState(dataDir, { optionsStrategyLock: merged }, nowMs);
  return saved.optionsStrategyLock;
}

export function releaseOptionsLockAtomic(
  dataDir: string,
  finalLifecycle: 'CLOSED' | 'ROLLED_BACK' | 'REJECTED' = 'CLOSED',
  nowMs: number = Date.now()
): OptionsStrategyLockState {
  const nextLock: OptionsStrategyLockState = {
    ...createDefaultOptionsLockState(),
    status: 'RELEASED',
    lifecycleState: finalLifecycle,
    releasedAt: nowMs,
    updatedAt: nowMs,
  };
  const saved = saveEngineState(dataDir, { optionsStrategyLock: nextLock }, nowMs);
  return saved.optionsStrategyLock;
}

export function saveEngineState(
  dataDir: string,
  patch: Partial<PersistedEngineState>,
  nowMs: number = Date.now()
): PersistedEngineState {
  const current = loadEngineState(dataDir, nowMs);
  const nextRearmUtcMs =
    patch.nextRearmUtcMs !== undefined ? patch.nextRearmUtcMs : current.nextRearmUtcMs;
  const formatted =
    typeof nextRearmUtcMs === 'number' && Number.isFinite(nextRearmUtcMs) && nextRearmUtcMs > 0
      ? format1HRearmTimestamps(nextRearmUtcMs)
      : null;

  const merged: PersistedEngineState = {
    ...current,
    ...patch,
    nextRearmUtcMs: formatted ? nextRearmUtcMs : null,
    nextRearmUtcLabel: formatted ? formatted.utcLabel : null,
    nextRearmIstLabel: formatted ? formatted.istLabel : null,
    updatedAt: nowMs,
  };

  try {
    if (!fs.existsSync(dataDir)) {
      fs.mkdirSync(dataDir, { recursive: true });
    }
    const filePath = getEngineStateFilePath(dataDir);
    const tmpPath = `${filePath}.${process.pid}.${nowMs}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(merged, null, 2), 'utf8');
    fs.renameSync(tmpPath, filePath);
  } catch (err: any) {
    console.warn('[EngineStateStore] Failed to persist engine_state.json:', err?.message || err);
  }

  return merged;
}

export interface AutoRearmEvaluationResult {
  shouldRearmNow: boolean;
  isWaitingFor1HClose: boolean;
  blockedByHardCap: boolean;
  blockedReason: string | null;
  nextRearmUtcMs: number | null;
  badgeLabel: string | null;
  dailyLossPct: number;
  shouldEnableRecoverySizing: boolean;
}

/**
 * Deterministic evaluator for the 1-Hour Candle Close Auto-Re-Arm Scheduler:
 * - Eligible ONLY when:
 *   1. autoRearm1hEnabled === true
 *   2. autoPilotArmed === false
 *   3. disarmReason === 'CONSECUTIVE_STOPOUTS'
 *   4. dailyLossPct > -2.5% (hard daily drawdown cap NOT breached)
 * - NEVER auto-re-arms on MANUAL, API_ERROR, or DAILY_DRAWDOWN_LIMIT.
 * - Triggers re-arm as soon as the scheduled 1H close arrives (nowMs >= nextRearmUtcMs)
 *   or on the next MM === 0 UTC candle close after disarmedAt.
 */
export function evaluate1HAutoRearmSchedule(params: {
  state: PersistedEngineState;
  dailyRealizedPnlUsd: number;
  walletEquityUsd: number;
  nowMs?: number;
}): AutoRearmEvaluationResult {
  const nowMs = params.nowMs ?? Date.now();
  const equity = Math.max(50, Number(params.walletEquityUsd || 0));
  const dailyPnl = Number.isFinite(params.dailyRealizedPnlUsd) ? params.dailyRealizedPnlUsd : 0;
  const dailyLossPct = +((dailyPnl / equity) * 100).toFixed(3);
  const hardCapBreached = dailyLossPct <= HARD_DAILY_DRAWDOWN_CAP_PCT;
  const { state } = params;

  if (state.autoPilotArmed) {
    return {
      shouldRearmNow: false,
      isWaitingFor1HClose: false,
      blockedByHardCap: hardCapBreached,
      blockedReason: null,
      nextRearmUtcMs: null,
      badgeLabel: null,
      dailyLossPct,
      shouldEnableRecoverySizing: state.recoveryRiskCapActive && dailyPnl < 0,
    };
  }

  if (hardCapBreached || state.disarmReason === 'DAILY_DRAWDOWN_LIMIT') {
    return {
      shouldRearmNow: false,
      isWaitingFor1HClose: false,
      blockedByHardCap: true,
      blockedReason: `Hard -2.5% daily drawdown cap breached (${dailyLossPct.toFixed(2)}%) — locked until 00:00 UTC.`,
      nextRearmUtcMs: null,
      badgeLabel: null,
      dailyLossPct,
      shouldEnableRecoverySizing: false,
    };
  }

  if (state.disarmReason === 'MANUAL' || state.disarmReason === 'API_ERROR' || state.disarmReason !== 'CONSECUTIVE_STOPOUTS') {
    return {
      shouldRearmNow: false,
      isWaitingFor1HClose: false,
      blockedByHardCap: false,
      blockedReason:
        state.disarmReason === 'MANUAL'
          ? 'Manually disarmed by user — auto-re-arm disabled.'
          : state.disarmReason === 'API_ERROR'
          ? 'Disarmed due to exchange API error — manual review required.'
          : null,
      nextRearmUtcMs: null,
      badgeLabel: null,
      dailyLossPct,
      shouldEnableRecoverySizing: false,
    };
  }

  if (!state.autoRearm1hEnabled) {
    return {
      shouldRearmNow: false,
      isWaitingFor1HClose: false,
      blockedByHardCap: false,
      blockedReason: 'Auto-Re-Arm 1H toggle is OFF in Risk Settings.',
      nextRearmUtcMs: null,
      badgeLabel: null,
      dailyLossPct,
      shouldEnableRecoverySizing: false,
    };
  }

  // Schedule next 1H close if missing
  const scheduledMs =
    typeof state.nextRearmUtcMs === 'number' && state.nextRearmUtcMs > 0
      ? state.nextRearmUtcMs
      : computeNext1HCloseUtcMs(state.disarmedAt || nowMs);

  const disarmedAt = state.disarmedAt || 0;
  const nowDate = new Date(nowMs);
  const isAtExactTopOfHourAfterDisarm =
    nowDate.getUTCMinutes() === 0 && nowMs - disarmedAt >= 5_000 && Math.floor(nowMs / ONE_HOUR_MS) > Math.floor(disarmedAt / ONE_HOUR_MS);

  const shouldRearmNow = nowMs >= scheduledMs || isAtExactTopOfHourAfterDisarm;
  const fmt = format1HRearmTimestamps(scheduledMs);

  return {
    shouldRearmNow,
    isWaitingFor1HClose: !shouldRearmNow,
    blockedByHardCap: false,
    blockedReason: null,
    nextRearmUtcMs: scheduledMs,
    badgeLabel: fmt.badgeLabel,
    dailyLossPct,
    shouldEnableRecoverySizing: dailyPnl < 0,
  };
}

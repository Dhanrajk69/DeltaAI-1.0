import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { monitorEventLoopDelay, type IntervalHistogram } from 'perf_hooks';

export type HeartbeatExecutionMode = 'LIVE' | 'PAPER';

export type EngineLifecycleState =
  | 'PROCESS_ONLINE'
  | 'ENGINE_RUNNING'
  | 'ENGINE_STALLED'
  | 'ENGINE_RECOVERING'
  | 'ENGINE_STOPPED'
  | 'ENGINE_HEALTHY';

export type EndpointHealthStatus = 'HEALTHY' | 'DEGRADED' | 'RATE_LIMITED' | 'FAILING';

export const MAX_PERMITTED_HEARTBEAT_AGE_MS = 30_000; // Strict 30-second invariant — never increase
export const REPEATED_CYCLE_FAILURE_THRESHOLD = 3;
export const DEFAULT_OWNER_LOCK_TTL_MS = 45_000;

export const SERVER_BUILD_ID: string = (() => {
  if (process.env.SERVER_BUILD_ID && process.env.SERVER_BUILD_ID.trim()) {
    return process.env.SERVER_BUILD_ID.trim();
  }
  try {
    const pkgPath = path.resolve(process.cwd(), 'package.json');
    if (fs.existsSync(pkgPath)) {
      const pkgRaw = fs.readFileSync(pkgPath, 'utf8');
      const pkg = JSON.parse(pkgRaw);
      const stat = fs.statSync(pkgPath);
      const serverPath = path.resolve(process.cwd(), 'src/server/serverAutoEngine.ts');
      const srvMtime = fs.existsSync(serverPath) ? Math.floor(fs.statSync(serverPath).mtimeMs) : 0;
      const hash = crypto
        .createHash('sha256')
        .update(`${pkg.version || '1.0.0'}:${Math.floor(stat.mtimeMs)}:${srvMtime}`)
        .digest('hex')
        .slice(0, 10);
      return `v${pkg.version || '1.0.0'}-${hash}`;
    }
  } catch {
    // ignore
  }
  return `srv-${crypto.randomBytes(4).toString('hex')}`;
})();

export interface HeartbeatTransitionEvent {
  mode: HeartbeatExecutionMode;
  fromStatus: EngineLifecycleState;
  toStatus: EngineLifecycleState;
  reason: string;
  workerId: string;
  cycleSequence: number;
  timestampUtc: string;
  timestampMs: number;
}

export interface SafeRecoveryChecks {
  freshHeartbeat: boolean;
  validMarketData: boolean;
  healthyExchangeConnection: boolean;
  reconciliationClean: boolean;
  validRiskEngineState: boolean;
  autoPilotStateValid: boolean;
  noExecutionConflicts: boolean;
}

export interface ModeRecoveryState {
  status: 'IDLE' | 'RECOVERING' | 'VERIFIED' | 'FAILED_CLOSED';
  startedAtUtc: string | null;
  verifiedAtUtc: string | null;
  reason: string;
  checks: SafeRecoveryChecks;
  pendingOrdersDetected: number;
  partialFillsDetected: number;
  protectiveStopsVerified: boolean;
}

export interface EngineModeHeartbeatRecord {
  lastHeartbeatAt: number;
  lastHeartbeatUtc: string | null;
  lastSuccessfulCycleAt: number;
  lastSuccessfulCycleUtc: string | null;
  workerId: string;
  processId: number;
  executionMode: HeartbeatExecutionMode;
  cycleSequence: number;
  lastCycleDurationMs: number;
  lastError: string | null;
  engineStatus: EngineLifecycleState;
  serverBuildId: string;
  processOnline: boolean;
  consecutiveFailedCycles: number;
  totalCompletedCycles: number;
  totalFailedCycles: number;
  heartbeatAgeMs: number | null;
  maxPermittedHeartbeatAgeMs: number;
  isStale: boolean;
  ownerLockHeld: boolean;
  ownerWorkerId: string | null;
  fenceToken: number;
  previousWorkerId: string | null;
  ownershipChangedAtMs: number | null;
  reconciliationRequired: boolean;
  eventLoopLagP95Ms: number;
  recovery: ModeRecoveryState;
}

export interface EndpointHealthRecord {
  endpointKey: string;
  method: string;
  path: string;
  mode: HeartbeatExecutionMode;
  consecutiveFailureCount: number;
  totalFailureCount: number;
  totalSuccessCount: number;
  lastSuccessAt: number | null;
  lastSuccessUtc: string | null;
  lastFailureAt: number | null;
  lastFailureUtc: string | null;
  lastHttpStatus: number | null;
  lastError: string | null;
  lastLatencyMs: number | null;
  endpointHealthStatus: EndpointHealthStatus;
  rateLimitStatus: 'OK' | 'COOLDOWN';
  rateLimitCooldownUntilMs: number;
  lastWorkerId: string | null;
  overlappingRequestsPrevented: number;
}

export interface WorkerOwnerLockPayload {
  workerId: string;
  pid: number;
  mode: HeartbeatExecutionMode;
  fenceToken: number;
  acquiredAtMs: number;
  renewedAtMs: number;
  expiresAtMs: number;
  serverBuildId: string;
  previousWorkerId?: string | null;
  ownershipChangedAtMs?: number | null;
  reconciliationRequired?: boolean;
  reconciledAtMs?: number | null;
}

function isPidAlive(pid: number): boolean {
  if (!Number.isFinite(pid) || pid <= 0) return false;
  if (pid === process.pid) return true;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err: any) {
    // EPERM means process exists but owned by another user
    return err?.code === 'EPERM';
  }
}

/**
 * Single-Owner Worker Lock per execution mode (LIVE and PAPER strictly isolated).
 * Uses atomic exclusive-create / PID + lease verification on disk so two PM2/Node
 * processes cannot simultaneously execute trades for the same mode/account.
 */
export class WorkerOwnerLockManager {
  private readonly locksDir: string;
  private readonly serverBuildId: string;

  constructor(dataDir: string, serverBuildId: string = SERVER_BUILD_ID) {
    this.locksDir = path.join(dataDir, 'locks');
    this.serverBuildId = serverBuildId;
    try {
      if (!fs.existsSync(this.locksDir)) {
        fs.mkdirSync(this.locksDir, { recursive: true });
      }
    } catch {
      // non-fatal; in-memory fallback guarded below
    }
  }

  private getLockPath(mode: HeartbeatExecutionMode): string {
    return path.join(this.locksDir, `worker-${mode.toLowerCase()}.lock.json`);
  }

  private getFenceCounterPath(mode: HeartbeatExecutionMode): string {
    return path.join(this.locksDir, `fence-counter-${mode.toLowerCase()}.json`);
  }

  private readFenceCounter(mode: HeartbeatExecutionMode): number {
    try {
      const p = this.getFenceCounterPath(mode);
      if (!fs.existsSync(p)) return 0;
      const parsed = JSON.parse(fs.readFileSync(p, 'utf8'));
      const val = Number(parsed?.fenceToken || 0);
      return Number.isFinite(val) && val > 0 ? Math.floor(val) : 0;
    } catch {
      return 0;
    }
  }

  private writeFenceCounterAtomic(mode: HeartbeatExecutionMode, fenceToken: number): void {
    try {
      if (!fs.existsSync(this.locksDir)) {
        fs.mkdirSync(this.locksDir, { recursive: true });
      }
      const p = this.getFenceCounterPath(mode);
      const tmp = `${p}.${process.pid}.${Date.now()}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ mode, fenceToken, updatedAtMs: Date.now() }), 'utf8');
      fs.renameSync(tmp, p);
    } catch {
      // ignore non-fatal counter write error
    }
  }

  private readLockFile(mode: HeartbeatExecutionMode): WorkerOwnerLockPayload | null {
    const file = this.getLockPath(mode);
    try {
      if (!fs.existsSync(file)) return null;
      const raw = fs.readFileSync(file, 'utf8');
      if (!raw.trim()) return null;
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed.workerId === 'string' && typeof parsed.pid === 'number') {
        return parsed as WorkerOwnerLockPayload;
      }
    } catch {
      // ignore corrupted lock read
    }
    return null;
  }

  private writeLockAtomic(mode: HeartbeatExecutionMode, payload: WorkerOwnerLockPayload): boolean {
    const file = this.getLockPath(mode);
    try {
      if (!fs.existsSync(this.locksDir)) {
        fs.mkdirSync(this.locksDir, { recursive: true });
      }
      const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), 'utf8');
      fs.renameSync(tmp, file);
      return true;
    } catch {
      return false;
    }
  }

  private getAcquireMutexPath(mode: HeartbeatExecutionMode): string {
    return path.join(this.locksDir, `worker-${mode.toLowerCase()}.acquire.lock`);
  }

  private withAcquireMutex<T>(mode: HeartbeatExecutionMode, fn: () => T): { ok: true; value: T } | { ok: false } {
    const mutexPath = this.getAcquireMutexPath(mode);
    const nowMs = Date.now();
    try {
      if (!fs.existsSync(this.locksDir)) {
        fs.mkdirSync(this.locksDir, { recursive: true });
      }
    } catch {
      return { ok: false };
    }
    let fd: number | null = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        fd = fs.openSync(mutexPath, 'wx');
        fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, ts: nowMs }), 'utf8');
        break;
      } catch (err: any) {
        if (err?.code !== 'EEXIST') return { ok: false };
        // Reclaim stale semaphore older than 5s (e.g. crashed process during lock write)
        try {
          const st = fs.statSync(mutexPath);
          if (Date.now() - st.mtimeMs > 5_000) {
            fs.unlinkSync(mutexPath);
            continue;
          }
        } catch {
          continue;
        }
        return { ok: false };
      }
    }
    if (fd === null) return { ok: false };
    try {
      return { ok: true, value: fn() };
    } finally {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore
      }
      try {
        fs.unlinkSync(mutexPath);
      } catch {
        // ignore
      }
    }
  }

  public tryAcquireOrRenew(
    mode: HeartbeatExecutionMode,
    workerId: string,
    ttlMs: number = DEFAULT_OWNER_LOCK_TTL_MS,
    nowMs: number = Date.now(),
    pidOverride?: number
  ): {
    acquired: boolean;
    owner: WorkerOwnerLockPayload | null;
    conflictReason?: string;
    ownershipChanged?: boolean;
    fenceToken?: number;
  } {
    const mutexRes = this.withAcquireMutex(mode, () => {
      const pid = pidOverride ?? process.pid;
      const existing = this.readLockFile(mode);
      const sameOwner = Boolean(existing && existing.workerId === workerId && existing.pid === pid);
      if (existing) {
        const notExpired = existing.expiresAtMs > nowMs;
        const holderAlive = existing.pid === pid ? true : isPidAlive(existing.pid);
        if (!sameOwner && notExpired && holderAlive) {
          return {
            acquired: false,
            owner: existing,
            conflictReason: `Lock held by ${existing.workerId} (pid=${existing.pid}, fence=${existing.fenceToken || 0}) until ${new Date(existing.expiresAtMs).toISOString()}`,
            ownershipChanged: false,
            fenceToken: existing.fenceToken || 0,
          };
        }
      }

      const ownershipChanged = Boolean(existing && (existing.workerId !== workerId || existing.pid !== pid));
      const currentCounter = Math.max(this.readFenceCounter(mode), Number(existing?.fenceToken || 0));
      const nextFenceToken = sameOwner && existing?.fenceToken ? existing.fenceToken : currentCounter + 1;
      if (!sameOwner || !existing?.fenceToken) {
        this.writeFenceCounterAtomic(mode, nextFenceToken);
      }

      const reconciliationRequired = ownershipChanged
        ? true
        : sameOwner
        ? Boolean(existing?.reconciliationRequired)
        : false;

      const next: WorkerOwnerLockPayload = {
        workerId,
        pid,
        mode,
        fenceToken: nextFenceToken,
        acquiredAtMs: sameOwner && existing ? existing.acquiredAtMs : nowMs,
        renewedAtMs: nowMs,
        expiresAtMs: nowMs + Math.max(5_000, ttlMs),
        serverBuildId: this.serverBuildId,
        previousWorkerId: ownershipChanged
          ? existing?.workerId || null
          : existing?.previousWorkerId ?? null,
        ownershipChangedAtMs: ownershipChanged
          ? nowMs
          : existing?.ownershipChangedAtMs ?? null,
        reconciliationRequired,
        reconciledAtMs: ownershipChanged ? null : existing?.reconciledAtMs ?? null,
      };
      const ok = this.writeLockAtomic(mode, next);
      if (!ok) {
        return {
          acquired: false,
          owner: existing,
          conflictReason: 'Failed to persist worker owner lock file.',
          ownershipChanged: false,
        };
      }
      const verify = this.readLockFile(mode);
      if (verify && verify.workerId !== workerId) {
        return {
          acquired: false,
          owner: verify,
          conflictReason: `Concurrent lock acquisition won by ${verify.workerId} (pid=${verify.pid}, fence=${verify.fenceToken || 0}).`,
          ownershipChanged: false,
          fenceToken: verify.fenceToken || 0,
        };
      }
      return {
        acquired: true,
        owner: next,
        ownershipChanged,
        fenceToken: nextFenceToken,
      };
    });

    if (!mutexRes.ok) {
      const current = this.readLockFile(mode);
      return {
        acquired: false,
        owner: current,
        conflictReason: `Concurrent ${mode} lock acquisition already in progress.`,
        ownershipChanged: false,
        fenceToken: current?.fenceToken || 0,
      };
    }
    return mutexRes.value;
  }

  public verifyFenceToken(
    mode: HeartbeatExecutionMode,
    workerId: string,
    fenceToken: number,
    nowMs: number = Date.now(),
    pidOverride?: number
  ): { valid: boolean; reason?: string; owner: WorkerOwnerLockPayload | null } {
    const pid = pidOverride ?? process.pid;
    const current = this.readLockFile(mode);
    if (!current) {
      return { valid: false, reason: `No active ${mode} worker owner lock held.`, owner: null };
    }
    if (current.expiresAtMs <= nowMs) {
      return { valid: false, reason: `${mode} worker lease expired at ${new Date(current.expiresAtMs).toISOString()}.`, owner: current };
    }
    if (current.workerId !== workerId || current.pid !== pid) {
      return {
        valid: false,
        reason: `${mode} ownership superseded by ${current.workerId} (pid=${current.pid}, fence=${current.fenceToken || 0}).`,
        owner: current,
      };
    }
    if (!Number.isFinite(fenceToken) || fenceToken <= 0 || current.fenceToken !== fenceToken) {
      return {
        valid: false,
        reason: `Stale fence token ${fenceToken} (expected ${current.fenceToken}).`,
        owner: current,
      };
    }
    return { valid: true, owner: current };
  }

  public markOwnershipReconciled(
    mode: HeartbeatExecutionMode,
    workerId: string,
    fenceToken?: number,
    nowMs: number = Date.now(),
    pidOverride?: number
  ): boolean {
    const pid = pidOverride ?? process.pid;
    const current = this.readLockFile(mode);
    if (!current || current.workerId !== workerId || current.pid !== pid) return false;
    if (typeof fenceToken === 'number' && fenceToken > 0 && current.fenceToken !== fenceToken) return false;
    const next: WorkerOwnerLockPayload = {
      ...current,
      reconciliationRequired: false,
      reconciledAtMs: nowMs,
      renewedAtMs: Math.max(current.renewedAtMs, nowMs),
    };
    return this.writeLockAtomic(mode, next);
  }

  public release(mode: HeartbeatExecutionMode, workerId: string, pidOverride?: number): boolean {
    const pid = pidOverride ?? process.pid;
    const existing = this.readLockFile(mode);
    if (existing && (existing.workerId !== workerId || existing.pid !== pid)) {
      return false;
    }
    try {
      const file = this.getLockPath(mode);
      if (fs.existsSync(file)) fs.unlinkSync(file);
      return true;
    } catch {
      return false;
    }
  }

  public getCurrentOwner(mode: HeartbeatExecutionMode, nowMs: number = Date.now()): WorkerOwnerLockPayload | null {
    const existing = this.readLockFile(mode);
    if (!existing) return null;
    if (existing.expiresAtMs <= nowMs) return null;
    return existing;
  }
}

export function normalizeEndpointPathForHealth(rawUrlOrPath: string): string {
  try {
    const u = new URL(
      rawUrlOrPath.startsWith('http')
        ? rawUrlOrPath
        : `https://api.india.delta.exchange${rawUrlOrPath.startsWith('/') ? rawUrlOrPath : `/${rawUrlOrPath}`}`
    );
    const p = u.pathname;
    // Group dynamic IDs (e.g. /v2/orders/12345 -> /v2/orders/:id) while keeping distinct endpoints separate
    return p.replace(/\/\d+(\b|$)/g, '/:id');
  } catch {
    return String(rawUrlOrPath || '/unknown').split('?')[0];
  }
}

/**
 * Mode-isolated REST Endpoint Health Registry.
 * Tracks consecutiveFailureCount (reset ONLY on success for that endpoint),
 * historical totalFailureCount (never erased on success), rate limits, HTTP codes, and latency.
 */
export class RestEndpointHealthTracker {
  private readonly records = new Map<string, EndpointHealthRecord>();
  private readonly inFlightKeys = new Set<string>();

  private keyFor(mode: HeartbeatExecutionMode, method: string, pathStr: string): string {
    return `${mode}:${method.toUpperCase()} ${normalizeEndpointPathForHealth(pathStr)}`;
  }

  private getOrCreate(mode: HeartbeatExecutionMode, method: string, rawPath: string): EndpointHealthRecord {
    const normPath = normalizeEndpointPathForHealth(rawPath);
    const upperMethod = method.toUpperCase();
    const k = `${mode}:${upperMethod} ${normPath}`;
    let rec = this.records.get(k);
    if (!rec) {
      rec = {
        endpointKey: `${upperMethod} ${normPath}`,
        method: upperMethod,
        path: normPath,
        mode,
        consecutiveFailureCount: 0,
        totalFailureCount: 0,
        totalSuccessCount: 0,
        lastSuccessAt: null,
        lastSuccessUtc: null,
        lastFailureAt: null,
        lastFailureUtc: null,
        lastHttpStatus: null,
        lastError: null,
        lastLatencyMs: null,
        endpointHealthStatus: 'HEALTHY',
        rateLimitStatus: 'OK',
        rateLimitCooldownUntilMs: 0,
        lastWorkerId: null,
        overlappingRequestsPrevented: 0,
      };
      this.records.set(k, rec);
    }
    return rec;
  }

  public tryBeginRequest(mode: HeartbeatExecutionMode, method: string, rawPath: string): boolean {
    const k = this.keyFor(mode, method, rawPath);
    if (this.inFlightKeys.has(k)) {
      const rec = this.getOrCreate(mode, method, rawPath);
      rec.overlappingRequestsPrevented += 1;
      return false;
    }
    this.inFlightKeys.add(k);
    return true;
  }

  public endRequest(mode: HeartbeatExecutionMode, method: string, rawPath: string): void {
    this.inFlightKeys.delete(this.keyFor(mode, method, rawPath));
  }

  public recordSuccess(params: {
    mode: HeartbeatExecutionMode;
    method: string;
    path: string;
    httpStatus?: number;
    latencyMs?: number;
    workerId?: string;
    nowMs?: number;
  }): EndpointHealthRecord {
    const nowMs = params.nowMs ?? Date.now();
    const rec = this.getOrCreate(params.mode, params.method, params.path);
    rec.consecutiveFailureCount = 0; // Reset ONLY consecutive count; preserve totalFailureCount history
    rec.totalSuccessCount += 1;
    rec.lastSuccessAt = nowMs;
    rec.lastSuccessUtc = new Date(nowMs).toISOString();
    rec.lastHttpStatus = params.httpStatus ?? 200;
    rec.lastLatencyMs =
      typeof params.latencyMs === 'number' && Number.isFinite(params.latencyMs)
        ? Math.max(0, Math.round(params.latencyMs))
        : rec.lastLatencyMs;
    rec.rateLimitStatus = 'OK';
    rec.rateLimitCooldownUntilMs = 0;
    rec.endpointHealthStatus = 'HEALTHY';
    if (params.workerId) rec.lastWorkerId = params.workerId;
    return { ...rec };
  }

  public recordFailure(params: {
    mode: HeartbeatExecutionMode;
    method: string;
    path: string;
    httpStatus?: number | null;
    error: string;
    latencyMs?: number;
    rateLimited?: boolean;
    rateLimitCooldownUntilMs?: number;
    workerId?: string;
    nowMs?: number;
  }): EndpointHealthRecord {
    const nowMs = params.nowMs ?? Date.now();
    const rec = this.getOrCreate(params.mode, params.method, params.path);
    const isRateLimited = Boolean(params.rateLimited || params.httpStatus === 429);
    rec.consecutiveFailureCount += 1;
    rec.totalFailureCount += 1;
    rec.lastFailureAt = nowMs;
    rec.lastFailureUtc = new Date(nowMs).toISOString();
    rec.lastHttpStatus = params.httpStatus ?? null;
    rec.lastError = String(params.error || 'REST request failed').slice(0, 240);
    rec.lastLatencyMs =
      typeof params.latencyMs === 'number' && Number.isFinite(params.latencyMs)
        ? Math.max(0, Math.round(params.latencyMs))
        : rec.lastLatencyMs;
    if (params.workerId) rec.lastWorkerId = params.workerId;

    if (isRateLimited) {
      rec.rateLimitStatus = 'COOLDOWN';
      rec.rateLimitCooldownUntilMs = Math.max(
        rec.rateLimitCooldownUntilMs,
        params.rateLimitCooldownUntilMs || nowMs + 30_000
      );
      rec.endpointHealthStatus = 'RATE_LIMITED';
    } else if (rec.consecutiveFailureCount >= 3) {
      rec.endpointHealthStatus = 'FAILING';
    } else {
      rec.endpointHealthStatus = 'DEGRADED';
    }
    return { ...rec };
  }

  public getModeSnapshot(mode: HeartbeatExecutionMode, nowMs: number = Date.now()): {
    mode: HeartbeatExecutionMode;
    maxConsecutiveFailures: number;
    totalHistoricalFailures: number;
    anyRateLimited: boolean;
    anyFailing: boolean;
    endpoints: EndpointHealthRecord[];
  } {
    const list: EndpointHealthRecord[] = [];
    for (const rec of this.records.values()) {
      if (rec.mode !== mode) continue;
      const cooldownActive = rec.rateLimitCooldownUntilMs > nowMs;
      list.push({
        ...rec,
        rateLimitStatus: cooldownActive ? 'COOLDOWN' : 'OK',
        endpointHealthStatus:
          cooldownActive
            ? 'RATE_LIMITED'
            : rec.consecutiveFailureCount >= 3
            ? 'FAILING'
            : rec.consecutiveFailureCount > 0
            ? 'DEGRADED'
            : 'HEALTHY',
      });
    }
    list.sort((a, b) => b.consecutiveFailureCount - a.consecutiveFailureCount || b.totalFailureCount - a.totalFailureCount);
    return {
      mode,
      maxConsecutiveFailures: list.reduce((m, r) => Math.max(m, r.consecutiveFailureCount), 0),
      totalHistoricalFailures: list.reduce((s, r) => s + r.totalFailureCount, 0),
      anyRateLimited: list.some((r) => r.rateLimitStatus === 'COOLDOWN'),
      anyFailing: list.some((r) => r.endpointHealthStatus === 'FAILING'),
      endpoints: list,
    };
  }
}

function defaultRecoveryState(): ModeRecoveryState {
  return {
    status: 'IDLE',
    startedAtUtc: null,
    verifiedAtUtc: null,
    reason: 'Awaiting initial execution cycle verification.',
    checks: {
      freshHeartbeat: false,
      validMarketData: false,
      healthyExchangeConnection: false,
      reconciliationClean: false,
      validRiskEngineState: true,
      autoPilotStateValid: true,
      noExecutionConflicts: true,
    },
    pendingOrdersDetected: 0,
    partialFillsDetected: 0,
    protectiveStopsVerified: false,
  };
}

/**
 * Isolated Dual-Mode Execution Engine Heartbeat & Safe Recovery Registry.
 * - Live and Paper maintain completely independent worker IDs, cycle sequences,
 *   heartbeats, recovery checklists, failure counters, and owner locks.
 * - Never fakes heartbeat progress on a blind timer.
 * - Rejects stale/older-worker timestamps from overwriting newer heartbeats.
 */
export class EngineHeartbeatRegistry {
  public readonly serverBuildId: string;
  public readonly lockManager: WorkerOwnerLockManager;
  public readonly endpointHealth: RestEndpointHealthTracker;
  private readonly modeRecords: Record<HeartbeatExecutionMode, EngineModeHeartbeatRecord>;
  private readonly transitions: HeartbeatTransitionEvent[] = [];
  private readonly activeCycleStartByMode: Record<HeartbeatExecutionMode, number> = {
    LIVE: 0,
    PAPER: 0,
  };
  private eventLoopMonitor: IntervalHistogram | null = null;
  private readonly transitionLogger?: (ev: HeartbeatTransitionEvent) => void;

  constructor(options: {
    dataDir: string;
    serverBuildId?: string;
    onTransition?: (ev: HeartbeatTransitionEvent) => void;
    enableEventLoopMonitor?: boolean;
  }) {
    this.serverBuildId = options.serverBuildId || SERVER_BUILD_ID;
    this.lockManager = new WorkerOwnerLockManager(options.dataDir, this.serverBuildId);
    this.endpointHealth = new RestEndpointHealthTracker();
    this.transitionLogger = options.onTransition;

    const createInit = (mode: HeartbeatExecutionMode): EngineModeHeartbeatRecord => ({
      lastHeartbeatAt: 0,
      lastHeartbeatUtc: null,
      lastSuccessfulCycleAt: 0,
      lastSuccessfulCycleUtc: null,
      workerId: `delta-${mode.toLowerCase()}-p${process.pid}`,
      processId: process.pid,
      executionMode: mode,
      cycleSequence: 0,
      lastCycleDurationMs: 0,
      lastError: null,
      engineStatus: 'PROCESS_ONLINE',
      serverBuildId: this.serverBuildId,
      processOnline: true,
      consecutiveFailedCycles: 0,
      totalCompletedCycles: 0,
      totalFailedCycles: 0,
      heartbeatAgeMs: null,
      maxPermittedHeartbeatAgeMs: MAX_PERMITTED_HEARTBEAT_AGE_MS,
      isStale: true,
      ownerLockHeld: false,
      ownerWorkerId: null,
      fenceToken: 0,
      previousWorkerId: null,
      ownershipChangedAtMs: null,
      reconciliationRequired: false,
      eventLoopLagP95Ms: 0,
      recovery: defaultRecoveryState(),
    });

    this.modeRecords = {
      LIVE: createInit('LIVE'),
      PAPER: createInit('PAPER'),
    };

    if (options.enableEventLoopMonitor !== false) {
      try {
        this.eventLoopMonitor = monitorEventLoopDelay({ resolution: 20 });
        this.eventLoopMonitor.enable();
      } catch {
        this.eventLoopMonitor = null;
      }
    }
  }

  public getEventLoopLagP95Ms(): number {
    if (!this.eventLoopMonitor) return 0;
    try {
      const ns = this.eventLoopMonitor.percentile(95);
      return Number.isFinite(ns) && ns > 0 ? +(ns / 1e6).toFixed(2) : 0;
    } catch {
      return 0;
    }
  }

  private transitionStatus(
    mode: HeartbeatExecutionMode,
    nextStatus: EngineLifecycleState,
    reason: string,
    nowMs: number = Date.now()
  ): void {
    const rec = this.modeRecords[mode];
    if (rec.engineStatus === nextStatus) return;
    const ev: HeartbeatTransitionEvent = {
      mode,
      fromStatus: rec.engineStatus,
      toStatus: nextStatus,
      reason,
      workerId: rec.workerId,
      cycleSequence: rec.cycleSequence,
      timestampUtc: new Date(nowMs).toISOString(),
      timestampMs: nowMs,
    };
    rec.engineStatus = nextStatus;
    this.transitions.unshift(ev);
    if (this.transitions.length > 120) this.transitions.length = 120;
    console.log(
      `[EngineHeartbeat][${mode}] ${ev.fromStatus} -> ${ev.toStatus} (worker=${ev.workerId}, seq=${ev.cycleSequence}): ${reason}`
    );
    try {
      this.transitionLogger?.(ev);
    } catch {
      // non-fatal
    }
  }

  /**
   * Marks the start of an execution cycle (DOES NOT update lastHeartbeatAt — only proved progress updates heartbeat).
   */
  public beginCycle(mode: HeartbeatExecutionMode, workerId?: string, nowMs: number = Date.now()): {
    allowed: boolean;
    conflictReason?: string;
    workerId: string;
    fenceToken: number;
    ownershipChanged: boolean;
    reconciliationRequired: boolean;
  } {
    const rec = this.modeRecords[mode];
    const effectiveWorkerId = workerId || rec.workerId;
    const lockRes = this.lockManager.tryAcquireOrRenew(mode, effectiveWorkerId, DEFAULT_OWNER_LOCK_TTL_MS, nowMs);
    rec.ownerLockHeld = lockRes.acquired;
    rec.ownerWorkerId = lockRes.owner?.workerId ?? null;
    rec.fenceToken = lockRes.owner?.fenceToken ?? rec.fenceToken ?? 0;
    rec.previousWorkerId = lockRes.owner?.previousWorkerId ?? null;
    rec.ownershipChangedAtMs = lockRes.owner?.ownershipChangedAtMs ?? null;
    rec.reconciliationRequired = Boolean(lockRes.owner?.reconciliationRequired);

    if (!lockRes.acquired) {
      rec.lastError = lockRes.conflictReason || 'Worker owner lock held by another process';
      this.transitionStatus(mode, 'ENGINE_RECOVERING', rec.lastError, nowMs);
      return {
        allowed: false,
        conflictReason: lockRes.conflictReason,
        workerId: effectiveWorkerId,
        fenceToken: rec.fenceToken,
        ownershipChanged: false,
        reconciliationRequired: rec.reconciliationRequired,
      };
    }

    if (lockRes.ownershipChanged) {
      rec.recovery.checks.reconciliationClean = false;
      rec.recovery.status = 'RECOVERING';
      rec.recovery.startedAtUtc = new Date(nowMs).toISOString();
      rec.recovery.reason = `Ownership changed from ${rec.previousWorkerId || 'unknown'} -> ${effectiveWorkerId} (fence=${rec.fenceToken}); reconciliation required before entries.`;
      this.transitionStatus(mode, 'ENGINE_RECOVERING', rec.recovery.reason, nowMs);
    }

    rec.workerId = effectiveWorkerId;
    rec.processId = process.pid;
    this.activeCycleStartByMode[mode] = nowMs;
    if (rec.engineStatus === 'PROCESS_ONLINE' || rec.engineStatus === 'ENGINE_STOPPED') {
      this.transitionStatus(mode, 'ENGINE_RUNNING', 'Execution cycle started', nowMs);
    }
    return {
      allowed: true,
      workerId: effectiveWorkerId,
      fenceToken: rec.fenceToken,
      ownershipChanged: Boolean(lockRes.ownershipChanged),
      reconciliationRequired: rec.reconciliationRequired,
    };
  }

  public verifyExecutionLease(
    mode: HeartbeatExecutionMode,
    workerId?: string,
    fenceToken?: number,
    nowMs: number = Date.now()
  ): { valid: boolean; reason?: string; fenceToken: number; reconciliationRequired: boolean } {
    const rec = this.modeRecords[mode];
    const effectiveWorkerId = workerId || rec.workerId;
    const effectiveFence = typeof fenceToken === 'number' && fenceToken > 0 ? fenceToken : rec.fenceToken;
    const check = this.lockManager.verifyFenceToken(mode, effectiveWorkerId, effectiveFence, nowMs);
    if (!check.valid) {
      return {
        valid: false,
        reason: check.reason || 'Execution lease invalid or superseded.',
        fenceToken: check.owner?.fenceToken || 0,
        reconciliationRequired: true,
      };
    }
    if (check.owner?.reconciliationRequired || rec.reconciliationRequired) {
      return {
        valid: false,
        reason: `EXECUTION_RECONCILIATION_REQUIRED: ${mode} worker ownership changed and pending reconciliation has not completed.`,
        fenceToken: check.owner?.fenceToken || effectiveFence,
        reconciliationRequired: true,
      };
    }
    return {
      valid: true,
      fenceToken: check.owner?.fenceToken || effectiveFence,
      reconciliationRequired: false,
    };
  }

  /**
   * Updates heartbeat strictly AFTER a cycle has completed real execution-loop progress.
   * Rejects any out-of-order/older-worker timestamp overwrite.
   */
  public recordSuccessfulCycle(params: {
    mode: HeartbeatExecutionMode;
    workerId: string;
    cycleDurationMs: number;
    nowMs?: number;
    isArmedOrActive?: boolean;
    recoveryChecks?: Partial<SafeRecoveryChecks>;
    pendingOrdersDetected?: number;
    partialFillsDetected?: number;
    protectiveStopsVerified?: boolean;
  }): { accepted: boolean; reason?: string; snapshot: EngineModeHeartbeatRecord } {
    const nowMs = params.nowMs ?? Date.now();
    const rec = this.modeRecords[params.mode];

    // Prevent an older worker or older clock timestamp from overwriting a newer heartbeat
    if (rec.lastHeartbeatAt > 0 && nowMs < rec.lastHeartbeatAt) {
      return {
        accepted: false,
        reason: `Rejected stale timestamp ${nowMs} < existing ${rec.lastHeartbeatAt}`,
        snapshot: this.getModeSnapshot(params.mode, nowMs),
      };
    }
    if (rec.ownerWorkerId && rec.ownerWorkerId !== params.workerId && rec.ownerLockHeld) {
      return {
        accepted: false,
        reason: `Rejected heartbeat from non-owner worker ${params.workerId} (owner=${rec.ownerWorkerId})`,
        snapshot: this.getModeSnapshot(params.mode, nowMs),
      };
    }

    const wasStale =
      rec.lastSuccessfulCycleAt > 0 && nowMs - rec.lastSuccessfulCycleAt > MAX_PERMITTED_HEARTBEAT_AGE_MS;

    rec.workerId = params.workerId;
    rec.processId = process.pid;
    rec.cycleSequence += 1;
    rec.totalCompletedCycles += 1;
    rec.consecutiveFailedCycles = 0;
    rec.lastCycleDurationMs = Math.max(0, Math.round(params.cycleDurationMs));
    rec.lastHeartbeatAt = nowMs;
    rec.lastHeartbeatUtc = new Date(nowMs).toISOString();
    rec.lastSuccessfulCycleAt = nowMs;
    rec.lastSuccessfulCycleUtc = new Date(nowMs).toISOString();
    rec.lastError = null;
    rec.eventLoopLagP95Ms = this.getEventLoopLagP95Ms();
    this.activeCycleStartByMode[params.mode] = 0;

    // Renew worker owner lock after successful cycle
    const lockRes = this.lockManager.tryAcquireOrRenew(params.mode, params.workerId, DEFAULT_OWNER_LOCK_TTL_MS, nowMs);
    rec.ownerLockHeld = lockRes.acquired;
    rec.ownerWorkerId = lockRes.owner?.workerId ?? params.workerId;
    rec.fenceToken = lockRes.owner?.fenceToken ?? rec.fenceToken ?? 0;
    rec.previousWorkerId = lockRes.owner?.previousWorkerId ?? rec.previousWorkerId;
    rec.ownershipChangedAtMs = lockRes.owner?.ownershipChangedAtMs ?? rec.ownershipChangedAtMs;

    // Update safe recovery checklist
    if (params.recoveryChecks) {
      rec.recovery.checks = {
        ...rec.recovery.checks,
        ...params.recoveryChecks,
        freshHeartbeat: true,
        noExecutionConflicts: lockRes.acquired && (params.recoveryChecks.noExecutionConflicts ?? true),
      };
    } else {
      rec.recovery.checks.freshHeartbeat = true;
      rec.recovery.checks.noExecutionConflicts = lockRes.acquired;
    }
    if (lockRes.acquired && rec.recovery.checks.reconciliationClean) {
      this.lockManager.markOwnershipReconciled(params.mode, params.workerId, rec.fenceToken, nowMs);
      rec.reconciliationRequired = false;
    } else {
      rec.reconciliationRequired = Boolean(lockRes.owner?.reconciliationRequired || !rec.recovery.checks.reconciliationClean);
    }
    if (typeof params.pendingOrdersDetected === 'number') {
      rec.recovery.pendingOrdersDetected = params.pendingOrdersDetected;
    }
    if (typeof params.partialFillsDetected === 'number') {
      rec.recovery.partialFillsDetected = params.partialFillsDetected;
    }
    if (typeof params.protectiveStopsVerified === 'boolean') {
      rec.recovery.protectiveStopsVerified = params.protectiveStopsVerified;
    }

    const allChecksPass = Object.values(rec.recovery.checks).every(Boolean);
    if (rec.recovery.status === 'RECOVERING' || rec.recovery.status === 'FAILED_CLOSED' || wasStale) {
      if (allChecksPass) {
        rec.recovery.status = 'VERIFIED';
        rec.recovery.verifiedAtUtc = new Date(nowMs).toISOString();
        rec.recovery.reason = 'All post-recovery execution, market data, reconciliation, and risk checks verified.';
        this.transitionStatus(
          params.mode,
          params.isArmedOrActive ? 'ENGINE_HEALTHY' : 'ENGINE_RUNNING',
          'Recovery verification succeeded after completed cycle',
          nowMs
        );
      } else {
        rec.recovery.status = 'RECOVERING';
        rec.recovery.reason = 'Heartbeat fresh, awaiting full reconciliation & market data verification.';
        this.transitionStatus(params.mode, 'ENGINE_RECOVERING', rec.recovery.reason, nowMs);
      }
    } else if (allChecksPass) {
      rec.recovery.status = 'VERIFIED';
      rec.recovery.verifiedAtUtc = rec.recovery.verifiedAtUtc || new Date(nowMs).toISOString();
      rec.recovery.reason = 'Execution loop healthy and verified.';
      this.transitionStatus(
        params.mode,
        params.isArmedOrActive ? 'ENGINE_HEALTHY' : 'ENGINE_RUNNING',
        'Completed execution cycle healthy',
        nowMs
      );
    } else {
      this.transitionStatus(params.mode, 'ENGINE_RECOVERING', 'Awaiting full safety check pass', nowMs);
    }

    return { accepted: true, snapshot: this.getModeSnapshot(params.mode, nowMs) };
  }

  /**
   * Records a failed execution cycle WITHOUT advancing lastSuccessfulCycleAt.
   */
  public recordFailedCycle(params: {
    mode: HeartbeatExecutionMode;
    workerId: string;
    cycleDurationMs: number;
    error: string;
    nowMs?: number;
  }): EngineModeHeartbeatRecord {
    const nowMs = params.nowMs ?? Date.now();
    const rec = this.modeRecords[params.mode];
    rec.cycleSequence += 1;
    rec.totalFailedCycles += 1;
    rec.consecutiveFailedCycles += 1;
    rec.lastCycleDurationMs = Math.max(0, Math.round(params.cycleDurationMs));
    rec.lastError = String(params.error || 'Execution cycle failed').slice(0, 240);
    rec.eventLoopLagP95Ms = this.getEventLoopLagP95Ms();
    this.activeCycleStartByMode[params.mode] = 0;

    if (rec.consecutiveFailedCycles >= REPEATED_CYCLE_FAILURE_THRESHOLD) {
      rec.recovery.status = 'FAILED_CLOSED';
      rec.recovery.startedAtUtc = rec.recovery.startedAtUtc || new Date(nowMs).toISOString();
      rec.recovery.reason = `Suspended automated entries after ${rec.consecutiveFailedCycles} consecutive cycle failures: ${rec.lastError}`;
      rec.recovery.checks.freshHeartbeat = false;
      this.transitionStatus(modeOrSafe(params.mode), 'ENGINE_STALLED', rec.recovery.reason, nowMs);
    } else {
      this.transitionStatus(params.mode, 'ENGINE_RECOVERING', `Cycle failure #${rec.consecutiveFailedCycles}: ${rec.lastError}`, nowMs);
    }

    return this.getModeSnapshot(params.mode, nowMs);
  }

  public markRecovering(
    mode: HeartbeatExecutionMode,
    reason: string,
    nowMs: number = Date.now()
  ): void {
    const rec = this.modeRecords[mode];
    rec.recovery.status = 'RECOVERING';
    rec.recovery.startedAtUtc = rec.recovery.startedAtUtc || new Date(nowMs).toISOString();
    rec.recovery.reason = reason;
    rec.recovery.checks.reconciliationClean = false;
    this.transitionStatus(mode, 'ENGINE_RECOVERING', reason, nowMs);
  }

  public markStopped(mode: HeartbeatExecutionMode, reason: string, nowMs: number = Date.now()): void {
    const rec = this.modeRecords[mode];
    this.activeCycleStartByMode[mode] = 0;
    this.lockManager.release(mode, rec.workerId);
    rec.ownerLockHeld = false;
    rec.recovery.checks.freshHeartbeat = false;
    rec.recovery.status = 'FAILED_CLOSED';
    rec.recovery.reason = reason;
    this.transitionStatus(mode, 'ENGINE_STOPPED', reason, nowMs);
  }

  public updateRecoveryChecklist(
    mode: HeartbeatExecutionMode,
    checks: Partial<SafeRecoveryChecks>,
    meta?: {
      pendingOrdersDetected?: number;
      partialFillsDetected?: number;
      protectiveStopsVerified?: boolean;
      reason?: string;
    },
    nowMs: number = Date.now()
  ): EngineModeHeartbeatRecord {
    const rec = this.modeRecords[mode];
    rec.recovery.checks = { ...rec.recovery.checks, ...checks };
    if (typeof meta?.pendingOrdersDetected === 'number') {
      rec.recovery.pendingOrdersDetected = meta.pendingOrdersDetected;
    }
    if (typeof meta?.partialFillsDetected === 'number') {
      rec.recovery.partialFillsDetected = meta.partialFillsDetected;
    }
    if (typeof meta?.protectiveStopsVerified === 'boolean') {
      rec.recovery.protectiveStopsVerified = meta.protectiveStopsVerified;
    }
    if (meta?.reason) {
      rec.recovery.reason = meta.reason;
    }
    const snap = this.getModeSnapshot(mode, nowMs);
    if (!snap.isStale && Object.values(rec.recovery.checks).every(Boolean) && rec.consecutiveFailedCycles < REPEATED_CYCLE_FAILURE_THRESHOLD) {
      rec.recovery.status = 'VERIFIED';
      rec.recovery.verifiedAtUtc = new Date(nowMs).toISOString();
    } else if (!Object.values(rec.recovery.checks).every(Boolean) && rec.recovery.status === 'VERIFIED') {
      rec.recovery.status = 'RECOVERING';
      this.transitionStatus(mode, 'ENGINE_RECOVERING', meta?.reason || 'Safety check invalidated', nowMs);
    }
    return this.getModeSnapshot(mode, nowMs);
  }

  /**
   * Computes live stall & heartbeat age on read (never caches stale healthy state).
   */
  public getModeSnapshot(mode: HeartbeatExecutionMode, nowMs: number = Date.now()): EngineModeHeartbeatRecord {
    const rec = this.modeRecords[mode];
    const ageMs = rec.lastSuccessfulCycleAt > 0 ? Math.max(0, nowMs - rec.lastSuccessfulCycleAt) : null;
    const activeStart = this.activeCycleStartByMode[mode];
    const inFlightStall = activeStart > 0 && nowMs - activeStart > MAX_PERMITTED_HEARTBEAT_AGE_MS;
    const isStale = ageMs === null ? true : ageMs > MAX_PERMITTED_HEARTBEAT_AGE_MS || inFlightStall;

    let effectiveStatus: EngineLifecycleState = rec.engineStatus;
    if (rec.engineStatus !== 'ENGINE_STOPPED') {
      if (rec.lastSuccessfulCycleAt === 0 && !inFlightStall && rec.consecutiveFailedCycles === 0) {
        effectiveStatus = rec.engineStatus === 'ENGINE_RECOVERING' ? 'ENGINE_RECOVERING' : 'PROCESS_ONLINE';
      } else if (isStale || rec.consecutiveFailedCycles >= REPEATED_CYCLE_FAILURE_THRESHOLD) {
        effectiveStatus = 'ENGINE_STALLED';
        if (rec.engineStatus !== 'ENGINE_STALLED') {
          const reason = inFlightStall
            ? `Execution cycle stalled in-flight (> ${MAX_PERMITTED_HEARTBEAT_AGE_MS / 1000}s)`
            : rec.consecutiveFailedCycles >= REPEATED_CYCLE_FAILURE_THRESHOLD
            ? `${rec.consecutiveFailedCycles} consecutive cycle failures`
            : `Heartbeat stale (${Math.round((ageMs || 0) / 1000)}s > ${MAX_PERMITTED_HEARTBEAT_AGE_MS / 1000}s)`;
          rec.recovery.checks.freshHeartbeat = false;
          if (rec.recovery.status === 'VERIFIED') {
            rec.recovery.status = 'RECOVERING';
            rec.recovery.startedAtUtc = new Date(nowMs).toISOString();
            rec.recovery.reason = reason;
          }
          this.transitionStatus(mode, 'ENGINE_STALLED', reason, nowMs);
        }
      }
    }

    return {
      ...rec,
      engineStatus: effectiveStatus,
      heartbeatAgeMs: ageMs,
      isStale,
      eventLoopLagP95Ms: this.getEventLoopLagP95Ms() || rec.eventLoopLagP95Ms,
      recovery: {
        ...rec.recovery,
        checks: { ...rec.recovery.checks, freshHeartbeat: !isStale },
      },
    };
  }

  /**
   * Fail-closed authorization gate: automated entries require a fresh (< 30s) heartbeat
   * for THIS exact execution mode AND all recovery checks passing.
   */
  public canAuthorizeAutomatedEntries(
    mode: HeartbeatExecutionMode,
    nowMs: number = Date.now()
  ): { authorized: boolean; blockers: string[]; snapshot: EngineModeHeartbeatRecord } {
    const snap = this.getModeSnapshot(mode, nowMs);
    const blockers: string[] = [];

    if (snap.engineStatus === 'ENGINE_STOPPED') {
      blockers.push(`${mode} execution engine is STOPPED.`);
    }
    if (snap.isStale || snap.heartbeatAgeMs === null) {
      blockers.push(
        snap.heartbeatAgeMs === null
          ? `${mode} execution engine has not completed an initial verified cycle yet.`
          : `${mode} execution heartbeat stale (${Math.round(snap.heartbeatAgeMs / 1000)}s > ${MAX_PERMITTED_HEARTBEAT_AGE_MS / 1000}s).`
      );
    }
    if (snap.consecutiveFailedCycles >= REPEATED_CYCLE_FAILURE_THRESHOLD) {
      blockers.push(`${mode} engine hit ${snap.consecutiveFailedCycles} consecutive failed cycles.`);
    }
    if (!snap.ownerLockHeld) {
      blockers.push(`${mode} worker does not hold single-owner execution lock.`);
    }
    if (snap.reconciliationRequired) {
      blockers.push(`EXECUTION_RECONCILIATION_REQUIRED: ${mode} worker ownership changed (prev=${snap.previousWorkerId || 'unknown'}); reconcile pending orders before entry.`);
    }
    const c = snap.recovery.checks;
    if (!c.validMarketData) blockers.push(`${mode} market data validation pending/unhealthy.`);
    if (!c.healthyExchangeConnection) blockers.push(`${mode} exchange connection unverified.`);
    if (!c.reconciliationClean) blockers.push(`${mode} exchange reconciliation not verified clean.`);
    if (!c.validRiskEngineState) blockers.push(`${mode} risk engine state invalid/locked.`);
    if (!c.autoPilotStateValid) blockers.push(`${mode} Auto-Pilot state invalid.`);
    if (!c.noExecutionConflicts) blockers.push(`${mode} unresolved execution conflict active.`);

    return {
      authorized: blockers.length === 0 && snap.recovery.status === 'VERIFIED',
      blockers,
      snapshot: snap,
    };
  }

  public getPublicSummary(nowMs: number = Date.now()) {
    return {
      serverBuildId: this.serverBuildId,
      processId: process.pid,
      uptimeSeconds: Math.round(process.uptime()),
      eventLoopLagP95Ms: this.getEventLoopLagP95Ms(),
      evaluatedAtMs: nowMs,
      evaluatedAtUtc: new Date(nowMs).toISOString(),
      modes: {
        LIVE: this.getModeSnapshot('LIVE', nowMs),
        PAPER: this.getModeSnapshot('PAPER', nowMs),
      },
      endpointHealth: {
        LIVE: this.endpointHealth.getModeSnapshot('LIVE', nowMs),
        PAPER: this.endpointHealth.getModeSnapshot('PAPER', nowMs),
      },
      transitions: this.transitions.slice(0, 30),
    };
  }

  public dispose(): void {
    try {
      this.eventLoopMonitor?.disable();
    } catch {
      // ignore
    }
    this.lockManager.release('LIVE', this.modeRecords.LIVE.workerId);
    this.lockManager.release('PAPER', this.modeRecords.PAPER.workerId);
  }
}

function modeOrSafe(mode: HeartbeatExecutionMode): HeartbeatExecutionMode {
  return mode === 'LIVE' ? 'LIVE' : 'PAPER';
}

const registriesByDir = new Map<string, EngineHeartbeatRegistry>();

export function getOrCreateEngineHeartbeatRegistry(
  dataDir: string,
  options?: { onTransition?: (ev: HeartbeatTransitionEvent) => void; enableEventLoopMonitor?: boolean }
): EngineHeartbeatRegistry {
  const resolved = path.resolve(dataDir || '.');
  let reg = registriesByDir.get(resolved);
  if (!reg) {
    reg = new EngineHeartbeatRegistry({
      dataDir: resolved,
      serverBuildId: SERVER_BUILD_ID,
      onTransition: options?.onTransition,
      enableEventLoopMonitor: options?.enableEventLoopMonitor,
    });
    registriesByDir.set(resolved, reg);
  }
  return reg;
}

/**
 * Wraps any async operation with a strict timeout so a hung upstream promise can
 * never permanently wedge the execution loop.
 */
export async function withOperationTimeout<T>(
  operation: Promise<T>,
  timeoutMs: number,
  label: string
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`${label} timed out after ${timeoutMs}ms`));
    }, Math.max(100, timeoutMs));
  });
  try {
    return await Promise.race([operation, timeoutPromise]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Bounded exponential backoff with jitter for transient REST operations.
 */
export async function executeWithBoundedRetry<T>(
  fn: (attempt: number) => Promise<T>,
  options: {
    maxAttempts?: number;
    baseDelayMs?: number;
    maxDelayMs?: number;
    shouldRetry?: (result: T | null, error: any) => boolean;
  } = {}
): Promise<T> {
  const maxAttempts = Math.max(1, Math.min(4, options.maxAttempts ?? 3));
  const baseDelayMs = Math.max(50, options.baseDelayMs ?? 250);
  const maxDelayMs = Math.max(baseDelayMs, options.maxDelayMs ?? 2500);
  let lastError: any = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const res = await fn(attempt);
      if (attempt < maxAttempts && options.shouldRetry?.(res, null)) {
        const exp = Math.min(maxDelayMs, baseDelayMs * Math.pow(2, attempt - 1));
        const jitter = Math.floor(Math.random() * Math.max(50, exp * 0.35));
        await new Promise((r) => setTimeout(r, exp + jitter));
        continue;
      }
      return res;
    } catch (err: any) {
      lastError = err;
      const retryable = options.shouldRetry ? options.shouldRetry(null, err) : true;
      if (attempt >= maxAttempts || !retryable) {
        throw err;
      }
      const exp = Math.min(maxDelayMs, baseDelayMs * Math.pow(2, attempt - 1));
      const jitter = Math.floor(Math.random() * Math.max(50, exp * 0.35));
      await new Promise((r) => setTimeout(r, exp + jitter));
    }
  }
  throw lastError || new Error('Bounded retry exhausted');
}

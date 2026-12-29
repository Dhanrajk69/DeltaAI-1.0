import fs from 'node:fs';
import path from 'node:path';
import {
  applyPaperDailyGuardReset,
  computePaperDailyGuardSnapshot,
  createEmptyPaperDailyGuardState,
  getPaperGuardUtcDateKey,
  normalizePaperDailyGuardState,
  recordPaperGuardClosedOutcome,
  recordPaperGuardExecutedTrade,
  registerPaperGuardPendingOrder,
  type PaperDailyGuardArchivedTradeLike,
  type PaperDailyGuardPersistedState,
  type PaperDailyGuardSnapshot,
} from '../utils/paperDailyGuard.ts';

export type PaperDailyGuardListener = (
  snapshot: PaperDailyGuardSnapshot,
  reason: 'TRADE' | 'OUTCOME' | 'PENDING_ORDER' | 'RESET' | 'UTC_ROLLOVER' | 'RECOVERY'
) => void;

export interface DailyGuardServiceOptions {
  filePath: string;
  loadArchivedPaperTrades?: () => PaperDailyGuardArchivedTradeLike[];
  onUpdate?: PaperDailyGuardListener;
}

/**
 * Single authoritative Paper-only Daily Guard Service.
 * - Persists state atomically (write tmp + rename)
 * - Uses monotonic `guardVersion` to prevent stale async overwrites
 * - Protects resets with a transaction flag + pre-reset pending order invalidation
 * - Materializes snapshot cache keyed by (guardVersion, utcDate) to eliminate archive scans per tick
 * - Automatically handles UTC day rollover without deleting historical trade records
 * - Strictly PAPER mode only — NEVER reads or modifies LIVE counters or risk limits
 */
export class PaperDailyGuardService {
  private readonly filePath: string;
  private readonly loadArchivedPaperTrades?: () => PaperDailyGuardArchivedTradeLike[];
  private readonly onUpdate?: PaperDailyGuardListener;

  private state: PaperDailyGuardPersistedState | null = null;
  private cachedSnapshot: PaperDailyGuardSnapshot | null = null;
  private cachedKey: string = '';
  private cacheValid = false;

  constructor(options: DailyGuardServiceOptions) {
    this.filePath = options.filePath;
    this.loadArchivedPaperTrades = options.loadArchivedPaperTrades;
    this.onUpdate = options.onUpdate;
  }

  private ensureLoaded(nowMs: number = Date.now()): PaperDailyGuardPersistedState {
    if (!this.state) {
      this.recoverFromDisk(nowMs, false);
    }
    return this.state!;
  }

  private writeAtomic(next: PaperDailyGuardPersistedState): void {
    const dir = path.dirname(this.filePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const tmpPath = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(next, null, 2), 'utf8');
    fs.renameSync(tmpPath, this.filePath);
  }

  private persist(next: PaperDailyGuardPersistedState): void {
    this.state = next;
    try {
      this.writeAtomic(next);
    } catch (err) {
      console.warn('[DailyGuardService] Atomic persist failed:', err);
    }
  }

  private emit(
    snapshot: PaperDailyGuardSnapshot,
    reason: Parameters<PaperDailyGuardListener>[1]
  ): void {
    if (this.onUpdate) {
      try {
        this.onUpdate(snapshot, reason);
      } catch {}
    }
  }

  private rebuildMaterializedSnapshot(
    nowMs: number,
    includeArchive: boolean
  ): PaperDailyGuardSnapshot {
    const st = this.ensureLoaded(nowMs);
    const archived =
      includeArchive && this.loadArchivedPaperTrades
        ? this.loadArchivedPaperTrades()
        : undefined;
    const snap = computePaperDailyGuardSnapshot(st, {
      nowMs,
      archivedPaperTrades: archived,
      cacheValid: true,
    });
    this.cachedSnapshot = snap;
    this.cachedKey = `${st.guardVersion}:${snap.utcDate}:${st.resetInProgress ? '1' : '0'}`;
    this.cacheValid = true;
    return snap;
  }

  /**
   * Startup / crash recovery: loads persisted state, clears any interrupted
   * `resetInProgress` flag while keeping the highest guardVersion and watermark,
   * reconciles with archived Paper trades, and refreshes the materialized cache.
   */
  public recoverFromDisk(
    nowMs: number = Date.now(),
    notify: boolean = true
  ): PaperDailyGuardSnapshot {
    let loaded: PaperDailyGuardPersistedState;
    try {
      if (fs.existsSync(this.filePath)) {
        const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
        loaded = normalizePaperDailyGuardState(parsed, nowMs);
        if (loaded.resetInProgress) {
          loaded = {
            ...loaded,
            resetInProgress: false,
            guardVersion: loaded.guardVersion + 1,
            updatedAt: nowMs,
            lastUpdated: new Date(nowMs).toISOString(),
          };
          this.persist(loaded);
        } else {
          this.state = loaded;
        }
      } else {
        loaded = createEmptyPaperDailyGuardState(nowMs, null, 1);
        this.persist(loaded);
      }
    } catch (err) {
      console.warn('[DailyGuardService] Recovery fallback due to corrupted state file:', err);
      loaded = createEmptyPaperDailyGuardState(nowMs, null, 1);
      this.persist(loaded);
    }

    const snap = this.rebuildMaterializedSnapshot(nowMs, true);
    if (notify) this.emit(snap, 'RECOVERY');
    return snap;
  }

  /**
   * Checks for UTC day boundary rollover (00:00 UTC) without deleting historical records.
   * Distinct from a manual Paper reset (`dailyGuardResetAt` is preserved untouched).
   */
  public checkUtcRollover(nowMs: number = Date.now()): {
    rolledOver: boolean;
    snapshot: PaperDailyGuardSnapshot;
  } {
    const cur = this.ensureLoaded(nowMs);
    const todayUtc = getPaperGuardUtcDateKey(nowMs);
    if (cur.utcDate !== todayUtc) {
      const next: PaperDailyGuardPersistedState = {
        ...cur,
        utcDate: todayUtc,
        guardVersion: cur.guardVersion + 1,
        executedTrades: [],
        closedOutcomes: [],
        updatedAt: nowMs,
        lastUpdated: new Date(nowMs).toISOString(),
      };
      this.persist(next);
      this.cacheValid = false;
      const snap = this.rebuildMaterializedSnapshot(nowMs, false);
      this.emit(snap, 'UTC_ROLLOVER');
      return { rolledOver: true, snapshot: snap };
    }
    return { rolledOver: false, snapshot: this.getSnapshot(nowMs) };
  }

  /**
   * O(1) read from materialized snapshot cache (no archive scan per market tick).
   * Automatically handles UTC rollover and rebuilds if cache was invalidated.
   */
  public getSnapshot(nowMs: number = Date.now()): PaperDailyGuardSnapshot {
    const st = this.ensureLoaded(nowMs);
    const todayUtc = getPaperGuardUtcDateKey(nowMs);
    if (st.utcDate !== todayUtc) {
      return this.checkUtcRollover(nowMs).snapshot;
    }
    const key = `${st.guardVersion}:${todayUtc}:${st.resetInProgress ? '1' : '0'}`;
    if (this.cacheValid && this.cachedSnapshot && this.cachedKey === key) {
      return this.cachedSnapshot;
    }
    return this.rebuildMaterializedSnapshot(nowMs, !this.cacheValid);
  }

  public reconcileWithArchive(nowMs: number = Date.now()): PaperDailyGuardSnapshot {
    this.cacheValid = false;
    return this.rebuildMaterializedSnapshot(nowMs, true);
  }

  public isEntryBlockedByReset(): boolean {
    const st = this.ensureLoaded();
    return Boolean(st.resetInProgress);
  }

  public registerPendingOrder(
    order: { orderId: string; symbol?: string; submittedAt?: number },
    nowMs: number = Date.now()
  ): PaperDailyGuardSnapshot {
    this.checkUtcRollover(nowMs);
    const cur = this.ensureLoaded(nowMs);
    if (cur.resetInProgress) {
      return this.getSnapshot(nowMs);
    }
    const next = registerPaperGuardPendingOrder(cur, { ...order, mode: 'PAPER' }, nowMs);
    if (next.guardVersion !== cur.guardVersion) {
      this.persist(next);
      const snap = this.rebuildMaterializedSnapshot(nowMs, false);
      this.emit(snap, 'PENDING_ORDER');
      return snap;
    }
    return this.getSnapshot(nowMs);
  }

  public recordExecutedTrade(
    entry: {
      id: string;
      positionId?: string;
      orderId?: string;
      tradeGroupId?: string;
      symbol?: string;
      submittedAt?: number;
      timestamp?: number;
      status?: string;
      isOrderPlaced?: boolean;
      isPartialFill?: boolean;
    },
    nowMs: number = Date.now()
  ): PaperDailyGuardSnapshot {
    this.checkUtcRollover(nowMs);
    const cur = this.ensureLoaded(nowMs);
    if (cur.resetInProgress) {
      return this.getSnapshot(nowMs);
    }
    const next = recordPaperGuardExecutedTrade(
      cur,
      {
        ...entry,
        mode: 'PAPER',
        isOrderPlaced: entry.isOrderPlaced !== false,
      },
      nowMs
    );
    if (next.guardVersion !== cur.guardVersion) {
      this.persist(next);
      const snap = this.rebuildMaterializedSnapshot(nowMs, false);
      this.emit(snap, 'TRADE');
      return snap;
    }
    return this.getSnapshot(nowMs);
  }

  public recordClosedOutcome(
    entry: {
      id: string;
      eventId?: string;
      fillId?: string;
      positionId?: string;
      orderId?: string;
      tradeGroupId?: string;
      symbol?: string;
      timestamp?: number;
      pnl?: number;
      grossPnl?: number;
      netRealizedPnl?: number;
      fees?: number;
      commission?: number;
      fundingCosts?: number;
      fundingUsd?: number;
      signedFunding?: number;
      otherCosts?: number;
      isPartial?: boolean;
      isFinalClose?: boolean;
      isLifecycleComplete?: boolean;
      reason?: string;
      status?: string;
    },
    nowMs: number = Date.now()
  ): PaperDailyGuardSnapshot {
    this.checkUtcRollover(nowMs);
    const cur = this.ensureLoaded(nowMs);
    if (cur.resetInProgress) {
      return this.getSnapshot(nowMs);
    }
    const next = recordPaperGuardClosedOutcome(
      cur,
      {
        ...entry,
        mode: 'PAPER',
      },
      nowMs
    );
    if (next.guardVersion !== cur.guardVersion) {
      this.persist(next);
      const snap = this.rebuildMaterializedSnapshot(nowMs, false);
      this.emit(snap, 'OUTCOME');
      return snap;
    }
    return this.getSnapshot(nowMs);
  }

  /**
   * Atomic Paper reset transaction with race-condition protection:
   * 1. Marks `resetInProgress = true` (blocks concurrent new Paper entries)
   * 2. Invalidates all pending pre-reset Paper orders (prevents delayed fill mismatch)
   * 3. Records new `dailyGuardResetAt` watermark & increments monotonic `guardVersion`
   * 4. Invalidates cache, persists atomically, verifies consistency (0/3 & 0/2)
   * 5. Unlocks entries & publishes `PAPER_DAILY_GUARD_UPDATED`
   */
  public resetAtomic(explicitResetAt?: number, nowMs: number = Date.now()): PaperDailyGuardSnapshot {
    const cur = this.ensureLoaded(nowMs);
    // Step 1: lock out concurrent updates / entries
    const lockedState: PaperDailyGuardPersistedState = {
      ...cur,
      resetInProgress: true,
      guardVersion: cur.guardVersion + 1,
      updatedAt: nowMs,
      lastUpdated: new Date(nowMs).toISOString(),
    };
    this.persist(lockedState);

    try {
      // Steps 2–4: establish watermark, invalidate pending orders, reset counts, bump guardVersion
      const resetState = applyPaperDailyGuardReset(nowMs, explicitResetAt, lockedState);
      this.cacheValid = false;
      this.persist(resetState);

      // Step 5: rebuild materialized snapshot from clean reset state (0/3, 0/2)
      const snap = this.rebuildMaterializedSnapshot(resetState.dailyGuardResetAt || nowMs, false);
      this.emit(snap, 'RESET');
      return snap;
    } catch (err) {
      // Roll back stuck reset lock if disk error occurred
      const unlocked: PaperDailyGuardPersistedState = {
        ...cur,
        resetInProgress: false,
        guardVersion: lockedState.guardVersion + 1,
        updatedAt: Date.now(),
        lastUpdated: new Date().toISOString(),
      };
      this.persist(unlocked);
      this.cacheValid = false;
      throw err;
    }
  }
}

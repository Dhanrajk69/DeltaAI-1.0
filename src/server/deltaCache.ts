import crypto from 'crypto';

/**
 * Unified Server-Side Response Cache, In-Flight Request Deduplicator,
 * and Exponential 429 Backoff Controller for Delta Exchange India REST Endpoints.
 *
 * Shared across server.ts (all /api/delta/* & /v2/* routes) and serverAutoEngine.ts
 * so concurrent browser tabs + 24/7 headless polling NEVER trigger HTTP 429 storms.
 */

export const DELTA_CACHE_TTL_POSITIONS_ORDERS_MS = 8_000; // 8s: /v2/positions/margined, /v2/positions?contract_types=call_options,put_options, /v2/orders?state=open
export const DELTA_CACHE_TTL_WALLET_MS = 15_000; // 15s: /v2/wallet/balances
export const DELTA_CACHE_TTL_SHORT_MS = DELTA_CACHE_TTL_POSITIONS_ORDERS_MS; // Alias kept for compatibility
export const DELTA_CACHE_TTL_HISTORY_MS = 30_000; // 30s: /v2/fills*, /v2/orders/history*, /v2/wallet/transactions*, trade/audit history
export const DELTA_CACHE_TTL_DEFAULT_MS = 15_000; // 15s: /v2/profile and other authenticated GET endpoints
export const DELTA_429_BANNER_SUPPRESS_MAX_AGE_MS = 120_000; // 2 minutes silent fallback window
export const DELTA_429_BACKOFF_STEPS_MS = [15_000, 30_000, 60_000] as const;

export const DELTA_THROTTLE_MAX_REQ_PER_SEC = 3; // Strict token-bucket cap: max 3 outbound authenticated requests/sec
export const DELTA_THROTTLE_MIN_SPACING_MS = 250; // Strict sequential spacing: >= 250ms minimum gap between requests
export type DeltaRequestPriority = 'HIGH' | 'NORMAL';

export interface DeltaSignedFetchResult {
  ok: boolean;
  status: number;
  json: any;
  fromCache?: boolean;
  staleFallback?: boolean;
  rateLimited?: boolean;
  cacheAgeMs?: number;
  cooldownRemainingMs?: number;
  suppress429Banner?: boolean;
}

export interface DeltaCacheExecuteOptions {
  /** Explicit cache bypass (e.g. manual [Retry Wallet Sync] button) */
  forceRefresh?: boolean;
  /** Optional explicit TTL override in ms; if omitted or <= 0, resolved by endpoint policy */
  ttlMs?: number;
}

interface CacheEntry {
  result: DeltaSignedFetchResult;
  cachedAt: number;
  expiresAt: number;
  /** Last verified successful payload preserved for silent 429 fallback even after TTL expires or invalidation */
  lastVerifiedResult: DeltaSignedFetchResult | null;
  lastVerifiedAt: number;
  endpointPath: string;
}

interface AccountRateLimitState {
  consecutive429Count: number;
  cooldownUntilMs: number;
  last429AtMs: number;
}

function hashApiKey(apiKey: string): string {
  const clean = String(apiKey || '').trim();
  if (!clean) return 'anon';
  return crypto.createHash('sha256').update(clean).digest('hex').slice(0, 16);
}

/**
 * Classifies outbound authenticated Delta Exchange India requests into priority lanes:
 * - HIGH: Order placement, SL/TP bracket updates, cancellations, and leverage enforcement
 *         (POST /v2/orders, PUT /v2/orders/bracket, PUT /v2/orders, DELETE /v2/orders*, POST .../leverage)
 * - NORMAL: Routine balance, position, open-order, and history polls
 */
export function classifyDeltaRequestPriority(method: string, urlPath: string): DeltaRequestPriority {
  const upperMethod = String(method || 'GET').toUpperCase();
  const lowerPath = String(urlPath || '').toLowerCase();
  if (
    upperMethod === 'POST' ||
    upperMethod === 'PUT' ||
    upperMethod === 'DELETE' ||
    upperMethod === 'PATCH'
  ) {
    if (
      lowerPath.includes('/v2/orders') ||
      lowerPath.includes('/orders/bracket') ||
      lowerPath.includes('/orders/leverage') ||
      lowerPath.includes('/positions/')
    ) {
      return 'HIGH';
    }
    return 'HIGH';
  }
  return 'NORMAL';
}

/**
 * Normalizes a Delta Exchange India path + query string so semantically identical requests
 * share the exact same cache & in-flight deduplication key (strips browser cache-busting params like `_t`).
 */
export function normalizeDeltaEndpointPath(requestPathWithQuery: string): string {
  const raw = String(requestPathWithQuery || '/').trim();
  try {
    const urlObj = new URL(raw.startsWith('http') ? raw : `https://api.india.delta.exchange${raw.startsWith('/') ? raw : `/${raw}`}`);
    const params = Array.from(urlObj.searchParams.entries())
      .filter(([k]) => k !== '_t' && k !== 'force' && k !== 'bypassCache' && k !== 'refresh')
      .sort(([a], [b]) => a.localeCompare(b));
    const qs = new URLSearchParams(params).toString();
    return qs ? `${urlObj.pathname}?${qs}` : urlObj.pathname;
  } catch {
    return raw;
  }
}

/**
 * Determines strict endpoint TTL according to Delta Exchange India rate-limit policy:
 * - 8s for /v2/positions/margined, /v2/positions?contract_types=call_options,put_options, /v2/positions*, /v2/orders?state=open
 * - 15s for /v2/wallet/balances and /v2/wallet*
 * - 30s for /v2/fills*, /v2/orders/history*, /v2/wallet/transactions*, trade/audit history
 * - 15s default for other authenticated GET endpoints
 */
export function resolveDeltaEndpointTtlMs(requestPathWithQuery: string): number {
  const norm = normalizeDeltaEndpointPath(requestPathWithQuery).toLowerCase();
  if (
    norm.startsWith('/v2/fills') ||
    norm.startsWith('/v2/orders/history') ||
    norm.startsWith('/v2/wallet/transactions') ||
    norm.includes('trade-history') ||
    norm.includes('audit')
  ) {
    return DELTA_CACHE_TTL_HISTORY_MS;
  }
  if (norm.startsWith('/v2/wallet/balances') || norm.startsWith('/v2/wallet')) {
    return DELTA_CACHE_TTL_WALLET_MS;
  }
  if (norm.startsWith('/v2/positions') || norm.startsWith('/v2/orders')) {
    return DELTA_CACHE_TTL_POSITIONS_ORDERS_MS;
  }
  return DELTA_CACHE_TTL_DEFAULT_MS;
}

export function isRateLimitResponse(status: number, json: any): boolean {
  if (status === 429) return true;
  const code = String(json?.error?.code || json?.code || '').toLowerCase();
  const msg = String(json?.error?.message || json?.message || '').toLowerCase();
  return (
    code.includes('429') ||
    code.includes('rate_limit') ||
    code.includes('too_many_requests') ||
    msg.includes('rate limit') ||
    msg.includes('too many requests')
  );
}

class DeltaAuthenticatedResponseCache {
  private readonly cache = new Map<string, CacheEntry>();
  private readonly inFlight = new Map<string, Promise<DeltaSignedFetchResult>>();
  private readonly rateLimitByAccount = new Map<string, AccountRateLimitState>();
  private globalCooldownUntilMs = 0;
  private globalConsecutive429Count = 0;

  private buildKey(apiKey: string, normalizedPath: string): string {
    return `${hashApiKey(apiKey)}:${normalizedPath}`;
  }

  private getRateLimitState(accountHash: string): AccountRateLimitState {
    let state = this.rateLimitByAccount.get(accountHash);
    if (!state) {
      state = { consecutive429Count: 0, cooldownUntilMs: 0, last429AtMs: 0 };
      this.rateLimitByAccount.set(accountHash, state);
    }
    return state;
  }

  /**
   * Records an upstream HTTP 429 from Delta Exchange India and activates the
   * exponential cooldown ladder: 15s -> 30s -> 60s.
   */
  public recordRateLimitHit(apiKey: string): { cooldownMs: number; cooldownUntilMs: number; strikeCount: number } {
    const now = Date.now();
    const accountHash = hashApiKey(apiKey);
    const state = this.getRateLimitState(accountHash);
    // Avoid double-counting when both deltaFetch and deltaCache.getOrFetch observe the same 429 response
    if (now - state.last429AtMs < 1500 && state.cooldownUntilMs > now) {
      return {
        cooldownMs: Math.max(0, state.cooldownUntilMs - now),
        cooldownUntilMs: state.cooldownUntilMs,
        strikeCount: state.consecutive429Count,
      };
    }
    state.consecutive429Count += 1;
    state.last429AtMs = now;
    this.globalConsecutive429Count = Math.max(this.globalConsecutive429Count + 1, state.consecutive429Count);

    const stepIdx = Math.min(state.consecutive429Count - 1, DELTA_429_BACKOFF_STEPS_MS.length - 1);
    const cooldownMs = DELTA_429_BACKOFF_STEPS_MS[stepIdx];
    const cooldownUntilMs = now + cooldownMs;

    state.cooldownUntilMs = Math.max(state.cooldownUntilMs, cooldownUntilMs);
    this.globalCooldownUntilMs = Math.max(this.globalCooldownUntilMs, cooldownUntilMs);

    console.warn(
      `[DeltaCache 429 Backoff] Rate limit hit #${state.consecutive429Count} — pausing outbound authenticated requests for ${cooldownMs / 1000}s.`
    );

    return { cooldownMs, cooldownUntilMs: state.cooldownUntilMs, strikeCount: state.consecutive429Count };
  }

  /**
   * Resets exponential backoff counters once a live upstream request succeeds.
   */
  public recordSuccess(apiKey: string): void {
    const accountHash = hashApiKey(apiKey);
    const state = this.rateLimitByAccount.get(accountHash);
    if (state) {
      state.consecutive429Count = 0;
      state.cooldownUntilMs = 0;
    }
    this.globalConsecutive429Count = 0;
    this.globalCooldownUntilMs = 0;
  }

  /**
   * Returns current cooldown status for an account (or global Delta Exchange India cooldown).
   */
  public getCooldownStatus(apiKey?: string): {
    inCooldown: boolean;
    cooldownRemainingMs: number;
    consecutive429Count: number;
  } {
    const now = Date.now();
    const accountHash = apiKey ? hashApiKey(apiKey) : '';
    const state = accountHash ? this.rateLimitByAccount.get(accountHash) : undefined;
    const effectiveUntil = Math.max(state?.cooldownUntilMs || 0, this.globalCooldownUntilMs);
    const remaining = Math.max(0, effectiveUntil - now);
    return {
      inCooldown: remaining > 0,
      cooldownRemainingMs: remaining,
      consecutive429Count: Math.max(state?.consecutive429Count || 0, this.globalConsecutive429Count),
    };
  }

  /**
   * Returns the age (in ms) of the last verified cached wallet or positions snapshot for this account.
   */
  public getLastVerifiedAgeMs(apiKey: string, endpointPrefix = '/v2/wallet'): number | null {
    const prefix = `${hashApiKey(apiKey)}:${endpointPrefix.toLowerCase()}`;
    let newestTs = 0;
    for (const [key, entry] of this.cache.entries()) {
      if (key.toLowerCase().startsWith(prefix) && entry.lastVerifiedAt > newestTs) {
        newestTs = entry.lastVerifiedAt;
      }
    }
    return newestTs > 0 ? Math.max(0, Date.now() - newestTs) : null;
  }

  /**
   * Immediately invalidates wallet, positions, and active orders cache TTLs for an account
   * (called after live order placement, edit, or cancellation).
   * Preserves `lastVerifiedResult` solely so a subsequent 429 can still degrade gracefully.
   */
  public invalidateAccountTradingState(apiKey: string, includeFills = false): void {
    const accountPrefix = `${hashApiKey(apiKey)}:`;
    for (const [key, entry] of this.cache.entries()) {
      if (!key.startsWith(accountPrefix)) continue;
      const lowerPath = entry.endpointPath.toLowerCase();
      const isTradingState =
        lowerPath.startsWith('/v2/wallet') ||
        lowerPath.startsWith('/v2/positions') ||
        (lowerPath.startsWith('/v2/orders') && !lowerPath.startsWith('/v2/orders/history'));
      const isHistory =
        lowerPath.startsWith('/v2/fills') || lowerPath.startsWith('/v2/orders/history');

      if (isTradingState || (includeFills && isHistory)) {
        entry.expiresAt = 0;
      }
    }
  }

  /**
   * Executes an authenticated Delta Exchange India GET request through the shared
   * cache + in-flight deduplicator + 429 exponential backoff shield.
   */
  public async getOrFetch(
    apiKey: string,
    requestPathWithQuery: string,
    fetcher: () => Promise<{ ok: boolean; status: number; json: any }>,
    options?: DeltaCacheExecuteOptions
  ): Promise<DeltaSignedFetchResult> {
    const now = Date.now();
    const normalizedPath = normalizeDeltaEndpointPath(requestPathWithQuery);
    const cacheKey = this.buildKey(apiKey, normalizedPath);
    const forceRefresh = Boolean(options?.forceRefresh);
    const effectiveTtlMs =
      typeof options?.ttlMs === 'number' && options.ttlMs > 0
        ? options.ttlMs
        : resolveDeltaEndpointTtlMs(normalizedPath);

    const existing = this.cache.get(cacheKey);

    // 1. Fresh cache hit (unless explicit manual forceRefresh)
    if (!forceRefresh && existing && existing.expiresAt > now && existing.result.ok) {
      return {
        ...existing.result,
        fromCache: true,
        staleFallback: false,
        rateLimited: false,
        cacheAgeMs: Math.max(0, now - existing.cachedAt),
        cooldownRemainingMs: 0,
        suppress429Banner: true,
      };
    }

    // 2. Active 429 cooldown shield — serve last verified cached snapshot silently without spamming upstream
    const cooldown = this.getCooldownStatus(apiKey);
    if (!forceRefresh && cooldown.inCooldown) {
      if (existing?.lastVerifiedResult) {
        const ageMs = Math.max(0, now - existing.lastVerifiedAt);
        return {
          ...existing.lastVerifiedResult,
          ok: true,
          status: 200,
          fromCache: true,
          staleFallback: true,
          rateLimited: true,
          cacheAgeMs: ageMs,
          cooldownRemainingMs: cooldown.cooldownRemainingMs,
          suppress429Banner: ageMs <= DELTA_429_BANNER_SUPPRESS_MAX_AGE_MS,
        };
      }
      return {
        ok: false,
        status: 429,
        json: {
          success: false,
          error: {
            code: 'HTTP_429_RATE_LIMITED',
            message: `Delta Exchange India rate-limit cooldown active (${Math.ceil(cooldown.cooldownRemainingMs / 1000)}s remaining).`,
          },
        },
        fromCache: false,
        staleFallback: false,
        rateLimited: true,
        cooldownRemainingMs: cooldown.cooldownRemainingMs,
        suppress429Banner: false,
      };
    }

    // 3. In-flight promise deduplication — concurrent browser tabs & serverAutoEngine await ONE outbound call
    const existingInFlight = this.inFlight.get(cacheKey);
    if (existingInFlight) {
      return existingInFlight;
    }

    const sharedPromise: Promise<DeltaSignedFetchResult> = (async () => {
      try {
        const raw = await fetcher();
        const completedAt = Date.now();

        if (isRateLimitResponse(raw.status, raw.json)) {
          const hit = this.recordRateLimitHit(apiKey);
          const latestEntry = this.cache.get(cacheKey);
          if (latestEntry?.lastVerifiedResult) {
            const ageMs = Math.max(0, completedAt - latestEntry.lastVerifiedAt);
            return {
              ...latestEntry.lastVerifiedResult,
              ok: true,
              status: 200,
              fromCache: true,
              staleFallback: true,
              rateLimited: true,
              cacheAgeMs: ageMs,
              cooldownRemainingMs: hit.cooldownMs,
              suppress429Banner: ageMs <= DELTA_429_BANNER_SUPPRESS_MAX_AGE_MS,
            };
          }
          return {
            ok: false,
            status: 429,
            json: raw.json || {
              success: false,
              error: {
                code: 'HTTP_429_RATE_LIMITED',
                message: 'Delta Exchange India HTTP 429 rate limit reached.',
              },
            },
            fromCache: false,
            staleFallback: false,
            rateLimited: true,
            cooldownRemainingMs: hit.cooldownMs,
            suppress429Banner: false,
          };
        }

        if (raw.ok) {
          this.recordSuccess(apiKey);
          const cleanResult: DeltaSignedFetchResult = {
            ok: true,
            status: raw.status,
            json: raw.json,
            fromCache: false,
            staleFallback: false,
            rateLimited: false,
            cacheAgeMs: 0,
            cooldownRemainingMs: 0,
            suppress429Banner: true,
          };
          if (!this.cache.has(cacheKey) && this.cache.size >= 500) {
            const oldestKey = this.cache.keys().next().value;
            if (oldestKey) this.cache.delete(oldestKey);
          }
          this.cache.set(cacheKey, {
            result: cleanResult,
            cachedAt: completedAt,
            expiresAt: completedAt + effectiveTtlMs,
            lastVerifiedResult: cleanResult,
            lastVerifiedAt: completedAt,
            endpointPath: normalizedPath,
          });
          return cleanResult;
        }

        // Non-429 upstream error (e.g., 401/403/5xx): do not overwrite lastVerifiedResult
        return {
          ok: false,
          status: raw.status,
          json: raw.json,
          fromCache: false,
          staleFallback: false,
          rateLimited: false,
          cooldownRemainingMs: 0,
          suppress429Banner: false,
        };
      } finally {
        this.inFlight.delete(cacheKey);
      }
    })();

    this.inFlight.set(cacheKey, sharedPromise);
    return sharedPromise;
  }

  /**
   * Diagnostic stats for server status / monitoring (contains zero secrets or raw API keys).
   */
  public getDiagnostics() {
    const now = Date.now();
    return {
      cachedEntries: this.cache.size,
      inFlightRequests: this.inFlight.size,
      globalCooldownRemainingMs: Math.max(0, this.globalCooldownUntilMs - now),
      globalConsecutive429Count: this.globalConsecutive429Count,
      throttler: deltaThrottler.getDiagnostics(),
    };
  }
}

interface ThrottledTask {
  priority: DeltaRequestPriority;
  label: string;
  enqueuedAt: number;
  run: () => Promise<void>;
}

/**
 * Global Sequential Priority Token-Bucket Throttler for outbound authenticated
 * Delta Exchange India REST requests:
 * - Strictly sequential dispatch (never fires overlapping authenticated bursts)
 * - Max 3 outbound authenticated requests per rolling 1,000ms window
 * - Minimum 250ms spacing between consecutive requests
 * - Strict priority lane: order placement & SL bracket updates (POST /v2/orders,
 *   PUT /v2/orders/bracket, PUT /v2/orders, DELETE /v2/orders*) always jump ahead
 *   of routine balance/position/order polls.
 */
export const DELTA_THROTTLE_TASK_TIMEOUT_MS = 32_000; // Hard outer cap per throttled task to prevent head-of-line stall

class DeltaPriorityThrottler {
  private readonly highQueue: ThrottledTask[] = [];
  private readonly normalQueue: ThrottledTask[] = [];
  private readonly recentDispatchTimestamps: number[] = [];
  private lastDispatchMs = 0;
  private isDraining = false;
  private totalDispatched = 0;
  private totalHighPriorityDispatched = 0;
  private totalTaskTimeouts = 0;

  private pruneWindow(now: number): void {
    const cutoff = now - 1000;
    while (this.recentDispatchTimestamps.length > 0 && this.recentDispatchTimestamps[0] <= cutoff) {
      this.recentDispatchTimestamps.shift();
    }
  }

  private computeWaitMs(now: number): number {
    this.pruneWindow(now);
    const spacingWait = Math.max(0, this.lastDispatchMs + DELTA_THROTTLE_MIN_SPACING_MS - now);
    let bucketWait = 0;
    if (this.recentDispatchTimestamps.length >= DELTA_THROTTLE_MAX_REQ_PER_SEC) {
      const oldest = this.recentDispatchTimestamps[0];
      bucketWait = Math.max(0, oldest + 1000 - now);
    }
    return Math.max(spacingWait, bucketWait);
  }

  private async drain(): Promise<void> {
    if (this.isDraining) return;
    this.isDraining = true;
    try {
      while (this.highQueue.length > 0 || this.normalQueue.length > 0) {
        const waitMs = this.computeWaitMs(Date.now());
        if (waitMs > 0) {
          await new Promise<void>((resolve) => setTimeout(resolve, waitMs));
          // Re-check loop after waking so any newly arrived HIGH priority order jumps ahead of NORMAL polls
          continue;
        }
        const nextTask = this.highQueue.length > 0 ? this.highQueue.shift()! : this.normalQueue.shift()!;
        const dispatchNow = Date.now();
        this.pruneWindow(dispatchNow);
        this.lastDispatchMs = dispatchNow;
        this.recentDispatchTimestamps.push(dispatchNow);
        this.totalDispatched += 1;
        if (nextTask.priority === 'HIGH') {
          this.totalHighPriorityDispatched += 1;
        }
        let timeoutHandle: ReturnType<typeof setTimeout> | null = null;
        try {
          await Promise.race([
            nextTask.run(),
            new Promise<void>((resolve) => {
              timeoutHandle = setTimeout(() => {
                this.totalTaskTimeouts += 1;
                console.warn(
                  `[DeltaThrottler] Outer task guard released hung request (${nextTask.label}) after ${DELTA_THROTTLE_TASK_TIMEOUT_MS}ms.`
                );
                resolve();
              }, DELTA_THROTTLE_TASK_TIMEOUT_MS);
            }),
          ]);
        } finally {
          if (timeoutHandle) clearTimeout(timeoutHandle);
        }
      }
    } finally {
      this.isDraining = false;
      if (this.highQueue.length > 0 || this.normalQueue.length > 0) {
        void this.drain();
      }
    }
  }

  /**
   * Schedules an outbound Delta Exchange India request through the sequential priority
   * token-bucket queue (max 3 req/sec, >=250ms gap).
   */
  public enqueue<T>(
    taskFn: () => Promise<T>,
    priority: DeltaRequestPriority = 'NORMAL',
    label = 'delta-api'
  ): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      let settled = false;
      const safeResolve = (v: T) => {
        if (!settled) {
          settled = true;
          resolve(v);
        }
      };
      const safeReject = (e: any) => {
        if (!settled) {
          settled = true;
          reject(e);
        }
      };
      const timeoutTimer = setTimeout(() => {
        safeReject(new Error(`Delta throttler request timeout (${label})`));
      }, DELTA_THROTTLE_TASK_TIMEOUT_MS + 1000);

      const item: ThrottledTask = {
        priority,
        label,
        enqueuedAt: Date.now(),
        run: async () => {
          try {
            const value = await taskFn();
            clearTimeout(timeoutTimer);
            safeResolve(value);
          } catch (err) {
            clearTimeout(timeoutTimer);
            safeReject(err);
          }
        },
      };
      if (priority === 'HIGH') {
        this.highQueue.push(item);
      } else {
        this.normalQueue.push(item);
      }
      void this.drain();
    });
  }

  public getDiagnostics() {
    const now = Date.now();
    this.pruneWindow(now);
    return {
      maxReqPerSec: DELTA_THROTTLE_MAX_REQ_PER_SEC,
      minSpacingMs: DELTA_THROTTLE_MIN_SPACING_MS,
      highQueueDepth: this.highQueue.length,
      normalQueueDepth: this.normalQueue.length,
      recentRequestsLast1s: this.recentDispatchTimestamps.length,
      totalDispatched: this.totalDispatched,
      totalHighPriorityDispatched: this.totalHighPriorityDispatched,
      totalTaskTimeouts: this.totalTaskTimeouts,
      taskTimeoutMs: DELTA_THROTTLE_TASK_TIMEOUT_MS,
    };
  }
}

export const deltaThrottler = new DeltaPriorityThrottler();
export const deltaCache = new DeltaAuthenticatedResponseCache();

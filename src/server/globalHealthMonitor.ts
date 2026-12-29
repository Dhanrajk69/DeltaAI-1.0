import fs from 'fs';
import path from 'path';
import type { Request, Response, NextFunction } from 'express';
import {
  buildLivePaperParityReport,
  buildSystemHealthReport,
  type LivePaperParityReport,
  type SystemHealthReport,
} from './controlObservability';
import type { ReliabilityRuntimeHub } from './reliabilityEngine';
import type { EngineHeartbeatRegistry } from './engineHeartbeat';
import type { OrderSafetyEngine } from './orderSafetyEngine';
import type { TriggerSafetyService } from './triggerSafetyService';
import type { AdaptiveConfigState } from './aiAnalystService';
import type { PaperDailyGuardSnapshot } from '../utils/paperDailyGuard';
import type {
  CopilotHealthIssue,
  CopilotSubsystemHealth,
  DataIntegrityCheck,
  FrontendClientTelemetrySnapshot,
  FrontendIncidentInput,
  GlobalApplicationHealthSnapshot,
  HealthIssueStatus,
  HealthScopeMode,
  HealthSeverity,
  InstrumentFreshnessCheck,
  ModeIsolatedHealthSummary,
  SubsystemCheckStatus,
} from '../types/copilotHealth';

const SECRET_VALUE_PATTERN = /(AIza[0-9A-Za-z_-]{20,}|sk-[0-9A-Za-z_-]{16,}|Bearer\s+[A-Za-z0-9._-]{16,})/gi;
const MAX_INCIDENTS = 140;
const MAX_LATENCY_SAMPLES = 200;
const STALE_TICK_WARNING_MS = 12_000;
const STALE_TICK_CRITICAL_MS = 30_000;
const FRONTEND_DRIFT_PCT_THRESHOLD = 0.85;

function scrubText(raw: unknown, maxLen = 280): string {
  const s = String(raw ?? '').replace(SECRET_VALUE_PATTERN, '[REDACTED]').trim();
  return s.length > maxLen ? `${s.slice(0, maxLen)}…` : s;
}

function worstStatus(a: SubsystemCheckStatus, b: SubsystemCheckStatus): SubsystemCheckStatus {
  const rank: Record<SubsystemCheckStatus, number> = {
    UNKNOWN: 0,
    HEALTHY: 1,
    WARNING: 2,
    DEGRADED: 3,
    OFFLINE: 4,
  };
  return rank[b] > rank[a] ? b : a;
}

function issueSeverityToStatus(sev: HealthSeverity): SubsystemCheckStatus {
  if (sev === 'CRITICAL') return 'OFFLINE';
  if (sev === 'HIGH') return 'DEGRADED';
  if (sev === 'MEDIUM' || sev === 'LOW') return 'WARNING';
  return 'HEALTHY';
}

interface StoredIncident {
  fingerprint: string;
  affectedTarget: string;
  category: CopilotHealthIssue['category'];
  severity: HealthSeverity;
  mode: HealthScopeMode;
  description: string;
  firstOccurredAtMs: number;
  lastOccurredAtMs: number;
  frequency: number;
  errorDetails: string;
  evidence: Record<string, string | number | boolean | null>;
  suggestedFix: string;
  confirmedFault: boolean;
}

interface PersistedIssueMeta {
  status: HealthIssueStatus;
  updatedAtMs: number;
}

export interface GlobalHealthMonitorContext {
  dataDir: string;
  relHub: ReliabilityRuntimeHub;
  hbRegistry: EngineHeartbeatRegistry;
  orderSafety: OrderSafetyEngine;
  triggerSafety: TriggerSafetyService;
  adaptiveConfig: AdaptiveConfigState | null;
  controlState: Record<string, any> | null;
  markets: Record<string, any>;
  hasGeminiApiKey: boolean;
  hasDeltaApiCredentials: boolean;
  isLiveApiAuthenticated: boolean;
  wsUpstreamConnected: boolean;
  wsClientCount: number;
  lastUpstreamMessageTimeMs: number;
  autoEngineStatus: Record<string, any> | null;
  liveOpenPositions: Array<{
    symbol?: string;
    side?: string;
    contracts?: number;
    entryPrice?: number;
    stopLoss?: number | null;
    activeStopLoss?: number | null;
    initialStopLoss?: number | null;
    profitLadderStage?: number | null;
    unrealizedPnl?: number | null;
  }>;
  paperOpenPositions: Array<{
    symbol?: string;
    side?: string;
    contracts?: number;
    entryPrice?: number;
    stopLoss?: number | null;
    activeStopLoss?: number | null;
    initialStopLoss?: number | null;
    profitLadderStage?: number | null;
    unrealizedPnl?: number | null;
  }>;
  liveTradeHistory: any[];
  paperTradeHistory: any[];
  liveAuditLogs: any[];
  paperAuditLogs: any[];
  paperDailyGuard: PaperDailyGuardSnapshot | null;
  notificationsConfigured: boolean;
  telegramConfigured: boolean;
  pushConfigured: boolean;
}

export class GlobalHealthMonitorService {
  private readonly dataDir: string;
  private readonly issueStatePath: string;
  private readonly bootMetaPath: string;
  private readonly processStartMs: number = Date.now();

  private incidents = new Map<string, StoredIncident>();
  private issueStatuses = new Map<string, PersistedIssueMeta>();
  private frontendSnapshot: FrontendClientTelemetrySnapshot | null = null;
  private lastSuccessfulMonitorAtMs: number = Date.now();

  // Passive API request telemetry
  private apiTotalRequests = 0;
  private apiFailedRequests = 0;
  private apiRateLimitedCount = 0;
  private apiLatenciesMs: number[] = [];
  private unexpectedRestartsEstimate: number | null = null;

  constructor(dataDir: string) {
    this.dataDir = path.resolve(dataDir);
    this.issueStatePath = path.join(this.dataDir, 'copilot-issue-states.json');
    this.bootMetaPath = path.join(this.dataDir, 'copilot-process-boot.json');
    this.loadIssueStatuses();
    this.trackBootTransition();
  }

  private loadIssueStatuses() {
    try {
      if (!fs.existsSync(this.issueStatePath)) return;
      const parsed = JSON.parse(fs.readFileSync(this.issueStatePath, 'utf8'));
      if (parsed && typeof parsed === 'object') {
        for (const [k, v] of Object.entries(parsed)) {
          const val = v as any;
          if (val && ['OPEN', 'INVESTIGATING', 'RESOLVED', 'DISMISSED'].includes(val.status)) {
            this.issueStatuses.set(k, {
              status: val.status,
              updatedAtMs: Number(val.updatedAtMs || Date.now()),
            });
          }
        }
      }
    } catch {
      // Non-fatal
    }
  }

  private persistIssueStatuses() {
    try {
      if (!fs.existsSync(this.dataDir)) {
        fs.mkdirSync(this.dataDir, { recursive: true });
      }
      const obj: Record<string, PersistedIssueMeta> = {};
      for (const [k, v] of this.issueStatuses.entries()) {
        obj[k] = v;
      }
      const tmp = `${this.issueStatePath}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), 'utf8');
      fs.renameSync(tmp, this.issueStatePath);
    } catch {
      // Non-fatal
    }
  }

  private trackBootTransition() {
    try {
      if (!fs.existsSync(this.dataDir)) {
        fs.mkdirSync(this.dataDir, { recursive: true });
      }
      let prevBootCount = 0;
      let prevCleanShutdown = true;
      if (fs.existsSync(this.bootMetaPath)) {
        const prev = JSON.parse(fs.readFileSync(this.bootMetaPath, 'utf8'));
        prevBootCount = Number(prev?.bootCount || 0);
        prevCleanShutdown = Boolean(prev?.cleanShutdown);
      }
      this.unexpectedRestartsEstimate = prevBootCount > 0 && !prevCleanShutdown ? prevBootCount : 0;
      fs.writeFileSync(
        this.bootMetaPath,
        JSON.stringify({
          bootCount: prevBootCount + 1,
          lastBootAtMs: this.processStartMs,
          pid: process.pid,
          cleanShutdown: false,
        }),
        'utf8'
      );
    } catch {
      this.unexpectedRestartsEstimate = null;
    }
  }

  public markCleanShutdown() {
    try {
      if (fs.existsSync(this.bootMetaPath)) {
        const prev = JSON.parse(fs.readFileSync(this.bootMetaPath, 'utf8'));
        fs.writeFileSync(
          this.bootMetaPath,
          JSON.stringify({ ...prev, cleanShutdown: true, shutdownAtMs: Date.now() }),
          'utf8'
        );
      }
    } catch {
      // ignore
    }
  }

  public createApiTrackerMiddleware() {
    return (req: Request, res: Response, next: NextFunction) => {
      const url = String(req.originalUrl || req.url || '');
      if (!url.startsWith('/api/') && !url.startsWith('/v2/')) {
        return next();
      }
      const startedAt = Date.now();
      res.on('finish', () => {
        const duration = Math.max(0, Date.now() - startedAt);
        this.apiTotalRequests += 1;
        this.apiLatenciesMs.push(duration);
        if (this.apiLatenciesMs.length > MAX_LATENCY_SAMPLES) {
          this.apiLatenciesMs.shift();
        }
        if (res.statusCode === 429) {
          this.apiRateLimitedCount += 1;
        }
        if (res.statusCode >= 500) {
          this.apiFailedRequests += 1;
          const cleanEndpoint = scrubText(url.split('?')[0], 96);
          const inferredMode: HealthScopeMode =
            url.includes('/paper') ? 'PAPER' : url.includes('/v2/') || url.includes('/live') ? 'LIVE' : 'SHARED';
          this.recordIncident({
            fingerprint: `be-api-5xx:${cleanEndpoint}`,
            category: 'BACKEND',
            severity: 'HIGH',
            mode: inferredMode,
            affectedTarget: cleanEndpoint,
            description: `Backend route ${cleanEndpoint} returned HTTP ${res.statusCode}.`,
            errorDetails: `HTTP ${res.statusCode} after ${duration}ms`,
            evidence: { endpoint: cleanEndpoint, statusCode: res.statusCode, latencyMs: duration },
            suggestedFix: `Inspect server route handler for ${cleanEndpoint} and upstream API dependencies.`,
            confirmedFault: true,
          });
        }
      });
      next();
    };
  }

  public recordIncident(params: {
    fingerprint: string;
    category: CopilotHealthIssue['category'];
    severity: HealthSeverity;
    mode: HealthScopeMode;
    affectedTarget: string;
    description: string;
    errorDetails: string;
    occurredAtMs?: number;
    evidence?: Record<string, string | number | boolean | null>;
    suggestedFix?: string;
    confirmedFault?: boolean;
  }) {
    const now = params.occurredAtMs ?? Date.now();
    const fp = `${params.mode}:${scrubText(params.fingerprint, 120)}`;
    const existing = this.incidents.get(fp);

    if (existing) {
      existing.lastOccurredAtMs = Math.max(existing.lastOccurredAtMs, now);
      existing.frequency += 1;
      existing.severity = params.severity;
      existing.errorDetails = scrubText(params.errorDetails, 280);
      if (params.evidence) existing.evidence = params.evidence;
    } else {
      if (this.incidents.size >= MAX_INCIDENTS) {
        const oldestKey = Array.from(this.incidents.entries()).sort(
          (a, b) => a[1].lastOccurredAtMs - b[1].lastOccurredAtMs
        )[0]?.[0];
        if (oldestKey) this.incidents.delete(oldestKey);
      }
      this.incidents.set(fp, {
        fingerprint: fp,
        affectedTarget: scrubText(params.affectedTarget, 120),
        category: params.category,
        severity: params.severity,
        mode: params.mode,
        description: scrubText(params.description, 260),
        firstOccurredAtMs: now,
        lastOccurredAtMs: now,
        frequency: 1,
        errorDetails: scrubText(params.errorDetails, 280),
        evidence: params.evidence || {},
        suggestedFix: scrubText(
          params.suggestedFix || 'Review detailed error logs and verify subsystem configuration.',
          240
        ),
        confirmedFault: params.confirmedFault !== false,
      });
    }

    // Re-open resolved issue if it recurs later
    const st = this.issueStatuses.get(fp);
    if (st && st.status === 'RESOLVED' && now > st.updatedAtMs) {
      this.issueStatuses.set(fp, { status: 'OPEN', updatedAtMs: now });
      this.persistIssueStatuses();
    }
  }

  public ingestFrontendTelemetry(payload: {
    snapshot?: FrontendClientTelemetrySnapshot | null;
    incidents?: FrontendIncidentInput[];
  }) {
    if (payload.snapshot && typeof payload.snapshot === 'object') {
      this.frontendSnapshot = {
        ...payload.snapshot,
        capturedAtMs: Number(payload.snapshot.capturedAtMs || Date.now()),
        activeMode: payload.snapshot.activeMode === 'LIVE' ? 'LIVE' : 'PAPER',
        selectedSymbol: scrubText(payload.snapshot.selectedSymbol || 'BTCUSDT', 24),
        displayedMarkPrice:
          typeof payload.snapshot.displayedMarkPrice === 'number' &&
          Number.isFinite(payload.snapshot.displayedMarkPrice)
            ? payload.snapshot.displayedMarkPrice
            : null,
        displayedOpenPositionsCount: Number(payload.snapshot.displayedOpenPositionsCount || 0),
        wsClientStatus: payload.snapshot.wsClientStatus ? scrubText(payload.snapshot.wsClientStatus, 32) : null,
        wsLastTickMs: payload.snapshot.wsLastTickMs ?? null,
        wsLastCandleMs: payload.snapshot.wsLastCandleMs ?? null,
        wsLatencyMs: payload.snapshot.wsLatencyMs ?? null,
        layoutOverflowDetected: Boolean(payload.snapshot.layoutOverflowDetected),
        viewportWidth: Number(payload.snapshot.viewportWidth || 0),
        scrollWidth: Number(payload.snapshot.scrollWidth || 0),
      };
    }

    if (Array.isArray(payload.incidents)) {
      for (const item of payload.incidents.slice(0, 30)) {
        if (!item || !item.fingerprint) continue;
        this.recordIncident({
          fingerprint: `fe:${item.fingerprint}`,
          category: 'FRONTEND',
          severity: item.severity || 'MEDIUM',
          mode: item.mode === 'LIVE' || item.mode === 'PAPER' ? item.mode : 'SHARED',
          affectedTarget: item.affectedTarget || 'Frontend UI',
          description: item.description || 'Frontend runtime incident reported',
          errorDetails: item.errorDetails || 'Unknown browser error',
          occurredAtMs: Number(item.occurredAtMs || Date.now()),
          evidence: item.evidence,
          suggestedFix:
            item.category === 'LAYOUT_OVERFLOW'
              ? 'Check responsive container widths and table overflow wrappers at current viewport size.'
              : item.category === 'API_FAILURE'
              ? 'Verify backend endpoint health, network connectivity, and rate limits.'
              : 'Inspect browser console trace and component props around the affected view.',
          confirmedFault: true,
        });
      }
    }
  }

  public updateIssueStatus(issueIdOrFingerprint: string, status: HealthIssueStatus): boolean {
    if (!['OPEN', 'INVESTIGATING', 'RESOLVED', 'DISMISSED'].includes(status)) {
      return false;
    }
    this.issueStatuses.set(issueIdOrFingerprint, {
      status,
      updatedAtMs: Date.now(),
    });
    this.persistIssueStatuses();
    return true;
  }

  private getApiLatencyStats() {
    if (this.apiLatenciesMs.length === 0) {
      return { avgMs: null, p95Ms: null, errRatePct: null };
    }
    const sorted = [...this.apiLatenciesMs].sort((a, b) => a - b);
    const sum = sorted.reduce((acc, v) => acc + v, 0);
    const avgMs = Math.round(sum / sorted.length);
    const p95Idx = Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95));
    const p95Ms = Math.round(sorted[p95Idx]);
    const errRatePct =
      this.apiTotalRequests > 0
        ? Number(((this.apiFailedRequests / this.apiTotalRequests) * 100).toFixed(2))
        : 0;
    return { avgMs, p95Ms, errRatePct };
  }

  private inspectStorageIntegrity(): {
    ok: boolean;
    detail: string;
    invalidFiles: string[];
  } {
    const checkFiles = [
      'config.json',
      'paper_trade_history.json',
      'live_trade_history.json',
      'paper_daily_guard.json',
    ];
    const invalidFiles: string[] = [];
    let checked = 0;

    for (const file of checkFiles) {
      const fullPath = path.resolve(this.dataDir, file);
      if (!fullPath.startsWith(this.dataDir + path.sep)) continue;
      if (!fs.existsSync(fullPath)) continue;
      checked += 1;
      try {
        const raw = fs.readFileSync(fullPath, 'utf8');
        if (raw.trim()) JSON.parse(raw);
      } catch {
        invalidFiles.push(file);
      }
    }

    if (invalidFiles.length > 0) {
      return {
        ok: false,
        detail: `Corrupt or unreadable JSON store(s): ${invalidFiles.join(', ')}`,
        invalidFiles,
      };
    }
    return {
      ok: true,
      detail: `Verified ${checked} local persistence store(s) in DATA_DIR`,
      invalidFiles: [],
    };
  }

  private buildModeSummary(params: {
    mode: 'LIVE' | 'PAPER';
    ctx: GlobalHealthMonitorContext;
    hbSummary: ReturnType<EngineHeartbeatRegistry['getPublicSummary']>;
    parity: LivePaperParityReport;
    modeIssues: CopilotHealthIssue[];
  }): ModeIsolatedHealthSummary {
    const { mode, ctx, hbSummary, parity, modeIssues } = params;
    const modeHb = hbSummary.modes[mode];
    const openPositions = mode === 'LIVE' ? ctx.liveOpenPositions : ctx.paperOpenPositions;
    const tradeHistory = mode === 'LIVE' ? ctx.liveTradeHistory : ctx.paperTradeHistory;
    const auditLogs = mode === 'LIVE' ? ctx.liveAuditLogs : ctx.paperAuditLogs;

    const reconciliation = ctx.relHub.lastReconciliationByMode?.[mode] || null;
    const watchdog = ctx.relHub.getPublicStatus(mode).watchdog;
    const orderList = ctx.orderSafety.getOrdersByMode(mode);
    const activeOrders = orderList.filter(
      (o) => !['FILLED', 'CANCELLED', 'EXPIRED', 'FAILED'].includes(o.state)
    );
    const duplicateBlocks = ctx.triggerSafety.validator.getDuplicateBlockCount(mode);

    const missingStopCount = openPositions.filter((p) => {
      const contracts = Math.abs(Number(p.contracts || 0));
      if (contracts <= 0) return false;
      const sl = Number(p.activeStopLoss ?? p.stopLoss ?? 0);
      return !Number.isFinite(sl) || sl <= 0;
    }).length;

    const crossContaminationCount =
      mode === 'PAPER'
        ? parity.isolationCounts.paperCrossContaminationCount +
          parity.isolationCounts.paperAuditContaminationCount
        : parity.isolationCounts.liveCrossContaminationCount +
          parity.isolationCounts.liveAuditContaminationCount;

    const runtimeErrorCount = modeIssues.filter((i) => i.status === 'OPEN' || i.status === 'INVESTIGATING').length;
    const criticalOrHigh = modeIssues.some(
      (i) => (i.status === 'OPEN' || i.status === 'INVESTIGATING') && (i.severity === 'CRITICAL' || i.severity === 'HIGH')
    );

    let overallStatus: SubsystemCheckStatus = 'HEALTHY';
    if (missingStopCount > 0 || crossContaminationCount > 0 || reconciliation?.status === 'DISCREPANCY_PAUSED') {
      overallStatus = 'OFFLINE';
    } else if (modeHb.isStale || modeHb.consecutiveFailedCycles >= 3 || criticalOrHigh) {
      overallStatus = 'DEGRADED';
    } else if (modeHb.lastError || watchdog.stopSyncSummary.failed > 0 || runtimeErrorCount > 0) {
      overallStatus = 'WARNING';
    }

    const ctrl = ctx.controlState || {};
    return {
      mode,
      overallStatus,
      worker: {
        running: Boolean(modeHb.processOnline),
        engineStatus: modeHb.engineStatus,
        workerId: modeHb.workerId || null,
        cycleSequence: modeHb.cycleSequence,
        lastHeartbeatAtMs: modeHb.lastHeartbeatAt || null,
        lastSuccessfulCycleAtMs: modeHb.lastSuccessfulCycleAt || null,
        heartbeatAgeMs: modeHb.heartbeatAgeMs,
        maxPermittedHeartbeatAgeMs: modeHb.maxPermittedHeartbeatAgeMs,
        isStale: Boolean(modeHb.isStale),
        consecutiveFailedCycles: modeHb.consecutiveFailedCycles,
        lastCycleDurationMs: modeHb.lastCycleDurationMs ?? null,
        ownerLockHeld: Boolean(modeHb.ownerLockHeld),
        lastError: modeHb.lastError || null,
      },
      positions: {
        openCount: openPositions.length,
        protectiveStopsVerified: missingStopCount === 0,
        missingStopCount,
        reconciliationStatus: reconciliation ? reconciliation.status : 'NOT_YET_RUN',
        newEntriesPaused: Boolean(reconciliation?.newEntriesPaused),
        pauseReason: reconciliation?.pauseReason ?? null,
      },
      orders: {
        trackedOpenCount: activeOrders.length,
        duplicateBlocks,
      },
      records: {
        tradeHistoryCount: tradeHistory.length,
        auditLogCount: auditLogs.length,
        crossContaminationCount,
      },
      dailyGuard:
        mode === 'PAPER' && ctx.paperDailyGuard
          ? {
              tradesToday: ctx.paperDailyGuard.tradesToday,
              maxTradesPerDay: ctx.paperDailyGuard.maxDailyTrades,
              dailyLosses: ctx.paperDailyGuard.dailyLosses,
              consecutiveLosses: ctx.paperDailyGuard.consecutiveLosses,
              blocked: Boolean(ctx.paperDailyGuard.isLocked),
              blockReason: ctx.paperDailyGuard.blockingReason || ctx.paperDailyGuard.lockReason || null,
            }
          : null,
      runtimeErrorCount,
      openIssueCount: runtimeErrorCount,
    };
  }

  public evaluateGlobalHealth(ctx: GlobalHealthMonitorContext): GlobalApplicationHealthSnapshot {
    const nowMs = Date.now();
    const hbSummary = ctx.hbRegistry.getPublicSummary();
    const apiStats = this.getApiLatencyStats();
    const storageCheck = this.inspectStorageIntegrity();
    const mem = process.memoryUsage();
    const rssMb = Math.round(mem.rss / (1024 * 1024));
    const heapUsedMb = Math.round(mem.heapUsed / (1024 * 1024));
    const heapTotalMb = Math.round(mem.heapTotal / (1024 * 1024));
    const autoStatus = ctx.autoEngineStatus || {};

    const sysHealth: SystemHealthReport = buildSystemHealthReport({
      dataDir: ctx.dataDir,
      relHub: ctx.relHub,
      orderSafetyActiveCount: ctx.orderSafety.getPublicSnapshot().activeOrderCount,
      orderSafetyDuplicateBlocks: ctx.orderSafety.getPublicSnapshot().duplicateBlocksCount,
      adaptiveConfig: ctx.adaptiveConfig,
      hasGeminiApiKey: ctx.hasGeminiApiKey,
      hasDeltaApiCredentials: ctx.hasDeltaApiCredentials,
      isLiveApiAuthenticated: ctx.isLiveApiAuthenticated,
      wsUpstreamConnected: ctx.wsUpstreamConnected,
      wsClientCount: ctx.wsClientCount,
      lastMarketTickMs: ctx.lastUpstreamMessageTimeMs,
      autoEngineStatus: {
        running: Boolean(autoStatus.running ?? true),
        lastHeartbeatMs:
          Number(
            hbSummary.modes.LIVE.lastSuccessfulCycleAt ||
              hbSummary.modes.PAPER.lastSuccessfulCycleAt ||
              autoStatus.lastSuccessfulCycleAt ||
              autoStatus.lastEngineTickAt ||
              0
          ) || undefined,
        lastError: autoStatus.lastError ? String(autoStatus.lastError) : null,
        killSwitchActive: Boolean(ctx.controlState?.killSwitchActive),
        engineStatus:
          autoStatus.tradingMode === 'PAPER'
            ? hbSummary.modes.PAPER.engineStatus
            : hbSummary.modes.LIVE.engineStatus,
        workerId:
          autoStatus.tradingMode === 'PAPER'
            ? hbSummary.modes.PAPER.workerId
            : hbSummary.modes.LIVE.workerId,
        cycleSequence:
          autoStatus.tradingMode === 'PAPER'
            ? hbSummary.modes.PAPER.cycleSequence
            : hbSummary.modes.LIVE.cycleSequence,
        serverBuildId: hbSummary.serverBuildId,
        isStale:
          autoStatus.tradingMode === 'PAPER'
            ? hbSummary.modes.PAPER.isStale
            : hbSummary.modes.LIVE.isStale,
        eventLoopLagP95Ms: hbSummary.eventLoopLagP95Ms,
      },
      controlState: ctx.controlState,
      notificationsConfigured: ctx.notificationsConfigured,
      telegramConfigured: ctx.telegramConfigured,
      pushConfigured: ctx.pushConfigured,
      frontendHeartbeatHeaderMs: this.frontendSnapshot?.capturedAtMs ?? null,
    });

    const parity = buildLivePaperParityReport({
      dataDir: ctx.dataDir,
      adaptiveConfig: ctx.adaptiveConfig,
      hasDeltaCredentials: ctx.hasDeltaApiCredentials,
    });

    // 1. Market data freshness per tracked instrument (WS connected !== fresh!)
    const marketDataBySymbol: InstrumentFreshnessCheck[] = [];
    for (const [sym, mkt] of Object.entries(ctx.markets || {})) {
      if (!mkt || typeof mkt !== 'object') continue;
      const mark = Number(mkt.markPrice || 0);
      const index = Number(mkt.indexPrice || 0);
      const lastTickMs = Number(mkt.lastTickAt || ctx.lastUpstreamMessageTimeMs || 0) || null;
      const tickAgeMs = lastTickMs ? Math.max(0, nowMs - lastTickMs) : null;
      const bid = Number(mkt.bestBid || 0);
      const ask = Number(mkt.bestAsk || 0);
      const spreadPct =
        bid > 0 && ask > 0 && mark > 0 ? Number((((ask - bid) / mark) * 100).toFixed(3)) : null;

      let status: SubsystemCheckStatus = 'HEALTHY';
      let issue: string | null = null;
      if (!Number.isFinite(mark) || mark <= 0) {
        status = 'OFFLINE';
        issue = 'Missing or zero mark price';
      } else if (tickAgeMs === null) {
        status = 'UNKNOWN';
        issue = 'Tick timestamp not yet observed';
      } else if (tickAgeMs > STALE_TICK_CRITICAL_MS) {
        status = 'DEGRADED';
        issue = `Stale ticker (${Math.round(tickAgeMs / 1000)}s old > 30s limit)`;
      } else if (tickAgeMs > STALE_TICK_WARNING_MS) {
        status = 'WARNING';
        issue = `Delayed ticker (${Math.round(tickAgeMs / 1000)}s old)`;
      } else if (spreadPct !== null && spreadPct > 0.65) {
        status = 'WARNING';
        issue = `Wide spread (${spreadPct}%)`;
      }

      marketDataBySymbol.push({
        symbol: sym,
        markPrice: Number.isFinite(mark) && mark > 0 ? mark : null,
        indexPrice: Number.isFinite(index) && index > 0 ? index : null,
        lastTickMs,
        tickAgeMs,
        spreadPct,
        status,
        issue,
      });
    }

    // 2. Synthesize current live condition issues (with real evidence, no fabricated faults)
    const detectedIssues = new Map<string, CopilotHealthIssue>();
    const addConditionIssue = (params: {
      fingerprint: string;
      affectedTarget: string;
      category: CopilotHealthIssue['category'];
      severity: HealthSeverity;
      mode: HealthScopeMode;
      description: string;
      errorDetails: string;
      evidence: Record<string, string | number | boolean | null>;
      suggestedFix: string;
      confirmedFault: boolean;
      occurredAtMs?: number;
      frequency?: number;
    }) => {
      const fullKey = `${params.mode}:${params.fingerprint}`;
      const persistedMeta = this.issueStatuses.get(fullKey);
      const ts = params.occurredAtMs ?? nowMs;
      detectedIssues.set(fullKey, {
        id: fullKey,
        fingerprint: fullKey,
        affectedTarget: params.affectedTarget,
        category: params.category,
        severity: params.severity,
        mode: params.mode,
        description: params.description,
        firstOccurredAtMs: ts,
        lastOccurredAtMs: ts,
        frequency: params.frequency ?? 1,
        errorDetails: params.errorDetails,
        evidence: params.evidence,
        suggestedFix: params.suggestedFix,
        status: persistedMeta?.status || 'OPEN',
        confirmedFault: params.confirmedFault,
      });
    };

    // Merge ring-buffer runtime incidents (backend + frontend)
    for (const inc of this.incidents.values()) {
      const persistedMeta = this.issueStatuses.get(inc.fingerprint);
      detectedIssues.set(inc.fingerprint, {
        id: inc.fingerprint,
        fingerprint: inc.fingerprint,
        affectedTarget: inc.affectedTarget,
        category: inc.category,
        severity: inc.severity,
        mode: inc.mode,
        description: inc.description,
        firstOccurredAtMs: inc.firstOccurredAtMs,
        lastOccurredAtMs: inc.lastOccurredAtMs,
        frequency: inc.frequency,
        errorDetails: inc.errorDetails,
        evidence: inc.evidence,
        suggestedFix: inc.suggestedFix,
        status: persistedMeta?.status || 'OPEN',
        confirmedFault: inc.confirmedFault,
      });
    }

    // Event loop pressure check
    if (hbSummary.eventLoopLagP95Ms > 120) {
      addConditionIssue({
        fingerprint: 'be-event-loop-lag',
        affectedTarget: 'Node.js Event Loop',
        category: 'BACKEND',
        severity: hbSummary.eventLoopLagP95Ms > 300 ? 'HIGH' : 'MEDIUM',
        mode: 'SHARED',
        description: `Backend event loop P95 lag elevated at ${hbSummary.eventLoopLagP95Ms}ms.`,
        errorDetails: `eventLoopLagP95Ms=${hbSummary.eventLoopLagP95Ms}ms`,
        evidence: { eventLoopLagP95Ms: hbSummary.eventLoopLagP95Ms, heapUsedMb, rssMb },
        suggestedFix: 'Check synchronous JSON parsing or heavy archive scans on the main thread.',
        confirmedFault: true,
      });
    }

    if (!storageCheck.ok) {
      addConditionIssue({
        fingerprint: 'be-storage-json-corrupt',
        affectedTarget: 'DATA_DIR Persistence',
        category: 'BACKEND',
        severity: 'CRITICAL',
        mode: 'SHARED',
        description: storageCheck.detail,
        errorDetails: storageCheck.invalidFiles.join(', '),
        evidence: { invalidFiles: storageCheck.invalidFiles.join(', ') },
        suggestedFix: 'Inspect malformed JSON store in DATA_DIR and restore from clean backup.',
        confirmedFault: true,
      });
    }

    // Check stale worker loops separately per mode (running process != healthy loop!)
    for (const mode of ['LIVE', 'PAPER'] as const) {
      const mHb = hbSummary.modes[mode];
      const armedForMode =
        mode === 'PAPER'
          ? Boolean(ctx.controlState?.autoExecuteEnabled_paper ?? ctx.controlState?.sniperAutoPilotArmed)
          : Boolean(ctx.controlState?.autoExecuteEnabled_live ?? ctx.controlState?.sniperAutoPilotArmed);

      if (mHb.isStale && armedForMode) {
        addConditionIssue({
          fingerprint: 'worker-heartbeat-stale',
          affectedTarget: `Auto Engine Worker (${mode})`,
          category: 'TRADING_INFRA',
          severity: 'CRITICAL',
          mode,
          description: `${mode} execution loop heartbeat is stale (${Math.round((mHb.heartbeatAgeMs || 0) / 1000)}s > 30s limit).`,
          errorDetails: mHb.lastError || `heartbeatAgeMs=${mHb.heartbeatAgeMs}`,
          evidence: {
            mode,
            heartbeatAgeMs: mHb.heartbeatAgeMs,
            cycleSequence: mHb.cycleSequence,
            consecutiveFailedCycles: mHb.consecutiveFailedCycles,
          },
          suggestedFix: 'Inspect serverAutoEngine cycle error logs and verify Delta API / candle feeds.',
          confirmedFault: true,
          occurredAtMs: mHb.lastHeartbeatAt || nowMs,
        });
      }

      if (mHb.consecutiveFailedCycles >= 3) {
        addConditionIssue({
          fingerprint: 'worker-cycle-failures',
          affectedTarget: `Auto Engine Cycles (${mode})`,
          category: 'TRADING_INFRA',
          severity: 'HIGH',
          mode,
          description: `${mode} worker recorded ${mHb.consecutiveFailedCycles} consecutive failed cycles.`,
          errorDetails: mHb.lastError || 'Consecutive cycle failures',
          evidence: {
            mode,
            consecutiveFailedCycles: mHb.consecutiveFailedCycles,
            totalFailedCycles: mHb.totalFailedCycles,
          },
          suggestedFix: 'Review latest worker exception and downstream Delta/market endpoints.',
          confirmedFault: true,
        });
      }

      const openList = mode === 'LIVE' ? ctx.liveOpenPositions : ctx.paperOpenPositions;
      for (const pos of openList) {
        const contracts = Math.abs(Number(pos.contracts || 0));
        if (contracts <= 0) continue;
        const sym = String(pos.symbol || 'UNKNOWN').toUpperCase();
        const entry = Number(pos.entryPrice || 0);
        const activeSl = Number(pos.activeStopLoss ?? pos.stopLoss ?? 0);
        const initSl = Number(pos.initialStopLoss ?? 0);

        if (!Number.isFinite(activeSl) || activeSl <= 0) {
          addConditionIssue({
            fingerprint: `missing-protective-stop:${sym}`,
            affectedTarget: `Position Protection (${mode} ${sym})`,
            category: 'DATA_INTEGRITY',
            severity: 'CRITICAL',
            mode,
            description: `Open ${mode} position on ${sym} (${contracts} cts) lacks a valid active Stop-Loss.`,
            errorDetails: `activeStopLoss=${activeSl}, entryPrice=${entry}`,
            evidence: { mode, symbol: sym, contracts, entryPrice: entry, activeStopLoss: activeSl },
            suggestedFix: 'Verify protective stop order on exchange/Paper monitor immediately.',
            confirmedFault: true,
          });
        } else if (initSl > 0 && pos.side) {
          const isLong = String(pos.side).toUpperCase() === 'LONG';
          const widenedStop = (isLong && activeSl < initSl * 0.995) || (!isLong && activeSl > initSl * 1.005);
          if (widenedStop) {
            addConditionIssue({
              fingerprint: `sl-widened-beyond-initial:${sym}`,
              affectedTarget: `Stop-Loss Integrity (${mode} ${sym})`,
              category: 'DATA_INTEGRITY',
              severity: 'HIGH',
              mode,
              description: `Active SL ($${activeSl}) on ${mode} ${sym} is looser than initial SL ($${initSl}).`,
              errorDetails: `side=${pos.side}, initialSL=${initSl}, activeSL=${activeSl}`,
              evidence: { mode, symbol: sym, initialStopLoss: initSl, activeStopLoss: activeSl },
              suggestedFix: 'Audit Profit Ladder / rescue adjustments for unauthorized stop widening.',
              confirmedFault: true,
            });
          }
        }
      }

      const rec = ctx.relHub.lastReconciliationByMode?.[mode];
      if (rec?.status === 'DISCREPANCY_PAUSED') {
        addConditionIssue({
          fingerprint: 'reconciliation-discrepancy',
          affectedTarget: `Exchange Reconciliation (${mode})`,
          category: 'DATA_INTEGRITY',
          severity: 'CRITICAL',
          mode,
          description: rec.pauseReason || rec.summary,
          errorDetails: `${rec.discrepancies.length} discrepancy(ies) detected`,
          evidence: {
            mode,
            internalPositionCount: rec.internalPositionCount,
            exchangePositionCount: rec.exchangePositionCount,
            discrepancyCount: rec.discrepancies.length,
          },
          suggestedFix: 'Run manual reconciliation or verify open positions/orders on Delta Exchange.',
          confirmedFault: true,
          occurredAtMs: rec.reconciledAt,
        });
      }
    }

    // Market data connectivity / staleness checks
    if (!ctx.wsUpstreamConnected) {
      addConditionIssue({
        fingerprint: 'md-ws-disconnected',
        affectedTarget: 'Delta Upstream WebSocket',
        category: 'MARKET_DATA',
        severity: 'HIGH',
        mode: 'SHARED',
        description: 'Upstream WebSocket feed to wss://socket.india.delta.exchange is disconnected.',
        errorDetails: 'upstreamConnected=false',
        evidence: {
          wsUpstreamConnected: false,
          lastTickAgeMs: ctx.lastUpstreamMessageTimeMs ? nowMs - ctx.lastUpstreamMessageTimeMs : null,
        },
        suggestedFix: 'Verify outbound WebSocket connectivity and await automatic exponential backoff reconnect.',
        confirmedFault: true,
      });
    }

    const stalePairs = marketDataBySymbol.filter((m) => m.status === 'DEGRADED' || m.status === 'OFFLINE');
    if (stalePairs.length > 0) {
      addConditionIssue({
        fingerprint: 'md-stale-instruments',
        affectedTarget: `Market Data (${stalePairs.map((s) => s.symbol).join(', ')})`,
        category: 'MARKET_DATA',
        severity: stalePairs.some((s) => s.status === 'OFFLINE') ? 'HIGH' : 'MEDIUM',
        mode: 'SHARED',
        description: `${stalePairs.length} tracked instrument(s) have stale or missing price ticks.`,
        errorDetails: stalePairs.map((s) => `${s.symbol}: ${s.issue}`).join(' | '),
        evidence: {
          staleCount: stalePairs.length,
          symbols: stalePairs.map((s) => s.symbol).join(', '),
        },
        suggestedFix: 'Inspect REST ticker sync interval and WebSocket ticker subscriptions.',
        confirmedFault: true,
      });
    }

    // Live / Paper isolation violation check
    if (parity.overallParity === 'FAILED') {
      addConditionIssue({
        fingerprint: 'parity-isolation-violation',
        affectedTarget: 'Live / Paper Data Isolation',
        category: 'DATA_INTEGRITY',
        severity: 'CRITICAL',
        mode: 'SHARED',
        description: `Cross-contamination detected between Live and Paper runtime records (${parity.failedCount} failed check(s)).`,
        errorDetails: `paperContam=${parity.isolationCounts.paperCrossContaminationCount}, liveContam=${parity.isolationCounts.liveCrossContaminationCount}`,
        evidence: {
          paperCrossContaminationCount: parity.isolationCounts.paperCrossContaminationCount,
          liveCrossContaminationCount: parity.isolationCounts.liveCrossContaminationCount,
        },
        suggestedFix: 'Inspect Parity Monitor and quarantine mis-tagged records immediately.',
        confirmedFault: true,
      });
    }

    // Frontend vs Backend value mismatch check (when frontend telemetry has been posted)
    const integrityChecks: DataIntegrityCheck[] = [
      {
        id: 'parity-isolation',
        label: 'Live / Paper Record Isolation',
        mode: 'SHARED',
        status: parity.overallParity === 'VERIFIED' ? 'PASS' : parity.overallParity === 'WARNING' ? 'WARNING' : 'FAIL',
        detail: `Paper records: ${parity.isolationCounts.paperHistoryCount} (${parity.isolationCounts.paperCrossContaminationCount} contam) · Live records: ${parity.isolationCounts.liveHistoryCount} (${parity.isolationCounts.liveCrossContaminationCount} contam)`,
        checkedAtMs: nowMs,
      },
      {
        id: 'storage-integrity',
        label: 'Persistence Store JSON Integrity',
        mode: 'SHARED',
        status: storageCheck.ok ? 'PASS' : 'FAIL',
        detail: storageCheck.detail,
        checkedAtMs: nowMs,
      },
      {
        id: 'live-reconciliation',
        label: 'LIVE Exchange Position & Order Sync',
        mode: 'LIVE',
        status: ctx.relHub.lastReconciliationByMode?.LIVE
          ? ctx.relHub.lastReconciliationByMode.LIVE.status === 'CLEAN'
            ? 'PASS'
            : 'FAIL'
          : 'UNKNOWN',
        detail: ctx.relHub.lastReconciliationByMode?.LIVE
          ? ctx.relHub.lastReconciliationByMode.LIVE.summary
          : 'No LIVE reconciliation run recorded in this session yet.',
        checkedAtMs: ctx.relHub.lastReconciliationByMode?.LIVE?.reconciledAt ?? nowMs,
      },
      {
        id: 'paper-reconciliation',
        label: 'PAPER Position & Daily Guard Sync',
        mode: 'PAPER',
        status: ctx.paperDailyGuard
          ? ctx.relHub.lastReconciliationByMode?.PAPER?.status === 'DISCREPANCY_PAUSED'
            ? 'FAIL'
            : 'PASS'
          : 'UNKNOWN',
        detail: ctx.paperDailyGuard
          ? `Paper Daily Guard ${ctx.paperDailyGuard.tradesToday}/${ctx.paperDailyGuard.maxDailyTrades} trades · ${ctx.paperOpenPositions.length} open paper position(s)`
          : 'Paper Daily Guard snapshot unavailable.',
        checkedAtMs: nowMs,
      },
    ];

    if (this.frontendSnapshot) {
      const fe = this.frontendSnapshot;
      const feSym = fe.selectedSymbol.toUpperCase();
      const beMarket = ctx.markets?.[feSym];
      const beMark = Number(beMarket?.markPrice || 0);
      if (fe.displayedMarkPrice && beMark > 0) {
        const diffPct = (Math.abs(fe.displayedMarkPrice - beMark) / beMark) * 100;
        const drifted = diffPct > FRONTEND_DRIFT_PCT_THRESHOLD;
        integrityChecks.push({
          id: 'fe-be-mark-sync',
          label: `Frontend vs Backend Mark Sync (${feSym})`,
          mode: fe.activeMode,
          status: drifted ? 'WARNING' : 'PASS',
          detail: `UI $${fe.displayedMarkPrice.toFixed(2)} vs Server $${beMark.toFixed(2)} (${diffPct.toFixed(2)}% delta)`,
          checkedAtMs: fe.capturedAtMs,
        });
        if (drifted) {
          addConditionIssue({
            fingerprint: `fe-be-mark-drift:${feSym}`,
            affectedTarget: `UI Price Display (${feSym})`,
            category: 'DATA_INTEGRITY',
            severity: 'MEDIUM',
            mode: fe.activeMode,
            description: `Displayed price ($${fe.displayedMarkPrice.toFixed(2)}) differs from backend mark ($${beMark.toFixed(2)}) by ${diffPct.toFixed(2)}%.`,
            errorDetails: `diffPct=${diffPct.toFixed(2)}%`,
            evidence: { symbol: feSym, uiMark: fe.displayedMarkPrice, serverMark: beMark },
            suggestedFix: 'Verify browser WebSocket connection status and trigger live market resync.',
            confirmedFault: false,
            occurredAtMs: fe.capturedAtMs,
          });
        }
      }
    } else {
      integrityChecks.push({
        id: 'fe-be-telemetry',
        label: 'Frontend Browser Telemetry Link',
        mode: 'SHARED',
        status: 'UNKNOWN',
        detail: 'Waiting for first browser telemetry report.',
        checkedAtMs: nowMs,
      });
    }

    // 3. Build normalized subsystem checks across the 5 required categories
    const subsystems: CopilotSubsystemHealth[] = [
      {
        id: 'be_express_api',
        name: 'Backend REST API & Process',
        category: 'BACKEND',
        mode: 'SHARED',
        status:
          apiStats.errRatePct !== null && apiStats.errRatePct > 5
            ? 'DEGRADED'
            : hbSummary.eventLoopLagP95Ms > 200
            ? 'WARNING'
            : 'HEALTHY',
        freshnessMs: 0,
        sourceTimestampMs: nowMs,
        latencyMs: apiStats.avgMs,
        detail: `Uptime ${Math.round(process.uptime())}s · Event loop P95 ${hbSummary.eventLoopLagP95Ms}ms · Heap ${heapUsedMb}/${heapTotalMb}MB`,
      },
      {
        id: 'be_storage_persistence',
        name: 'Local JSON / JSONL Persistence',
        category: 'BACKEND',
        mode: 'SHARED',
        status: storageCheck.ok ? 'HEALTHY' : 'OFFLINE',
        freshnessMs: 0,
        sourceTimestampMs: nowMs,
        latencyMs: null,
        detail: storageCheck.detail,
      },
      {
        id: 'fe_browser_runtime',
        name: 'Frontend UI & Network Runtime',
        category: 'FRONTEND',
        mode: this.frontendSnapshot?.activeMode ?? 'SHARED',
        status: this.frontendSnapshot
          ? Array.from(detectedIssues.values()).some(
              (i) => i.category === 'FRONTEND' && i.status === 'OPEN' && (i.severity === 'CRITICAL' || i.severity === 'HIGH')
            )
            ? 'DEGRADED'
            : this.frontendSnapshot.layoutOverflowDetected
            ? 'WARNING'
            : 'HEALTHY'
          : 'UNKNOWN',
        freshnessMs: this.frontendSnapshot ? Math.max(0, nowMs - this.frontendSnapshot.capturedAtMs) : null,
        sourceTimestampMs: this.frontendSnapshot?.capturedAtMs ?? null,
        latencyMs: this.frontendSnapshot?.wsLatencyMs ?? null,
        detail: this.frontendSnapshot
          ? `Mode ${this.frontendSnapshot.activeMode} · WS ${this.frontendSnapshot.wsClientStatus || 'UNKNOWN'} · Viewport ${this.frontendSnapshot.viewportWidth}px`
          : 'No browser telemetry observed yet in this session.',
      },
      {
        id: 'md_upstream_ws',
        name: 'Delta WebSocket & Ticker Feed',
        category: 'MARKET_DATA',
        mode: 'SHARED',
        status: !ctx.wsUpstreamConnected
          ? 'OFFLINE'
          : stalePairs.length > 0
          ? 'WARNING'
          : 'HEALTHY',
        freshnessMs: ctx.lastUpstreamMessageTimeMs ? Math.max(0, nowMs - ctx.lastUpstreamMessageTimeMs) : null,
        sourceTimestampMs: ctx.lastUpstreamMessageTimeMs || null,
        latencyMs: null,
        detail: `${ctx.wsUpstreamConnected ? 'Upstream Connected' : 'Upstream Disconnected'} · ${ctx.wsClientCount} local client(s) · ${stalePairs.length} stale pair(s)`,
      },
      {
        id: 'infra_intelligent_gate',
        name: 'Intelligent Gate & Strategy Services',
        category: 'TRADING_INFRA',
        mode: 'SHARED',
        status: sysHealth.subsystems.find((s) => s.id === 'strategy_engine')?.status === 'OFFLINE' ? 'OFFLINE' : 'HEALTHY',
        freshnessMs: hbSummary.modes.LIVE.heartbeatAgeMs ?? hbSummary.modes.PAPER.heartbeatAgeMs,
        sourceTimestampMs: nowMs,
        latencyMs: null,
        detail: '4 strategies (SMC FVG, $50 SWING, $25 PA SNIPER, $15 MICRO) + Options Lab ready',
      },
      {
        id: 'infra_live_worker',
        name: 'Execution & Auto-Pilot Worker (LIVE)',
        category: 'TRADING_INFRA',
        mode: 'LIVE',
        status: hbSummary.modes.LIVE.isStale
          ? 'WARNING'
          : hbSummary.modes.LIVE.consecutiveFailedCycles >= 3
          ? 'DEGRADED'
          : 'HEALTHY',
        freshnessMs: hbSummary.modes.LIVE.heartbeatAgeMs,
        sourceTimestampMs: hbSummary.modes.LIVE.lastHeartbeatAt || null,
        latencyMs: hbSummary.modes.LIVE.lastCycleDurationMs ?? null,
        detail: `Status ${hbSummary.modes.LIVE.engineStatus} · Cycle #${hbSummary.modes.LIVE.cycleSequence} · Lock ${hbSummary.modes.LIVE.ownerLockHeld ? 'HELD' : 'FREE'}`,
      },
      {
        id: 'infra_paper_worker',
        name: 'Execution & Auto-Pilot Worker (PAPER)',
        category: 'TRADING_INFRA',
        mode: 'PAPER',
        status: hbSummary.modes.PAPER.isStale
          ? 'WARNING'
          : hbSummary.modes.PAPER.consecutiveFailedCycles >= 3
          ? 'DEGRADED'
          : 'HEALTHY',
        freshnessMs: hbSummary.modes.PAPER.heartbeatAgeMs,
        sourceTimestampMs: hbSummary.modes.PAPER.lastHeartbeatAt || null,
        latencyMs: hbSummary.modes.PAPER.lastCycleDurationMs ?? null,
        detail: `Status ${hbSummary.modes.PAPER.engineStatus} · Cycle #${hbSummary.modes.PAPER.cycleSequence} · Lock ${hbSummary.modes.PAPER.ownerLockHeld ? 'HELD' : 'FREE'}`,
      },
      {
        id: 'infra_gemini_ai',
        name: 'Gemini AI & Copilot Intelligence',
        category: 'BACKEND',
        mode: 'SHARED',
        status: ctx.hasGeminiApiKey ? 'HEALTHY' : 'WARNING',
        freshnessMs: 0,
        sourceTimestampMs: nowMs,
        latencyMs: null,
        detail: ctx.hasGeminiApiKey ? 'Server-side Gemini API key configured' : 'Gemini API key not configured',
      },
    ];

    const issuesList = Array.from(detectedIssues.values()).sort((a, b) => {
      const sevOrder: Record<HealthSeverity, number> = {
        CRITICAL: 0,
        HIGH: 1,
        MEDIUM: 2,
        LOW: 3,
        INFORMATIONAL: 4,
      };
      if (a.status !== b.status) {
        if (a.status === 'OPEN' || a.status === 'INVESTIGATING') return -1;
        if (b.status === 'OPEN' || b.status === 'INVESTIGATING') return 1;
      }
      if (sevOrder[a.severity] !== sevOrder[b.severity]) {
        return sevOrder[a.severity] - sevOrder[b.severity];
      }
      return b.lastOccurredAtMs - a.lastOccurredAtMs;
    });

    const liveSummary = this.buildModeSummary({
      mode: 'LIVE',
      ctx,
      hbSummary,
      parity,
      modeIssues: issuesList.filter((i) => i.mode === 'LIVE'),
    });

    const paperSummary = this.buildModeSummary({
      mode: 'PAPER',
      ctx,
      hbSummary,
      parity,
      modeIssues: issuesList.filter((i) => i.mode === 'PAPER'),
    });

    const activeIssues = issuesList.filter((i) => i.status === 'OPEN' || i.status === 'INVESTIGATING');
    const issueCounts = {
      critical: activeIssues.filter((i) => i.severity === 'CRITICAL').length,
      high: activeIssues.filter((i) => i.severity === 'HIGH').length,
      medium: activeIssues.filter((i) => i.severity === 'MEDIUM').length,
      low: activeIssues.filter((i) => i.severity === 'LOW').length,
      informational: activeIssues.filter((i) => i.severity === 'INFORMATIONAL').length,
      openTotal: activeIssues.length,
    };

    let overallStatus: SubsystemCheckStatus = 'HEALTHY';
    for (const s of subsystems) {
      if (s.status !== 'UNKNOWN') {
        overallStatus = worstStatus(overallStatus, s.status);
      }
    }
    for (const iss of activeIssues) {
      overallStatus = worstStatus(overallStatus, issueSeverityToStatus(iss.severity));
    }

    this.lastSuccessfulMonitorAtMs = nowMs;

    return {
      evaluatedAtMs: nowMs,
      serverTimeUtc: new Date(nowMs).toISOString(),
      lastSuccessfulMonitorAtMs: this.lastSuccessfulMonitorAtMs,
      overallStatus,
      backendProcess: {
        uptimeSeconds: Math.round(process.uptime()),
        serverBuildId: hbSummary.serverBuildId,
        eventLoopLagP95Ms: Number.isFinite(hbSummary.eventLoopLagP95Ms) ? hbSummary.eventLoopLagP95Ms : null,
        memoryRssMb: rssMb,
        heapUsedMb,
        heapTotalMb,
        unexpectedRestartsEstimate: this.unexpectedRestartsEstimate,
        apiAvgLatencyMs: apiStats.avgMs,
        apiP95LatencyMs: apiStats.p95Ms,
        apiErrorRatePct: apiStats.errRatePct,
        apiTotalRequests: this.apiTotalRequests,
        apiFailedRequests: this.apiFailedRequests,
        apiRateLimitedCount: this.apiRateLimitedCount,
      },
      subsystems,
      healthyServicesCount: subsystems.filter((s) => s.status === 'HEALTHY').length,
      degradedServicesCount: subsystems.filter(
        (s) => s.status === 'WARNING' || s.status === 'DEGRADED' || s.status === 'OFFLINE'
      ).length,
      unknownServicesCount: subsystems.filter((s) => s.status === 'UNKNOWN').length,
      marketDataBySymbol,
      integrityChecks,
      liveSummary,
      paperSummary,
      issues: issuesList,
      issueCounts,
      frontendSnapshot: this.frontendSnapshot,
    };
  }
}

let singletonGlobalHealthMonitor: GlobalHealthMonitorService | null = null;

export function getOrCreateGlobalHealthMonitor(dataDir: string): GlobalHealthMonitorService {
  if (!singletonGlobalHealthMonitor) {
    singletonGlobalHealthMonitor = new GlobalHealthMonitorService(dataDir);
  }
  return singletonGlobalHealthMonitor;
}

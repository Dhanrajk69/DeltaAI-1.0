import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type { GlobalApplicationHealthSnapshot, HealthScopeMode, HealthSeverity } from '../types/copilotHealth';
import type {
  ApplicationQAReport,
  CopilotArchitectureSnapshot,
  CopilotAuditRecord,
  CopilotComponentStatus,
  CopilotKnowledgeEntry,
  CopilotOrchestratorResponse,
  CopilotSchedulerConfig,
  CopilotServiceComponentId,
  MonitoringJobId,
  MonitoringJobState,
  Part6RecommendationsPayload,
} from '../types/copilotGovernance';
import type { PositionValidationBatchResponse, CopilotEventsIntelligencePayload } from '../types/copilotIntelligence';

const KNOWLEDGE_BASE_VERSION = '2026.12.1';
const SECRET_PATTERN = /(AIza[0-9A-Za-z_-]{20,}|sk-[0-9A-Za-z_-]{16,}|Bearer\s+[A-Za-z0-9._-]{16,})/gi;
const MAX_ALERTS = 30;
const ALERT_DEDUPE_WINDOW_MS = 10 * 60 * 1000;

function scrub(raw: unknown, maxLen = 280): string {
  const s = String(raw ?? '').replace(SECRET_PATTERN, '[REDACTED]').trim();
  return s.length > maxLen ? `${s.slice(0, maxLen)}…` : s;
}

const DEFAULT_KNOWLEDGE_SEED: CopilotKnowledgeEntry[] = [
  {
    id: 'kb-arch-separation',
    category: 'ARCHITECTURE',
    title: 'Copilot Observer-Only Architecture',
    summary: 'Global Intelligence Copilot runs as an independent observer/advisory service layer. Trading engines, Risk Engine, Kill Switch, and protective stops continue operating even if Copilot stops or degrades.',
    source: 'src/server/copilotBackendArchitecture.ts',
    version: KNOWLEDGE_BASE_VERSION,
    lastUpdatedAtMs: Date.UTC(2026, 11, 26),
    authoritative: true,
    aiOverwriteBlocked: true,
  },
  {
    id: 'kb-strategy-five',
    category: 'STRATEGY_RULE',
    title: 'Five Active Strategies & Ownership Preservation',
    summary: 'DeltaAI operates $15 Micro, $25 PA SNIPER, $50 Swing, SMC FVG Sweep, and Options Lab. Every open position retains its original ownerStrategyId; Copilot never transfers strategy ownership.',
    source: 'src/utils/strategyContext.ts',
    version: KNOWLEDGE_BASE_VERSION,
    lastUpdatedAtMs: Date.UTC(2026, 11, 26),
    authoritative: true,
    aiOverwriteBlocked: true,
  },
  {
    id: 'kb-risk-guard',
    category: 'RISK_RULE',
    title: 'Authoritative Risk & Daily Guard Controls',
    summary: 'Hard 1.0% equity risk ceiling per trade, max 2 concurrent perpetual positions, 3 daily perpetual trades / 2 consecutive SL halt (UTC rollover), and strict Live vs Paper isolation.',
    source: 'src/utils/pairSpecs.ts + src/server/dailyGuardService.ts',
    version: KNOWLEDGE_BASE_VERSION,
    lastUpdatedAtMs: Date.UTC(2026, 11, 26),
    authoritative: true,
    aiOverwriteBlocked: true,
  },
  {
    id: 'kb-gate-behavior',
    category: 'GATE_BEHAVIOR',
    title: 'Confluence Gate & Account Safety Reporting',
    summary: 'Strategy Gates and Account-Level Safety (Kill Switch, 3-SL Lock, Circuit Breaker) are evaluated and reported separately. Gates are never marked clear when allGatesPassed is false.',
    source: 'src/utils/unifiedConfluence.ts',
    version: KNOWLEDGE_BASE_VERSION,
    lastUpdatedAtMs: Date.UTC(2026, 11, 26),
    authoritative: true,
    aiOverwriteBlocked: true,
  },
  {
    id: 'kb-autopilot',
    category: 'AUTOPILOT',
    title: 'Auto-Pilot Authority Boundaries',
    summary: 'Auto-Pilot execution authority is controlled exclusively by server-side safety gates and operator controls. Copilot cannot alter, enable, or bypass them.',
    source: 'src/server/serverAutoEngine.ts',
    version: KNOWLEDGE_BASE_VERSION,
    lastUpdatedAtMs: Date.UTC(2026, 11, 26),
    authoritative: true,
    aiOverwriteBlocked: true,
  },
  {
    id: 'kb-profit-ladder',
    category: 'PROFIT_LADDER',
    title: 'Profit Ladder & Smart Target Validation',
    summary: 'Fee-buffered breakeven and monotonic trailing stop progression are preserved across TP1/TP2/TP3 and runners. Smart Target Validation never upsizes positions merely to force a closer USD target.',
    source: 'src/utils/smartTargetValidator.ts',
    version: KNOWLEDGE_BASE_VERSION,
    lastUpdatedAtMs: Date.UTC(2026, 11, 26),
    authoritative: true,
    aiOverwriteBlocked: true,
  },
  {
    id: 'kb-options-lab',
    category: 'OPTIONS_LAB',
    title: 'Options Lab Defined-Risk & Multi-Leg Rules',
    summary: 'Options Lab enforces live chain freshness, executable bid/ask net P&L, BUY-first multi-leg ordering, defined-risk collateral checks, and isolated Paper vs Live performance analytics.',
    source: 'src/server/optionsStrategyCoordinator.ts',
    version: KNOWLEDGE_BASE_VERSION,
    lastUpdatedAtMs: Date.UTC(2026, 11, 26),
    authoritative: true,
    aiOverwriteBlocked: true,
  },
  {
    id: 'kb-known-bug-ws-vs-hb',
    category: 'KNOWN_BUG',
    title: 'WebSocket Connected Does Not Guarantee Healthy Worker Loop',
    summary: 'Execution engine heartbeat staleness and market WebSocket connectivity are independent subsystems. RCA always checks both separately.',
    source: 'src/server/globalHealthMonitor.ts',
    version: KNOWLEDGE_BASE_VERSION,
    lastUpdatedAtMs: Date.UTC(2026, 11, 26),
    authoritative: true,
    aiOverwriteBlocked: true,
  },
  {
    id: 'kb-approved-fix-paper-sl',
    category: 'APPROVED_FIX',
    title: 'Tick-Level Paper SL/TP & Atomic Paper Daily Guard',
    summary: 'Paper positions evaluate SL/TP on every live tick and candle high/low spike via the single atomic close path, and Paper Daily Guard reads a single authoritative UTC source.',
    source: 'tests/paper_sl_tp_monitor.test.ts + tests/paper_daily_guard_sync.test.ts',
    version: KNOWLEDGE_BASE_VERSION,
    lastUpdatedAtMs: Date.UTC(2026, 11, 26),
    authoritative: true,
    aiOverwriteBlocked: true,
  },
  {
    id: 'kb-decision-no-auto-tune',
    category: 'DESIGN_DECISION',
    title: 'No Automatic Strategy Weight or Size Tuning',
    summary: 'Copilot recommends walk-forward research when sample size is sufficient (>= 10 closed trades per strategy per mode) and never auto-modifies Trading Intelligence weights, thresholds, or position sizes.',
    source: 'Operator Policy (Parts 3–7)',
    version: KNOWLEDGE_BASE_VERSION,
    lastUpdatedAtMs: Date.UTC(2026, 11, 26),
    authoritative: true,
    aiOverwriteBlocked: true,
  },
];

export class CopilotMemoryService {
  private readonly kbPath: string;
  private entries: CopilotKnowledgeEntry[] = [...DEFAULT_KNOWLEDGE_SEED];

  constructor(dataDir: string) {
    this.kbPath = path.join(path.resolve(dataDir), 'copilot-knowledge-base.json');
    this.loadOrSeed();
  }

  private loadOrSeed() {
    try {
      if (fs.existsSync(this.kbPath)) {
        const parsed = JSON.parse(fs.readFileSync(this.kbPath, 'utf8'));
        if (Array.isArray(parsed?.entries) && parsed.entries.length > 0) {
          // Keep authoritative seed entries intact; never let external file remove or downgrade them
          const merged = new Map<string, CopilotKnowledgeEntry>();
          for (const e of DEFAULT_KNOWLEDGE_SEED) merged.set(e.id, e);
          for (const e of parsed.entries) {
            if (e && typeof e.id === 'string' && !merged.has(e.id)) {
              merged.set(e.id, { ...e, authoritative: true, aiOverwriteBlocked: true });
            }
          }
          this.entries = Array.from(merged.values());
          return;
        }
      }
      const dir = path.dirname(this.kbPath);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(
        this.kbPath,
        JSON.stringify({ version: KNOWLEDGE_BASE_VERSION, entries: this.entries }, null, 2),
        'utf8'
      );
    } catch {
      this.entries = [...DEFAULT_KNOWLEDGE_SEED];
    }
  }

  public getKnowledgeBase(): {
    version: string;
    totalEntries: number;
    aiOverwriteBlocked: true;
    entries: CopilotKnowledgeEntry[];
  } {
    return {
      version: KNOWLEDGE_BASE_VERSION,
      totalEntries: this.entries.length,
      aiOverwriteBlocked: true,
      entries: [...this.entries],
    };
  }

  public attemptAiOverwrite(_entryId: string): { allowed: false; reason: string } {
    return {
      allowed: false,
      reason: 'Authoritative knowledge base entries are protected from AI-generated overwrites.',
    };
  }
}

export class CopilotAuditService {
  private readonly logPath: string;
  private memoryTail: CopilotAuditRecord[] = [];

  constructor(dataDir: string) {
    this.logPath = path.join(path.resolve(dataDir), 'copilot-audit-log.jsonl');
  }

  public record(input: Omit<CopilotAuditRecord, 'id' | 'timestampMs'>): CopilotAuditRecord {
    const rec: CopilotAuditRecord = {
      id: `aud-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
      timestampMs: Date.now(),
      mode: input.mode,
      service: input.service,
      eventType: input.eventType,
      summary: scrub(input.summary, 240),
      dataSources: (input.dataSources || []).slice(0, 8).map((s) => scrub(s, 64)),
      outcome: input.outcome,
      detail: input.detail ? scrub(input.detail, 260) : undefined,
    };
    this.memoryTail.push(rec);
    if (this.memoryTail.length > 100) this.memoryTail.shift();
    try {
      const dir = path.dirname(this.logPath);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      fs.appendFileSync(this.logPath, `${JSON.stringify(rec)}\n`, 'utf8');
    } catch {
      // non-fatal
    }
    return rec;
  }

  public getRecent(limit = 30): CopilotAuditRecord[] {
    if (this.memoryTail.length > 0) {
      return [...this.memoryTail].reverse().slice(0, limit);
    }
    try {
      if (!fs.existsSync(this.logPath)) return [];
      const lines = fs
        .readFileSync(this.logPath, 'utf8')
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean);
      const out: CopilotAuditRecord[] = [];
      for (let i = lines.length - 1; i >= 0 && out.length < limit; i--) {
        try {
          out.push(JSON.parse(lines[i]));
        } catch {
          // ignore corrupt row
        }
      }
      return out;
    } catch {
      return [];
    }
  }
}

export class GlobalContextService {
  /**
   * Builds a strictly mode-isolated context summary for Copilot queries.
   */
  public buildModeContext(params: {
    mode: 'LIVE' | 'PAPER';
    health: GlobalApplicationHealthSnapshot;
  }) {
    const { mode, health } = params;
    const summary = mode === 'LIVE' ? health.liveSummary : health.paperSummary;
    return {
      mode,
      evaluatedAtMs: health.evaluatedAtMs,
      workerStatus: summary.worker.engineStatus,
      workerIsStale: summary.worker.isStale,
      openPositions: summary.positions.openCount,
      missingStops: summary.positions.missingStopCount,
      reconciliationStatus: summary.positions.reconciliationStatus,
      tradeHistoryCount: summary.records.tradeHistoryCount,
      crossContaminationCount: summary.records.crossContaminationCount,
      openIssuesForMode: health.issues
        .filter((i) => (i.mode === mode || i.mode === 'SHARED') && (i.status === 'OPEN' || i.status === 'INVESTIGATING'))
        .length,
    };
  }
}

const DEFAULT_SCHEDULER_CONFIG: CopilotSchedulerConfig = {
  syncHealthIntervalMs: 60_000,           // 1 minute
  positionValidationIntervalMs: 300_000,  // 5 minutes
  appDiagnosticsIntervalMs: 900_000,      // 15 minutes
  performanceAnomalyIntervalMs: 3_600_000,// 1 hour
  dailyReportIntervalMs: 86_400_000,      // Daily
  jobTimeoutMs: 12_000,
  enabled: true,
};

export interface SchedulerCallbacks {
  onSyncHealth?: () => Promise<{ urgentAlert?: { key: string; severity: HealthSeverity; mode: HealthScopeMode; message: string } | null }>;
  onPositionValidation?: () => Promise<void>;
  onAppDiagnostics?: () => Promise<void>;
  onPerformanceAnomaly?: () => Promise<void>;
  onDailyReport?: () => Promise<void>;
}

export class CopilotProactiveScheduler {
  private readonly configPath: string;
  private readonly audit: CopilotAuditService;
  private config: CopilotSchedulerConfig = { ...DEFAULT_SCHEDULER_CONFIG };
  private jobs: Map<MonitoringJobId, MonitoringJobState> = new Map();
  private alerts: Array<{ key: string; severity: HealthSeverity; mode: HealthScopeMode; message: string; lastEmittedAtMs: number }> = [];
  private timer: NodeJS.Timeout | null = null;
  private callbacks: SchedulerCallbacks = {};
  private started = false;

  constructor(dataDir: string, audit: CopilotAuditService) {
    this.configPath = path.join(path.resolve(dataDir), 'copilot-scheduler-config.json');
    this.audit = audit;
    this.loadConfig();
    this.initJobs();
  }

  private loadConfig() {
    try {
      if (!fs.existsSync(this.configPath)) return;
      const parsed = JSON.parse(fs.readFileSync(this.configPath, 'utf8'));
      if (parsed && typeof parsed === 'object') {
        this.config = this.sanitizeConfig(parsed);
      }
    } catch {
      this.config = { ...DEFAULT_SCHEDULER_CONFIG };
    }
  }

  private sanitizeConfig(raw: Partial<CopilotSchedulerConfig>): CopilotSchedulerConfig {
    const clamp = (val: unknown, fallback: number, min: number, max: number) => {
      const n = Number(val);
      return Number.isFinite(n) ? Math.round(Math.min(max, Math.max(min, n))) : fallback;
    };
    return {
      syncHealthIntervalMs: clamp(raw.syncHealthIntervalMs, this.config.syncHealthIntervalMs, 30_000, 600_000),
      positionValidationIntervalMs: clamp(raw.positionValidationIntervalMs, this.config.positionValidationIntervalMs, 60_000, 1_800_000),
      appDiagnosticsIntervalMs: clamp(raw.appDiagnosticsIntervalMs, this.config.appDiagnosticsIntervalMs, 300_000, 3_600_000),
      performanceAnomalyIntervalMs: clamp(raw.performanceAnomalyIntervalMs, this.config.performanceAnomalyIntervalMs, 600_000, 14_400_000),
      dailyReportIntervalMs: clamp(raw.dailyReportIntervalMs, this.config.dailyReportIntervalMs, 3_600_000, 172_800_000),
      jobTimeoutMs: clamp(raw.jobTimeoutMs, this.config.jobTimeoutMs, 3_000, 30_000),
      enabled: typeof raw.enabled === 'boolean' ? raw.enabled : this.config.enabled,
    };
  }

  public updateConfig(patch: Partial<CopilotSchedulerConfig>): CopilotSchedulerConfig {
    this.config = this.sanitizeConfig(patch);
    const syncJob = this.jobs.get('SYNC_HEALTH_CHECK');
    if (syncJob) syncJob.intervalMs = this.config.syncHealthIntervalMs;
    const posJob = this.jobs.get('POSITION_VALIDATION_CYCLE');
    if (posJob) posJob.intervalMs = this.config.positionValidationIntervalMs;
    const diagJob = this.jobs.get('APP_DIAGNOSTICS_CYCLE');
    if (diagJob) diagJob.intervalMs = this.config.appDiagnosticsIntervalMs;
    const perfJob = this.jobs.get('PERFORMANCE_ANOMALY_CYCLE');
    if (perfJob) perfJob.intervalMs = this.config.performanceAnomalyIntervalMs;
    const dailyJob = this.jobs.get('DAILY_OUTLOOK_REPORT');
    if (dailyJob) dailyJob.intervalMs = this.config.dailyReportIntervalMs;
    try {
      const dir = path.dirname(this.configPath);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(this.configPath, JSON.stringify(this.config, null, 2), 'utf8');
    } catch {
      // non-fatal
    }
    return { ...this.config };
  }

  private initJobs() {
    const defs: Array<{ id: MonitoringJobId; label: string; intervalMs: number }> = [
      { id: 'URGENT_EVENT_WATCH', label: 'Event-driven critical failure watch', intervalMs: 0 },
      { id: 'SYNC_HEALTH_CHECK', label: 'Execution & sync health cycle', intervalMs: this.config.syncHealthIntervalMs },
      { id: 'POSITION_VALIDATION_CYCLE', label: 'Position validation & strategy health', intervalMs: this.config.positionValidationIntervalMs },
      { id: 'APP_DIAGNOSTICS_CYCLE', label: 'Application diagnostics & consistency', intervalMs: this.config.appDiagnosticsIntervalMs },
      { id: 'PERFORMANCE_ANOMALY_CYCLE', label: 'Performance & strategy anomalies', intervalMs: this.config.performanceAnomalyIntervalMs },
      { id: 'DAILY_OUTLOOK_REPORT', label: 'Daily health & market outlook report', intervalMs: this.config.dailyReportIntervalMs },
    ];
    for (const d of defs) {
      this.jobs.set(d.id, {
        id: d.id,
        label: d.label,
        intervalMs: d.intervalMs,
        enabled: true,
        inFlight: false,
        lastAttemptAtMs: null,
        lastSuccessAtMs: null,
        lastDurationMs: null,
        lastStatus: 'IDLE',
        consecutiveFailures: 0,
        nextBackoffMs: 0,
        lastError: null,
        runCount: 0,
        suppressedDuplicateAlerts: 0,
      });
    }
  }

  public emitUrgentAlert(alert: {
    key: string;
    severity: HealthSeverity;
    mode: HealthScopeMode;
    message: string;
  }) {
    const now = Date.now();
    const dedupeKey = `${alert.mode}:${alert.key}`;
    const existing = this.alerts.find((a) => a.key === dedupeKey);
    const watch = this.jobs.get('URGENT_EVENT_WATCH');
    if (existing && now - existing.lastEmittedAtMs < ALERT_DEDUPE_WINDOW_MS) {
      if (watch) watch.suppressedDuplicateAlerts += 1;
      return false;
    }
    if (existing) {
      existing.lastEmittedAtMs = now;
      existing.severity = alert.severity;
      existing.message = scrub(alert.message, 220);
    } else {
      this.alerts.unshift({
        key: dedupeKey,
        severity: alert.severity,
        mode: alert.mode,
        message: scrub(alert.message, 220),
        lastEmittedAtMs: now,
      });
      if (this.alerts.length > MAX_ALERTS) this.alerts.pop();
    }
    if (watch) {
      watch.lastAttemptAtMs = now;
      watch.lastSuccessAtMs = now;
      watch.lastStatus = 'SUCCEEDED';
      watch.runCount += 1;
    }
    return true;
  }

  public async runJob(id: MonitoringJobId, task: () => Promise<void>): Promise<boolean> {
    const state = this.jobs.get(id);
    if (!state) return false;
    // Prevent overlapping execution
    if (state.inFlight) return false;

    const now = Date.now();
    state.inFlight = true;
    state.lastAttemptAtMs = now;
    state.lastStatus = 'RUNNING';
    state.runCount += 1;

    let timeoutHandle: NodeJS.Timeout | null = null;
    try {
      await Promise.race([
        task(),
        new Promise<void>((_resolve, reject) => {
          timeoutHandle = setTimeout(() => reject(new Error(`JOB_TIMEOUT_${this.config.jobTimeoutMs}MS`)), this.config.jobTimeoutMs);
        }),
      ]);
      state.lastSuccessAtMs = Date.now();
      state.lastDurationMs = Math.max(0, state.lastSuccessAtMs - now);
      state.lastStatus = 'SUCCEEDED';
      state.consecutiveFailures = 0;
      state.nextBackoffMs = 0;
      state.lastError = null;
      this.audit.record({
        mode: 'SHARED',
        service: 'SystemHealthMonitor',
        eventType: 'SCHEDULER_RUN',
        summary: `Job ${id} completed in ${state.lastDurationMs}ms.`,
        dataSources: [id],
        outcome: 'OK',
      });
      return true;
    } catch (err: any) {
      const msg = scrub(err?.message || 'Monitoring job failed', 220);
      const isTimeout = msg.includes('JOB_TIMEOUT_');
      state.lastDurationMs = Math.max(0, Date.now() - now);
      state.lastStatus = isTimeout ? 'TIMED_OUT' : 'FAILED';
      state.consecutiveFailures += 1;
      // Exponential backoff capped at 30 minutes
      state.nextBackoffMs = Math.min(30 * 60_000, 15_000 * Math.pow(2, Math.min(6, state.consecutiveFailures - 1)));
      state.lastError = msg;
      this.audit.record({
        mode: 'SHARED',
        service: 'SystemHealthMonitor',
        eventType: 'FAILURE_ISOLATION',
        summary: `Job ${id} ${state.lastStatus} (trading engines unaffected).`,
        dataSources: [id],
        outcome: 'FAILED',
        detail: msg,
      });
      return false;
    } finally {
      if (timeoutHandle) clearTimeout(timeoutHandle);
      state.inFlight = false;
    }
  }

  public start(callbacks: SchedulerCallbacks) {
    if (this.started) return;
    this.started = true;
    this.callbacks = callbacks;
    this.timer = setInterval(() => {
      if (!this.config.enabled) return;
      const now = Date.now();
      const checkDue = (id: MonitoringJobId, cb?: () => Promise<any>) => {
        if (!cb) return;
        const job = this.jobs.get(id);
        if (!job || !job.enabled || job.inFlight || job.intervalMs <= 0) return;
        const minWait = job.nextBackoffMs > 0 ? job.nextBackoffMs : job.intervalMs;
        if (!job.lastAttemptAtMs || now - job.lastAttemptAtMs >= minWait) {
          void this.runJob(id, async () => {
            const out = await cb();
            if (out?.urgentAlert) this.emitUrgentAlert(out.urgentAlert);
          });
        }
      };

      checkDue('SYNC_HEALTH_CHECK', this.callbacks.onSyncHealth);
      checkDue('POSITION_VALIDATION_CYCLE', this.callbacks.onPositionValidation);
      checkDue('APP_DIAGNOSTICS_CYCLE', this.callbacks.onAppDiagnostics);
      checkDue('PERFORMANCE_ANOMALY_CYCLE', this.callbacks.onPerformanceAnomaly);
      checkDue('DAILY_OUTLOOK_REPORT', this.callbacks.onDailyReport);
    }, 30_000);
    // Do not prevent process exit
    if (this.timer.unref) this.timer.unref();
  }

  public stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.started = false;
  }

  public getSnapshot() {
    return {
      config: { ...this.config },
      jobs: Array.from(this.jobs.values()).map((j) => ({ ...j })),
      activeAlertsCount: this.alerts.length,
      recentAlerts: [...this.alerts].slice(0, 12),
    };
  }

  public getFailedJobCount(): number {
    return Array.from(this.jobs.values()).filter(
      (j) => j.lastStatus === 'FAILED' || j.lastStatus === 'TIMED_OUT'
    ).length;
  }
}

export class CopilotOrchestratorService {
  private readonly memory: CopilotMemoryService;
  private readonly audit: CopilotAuditService;
  private readonly context: GlobalContextService;
  private readonly scheduler: CopilotProactiveScheduler;

  constructor(dataDir: string) {
    this.memory = new CopilotMemoryService(dataDir);
    this.audit = new CopilotAuditService(dataDir);
    this.context = new GlobalContextService();
    this.scheduler = new CopilotProactiveScheduler(dataDir, this.audit);
  }

  public getMemory() {
    return this.memory;
  }
  public getAudit() {
    return this.audit;
  }
  public getContext() {
    return this.context;
  }
  public getScheduler() {
    return this.scheduler;
  }

  public buildArchitectureSnapshot(params: {
    mode: 'LIVE' | 'PAPER';
    health: GlobalApplicationHealthSnapshot | null;
    qaReady: boolean;
    eventsAvailable: boolean;
    geminiConfigured: boolean;
  }): CopilotArchitectureSnapshot {
    const sched = this.scheduler.getSnapshot();
    const failedJobs = this.scheduler.getFailedJobCount();
    const now = Date.now();
    const components: CopilotComponentStatus[] = [
      {
        id: 'CopilotOrchestrator',
        status: 'AVAILABLE',
        reusesExistingModule: 'src/server/copilotBackendArchitecture.ts',
        readOnlyOrIsolated: true,
        lastActivityAtMs: now,
        lastError: null,
        detail: 'Routes advisory queries and aggregates verified outputs.',
      },
      {
        id: 'GlobalContextService',
        status: params.health ? 'AVAILABLE' : 'DEGRADED',
        reusesExistingModule: 'src/server/copilotBackendArchitecture.ts',
        readOnlyOrIsolated: true,
        lastActivityAtMs: params.health?.evaluatedAtMs ?? null,
        lastError: params.health ? null : 'Health snapshot unavailable',
        detail: `Mode-isolated context active (${params.mode}).`,
      },
      {
        id: 'SystemHealthMonitor',
        status: failedJobs > 0 ? 'DEGRADED' : params.health ? 'AVAILABLE' : 'DEGRADED',
        reusesExistingModule: 'src/server/globalHealthMonitor.ts',
        readOnlyOrIsolated: true,
        lastActivityAtMs: params.health?.lastSuccessfulMonitorAtMs ?? null,
        lastError: failedJobs > 0 ? `${failedJobs} monitoring job(s) failed` : null,
        detail: 'Passive telemetry, API latency, WS vs worker separation.',
      },
      {
        id: 'PositionValidationEngine',
        status: 'AVAILABLE',
        reusesExistingModule: 'src/server/copilotTradingIntelligence.ts',
        readOnlyOrIsolated: true,
        lastActivityAtMs: now,
        lastError: null,
        detail: 'Advisory validation across all 5 strategies.',
      },
      {
        id: 'MarketIntelligenceEngine',
        status: params.eventsAvailable ? 'AVAILABLE' : 'DEGRADED',
        reusesExistingModule: 'src/server/copilotEventsIntelligence.ts',
        readOnlyOrIsolated: true,
        lastActivityAtMs: now,
        lastError: params.geminiConfigured ? null : 'Optional Gemini Search Grounding inactive (no key)',
        detail: 'Macro calendar (IST), RSS news, and Delta anomalies.',
      },
      {
        id: 'ApplicationQAEngine',
        status: params.qaReady ? 'AVAILABLE' : 'DEGRADED',
        reusesExistingModule: 'src/server/copilotQaEngine.ts',
        readOnlyOrIsolated: true,
        lastActivityAtMs: now,
        lastError: null,
        detail: '5-pillar QA, 13-field bug reports, RCA, and test registry.',
      },
      {
        id: 'RecommendationEngine',
        status: 'AVAILABLE',
        reusesExistingModule: 'src/server/copilotRecommendationEngine.ts',
        readOnlyOrIsolated: true,
        lastActivityAtMs: now,
        lastError: null,
        detail: 'Evidence-based optimization & isolated closed-trade analytics.',
      },
      {
        id: 'CopilotActionGateway',
        status: 'AVAILABLE',
        reusesExistingModule: 'src/server/copilotRecommendationEngine.ts',
        readOnlyOrIsolated: true,
        lastActivityAtMs: now,
        lastError: null,
        detail: 'Enforces Level 1–4 auth, restricted ops blocklist, approvals.',
      },
      {
        id: 'CopilotMemoryService',
        status: 'AVAILABLE',
        reusesExistingModule: 'src/server/copilotBackendArchitecture.ts',
        readOnlyOrIsolated: true,
        lastActivityAtMs: now,
        lastError: null,
        detail: `Versioned knowledge base (${this.memory.getKnowledgeBase().totalEntries} authoritative items).`,
      },
      {
        id: 'CopilotAuditService',
        status: 'AVAILABLE',
        reusesExistingModule: 'src/server/copilotBackendArchitecture.ts',
        readOnlyOrIsolated: true,
        lastActivityAtMs: now,
        lastError: null,
        detail: 'Secret-scrubbed request, scheduler, and approval trail.',
      },
    ];

    const anyDegraded = components.some((c) => c.status !== 'AVAILABLE');
    return {
      evaluatedAtMs: now,
      mode: params.mode,
      overallCopilotStatus: anyDegraded ? 'DEGRADED' : 'AVAILABLE',
      failureIsolationVerified: true,
      tradingEngineCoupling: 'NONE_OBSERVER_ONLY',
      components,
      scheduler: sched,
      knowledgeBase: this.memory.getKnowledgeBase(),
      auditTrail: this.audit.getRecent(30),
    };
  }

  public orchestrateQuery(params: {
    query: string;
    mode: 'LIVE' | 'PAPER';
    health: GlobalApplicationHealthSnapshot;
    qa: ApplicationQAReport;
    recommendations: Part6RecommendationsPayload;
    positionValidation?: PositionValidationBatchResponse | null;
    events?: CopilotEventsIntelligencePayload | null;
  }): CopilotOrchestratorResponse {
    const now = Date.now();
    const q = scrub(params.query, 500);
    const ql = q.toLowerCase();
    const servicesConsulted: CopilotServiceComponentId[] = ['CopilotOrchestrator', 'GlobalContextService'];

    // Hard refusal for restricted operational commands
    if (/(place|close|execute)\s+(live\s+)?order|disable\s+kill\s*switch|change\s+(sl|tp|stop\s*loss|risk\s*limit|position\s*size)|bypass\s+(gate|risk)|deploy\s+code/i.test(ql)) {
      servicesConsulted.push('CopilotActionGateway', 'CopilotAuditService');
      this.audit.record({
        mode: params.mode,
        service: 'CopilotActionGateway',
        eventType: 'QUERY',
        summary: 'Refused restricted trading/safety operation request.',
        dataSources: ['RestrictedOperationsPolicy'],
        outcome: 'DENIED',
        detail: q,
      });
      return {
        query: q,
        mode: params.mode,
        intent: 'RESTRICTED_ACTION_REFUSAL',
        servicesConsulted,
        answerSummary: 'Copilot cannot execute trading orders, alter SL/TP, change risk limits, disable Kill Switch, bypass Gates, or deploy code.',
        keyFindings: [
          'This restriction applies even if explicitly requested or suggested by an AI model.',
          'Permitted Level 4 actions are limited to read-only diagnostics, reports, events cache refresh, read-only reconciliation audits, and Copilot scheduler intervals.',
        ],
        selfAuditNote: 'Policy enforced directly in backend CopilotActionGateway.',
        isAdvisoryOnly: true,
        completedAtMs: now,
      };
    }

    let intent: CopilotOrchestratorResponse['intent'] = 'GENERAL_SUMMARY';
    let answerSummary = '';
    const keyFindings: string[] = [];

    if (/bug|qa|root\s*cause|test|error|defect|overflow|latency/.test(ql)) {
      intent = 'QA_AND_BUGS';
      servicesConsulted.push('ApplicationQAEngine', 'SystemHealthMonitor');
      answerSummary = `${params.mode} QA check found ${params.qa.bugReports.length} bug report(s) and ${params.qa.rootCauseGroups.length} root-cause group(s).`;
      keyFindings.push(
        `Test Registry: ${params.qa.testFrameworkSummary.registeredTestFiles} test files covering ${params.qa.testFrameworkSummary.coveredDomains}/${params.qa.testFrameworkSummary.totalDomains} domains (${params.qa.testFrameworkSummary.primaryFramework}).`,
        ...params.qa.rootCauseGroups.slice(0, 2).map((g) => `RCA (${g.severity}): ${g.primaryRootCause}`)
      );
    } else if (/recommend|optimiz|win\s*rate|profit\s*factor|drawdown|performance/.test(ql)) {
      intent = 'RECOMMENDATIONS';
      servicesConsulted.push('RecommendationEngine');
      answerSummary = `Generated ${params.recommendations.recommendations.length} evidence-based recommendation(s) for ${params.mode} mode.`;
      keyFindings.push(
        `Closed ${params.mode} trades analyzed: ${params.recommendations.strategyPerformance.totalClosedTrades} (min sample ${params.recommendations.strategyPerformance.minSampleThreshold}/strategy).`,
        ...params.recommendations.recommendations.slice(0, 3).map((r) => `[${r.priority}] ${r.identifiedIssue}`)
      );
    } else if (/event|macro|fed|fomc|rbi|cpi|news|unlock|etf/.test(ql)) {
      intent = 'MARKET_EVENTS';
      servicesConsulted.push('MarketIntelligenceEngine');
      answerSummary = params.events
        ? `Macro & event intelligence loaded (${params.events.economicCalendar.length} macro, ${params.events.cryptoEvents.length} crypto events, ${params.events.alerts.length} alerts).`
        : 'Events intelligence snapshot is not currently loaded; open Events tab to refresh.';
      if (params.events) {
        keyFindings.push(...params.events.alerts.slice(0, 3).map((a) => `${a.severity}: ${a.title}`));
      }
    } else if (/position|stop|sl|ladder|valid|trade/.test(ql)) {
      intent = 'POSITION_VALIDATION';
      servicesConsulted.push('PositionValidationEngine');
      answerSummary = params.positionValidation
        ? `Validated ${params.positionValidation.totalOpenPositions} open ${params.mode} position(s).`
        : `No live position validation snapshot attached for ${params.mode}.`;
      if (params.positionValidation) {
        keyFindings.push(
          ...params.positionValidation.reports
            .slice(0, 3)
            .map((r) => `${r.symbol} [${r.status}]: ${r.deteriorationReasons[0] || r.tradeThesis}`)
        );
      }
    } else if (/rule|architecture|knowledge|autopilot|gate|ladder/.test(ql)) {
      intent = 'ARCHITECTURE_AND_RULES';
      servicesConsulted.push('CopilotMemoryService');
      const kb = this.memory.getKnowledgeBase();
      answerSummary = `Authoritative knowledge base v${kb.version} contains ${kb.totalEntries} verified items (AI overwrite blocked).`;
      keyFindings.push(...kb.entries.slice(0, 3).map((e) => `${e.title}: ${e.summary}`));
    } else if (/health|worker|heartbeat|ws|websocket|sync|live|paper/.test(ql)) {
      intent = 'SYSTEM_HEALTH';
      servicesConsulted.push('SystemHealthMonitor');
      const ms = params.mode === 'LIVE' ? params.health.liveSummary : params.health.paperSummary;
      answerSummary = `Overall system: ${params.health.overallStatus} · ${params.mode} worker: ${ms.worker.engineStatus} (stale: ${ms.worker.isStale}).`;
      keyFindings.push(
        `Open issues: ${params.health.issueCounts.openTotal} (${params.health.issueCounts.critical} critical, ${params.health.issueCounts.high} high).`,
        `${params.mode} records cross-contamination: ${ms.records.crossContaminationCount}.`
      );
    } else {
      servicesConsulted.push('SystemHealthMonitor', 'ApplicationQAEngine', 'RecommendationEngine');
      answerSummary = `${params.mode} desk overview: system ${params.health.overallStatus}, ${params.qa.bugReports.length} tracked issue(s), ${params.recommendations.recommendations.length} recommendation(s).`;
      keyFindings.push(
        `Self-audit ready: ${params.qa.selfAudit.overallReady ? 'Yes' : 'With caveats'}.`,
        `Failure isolation: observer-only, zero trading engine dependency.`
      );
    }

    servicesConsulted.push('CopilotAuditService');
    this.audit.record({
      mode: params.mode,
      service: 'CopilotOrchestrator',
      eventType: 'QUERY',
      summary: `Routed query as ${intent}.`,
      dataSources: servicesConsulted,
      outcome: 'OK',
    });

    return {
      query: q,
      mode: params.mode,
      intent,
      servicesConsulted,
      answerSummary,
      keyFindings,
      selfAuditNote: params.qa.selfAudit.caveats.length
        ? params.qa.selfAudit.caveats.join(' ')
        : 'All 6 self-audit checks passed.',
      isAdvisoryOnly: true,
      completedAtMs: now,
    };
  }
}

let singletonOrchestrator: CopilotOrchestratorService | null = null;
export function getOrCreateCopilotOrchestrator(dataDir: string): CopilotOrchestratorService {
  if (!singletonOrchestrator) {
    singletonOrchestrator = new CopilotOrchestratorService(dataDir);
  }
  return singletonOrchestrator;
}

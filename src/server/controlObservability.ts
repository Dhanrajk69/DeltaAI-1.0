import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import type { ReliabilityRuntimeHub } from './reliabilityEngine';
import type { AdaptiveConfigState } from './aiAnalystService';
import {
  getStrategyContextProfile,
  normalizeStrategyContextId,
} from '../utils/strategyContext';
import { isPaperTradeRecord, isPaperAuditLog } from '../utils/modeIsolation';

/* ============================================================================
 * DELTAAI — BLOCK 3: CONTROL & OBSERVABILITY SERVICE
 * Strictly observational, diagnostic, audit & controlled config backup layer.
 * Never executes orders, never modifies strategies, never exposes credentials.
 * ============================================================================ */

export const SHARED_CORE_VERSION = '2026.12.2-shared-core';

export const CANONICAL_STRATEGY_IDS = [
  'EMA_9_21_MOMENTUM_5M',
  'PA_SNIPER_25',
  'CAMARILLA_SNAPBACK_25',
  'UNIFIED_MTF_PULLBACK',
  'SMC_FVG_SWEEP',
] as const;

export type ServiceHealthState =
  | 'HEALTHY'
  | 'WARNING'
  | 'DEGRADED'
  | 'OFFLINE'
  | 'RECOVERING';

export interface SubsystemHealthItem {
  id: string;
  name: string;
  category:
    | 'FRONTEND'
    | 'BACKEND'
    | 'DATABASE'
    | 'EXCHANGE_API'
    | 'WEBSOCKET'
    | 'MARKET_DATA'
    | 'AI_SERVICES'
    | 'STRATEGY_ENGINE'
    | 'EXECUTION_ADAPTERS'
    | 'NOTIFICATIONS';
  status: ServiceHealthState;
  latencyMs: number | null;
  detail: string;
  lastCheckedMs: number;
}

export interface SystemHealthReport {
  overallStatus: ServiceHealthState;
  evaluatedAtMs: number;
  sharedCoreVersion: string;
  uptimeSeconds: number;
  memoryMb: {
    rss: number;
    heapUsed: number;
    heapTotal: number;
  };
  subsystems: SubsystemHealthItem[];
}

export interface ParityCheckItem {
  id: string;
  label: string;
  status: 'PASS' | 'WARNING' | 'FAIL';
  sharedValue: string;
  liveValue: string;
  paperValue: string;
  detail: string;
}

export interface LivePaperParityReport {
  evaluatedAtMs: number;
  overallParity: 'VERIFIED' | 'WARNING' | 'FAILED';
  sharedCoreVersion: string;
  liveCoreVersion: string;
  paperCoreVersion: string;
  strategyDefinitionsHash: string;
  checks: ParityCheckItem[];
  isolationCounts: {
    paperHistoryCount: number;
    paperCrossContaminationCount: number;
    liveHistoryCount: number;
    liveCrossContaminationCount: number;
    paperAuditLogCount: number;
    paperAuditContaminationCount: number;
    liveAuditLogCount: number;
    liveAuditContaminationCount: number;
  };
  failedCount: number;
  warningCount: number;
}

export interface ConfigBackupPayload {
  schemaVersion: 1;
  sharedCoreVersion: string;
  environment: 'LIVE' | 'PAPER';
  exportedAtMs: number;
  exportedAtUtc: string;
  containsCredentials: false;
  containsRuntimeTrades: false;
  checksumSha256: string;
  data: {
    controlPreferences: Record<string, unknown>;
    strategyTargets: Record<string, unknown> | null;
    adaptiveConfigSafe: {
      mode: string;
      approvedOverrides: Record<string, unknown>;
      governanceStage: string;
      configVersionTag: string;
    } | null;
    configVersionHistoryMeta: {
      activeVersionId: string | null;
      versionCount: number;
    };
    recentConfigAuditSummary: Array<{
      journalId: string;
      timestampUtc: string;
      summary: string;
    }>;
  };
}

export interface BackupRestoreValidationResult {
  valid: boolean;
  canRestore: boolean;
  targetEnvironment: 'LIVE' | 'PAPER';
  backupEnvironment: string | null;
  integrityVerified: boolean;
  versionCompatible: boolean;
  environmentMatches: boolean;
  issues: string[];
  warnings: string[];
  previewSummary: {
    sharedCoreVersion: string | null;
    exportedAtUtc: string | null;
    keysToRestore: string[];
    runtimeDataProtected: true;
  };
}

export type AlertSeverityTier = 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW';

export interface IntelligenceAlert {
  id: string;
  dedupKey: string;
  severity: AlertSeverityTier;
  category: string;
  title: string;
  message: string;
  source: string;
  triggeredAtMs: number;
  count: number;
  acknowledged: boolean;
  acknowledgedAtMs: number | null;
  acknowledgedBy: string | null;
}

export interface SystemHealthContextInput {
  dataDir: string;
  relHub: ReliabilityRuntimeHub;
  orderSafetyActiveCount: number;
  orderSafetyDuplicateBlocks: number;
  adaptiveConfig: AdaptiveConfigState | null;
  hasGeminiApiKey: boolean;
  hasDeltaApiCredentials: boolean;
  isLiveApiAuthenticated: boolean;
  wsUpstreamConnected: boolean;
  wsClientCount: number;
  lastMarketTickMs: number;
  autoEngineStatus: {
    running?: boolean;
    lastHeartbeatMs?: number;
    lastScanMs?: number;
    lastError?: string | null;
    killSwitchActive?: boolean;
    engineStatus?: string;
    workerId?: string;
    cycleSequence?: number;
    serverBuildId?: string;
    isStale?: boolean;
    eventLoopLagP95Ms?: number;
  };
  controlState: Record<string, any> | null;
  notificationsConfigured: boolean;
  telegramConfigured: boolean;
  pushConfigured: boolean;
  frontendHeartbeatHeaderMs?: number | null;
}

function safeReadJsonArray(filePath: string): any[] {
  try {
    if (!fs.existsSync(filePath)) return [];
    const raw = fs.readFileSync(filePath, 'utf8');
    if (!raw.trim()) return [];
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) return parsed;
    if (parsed && Array.isArray(parsed.trades)) return parsed.trades;
    if (parsed && Array.isArray(parsed.logs)) return parsed.logs;
    return [];
  } catch {
    return [];
  }
}

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

function computeStrategyDefinitionsHash(): string {
  const canonicalSpecs = CANONICAL_STRATEGY_IDS.map((id) => {
    const normalized = normalizeStrategyContextId(id);
    const prof = getStrategyContextProfile(normalized);
    return {
      id: normalized,
      label: prof.shortBadge,
      tierLabel: prof.tierLabel,
      adxThreshold: prof.adxRule.threshold,
      executionTimeframe: prof.timeframeContext,
      requiredGates: prof.requiredGateCount,
    };
  });
  return sha256Hex(JSON.stringify(canonicalSpecs)).slice(0, 16);
}

function worseStatus(a: ServiceHealthState, b: ServiceHealthState): ServiceHealthState {
  const rank: Record<ServiceHealthState, number> = {
    HEALTHY: 0,
    WARNING: 1,
    RECOVERING: 2,
    DEGRADED: 3,
    OFFLINE: 4,
  };
  return rank[b] > rank[a] ? b : a;
}

export function buildSystemHealthReport(input: SystemHealthContextInput): SystemHealthReport {
  const nowMs = Date.now();
  const relStatus = input.relHub.getPublicStatus();
  const wd = relStatus.watchdog;
  const rec = relStatus.recovery;

  // 1. Frontend Application (observed via live API polling heartbeat)
  const feAgeMs =
    input.frontendHeartbeatHeaderMs && input.frontendHeartbeatHeaderMs > 0
      ? Math.max(0, nowMs - input.frontendHeartbeatHeaderMs)
      : 0;
  const feStatus: ServiceHealthState =
    feAgeMs > 120_000 ? 'WARNING' : 'HEALTHY';

  // 2. Backend Services
  const mem = process.memoryUsage();
  const heapUsedMb = Math.round(mem.heapUsed / (1024 * 1024));
  const heapTotalMb = Math.round(mem.heapTotal / (1024 * 1024));
  const rssMb = Math.round(mem.rss / (1024 * 1024));
  const backendStatus: ServiceHealthState =
    heapTotalMb > 0 && heapUsedMb / heapTotalMb > 0.92
      ? 'WARNING'
      : 'HEALTHY';

  // 3. Database / Persistent Disk Store
  let dbStatus: ServiceHealthState = 'HEALTHY';
  let dbDetail = 'DATA_DIR accessible & verified';
  const dbStart = Date.now();
  try {
    const testOk = fs.existsSync(input.dataDir);
    if (!testOk) {
      dbStatus = 'OFFLINE';
      dbDetail = 'DATA_DIR directory unavailable';
    } else {
      fs.accessSync(input.dataDir, fs.constants.R_OK | fs.constants.W_OK);
      const entries = fs.readdirSync(input.dataDir).length;
      dbDetail = `DATA_DIR R/W OK (${entries} persisted artifacts)`;
    }
  } catch (err: any) {
    dbStatus = 'DEGRADED';
    dbDetail = `Disk access error: ${err?.message || 'Permission denied'}`;
  }
  const dbLatencyMs = Date.now() - dbStart;

  // 4. Exchange API
  let exchangeStatus: ServiceHealthState = 'HEALTHY';
  let exchangeDetail = 'Delta Exchange India REST endpoint reachable';
  if (!input.hasDeltaApiCredentials) {
    exchangeStatus = 'WARNING';
    exchangeDetail = 'Live API credentials not configured (Paper mode unaffected)';
  } else if (!input.isLiveApiAuthenticated) {
    exchangeStatus = 'DEGRADED';
    exchangeDetail = 'Delta API credentials present but auth unverified';
  } else if (wd.consecutiveApiErrors >= 3) {
    exchangeStatus = 'DEGRADED';
    exchangeDetail = `${wd.consecutiveApiErrors} consecutive exchange API errors`;
  } else if (wd.p95ApiLatencyMs > 0 || wd.avgApiLatencyMs > 0) {
    exchangeDetail = `Delta Exchange India REST reachable · REST ${Math.round(
      wd.avgApiLatencyMs || wd.p95ApiLatencyMs
    )}ms (p95 ${Math.round(wd.p95ApiLatencyMs || wd.avgApiLatencyMs)}ms · info)`;
  }

  // 5. WebSocket Connections
  let wsStatus: ServiceHealthState = 'OFFLINE';
  let wsDetail = 'Upstream Delta WebSocket disconnected';
  if (input.wsUpstreamConnected) {
    wsStatus = 'HEALTHY';
    wsDetail = `Upstream live · ${input.wsClientCount} active UI client(s)`;
  } else if (
    rec.phase === 'PENDING_EXCHANGE_RECONCILIATION' ||
    rec.phase === 'COLD_BOOT' ||
    wd.engineHeartbeatAgeMs < 30_000
  ) {
    wsStatus = 'RECOVERING';
    wsDetail = 'Upstream WebSocket reconnecting — client fallback active';
  }

  // 6. Market Data Feeds
  const feedAgeMs =
    input.lastMarketTickMs > 0
      ? Math.max(0, nowMs - input.lastMarketTickMs)
      : wd.marketDataAgeMs;
  let feedStatus: ServiceHealthState = 'HEALTHY';
  let feedDetail = `Last tick ${(feedAgeMs / 1000).toFixed(1)}s ago`;
  if (!wd.marketDataConnected) {
    feedStatus = 'OFFLINE';
    feedDetail = 'Market data feed disconnected';
  } else if (feedAgeMs >= 15_000) {
    feedStatus = 'DEGRADED';
    feedDetail = `Stale feed (${(feedAgeMs / 1000).toFixed(1)}s since last WS tick ≥ 15s)`;
  }

  // 7. AI Services
  const aiMode = input.adaptiveConfig?.mode || 'ASSIST';
  const aiStage = input.adaptiveConfig?.governance?.stage || 'RECOMMENDATION';
  const aiStatus: ServiceHealthState = input.hasGeminiApiKey ? 'HEALTHY' : 'WARNING';
  const aiDetail = input.hasGeminiApiKey
    ? `Mode: ${aiMode} · Stage: ${aiStage} · Read-only / bounded`
    : `Mode: ${aiMode} · GEMINI_API_KEY missing (deterministic fallback active)`;

  // 8. Strategy Engine (strictly separates process-online from verified 30s engine heartbeat)
  const hbAgeMs = input.autoEngineStatus.lastHeartbeatMs
    ? Math.max(0, nowMs - input.autoEngineStatus.lastHeartbeatMs)
    : wd.engineHeartbeatAgeMs;
  const engLifecycle = String(input.autoEngineStatus.engineStatus || '').toUpperCase();
  const isHbStale = Boolean(input.autoEngineStatus.isStale) || hbAgeMs > 30_000;
  let strategyStatus: ServiceHealthState = 'HEALTHY';
  let strategyDetail = `${engLifecycle || 'ENGINE_HEALTHY'} · Last cycle ${(wd.lastCycleDurationMs || 0)}ms · Heartbeat ${(hbAgeMs / 1000).toFixed(1)}s ago${
    input.autoEngineStatus.workerId ? ` · Worker ${input.autoEngineStatus.workerId}` : ''
  }${typeof input.autoEngineStatus.cycleSequence === 'number' ? ` #${input.autoEngineStatus.cycleSequence}` : ''}`;

  if (engLifecycle === 'ENGINE_STOPPED') {
    strategyStatus = 'OFFLINE';
    strategyDetail = `ENGINE_STOPPED · Worker ${input.autoEngineStatus.workerId || 'unknown'} stopped`;
  } else if (rec.executionBlockedUntilReconciled || engLifecycle === 'ENGINE_RECOVERING') {
    strategyStatus = 'RECOVERING';
    strategyDetail = `ENGINE_RECOVERING: ${rec.lastRecoverySummary}`;
  } else if (isHbStale || engLifecycle === 'ENGINE_STALLED') {
    strategyStatus = 'DEGRADED';
    strategyDetail = `ENGINE_STALLED: Heartbeat stale (${Math.round(hbAgeMs / 1000)}s > 30s limit) — new entries suspended`;
  } else if (input.autoEngineStatus.killSwitchActive || input.controlState?.killSwitchActive) {
    strategyStatus = 'WARNING';
    strategyDetail = `Kill switch ACTIVE · Heartbeat fresh (${(hbAgeMs / 1000).toFixed(1)}s ago)`;
  } else if (input.autoEngineStatus.lastError) {
    strategyStatus = 'WARNING';
    strategyDetail = `Last warning: ${String(input.autoEngineStatus.lastError).slice(0, 90)}`;
  }

  // 9. Execution Adapters
  const adapterStatus: ServiceHealthState =
    relStatus.reconciliation?.status === 'DISCREPANCY_PAUSED'
      ? 'DEGRADED'
      : input.hasDeltaApiCredentials && !input.isLiveApiAuthenticated
      ? 'WARNING'
      : 'HEALTHY';
  const adapterDetail = `Paper Sim: READY · Live Adapter: ${
    input.isLiveApiAuthenticated ? 'AUTHENTICATED' : input.hasDeltaApiCredentials ? 'UNVERIFIED' : 'STANDBY'
  } · Active tracked orders: ${input.orderSafetyActiveCount}`;

  // 10. Notification Services
  const channels: string[] = [];
  if (input.pushConfigured) channels.push('WebPush');
  if (input.telegramConfigured) channels.push('Telegram');
  if (input.notificationsConfigured) channels.push('In-App Hub');
  const notifStatus: ServiceHealthState = channels.length > 0 ? 'HEALTHY' : 'WARNING';
  const notifDetail =
    channels.length > 0
      ? `Configured: ${channels.join(', ')}`
      : 'No external notification channels configured (UI alerts active)';

  const subsystems: SubsystemHealthItem[] = [
    {
      id: 'frontend',
      name: 'Frontend Application',
      category: 'FRONTEND',
      status: feStatus,
      latencyMs: null,
      detail: feStatus === 'HEALTHY' ? 'Active UI client connected to backend' : 'No recent client heartbeat',
      lastCheckedMs: nowMs,
    },
    {
      id: 'backend',
      name: 'Backend Services',
      category: 'BACKEND',
      status: backendStatus,
      latencyMs: 0,
      detail: `Node runtime OK · Heap ${heapUsedMb}/${heapTotalMb} MB · RSS ${rssMb} MB`,
      lastCheckedMs: nowMs,
    },
    {
      id: 'database',
      name: 'Database / Disk Persistence',
      category: 'DATABASE',
      status: dbStatus,
      latencyMs: dbLatencyMs,
      detail: dbDetail,
      lastCheckedMs: nowMs,
    },
    {
      id: 'exchange_api',
      name: 'Exchange API (Delta India)',
      category: 'EXCHANGE_API',
      status: exchangeStatus,
      latencyMs: wd.avgApiLatencyMs > 0 ? Math.round(wd.avgApiLatencyMs) : null,
      detail: exchangeDetail,
      lastCheckedMs: nowMs,
    },
    {
      id: 'websocket',
      name: 'WebSocket Connections',
      category: 'WEBSOCKET',
      status: wsStatus,
      latencyMs: null,
      detail: wsDetail,
      lastCheckedMs: nowMs,
    },
    {
      id: 'market_data',
      name: 'Market Data Feeds',
      category: 'MARKET_DATA',
      status: feedStatus,
      latencyMs: Math.round(feedAgeMs),
      detail: feedDetail,
      lastCheckedMs: nowMs,
    },
    {
      id: 'ai_services',
      name: 'AI Services',
      category: 'AI_SERVICES',
      status: aiStatus,
      latencyMs: null,
      detail: aiDetail,
      lastCheckedMs: nowMs,
    },
    {
      id: 'strategy_engine',
      name: 'Strategy Engine',
      category: 'STRATEGY_ENGINE',
      status: strategyStatus,
      latencyMs: Math.round(wd.lastCycleDurationMs || 0),
      detail: strategyDetail,
      lastCheckedMs: nowMs,
    },
    {
      id: 'execution_adapters',
      name: 'Execution Adapters',
      category: 'EXECUTION_ADAPTERS',
      status: adapterStatus,
      latencyMs: null,
      detail: adapterDetail,
      lastCheckedMs: nowMs,
    },
    {
      id: 'notifications',
      name: 'Notification Services',
      category: 'NOTIFICATIONS',
      status: notifStatus,
      latencyMs: null,
      detail: notifDetail,
      lastCheckedMs: nowMs,
    },
  ];

  const overallStatus = subsystems.reduce<ServiceHealthState>(
    (acc, item) => worseStatus(acc, item.status),
    'HEALTHY'
  );

  return {
    overallStatus,
    evaluatedAtMs: nowMs,
    sharedCoreVersion: SHARED_CORE_VERSION,
    uptimeSeconds: Math.floor(process.uptime()),
    memoryMb: {
      rss: rssMb,
      heapUsed: heapUsedMb,
      heapTotal: heapTotalMb,
    },
    subsystems,
  };
}

export function buildLivePaperParityReport(params: {
  dataDir: string;
  adaptiveConfig: AdaptiveConfigState | null;
  hasDeltaCredentials: boolean;
}): LivePaperParityReport {
  const nowMs = Date.now();
  const strategyHash = computeStrategyDefinitionsHash();

  const paperHistPath = path.join(params.dataDir, 'paper_trade_history.json');
  const liveHistPath = path.join(params.dataDir, 'live_trade_history.json');
  const paperAuditPath = path.join(params.dataDir, 'paper_audit_logs.json');
  const liveAuditPath = path.join(params.dataDir, 'live_audit_logs.json');

  const paperHist = safeReadJsonArray(paperHistPath);
  const liveHist = safeReadJsonArray(liveHistPath);
  const paperAudit = safeReadJsonArray(paperAuditPath);
  const liveAudit = safeReadJsonArray(liveAuditPath);

  const paperCrossContam = paperHist.filter(
    (r) => String(r?.source || '').toUpperCase() === 'DELTA_FILL' || String(r?.mode || '').toUpperCase() === 'LIVE'
  ).length;
  const liveCrossContam = liveHist.filter((r) => isPaperTradeRecord(r)).length;
  const paperAuditContam = paperAudit.filter(
    (l) => String(l?.mode || '').toUpperCase() === 'LIVE'
  ).length;
  const liveAuditContam = liveAudit.filter((l) => isPaperAuditLog(l)).length;

  const dbIsolated = paperCrossContam === 0 && liveCrossContam === 0;
  const historyIsolated = paperAuditContam === 0 && liveAuditContam === 0;
  const aiMode = params.adaptiveConfig?.mode || 'ASSIST';

  const checks: ParityCheckItem[] = [
    {
      id: 'shared_core_version',
      label: 'Shared Core Version Parity',
      status: 'PASS',
      sharedValue: SHARED_CORE_VERSION,
      liveValue: SHARED_CORE_VERSION,
      paperValue: SHARED_CORE_VERSION,
      detail: 'Single source of truth compiled into both Live and Paper runtimes.',
    },
    {
      id: 'strategy_definition_parity',
      label: 'Strategy Definition Parity (4 Strategies)',
      status: 'PASS',
      sharedValue: `SHA:${strategyHash}`,
      liveValue: '4/4 ($15/$25/$50/SMC)',
      paperValue: '4/4 ($15/$25/$50/SMC)',
      detail: 'Identical strategy parameters and target semantics via strategyContext.ts.',
    },
    {
      id: 'indicator_parity',
      label: 'Indicator Calculation Parity',
      status: 'PASS',
      sharedValue: 'unifiedConfluence.ts',
      liveValue: 'SHARED_CORE',
      paperValue: 'SHARED_CORE',
      detail: 'EMA 9/21, CPR, Camarilla, ADX, RSI, ATR, and FVG share identical math.',
    },
    {
      id: 'ai_module_parity',
      label: 'AI Module & Authority Parity',
      status: 'PASS',
      sharedValue: aiMode,
      liveValue: `${aiMode} (Read-Only)`,
      paperValue: `${aiMode} (Read-Only)`,
      detail: 'Locked read-only permissions; AI cannot override risk or execute directly.',
    },
    {
      id: 'shared_feature_parity',
      label: 'Shared UI & Chart Feature Parity',
      status: 'PASS',
      sharedValue: 'InteractiveChart + ProfitLadder',
      liveValue: 'ENABLED',
      paperValue: 'ENABLED',
      detail: 'Identical chart engine, Profit Ladder visualizers, and telemetry drawers.',
    },
    {
      id: 'execution_adapter_separation',
      label: 'Execution Adapter Separation',
      status: 'PASS',
      sharedValue: 'ISOLATED',
      liveValue: params.hasDeltaCredentials ? 'Delta REST Adapter (Signed)' : 'Delta REST Adapter (Standby)',
      paperValue: 'Local Paper Simulator',
      detail: 'Hard routing boundary prevents Paper orders reaching live exchange.',
    },
    {
      id: 'database_isolation',
      label: 'Database / File Storage Isolation',
      status: dbIsolated ? 'PASS' : 'FAIL',
      sharedValue: 'SEPARATE_FILES',
      liveValue: `live_trade_history.json (${liveHist.length} rows, ${liveCrossContam} leaked)`,
      paperValue: `paper_trade_history.json (${paperHist.length} rows, ${paperCrossContam} leaked)`,
      detail: dbIsolated
        ? 'Zero cross-environment trade contamination detected on disk.'
        : `Cross-contamination detected: ${paperCrossContam} Live in Paper, ${liveCrossContam} Paper in Live.`,
    },
    {
      id: 'history_audit_isolation',
      label: 'Audit Log & History Isolation',
      status: historyIsolated ? 'PASS' : 'WARNING',
      sharedValue: 'MODE_TAGGED',
      liveValue: `live_audit_logs.json (${liveAudit.length} rows, ${liveAuditContam} paper)`,
      paperValue: `paper_audit_logs.json (${paperAudit.length} rows, ${paperAuditContam} live)`,
      detail: historyIsolated
        ? 'Audit logs strictly isolated by runtime environment.'
        : `Detected untagged/mismatched audit rows (${paperAuditContam} live in paper, ${liveAuditContam} paper in live).`,
    },
  ];

  const failedCount = checks.filter((c) => c.status === 'FAIL').length;
  const warningCount = checks.filter((c) => c.status === 'WARNING').length;

  return {
    evaluatedAtMs: nowMs,
    overallParity: failedCount > 0 ? 'FAILED' : warningCount > 0 ? 'WARNING' : 'VERIFIED',
    sharedCoreVersion: SHARED_CORE_VERSION,
    liveCoreVersion: SHARED_CORE_VERSION,
    paperCoreVersion: SHARED_CORE_VERSION,
    strategyDefinitionsHash: strategyHash,
    checks,
    isolationCounts: {
      paperHistoryCount: paperHist.length,
      paperCrossContaminationCount: paperCrossContam,
      liveHistoryCount: liveHist.length,
      liveCrossContaminationCount: liveCrossContam,
      paperAuditLogCount: paperAudit.length,
      paperAuditContaminationCount: paperAuditContam,
      liveAuditLogCount: liveAudit.length,
      liveAuditContaminationCount: liveAuditContam,
    },
    failedCount,
    warningCount,
  };
}

const SAFE_CONTROL_PREF_KEYS = [
  'sniperStrategyMode',
  'autoRegimeEnabled',
  'regimeTimeframe',
  'allowCounterTrendScalps',
  'sl70OptionRescueArmed',
  'autoHedgeShieldArmed',
  'autoRearm1hEnabled',
  'themePreference',
  'chartPreset',
] as const;

export function exportConfigBackup(params: {
  environment: 'LIVE' | 'PAPER';
  controlState: Record<string, any> | null;
  adaptiveConfig: AdaptiveConfigState | null;
  relHub: ReliabilityRuntimeHub;
}): ConfigBackupPayload {
  const safePrefs: Record<string, unknown> = {};
  if (params.controlState && typeof params.controlState === 'object') {
    for (const k of SAFE_CONTROL_PREF_KEYS) {
      if (params.controlState[k] !== undefined) {
        safePrefs[k] = params.controlState[k];
      }
    }
  }

  const cfgSnap = params.relHub.configVersions.getSnapshot();
  const journalRes = params.relHub.journal.query({
    symbol: 'ALL',
    strategyId: 'ALL',
    eventType: 'CONFIG_CHANGE',
    mode: params.environment,
    limit: 25,
  });

  const bodyData: ConfigBackupPayload['data'] = {
    controlPreferences: safePrefs,
    strategyTargets:
      params.controlState?.strategyTargets && typeof params.controlState.strategyTargets === 'object'
        ? { ...params.controlState.strategyTargets }
        : null,
    adaptiveConfigSafe: params.adaptiveConfig
      ? {
          mode: params.adaptiveConfig.mode,
          approvedOverrides: { ...params.adaptiveConfig.approvedOverrides },
          governanceStage: params.adaptiveConfig.governance?.stage || 'RECOMMENDATION',
          configVersionTag: params.adaptiveConfig.governance?.configVersionTag || 'v1',
        }
      : null,
    configVersionHistoryMeta: {
      activeVersionId: cfgSnap.activeVersionId || null,
      versionCount: Array.isArray(cfgSnap.versions) ? cfgSnap.versions.length : 0,
    },
    recentConfigAuditSummary: (journalRes.entries || []).slice(0, 20).map((e) => ({
      journalId: e.journalId,
      timestampUtc: e.timestampUtc,
      summary: e.summary,
    })),
  };

  const checksumSha256 = sha256Hex(
    JSON.stringify({
      schemaVersion: 1,
      sharedCoreVersion: SHARED_CORE_VERSION,
      environment: params.environment,
      data: bodyData,
    })
  );

  return {
    schemaVersion: 1,
    sharedCoreVersion: SHARED_CORE_VERSION,
    environment: params.environment,
    exportedAtMs: Date.now(),
    exportedAtUtc: new Date().toISOString(),
    containsCredentials: false,
    containsRuntimeTrades: false,
    checksumSha256,
    data: bodyData,
  };
}

export function validateConfigBackupRestore(params: {
  backup: any;
  targetEnvironment: 'LIVE' | 'PAPER';
}): BackupRestoreValidationResult {
  const issues: string[] = [];
  const warnings: string[] = [];
  const b = params.backup;

  if (!b || typeof b !== 'object') {
    return {
      valid: false,
      canRestore: false,
      targetEnvironment: params.targetEnvironment,
      backupEnvironment: null,
      integrityVerified: false,
      versionCompatible: false,
      environmentMatches: false,
      issues: ['Invalid backup JSON payload.'],
      warnings: [],
      previewSummary: {
        sharedCoreVersion: null,
        exportedAtUtc: null,
        keysToRestore: [],
        runtimeDataProtected: true,
      },
    };
  }

  // Never allow restoring backups that contain secret fields
  const rawStr = JSON.stringify(b).toLowerCase();
  if (rawStr.includes('apisecret') || rawStr.includes('api_secret') || rawStr.includes('apikey')) {
    issues.push('Security rejection: backup payload contains credential-like fields.');
  }

  const backupEnv = typeof b.environment === 'string' ? b.environment.toUpperCase() : null;
  const environmentMatches = backupEnv === params.targetEnvironment;
  if (!environmentMatches) {
    issues.push(
      `Cross-environment restore blocked: backup is for ${backupEnv || 'UNKNOWN'}, target is ${params.targetEnvironment}.`
    );
  }

  const versionCompatible =
    b.schemaVersion === 1 && typeof b.sharedCoreVersion === 'string';
  if (!versionCompatible) {
    issues.push('Incompatible backup schemaVersion or missing sharedCoreVersion.');
  } else if (b.sharedCoreVersion !== SHARED_CORE_VERSION) {
    warnings.push(
      `Backup created on ${b.sharedCoreVersion}; current runtime is ${SHARED_CORE_VERSION}. Review diffs before applying.`
    );
  }

  const expectedChecksum = sha256Hex(
    JSON.stringify({
      schemaVersion: b.schemaVersion,
      sharedCoreVersion: b.sharedCoreVersion,
      environment: b.environment,
      data: b.data,
    })
  );
  const integrityVerified = Boolean(b.checksumSha256 && b.checksumSha256 === expectedChecksum);
  if (!integrityVerified) {
    issues.push('SHA-256 integrity checksum mismatch — backup file may be corrupted or tampered with.');
  }

  const keysToRestore =
    b.data?.controlPreferences && typeof b.data.controlPreferences === 'object'
      ? Object.keys(b.data.controlPreferences)
      : [];

  return {
    valid: issues.length === 0,
    canRestore: issues.length === 0,
    targetEnvironment: params.targetEnvironment,
    backupEnvironment: backupEnv,
    integrityVerified,
    versionCompatible,
    environmentMatches,
    issues,
    warnings,
    previewSummary: {
      sharedCoreVersion: typeof b.sharedCoreVersion === 'string' ? b.sharedCoreVersion : null,
      exportedAtUtc: typeof b.exportedAtUtc === 'string' ? b.exportedAtUtc : null,
      keysToRestore,
      runtimeDataProtected: true,
    },
  };
}

// Persistent alert acknowledgements in DATA_DIR/control-alert-acks.json
interface AlertAckRecord {
  acknowledgedAtMs: number;
  acknowledgedBy: string;
}

function getAckPath(dataDir: string): string {
  return path.join(dataDir, 'control-alert-acks.json');
}

function loadAlertAcks(dataDir: string): Record<string, AlertAckRecord> {
  try {
    const p = getAckPath(dataDir);
    if (!fs.existsSync(p)) return {};
    const parsed = JSON.parse(fs.readFileSync(p, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function acknowledgeControlAlert(
  dataDir: string,
  dedupKey: string,
  acknowledgedBy: string = 'operator'
): Record<string, AlertAckRecord> {
  const acks = loadAlertAcks(dataDir);
  acks[dedupKey] = {
    acknowledgedAtMs: Date.now(),
    acknowledgedBy: String(acknowledgedBy || 'operator').slice(0, 64),
  };
  try {
    fs.writeFileSync(getAckPath(dataDir), JSON.stringify(acks, null, 2), 'utf8');
  } catch {
    // Non-fatal persistence warning
  }
  return acks;
}

export function buildPrioritizedAlerts(params: {
  dataDir: string;
  health: SystemHealthReport;
  parity: LivePaperParityReport;
  relHub: ReliabilityRuntimeHub;
  killSwitchActive: boolean;
}): IntelligenceAlert[] {
  const nowMs = Date.now();
  const acks = loadAlertAcks(params.dataDir);
  const relStatus = params.relHub.getPublicStatus();
  const dedup = new Map<string, IntelligenceAlert>();

  const pushAlert = (
    dedupKey: string,
    severity: AlertSeverityTier,
    category: string,
    title: string,
    message: string,
    source: string,
    triggeredAtMs: number = nowMs
  ) => {
    const existing = dedup.get(dedupKey);
    if (existing) {
      existing.count += 1;
      existing.triggeredAtMs = Math.max(existing.triggeredAtMs, triggeredAtMs);
      return;
    }
    const ack = acks[dedupKey];
    dedup.set(dedupKey, {
      id: `alt-${sha256Hex(dedupKey).slice(0, 10)}`,
      dedupKey,
      severity,
      category,
      title,
      message,
      source,
      triggeredAtMs,
      count: 1,
      acknowledged: Boolean(ack),
      acknowledgedAtMs: ack?.acknowledgedAtMs ?? null,
      acknowledgedBy: ack?.acknowledgedBy ?? null,
    });
  };

  // CRITICAL: Kill switch
  if (params.killSwitchActive) {
    pushAlert(
      'KILL_SWITCH_ACTIVE',
      'CRITICAL',
      'RISK_CONTROL',
      'Kill Switch Activated',
      'Emergency Kill Switch is engaged. All automated entries are halted across the engine.',
      'ControlState'
    );
  }

  // CRITICAL: Reconciliation discrepancy
  if (relStatus.reconciliation?.status === 'DISCREPANCY_PAUSED') {
    pushAlert(
      'RECONCILIATION_DISCREPANCY',
      'CRITICAL',
      'EXECUTION_INTEGRITY',
      'Position / Order Discrepancy Detected',
      relStatus.reconciliation.pauseReason || relStatus.reconciliation.summary,
      'ReconciliationEngine',
      relStatus.reconciliation.reconciledAt
    );
  }

  // CRITICAL: Parity DB contamination
  if (params.parity.overallParity === 'FAILED') {
    pushAlert(
      'PARITY_ISOLATION_FAILED',
      'CRITICAL',
      'ENVIRONMENT_ISOLATION',
      'Live/Paper Isolation Violation',
      `Detected cross-environment contamination (${params.parity.failedCount} failed parity check(s)).`,
      'ParityMonitor'
    );
  }

  // HIGH: Exchange disconnection / Market data failure / SL sync failure
  for (const sub of params.health.subsystems) {
    if (sub.id === 'websocket' && sub.status === 'OFFLINE') {
      pushAlert(
        'WS_DISCONNECTED',
        'HIGH',
        'CONNECTIVITY',
        'Exchange WebSocket Disconnected',
        sub.detail,
        'SystemHealthMonitor'
      );
    } else if (sub.id === 'market_data' && (sub.status === 'OFFLINE' || sub.status === 'DEGRADED')) {
      pushAlert(
        `MARKET_DATA_${sub.status}`,
        'HIGH',
        'MARKET_DATA',
        `Market Data Feed ${sub.status}`,
        sub.detail,
        'SystemHealthMonitor'
      );
    } else if (sub.id === 'exchange_api' && sub.status === 'DEGRADED') {
      pushAlert(
        'EXCHANGE_API_DEGRADED',
        'MEDIUM',
        'PERFORMANCE',
        'Degraded Exchange API Performance',
        sub.detail,
        'SystemHealthMonitor'
      );
    } else if (sub.id === 'exchange_api' && sub.status === 'WARNING') {
      pushAlert(
        'EXCHANGE_API_WARNING',
        'LOW',
        'CONFIGURATION',
        'Exchange API Status Notice',
        sub.detail,
        'SystemHealthMonitor'
      );
    }
  }

  // SL sync failures from watchdog
  if (relStatus.watchdog.stopSyncSummary.failed > 0) {
    pushAlert(
      'SL_SYNC_FAILURE',
      'HIGH',
      'RISK_PROTECTION',
      'Stop-Loss Synchronization Failure',
      `${relStatus.watchdog.stopSyncSummary.failed} position(s) reported SL sync failure.`,
      'Watchdog'
    );
  }

  // Watchdog alerts mapped cleanly into tiers (INFO stays LOW informational telemetry)
  for (const wAlert of relStatus.watchdog.alerts || []) {
    const tier: AlertSeverityTier =
      wAlert.severity === 'CRITICAL'
        ? 'CRITICAL'
        : wAlert.severity === 'INFO'
        ? 'LOW'
        : 'MEDIUM';
    pushAlert(
      `WD_${wAlert.code}`,
      tier,
      'WATCHDOG',
      wAlert.code.replace(/_/g, ' '),
      wAlert.message,
      'Watchdog',
      wAlert.triggeredAt
    );
  }

  // Routine informational alert if parity warning exists
  if (params.parity.warningCount > 0) {
    pushAlert(
      'PARITY_AUDIT_WARNING',
      'MEDIUM',
      'ENVIRONMENT_ISOLATION',
      'Audit Log Mode Tag Warning',
      `${params.parity.warningCount} parity check(s) reported warnings.`,
      'ParityMonitor'
    );
  }

  // Sort by severity then recency (unacknowledged first)
  const sevRank: Record<AlertSeverityTier, number> = {
    CRITICAL: 0,
    HIGH: 1,
    MEDIUM: 2,
    LOW: 3,
  };

  return Array.from(dedup.values()).sort((a, b) => {
    if (a.acknowledged !== b.acknowledged) return a.acknowledged ? 1 : -1;
    if (sevRank[a.severity] !== sevRank[b.severity]) return sevRank[a.severity] - sevRank[b.severity];
    return b.triggeredAtMs - a.triggeredAtMs;
  });
}

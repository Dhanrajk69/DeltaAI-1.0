export type HealthSeverity = 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW' | 'INFORMATIONAL';

export type HealthIssueStatus = 'OPEN' | 'INVESTIGATING' | 'RESOLVED' | 'DISMISSED';

export type HealthScopeMode = 'LIVE' | 'PAPER' | 'SHARED';

export type SubsystemCheckStatus = 'HEALTHY' | 'WARNING' | 'DEGRADED' | 'OFFLINE' | 'UNKNOWN';

export type HealthSubsystemCategory =
  | 'BACKEND'
  | 'FRONTEND'
  | 'MARKET_DATA'
  | 'TRADING_INFRA'
  | 'DATA_INTEGRITY';

export interface CopilotHealthIssue {
  id: string;
  fingerprint: string;
  affectedTarget: string;
  category: HealthSubsystemCategory;
  severity: HealthSeverity;
  mode: HealthScopeMode;
  description: string;
  firstOccurredAtMs: number;
  lastOccurredAtMs: number;
  frequency: number;
  errorDetails: string;
  evidence: Record<string, string | number | boolean | null>;
  suggestedFix: string;
  status: HealthIssueStatus;
  confirmedFault: boolean;
}

export interface CopilotSubsystemHealth {
  id: string;
  name: string;
  category: HealthSubsystemCategory;
  mode: HealthScopeMode;
  status: SubsystemCheckStatus;
  freshnessMs: number | null;
  sourceTimestampMs: number | null;
  latencyMs: number | null;
  detail: string;
  evidence?: Record<string, string | number | boolean | null>;
}

export interface InstrumentFreshnessCheck {
  symbol: string;
  markPrice: number | null;
  indexPrice: number | null;
  lastTickMs: number | null;
  tickAgeMs: number | null;
  spreadPct: number | null;
  status: SubsystemCheckStatus;
  issue: string | null;
}

export interface DataIntegrityCheck {
  id: string;
  label: string;
  mode: HealthScopeMode;
  status: 'PASS' | 'WARNING' | 'FAIL' | 'UNKNOWN';
  detail: string;
  checkedAtMs: number;
  evidence?: Record<string, string | number | boolean | null>;
}

export interface ModeIsolatedHealthSummary {
  mode: 'LIVE' | 'PAPER';
  overallStatus: SubsystemCheckStatus;
  worker: {
    running: boolean;
    engineStatus: string;
    workerId: string | null;
    cycleSequence: number;
    lastHeartbeatAtMs: number | null;
    lastSuccessfulCycleAtMs: number | null;
    heartbeatAgeMs: number | null;
    maxPermittedHeartbeatAgeMs: number;
    isStale: boolean;
    consecutiveFailedCycles: number;
    lastCycleDurationMs: number | null;
    ownerLockHeld: boolean;
    lastError: string | null;
  };
  positions: {
    openCount: number;
    protectiveStopsVerified: boolean;
    missingStopCount: number;
    reconciliationStatus: string;
    newEntriesPaused: boolean;
    pauseReason: string | null;
  };
  orders: {
    trackedOpenCount: number;
    duplicateBlocks: number;
  };
  records: {
    tradeHistoryCount: number;
    auditLogCount: number;
    crossContaminationCount: number;
  };
  dailyGuard: {
    tradesToday: number | null;
    maxTradesPerDay: number | null;
    dailyLosses: number | null;
    consecutiveLosses: number | null;
    blocked: boolean;
    blockReason: string | null;
  } | null;
  runtimeErrorCount: number;
  openIssueCount: number;
}

export interface FrontendClientTelemetrySnapshot {
  capturedAtMs: number;
  activeMode: 'LIVE' | 'PAPER';
  selectedSymbol: string;
  displayedMarkPrice: number | null;
  displayedOpenPositionsCount: number;
  wsClientStatus: string | null;
  wsLastTickMs: number | null;
  wsLastCandleMs: number | null;
  wsLatencyMs: number | null;
  layoutOverflowDetected: boolean;
  viewportWidth: number;
  scrollWidth: number;
  userAgent?: string;
}

export interface FrontendIncidentInput {
  fingerprint: string;
  category: 'JS_RUNTIME' | 'RENDER_ERROR' | 'API_FAILURE' | 'LAYOUT_OVERFLOW' | 'UI_STATE' | 'NAVIGATION';
  severity: HealthSeverity;
  mode: HealthScopeMode;
  affectedTarget: string;
  description: string;
  errorDetails: string;
  occurredAtMs: number;
  evidence?: Record<string, string | number | boolean | null>;
}

export interface GlobalApplicationHealthSnapshot {
  evaluatedAtMs: number;
  serverTimeUtc: string;
  lastSuccessfulMonitorAtMs: number;
  overallStatus: SubsystemCheckStatus;
  backendProcess: {
    uptimeSeconds: number;
    serverBuildId: string;
    eventLoopLagP95Ms: number | null;
    memoryRssMb: number;
    heapUsedMb: number;
    heapTotalMb: number;
    unexpectedRestartsEstimate: number | null;
    apiAvgLatencyMs: number | null;
    apiP95LatencyMs: number | null;
    apiErrorRatePct: number | null;
    apiTotalRequests: number;
    apiFailedRequests: number;
    apiRateLimitedCount: number;
  };
  subsystems: CopilotSubsystemHealth[];
  healthyServicesCount: number;
  degradedServicesCount: number;
  unknownServicesCount: number;
  marketDataBySymbol: InstrumentFreshnessCheck[];
  integrityChecks: DataIntegrityCheck[];
  liveSummary: ModeIsolatedHealthSummary;
  paperSummary: ModeIsolatedHealthSummary;
  issues: CopilotHealthIssue[];
  issueCounts: {
    critical: number;
    high: number;
    medium: number;
    low: number;
    informational: number;
    openTotal: number;
  };
  frontendSnapshot: FrontendClientTelemetrySnapshot | null;
}

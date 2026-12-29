import React, { useState, useEffect, useCallback } from 'react';
import {
  Activity,
  ShieldCheck,
  ShieldAlert,
  AlertTriangle,
  RefreshCw,
  Download,
  Upload,
  CheckCircle2,
  XCircle,
  Bell,
  Server,
  GitBranch,
  Lock,
  Check,
} from 'lucide-react';
import type { TradingMode } from '../types';
import { authFetch } from '../services/firebaseClient';

type ServiceHealthState = 'HEALTHY' | 'WARNING' | 'DEGRADED' | 'OFFLINE' | 'RECOVERING';

interface SubsystemHealthItem {
  id: string;
  name: string;
  category: string;
  status: ServiceHealthState;
  latencyMs: number | null;
  detail: string;
  lastCheckedMs: number;
}

interface SystemHealthReport {
  overallStatus: ServiceHealthState;
  evaluatedAtMs: number;
  sharedCoreVersion: string;
  uptimeSeconds: number;
  memoryMb: { rss: number; heapUsed: number; heapTotal: number };
  subsystems: SubsystemHealthItem[];
}

interface ParityCheckItem {
  id: string;
  label: string;
  status: 'PASS' | 'WARNING' | 'FAIL';
  sharedValue: string;
  liveValue: string;
  paperValue: string;
  detail: string;
}

interface LivePaperParityReport {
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

interface IntelligenceAlert {
  id: string;
  dedupKey: string;
  severity: 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW';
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

interface BackupValidationResult {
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

interface ControlObservabilityPanelProps {
  tradingMode: TradingMode;
  onActionMessage?: (msg: string) => void;
}

const healthBadgeClass = (status: ServiceHealthState): string => {
  switch (status) {
    case 'HEALTHY':
      return 'bg-[#062419] text-[#34D399] border-[#34D399]/40';
    case 'WARNING':
      return 'bg-[#2E1A05] text-[#FBBF24] border-[#FBBF24]/40';
    case 'RECOVERING':
      return 'bg-[#082F49] text-[#38BDF8] border-[#38BDF8]/40';
    case 'DEGRADED':
      return 'bg-[#431407] text-[#FB923C] border-[#FB923C]/40';
    case 'OFFLINE':
    default:
      return 'bg-[#450A0A] text-[#F87171] border-[#F87171]/40';
  }
};

const alertSeverityClass = (severity: IntelligenceAlert['severity']): string => {
  switch (severity) {
    case 'CRITICAL':
      return 'bg-[#450A0A] text-[#F87171] border-[#F87171]/50';
    case 'HIGH':
      return 'bg-[#431407] text-[#FB923C] border-[#FB923C]/50';
    case 'MEDIUM':
      return 'bg-[#2E1A05] text-[#FBBF24] border-[#FBBF24]/40';
    case 'LOW':
    default:
      return 'bg-[#082F49] text-[#38BDF8] border-[#38BDF8]/40';
  }
};

const formatUptime = (seconds: number): string => {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
};

export const ControlObservabilityPanel: React.FC<ControlObservabilityPanelProps> = ({
  tradingMode,
  onActionMessage,
}) => {
  const [health, setHealth] = useState<SystemHealthReport | null>(null);
  const [parity, setParity] = useState<LivePaperParityReport | null>(null);
  const [alerts, setAlerts] = useState<IntelligenceAlert[]>([]);
  const [isManualProbing, setIsManualProbing] = useState<boolean>(false);
  const [severityFilter, setSeverityFilter] = useState<'ALL' | 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW'>('ALL');
  const [showAcknowledged, setShowAcknowledged] = useState<boolean>(false);
  const [backupJsonInput, setBackupJsonInput] = useState<string>('');
  const [backupValidation, setBackupValidation] = useState<BackupValidationResult | null>(null);
  const [backupBusy, setBackupBusy] = useState<boolean>(false);
  const [authorizeRestore, setAuthorizeRestore] = useState<boolean>(false);

  const fetchAll = useCallback(async (manual = false) => {
    if (manual) setIsManualProbing(true);
    try {
      const [hRes, pRes, aRes] = await Promise.all([
        authFetch('/api/control/system-health', { headers: { 'Cache-Control': 'no-store' } }),
        authFetch('/api/control/parity-monitor', { headers: { 'Cache-Control': 'no-store' } }),
        authFetch('/api/control/alerts', { headers: { 'Cache-Control': 'no-store' } }),
      ]);
      if (hRes.ok) {
        const hJson = await hRes.json();
        if (hJson?.health) setHealth(hJson.health);
      }
      if (pRes.ok) {
        const pJson = await pRes.json();
        if (pJson?.parity) setParity(pJson.parity);
      }
      if (aRes.ok) {
        const aJson = await aRes.json();
        if (Array.isArray(aJson?.alerts)) setAlerts(aJson.alerts);
      }
    } catch {
      // keep previous real reading
    } finally {
      if (manual) setIsManualProbing(false);
    }
  }, []);

  useEffect(() => {
    void fetchAll(true);
    const t = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      void fetchAll(false);
    }, 10_000);
    return () => clearInterval(t);
  }, [fetchAll]);

  const handleAcknowledgeAlert = async (dedupKey: string) => {
    try {
      const res = await authFetch('/api/control/alerts/ack', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ dedupKey, acknowledgedBy: 'operator' }),
      });
      if (res.ok) {
        const json = await res.json();
        if (Array.isArray(json?.alerts)) setAlerts(json.alerts);
        onActionMessage?.(`Alert acknowledged (${dedupKey}).`);
      }
    } catch {
      onActionMessage?.('Failed to persist alert acknowledgement.');
    }
  };

  const handleExportBackup = async () => {
    setBackupBusy(true);
    try {
      const res = await authFetch(`/api/control/backup/export?mode=${tradingMode}`, {
        headers: { 'Cache-Control': 'no-store' },
      });
      const json = await res.json();
      if (res.ok && json?.backup) {
        const pretty = JSON.stringify(json.backup, null, 2);
        const blob = new Blob([pretty], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `deltaai-config-backup-${tradingMode.toLowerCase()}-${new Date().toISOString().slice(0, 10)}.json`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
        setBackupJsonInput(pretty);
        onActionMessage?.(`Exported sanitized ${tradingMode} config backup (SHA-256 verified, zero credentials).`);
      } else {
        onActionMessage?.(json?.error || `Backup export failed (HTTP ${res.status}).`);
      }
    } catch {
      onActionMessage?.('Backup export failed.');
    } finally {
      setBackupBusy(false);
    }
  };

  const handleValidateOrRestore = async (apply: boolean) => {
    if (!backupJsonInput.trim()) {
      onActionMessage?.('Paste or load a backup JSON payload first.');
      return;
    }
    let parsed: any;
    try {
      parsed = JSON.parse(backupJsonInput);
    } catch {
      onActionMessage?.('Backup JSON could not be parsed.');
      return;
    }
    setBackupBusy(true);
    try {
      const res = await authFetch('/api/control/backup/validate-restore', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          backup: parsed,
          targetEnvironment: tradingMode,
          apply,
          authorized: apply ? authorizeRestore : false,
        }),
      });
      const json = await res.json();
      if (json?.validation) {
        setBackupValidation(json.validation);
        if (json.applied) {
          onActionMessage?.(`Validated backup safely applied to ${tradingMode} configuration. Historical trades untouched.`);
          setAuthorizeRestore(false);
        } else if (json.validation.canRestore) {
          onActionMessage?.(`Backup integrity & ${tradingMode} environment check PASSED.`);
        } else {
          onActionMessage?.(`Backup blocked: ${json.validation.issues?.[0] || 'Validation failed'}`);
        }
      }
    } catch {
      onActionMessage?.('Backup validation request failed.');
    } finally {
      setBackupBusy(false);
    }
  };

  const visibleAlerts = alerts.filter((a) => {
    if (!showAcknowledged && a.acknowledged) return false;
    if (severityFilter !== 'ALL' && a.severity !== severityFilter) return false;
    return true;
  });

  const unackCriticalCount = alerts.filter((a) => !a.acknowledged && a.severity === 'CRITICAL').length;
  const unackHighCount = alerts.filter((a) => !a.acknowledged && a.severity === 'HIGH').length;

  return (
    <div className="space-y-5">
      {/* 1. SYSTEM HEALTH MONITOR (10 Real Subsystems) */}
      <div className="rounded-xl bg-[#141E30] border border-[#23324B] p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#23324B] pb-3">
          <div className="flex items-center gap-2.5">
            <Server className="w-4 h-4 text-[#38BDF8]" />
            <div>
              <h4 className="text-sm font-semibold text-slate-100">
                Central System Health Monitor
              </h4>
              <p className="text-[11px] text-slate-400">
                Real-time probes across 10 core subsystems · Shared Core {health?.sharedCoreVersion || '—'} · Uptime {health ? formatUptime(health.uptimeSeconds) : '—'}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            {health && (
              <span className={`px-2.5 py-1 rounded-md border text-[11px] font-mono font-semibold uppercase ${healthBadgeClass(health.overallStatus)}`}>
                {health.overallStatus}
              </span>
            )}
            <button
              type="button"
              onClick={() => void fetchAll(true)}
              disabled={isManualProbing}
              className="flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-[#0E1626] border border-[#23324B] text-[11px] text-slate-200 hover:border-slate-500 transition-colors cursor-pointer disabled:opacity-60"
            >
              <RefreshCw className={`w-3 h-3 ${isManualProbing ? 'animate-spin' : ''}`} />
              <span>Probe</span>
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5">
          {(health?.subsystems || []).map((sub) => (
            <div
              key={sub.id}
              className="rounded-lg bg-[#0E1626] border border-[#23324B] p-3 flex flex-col justify-between gap-2"
            >
              <div className="flex items-start justify-between gap-2">
                <span className="text-xs font-medium text-slate-200 leading-snug">{sub.name}</span>
                <span className={`px-1.5 py-0.5 rounded border text-[9.5px] font-mono font-bold uppercase shrink-0 ${healthBadgeClass(sub.status)}`}>
                  {sub.status}
                </span>
              </div>
              <div className="text-[11px] text-slate-400 leading-snug">
                {sub.detail}
              </div>
              <div className="flex items-center justify-between text-[10px] font-mono text-slate-500 pt-1 border-t border-[#23324B]/60">
                <span>{sub.latencyMs !== null ? `${sub.latencyMs}ms` : 'Probe OK'}</span>
                <span>{new Date(sub.lastCheckedMs).toLocaleTimeString()}</span>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* 2. LIVE / PAPER PARITY MONITOR */}
      <div className="rounded-xl bg-[#141E30] border border-[#23324B] p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#23324B] pb-3">
          <div className="flex items-center gap-2.5">
            <GitBranch className="w-4 h-4 text-[#10B981]" />
            <div>
              <h4 className="text-sm font-semibold text-slate-100">
                Live / Paper Shared-Core Parity Monitor
              </h4>
              <p className="text-[11px] text-slate-400">
                Verifies Shared Core + Isolated Runtime boundary · Strategy Hash: <span className="font-mono text-slate-300">{parity?.strategyDefinitionsHash || '—'}</span> · Zero secrets exposed
              </p>
            </div>
          </div>
          {parity && (
            <span
              className={`px-2.5 py-1 rounded-md border text-[11px] font-mono font-semibold uppercase ${
                parity.overallParity === 'VERIFIED'
                  ? 'bg-[#062419] text-[#34D399] border-[#34D399]/40'
                  : parity.overallParity === 'WARNING'
                  ? 'bg-[#2E1A05] text-[#FBBF24] border-[#FBBF24]/40'
                  : 'bg-[#450A0A] text-[#F87171] border-[#F87171]/40'
              }`}
            >
              {parity.overallParity}
            </span>
          )}
        </div>

        <div className="overflow-x-auto rounded-lg border border-[#23324B] bg-[#0E1626]">
          <table className="w-full text-xs text-left">
            <thead className="border-b border-[#23324B] text-slate-400">
              <tr>
                <th className="px-3 py-2 font-medium">Parity Check</th>
                <th className="px-3 py-2 font-medium">Status</th>
                <th className="px-3 py-2 font-medium">Shared Core</th>
                <th className="px-3 py-2 font-medium">Live Runtime</th>
                <th className="px-3 py-2 font-medium">Paper Runtime</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#23324B]">
              {(parity?.checks || []).map((chk) => (
                <tr key={chk.id} className="hover:bg-[#141E30]/70">
                  <td className="px-3 py-2">
                    <div className="font-medium text-slate-200">{chk.label}</div>
                    <div className="text-[11px] text-slate-400">{chk.detail}</div>
                  </td>
                  <td className="px-3 py-2 font-mono">
                    <span
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded border text-[10px] font-bold ${
                        chk.status === 'PASS'
                          ? 'bg-[#062419] text-[#34D399] border-[#34D399]/40'
                          : chk.status === 'WARNING'
                          ? 'bg-[#2E1A05] text-[#FBBF24] border-[#FBBF24]/40'
                          : 'bg-[#450A0A] text-[#F87171] border-[#F87171]/40'
                      }`}
                    >
                      {chk.status === 'PASS' ? <CheckCircle2 className="w-3 h-3" /> : chk.status === 'WARNING' ? <AlertTriangle className="w-3 h-3" /> : <XCircle className="w-3 h-3" />}
                      {chk.status}
                    </span>
                  </td>
                  <td className="px-3 py-2 font-mono text-[11px] text-slate-300">{chk.sharedValue}</td>
                  <td className="px-3 py-2 font-mono text-[11px] text-slate-300">{chk.liveValue}</td>
                  <td className="px-3 py-2 font-mono text-[11px] text-slate-300">{chk.paperValue}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* 3. ALERT INTELLIGENCE (Prioritized & Deduplicated) */}
      <div className="rounded-xl bg-[#141E30] border border-[#23324B] p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#23324B] pb-3">
          <div className="flex items-center gap-2.5">
            <Bell className="w-4 h-4 text-[#FBBF24]" />
            <div>
              <h4 className="text-sm font-semibold text-slate-100">
                Prioritized Alert Intelligence
              </h4>
              <p className="text-[11px] text-slate-400">
                Deduplicated alerts · {unackCriticalCount} Critical · {unackHighCount} High unacknowledged
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {(['ALL', 'CRITICAL', 'HIGH', 'MEDIUM', 'LOW'] as const).map((sev) => (
              <button
                key={sev}
                type="button"
                onClick={() => setSeverityFilter(sev)}
                className={`px-2 py-1 rounded text-[10px] font-mono font-semibold border cursor-pointer ${
                  severityFilter === sev
                    ? 'bg-[#23324B] text-white border-slate-400'
                    : 'bg-[#0E1626] text-slate-400 border-[#23324B] hover:text-slate-200'
                }`}
              >
                {sev}
              </button>
            ))}
            <button
              type="button"
              onClick={() => setShowAcknowledged((v) => !v)}
              className={`px-2 py-1 rounded text-[10px] font-mono border cursor-pointer ${
                showAcknowledged
                  ? 'bg-[#23324B] text-[#38BDF8] border-[#38BDF8]/40'
                  : 'bg-[#0E1626] text-slate-400 border-[#23324B]'
              }`}
            >
              {showAcknowledged ? 'Showing Acked' : 'Hide Acked'}
            </button>
          </div>
        </div>

        {visibleAlerts.length === 0 ? (
          <div className="rounded-lg bg-[#0E1626] border border-[#23324B] px-4 py-5 text-center text-xs text-slate-400">
            No {severityFilter !== 'ALL' ? `${severityFilter.toLowerCase()} ` : ''}active alerts requiring attention.
          </div>
        ) : (
          <div className="space-y-2 max-h-64 overflow-y-auto">
            {visibleAlerts.map((alert) => (
              <div
                key={alert.id}
                className={`rounded-lg bg-[#0E1626] border border-[#23324B] px-3 py-2.5 flex flex-wrap items-start justify-between gap-3 ${
                  alert.acknowledged ? 'opacity-60' : ''
                }`}
              >
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className={`px-1.5 py-0.5 rounded border text-[9.5px] font-mono font-bold uppercase ${alertSeverityClass(alert.severity)}`}>
                      {alert.severity}
                    </span>
                    <span className="text-xs font-semibold text-slate-100">{alert.title}</span>
                    <span className="text-[10px] font-mono text-slate-500">
                      {alert.source} · {new Date(alert.triggeredAtMs).toLocaleTimeString()}
                    </span>
                  </div>
                  <div className="text-[11px] text-slate-300">{alert.message}</div>
                </div>
                {alert.acknowledged ? (
                  <span className="inline-flex items-center gap-1 text-[10px] font-mono text-[#34D399] shrink-0">
                    <Check className="w-3 h-3" /> Acked
                  </span>
                ) : (
                  <button
                    type="button"
                    onClick={() => void handleAcknowledgeAlert(alert.dedupKey)}
                    className="px-2.5 py-1 rounded bg-[#1B283E] hover:bg-[#23324B] border border-[#23324B] text-[10.5px] font-medium text-slate-200 cursor-pointer shrink-0"
                  >
                    Acknowledge
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* 4. CONTROLLED BACKUP & RECOVERY */}
      <div className="rounded-xl bg-[#141E30] border border-[#23324B] p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#23324B] pb-3">
          <div className="flex items-center gap-2.5">
            <Lock className="w-4 h-4 text-[#38BDF8]" />
            <div>
              <h4 className="text-sm font-semibold text-slate-100">
                Controlled Configuration Backup &amp; Recovery ({tradingMode})
              </h4>
              <p className="text-[11px] text-slate-400">
                SHA-256 checksum verified · Cross-environment restore blocked · Runtime trades, orders &amp; credentials never included
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={backupBusy}
            onClick={() => void handleExportBackup()}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#0E1626] hover:bg-[#1B283E] border border-[#38BDF8]/40 text-[#38BDF8] text-xs font-semibold cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Export {tradingMode} Backup</span>
          </button>
        </div>

        <textarea
          value={backupJsonInput}
          onChange={(e) => {
            setBackupJsonInput(e.target.value);
            setBackupValidation(null);
            setAuthorizeRestore(false);
          }}
          placeholder={`Paste a DeltaAI ${tradingMode} config backup JSON payload here to verify SHA-256 integrity, version compatibility, and environment lock...`}
          className="w-full h-24 rounded-lg bg-[#0E1626] border border-[#23324B] p-2.5 text-[11px] font-mono text-slate-200 focus:outline-none focus:border-[#38BDF8]/50"
        />

        <div className="flex flex-wrap items-center justify-between gap-3">
          <label className="inline-flex items-center gap-2 text-[11px] text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={authorizeRestore}
              onChange={(e) => setAuthorizeRestore(e.target.checked)}
              className="rounded border-[#23324B] bg-[#0E1626]"
            />
            <span>I authorize restoring validated preferences into <strong>{tradingMode}</strong> (runtime trades untouched).</span>
          </label>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={backupBusy || !backupJsonInput.trim()}
              onClick={() => void handleValidateOrRestore(false)}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#0E1626] border border-[#23324B] text-xs text-slate-200 hover:border-slate-500 disabled:opacity-50 cursor-pointer"
            >
              <ShieldCheck className="w-3.5 h-3.5 text-[#38BDF8]" />
              <span>Validate Only</span>
            </button>
            <button
              type="button"
              disabled={backupBusy || !backupValidation?.canRestore || !authorizeRestore}
              onClick={() => void handleValidateOrRestore(true)}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white text-xs font-semibold cursor-pointer"
            >
              <Upload className="w-3.5 h-3.5" />
              <span>Restore Safe Config</span>
            </button>
          </div>
        </div>

        {backupValidation && (
          <div
            className={`rounded-lg border p-3 text-xs space-y-1.5 ${
              backupValidation.canRestore
                ? 'bg-[#062419]/60 border-[#34D399]/40 text-slate-200'
                : 'bg-[#450A0A]/60 border-[#F87171]/40 text-slate-200'
            }`}
          >
            <div className="flex flex-wrap items-center gap-2 font-mono text-[11px]">
              <span className="font-bold">{backupValidation.canRestore ? 'VALIDATION PASSED' : 'RESTORE BLOCKED'}</span>
              <span>· Integrity: {backupValidation.integrityVerified ? 'OK' : 'FAILED'}</span>
              <span>· Version: {backupValidation.versionCompatible ? 'OK' : 'INCOMPATIBLE'}</span>
              <span>· Env: {backupValidation.environmentMatches ? `MATCH (${backupValidation.targetEnvironment})` : `MISMATCH (${backupValidation.backupEnvironment} ≠ ${backupValidation.targetEnvironment})`}</span>
            </div>
            {backupValidation.issues.map((issue, idx) => (
              <div key={idx} className="text-[11px] text-[#F87171] flex items-center gap-1.5">
                <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
                <span>{issue}</span>
              </div>
            ))}
            {backupValidation.warnings.map((w, idx) => (
              <div key={idx} className="text-[11px] text-[#FBBF24] flex items-center gap-1.5">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                <span>{w}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};

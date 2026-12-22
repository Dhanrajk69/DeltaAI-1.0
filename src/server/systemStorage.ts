import { execFile } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { promisify } from 'util';

const execFileAsync = promisify(execFile);

export const AUTO_CLEAR_THRESHOLD_PCT = 85;
export const AUTO_CLEAR_COOLDOWN_MS = 30 * 60 * 1000; // 30 minutes
export const AUTO_CLEAR_POLL_INTERVAL_MS = 5 * 60 * 1000; // 5 minutes

export interface DirectoryStorageEntry {
  path: string;
  label: string;
  sizeKB: number;
  sizeMB: number;
  sizeGB: number;
}

export interface AutoClearStatus {
  enabled: boolean;
  thresholdPct: number;
  cooldownMinutes: number;
  lastTriggeredAt: string | null;
  lastFreedMB: number | null;
  lastUsedPctBefore: number | null;
  lastUsedPctAfter: number | null;
  totalRuns: number;
  triggeredNow: boolean;
}

export interface SystemStorageSnapshot {
  ok: true;
  totalGB: number;
  usedGB: number;
  availGB: number;
  usedPct: number;
  mount: '/';
  device: string;
  totalKB: number;
  usedKB: number;
  availKB: number;
  directories: {
    varLog: DirectoryStorageEntry;
    npmCache: DirectoryStorageEntry;
    userCache: DirectoryStorageEntry;
    tmp: DirectoryStorageEntry;
  };
  autoClear: AutoClearStatus;
  updatedAt: string;
}

export interface SystemCleanupActionResult {
  step: string;
  status: 'ok' | 'skipped';
  detail?: string;
}

export interface SystemCleanupResult {
  ok: true;
  freedMB: number;
  storage: SystemStorageSnapshot;
  actions: SystemCleanupActionResult[];
}

interface PersistedWatchdogState {
  enabled: boolean;
  thresholdPct: number;
  lastTriggeredAt: string | null;
  lastTriggeredAtMs: number;
  lastFreedMB: number | null;
  lastUsedPctBefore: number | null;
  lastUsedPctAfter: number | null;
  totalRuns: number;
}

const round1 = (value: number): number => Math.round(value * 10) / 10;
const round2 = (value: number): number => Math.round(value * 100) / 100;

let watchdogDataDir = path.resolve(
  process.env.DELTAAI_DATA_DIR || path.join(os.homedir(), '.deltaai-data')
);

let watchdogState: PersistedWatchdogState | null = null;
let watchdogTimer: ReturnType<typeof setInterval> | null = null;

function getWatchdogStatePath(): string {
  return path.join(watchdogDataDir, 'storage_watchdog.json');
}

function loadWatchdogState(): PersistedWatchdogState {
  if (watchdogState) return watchdogState;
  const fallback: PersistedWatchdogState = {
    enabled: true,
    thresholdPct: AUTO_CLEAR_THRESHOLD_PCT,
    lastTriggeredAt: null,
    lastTriggeredAtMs: 0,
    lastFreedMB: null,
    lastUsedPctBefore: null,
    lastUsedPctAfter: null,
    totalRuns: 0,
  };

  try {
    const filePath = getWatchdogStatePath();
    if (fs.existsSync(filePath)) {
      const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      watchdogState = {
        enabled: typeof raw?.enabled === 'boolean' ? raw.enabled : true,
        thresholdPct: AUTO_CLEAR_THRESHOLD_PCT,
        lastTriggeredAt: typeof raw?.lastTriggeredAt === 'string' ? raw.lastTriggeredAt : null,
        lastTriggeredAtMs: Number.isFinite(Number(raw?.lastTriggeredAtMs)) ? Number(raw.lastTriggeredAtMs) : 0,
        lastFreedMB: Number.isFinite(Number(raw?.lastFreedMB)) ? Number(raw.lastFreedMB) : null,
        lastUsedPctBefore: Number.isFinite(Number(raw?.lastUsedPctBefore)) ? Number(raw.lastUsedPctBefore) : null,
        lastUsedPctAfter: Number.isFinite(Number(raw?.lastUsedPctAfter)) ? Number(raw.lastUsedPctAfter) : null,
        totalRuns: Math.max(0, Math.round(Number(raw?.totalRuns) || 0)),
      };
      return watchdogState;
    }
  } catch {
    // Use default state on parse/read error
  }

  watchdogState = fallback;
  return watchdogState;
}

function persistWatchdogState(next: PersistedWatchdogState): void {
  watchdogState = next;
  try {
    fs.mkdirSync(watchdogDataDir, { recursive: true });
    fs.writeFileSync(getWatchdogStatePath(), JSON.stringify(next, null, 2), 'utf8');
  } catch {
    // Keep in-memory state if disk is temporarily full
  }
}

export function buildAutoClearStatus(triggeredNow = false): AutoClearStatus {
  const st = loadWatchdogState();
  return {
    enabled: st.enabled,
    thresholdPct: st.thresholdPct,
    cooldownMinutes: Math.round(AUTO_CLEAR_COOLDOWN_MS / 60000),
    lastTriggeredAt: st.lastTriggeredAt,
    lastFreedMB: st.lastFreedMB,
    lastUsedPctBefore: st.lastUsedPctBefore,
    lastUsedPctAfter: st.lastUsedPctAfter,
    totalRuns: st.totalRuns,
    triggeredNow,
  };
}

export function setAutoClearEnabled(enabled: boolean): AutoClearStatus {
  const current = loadWatchdogState();
  const next: PersistedWatchdogState = {
    ...current,
    enabled: Boolean(enabled),
  };
  persistWatchdogState(next);
  return buildAutoClearStatus(false);
}

function getProtectedPaths(): string[] {
  const home = os.homedir();
  const dataDir = path.resolve(process.env.DELTAAI_DATA_DIR || path.join(home, '.deltaai-data'));
  return [
    dataDir,
    watchdogDataDir,
    path.resolve(home, '.deltaai-data'),
    path.resolve(home, 'deltaai', '.env'),
    path.resolve(process.cwd(), '.env'),
  ];
}

function isProtectedPath(candidatePath: string): boolean {
  const resolved = path.resolve(candidatePath);
  const protectedPaths = getProtectedPaths();
  return protectedPaths.some(
    (protectedPath) =>
      resolved === protectedPath ||
      resolved.startsWith(protectedPath + path.sep) ||
      protectedPath.startsWith(resolved + path.sep)
  );
}

function parseDfRootOutput(stdout: string): {
  device: string;
  totalKB: number;
  usedKB: number;
  availKB: number;
  usedPct: number;
  mount: '/';
} {
  const lines = stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  const dataLines = lines.slice(1);
  const tokens = dataLines.join(' ').trim().split(/\s+/);

  const device = tokens[0] || '/dev/root';
  const totalKB = Math.max(0, Number(tokens[1]) || 0);
  const usedKB = Math.max(0, Number(tokens[2]) || 0);
  const availKB = Math.max(0, Number(tokens[3]) || 0);
  const rawPct = tokens[4] ? Number(String(tokens[4]).replace('%', '')) : NaN;
  const computedPct = totalKB > 0 ? Math.round((usedKB / totalKB) * 100) : 0;
  const usedPct = Number.isFinite(rawPct) ? Math.max(0, Math.min(100, Math.round(rawPct))) : computedPct;

  return {
    device,
    totalKB,
    usedKB,
    availKB,
    usedPct,
    mount: '/',
  };
}

async function measureDirectoryKB(dirPath: string): Promise<number> {
  try {
    await fs.promises.access(dirPath, fs.constants.F_OK);
  } catch {
    return 0;
  }

  try {
    const { stdout } = await execFileAsync('du', ['-sk', dirPath], {
      timeout: 4500,
      maxBuffer: 1024 * 1024,
    });
    const firstToken = stdout.trim().split(/\s+/)[0];
    return Math.max(0, Number(firstToken) || 0);
  } catch (err: any) {
    const partialStdout = typeof err?.stdout === 'string' ? err.stdout : '';
    const lines = partialStdout
      .split(/\r?\n/)
      .map((l: string) => l.trim())
      .filter((l: string) => l.length > 0);
    const lastLine = lines[lines.length - 1] || '';
    const firstToken = lastLine.split(/\s+/)[0];
    return Math.max(0, Number(firstToken) || 0);
  }
}

async function buildDirectoryEntry(dirPath: string, label: string): Promise<DirectoryStorageEntry> {
  const sizeKB = await measureDirectoryKB(dirPath);
  const sizeMB = round1(sizeKB / 1024);
  const sizeGB = round2(sizeKB / (1024 * 1024));
  return {
    path: dirPath,
    label,
    sizeKB,
    sizeMB,
    sizeGB,
  };
}

async function readRawStorageSnapshot(triggeredNow = false): Promise<SystemStorageSnapshot> {
  const home = os.homedir();
  const varLogPath = '/var/log';
  const npmCachePath = path.join(home, '.npm');
  const userCachePath = path.join(home, '.cache');
  const tmpPath = '/tmp';

  const [dfResult, varLog, npmCache, userCache, tmp] = await Promise.all([
    execFileAsync('df', ['-k', '/'], { timeout: 5000, maxBuffer: 512 * 1024 }),
    buildDirectoryEntry(varLogPath, '/var/log'),
    buildDirectoryEntry(npmCachePath, '~/.npm'),
    buildDirectoryEntry(userCachePath, '~/.cache'),
    buildDirectoryEntry(tmpPath, '/tmp'),
  ]);

  const parsed = parseDfRootOutput(dfResult.stdout);
  const totalGB = round2(parsed.totalKB / (1024 * 1024));
  const usedGB = round2(parsed.usedKB / (1024 * 1024));
  const availGB = round2(parsed.availKB / (1024 * 1024));

  return {
    ok: true,
    totalGB,
    usedGB,
    availGB,
    usedPct: parsed.usedPct,
    mount: '/',
    device: parsed.device,
    totalKB: parsed.totalKB,
    usedKB: parsed.usedKB,
    availKB: parsed.availKB,
    directories: {
      varLog,
      npmCache,
      userCache,
      tmp,
    },
    autoClear: buildAutoClearStatus(triggeredNow),
    updatedAt: new Date().toISOString(),
  };
}

export async function getSystemStorageSnapshot(options?: {
  evaluateAutoClear?: boolean;
}): Promise<SystemStorageSnapshot> {
  const snapshot = await readRawStorageSnapshot(false);
  if (!options?.evaluateAutoClear) {
    return snapshot;
  }

  const state = loadWatchdogState();
  const now = Date.now();
  const cooldownElapsed = now - state.lastTriggeredAtMs >= AUTO_CLEAR_COOLDOWN_MS;

  if (state.enabled && snapshot.usedPct >= state.thresholdPct && cooldownElapsed && !activeCleanupPromise) {
    const result = await runAutoClearCycle(snapshot);
    return result.storage;
  }

  return snapshot;
}

async function measureEntryBytesSafe(targetPath: string): Promise<number> {
  try {
    const stat = await fs.promises.lstat(targetPath);
    if (!stat.isDirectory()) return stat.size;
    const kb = await measureDirectoryKB(targetPath);
    return kb * 1024;
  } catch {
    return 0;
  }
}

async function removeMatchingFilesInDir(
  baseDir: string,
  matcher: (fileName: string) => boolean,
  allowSudoFallback: boolean
): Promise<{ removedCount: number; removedBytes: number }> {
  let entries: fs.Dirent[];
  try {
    entries = await fs.promises.readdir(baseDir, { withFileTypes: true });
  } catch {
    return { removedCount: 0, removedBytes: 0 };
  }

  const resolvedBase = path.resolve(baseDir);
  const sudoFallbackPaths: string[] = [];
  let removedCount = 0;
  let removedBytes = 0;

  for (const entry of entries) {
    if (!entry.isFile() && !entry.isSymbolicLink()) continue;
    if (!matcher(entry.name)) continue;

    const fullPath = path.resolve(resolvedBase, entry.name);
    if (!fullPath.startsWith(resolvedBase + path.sep)) continue;
    if (isProtectedPath(fullPath)) continue;

    const bytes = await measureEntryBytesSafe(fullPath);
    try {
      await fs.promises.unlink(fullPath);
      removedCount += 1;
      removedBytes += bytes;
    } catch (err: any) {
      if (allowSudoFallback && (err?.code === 'EACCES' || err?.code === 'EPERM')) {
        sudoFallbackPaths.push(fullPath);
      }
    }
  }

  if (allowSudoFallback && sudoFallbackPaths.length > 0) {
    try {
      let pendingBytes = 0;
      for (const filePath of sudoFallbackPaths) {
        pendingBytes += await measureEntryBytesSafe(filePath);
      }
      await execFileAsync('sudo', ['-n', 'rm', '-f', '--', ...sudoFallbackPaths], {
        timeout: 8000,
      });
      removedCount += sudoFallbackPaths.length;
      removedBytes += pendingBytes;
    } catch {
      // Non-sudo or restricted environment — ignore safely
    }
  }

  return { removedCount, removedBytes };
}

async function clearDirectoryContentsSafe(targetDir: string): Promise<{ removedCount: number; removedBytes: number }> {
  const resolvedDir = path.resolve(targetDir);
  if (isProtectedPath(resolvedDir)) {
    return { removedCount: 0, removedBytes: 0 };
  }

  let entries: fs.Dirent[];
  try {
    entries = await fs.promises.readdir(resolvedDir, { withFileTypes: true });
  } catch {
    return { removedCount: 0, removedBytes: 0 };
  }

  let removedCount = 0;
  let removedBytes = 0;

  for (const entry of entries) {
    const fullPath = path.resolve(resolvedDir, entry.name);
    if (!fullPath.startsWith(resolvedDir + path.sep)) continue;
    if (isProtectedPath(fullPath)) continue;

    const bytes = await measureEntryBytesSafe(fullPath);
    try {
      await fs.promises.rm(fullPath, { recursive: true, force: true });
      removedCount += 1;
      removedBytes += bytes;
    } catch {
      // Skip locked or permission-restricted cache entries safely
    }
  }

  return { removedCount, removedBytes };
}

let activeCleanupPromise: Promise<SystemCleanupResult> | null = null;

export async function clearSystemTempAndLogs(options?: {
  triggeredByAutoClear?: boolean;
}): Promise<SystemCleanupResult> {
  if (activeCleanupPromise) {
    return activeCleanupPromise;
  }

  activeCleanupPromise = (async (): Promise<SystemCleanupResult> => {
    const before = await readRawStorageSnapshot(false);
    const home = os.homedir();
    const actions: SystemCleanupActionResult[] = [];
    let measuredRemovedBytes = 0;

    // 1. Clean /tmp/*.zip
    const tmpRes = await removeMatchingFilesInDir('/tmp', (name) => name.endsWith('.zip'), false);
    measuredRemovedBytes += tmpRes.removedBytes;
    actions.push({
      step: '/tmp/*.zip',
      status: tmpRes.removedCount > 0 ? 'ok' : 'skipped',
      detail: `${tmpRes.removedCount} archive(s) removed`,
    });

    // 2. Clean ~/.cache/*
    const userCacheDir = path.join(home, '.cache');
    const cacheRes = await clearDirectoryContentsSafe(userCacheDir);
    measuredRemovedBytes += cacheRes.removedBytes;
    actions.push({
      step: '~/.cache/*',
      status: cacheRes.removedCount > 0 ? 'ok' : 'skipped',
      detail: `${cacheRes.removedCount} entry(s) cleared`,
    });

    // 3. Clean ~/.npm/_cacache
    const npmCaCacheDir = path.resolve(home, '.npm', '_cacache');
    if (!isProtectedPath(npmCaCacheDir)) {
      const npmBytes = await measureEntryBytesSafe(npmCaCacheDir);
      try {
        await fs.promises.rm(npmCaCacheDir, { recursive: true, force: true });
        measuredRemovedBytes += npmBytes;
        actions.push({ step: '~/.npm/_cacache', status: 'ok', detail: 'cleared' });
      } catch {
        actions.push({ step: '~/.npm/_cacache', status: 'skipped' });
      }
    }

    // 4. Clean rotated logs in /var/log/*.1, /var/log/*.gz, and ops-agent rotated logs
    const varLogRotated = await removeMatchingFilesInDir(
      '/var/log',
      (name) => name.endsWith('.1') || name.endsWith('.gz'),
      true
    );
    const opsAgentRotated = await removeMatchingFilesInDir(
      '/var/log/google-cloud-ops-agent/subagents',
      (name) => name.startsWith('logging-module-') && name.endsWith('.log'),
      true
    );
    const totalRotatedCount = varLogRotated.removedCount + opsAgentRotated.removedCount;
    measuredRemovedBytes += varLogRotated.removedBytes + opsAgentRotated.removedBytes;
    actions.push({
      step: 'rotated_var_logs',
      status: totalRotatedCount > 0 ? 'ok' : 'skipped',
      detail: `${totalRotatedCount} rotated log(s) removed`,
    });

    // 5. Vacuum systemd journal to 50M (non-interactive sudo)
    try {
      await execFileAsync('sudo', ['-n', 'journalctl', '--vacuum-size=50M'], { timeout: 10000 });
      actions.push({ step: 'journalctl_vacuum', status: 'ok', detail: 'vacuumed to 50M' });
    } catch {
      actions.push({ step: 'journalctl_vacuum', status: 'skipped' });
    }

    // 6. Truncate /var/log/syslog and ops-agent active logging-module.log safely
    const truncTargets = [
      '/var/log/syslog',
      '/var/log/google-cloud-ops-agent/subagents/logging-module.log',
    ];
    const existingTruncTargets: string[] = [];
    for (const target of truncTargets) {
      try {
        await fs.promises.access(target, fs.constants.F_OK);
        existingTruncTargets.push(target);
      } catch {
        // File absent
      }
    }
    if (existingTruncTargets.length > 0) {
      const sudoTruncTargets: string[] = [];
      let truncatedCount = 0;
      for (const target of existingTruncTargets) {
        const beforeSize = await measureEntryBytesSafe(target);
        try {
          await fs.promises.truncate(target, 0);
          measuredRemovedBytes += beforeSize;
          truncatedCount += 1;
        } catch {
          sudoTruncTargets.push(target);
        }
      }
      if (sudoTruncTargets.length > 0) {
        try {
          let sudoBytes = 0;
          for (const target of sudoTruncTargets) {
            sudoBytes += await measureEntryBytesSafe(target);
          }
          await execFileAsync('sudo', ['-n', 'truncate', '-s', '0', ...sudoTruncTargets], {
            timeout: 6000,
          });
          measuredRemovedBytes += sudoBytes;
          truncatedCount += sudoTruncTargets.length;
        } catch {
          // Non-sudo fallback ignored cleanly
        }
      }
      actions.push({
        step: 'truncate_active_logs',
        status: truncatedCount > 0 ? 'ok' : 'skipped',
        detail: `${truncatedCount} log(s) truncated`,
      });
    } else {
      actions.push({ step: 'truncate_active_logs', status: 'skipped' });
    }

    // 7. Flush PM2 logs if pm2 is present
    try {
      await execFileAsync('pm2', ['flush'], { timeout: 8000 });
      actions.push({ step: 'pm2_flush', status: 'ok', detail: 'flushed' });
    } catch {
      actions.push({ step: 'pm2_flush', status: 'skipped' });
    }

    const afterRaw = await readRawStorageSnapshot(false);
    const dfFreedMB = round1(Math.max(0, before.usedKB - afterRaw.usedKB) / 1024);
    const measuredFreedMB = round1(measuredRemovedBytes / (1024 * 1024));
    const freedMB = dfFreedMB > 0 ? dfFreedMB : measuredFreedMB;

    if (options?.triggeredByAutoClear) {
      const prev = loadWatchdogState();
      const nowIso = new Date().toISOString();
      persistWatchdogState({
        ...prev,
        lastTriggeredAt: nowIso,
        lastTriggeredAtMs: Date.now(),
        lastFreedMB: freedMB,
        lastUsedPctBefore: before.usedPct,
        lastUsedPctAfter: afterRaw.usedPct,
        totalRuns: prev.totalRuns + 1,
      });
    }

    const after: SystemStorageSnapshot = {
      ...afterRaw,
      autoClear: buildAutoClearStatus(Boolean(options?.triggeredByAutoClear)),
    };

    return {
      ok: true,
      freedMB,
      storage: after,
      actions,
    };
  })().finally(() => {
    activeCleanupPromise = null;
  });

  return activeCleanupPromise;
}

async function runAutoClearCycle(initialSnapshot?: SystemStorageSnapshot): Promise<SystemCleanupResult> {
  const beforePct = initialSnapshot?.usedPct ?? AUTO_CLEAR_THRESHOLD_PCT;
  const result = await clearSystemTempAndLogs({ triggeredByAutoClear: true });
  console.log(
    `[SystemStorage] Auto-clear triggered at ${beforePct}% (>= ${AUTO_CLEAR_THRESHOLD_PCT}%): freed ${result.freedMB} MB -> now ${result.storage.usedPct}% (${result.storage.availGB} GB free)`
  );
  return result;
}

export function startSystemStorageWatchdog(dataDir?: string): void {
  if (dataDir) {
    watchdogDataDir = path.resolve(dataDir);
    watchdogState = null;
  }
  loadWatchdogState();

  if (watchdogTimer) {
    clearInterval(watchdogTimer);
  }

  const runCheck = async () => {
    try {
      const state = loadWatchdogState();
      if (!state.enabled) return;
      if (Date.now() - state.lastTriggeredAtMs < AUTO_CLEAR_COOLDOWN_MS) return;
      const snap = await readRawStorageSnapshot(false);
      if (snap.usedPct >= state.thresholdPct && !activeCleanupPromise) {
        await runAutoClearCycle(snap);
      }
    } catch (err: any) {
      console.warn('[SystemStorage] Watchdog check skipped:', err?.message || err);
    }
  };

  setTimeout(() => {
    void runCheck();
  }, 15_000);

  watchdogTimer = setInterval(() => {
    void runCheck();
  }, AUTO_CLEAR_POLL_INTERVAL_MS);
}

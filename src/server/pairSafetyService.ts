import fs from 'fs';
import path from 'path';

/**
 * Development 4 — Per-Pair Auto Mode Safety Controls
 * Independent persisted backend controls per (PAPER|LIVE, symbol).
 * Disabling Auto Mode or triggering emergency stop NEVER closes existing positions
 * or cancels protective orders.
 */

export type PairSafetyTradingMode = 'PAPER' | 'LIVE';
export type PairStrategyRoutingMode = 'AUTO_REGIME' | 'MANUAL';

export interface PairSafetyControl {
  mode: PairSafetyTradingMode;
  symbol: string;
  autoModeEnabled: boolean;
  strategyMode: PairStrategyRoutingMode;
  maxExposureUsd: number;
  cooldownMs: number;
  entryAuthorized: boolean;
  emergencyStopNewEntries: boolean;
  updatedAtMs: number;
}

export interface PairSafetyAuthorizationResult {
  allowed: boolean;
  reasonCode:
    | 'AUTHORIZED'
    | 'AUTO_MODE_DISABLED'
    | 'ENTRY_NOT_AUTHORIZED'
    | 'EMERGENCY_STOP_NEW_ENTRIES'
    | 'MAX_EXPOSURE_EXCEEDED'
    | 'MODE_MISMATCH';
  reason: string;
  preserveExistingPositions: true;
  preserveProtectiveOrders: true;
  control: PairSafetyControl;
}

function normalizeSymbol(raw: string): string {
  const s = String(raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (s.endsWith('USDT')) return `${s.slice(0, -4)}USD`;
  return s || 'BTCUSD';
}

function makeKey(mode: PairSafetyTradingMode, symbol: string): string {
  return `${mode === 'LIVE' ? 'LIVE' : 'PAPER'}::${normalizeSymbol(symbol)}`;
}

export function createDefaultPairSafetyControl(
  mode: PairSafetyTradingMode,
  symbol: string
): PairSafetyControl {
  return {
    mode: mode === 'LIVE' ? 'LIVE' : 'PAPER',
    symbol: normalizeSymbol(symbol),
    autoModeEnabled: mode === 'PAPER' ? false : false,
    strategyMode: 'AUTO_REGIME',
    maxExposureUsd: 5000,
    cooldownMs: 15 * 60 * 1000,
    entryAuthorized: true,
    emergencyStopNewEntries: false,
    updatedAtMs: Date.now(),
  };
}

export class PairSafetyService {
  private readonly filePath: string;
  private controls = new Map<string, PairSafetyControl>();

  constructor(dataDir: string) {
    this.filePath = path.join(dataDir, 'pair_safety_controls.json');
    this.loadFromDisk();
  }

  private loadFromDisk(): void {
    try {
      if (!fs.existsSync(this.filePath)) return;
      const raw = fs.readFileSync(this.filePath, 'utf8');
      if (!raw.trim()) return;
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed?.controls)) {
        for (const c of parsed.controls) {
          if (!c || (c.mode !== 'PAPER' && c.mode !== 'LIVE') || typeof c.symbol !== 'string') continue;
          const norm = normalizeSymbol(c.symbol);
          this.controls.set(makeKey(c.mode, norm), {
            ...createDefaultPairSafetyControl(c.mode, norm),
            ...c,
            mode: c.mode,
            symbol: norm,
          });
        }
      }
    } catch (err) {
      console.error('[PairSafetyService] Failed to load pair safety controls:', err);
    }
  }

  private persistToDisk(): void {
    try {
      const dir = path.dirname(this.filePath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      const tmp = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
      fs.writeFileSync(
        tmp,
        JSON.stringify(
          {
            controls: Array.from(this.controls.values()),
            updatedAtMs: Date.now(),
          },
          null,
          2
        ),
        'utf8'
      );
      fs.renameSync(tmp, this.filePath);
    } catch (err) {
      console.error('[PairSafetyService] Failed to persist pair safety controls:', err);
    }
  }

  public getControl(mode: PairSafetyTradingMode, symbol: string): PairSafetyControl {
    const key = makeKey(mode, symbol);
    const existing = this.controls.get(key);
    if (existing) return { ...existing };
    return createDefaultPairSafetyControl(mode, symbol);
  }

  public listControls(
    mode: PairSafetyTradingMode,
    symbols: ReadonlyArray<string> = ['BTCUSD', 'ETHUSD', 'SOLUSD', 'XRPUSD']
  ): PairSafetyControl[] {
    const m: PairSafetyTradingMode = mode === 'LIVE' ? 'LIVE' : 'PAPER';
    const allSyms = new Set(symbols.map(normalizeSymbol));
    for (const c of this.controls.values()) {
      if (c.mode === m) allSyms.add(c.symbol);
    }
    return Array.from(allSyms)
      .sort()
      .map((sym) => this.getControl(m, sym));
  }

  public updateControl(
    mode: PairSafetyTradingMode,
    symbol: string,
    patch: Partial<
      Pick<
        PairSafetyControl,
        | 'autoModeEnabled'
        | 'strategyMode'
        | 'maxExposureUsd'
        | 'cooldownMs'
        | 'entryAuthorized'
        | 'emergencyStopNewEntries'
      >
    >
  ): PairSafetyControl {
    const m: PairSafetyTradingMode = mode === 'LIVE' ? 'LIVE' : 'PAPER';
    const sym = normalizeSymbol(symbol);
    const current = this.getControl(m, sym);
    const next: PairSafetyControl = {
      ...current,
      mode: m,
      symbol: sym,
      autoModeEnabled:
        typeof patch.autoModeEnabled === 'boolean' ? patch.autoModeEnabled : current.autoModeEnabled,
      strategyMode:
        patch.strategyMode === 'MANUAL' || patch.strategyMode === 'AUTO_REGIME'
          ? patch.strategyMode
          : current.strategyMode,
      maxExposureUsd:
        typeof patch.maxExposureUsd === 'number' && Number.isFinite(patch.maxExposureUsd) && patch.maxExposureUsd >= 0
          ? patch.maxExposureUsd
          : current.maxExposureUsd,
      cooldownMs:
        typeof patch.cooldownMs === 'number' && Number.isFinite(patch.cooldownMs) && patch.cooldownMs >= 0
          ? Math.round(patch.cooldownMs)
          : current.cooldownMs,
      entryAuthorized:
        typeof patch.entryAuthorized === 'boolean' ? patch.entryAuthorized : current.entryAuthorized,
      emergencyStopNewEntries:
        typeof patch.emergencyStopNewEntries === 'boolean'
          ? patch.emergencyStopNewEntries
          : current.emergencyStopNewEntries,
      updatedAtMs: Date.now(),
    };
    this.controls.set(makeKey(m, sym), next);
    this.persistToDisk();
    return { ...next };
  }

  /**
   * Authoritative backend check called immediately before order submission.
   * Never closes existing positions or cancels protective orders when blocking entries.
   */
  public authorizePairEntry(params: {
    mode: PairSafetyTradingMode;
    requestedMode?: PairSafetyTradingMode;
    symbol: string;
    currentExposureUsd?: number;
    proposedNotionalUsd?: number;
    enforceAutoModeFlag?: boolean;
  }): PairSafetyAuthorizationResult {
    const m: PairSafetyTradingMode = params.mode === 'LIVE' ? 'LIVE' : 'PAPER';
    const control = this.getControl(m, params.symbol);

    if (params.requestedMode && params.requestedMode !== m) {
      return {
        allowed: false,
        reasonCode: 'MODE_MISMATCH',
        reason: `Requested mode ${params.requestedMode} does not match authoritative mode ${m} for ${control.symbol}`,
        preserveExistingPositions: true,
        preserveProtectiveOrders: true,
        control,
      };
    }

    if (control.emergencyStopNewEntries) {
      return {
        allowed: false,
        reasonCode: 'EMERGENCY_STOP_NEW_ENTRIES',
        reason: `${m} ${control.symbol} emergency stop active for new entries (existing positions & protective orders preserved)`,
        preserveExistingPositions: true,
        preserveProtectiveOrders: true,
        control,
      };
    }

    if (!control.entryAuthorized) {
      return {
        allowed: false,
        reasonCode: 'ENTRY_NOT_AUTHORIZED',
        reason: `${m} ${control.symbol} entry authorization disabled (existing positions & protective orders preserved)`,
        preserveExistingPositions: true,
        preserveProtectiveOrders: true,
        control,
      };
    }

    if (params.enforceAutoModeFlag !== false && !control.autoModeEnabled) {
      return {
        allowed: false,
        reasonCode: 'AUTO_MODE_DISABLED',
        reason: `${m} ${control.symbol} Auto Mode is OFF — new automated entries blocked (existing positions & protective orders preserved)`,
        preserveExistingPositions: true,
        preserveProtectiveOrders: true,
        control,
      };
    }

    const cur = Math.max(0, Number(params.currentExposureUsd || 0));
    const prop = Math.max(0, Number(params.proposedNotionalUsd || 0));
    if (control.maxExposureUsd > 0 && cur + prop > control.maxExposureUsd) {
      return {
        allowed: false,
        reasonCode: 'MAX_EXPOSURE_EXCEEDED',
        reason: `${m} ${control.symbol} exposure $${(cur + prop).toFixed(2)} exceeds limit $${control.maxExposureUsd.toFixed(2)}`,
        preserveExistingPositions: true,
        preserveProtectiveOrders: true,
        control,
      };
    }

    return {
      allowed: true,
      reasonCode: 'AUTHORIZED',
      reason: `${m} ${control.symbol} entry authorized`,
      preserveExistingPositions: true,
      preserveProtectiveOrders: true,
      control,
    };
  }
}

const pairSafetyByDir = new Map<string, PairSafetyService>();

export function getOrCreatePairSafetyService(dataDir: string): PairSafetyService {
  const key = path.resolve(dataDir);
  let svc = pairSafetyByDir.get(key);
  if (!svc) {
    svc = new PairSafetyService(key);
    pairSafetyByDir.set(key, svc);
  }
  return svc;
}

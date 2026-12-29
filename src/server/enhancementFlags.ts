import fs from 'fs';
import path from 'path';

/**
 * Part 4 — Feature Flags, Shadow Live Validation & Rollback Protection
 * Controls individual enhancements independently and ensures modified LIVE execution
 * can NEVER be auto-activated without explicit authorization.
 */

export interface EnhancementFeatureFlags {
  marketDataHealthMonitor: boolean;
  orderPositionReconciliation: boolean;
  signalConflictResolver: boolean;
  perPairAutoModeSafety: boolean;
  adaptiveAutoRegimeTransition: boolean;
  smartEntryTiming: boolean;
  marketConditionProtection: boolean;
  signalQualityFeedback: boolean;
  triggerHealthDashboard: boolean;
  /** Shadow Live evaluates refined triggers against live data without placing orders */
  shadowLiveEnabled: boolean;
  /** Explicit authorization required before modified Live Mode execution activates */
  liveModifiedExecutionAuthorized: boolean;
  configVersion: string;
  updatedAtMs: number;
  lastRollbackAtMs: number | null;
}

export const DEFAULT_ENHANCEMENT_FLAGS: EnhancementFeatureFlags = {
  marketDataHealthMonitor: true,
  orderPositionReconciliation: true,
  signalConflictResolver: true,
  perPairAutoModeSafety: true,
  adaptiveAutoRegimeTransition: true,
  smartEntryTiming: true,
  marketConditionProtection: true,
  signalQualityFeedback: true,
  triggerHealthDashboard: true,
  shadowLiveEnabled: true,
  liveModifiedExecutionAuthorized: false, // NEVER auto-activate modified LIVE execution
  configVersion: 'v1.0-validated-paper',
  updatedAtMs: Date.now(),
  lastRollbackAtMs: null,
};

export interface RollbackResult {
  ok: boolean;
  flags: EnhancementFeatureFlags;
  preserveActivePositions: true;
  preserveOrderAndTradeRecords: true;
  preserveProtectiveManagement: true;
  summary: string;
}

export class EnhancementFlagsService {
  private readonly filePath: string;
  private current: EnhancementFeatureFlags;
  private previousValidated: EnhancementFeatureFlags;

  constructor(dataDir: string) {
    this.filePath = path.join(dataDir, 'enhancement_feature_flags.json');
    this.current = { ...DEFAULT_ENHANCEMENT_FLAGS, updatedAtMs: Date.now() };
    this.previousValidated = { ...this.current };
    this.loadFromDisk();
  }

  private loadFromDisk(): void {
    try {
      if (!fs.existsSync(this.filePath)) return;
      const raw = fs.readFileSync(this.filePath, 'utf8');
      if (!raw.trim()) return;
      const parsed = JSON.parse(raw);
      if (parsed?.current && typeof parsed.current === 'object') {
        this.current = {
          ...DEFAULT_ENHANCEMENT_FLAGS,
          ...parsed.current,
          // Always ensure boolean safety
          liveModifiedExecutionAuthorized: parsed.current.liveModifiedExecutionAuthorized === true,
          shadowLiveEnabled: parsed.current.shadowLiveEnabled !== false,
        };
      }
      if (parsed?.previousValidated && typeof parsed.previousValidated === 'object') {
        this.previousValidated = {
          ...DEFAULT_ENHANCEMENT_FLAGS,
          ...parsed.previousValidated,
          liveModifiedExecutionAuthorized: false,
        };
      }
    } catch (err) {
      console.error('[EnhancementFlagsService] Failed to load flags:', err);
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
            current: this.current,
            previousValidated: this.previousValidated,
            updatedAtMs: Date.now(),
          },
          null,
          2
        ),
        'utf8'
      );
      fs.renameSync(tmp, this.filePath);
    } catch (err) {
      console.error('[EnhancementFlagsService] Failed to persist flags:', err);
    }
  }

  public getFlags(): EnhancementFeatureFlags {
    return { ...this.current };
  }

  public isModifiedLiveExecutionPermitted(): boolean {
    return this.current.liveModifiedExecutionAuthorized === true;
  }

  public updateFlags(
    patch: Partial<
      Omit<EnhancementFeatureFlags, 'configVersion' | 'updatedAtMs' | 'lastRollbackAtMs'>
    >,
    options?: { explicitLiveAuthorization?: boolean }
  ): { ok: boolean; flags: EnhancementFeatureFlags; error?: string } {
    if (patch.liveModifiedExecutionAuthorized === true && options?.explicitLiveAuthorization !== true) {
      return {
        ok: false,
        flags: this.getFlags(),
        error: 'Explicit Live Mode authorization is required before activating modified Live execution',
      };
    }

    // Save current stable config before applying a live-affecting change
    this.previousValidated = {
      ...this.current,
      liveModifiedExecutionAuthorized: false,
    };

    const boolKeys: Array<
      keyof Omit<EnhancementFeatureFlags, 'configVersion' | 'updatedAtMs' | 'lastRollbackAtMs'>
    > = [
      'marketDataHealthMonitor',
      'orderPositionReconciliation',
      'signalConflictResolver',
      'perPairAutoModeSafety',
      'adaptiveAutoRegimeTransition',
      'smartEntryTiming',
      'marketConditionProtection',
      'signalQualityFeedback',
      'triggerHealthDashboard',
      'shadowLiveEnabled',
      'liveModifiedExecutionAuthorized',
    ];

    const next: EnhancementFeatureFlags = { ...this.current };
    for (const k of boolKeys) {
      if (typeof patch[k] === 'boolean') {
        next[k] = patch[k] as boolean;
      }
    }
    next.updatedAtMs = Date.now();
    this.current = next;
    this.persistToDisk();
    return { ok: true, flags: this.getFlags() };
  }

  /**
   * Instant safe rollback: disables modified LIVE execution and restores the
   * last validated configuration without touching open positions, protective orders,
   * or historical order/trade records.
   */
  public rollbackToSafeDefaults(reason: string = 'Manual rollback triggered'): RollbackResult {
    const now = Date.now();
    this.current = {
      ...this.previousValidated,
      shadowLiveEnabled: true,
      liveModifiedExecutionAuthorized: false,
      configVersion: `${DEFAULT_ENHANCEMENT_FLAGS.configVersion}-rollback`,
      updatedAtMs: now,
      lastRollbackAtMs: now,
    };
    this.persistToDisk();
    return {
      ok: true,
      flags: this.getFlags(),
      preserveActivePositions: true,
      preserveOrderAndTradeRecords: true,
      preserveProtectiveManagement: true,
      summary: `Rollback completed (${reason}). Modified LIVE execution disabled; active positions, protective orders, and records preserved.`,
    };
  }
}

const flagsByDir = new Map<string, EnhancementFlagsService>();

export function getOrCreateEnhancementFlagsService(dataDir: string): EnhancementFlagsService {
  const key = path.resolve(dataDir);
  let svc = flagsByDir.get(key);
  if (!svc) {
    svc = new EnhancementFlagsService(key);
    flagsByDir.set(key, svc);
  }
  return svc;
}

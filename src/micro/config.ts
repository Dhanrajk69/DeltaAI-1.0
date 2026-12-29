import type { TradingMode } from '../types';
import { readModeJson, writeModeJson, getPartitionedStorageKey } from '../utils/modeStorage';
import {
  MICRO_UPGRADE_CONFIG_VERSION,
  type MicroSqsConfig,
  type MicroUpgradeFlags,
} from './types';

export const DEFAULT_MICRO_UPGRADE_FLAGS: Readonly<MicroUpgradeFlags> = Object.freeze({
  microUpgradeEnabled: false,
  microShadowMode: true,
  microMTFEnabled: false,
  microPriceActionEnabled: false,
  microSQSEnabled: false,
  microAnalyticsEnabled: false,
  microOptimizationAdvisorEnabled: false,
});

export const DEFAULT_MICRO_SQS_CONFIG: Readonly<MicroSqsConfig> = Object.freeze({
  version: MICRO_UPGRADE_CONFIG_VERSION,
  weights: {
    tf4h: { ema: 10, structure: 10, adxDi: 5 },
    tf1h: { bosChoch: 10, swing: 10, liquidity: 5 },
    tf15m: { cprLocation: 5, setupQuality: 5, ema: 5, fvgSr: 5 },
    tf5m: { ema: 5, candleClose: 5, breakoutRetest: 5, entryVsInvalidation: 5 },
    volumeLiquidity: { relativeVolume: 5, spreadLiquidity: 5 },
  },
  thresholds: {
    highQualityMin: 85,
    qualifiedMin: 70,
    waitMin: 50,
  },
});

export function getMicroFlagsStorageKey(mode: TradingMode): string {
  return getPartitionedStorageKey('microScalperV2Flags', mode);
}

export function getMicroCoordinatorStorageKey(mode: TradingMode): string {
  return getPartitionedStorageKey('microScalperV2Coordinator', mode);
}

export function normalizeMicroUpgradeFlags(raw: unknown): MicroUpgradeFlags {
  const src = raw && typeof raw === 'object' ? (raw as Partial<MicroUpgradeFlags>) : {};
  return {
    microUpgradeEnabled: Boolean(src.microUpgradeEnabled ?? false),
    // Default shadow mode to true whenever undefined to guarantee non-submission unless explicitly approved
    microShadowMode: src.microShadowMode === undefined ? true : Boolean(src.microShadowMode),
    microMTFEnabled: Boolean(src.microMTFEnabled ?? false),
    microPriceActionEnabled: Boolean(src.microPriceActionEnabled ?? false),
    microSQSEnabled: Boolean(src.microSQSEnabled ?? false),
    microAnalyticsEnabled: Boolean(src.microAnalyticsEnabled ?? false),
    microOptimizationAdvisorEnabled: Boolean(src.microOptimizationAdvisorEnabled ?? false),
  };
}

export function readMicroUpgradeFlags(mode: TradingMode): MicroUpgradeFlags {
  const stored = readModeJson<Partial<MicroUpgradeFlags> | null>(
    getMicroFlagsStorageKey(mode),
    null
  );
  return normalizeMicroUpgradeFlags(stored);
}

export function writeMicroUpgradeFlags(
  mode: TradingMode,
  next: Partial<MicroUpgradeFlags>
): MicroUpgradeFlags {
  const current = readMicroUpgradeFlags(mode);
  const merged = normalizeMicroUpgradeFlags({ ...current, ...next });
  // Safety lock: Live non-shadow mode cannot be persisted purely from UI/analytics helpers
  if (mode === 'LIVE' && merged.microUpgradeEnabled && !merged.microShadowMode) {
    merged.microShadowMode = true;
  }
  writeModeJson(getMicroFlagsStorageKey(mode), merged);
  return merged;
}

export function buildMicroSqsConfig(
  override?: Partial<{
    version: string;
    weights: Partial<MicroSqsConfig['weights']>;
    thresholds: Partial<MicroSqsConfig['thresholds']>;
  }>
): MicroSqsConfig {
  const w = override?.weights || {};
  const t = override?.thresholds || {};
  return {
    version: override?.version || DEFAULT_MICRO_SQS_CONFIG.version,
    weights: {
      tf4h: { ...DEFAULT_MICRO_SQS_CONFIG.weights.tf4h, ...(w.tf4h || {}) },
      tf1h: { ...DEFAULT_MICRO_SQS_CONFIG.weights.tf1h, ...(w.tf1h || {}) },
      tf15m: { ...DEFAULT_MICRO_SQS_CONFIG.weights.tf15m, ...(w.tf15m || {}) },
      tf5m: { ...DEFAULT_MICRO_SQS_CONFIG.weights.tf5m, ...(w.tf5m || {}) },
      volumeLiquidity: {
        ...DEFAULT_MICRO_SQS_CONFIG.weights.volumeLiquidity,
        ...(w.volumeLiquidity || {}),
      },
    },
    thresholds: {
      highQualityMin: Number.isFinite(Number(t.highQualityMin))
        ? Number(t.highQualityMin)
        : DEFAULT_MICRO_SQS_CONFIG.thresholds.highQualityMin,
      qualifiedMin: Number.isFinite(Number(t.qualifiedMin))
        ? Number(t.qualifiedMin)
        : DEFAULT_MICRO_SQS_CONFIG.thresholds.qualifiedMin,
      waitMin: Number.isFinite(Number(t.waitMin))
        ? Number(t.waitMin)
        : DEFAULT_MICRO_SQS_CONFIG.thresholds.waitMin,
    },
  };
}

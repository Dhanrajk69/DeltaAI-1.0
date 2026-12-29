import {
  DEFAULT_ESTIMATED_SLIPPAGE_PCT,
  resolveEffectiveTickSize,
  roundPriceUpToTick,
  roundPriceDownToTick,
  roundPriceToTickSize,
} from './profitLadderMath';
import {
  DELTA_GST_RATE,
  DELTA_MAKER_FEE_RATE,
  DELTA_TAKER_FEE_RATE,
  getPairSpec,
} from './pairSpecs';

export type LadderStrategyId = 'MICRO_15' | 'SNAPBACK_25' | 'SWING_50';

export type LadderRunnerMode = 'LOCK_STEP03_AND_RUN' | 'CLOSE_100_AT_STEP03';

export interface LadderStepPercentages {
  step00Pct: number;
  step01Pct: number;
  step02Pct: number;
  step03Pct: number;
}

export interface LadderStrategyProfile {
  id: LadderStrategyId;
  label: string;
  targetUsd: number;
  steps: LadderStepPercentages;
}

export interface LadderSyncPolicy {
  paperInstantConfirm: boolean;
  liveCatchUpEnabled: boolean;
  liveMaxRetries: number;
  retryBackoffMs: number;
}

export interface LadderManagementConfig {
  profiles: Record<LadderStrategyId, LadderStrategyProfile>;
  runnerMode: LadderRunnerMode;
  syncPolicy: LadderSyncPolicy;
  trailingStopOffsetPct: number;
  updatedAt: number;
}

export const LADDER_CONFIG_STORAGE_KEY = 'deltaai_ladder_management_config_v1';

export function clampTrailingStopOffsetPctConfig(raw: unknown): number {
  if (raw === null || raw === undefined || raw === '') return 0;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return +Math.max(0.1, Math.min(5.0, n)).toFixed(2);
}

export const DEFAULT_LADDER_MANAGEMENT_CONFIG: LadderManagementConfig = {
  profiles: {
    MICRO_15: {
      id: 'MICRO_15',
      label: '$15 Micro',
      targetUsd: 15,
      steps: { step00Pct: 25, step01Pct: 50, step02Pct: 75, step03Pct: 100 },
    },
    SNAPBACK_25: {
      id: 'SNAPBACK_25',
      label: '$25 PA SNIPER',
      targetUsd: 25,
      steps: { step00Pct: 25, step01Pct: 50, step02Pct: 75, step03Pct: 100 },
    },
    SWING_50: {
      id: 'SWING_50',
      label: '$50 Swing',
      targetUsd: 50,
      steps: { step00Pct: 25, step01Pct: 50, step02Pct: 75, step03Pct: 100 },
    },
  },
  runnerMode: 'LOCK_STEP03_AND_RUN',
  syncPolicy: {
    paperInstantConfirm: true,
    liveCatchUpEnabled: true,
    liveMaxRetries: 2,
    retryBackoffMs: 1200,
  },
  trailingStopOffsetPct: 0,
  updatedAt: 0,
};

export function validateStepPercentages(steps: LadderStepPercentages): string | null {
  const vals = [steps.step00Pct, steps.step01Pct, steps.step02Pct, steps.step03Pct];
  if (vals.some((v) => !Number.isFinite(v) || v <= 0 || v > 100)) {
    return 'All milestone percentages must be between 1% and 100%.';
  }
  if (!(steps.step00Pct < steps.step01Pct && steps.step01Pct < steps.step02Pct && steps.step02Pct <= steps.step03Pct)) {
    return 'Milestones must strictly increase (STEP 01 < STEP 02 < STEP 03 <= STEP 04).';
  }
  return null;
}

export function normalizeLadderConfig(raw: any): LadderManagementConfig {
  const base = DEFAULT_LADDER_MANAGEMENT_CONFIG;
  if (!raw || typeof raw !== 'object') return structuredClone(base);

  const profiles: Record<LadderStrategyId, LadderStrategyProfile> = {
    MICRO_15: structuredClone(base.profiles.MICRO_15),
    SNAPBACK_25: structuredClone(base.profiles.SNAPBACK_25),
    SWING_50: structuredClone(base.profiles.SWING_50),
  };

  for (const id of ['MICRO_15', 'SNAPBACK_25', 'SWING_50'] as LadderStrategyId[]) {
    const src = raw.profiles?.[id];
    if (!src || typeof src !== 'object') continue;
    const candidateSteps: LadderStepPercentages = {
      step00Pct: Number(src.steps?.step00Pct ?? base.profiles[id].steps.step00Pct),
      step01Pct: Number(src.steps?.step01Pct ?? base.profiles[id].steps.step01Pct),
      step02Pct: Number(src.steps?.step02Pct ?? base.profiles[id].steps.step02Pct),
      step03Pct: Number(src.steps?.step03Pct ?? base.profiles[id].steps.step03Pct),
    };
    const targetUsd = Number(src.targetUsd);
    if (Number.isFinite(targetUsd) && targetUsd > 0) {
      profiles[id].targetUsd = +targetUsd.toFixed(2);
    }
    if (!validateStepPercentages(candidateSteps)) {
      profiles[id].steps = candidateSteps;
    }
  }

  const runnerMode: LadderRunnerMode =
    raw.runnerMode === 'CLOSE_100_AT_STEP03' ? 'CLOSE_100_AT_STEP03' : 'LOCK_STEP03_AND_RUN';

  const rawMaxRetries = Math.round(Number(raw.syncPolicy?.liveMaxRetries ?? 2));
  const rawBackoff = Math.round(Number(raw.syncPolicy?.retryBackoffMs ?? 1200));
  const syncPolicy: LadderSyncPolicy = {
    paperInstantConfirm: true, // Always instant confirm in simulated Paper mode to prevent deadlock
    liveCatchUpEnabled:
      typeof raw.syncPolicy?.liveCatchUpEnabled === 'boolean'
        ? raw.syncPolicy.liveCatchUpEnabled
        : true,
    liveMaxRetries: Number.isFinite(rawMaxRetries)
      ? Math.max(1, Math.min(5, rawMaxRetries))
      : 2,
    retryBackoffMs: Number.isFinite(rawBackoff)
      ? Math.max(400, Math.min(5000, rawBackoff))
      : 1200,
  };

  return {
    profiles,
    runnerMode,
    syncPolicy,
    trailingStopOffsetPct: clampTrailingStopOffsetPctConfig(raw.trailingStopOffsetPct),
    updatedAt: Number(raw.updatedAt) || 0,
  };
}

export function loadLadderManagementConfig(): LadderManagementConfig {
  if (typeof window === 'undefined' || !window.localStorage) {
    return structuredClone(DEFAULT_LADDER_MANAGEMENT_CONFIG);
  }
  try {
    const raw = window.localStorage.getItem(LADDER_CONFIG_STORAGE_KEY);
    if (!raw) return structuredClone(DEFAULT_LADDER_MANAGEMENT_CONFIG);
    return normalizeLadderConfig(JSON.parse(raw));
  } catch {
    return structuredClone(DEFAULT_LADDER_MANAGEMENT_CONFIG);
  }
}

export function saveLadderManagementConfig(config: LadderManagementConfig): LadderManagementConfig {
  const normalized: LadderManagementConfig = {
    ...normalizeLadderConfig(config),
    updatedAt: Date.now(),
  };
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      window.localStorage.setItem(LADDER_CONFIG_STORAGE_KEY, JSON.stringify(normalized));
      window.dispatchEvent(
        new CustomEvent('delta:ladder-config-updated', { detail: normalized })
      );
    } catch {
      // Ignore storage quota issues safely
    }
  }
  return normalized;
}

export interface SimulatedLadderStepRow {
  stepKey: 'STEP 01' | 'STEP 02' | 'STEP 03' | 'STEP 04';
  milestoneLabel: string;
  pct: number;
  netTargetUsd: number;
  estimatedFeesUsd: number;
  estimatedSlippageUsd: number;
  grossRequiredUsd: number;
  triggerPrice: number;
  deltaFromEntry: number;
  movePct: number;
}

export interface LadderSimulationInput {
  symbol: string;
  side: 'LONG' | 'SHORT';
  entryPrice: number;
  contracts: number;
  targetUsd: number;
  steps: LadderStepPercentages;
  makerFeeRate?: number;
  takerFeeRate?: number;
  gstRate?: number;
  slippagePct?: number;
}

export interface LadderSimulationResult {
  symbol: string;
  side: 'LONG' | 'SHORT';
  entryPrice: number;
  contracts: number;
  contractSize: number;
  coinQty: number;
  tickSize: number;
  roundTripFeePlusGstUsd: number;
  slippageBufferUsd: number;
  rows: SimulatedLadderStepRow[];
}

/**
 * Simulates exact fee-adjusted trigger prices for STEP 01 -> STEP 04 using
 * tick-rounding & slippage constants from `profitLadderMath.ts` and pair specs.
 *
 * For a LONG:
 *   triggerPrice = (entryPrice * qty + netTarget + entryFee*(1+gst)) / (qty * (1 - exitRate*(1+gst) - slippage))
 * For a SHORT:
 *   triggerPrice = (entryPrice * qty - netTarget - entryFee*(1+gst)) / (qty * (1 + exitRate*(1+gst) + slippage))
 */
export function simulateLadderStepPrices(input: LadderSimulationInput): LadderSimulationResult {
  const spec = getPairSpec(input.symbol);
  const tickSize = resolveEffectiveTickSize(input.symbol, spec.tickSize, input.entryPrice);
  const safeEntry =
    Number.isFinite(input.entryPrice) && input.entryPrice > 0
      ? roundPriceToTickSize(input.entryPrice, tickSize)
      : 90000;
  const safeContracts = Math.max(1, Math.round(Number(input.contracts) || 1));
  const contractSize = spec.contractSize > 0 ? spec.contractSize : 0.001;
  const coinQty = +(safeContracts * contractSize).toFixed(8);
  const safeTargetUsd = Math.max(1, Number(input.targetUsd) || 15);

  const makerRate = input.makerFeeRate ?? DELTA_MAKER_FEE_RATE;
  const takerRate = input.takerFeeRate ?? DELTA_TAKER_FEE_RATE;
  const gstRate = input.gstRate ?? DELTA_GST_RATE;
  const slippagePct = input.slippagePct ?? DEFAULT_ESTIMATED_SLIPPAGE_PCT;

  const entryFeeRate = makerRate * (1 + gstRate);
  const exitFeeRate = takerRate * (1 + gstRate);
  const notionalEntry = safeEntry * coinQty;
  const entryFeeUsd = notionalEntry * entryFeeRate;
  const estExitFeeBase = notionalEntry * exitFeeRate;
  const estSlippageBase = notionalEntry * slippagePct;

  const stepDefs: Array<{
    stepKey: 'STEP 01' | 'STEP 02' | 'STEP 03' | 'STEP 04';
    milestoneLabel: string;
    pct: number;
  }> = [
    { stepKey: 'STEP 01', milestoneLabel: 'Fee-Buffered BE / Arm', pct: input.steps.step00Pct },
    { stepKey: 'STEP 02', milestoneLabel: 'First Profit Lock', pct: input.steps.step01Pct },
    { stepKey: 'STEP 03', milestoneLabel: 'Mid Profit Ratchet', pct: input.steps.step02Pct },
    { stepKey: 'STEP 04', milestoneLabel: 'Full Net Target Floor', pct: input.steps.step03Pct },
  ];

  const rows: SimulatedLadderStepRow[] = stepDefs.map((def) => {
    const netTargetUsd = +(safeTargetUsd * (def.pct / 100)).toFixed(2);
    let rawTrigger = safeEntry;

    if (input.side === 'LONG') {
      const denom = coinQty * (1 - exitFeeRate - slippagePct);
      rawTrigger = denom > 0 ? (notionalEntry + netTargetUsd + entryFeeUsd) / denom : safeEntry;
    } else {
      const denom = coinQty * (1 + exitFeeRate + slippagePct);
      rawTrigger = denom > 0 ? (notionalEntry - netTargetUsd - entryFeeUsd) / denom : safeEntry;
    }

    const clampedRaw = Math.max(tickSize, rawTrigger);
    const triggerPrice =
      input.side === 'LONG'
        ? roundPriceUpToTick(clampedRaw, tickSize)
        : roundPriceDownToTick(clampedRaw, tickSize);

    const exitNotional = triggerPrice * coinQty;
    const exitFeeUsd = exitNotional * exitFeeRate;
    const slippageUsd = exitNotional * slippagePct;
    const estimatedFeesUsd = +(entryFeeUsd + exitFeeUsd).toFixed(4);
    const estimatedSlippageUsd = +slippageUsd.toFixed(4);
    const grossRequiredUsd = +(netTargetUsd + estimatedFeesUsd + estimatedSlippageUsd).toFixed(2);
    const deltaFromEntry = +(triggerPrice - safeEntry).toFixed(4);
    const movePct = safeEntry > 0 ? +((Math.abs(triggerPrice - safeEntry) / safeEntry) * 100).toFixed(3) : 0;

    return {
      stepKey: def.stepKey,
      milestoneLabel: def.milestoneLabel,
      pct: def.pct,
      netTargetUsd,
      estimatedFeesUsd,
      estimatedSlippageUsd,
      grossRequiredUsd,
      triggerPrice,
      deltaFromEntry,
      movePct,
    };
  });

  return {
    symbol: input.symbol,
    side: input.side,
    entryPrice: safeEntry,
    contracts: safeContracts,
    contractSize,
    coinQty,
    tickSize,
    roundTripFeePlusGstUsd: +(entryFeeUsd + estExitFeeBase).toFixed(4),
    slippageBufferUsd: +estSlippageBase.toFixed(4),
    rows,
  };
}

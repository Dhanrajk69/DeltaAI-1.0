import fs from 'fs';
import path from 'path';
import type { StrategyContextId } from '../utils/strategyContext';
import {
  StrategyTriggerValidator,
  type TriggerTradingMode,
  type TriggerValidatorPersistedSnapshot,
  type TriggerValidationRequest,
  type TriggerValidationDecision,
  type ExecutionOutcomeInput,
} from '../utils/strategyTriggerValidator';

export interface StrategyPerformanceRow {
  strategyId: StrategyContextId;
  mode: TriggerTradingMode;
  totalSignals: number;
  confirmedSignals: number;
  rejectedSignals: number;
  executedTrades: number;
  duplicateAttemptsBlocked: number;
  avgSignalToOrderLatencyMs: number | null;
  orderRejectionRatePct: number;
  avgSlippagePct: number;
  totalFeesUsd: number;
  netPnlUsd: number;
  profitFactor: number | null;
  maxDrawdownUsd: number;
  expectancyUsd: number;
}

export interface SignalFeedbackRecord {
  id: string;
  mode: TriggerTradingMode; // Immutable PAPER | LIVE identifier
  symbol: string;
  strategyId: StrategyContextId;
  marketRegime: string;
  signalId: string;
  signalConfidence: number;
  confirmationResult: 'CONFIRMED' | 'PENDING' | 'INVALIDATED' | 'EXPIRED';
  entryTiming: 'CLOSE_CONFIRMED' | 'INTRABAR_ALLOWED' | 'DELAYED';
  executionResult: 'EXECUTED' | 'REJECTED' | 'SKIPPED' | 'UNCERTAIN';
  latencyMs: number | null;
  slippagePct: number | null;
  netPnlUsd: number | null;
  timestampMs: number;
}

export interface SignalQualityRegimeSummary {
  strategyId: StrategyContextId;
  mode: TriggerTradingMode;
  marketRegime: string;
  sampleCount: number;
  confirmedCount: number;
  executedCount: number;
  rejectedCount: number;
  avgConfidence: number;
  avgLatencyMs: number | null;
  avgSlippagePct: number;
  netPnlUsd: number;
  expectancyUsd: number;
  recommendationNote: string;
  autoMutatesTradingIntelligence: false;
  reversible: true;
}

const ALL_FOUR_STRATEGIES: StrategyContextId[] = [
  'SMC_FVG_SWEEP',
  'UNIFIED_MTF_PULLBACK',
  'PA_SNIPER_25',
  'EMA_9_21_MOMENTUM_5M',
];

function normalizeStrategyFromTrade(raw: unknown): StrategyContextId {
  const s = String(raw || '').toUpperCase();
  if (s.includes('SMC') || s.includes('FVG')) return 'SMC_FVG_SWEEP';
  if (s.includes('PA_SNIPER') || s.includes('PA SNIPER') || s.includes('CAMARILLA') || s.includes('SNAP') || s.includes('25')) {
    return 'PA_SNIPER_25';
  }
  if (s.includes('EMA_9_21') || s.includes('MICRO') || s.includes('15')) return 'EMA_9_21_MOMENTUM_5M';
  return 'UNIFIED_MTF_PULLBACK';
}

export class TriggerSafetyService {
  private readonly filePath: string;
  private readonly feedbackPath: string;
  public readonly validator: StrategyTriggerValidator;
  private feedbackRecords: SignalFeedbackRecord[] = [];

  constructor(dataDir: string) {
    this.filePath = path.join(dataDir, 'strategy_trigger_state.json');
    this.feedbackPath = path.join(dataDir, 'signal_quality_feedback.json');
    this.validator = new StrategyTriggerValidator();
    this.loadFromDisk();
    this.loadFeedbackFromDisk();
  }

  private loadFromDisk(): void {
    try {
      if (!fs.existsSync(this.filePath)) return;
      const raw = fs.readFileSync(this.filePath, 'utf8');
      if (!raw.trim()) return;
      const parsed = JSON.parse(raw) as Partial<TriggerValidatorPersistedSnapshot>;
      const promoted = this.validator.hydrateFromSnapshot(parsed);
      if (promoted > 0) {
        console.warn(`[TriggerSafetyService] Restart recovery promoted ${promoted} mid-flight trigger(s) to RECONCILIATION_REQUIRED`);
        this.persistToDisk();
      }
    } catch (err) {
      console.error('[TriggerSafetyService] Failed to load trigger state:', err);
    }
  }

  public persistToDisk(): void {
    try {
      const dir = path.dirname(this.filePath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      const tmp = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.validator.toSnapshot(), null, 2), 'utf8');
      fs.renameSync(tmp, this.filePath);
    } catch (err) {
      console.error('[TriggerSafetyService] Failed to persist trigger state:', err);
    }
  }

  public validateAndPersist(req: TriggerValidationRequest): TriggerValidationDecision {
    const decision = this.validator.validate(req);
    this.persistToDisk();
    return decision;
  }

  public recordOutcomeAndPersist(input: ExecutionOutcomeInput) {
    const rec = this.validator.recordExecutionOutcome(input);
    this.persistToDisk();
    return rec;
  }

  public reconcileAndPersist(params: Parameters<StrategyTriggerValidator['reconcileUncertainTrigger']>[0]) {
    const res = this.validator.reconcileUncertainTrigger(params);
    if (res.ok) this.persistToDisk();
    return res;
  }

  /**
   * Computes strictly mode-isolated performance metrics for all 4 strategies.
   * Never mixes PAPER and LIVE trades or diagnostics.
   */
  public computeStrategyMetrics(
    mode: TriggerTradingMode,
    closedTrades: ReadonlyArray<any> = []
  ): StrategyPerformanceRow[] {
    const m: TriggerTradingMode = mode === 'LIVE' ? 'LIVE' : 'PAPER';
    const modeDiags = this.validator.getDiagnostics(m, 250);
    const modeTrades = (Array.isArray(closedTrades) ? closedTrades : []).filter((t) => {
      const tm = String(t?.mode || t?.tradingMode || '').toUpperCase();
      return tm === m;
    });

    return ALL_FOUR_STRATEGIES.map((strategyId) => {
      const diags = modeDiags.filter(
        (d) =>
          d.strategyId === strategyId ||
          (strategyId === 'PA_SNIPER_25' && d.strategyId === 'CAMARILLA_SNAPBACK_25')
      );
      const totalSignals = diags.filter((d) => d.decision !== 'EXECUTION_OUTCOME' && d.decision !== 'RECONCILED').length;
      const confirmedSignals = diags.filter((d) => d.decision === 'APPROVED').length;
      const rejectedSignals = diags.filter(
        (d) => d.decision === 'REJECTED' || d.decision === 'EXPIRED' || d.decision === 'CANCELLED'
      ).length;
      const duplicateAttemptsBlocked = diags.filter((d) => d.reasonCode === 'REJECTED_DUPLICATE_SIGNAL').length;

      const trades = modeTrades.filter(
        (t) => normalizeStrategyFromTrade(t?.strategyId || t?.strategy || t?.strategyMode) === strategyId
      );
      const executedTrades = trades.length;

      let grossProfit = 0;
      let grossLoss = 0;
      let totalFeesUsd = 0;
      let netPnlUsd = 0;
      let peakEquity = 0;
      let runningEquity = 0;
      let maxDrawdownUsd = 0;
      let slippageSum = 0;
      let slippageCount = 0;
      let latencySum = 0;
      let latencyCount = 0;

      for (const tr of trades) {
        const pnl = Number(tr?.realisedPnl ?? tr?.realizedPnl ?? tr?.pnlUsd ?? 0);
        const fees = Number(tr?.feesUsd ?? tr?.feeUsd ?? tr?.fees ?? 0);
        if (Number.isFinite(fees) && fees > 0) totalFeesUsd += fees;
        if (Number.isFinite(pnl)) {
          netPnlUsd += pnl;
          if (pnl > 0) grossProfit += pnl;
          else if (pnl < 0) grossLoss += Math.abs(pnl);
          runningEquity += pnl;
          if (runningEquity > peakEquity) peakEquity = runningEquity;
          const dd = peakEquity - runningEquity;
          if (dd > maxDrawdownUsd) maxDrawdownUsd = dd;
        }
        const slip = Number(tr?.slippagePct);
        if (Number.isFinite(slip) && slip >= 0) {
          slippageSum += slip;
          slippageCount += 1;
        }
        const lat = Number(tr?.signalToOrderLatencyMs);
        if (Number.isFinite(lat) && lat >= 0) {
          latencySum += lat;
          latencyCount += 1;
        }
      }

      const profitFactor =
        grossLoss > 0 ? +(grossProfit / grossLoss).toFixed(2) : grossProfit > 0 ? 99.9 : null;
      const expectancyUsd = executedTrades > 0 ? +(netPnlUsd / executedTrades).toFixed(2) : 0;
      const orderRejectionRatePct =
        totalSignals > 0 ? +((rejectedSignals / totalSignals) * 100).toFixed(1) : 0;

      return {
        strategyId,
        mode: m,
        totalSignals,
        confirmedSignals,
        rejectedSignals,
        executedTrades,
        duplicateAttemptsBlocked,
        avgSignalToOrderLatencyMs: latencyCount > 0 ? Math.round(latencySum / latencyCount) : null,
        orderRejectionRatePct,
        avgSlippagePct: slippageCount > 0 ? +(slippageSum / slippageCount).toFixed(4) : 0,
        totalFeesUsd: +totalFeesUsd.toFixed(2),
        netPnlUsd: +netPnlUsd.toFixed(2),
        profitFactor,
        maxDrawdownUsd: +maxDrawdownUsd.toFixed(2),
        expectancyUsd,
      };
    });
  }

  private loadFeedbackFromDisk(): void {
    try {
      if (!fs.existsSync(this.feedbackPath)) return;
      const raw = fs.readFileSync(this.feedbackPath, 'utf8');
      if (!raw.trim()) return;
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed?.records)) {
        this.feedbackRecords = parsed.records.filter(
          (r: any) => r && (r.mode === 'PAPER' || r.mode === 'LIVE') && typeof r.symbol === 'string'
        );
      }
    } catch (err) {
      console.error('[TriggerSafetyService] Failed to load signal quality feedback:', err);
    }
  }

  private persistFeedbackToDisk(): void {
    try {
      const dir = path.dirname(this.feedbackPath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      const tmp = `${this.feedbackPath}.${process.pid}.${Date.now()}.tmp`;
      fs.writeFileSync(
        tmp,
        JSON.stringify({ records: this.feedbackRecords.slice(-500), updatedAtMs: Date.now() }, null, 2),
        'utf8'
      );
      fs.renameSync(tmp, this.feedbackPath);
    } catch (err) {
      console.error('[TriggerSafetyService] Failed to persist signal quality feedback:', err);
    }
  }

  /**
   * Development 8: Records signal-to-outcome feedback strictly partitioned by mode.
   * Read-only telemetry: never auto-mutates Trading Intelligence weights or sizing.
   */
  public recordSignalFeedback(input: Omit<SignalFeedbackRecord, 'id' | 'timestampMs'> & { timestampMs?: number }): SignalFeedbackRecord {
    const mode: TriggerTradingMode = input.mode === 'LIVE' ? 'LIVE' : 'PAPER';
    const ts = input.timestampMs ?? Date.now();
    const rec: SignalFeedbackRecord = {
      ...input,
      id: `sq-${mode.toLowerCase()}-${ts}-${Math.random().toString(36).slice(2, 7)}`,
      mode,
      symbol: String(input.symbol || 'BTCUSD').toUpperCase(),
      timestampMs: ts,
    };
    this.feedbackRecords.push(rec);
    // Bound separately per mode so high PAPER volume never evicts LIVE records
    const paper = this.feedbackRecords.filter((r) => r.mode === 'PAPER').slice(-250);
    const live = this.feedbackRecords.filter((r) => r.mode === 'LIVE').slice(-250);
    this.feedbackRecords = [...paper, ...live].sort((a, b) => a.timestampMs - b.timestampMs);
    this.persistFeedbackToDisk();
    return rec;
  }

  public getSignalFeedback(mode: TriggerTradingMode, limit: number = 100): SignalFeedbackRecord[] {
    const m: TriggerTradingMode = mode === 'LIVE' ? 'LIVE' : 'PAPER';
    return this.feedbackRecords
      .filter((r) => r.mode === m)
      .slice(-Math.max(1, limit))
      .reverse();
  }

  public computeSignalQualityByRegime(
    mode: TriggerTradingMode,
    closedTrades: ReadonlyArray<any> = []
  ): SignalQualityRegimeSummary[] {
    const m: TriggerTradingMode = mode === 'LIVE' ? 'LIVE' : 'PAPER';
    const modeRecs = this.feedbackRecords.filter((r) => r.mode === m);
    const modeTrades = (Array.isArray(closedTrades) ? closedTrades : []).filter(
      (t) => String(t?.mode || t?.tradingMode || '').toUpperCase() === m
    );

    const bucketMap = new Map<string, {
      strategyId: StrategyContextId;
      marketRegime: string;
      samples: SignalFeedbackRecord[];
      tradePnls: number[];
    }>();

    for (const r of modeRecs) {
      const reg = String(r.marketRegime || 'UNKNOWN').toUpperCase();
      const key = `${r.strategyId}::${reg}`;
      const existing = bucketMap.get(key) || { strategyId: r.strategyId, marketRegime: reg, samples: [], tradePnls: [] };
      existing.samples.push(r);
      if (typeof r.netPnlUsd === 'number' && Number.isFinite(r.netPnlUsd)) {
        existing.tradePnls.push(r.netPnlUsd);
      }
      bucketMap.set(key, existing);
    }

    for (const tr of modeTrades) {
      const strat = normalizeStrategyFromTrade(tr?.strategyId || tr?.strategy || tr?.strategyMode);
      const reg = String(tr?.marketRegime || tr?.regimePhase || 'LIVE_RECORDED').toUpperCase();
      const key = `${strat}::${reg}`;
      const existing = bucketMap.get(key) || { strategyId: strat, marketRegime: reg, samples: [], tradePnls: [] };
      const pnl = Number(tr?.realisedPnl ?? tr?.realizedPnl ?? tr?.pnlUsd ?? 0);
      if (Number.isFinite(pnl)) existing.tradePnls.push(pnl);
      bucketMap.set(key, existing);
    }

    return Array.from(bucketMap.values()).map((b) => {
      const sampleCount = b.samples.length;
      const confirmedCount = b.samples.filter((s) => s.confirmationResult === 'CONFIRMED').length;
      const executedCount = Math.max(
        b.samples.filter((s) => s.executionResult === 'EXECUTED').length,
        b.tradePnls.length
      );
      const rejectedCount = b.samples.filter((s) => s.executionResult === 'REJECTED').length;
      const avgConfidence =
        sampleCount > 0
          ? +(b.samples.reduce((acc, s) => acc + Number(s.signalConfidence || 0), 0) / sampleCount).toFixed(1)
          : 0;
      const latVals = b.samples.map((s) => s.latencyMs).filter((v): v is number => typeof v === 'number' && v >= 0);
      const avgLatencyMs =
        latVals.length > 0 ? Math.round(latVals.reduce((a, c) => a + c, 0) / latVals.length) : null;
      const slipVals = b.samples.map((s) => s.slippagePct).filter((v): v is number => typeof v === 'number' && v >= 0);
      const avgSlippagePct =
        slipVals.length > 0 ? +(slipVals.reduce((a, c) => a + c, 0) / slipVals.length).toFixed(4) : 0;
      const netPnlUsd = +b.tradePnls.reduce((a, c) => a + c, 0).toFixed(2);
      const expectancyUsd = b.tradePnls.length > 0 ? +(netPnlUsd / b.tradePnls.length).toFixed(2) : 0;

      const recommendationNote =
        b.tradePnls.length < 5
          ? 'Collect more walk-forward samples (>=5) before evaluating parameter tweaks.'
          : expectancyUsd < 0
          ? `Negative expectancy ($${expectancyUsd.toFixed(2)}) in ${b.marketRegime} — test tighter filters in Paper/walk-forward only.`
          : `Positive expectancy ($${expectancyUsd.toFixed(2)}) in ${b.marketRegime} — hold validated settings.`;

      return {
        strategyId: b.strategyId,
        mode: m,
        marketRegime: b.marketRegime,
        sampleCount,
        confirmedCount,
        executedCount,
        rejectedCount,
        avgConfidence,
        avgLatencyMs,
        avgSlippagePct,
        netPnlUsd,
        expectancyUsd,
        recommendationNote,
        autoMutatesTradingIntelligence: false,
        reversible: true,
      };
    });
  }
}

const singletonCache = new Map<string, TriggerSafetyService>();

export function getOrCreateTriggerSafetyService(dataDir: string): TriggerSafetyService {
  const key = path.resolve(dataDir);
  let svc = singletonCache.get(key);
  if (!svc) {
    svc = new TriggerSafetyService(key);
    singletonCache.set(key, svc);
  }
  return svc;
}

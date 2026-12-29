import React, { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  Calculator,
  CheckCircle2,
  Lock,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldCheck,
  Target,
  TrendingDown,
  TrendingUp,
} from 'lucide-react';
import { useControlState } from '../context/ControlStateContext';
import {
  TRAILING_STOP_OFFSET_PRESETS,
  useGlobalTrading,
} from '../context/GlobalTradingContext';
import { formatLadderPriceValue } from '../utils/profitLadderMath';
import {
  DEFAULT_LADDER_MANAGEMENT_CONFIG,
  clampTrailingStopOffsetPctConfig,
  type LadderManagementConfig,
  type LadderRunnerMode,
  type LadderStrategyId,
  loadLadderManagementConfig,
  saveLadderManagementConfig,
  simulateLadderStepPrices,
  validateStepPercentages,
} from '../utils/ladderManagementConfig';

interface LadderManagementTabProps {
  onFeedback?: (msg: string) => void;
  defaultPrices?: Partial<Record<'BTCUSD' | 'ETHUSD' | 'SOLUSD', number>>;
}

const LOT_PRESETS = [10, 25, 50] as const;
const STRATEGY_ORDER: LadderStrategyId[] = ['MICRO_15', 'SNAPBACK_25', 'SWING_50'];
const SYMBOL_OPTIONS = ['BTCUSD', 'ETHUSD', 'SOLUSD'] as const;

export const LadderManagementTab: React.FC<LadderManagementTabProps> = ({
  onFeedback,
  defaultPrices = {},
}) => {
  const { strategyTargets, setStrategyTargets } = useControlState();
  const { trailingStopOffsetPct, setTrailingStopOffsetPct } = useGlobalTrading();

  const [config, setConfig] = useState<LadderManagementConfig>(() => {
    const loaded = loadLadderManagementConfig();
    return {
      ...loaded,
      trailingStopOffsetPct: clampTrailingStopOffsetPctConfig(
        trailingStopOffsetPct > 0 ? trailingStopOffsetPct : loaded.trailingStopOffsetPct
      ),
      runnerMode:
        strategyTargets.extendedRunnerEnabled === false
          ? 'CLOSE_100_AT_STEP03'
          : 'LOCK_STEP03_AND_RUN',
    };
  });
  const [validationError, setValidationError] = useState<string | null>(null);
  const [savedStamp, setSavedStamp] = useState<number | null>(null);

  // Sync runner radio & trailing stop offset state if changed from Trading Desk
  useEffect(() => {
    const syncedMode: LadderRunnerMode = strategyTargets.extendedRunnerEnabled
      ? 'LOCK_STEP03_AND_RUN'
      : 'CLOSE_100_AT_STEP03';
    const syncedOffset = clampTrailingStopOffsetPctConfig(trailingStopOffsetPct);
    setConfig((prev) =>
      prev.runnerMode === syncedMode && Math.abs((prev.trailingStopOffsetPct || 0) - syncedOffset) < 1e-4
        ? prev
        : { ...prev, runnerMode: syncedMode, trailingStopOffsetPct: syncedOffset }
    );
  }, [strategyTargets.extendedRunnerEnabled, trailingStopOffsetPct]);

  // Simulator controls state
  const [simStrategyId, setSimStrategyId] = useState<LadderStrategyId>('MICRO_15');
  const [simSymbol, setSimSymbol] = useState<'BTCUSD' | 'ETHUSD' | 'SOLUSD'>('BTCUSD');
  const [simSide, setSimSide] = useState<'LONG' | 'SHORT'>('LONG');
  const [simLots, setSimLots] = useState<number>(25);
  const [customLotsDraft, setCustomLotsDraft] = useState<string>('25');
  const [simEntryDraft, setSimEntryDraft] = useState<string>(() =>
    String(defaultPrices.BTCUSD && defaultPrices.BTCUSD > 0 ? defaultPrices.BTCUSD : 90000)
  );

  // Update sample entry cleanly when switching symbol
  const handleSelectSimSymbol = (sym: 'BTCUSD' | 'ETHUSD' | 'SOLUSD') => {
    setSimSymbol(sym);
    const livePx = defaultPrices[sym];
    const fallback = sym === 'BTCUSD' ? 90000 : sym === 'ETHUSD' ? 3000 : 150;
    setSimEntryDraft(String(livePx && livePx > 0 ? livePx : fallback));
  };

  const handleUpdateStep = (
    id: LadderStrategyId,
    field: 'step00Pct' | 'step01Pct' | 'step02Pct' | 'step03Pct',
    rawVal: string
  ) => {
    const num = Math.max(1, Math.min(100, Math.round(Number(rawVal) || 0)));
    setConfig((prev) => {
      const next = {
        ...prev,
        profiles: {
          ...prev.profiles,
          [id]: {
            ...prev.profiles[id],
            steps: {
              ...prev.profiles[id].steps,
              [field]: num,
            },
          },
        },
      };
      const err = validateStepPercentages(next.profiles[id].steps);
      setValidationError(err ? `${next.profiles[id].label}: ${err}` : null);
      return next;
    });
  };

  const handleSelectRunnerMode = async (mode: LadderRunnerMode) => {
    const runnerEnabled = mode === 'LOCK_STEP03_AND_RUN';
    setConfig((prev) => ({ ...prev, runnerMode: mode }));
    const saved = saveLadderManagementConfig({ ...config, runnerMode: mode });
    setConfig(saved);
    try {
      await setStrategyTargets({ extendedRunnerEnabled: runnerEnabled });
    } catch {
      // ControlStateContext logs warning if server unreachable
    }
    const msg = runnerEnabled
      ? 'STEP 04 → RUNNER active: locks STEP 04 net floor and trails 5m EMA9 + ATR (tighten-only).'
      : 'STEP 04 Exit rule set: closes 100% of position at STEP 04 net profit target.';
    onFeedback?.(msg);
  };

  const handleSaveConfig = async () => {
    for (const id of STRATEGY_ORDER) {
      const err = validateStepPercentages(config.profiles[id].steps);
      if (err) {
        setValidationError(`${config.profiles[id].label}: ${err}`);
        return;
      }
    }
    setValidationError(null);
    const saved = saveLadderManagementConfig(config);
    setConfig(saved);
    setSavedStamp(Date.now());
    try {
      await setStrategyTargets({
        extendedRunnerEnabled: saved.runnerMode === 'LOCK_STEP03_AND_RUN',
      });
      await setTrailingStopOffsetPct(saved.trailingStopOffsetPct);
    } catch {
      // Fallback already persisted locally
    }
    onFeedback?.('Ladder Management rules saved as single source of truth.');
  };

  const handleResetDefaults = async () => {
    const defaults = structuredClone(DEFAULT_LADDER_MANAGEMENT_CONFIG);
    const saved = saveLadderManagementConfig(defaults);
    setConfig(saved);
    setValidationError(null);
    setSavedStamp(Date.now());
    try {
      await setStrategyTargets({ extendedRunnerEnabled: true });
      await setTrailingStopOffsetPct(0);
    } catch {
      // Ignore network failure safely
    }
    onFeedback?.('Profit Ladder rules reset to institutional defaults (25 / 50 / 75 / 100%, Runner ON).');
  };

  const simProfile = config.profiles[simStrategyId];
  const simEntryPrice = Number(simEntryDraft) > 0 ? Number(simEntryDraft) : 90000;
  const simulation = useMemo(
    () =>
      simulateLadderStepPrices({
        symbol: simSymbol,
        side: simSide,
        entryPrice: simEntryPrice,
        contracts: simLots,
        targetUsd: simProfile.targetUsd,
        steps: simProfile.steps,
      }),
    [simSymbol, simSide, simEntryPrice, simLots, simProfile]
  );

  return (
    <div id="ladder-management-tab" className="space-y-5 min-w-0 font-sans">
      {/* Header Bar */}
      <div className="panel-delta p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-start gap-3 min-w-0">
          <div className="w-9 h-9 rounded-lg bg-[#0E1626] border border-[#38BDF8]/40 flex items-center justify-center text-[#38BDF8] shrink-0">
            <Target className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <h2 className="text-base font-semibold text-[#F8FAFC] font-display">
              Ladder Management — Single Source of Truth
            </h2>
            <p className="text-xs text-[#94A3B8] mt-0.5">
              Centralized milestone profiles, live fee-adjusted Lot-to-Price simulator, STEP 04 → RUNNER rule, and exchange SL sync policy for $15 Micro, $25 PA SNIPER, and $50 Swing.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => void handleResetDefaults()}
            className="px-3 py-1.5 rounded-md bg-[#0E1626] hover:bg-[#1B283E] border border-[#23324B] text-xs font-medium text-[#94A3B8] hover:text-[#E2E8F0] inline-flex items-center gap-1.5 transition cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>Reset Defaults</span>
          </button>
          <button
            type="button"
            onClick={() => void handleSaveConfig()}
            disabled={Boolean(validationError)}
            className="px-3.5 py-1.5 rounded-md bg-[#10B981] hover:bg-[#059669] disabled:opacity-50 text-[#022C22] text-xs font-bold inline-flex items-center gap-1.5 transition cursor-pointer"
          >
            <Save className="w-3.5 h-3.5" />
            <span>Save Ladder Rules</span>
          </button>
        </div>
      </div>

      {validationError && (
        <div className="rounded-md bg-[#2A0E14] border border-[#F87171]/60 px-3.5 py-2.5 text-xs text-[#FCA5A5] font-mono">
          {validationError}
        </div>
      )}

      {savedStamp && !validationError && (
        <div className="rounded-md bg-[#0E1626] border border-[#10B981]/50 px-3.5 py-2 text-xs text-[#10B981] inline-flex items-center gap-2">
          <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
          <span>Ladder rules saved and synced across Trading Desk.</span>
        </div>
      )}

      {/* 1. STRATEGY MILESTONE PROFILES TABLE */}
      <section className="panel-delta p-4 space-y-3 min-w-0">
        <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-[#23324B]">
          <div>
            <h3 className="text-sm font-semibold text-[#F8FAFC] font-display">
              1. Strategy Milestone Profiles Table
            </h3>
            <p className="text-xs text-[#94A3B8]">
              Fixed net-profit percentage milestones for each perpetual strategy tier. Dollar values are calculated automatically.
            </p>
          </div>
          <span className="text-[10.5px] font-mono text-[#38BDF8] px-2 py-0.5 rounded bg-[#0E1626] border border-[#23324B]">
            Defaults: 25% · 50% · 75% · 100%
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs font-mono-numbers">
            <thead>
              <tr className="border-b border-[#23324B] text-[10px] uppercase text-[#94A3B8]">
                <th className="py-2 pr-3">Strategy Tier</th>
                <th className="py-2 px-2">Net Target</th>
                <th className="py-2 px-2">STEP 01 (BE Arm)</th>
                <th className="py-2 px-2">STEP 02 (Lock)</th>
                <th className="py-2 px-2">STEP 03 (Ratchet)</th>
                <th className="py-2 px-2">STEP 04 (Target)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#23324B]">
              {STRATEGY_ORDER.map((id) => {
                const profile = config.profiles[id];
                const stepFields: Array<{
                  key: 'step00Pct' | 'step01Pct' | 'step02Pct' | 'step03Pct';
                  label: string;
                  color: string;
                }> = [
                  { key: 'step00Pct', label: 'STEP 01', color: 'text-[#38BDF8]' },
                  { key: 'step01Pct', label: 'STEP 02', color: 'text-[#34D399]' },
                  { key: 'step02Pct', label: 'STEP 03', color: 'text-[#10B981]' },
                  { key: 'step03Pct', label: 'STEP 04', color: 'text-[#10B981]' },
                ];
                return (
                  <tr key={id} className="hover:bg-[#0E1626]/60">
                    <td className="py-2.5 pr-3 font-sans font-semibold text-[#F8FAFC] whitespace-nowrap">
                      {profile.label}
                    </td>
                    <td className="py-2.5 px-2 font-bold text-[#10B981] whitespace-nowrap">
                      ${profile.targetUsd.toFixed(2)} net
                    </td>
                    {stepFields.map(({ key, label, color }) => {
                      const pct = profile.steps[key];
                      const dollarVal = +((profile.targetUsd * pct) / 100).toFixed(2);
                      return (
                        <td key={key} className="py-2.5 px-2 whitespace-nowrap">
                          <div className="inline-flex items-center gap-1.5">
                            <input
                              type="number"
                              min={1}
                              max={100}
                              step={5}
                              aria-label={`${profile.label} ${label}`}
                              value={pct}
                              onChange={(e) => handleUpdateStep(id, key, e.target.value)}
                              className="w-14 px-2 py-1 rounded bg-[#060B14] border border-[#23324B] focus:border-[#38BDF8] focus:outline-none text-xs font-bold text-[#E2E8F0] tabular-nums"
                            />
                            <span className={`text-[10.5px] font-semibold ${color}`}>
                              % · ${dollarVal.toFixed(2)}
                            </span>
                          </div>
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {/* 2. DYNAMIC LOT-TO-PRICE SIMULATOR */}
      <section className="panel-delta p-4 space-y-3.5 min-w-0">
        <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-[#23324B]">
          <div className="flex items-center gap-2">
            <Calculator className="w-4 h-4 text-[#38BDF8] shrink-0" />
            <div>
              <h3 className="text-sm font-semibold text-[#F8FAFC] font-display">
                2. Dynamic Lot-to-Price Simulator
              </h3>
              <p className="text-xs text-[#94A3B8]">
                Real-time fee-adjusted trigger prices (maker entry + taker exit + 18% GST + slippage buffer) powered directly by <code className="text-[#38BDF8]">profitLadderMath.ts</code>.
              </p>
            </div>
          </div>

          <span className="text-[10px] font-mono text-[#94A3B8] px-2 py-0.5 rounded bg-[#0E1626] border border-[#23324B]">
            1 ct = {simulation.contractSize} {simSymbol.replace('USD', '')} · Tick ${simulation.tickSize}
          </span>
        </div>

        {/* Simulator Controls */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 bg-[#060B14] border border-[#23324B] rounded-lg p-3 text-xs font-mono-numbers">
          {/* Strategy */}
          <label className="space-y-1">
            <span className="text-[10px] uppercase text-[#94A3B8] font-sans block">Strategy Tier</span>
            <select
              value={simStrategyId}
              onChange={(e) => setSimStrategyId(e.target.value as LadderStrategyId)}
              className="w-full px-2.5 py-1.5 rounded bg-[#0E1626] border border-[#23324B] text-[#E2E8F0] font-semibold focus:outline-none focus:border-[#38BDF8]"
            >
              {STRATEGY_ORDER.map((id) => (
                <option key={id} value={id}>
                  {config.profiles[id].label} (${config.profiles[id].targetUsd} net)
                </option>
              ))}
            </select>
          </label>

          {/* Symbol */}
          <label className="space-y-1">
            <span className="text-[10px] uppercase text-[#94A3B8] font-sans block">Contract Pair</span>
            <select
              value={simSymbol}
              onChange={(e) => handleSelectSimSymbol(e.target.value as 'BTCUSD' | 'ETHUSD' | 'SOLUSD')}
              className="w-full px-2.5 py-1.5 rounded bg-[#0E1626] border border-[#23324B] text-[#E2E8F0] font-semibold focus:outline-none focus:border-[#38BDF8]"
            >
              {SYMBOL_OPTIONS.map((sym) => (
                <option key={sym} value={sym}>
                  {sym}
                </option>
              ))}
            </select>
          </label>

          {/* Side */}
          <div className="space-y-1">
            <span className="text-[10px] uppercase text-[#94A3B8] font-sans block">Direction</span>
            <div className="grid grid-cols-2 gap-1">
              <button
                type="button"
                onClick={() => setSimSide('LONG')}
                className={`py-1.5 rounded border text-xs font-bold inline-flex items-center justify-center gap-1 cursor-pointer transition ${
                  simSide === 'LONG'
                    ? 'bg-[#10B981]/20 border-[#10B981] text-[#10B981]'
                    : 'bg-[#0E1626] border-[#23324B] text-[#94A3B8] hover:text-[#E2E8F0]'
                }`}
              >
                <TrendingUp className="w-3.5 h-3.5" />
                LONG
              </button>
              <button
                type="button"
                onClick={() => setSimSide('SHORT')}
                className={`py-1.5 rounded border text-xs font-bold inline-flex items-center justify-center gap-1 cursor-pointer transition ${
                  simSide === 'SHORT'
                    ? 'bg-[#F87171]/20 border-[#F87171] text-[#F87171]'
                    : 'bg-[#0E1626] border-[#23324B] text-[#94A3B8] hover:text-[#E2E8F0]'
                }`}
              >
                <TrendingDown className="w-3.5 h-3.5" />
                SHORT
              </button>
            </div>
          </div>

          {/* Sample Entry Price */}
          <label className="space-y-1">
            <span className="text-[10px] uppercase text-[#94A3B8] font-sans block">Sample Entry ($)</span>
            <input
              type="number"
              min={0.01}
              step={simulation.tickSize}
              value={simEntryDraft}
              onChange={(e) => setSimEntryDraft(e.target.value)}
              className="w-full px-2.5 py-1.5 rounded bg-[#0E1626] border border-[#23324B] focus:border-[#38BDF8] focus:outline-none text-[#E2E8F0] font-bold tabular-nums"
            />
          </label>

          {/* Lot Presets + Custom */}
          <div className="space-y-1">
            <span className="text-[10px] uppercase text-[#94A3B8] font-sans block">Lot Size (Contracts)</span>
            <div className="flex items-center gap-1">
              {LOT_PRESETS.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => {
                    setSimLots(preset);
                    setCustomLotsDraft(String(preset));
                  }}
                  className={`px-2 py-1.5 rounded border text-[10.5px] font-bold cursor-pointer transition whitespace-nowrap ${
                    simLots === preset
                      ? 'bg-[#38BDF8]/20 border-[#38BDF8] text-[#38BDF8]'
                      : 'bg-[#0E1626] border-[#23324B] text-[#94A3B8] hover:text-[#E2E8F0]'
                  }`}
                >
                  {preset} cts
                </button>
              ))}
              <input
                type="number"
                min={1}
                max={10000}
                aria-label="Custom lot size"
                placeholder="Custom"
                value={customLotsDraft}
                onChange={(e) => {
                  setCustomLotsDraft(e.target.value);
                  const n = Math.round(Number(e.target.value));
                  if (Number.isFinite(n) && n >= 1) setSimLots(n);
                }}
                className="w-16 px-1.5 py-1.5 rounded bg-[#0E1626] border border-[#23324B] focus:border-[#38BDF8] focus:outline-none text-xs font-bold text-[#E2E8F0] text-center tabular-nums"
              />
            </div>
          </div>
        </div>

        {/* Simulation Output Table */}
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs font-mono-numbers tabular-nums">
            <thead>
              <tr className="border-b border-[#23324B] text-[10px] uppercase text-[#94A3B8]">
                <th className="py-2 pr-3">Ladder Step</th>
                <th className="py-2 px-2">Milestone %</th>
                <th className="py-2 px-2">Net Target</th>
                <th className="py-2 px-2">Est. Fees + GST</th>
                <th className="py-2 px-2">Slippage Buf</th>
                <th className="py-2 px-2">Gross Required</th>
                <th className="py-2 px-2">Trigger Price</th>
                <th className="py-2 pl-2 text-right">Move vs Entry</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#23324B]">
              {simulation.rows.map((row) => (
                <tr key={row.stepKey} className="hover:bg-[#0E1626]/60">
                  <td className="py-2.5 pr-3 font-sans">
                    <span className="font-bold text-[#F8FAFC]">{row.stepKey}</span>
                    <span className="text-[10.5px] text-[#94A3B8] ml-1.5">{row.milestoneLabel}</span>
                  </td>
                  <td className="py-2.5 px-2 text-[#38BDF8] font-bold">{row.pct}%</td>
                  <td className="py-2.5 px-2 text-[#10B981] font-bold">+${row.netTargetUsd.toFixed(2)}</td>
                  <td className="py-2.5 px-2 text-[#F59E0B]">${row.estimatedFeesUsd.toFixed(3)}</td>
                  <td className="py-2.5 px-2 text-[#94A3B8]">${row.estimatedSlippageUsd.toFixed(3)}</td>
                  <td className="py-2.5 px-2 text-[#E2E8F0]">${row.grossRequiredUsd.toFixed(2)}</td>
                  <td className="py-2.5 px-2 font-extrabold text-[#F8FAFC]">
                    ${formatLadderPriceValue(row.triggerPrice, simSymbol)}
                  </td>
                  <td className="py-2.5 pl-2 text-right">
                    <span className={simSide === 'LONG' ? 'text-[#10B981]' : 'text-[#F87171]'}>
                      {row.deltaFromEntry >= 0 ? '+' : '-'}$
                      {formatLadderPriceValue(Math.abs(row.deltaFromEntry), simSymbol)} ({row.movePct.toFixed(2)}%)
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="text-[11px] text-[#94A3B8] font-mono">
          Position size: <strong className="text-[#E2E8F0]">{simulation.contracts} cts</strong> ({simulation.coinQty}{' '}
          {simSymbol.replace('USD', '')}) · Est. round-trip fees + 18% GST: ${simulation.roundTripFeePlusGstUsd.toFixed(3)} · Entry:{' '}
          ${formatLadderPriceValue(simulation.entryPrice, simSymbol)}
        </div>
      </section>

      {/* 3 & 4: RUNNER CONTROL + LIVE SYNC POLICY (2-Column Grid) */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 min-w-0">
        {/* 3. STEP 04 -> RUNNER Control */}
        <section className="panel-delta p-4 space-y-3 min-w-0">
          <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-[#23324B]">
            <div className="flex items-center gap-2">
              <Activity className="w-4 h-4 text-[#10B981] shrink-0" />
              <h3 className="text-sm font-semibold text-[#F8FAFC] font-display">
                3. STEP 04 → RUNNER Control
              </h3>
            </div>
            <span
              className={`px-2 py-0.5 rounded text-[10px] font-mono font-bold border ${
                config.runnerMode === 'LOCK_STEP03_AND_RUN'
                  ? 'bg-[#0E1626] border-[#10B981]/50 text-[#10B981]'
                  : 'bg-[#0E1626] border-[#F59E0B]/50 text-[#F59E0B]'
              }`}
            >
              {config.runnerMode === 'LOCK_STEP03_AND_RUN' ? 'RUNNER ON (DEFAULT)' : 'CLOSE AT STEP 04'}
            </span>
          </div>

          <div className="space-y-2">
            <button
              type="button"
              onClick={() => void handleSelectRunnerMode('LOCK_STEP03_AND_RUN')}
              className={`w-full text-left p-3 rounded-lg border transition cursor-pointer ${
                config.runnerMode === 'LOCK_STEP03_AND_RUN'
                  ? 'bg-[#10B981]/10 border-[#10B981]/60'
                  : 'bg-[#0E1626] border-[#23324B] hover:border-[#38BDF8]/40'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-bold text-[#F8FAFC]">
                  Lock STEP 04 Net Floor &amp; Activate RUNNER (5m EMA9 + ATR, tighten-only)
                </span>
                {config.runnerMode === 'LOCK_STEP03_AND_RUN' && (
                  <CheckCircle2 className="w-4 h-4 text-[#10B981] shrink-0" />
                )}
              </div>
              <p className="text-[11px] text-[#94A3B8] mt-1">
                Keeps 100% open at STEP 04, locks SL strictly at the net target profit price, and trails upward/downward using 5m EMA9 + ATR without ever loosening below the STEP 04 floor.
              </p>
            </button>

            <button
              type="button"
              onClick={() => void handleSelectRunnerMode('CLOSE_100_AT_STEP03')}
              className={`w-full text-left p-3 rounded-lg border transition cursor-pointer ${
                config.runnerMode === 'CLOSE_100_AT_STEP03'
                  ? 'bg-[#F59E0B]/10 border-[#F59E0B]/60'
                  : 'bg-[#0E1626] border-[#23324B] hover:border-[#38BDF8]/40'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-bold text-[#F8FAFC]">Close 100% at STEP 04</span>
                {config.runnerMode === 'CLOSE_100_AT_STEP03' && (
                  <CheckCircle2 className="w-4 h-4 text-[#F59E0B] shrink-0" />
                )}
              </div>
              <p className="text-[11px] text-[#94A3B8] mt-1">
                Exits the entire position immediately upon reaching 100% of the strategy net dollar target ($15 / $25 / $50) with RUNNER disabled.
              </p>
            </button>

            {/* Trailing Stop Offset % Control (Synced with Ladder) */}
            <div className="rounded-lg bg-[#0E1626] border border-[#23324B] p-3 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="text-xs font-bold text-[#F8FAFC]">
                    Trailing Stop Offset (%) — Ladder Synced
                  </div>
                  <p className="text-[11px] text-[#94A3B8] mt-0.5">
                    Locks gains automatically behind favorable price once past Fee-Buffered BE; never loosens below achieved Ladder floors.
                  </p>
                </div>
                <span className="font-mono text-xs font-bold text-[#38BDF8]">
                  {config.trailingStopOffsetPct > 0 ? `${config.trailingStopOffsetPct.toFixed(2)}%` : 'OFF'}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-1.5 font-mono-numbers">
                <input
                  type="number"
                  min={0}
                  max={5}
                  step={0.05}
                  aria-label="Ladder trailing stop offset percentage"
                  value={config.trailingStopOffsetPct}
                  onChange={(e) => {
                    const nextVal = clampTrailingStopOffsetPctConfig(e.target.value);
                    setConfig((prev) => ({ ...prev, trailingStopOffsetPct: nextVal }));
                  }}
                  className="w-20 px-2.5 py-1 rounded bg-[#060B14] border border-[#23324B] focus:border-[#38BDF8] focus:outline-none text-xs font-bold text-[#E2E8F0] tabular-nums"
                />
                {TRAILING_STOP_OFFSET_PRESETS.map((preset) => {
                  const selected = Math.abs((config.trailingStopOffsetPct || 0) - preset) < 0.005;
                  return (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => {
                        setConfig((prev) => ({ ...prev, trailingStopOffsetPct: preset }));
                        void setTrailingStopOffsetPct(preset);
                      }}
                      className={`px-2 py-1 rounded border text-[10.5px] font-bold cursor-pointer transition ${
                        selected
                          ? 'bg-[#38BDF8] border-[#38BDF8] text-[#082F49]'
                          : 'bg-[#060B14] border-[#23324B] text-[#94A3B8] hover:text-[#E2E8F0]'
                      }`}
                    >
                      {preset === 0 ? 'Off' : `${preset.toFixed(2)}%`}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        </section>

        {/* 4. Live Sync Policy */}
        <section className="panel-delta p-4 space-y-3 min-w-0">
          <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-[#23324B]">
            <div className="flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-[#38BDF8] shrink-0" />
              <h3 className="text-sm font-semibold text-[#F8FAFC] font-display">
                4. Live Sync Policy
              </h3>
            </div>
            <span className="text-[10px] font-mono text-[#38BDF8] inline-flex items-center gap-1">
              <RefreshCw className="w-3 h-3" />
              Max {config.syncPolicy.liveMaxRetries} Retries
            </span>
          </div>

          <div className="space-y-2.5 text-xs">
            {/* Paper Mode Row (Read-Only Guarantee) */}
            <div className="rounded-lg bg-[#0E1626] border border-[#23324B] p-3 flex items-start justify-between gap-3">
              <div>
                <div className="font-bold text-[#F8FAFC] flex items-center gap-1.5">
                  <Lock className="w-3.5 h-3.5 text-[#10B981]" />
                  <span>Paper Mode: Instant Confirm</span>
                </div>
                <p className="text-[11px] text-[#94A3B8] mt-0.5">
                  Marks <code className="text-[#10B981]">exchangeConfirmedSl = intendedSl</code> immediately on every ladder step trigger so Paper mode never deadlocks on <code className="text-[#F59E0B]">SYNCING EXCH SL</code>.
                </p>
              </div>
              <span className="px-2 py-0.5 rounded bg-[#060B14] border border-[#10B981]/50 text-[#10B981] font-mono text-[10px] font-bold shrink-0">
                ALWAYS ON
              </span>
            </div>

            {/* Live Mode Settings */}
            <div className="rounded-lg bg-[#0E1626] border border-[#23324B] p-3 space-y-2.5">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <div className="font-bold text-[#F8FAFC]">Live Exchange SL Catch-Up</div>
                  <p className="text-[11px] text-[#94A3B8] mt-0.5">
                    If mark price skips multiple steps or an SL update times out, jumps directly to the highest achieved milestone and places one consolidated tightened stop.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    setConfig((prev) => ({
                      ...prev,
                      syncPolicy: {
                        ...prev.syncPolicy,
                        liveCatchUpEnabled: !prev.syncPolicy.liveCatchUpEnabled,
                      },
                    }))
                  }
                  className={`px-2.5 py-1 rounded border text-[10px] font-mono font-bold shrink-0 cursor-pointer ${
                    config.syncPolicy.liveCatchUpEnabled
                      ? 'bg-[#10B981]/15 border-[#10B981]/60 text-[#10B981]'
                      : 'bg-[#060B14] border-[#23324B] text-[#94A3B8]'
                  }`}
                >
                  {config.syncPolicy.liveCatchUpEnabled ? 'ENABLED' : 'PAUSED'}
                </button>
              </div>

              <div className="grid grid-cols-2 gap-2.5 pt-2 border-t border-[#23324B] font-mono-numbers">
                <label className="space-y-1">
                  <span className="text-[10px] uppercase text-[#94A3B8] font-sans block">
                    Live Max Retries
                  </span>
                  <input
                    type="number"
                    min={1}
                    max={5}
                    value={config.syncPolicy.liveMaxRetries}
                    onChange={(e) => {
                      const v = Math.max(1, Math.min(5, Math.round(Number(e.target.value) || 2)));
                      setConfig((prev) => ({
                        ...prev,
                        syncPolicy: { ...prev.syncPolicy, liveMaxRetries: v },
                      }));
                    }}
                    className="w-full px-2.5 py-1.5 rounded bg-[#060B14] border border-[#23324B] focus:border-[#38BDF8] focus:outline-none text-xs font-bold text-[#E2E8F0]"
                  />
                </label>

                <label className="space-y-1">
                  <span className="text-[10px] uppercase text-[#94A3B8] font-sans block">
                    Retry Backoff (ms)
                  </span>
                  <input
                    type="number"
                    min={400}
                    max={5000}
                    step={100}
                    value={config.syncPolicy.retryBackoffMs}
                    onChange={(e) => {
                      const v = Math.max(400, Math.min(5000, Math.round(Number(e.target.value) || 1200)));
                      setConfig((prev) => ({
                        ...prev,
                        syncPolicy: { ...prev.syncPolicy, retryBackoffMs: v },
                      }));
                    }}
                    className="w-full px-2.5 py-1.5 rounded bg-[#060B14] border border-[#23324B] focus:border-[#38BDF8] focus:outline-none text-xs font-bold text-[#E2E8F0]"
                  />
                </label>
              </div>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
};

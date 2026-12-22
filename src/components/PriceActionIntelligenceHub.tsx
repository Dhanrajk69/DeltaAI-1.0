import React, { useState, useMemo, useEffect, useCallback } from 'react';
import {
  Brain,
  CheckCircle2,
  XCircle,
  Layers,
  Zap,
  RefreshCw,
  Info,
  Clock,
  AlertTriangle,
} from 'lucide-react';
import {
  evaluatePriceActionIntelligence,
  DEFAULT_PAM_TOGGLES,
  type PamModuleToggles,
  type PriceActionIntelligenceResult,
} from '../utils/priceActionEngine';
import { OhlcCandle } from '../utils/aiMatrixEngine';
import { toDeltaExchangeSymbol } from '../utils/pairSpecs';

const PAM_TOGGLES_STORAGE_KEY = 'deltaai_pam_toggles_v1';
const PAM_HISTORY_STORAGE_KEY = 'deltaai_pam_audit_history_v1';
const MAX_AUDIT_HISTORY = 50;

interface PaAuditEntry {
  key: string;
  timestamp: number;
  symbol: string;
  candleTime: number;
  confluenceScore: number;
  verdict: PriceActionIntelligenceResult['aiAuthorityVerdict'];
  recommendedStrategy: PriceActionIntelligenceResult['recommendedStrategy'];
  regime: string;
  message: string;
}

interface PriceActionIntelligenceHubProps {
  symbol?: string;
  onSelectSymbol?: (symbol: string) => void;
  markPrice?: number;
  candles5m?: OhlcCandle[];
  candles15m?: OhlcCandle[];
  candles1h?: OhlcCandle[];
  candles4h?: OhlcCandle[];
}

function loadSavedToggles(): PamModuleToggles {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return DEFAULT_PAM_TOGGLES;
    const raw = window.localStorage.getItem(PAM_TOGGLES_STORAGE_KEY);
    if (!raw) return DEFAULT_PAM_TOGGLES;
    const parsed = JSON.parse(raw);
    return { ...DEFAULT_PAM_TOGGLES, ...(parsed || {}) };
  } catch {
    return DEFAULT_PAM_TOGGLES;
  }
}

function loadSavedAuditHistory(): PaAuditEntry[] {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return [];
    const raw = window.localStorage.getItem(PAM_HISTORY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.slice(0, MAX_AUDIT_HISTORY) : [];
  } catch {
    return [];
  }
}

export const PriceActionIntelligenceHub: React.FC<PriceActionIntelligenceHubProps> = ({
  symbol = 'BTCUSDT',
  onSelectSymbol,
  markPrice = 0,
  candles5m: propCandles5m,
  candles15m: propCandles15m,
  candles1h: propCandles1h,
  candles4h: propCandles4h,
}) => {
  const [toggles, setToggles] = useState<PamModuleToggles>(loadSavedToggles);
  const [activeTab, setActiveTab] = useState<'overview' | 'modules' | 'rankings' | 'audit'>('overview');
  const [auditHistory, setAuditHistory] = useState<PaAuditEntry[]>(loadSavedAuditHistory);

  // Live Delta Exchange candle state (used when caller doesn't supply pre-loaded candles)
  const [fetched5m, setFetched5m] = useState<OhlcCandle[]>([]);
  const [fetched15m, setFetched15m] = useState<OhlcCandle[]>([]);
  const [fetched1h, setFetched1h] = useState<OhlcCandle[]>([]);
  const [fetched4h, setFetched4h] = useState<OhlcCandle[]>([]);
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [lastFetchedAt, setLastFetchedAt] = useState<number>(0);

  const hasProp5m = Array.isArray(propCandles5m) && propCandles5m.length > 0;

  const fetchLiveCandles = useCallback(async (signal?: AbortSignal) => {
    if (hasProp5m) return;
    setIsLoading(true);
    setFetchError(null);
    const deltaSym = toDeltaExchangeSymbol(symbol);
    try {
      const fetchTf = async (res: string): Promise<OhlcCandle[]> => {
        const r = await fetch(
          `/api/delta/candles?symbol=${encodeURIComponent(deltaSym)}&resolution=${encodeURIComponent(res)}`,
          { cache: 'no-store', signal }
        );
        if (!r.ok) throw new Error(`${res} HTTP ${r.status}`);
        const d = await r.json();
        return Array.isArray(d?.candles) ? d.candles : [];
      };

      const [c5m, c15m, c1h, c4h] = await Promise.all([
        fetchTf('5m'),
        fetchTf('15m').catch(() => [] as OhlcCandle[]),
        fetchTf('1h').catch(() => [] as OhlcCandle[]),
        fetchTf('4h').catch(() => [] as OhlcCandle[]),
      ]);

      if (signal?.aborted) return;
      setFetched5m(c5m);
      setFetched15m(c15m);
      setFetched1h(c1h);
      setFetched4h(c4h);
      setLastFetchedAt(Date.now());
      if (c5m.length === 0) {
        setFetchError(`No closed 5m candles returned for ${deltaSym}`);
      }
    } catch (err: any) {
      if (signal?.aborted || err?.name === 'AbortError') return;
      setFetchError(err?.message || 'Failed to load live Delta candles');
    } finally {
      if (!signal?.aborted) setIsLoading(false);
    }
  }, [symbol, hasProp5m]);

  useEffect(() => {
    if (hasProp5m) return;
    const controller = new AbortController();
    void fetchLiveCandles(controller.signal);
    const timer = setInterval(() => {
      void fetchLiveCandles();
    }, 60_000);
    return () => {
      controller.abort();
      clearInterval(timer);
    };
  }, [fetchLiveCandles, hasProp5m]);

  // Persist module toggles locally
  useEffect(() => {
    try {
      window.localStorage.setItem(PAM_TOGGLES_STORAGE_KEY, JSON.stringify(toggles));
    } catch {
      // ignore
    }
  }, [toggles]);

  const effectiveCandles5m = hasProp5m ? propCandles5m! : fetched5m;
  const effectiveCandles15m =
    Array.isArray(propCandles15m) && propCandles15m.length > 0 ? propCandles15m : fetched15m;
  const effectiveCandles1h =
    Array.isArray(propCandles1h) && propCandles1h.length > 0 ? propCandles1h : fetched1h;
  const effectiveCandles4h =
    Array.isArray(propCandles4h) && propCandles4h.length > 0 ? propCandles4h : fetched4h;

  const effectiveMarkPrice =
    markPrice > 0
      ? markPrice
      : effectiveCandles5m.length > 0
      ? effectiveCandles5m[effectiveCandles5m.length - 1].close
      : 0;

  const intelligence: PriceActionIntelligenceResult = useMemo(() => {
    return evaluatePriceActionIntelligence({
      symbol,
      markPrice: effectiveMarkPrice,
      candles5m: effectiveCandles5m,
      candles15m: effectiveCandles15m,
      candles1h: effectiveCandles1h,
      candles4h: effectiveCandles4h,
      toggles,
      useLastClosedBar: true,
    });
  }, [
    symbol,
    effectiveMarkPrice,
    effectiveCandles5m,
    effectiveCandles15m,
    effectiveCandles1h,
    effectiveCandles4h,
    toggles,
  ]);

  // Append unique closed-candle audit snapshots (never spam on live tick re-renders)
  useEffect(() => {
    if (intelligence.isInsufficientData || !intelligence.lastClosedCandleTime) return;
    const key = `${intelligence.symbol}:${intelligence.lastClosedCandleTime}`;
    setAuditHistory((prev) => {
      if (prev.some((e) => e.key === key)) return prev;
      const next: PaAuditEntry[] = [
        {
          key,
          timestamp: Date.now(),
          symbol: intelligence.symbol,
          candleTime: intelligence.lastClosedCandleTime,
          confluenceScore: intelligence.confluenceScore,
          verdict: intelligence.aiAuthorityVerdict,
          recommendedStrategy: intelligence.recommendedStrategy,
          regime: intelligence.regimeState.regime,
          message: intelligence.auditLogMessage,
        },
        ...prev,
      ].slice(0, MAX_AUDIT_HISTORY);
      try {
        window.localStorage.setItem(PAM_HISTORY_STORAGE_KEY, JSON.stringify(next));
      } catch {
        // ignore
      }
      return next;
    });
  }, [
    intelligence.isInsufficientData,
    intelligence.lastClosedCandleTime,
    intelligence.symbol,
    intelligence.confluenceScore,
    intelligence.aiAuthorityVerdict,
    intelligence.recommendedStrategy,
    intelligence.regimeState.regime,
    intelligence.auditLogMessage,
  ]);

  const toggleModuleKey = (key: keyof PamModuleToggles) => {
    setToggles((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const getVerdictBadge = (verdict: PriceActionIntelligenceResult['aiAuthorityVerdict']) => {
    switch (verdict) {
      case 'EXECUTE_RECOMMENDED':
        return (
          <span className="px-2.5 py-1 text-xs font-bold rounded bg-[#20C997]/15 text-[#20C997] border border-[#20C997]/35 whitespace-nowrap">
            EXECUTE RECOMMENDED
          </span>
        );
      case 'ADAPTIVE_HOLD':
        return (
          <span className="px-2.5 py-1 text-xs font-bold rounded bg-amber-500/15 text-amber-400 border border-amber-500/35 whitespace-nowrap">
            ADAPTIVE HOLD
          </span>
        );
      case 'NO_TRADE_CONFLICT':
        return (
          <span className="px-2.5 py-1 text-xs font-bold rounded bg-[#F05B65]/15 text-[#F05B65] border border-[#F05B65]/35 whitespace-nowrap">
            NO TRADE (CONFLICT)
          </span>
        );
      default:
        return (
          <span className="px-2.5 py-1 text-xs font-bold rounded bg-[#141E30] text-slate-400 border border-[#23324B] whitespace-nowrap">
            STANDBY
          </span>
        );
    }
  };

  const closedBarLabel = intelligence.lastClosedCandleTime
    ? new Date(intelligence.lastClosedCandleTime * 1000).toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit',
      })
    : '—';

  return (
    <div className="space-y-4 text-slate-100">
      {/* Top Banner Header */}
      <div className="p-4 rounded-xl bg-[#0E1626] border border-[#23324B] flex flex-col lg:flex-row items-start lg:items-center justify-between gap-4">
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="p-2 rounded-lg bg-[#38BDF8]/10 text-[#38BDF8] border border-[#38BDF8]/25">
              <Brain className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base font-bold tracking-tight text-white flex flex-wrap items-center gap-2">
                Price Action Intelligence Engine
                <span className="text-[10px] px-2 py-0.5 rounded bg-[#141E30] border border-[#23324B] text-[#38BDF8] font-mono">
                  Closed-Bar · Non-Repainting
                </span>
              </h2>
              <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-400 mt-0.5 font-mono">
                <span className="text-slate-200 font-semibold">{symbol}</span>
                <span>
                  {effectiveMarkPrice > 0
                    ? `$${effectiveMarkPrice.toLocaleString('en-US', {
                        minimumFractionDigits: effectiveMarkPrice >= 100 ? 2 : 4,
                        maximumFractionDigits: effectiveMarkPrice >= 100 ? 2 : 4,
                      })}`
                    : 'Loading mark...'}
                </span>
                <span className="text-slate-600">·</span>
                <span className="inline-flex items-center gap-1">
                  <Clock className="w-3 h-3" />
                  {intelligence.evaluatedCandleCount} closed 5m bars (last {closedBarLabel})
                </span>
                {lastFetchedAt > 0 && !hasProp5m && (
                  <span className="text-[#20C997]">● LIVE DELTA FEED</span>
                )}
              </div>
            </div>
          </div>
          {fetchError && (
            <div className="flex items-center gap-1.5 text-[11px] text-[#F05B65] font-mono">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
              <span>{fetchError}</span>
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-3 w-full lg:w-auto justify-between lg:justify-end">
          {onSelectSymbol && (
            <div className="inline-flex items-center gap-1 p-1 rounded-lg bg-[#080E18] border border-[#23324B]">
              {['BTCUSDT', 'ETHUSDT', 'SOLUSDT'].map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => onSelectSymbol(s)}
                  className={`px-2.5 py-1 rounded text-[11px] font-mono font-semibold transition-colors cursor-pointer ${
                    symbol === s
                      ? 'bg-[#23324B] text-[#38BDF8]'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  {s.replace('USDT', '')}
                </button>
              ))}
            </div>
          )}

          {!hasProp5m && (
            <button
              type="button"
              onClick={() => void fetchLiveCandles()}
              disabled={isLoading}
              className="p-2 rounded-lg bg-[#141E30] hover:bg-[#1B283E] border border-[#23324B] text-slate-300 transition-colors cursor-pointer disabled:opacity-50"
              title="Refresh live Delta Exchange candles"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin' : ''}`} />
            </button>
          )}

          <div className="flex items-center gap-3">
            <div className="text-right">
              <div className="text-[10px] text-slate-400 uppercase tracking-wider font-semibold">
                PA Confluence
              </div>
              <div className="text-xl font-black font-mono text-[#38BDF8] leading-tight">
                {intelligence.isInsufficientData ? '—' : intelligence.confluenceScore}
                <span className="text-[11px] text-slate-500 font-normal"> /100</span>
              </div>
            </div>
            <div className="h-8 w-px bg-[#23324B]" />
            <div>{getVerdictBadge(intelligence.aiAuthorityVerdict)}</div>
          </div>
        </div>
      </div>

      {/* Navigation Tabs */}
      <div className="flex items-center gap-2 border-b border-[#23324B] pb-2.5 overflow-x-auto">
        {(
          [
            { id: 'overview', label: 'Overview & Strategy Ranking' },
            { id: 'modules', label: '9 Modules & Toggles' },
            { id: 'rankings', label: 'Signal Explanations & Rejections' },
            { id: 'audit', label: `Audit Log (${auditHistory.length})` },
          ] as const
        ).map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setActiveTab(tab.id)}
            className={`px-3.5 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
              activeTab === tab.id
                ? 'bg-[#23324B] text-[#38BDF8] border border-[#38BDF8]/40'
                : 'bg-[#0E1626] text-slate-400 border border-[#23324B] hover:text-white'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* Tab Content: Overview */}
      {activeTab === 'overview' && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          <div className="lg:col-span-2 space-y-4">
            <div className="p-4 rounded-xl bg-[#0E1626] border border-[#23324B]">
              <h3 className="text-xs font-semibold text-white uppercase tracking-wider mb-3 flex items-center gap-2">
                <Zap className="w-4 h-4 text-amber-400" />
                AI Strategy Ranking &amp; Adaptive Authority
              </h3>

              <div className="space-y-2.5">
                {intelligence.strategyRankings.map((st, idx) => (
                  <div
                    key={st.strategyName}
                    className={`p-3 rounded-lg border transition-colors flex items-center justify-between gap-3 ${
                      idx === 0 && intelligence.recommendedStrategy !== 'NO_TRADE'
                        ? 'bg-[#101925] border-[#38BDF8]/50'
                        : 'bg-[#080E18] border-[#23324B]'
                    }`}
                  >
                    <div className="space-y-0.5 min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-[11px] font-mono px-1.5 py-0.5 rounded bg-[#141E30] text-slate-300">
                          #{idx + 1}
                        </span>
                        <span className="font-bold text-white text-xs">{st.strategyName}</span>
                        {idx === 0 && intelligence.recommendedStrategy !== 'NO_TRADE' && (
                          <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-[#38BDF8]/20 text-[#38BDF8] uppercase tracking-wider">
                            Top Match
                          </span>
                        )}
                        {!st.eligible && (
                          <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-[#F05B65]/15 text-[#F05B65]">
                            Blocked
                          </span>
                        )}
                      </div>
                      <p className="text-[11px] text-slate-400">{st.reason}</p>
                    </div>
                    <div className="text-right shrink-0">
                      <div className="text-base font-mono font-bold text-[#38BDF8]">
                        {st.matchScore}%
                      </div>
                      <div className="text-[10px] text-slate-500">Match</div>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="p-4 rounded-xl bg-[#0E1626] border border-[#23324B]">
                <div className="text-[10px] text-slate-400 uppercase font-semibold mb-1.5">
                  Market Regime Detection
                </div>
                <div className="text-base font-bold text-white mb-1">
                  {intelligence.regimeState.regime}
                </div>
                <p className="text-[11px] text-slate-400">{intelligence.regimeState.description}</p>
                <div className="mt-3 flex items-center gap-4 text-xs font-mono text-slate-300">
                  <div>
                    ADX: <span className="text-[#38BDF8] font-bold">{intelligence.regimeState.adx}</span>
                  </div>
                  <div>
                    ATR%: <span className="text-[#38BDF8] font-bold">{intelligence.regimeState.atrPct}%</span>
                  </div>
                </div>
              </div>

              <div className="p-4 rounded-xl bg-[#0E1626] border border-[#23324B]">
                <div className="text-[10px] text-slate-400 uppercase font-semibold mb-1.5">
                  Multi-Timeframe Alignment (4H · 1H · 15M · 5M)
                </div>
                <div className="text-base font-bold text-white mb-1">
                  {intelligence.mtfState.alignmentScore}% Alignment
                </div>
                <div className="grid grid-cols-4 gap-2 mt-2.5 text-center text-[11px] font-mono">
                  {(
                    [
                      ['4H', intelligence.mtfState.bias4h],
                      ['1H', intelligence.mtfState.bias1h],
                      ['15M', intelligence.mtfState.bias15m],
                      ['5M', intelligence.mtfState.bias5m],
                    ] as const
                  ).map(([tf, bias]) => (
                    <div key={tf} className="p-1.5 rounded bg-[#080E18] border border-[#23324B]">
                      <div className="text-[10px] text-slate-500">{tf}</div>
                      <div
                        className={
                          bias === 'LONG'
                            ? 'text-[#20C997] font-bold'
                            : bias === 'SHORT'
                            ? 'text-[#F05B65] font-bold'
                            : 'text-slate-400'
                        }
                      >
                        {bias}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>

          <div className="p-4 rounded-xl bg-[#0E1626] border border-[#23324B] space-y-3 h-fit">
            <h3 className="text-xs font-semibold text-white uppercase tracking-wider flex items-center gap-2">
              <Layers className="w-4 h-4 text-[#38BDF8]" />
              Closed-Bar Structure Summary
            </h3>

            <div className="space-y-2 text-xs">
              <div className="p-2.5 rounded-lg bg-[#080E18] border border-[#23324B] flex items-center justify-between">
                <span className="text-slate-400">Structure Bias</span>
                <span
                  className={`font-bold font-mono ${
                    intelligence.marketStructure.trendBias === 'BULLISH'
                      ? 'text-[#20C997]'
                      : intelligence.marketStructure.trendBias === 'BEARISH'
                      ? 'text-[#F05B65]'
                      : 'text-slate-200'
                  }`}
                >
                  {intelligence.marketStructure.trendBias} ({intelligence.marketStructure.lastStructureEvent})
                </span>
              </div>
              <div className="p-2.5 rounded-lg bg-[#080E18] border border-[#23324B] flex items-center justify-between">
                <span className="text-slate-400">BOS / CHoCH Breaks</span>
                <span className="font-bold font-mono text-white">
                  {intelligence.marketStructure.bosEvents.length} / {intelligence.marketStructure.chochEvents.length}
                </span>
              </div>
              <div className="p-2.5 rounded-lg bg-[#080E18] border border-[#23324B] flex items-center justify-between">
                <span className="text-slate-400">Active FVGs (50% CE)</span>
                <span className="font-bold font-mono text-[#38BDF8]">{intelligence.fvgs.length} zones</span>
              </div>
              <div className="p-2.5 rounded-lg bg-[#080E18] border border-[#23324B] flex items-center justify-between">
                <span className="text-slate-400">Liquidity Pools / Sweeps</span>
                <span className="font-bold font-mono text-amber-400">
                  {intelligence.liquidity.length} ({intelligence.liquidity.filter((l) => l.swept).length} swept)
                </span>
              </div>
              <div className="p-2.5 rounded-lg bg-[#080E18] border border-[#23324B] flex items-center justify-between">
                <span className="text-slate-400">Order Blocks / Breakers</span>
                <span className="font-bold font-mono text-[#20C997]">
                  {intelligence.orderBlocks.filter((o) => !o.invalidated).length} OB /{' '}
                  {intelligence.orderBlocks.filter((o) => o.invalidated).length} BRK
                </span>
              </div>
              <div className="p-2.5 rounded-lg bg-[#080E18] border border-[#23324B] flex items-center justify-between">
                <span className="text-slate-400">Key S&amp;R Levels</span>
                <span className="font-bold font-mono text-slate-200">
                  {intelligence.supportResistance.map((s) => s.type).join(' · ') || '—'}
                </span>
              </div>
            </div>

            <div className="p-2.5 rounded-lg bg-[#141E30] border border-[#38BDF8]/25 text-[11px] text-slate-300 leading-relaxed">
              <span className="font-bold text-[#38BDF8]">Assist + Adaptive Guard:</span> Evaluates
              closed candles only. Cannot override hard-coded strategy rules, risk limits, Profit
              Ladder, or kill switch.
            </div>
          </div>
        </div>
      )}

      {/* Tab Content: Modules & Toggles */}
      {activeTab === 'modules' && (
        <div className="p-5 rounded-xl bg-[#0E1626] border border-[#23324B] space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-xs font-semibold text-white uppercase tracking-wider">
                9 Price Action Modules &amp; Feature Toggles
              </h3>
              <p className="text-[11px] text-slate-400 mt-0.5">
                Changes persist locally and recompute closed-bar confluence immediately.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setToggles(DEFAULT_PAM_TOGGLES)}
              className="px-3 py-1.5 rounded-lg bg-[#141E30] hover:bg-[#1B283E] border border-[#23324B] text-xs font-medium text-slate-300 flex items-center gap-1.5 cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Reset All ON
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
            {[
              { key: 'marketStructure', label: '1. Market Structure (HH, HL, LH, LL, BOS, CHoCH)' },
              { key: 'liquidity', label: '2. Liquidity (EQH, EQL, BSL, SSL, Sweeps)' },
              { key: 'fvg', label: '3. FVG (Bull/Bear FVG, 50% CE, Mitigation)' },
              { key: 'orderBlocks', label: '4. Order Blocks & Breaker Blocks' },
              { key: 'candlestickIntel', label: '5. Candlestick Intelligence (Pin Bar, Engulfing, Disp)' },
              { key: 'supportResistance', label: '6. Support & Resistance (PDH/PDL, PWH/PWL)' },
              { key: 'multiTimeframe', label: '7. Multi-Timeframe Analysis (4H, 1H, 15M, 5M)' },
              { key: 'marketRegime', label: '8. Market Regime Detection' },
              { key: 'confluenceScoring', label: '9. PA Confluence Scoring (0–100)' },
            ].map((item) => {
              const isOn = toggles[item.key as keyof PamModuleToggles];
              return (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => toggleModuleKey(item.key as keyof PamModuleToggles)}
                  className={`p-3.5 rounded-lg border text-left transition-all flex items-center justify-between gap-2 cursor-pointer ${
                    isOn
                      ? 'bg-[#080E18] border-[#38BDF8]/40'
                      : 'bg-[#080E18]/40 border-[#23324B] opacity-60'
                  }`}
                >
                  <span className="text-xs font-medium text-white">{item.label}</span>
                  <span
                    className={`w-9 h-5 rounded-full transition-colors relative p-0.5 shrink-0 ${
                      isOn ? 'bg-[#38BDF8]' : 'bg-[#23324B]'
                    }`}
                  >
                    <span
                      className={`block w-4 h-4 rounded-full bg-white transition-transform ${
                        isOn ? 'translate-x-4' : 'translate-x-0'
                      }`}
                    />
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Tab Content: Signal Explanations & Rejections */}
      {activeTab === 'rankings' && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="p-4 rounded-xl bg-[#0E1626] border border-[#23324B] space-y-3">
            <h3 className="text-xs font-semibold text-[#20C997] uppercase tracking-wider flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4" />
              Detailed Signal Explanations
            </h3>
            {intelligence.signalExplanations.length > 0 ? (
              <div className="space-y-2">
                {intelligence.signalExplanations.map((exp, idx) => (
                  <div
                    key={idx}
                    className="p-2.5 rounded-lg bg-[#080E18] border border-[#23324B] text-xs text-slate-200"
                  >
                    {exp}
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-xs text-slate-400">
                No active signal explanations for the latest closed candle.
              </p>
            )}
          </div>

          <div className="p-4 rounded-xl bg-[#0E1626] border border-[#23324B] space-y-3">
            <h3 className="text-xs font-semibold text-[#F05B65] uppercase tracking-wider flex items-center gap-2">
              <XCircle className="w-4 h-4" />
              Rejection Reasons &amp; Risk Gates
            </h3>
            {intelligence.rejectionReasons.length > 0 ? (
              <div className="space-y-2">
                {intelligence.rejectionReasons.map((rej, idx) => (
                  <div
                    key={idx}
                    className="p-2.5 rounded-lg bg-[#080E18] border border-[#F05B65]/30 text-xs text-[#F05B65]"
                  >
                    {rej}
                  </div>
                ))}
              </div>
            ) : (
              <div className="p-2.5 rounded-lg bg-[#20C997]/10 border border-[#20C997]/30 text-xs text-[#20C997]">
                All PA confluence and multi-timeframe gates passed on closed bars.
              </div>
            )}
          </div>
        </div>
      )}

      {/* Tab Content: Audit Log & PA History */}
      {activeTab === 'audit' && (
        <div className="p-4 rounded-xl bg-[#0E1626] border border-[#23324B] space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-xs font-semibold text-white uppercase tracking-wider flex items-center gap-2">
              <Info className="w-4 h-4 text-[#38BDF8]" />
              Closed-Bar Audit Log &amp; PA Signal History
            </h3>
            {auditHistory.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  setAuditHistory([]);
                  try {
                    window.localStorage.removeItem(PAM_HISTORY_STORAGE_KEY);
                  } catch {
                    // ignore
                  }
                }}
                className="text-[11px] text-slate-400 hover:text-white cursor-pointer"
              >
                Clear History
              </button>
            )}
          </div>
          <div className="max-h-72 overflow-y-auto rounded-lg bg-[#080E18] border border-[#23324B] divide-y divide-[#23324B]/60 font-mono text-[11px]">
            {auditHistory.length > 0 ? (
              auditHistory.map((entry) => (
                <div key={entry.key} className="p-2.5 flex flex-wrap items-center justify-between gap-2">
                  <div className="text-slate-200">
                    <span className="text-slate-500 mr-2">
                      [{new Date(entry.candleTime * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}]
                    </span>
                    {entry.message}
                  </div>
                  <span
                    className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                      entry.verdict === 'EXECUTE_RECOMMENDED'
                        ? 'bg-[#20C997]/15 text-[#20C997]'
                        : entry.verdict === 'NO_TRADE_CONFLICT'
                        ? 'bg-[#F05B65]/15 text-[#F05B65]'
                        : 'bg-amber-500/15 text-amber-400'
                    }`}
                  >
                    {entry.confluenceScore}/100
                  </span>
                </div>
              ))
            ) : (
              <div className="p-4 text-slate-400">
                Awaiting first live closed 5m candle snapshot to record PA history.
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

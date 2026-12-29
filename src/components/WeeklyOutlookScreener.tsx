import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  TrendingUp,
  TrendingDown,
  Minus,
  RefreshCw,
  Bell,
  ArrowUpRight,
  AlertTriangle,
  BarChart2,
} from 'lucide-react';
import type { MarketTicker } from '../types';
import {
  computeWeeklyOutlookAnalysis,
  type WeeklyOutlookSnapshot,
  type OutlookCandle,
} from '../utils/weeklyOutlookPresetEngine';
import { saveChartPresetForSymbol } from '../utils/chartPresets';
import { toDeltaExchangeSymbol } from '../utils/pairSpecs';

export const SCREENER_PAIRS = ['BTCUSD', 'ETHUSD', 'SOLUSD', 'XRPUSD'] as const;

interface WeeklyOutlookScreenerProps {
  markets: Record<string, MarketTicker>;
  selectedSymbol: string;
  onOpenPairChart: (symbol: string) => void;
  onSendNotification?: (
    title: string,
    message: string,
    type: 'INFO' | 'TRADE' | 'RISK' | 'AI'
  ) => void;
}

function fmtPrice(val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(val) || val <= 0) return '—';
  const maxFrac = val >= 100 ? 2 : val >= 1 ? 4 : 5;
  return `$${val.toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: maxFrac,
  })}`;
}

export const WeeklyOutlookScreener: React.FC<WeeklyOutlookScreenerProps> = ({
  markets,
  selectedSymbol,
  onOpenPairChart,
  onSendNotification,
}) => {
  const [snapshots, setSnapshots] = useState<Record<string, WeeklyOutlookSnapshot | null>>({});
  const [loading, setLoading] = useState<boolean>(false);
  const [lastUpdatedMs, setLastUpdatedMs] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const emittedAlertKeysRef = useRef<Set<string>>(new Set());
  const marketsRef = useRef<Record<string, MarketTicker>>(markets);
  marketsRef.current = markets;

  const loadAllPairs = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const ts = Date.now();
      const next: Record<string, WeeklyOutlookSnapshot | null> = {};
      await Promise.all(
        SCREENER_PAIRS.map(async (sym) => {
          const deltaSym = toDeltaExchangeSymbol(sym);
          const [r1d, r4h, r1h] = await Promise.all([
            fetch(`/api/delta/candles?symbol=${encodeURIComponent(deltaSym)}&resolution=1d&days=180&_ts=${ts}`, { cache: 'no-store' }),
            fetch(`/api/delta/candles?symbol=${encodeURIComponent(deltaSym)}&resolution=4h&days=45&_ts=${ts}`, { cache: 'no-store' }),
            fetch(`/api/delta/candles?symbol=${encodeURIComponent(deltaSym)}&resolution=1h&days=14&_ts=${ts}`, { cache: 'no-store' }),
          ]);
          const [j1d, j4h, j1h] = await Promise.all([
            r1d.ok ? r1d.json() : { candles: [] },
            r4h.ok ? r4h.json() : { candles: [] },
            r1h.ok ? r1h.json() : { candles: [] },
          ]);
          const c1d: OutlookCandle[] = Array.isArray(j1d?.candles) ? j1d.candles : [];
          const c4h: OutlookCandle[] = Array.isArray(j4h?.candles) ? j4h.candles : [];
          const c1h: OutlookCandle[] = Array.isArray(j1h?.candles) ? j1h.candles : [];
          const currentMarkets = marketsRef.current;
          const liveTicker =
            currentMarkets[sym] ||
            currentMarkets[`${sym.replace('USD', '/USD')}`] ||
            Object.values(currentMarkets).find(
              (m) => m.symbol.replace(/[^A-Z0-9]/gi, '').toUpperCase() === sym
            );
          const livePx =
            liveTicker && Number(liveTicker.markPrice) > 0 ? Number(liveTicker.markPrice) : null;
          next[sym] = computeWeeklyOutlookAnalysis({
            symbol: sym,
            candles1d: c1d,
            candles4h: c4h,
            candles1h: c1h,
            livePrice: livePx,
            excludeForming: true,
          });
        })
      );

      setSnapshots(next);
      setLastUpdatedMs(Date.now());

      // Deduplicated push of approaching-level & confirmed-close breakout alerts
      if (onSendNotification) {
        for (const sym of SCREENER_PAIRS) {
          const snap = next[sym];
          if (!snap) continue;
          for (const al of snap.alerts) {
            const key = `${sym}:${al.id}`;
            if (emittedAlertKeysRef.current.has(key)) continue;
            emittedAlertKeysRef.current.add(key);
            const isBreak = al.severity === 'BROKEN_ABOVE' || al.severity === 'BROKEN_BELOW';
            onSendNotification(
              `${sym} · ${isBreak ? 'Confirmed Close Breakout' : 'Approaching Weekly Level'}`,
              al.message,
              'INFO'
            );
          }
        }
      }
    } catch (err: any) {
      setError(err?.message || 'Unable to load multi-pair Weekly Outlook data.');
    } finally {
      setLoading(false);
    }
  }, [onSendNotification]);

  useEffect(() => {
    loadAllPairs();
    const timer = window.setInterval(loadAllPairs, 5 * 60_000);
    return () => window.clearInterval(timer);
    // Load on mount and every 5 minutes without re-triggering on every tick
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const allAlerts = SCREENER_PAIRS.flatMap((sym) =>
    (snapshots[sym]?.alerts || []).map((al) => ({ sym, ...al }))
  );

  return (
    <div data-testid="weekly-outlook-screener" className="space-y-4 font-mono min-w-0">
      {/* Header */}
      <div className="panel-delta p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-0.5 min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <BarChart2 className="w-4 h-4 text-[#38BDF8] shrink-0" />
            <h2 className="text-sm font-bold text-[#F8FAFC]">
              Next Week Outlook Multi-Pair Screener
            </h2>
            <span className="px-2 py-0.5 rounded bg-[#141E30] border border-[#23324B] text-[10px] text-[#38BDF8]">
              Visual Only · Scenario Based
            </span>
          </div>
          <p className="text-[11px] text-[#94A3B8] font-sans">
            Independent completed 1D / 4H / 1H analysis for BTCUSD, ETHUSD, SOLUSD &amp; XRPUSD — does not alter strategy selection, sizing, or execution.
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0 text-[11px] text-[#94A3B8]">
          {lastUpdatedMs && (
            <span className="hidden sm:inline">
              Updated {new Date(lastUpdatedMs).toLocaleTimeString()}
            </span>
          )}
          <button
            type="button"
            onClick={loadAllPairs}
            disabled={loading}
            className="btn-delta-sm btn-secondary inline-flex items-center gap-1.5 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>{loading ? 'Refreshing…' : 'Refresh All'}</span>
          </button>
        </div>
      </div>

      {error && (
        <div className="p-3 rounded-lg bg-[#7F1D1D]/20 border border-[#F87171]/40 text-xs text-[#F87171] flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* Live Alerts Summary Strip */}
      {allAlerts.length > 0 && (
        <div className="panel-delta p-3 space-y-2 border border-[#F59E0B]/35">
          <div className="flex items-center gap-1.5 text-[11px] font-bold text-[#F59E0B]">
            <Bell className="w-3.5 h-3.5 shrink-0" />
            <span>Active Approaching &amp; Confirmed Breakout Alerts ({allAlerts.length})</span>
          </div>
          <div className="flex flex-wrap gap-1.5 text-[10px]">
            {allAlerts.slice(0, 8).map((al) => (
              <span
                key={`${al.sym}-${al.id}`}
                className={`px-2 py-0.5 rounded border bg-[#060B14] ${
                  al.severity === 'BROKEN_ABOVE'
                    ? 'border-[#10B981]/40 text-[#10B981]'
                    : al.severity === 'BROKEN_BELOW'
                    ? 'border-[#F87171]/40 text-[#F87171]'
                    : 'border-[#F59E0B]/40 text-[#FBBF24]'
                }`}
              >
                <strong>{al.sym}</strong>: {al.message}
              </span>
            ))}
          </div>
        </div>
      )}

      {/* Multi-Pair Screener Table */}
      <div className="panel-delta overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs tabular-nums">
            <thead className="bg-[#060B14] text-[#94A3B8] border-b border-[#23324B] text-[10.5px] uppercase">
              <tr>
                <th className="py-2.5 px-3">Pair</th>
                <th className="py-2.5 px-3 text-right">Price</th>
                <th className="py-2.5 px-3">Structure Bias</th>
                <th className="py-2.5 px-3 text-right">Nearest S1 / R1</th>
                <th className="py-2.5 px-3 text-right hidden md:table-cell">PWL / PP / PWH</th>
                <th className="py-2.5 px-3 text-right hidden lg:table-cell">Bull / Bear Trigger</th>
                <th className="py-2.5 px-3">Alerts</th>
                <th className="py-2.5 px-3 text-right">Chart</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#23324B]/70">
              {SCREENER_PAIRS.map((sym) => {
                const snap = snapshots[sym];
                const isSelected = selectedSymbol.replace(/[^A-Z0-9]/gi, '').toUpperCase() === sym;
                const sup1 = snap?.supportZones[0]?.mid ?? null;
                const res1 = snap?.resistanceZones[0]?.mid ?? null;
                const wp = snap?.weeklyPivots ?? null;

                return (
                  <tr
                    key={sym}
                    className={`hover:bg-[#141E30]/60 transition-colors ${isSelected ? 'bg-[#141E30]/35' : ''}`}
                  >
                    <td className="py-3 px-3 font-bold text-[#F8FAFC] whitespace-nowrap">
                      {sym}
                      {snap && (
                        <div className="text-[9.5px] font-normal text-[#64748B]">
                          {snap.primaryTimeframe} · {snap.trendlines.length} TL
                        </div>
                      )}
                    </td>

                    <td className="py-3 px-3 text-right text-[#E2E8F0] font-semibold whitespace-nowrap">
                      {snap ? fmtPrice(snap.currentPrice) : loading ? '…' : '—'}
                    </td>

                    <td className="py-3 px-3 whitespace-nowrap">
                      {snap ? (
                        <span
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded border text-[10px] font-bold ${
                            snap.trendBias === 'BULLISH'
                              ? 'bg-[#064E3B]/25 border-[#10B981]/40 text-[#10B981]'
                              : snap.trendBias === 'BEARISH'
                              ? 'bg-[#7F1D1D]/25 border-[#F87171]/40 text-[#F87171]'
                              : 'bg-[#060B14] border-[#23324B] text-[#F59E0B]'
                          }`}
                        >
                          {snap.trendBias === 'BULLISH' ? (
                            <TrendingUp className="w-3 h-3" />
                          ) : snap.trendBias === 'BEARISH' ? (
                            <TrendingDown className="w-3 h-3" />
                          ) : (
                            <Minus className="w-3 h-3" />
                          )}
                          {snap.trendBias}
                        </span>
                      ) : (
                        <span className="text-[#64748B]">—</span>
                      )}
                    </td>

                    <td className="py-3 px-3 text-right whitespace-nowrap text-[11px]">
                      <div className="text-[#10B981]">{fmtPrice(sup1)}</div>
                      <div className="text-[#F87171]">{fmtPrice(res1)}</div>
                    </td>

                    <td className="py-3 px-3 text-right hidden md:table-cell whitespace-nowrap text-[10.5px] text-[#94A3B8]">
                      {wp ? (
                        <>
                          <div>
                            <span className="text-[#60A5FA]">{fmtPrice(wp.pwl)}</span>
                            <span className="text-[#475569] mx-1">/</span>
                            <span className="text-[#38BDF8] font-bold">{fmtPrice(wp.pp)}</span>
                            <span className="text-[#475569] mx-1">/</span>
                            <span className="text-[#60A5FA]">{fmtPrice(wp.pwh)}</span>
                          </div>
                          <div className="text-[9.5px] text-[#64748B]">
                            {wp.weekStartIso}→{wp.weekEndIso}
                          </div>
                        </>
                      ) : (
                        '—'
                      )}
                    </td>

                    <td className="py-3 px-3 text-right hidden lg:table-cell whitespace-nowrap text-[10.5px]">
                      {snap ? (
                        <>
                          <div className="text-[#10B981]">
                            ↑ {fmtPrice(snap.scenarios.bullish.triggerLevel)}
                            <span className="text-[#64748B] ml-1">({snap.scenarios.bullish.evidenceStrength})</span>
                          </div>
                          <div className="text-[#F87171]">
                            ↓ {fmtPrice(snap.scenarios.bearish.triggerLevel)}
                            <span className="text-[#64748B] ml-1">({snap.scenarios.bearish.evidenceStrength})</span>
                          </div>
                        </>
                      ) : (
                        '—'
                      )}
                    </td>

                    <td className="py-3 px-3 whitespace-nowrap text-[10.5px]">
                      {snap && snap.alerts.length > 0 ? (
                        <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[#060B14] border border-[#F59E0B]/40 text-[#FBBF24]">
                          <Bell className="w-3 h-3" />
                          {snap.alerts.length}
                        </span>
                      ) : (
                        <span className="text-[#64748B]">Clear</span>
                      )}
                    </td>

                    <td className="py-3 px-3 text-right whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => {
                          saveChartPresetForSymbol(sym, 'TREND_SR_WEEKLY_OUTLOOK');
                          onOpenPairChart(sym);
                        }}
                        className="btn-card-action px-2.5 py-1 text-[11px] inline-flex items-center gap-1 cursor-pointer"
                      >
                        <span>Open Chart</span>
                        <ArrowUpRight className="w-3 h-3" />
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* Honest Disclaimer */}
      <div className="flex items-start gap-1.5 text-[10px] text-[#64748B] px-1">
        <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-[1px] text-[#F59E0B]/70" />
        <span>
          Scenario-based analysis computed strictly from completed 1D/4H/1H candles — not a guaranteed prediction. Approaching and breakout alerts are informational only and do not trigger automated orders.
        </span>
      </div>
    </div>
  );
};

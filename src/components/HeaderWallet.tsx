import React, { useState, useEffect, useRef, useCallback } from 'react';
import { PortalPopover } from './PortalPopover';
import {
  Wallet,
  RefreshCw,
  Settings,
  ArrowUpRight,
  AlertTriangle,
  Key,
  ChevronDown,
  ShieldAlert,
  Layers,
  Plus,
  RotateCcw,
} from 'lucide-react';
import { PortfolioData, Position, TradingMode } from '../types';
import { usePortfolio } from '../context/PortfolioContext';
import { formatDiagnosticBadgeAndMessage } from '../services/deltaExchangeService';
import { getPnlSentiment, getPnlColorClass } from '../utils/formatters';

interface HeaderWalletProps {
  tradingMode: TradingMode;
  isLiveApiAuthenticated: boolean;
  isCheckingAuth?: boolean;
  portfolio?: PortfolioData;
  positions?: Position[];
  currency?: 'USD' | 'INR';
  toggleCurrency?: () => void;
  onChangeCurrency?: (next: 'USD' | 'INR') => void;
  currencyPrefix?: string;
  exchangeRate?: number;
  openSettings: () => void;
  onNavigatePositions?: () => void;
  onRefreshWallet?: () => Promise<any> | void;
  onTopUpPaperWallet?: (amountUsd: number, mode?: 'ADD' | 'RESET') => void;
  onResetPaperData?: () => Promise<void> | void;
}

export const HeaderWallet: React.FC<HeaderWalletProps> = React.memo(({
  tradingMode,
  isLiveApiAuthenticated,
  isCheckingAuth = false,
  portfolio,
  positions,
  currency: propCurrency,
  toggleCurrency,
  onChangeCurrency,
  openSettings,
  onNavigatePositions,
  onRefreshWallet,
  onTopUpPaperWallet,
  onResetPaperData,
}) => {
  const portfolioCtx = usePortfolio();
  const [localCurrency, setLocalCurrency] = useState<'USD' | 'INR'>(propCurrency || 'USD');
  const [isOpen, setIsOpen] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);

  useEffect(() => {
    if (propCurrency) {
      setLocalCurrency(propCurrency);
    }
  }, [propCurrency]);

  const activeCurrency: 'USD' | 'INR' = propCurrency || localCurrency;
  const usdInrRate = portfolioCtx.usdInrRate || 85;
  const activePrefix = activeCurrency === 'INR' ? '₹' : '$';
  const activeRate = activeCurrency === 'INR' ? usdInrRate : 1;

  const setWalletCurrency = useCallback(
    (next: 'USD' | 'INR') => {
      setLocalCurrency(next);
      if (onChangeCurrency) {
        onChangeCurrency(next);
      } else if (toggleCurrency && next !== propCurrency) {
        toggleCurrency();
      }
    },
    [onChangeCurrency, toggleCurrency, propCurrency]
  );

  const handleToggleCurrency = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation();
      const next: 'USD' | 'INR' = activeCurrency === 'USD' ? 'INR' : 'USD';
      setWalletCurrency(next);
    },
    [activeCurrency, setWalletCurrency]
  );

  const buttonRef = useRef<HTMLButtonElement | null>(null);

  const isLiveUnverified = tradingMode === 'LIVE' && !isCheckingAuth && !isLiveApiAuthenticated;

  const effectivePositions: Position[] = isLiveUnverified
    ? []
    : positions ?? portfolioCtx.positions ?? [];

  const computedOpenPositionValueUsd = effectivePositions.reduce(
    (acc, p) =>
      acc +
      (Number.isFinite(p.notionalUsd) && (p.notionalUsd || 0) > 0
        ? (p.notionalUsd as number)
        : Math.abs((p.size || 0) * (p.markPrice || p.entryPrice || 0))),
    0
  );

  const computedPositionsMarginUsd = effectivePositions.reduce(
    (acc, p) => acc + (p.margin || 0),
    0
  );

  const computedPositionsUpnlUsd = effectivePositions.reduce(
    (acc, p) => acc + (p.unrealized_pnl ?? p.unrealisedPnl ?? 0),
    0
  );

  const totalEquityUsd = isLiveUnverified
    ? 0
    : portfolio?.totalEquity ?? portfolioCtx.totalEquity ?? 0;
  const availableMarginUsd = isLiveUnverified
    ? 0
    : portfolio?.availableMargin ??
      portfolio?.availableBalance ??
      portfolioCtx.availableMargin ??
      portfolioCtx.availableBalance ??
      0;
  const marginUsedUsd = isLiveUnverified
    ? 0
    : Math.max(
        portfolio?.marginUsed ?? portfolioCtx.marginUsed ?? 0,
        +computedPositionsMarginUsd.toFixed(2)
      );
  const unrealisedPnlUsd = isLiveUnverified
    ? 0
    : effectivePositions.length > 0
    ? +computedPositionsUpnlUsd.toFixed(4)
    : portfolio?.unrealisedPnlTotal ?? portfolioCtx.totalPortfolioUnrealizedPnlUsd ?? 0;

  const openPositionValueUsd = isLiveUnverified
    ? 0
    : effectivePositions.length > 0
    ? +computedOpenPositionValueUsd.toFixed(2)
    : portfolio?.openPositionValueUsd ?? portfolioCtx.openPositionValueUsd ?? 0;

  const walletCashBalanceUsd = isLiveUnverified
    ? 0
    : portfolio?.walletBalance ??
      portfolioCtx.walletBalance ??
      +(totalEquityUsd - unrealisedPnlUsd).toFixed(2);

  const activePositionsCount = effectivePositions.length;
  const walletBalances = tradingMode === 'LIVE' ? portfolioCtx.walletBalances : [];
  const rawDiagnosticError =
    tradingMode === 'LIVE' && !isCheckingAuth && isLiveApiAuthenticated
      ? portfolio?.walletDiagnosticError ?? portfolioCtx.walletDiagnosticError ?? null
      : null;
  const diagnosticError =
    rawDiagnosticError &&
    rawDiagnosticError.code === 'MISSING_API_CREDENTIALS' &&
    isLiveApiAuthenticated
      ? null
      : rawDiagnosticError;
  const formattedDiag = diagnosticError
    ? formatDiagnosticBadgeAndMessage(diagnosticError.code, diagnosticError.message)
    : null;

  const marginUtilizationPct =
    totalEquityUsd > 0 ? Math.min(100, Math.max(0, (marginUsedUsd / totalEquityUsd) * 100)) : 0;


  const handleManualRefresh = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (isRefreshing || portfolioCtx.isSyncingLive) return;
    setIsRefreshing(true);
    try {
      if (onRefreshWallet) {
        await onRefreshWallet();
      }
      if (portfolioCtx.syncNow) {
        await portfolioCtx.syncNow();
      } else if (!onRefreshWallet && tradingMode === 'LIVE') {
        await portfolioCtx.refreshLiveWalletAndPositions(null, { forceRefresh: true });
      }
    } finally {
      setTimeout(() => setIsRefreshing(false), 350);
    }
  };

  const formattedPrimaryEquity = `${activePrefix}${(totalEquityUsd * activeRate).toLocaleString(
    undefined,
    {
      minimumFractionDigits: activeCurrency === 'INR' ? 0 : 2,
      maximumFractionDigits: 2,
    }
  )}`;

  const formattedSecondaryEquity =
    activeCurrency === 'INR'
      ? `$${totalEquityUsd.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} USD`
      : `₹${(totalEquityUsd * usdInrRate).toLocaleString(undefined, { maximumFractionDigits: 0 })} INR`;

  const formattedPrimaryAvail = `${activePrefix}${(availableMarginUsd * activeRate).toLocaleString(
    undefined,
    {
      minimumFractionDigits: activeCurrency === 'INR' ? 0 : 2,
      maximumFractionDigits: 2,
    }
  )}`;

  const formattedSecondaryAvail =
    activeCurrency === 'INR'
      ? `$${availableMarginUsd.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
      : `₹${(availableMarginUsd * usdInrRate).toLocaleString(undefined, { maximumFractionDigits: 0 })}`;

  const formattedPositionValue = `${activePrefix}${(openPositionValueUsd * activeRate).toLocaleString(
    undefined,
    {
      minimumFractionDigits: activeCurrency === 'INR' ? 0 : 2,
      maximumFractionDigits: 2,
    }
  )}`;

  return (
    <>
      <div
        className={`h-7 px-2.5 rounded border transition-all inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 select-none ${
          isLiveUnverified
            ? 'bg-[#0E1626] border-[#F59E0B]/45 text-[#F59E0B]'
            : diagnosticError
            ? 'bg-[#0E1626] border-[#23324B] text-[#F87171]'
            : tradingMode === 'LIVE'
            ? 'bg-[#141E30] border-[#10B981]/45 text-[#E2E8F0]'
            : 'bg-[#141E30] border-[#F59E0B]/40 text-[#E2E8F0]'
        }`}
      >
        {/* Main Wallet Popover Trigger */}
        <button
          ref={buttonRef}
          type="button"
          onClick={() => setIsOpen((prev) => !prev)}
          aria-expanded={isOpen}
          aria-haspopup="dialog"
          title={
            isLiveUnverified
              ? 'Live Wallet Inactive — Connect your Delta Exchange API Key & Secret in Settings.'
              : formattedDiag
              ? `Wallet Sync Diagnostic (${formattedDiag.label}) — Click for details`
              : `Wallet (${activeCurrency}) · Equity: ${formattedPrimaryEquity} · Position Value: ${formattedPositionValue} · Avail Margin: ${formattedPrimaryAvail}`
          }
          className="h-full inline-flex items-center gap-1.5 cursor-pointer focus:outline-none shrink-0"
        >
          <span className="text-[11px] font-medium text-[#94A3B8] leading-none">
            Wallet
          </span>
          <span className="font-mono tabular-nums text-[12px] font-bold text-[#E2E8F0] leading-none whitespace-nowrap">
            {formattedPrimaryEquity}
          </span>
          {activePositionsCount > 0 && (() => {
            const walletUpnlSentiment = getPnlSentiment(unrealisedPnlUsd);
            return (
              <span
                className="hidden sm:inline-flex items-center gap-1 h-[18px] px-1.5 rounded bg-[#060B14] border border-[#23324B] font-mono tabular-nums text-[10px] leading-none font-semibold"
              >
                <span className="text-[#94A3B8]">{activePositionsCount}P</span>
                <span className={walletUpnlSentiment.colorClass}>
                  {walletUpnlSentiment.prefix}
                  {activePrefix}
                  {Math.abs(unrealisedPnlUsd * activeRate).toLocaleString(undefined, {
                    minimumFractionDigits: activeCurrency === 'INR' ? 0 : 2,
                    maximumFractionDigits: 2,
                  })}
                </span>
              </span>
            );
          })()}
        </button>
      </div>

      <PortalPopover
        isOpen={isOpen}
        onClose={() => setIsOpen(false)}
        triggerRef={buttonRef}
        align="right"
        role="dialog"
        ariaLabel="Account Wallet Overview"
        className="w-[min(370px,calc(100vw-16px))] panel-delta panel-delta-body text-[#E2E8F0]"
      >
          {/* Header Row with Segmented USD / INR Toggle */}
          <div className="flex items-center justify-between gap-2 pb-3 border-b border-[#23324B]">
            <div className="flex items-center gap-2 min-w-0">
              <div
                className={`w-8 h-8 rounded-md border flex items-center justify-center shrink-0 ${
                  tradingMode === 'LIVE'
                    ? 'bg-[#10B981]/15 border-[#10B981]/45 text-[#10B981]'
                    : 'bg-[#F59E0B]/15 border-[#F59E0B]/45 text-[#F59E0B]'
                }`}
              >
                <Wallet className="w-4 h-4" />
              </div>
              <div className="min-w-0">
                <div className="text-xs font-bold text-[#E2E8F0] tracking-tight truncate">
                  {tradingMode === 'LIVE' ? 'Delta India Live Wallet' : 'Paper Trading Wallet'}
                </div>
                <div className="text-[10.5px] text-[#94A3B8] font-mono truncate">
                  1 USD = ₹{usdInrRate.toFixed(2)} INR · Synced with Open Positions
                </div>
              </div>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              {/* Segmented USD / INR Toggle in Popover */}
              <div className="flex items-center p-0.5 rounded-md bg-[#060B14] border border-[#23324B] text-[10.5px] font-mono font-bold">
                <button
                  type="button"
                  onClick={() => setWalletCurrency('USD')}
                  className={`px-2 py-1 rounded transition cursor-pointer ${
                    activeCurrency === 'USD'
                      ? 'bg-[#1B283E] text-[#38BDF8] border border-[#38BDF8]/50'
                      : 'text-[#94A3B8] hover:text-[#E2E8F0]'
                  }`}
                >
                  $ USD
                </button>
                <button
                  type="button"
                  onClick={() => setWalletCurrency('INR')}
                  className={`px-2 py-1 rounded transition cursor-pointer ${
                    activeCurrency === 'INR'
                      ? 'bg-[#0E1626] text-[#10B981] border border-[#23324B]'
                      : 'text-[#94A3B8] hover:text-[#E2E8F0]'
                  }`}
                >
                  ₹ INR
                </button>
              </div>

              {tradingMode === 'LIVE' && isLiveApiAuthenticated && (
                <button
                  type="button"
                  onClick={handleManualRefresh}
                  disabled={isRefreshing || portfolioCtx.isSyncingLive}
                  title="Sync Now: Refresh Delta India Wallet & Positions"
                  className="px-2 py-1 rounded-md bg-[#141E30] hover:bg-[#1B283E] border border-[#23324B] text-[10.5px] font-mono font-bold text-[#38BDF8] flex items-center gap-1 transition cursor-pointer shrink-0 disabled:opacity-50"
                >
                  <RefreshCw className={`w-3 h-3 ${isRefreshing || portfolioCtx.isSyncingLive ? 'animate-spin' : ''}`} />
                  <span>Sync Now</span>
                </button>
              )}
            </div>
          </div>

          {/* Primary Balance Card */}
          <div className="mt-3 bg-[#141E30] border border-[#23324B] rounded-md p-3 space-y-2.5">
            <div className="flex items-baseline justify-between gap-2">
              <div>
                <div className="text-[10.5px] uppercase tracking-wider text-[#94A3B8] font-medium">
                  Total Equity ({activeCurrency})
                </div>
                <div className="text-xl font-extrabold font-mono tabular-nums text-[#E2E8F0] mt-0.5">
                  {formattedPrimaryEquity}
                </div>
                <div className="text-[10.5px] font-mono tabular-nums text-[#94A3B8]">
                  ≈ {formattedSecondaryEquity}
                </div>
              </div>
              <div className="text-right">
                <div className="text-[10.5px] uppercase tracking-wider text-[#94A3B8] font-medium">
                  Avail. Margin
                </div>
                <div className="text-sm font-bold font-mono tabular-nums text-[#10B981] mt-0.5">
                  {formattedPrimaryAvail}
                </div>
                <div className="text-[10px] font-mono tabular-nums text-[#94A3B8]">
                  ≈ {formattedSecondaryAvail}
                </div>
              </div>
            </div>

            {/* Cash Balance & Open Position Notional Value Sync Row */}
            <div className="pt-2 border-t border-[#23324B] grid grid-cols-2 gap-2 text-[10.5px] font-mono tabular-nums">
              <div className="bg-[#060B14] border border-[#23324B] rounded-md px-2.5 py-1.5">
                <div className="text-[9.5px] uppercase tracking-wider text-[#94A3B8]">
                  Wallet Cash
                </div>
                <div className="font-bold text-[#E2E8F0] mt-0.5">
                  {activePrefix}
                  {(walletCashBalanceUsd * activeRate).toLocaleString(undefined, {
                    minimumFractionDigits: 2,
                    maximumFractionDigits: 2,
                  })}
                </div>
              </div>
              <div className="bg-[#060B14] border border-[#23324B] rounded-md px-2.5 py-1.5 text-right">
                <div className="text-[9.5px] uppercase tracking-wider text-[#38BDF8]">
                  Open Pos. Value ({activePositionsCount})
                </div>
                <div className="font-bold text-[#38BDF8] mt-0.5">{formattedPositionValue}</div>
              </div>
            </div>

            {/* Margin Utilization Bar */}
            <div className="pt-2 border-t border-[#23324B] space-y-1">
              <div className="flex items-center justify-between text-[10.5px] font-mono tabular-nums">
                <span className="text-[#94A3B8]">
                  Margin Used:{' '}
                  <strong className="text-[#E2E8F0]">
                    {activePrefix}
                    {(marginUsedUsd * activeRate).toLocaleString(undefined, {
                      minimumFractionDigits: 2,
                      maximumFractionDigits: 2,
                    })}
                  </strong>
                </span>
                {(() => {
                  const popUpnlSentiment = getPnlSentiment(unrealisedPnlUsd);
                  return (
                    <span className={`font-semibold tabular-nums ${popUpnlSentiment.colorClass}`}>
                      UPNL: {popUpnlSentiment.prefix}
                      {activePrefix}
                      {Math.abs(unrealisedPnlUsd * activeRate).toLocaleString(undefined, {
                        minimumFractionDigits: 2,
                        maximumFractionDigits: 2,
                      })}
                    </span>
                  );
                })()}
              </div>
              <div className="w-full h-1.5 bg-[#060B14] rounded-full overflow-hidden">
                <div
                  className="h-full bg-[#38BDF8] transition-all duration-200"
                  style={{ width: `${marginUtilizationPct}%` }}
                />
              </div>
            </div>
          </div>

          {/* Live Open Positions Breakdown Synced with Wallet */}
          {effectivePositions.length > 0 && (
            <div className="mt-2.5 bg-[#060B14] border border-[#23324B] rounded-md p-2.5 space-y-1.5">
              <div className="flex items-center justify-between text-[10px] uppercase tracking-wider text-[#38BDF8] font-semibold">
                <span>Open Positions Sync ({effectivePositions.length})</span>
                <span className="font-mono text-[#94A3B8]">
                  Val: {formattedPositionValue}
                </span>
              </div>
              <div className="divide-y divide-[#23324B] max-h-36 overflow-y-auto pr-0.5">
                {effectivePositions.slice(0, 4).map((pos) => {
                  const posNotionalUsd =
                    Number.isFinite(pos.notionalUsd) && (pos.notionalUsd || 0) > 0
                      ? (pos.notionalUsd as number)
                      : Math.abs((pos.size || 0) * (pos.markPrice || pos.entryPrice || 0));
                  const posUpnl = pos.unrealisedPnl || 0;
                  return (
                    <div
                      key={pos.id}
                      className="py-1.5 flex items-center justify-between text-[11px] font-mono tabular-nums gap-2"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span className="font-bold text-[#E2E8F0]">{pos.symbol}</span>
                          <span
                            className={`text-[9.5px] font-bold px-1 py-0.2 rounded ${
                              pos.side === 'LONG'
                                ? 'bg-[#0E1626] text-[#10B981]'
                                : 'bg-[#0E1626] text-[#F87171]'
                            }`}
                          >
                            {pos.side} {pos.leverage}x
                          </span>
                        </div>
                        <div className="text-[10px] text-[#94A3B8] truncate">
                          Size: {pos.size}
                          {pos.contracts ? ` (${pos.contracts} cont)` : ''} · Val:{' '}
                          {activePrefix}
                          {(posNotionalUsd * activeRate).toLocaleString(undefined, {
                            maximumFractionDigits: 2,
                          })}
                        </div>
                      </div>
                      <div className="text-right shrink-0">
                        <div className={`font-bold tabular-nums ${getPnlColorClass(posUpnl)}`}>
                          {getPnlSentiment(posUpnl).prefix}
                          {activePrefix}
                          {Math.abs(posUpnl * activeRate).toLocaleString(undefined, {
                            minimumFractionDigits: 2,
                            maximumFractionDigits: 2,
                          })}
                        </div>
                        <div className="text-[9.5px] text-[#94A3B8]">
                          Mgn: {activePrefix}
                          {((pos.margin || 0) * activeRate).toLocaleString(undefined, {
                            maximumFractionDigits: 2,
                          })}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Paper Mode Quick Top-Up / Reset Controls */}
          {tradingMode === 'PAPER' && onTopUpPaperWallet && (
            <div className="mt-2.5 bg-[#060B14] border border-[#23324B] rounded-md p-2.5 space-y-1.5">
              <div className="flex items-center justify-between text-[10px] uppercase tracking-wider text-[#94A3B8] font-semibold">
                <span>Paper Capital Controls</span>
                <span className="font-mono text-[#38BDF8]">Instant Demo Top-Up</span>
              </div>
              <div className="grid grid-cols-3 gap-1.5">
                <button
                  type="button"
                  onClick={() => onTopUpPaperWallet(500, 'ADD')}
                  className="btn-delta-sm btn-toggle-active font-mono"
                >
                  <Plus className="w-3 h-3" />
                  <span>{activeCurrency === 'INR' ? '₹42,500' : '$500'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => onTopUpPaperWallet(1000, 'ADD')}
                  className="btn-delta-sm btn-toggle-active font-mono"
                >
                  <Plus className="w-3 h-3" />
                  <span>{activeCurrency === 'INR' ? '₹85,000' : '$1,000'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => onTopUpPaperWallet(1000, 'RESET')}
                  title="Reset Paper Equity to $1,000.00 (₹85,000)"
                  className="btn-delta-sm btn-secondary font-mono"
                >
                  <RotateCcw className="w-3 h-3" />
                  <span>Reset</span>
                </button>
              </div>
              {onResetPaperData && (
                <button
                  type="button"
                  onClick={() => {
                    void onResetPaperData();
                    setIsOpen(false);
                  }}
                  title="Clears all Paper trade history, Paper positions, Paper options legs, Paper audit logs, counters, and cooldowns. Live data is never touched."
                  className="w-full mt-1.5 h-7 px-2.5 rounded border border-[#F59E0B]/40 bg-[#F59E0B]/10 hover:bg-[#F59E0B]/20 text-[#FCD34D] text-[10.5px] font-semibold font-mono inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                >
                  <RotateCcw className="w-3 h-3 shrink-0" />
                  <span>Reset Paper Data (Live Untouched)</span>
                </button>
              )}
            </div>
          )}

          {/* Live Asset Breakdown */}
          {tradingMode === 'LIVE' && isLiveApiAuthenticated && walletBalances.length > 0 && (
            <div className="mt-2.5 bg-[#060B14] border border-[#23324B] rounded-md p-2.5 space-y-1.5">
              <div className="flex items-center justify-between text-[10px] uppercase tracking-wider text-[#94A3B8] font-semibold">
                <span>Exchange Asset Breakdown</span>
                <span className="font-mono text-[#94A3B8]">1 USD = ₹{usdInrRate}</span>
              </div>
              <div className="divide-y divide-[#23324B]">
                {walletBalances.slice(0, 4).map((row) => (
                  <div
                    key={row.assetSymbol}
                    className="py-1 flex items-center justify-between text-[11px] font-mono tabular-nums"
                  >
                    <span className="font-bold text-[#E2E8F0]">{row.assetSymbol}</span>
                    <div className="text-right">
                      <span className="text-[#E2E8F0] font-semibold">
                        {row.assetSymbol === 'INR'
                          ? `₹${row.availableBalance.toLocaleString(undefined, { maximumFractionDigits: 2 })}`
                          : row.availableBalance.toLocaleString(undefined, { maximumFractionDigits: 4 })}
                      </span>
                      <span className="text-[#94A3B8] ml-1.5 text-[10px]">
                        ({activeCurrency === 'INR'
                          ? `₹${(row.availableMarginUsd * usdInrRate).toFixed(0)}`
                          : `$${row.availableMarginUsd.toFixed(2)}`})
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Unverified Keys or Upstream Diagnostic Alert */}
          {isLiveUnverified ? (
            <div className="mt-2.5 p-2.5 rounded-md bg-[#0E1626] border border-[#23324B] text-[11px] text-[#F59E0B] flex items-start gap-2">
              <AlertTriangle className="w-3.5 h-3.5 text-[#F59E0B] shrink-0 mt-0.5" />
              <div className="flex-1 min-w-0">
                <div className="font-bold text-[#F59E0B]">API KEY REQUIRED</div>
                <p className="text-[#F59E0B]/90 text-[10.5px] leading-snug mt-0.5">
                  Connect your Delta Exchange API Key &amp; Secret in Settings.
                </p>
              </div>
            </div>
          ) : formattedDiag ? (
            <div className="mt-2.5 p-2.5 rounded-md bg-[#0E1626] border border-[#23324B] text-[11px] text-[#F87171] flex items-start gap-2">
              <ShieldAlert className="w-3.5 h-3.5 text-[#F87171] shrink-0 mt-0.5" />
              <div className="flex-1 min-w-0">
                <div className="font-bold text-[#F87171]">{formattedDiag.label}</div>
                <p className="text-[#F87171]/90 text-[10.5px] leading-snug mt-0.5 break-words">
                  {formattedDiag.message}
                </p>
              </div>
            </div>
          ) : null}

          {/* Footer Quick Actions */}
          <div className="mt-3 pt-2.5 border-t border-[#23324B] grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => {
                setIsOpen(false);
                if (onNavigatePositions) onNavigatePositions();
              }}
              className="btn-delta btn-secondary"
            >
              <Layers className="w-3.5 h-3.5 text-[#38BDF8] shrink-0" />
              <span>Positions ({activePositionsCount})</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setIsOpen(false);
                openSettings();
              }}
              className="btn-delta btn-toggle-active"
            >
              {isLiveUnverified ? (
                <>
                  <Key className="w-3.5 h-3.5 text-[#F59E0B] shrink-0" />
                  <span>Connect Keys</span>
                </>
              ) : (
                <>
                  <Settings className="w-3.5 h-3.5 text-[#38BDF8] shrink-0" />
                  <span>API & Keys</span>
                  <ArrowUpRight className="w-3 h-3 text-[#38BDF8] shrink-0" />
                </>
              )}
            </button>
          </div>
      </PortalPopover>
    </>
  );
});

import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { TradingMode, NewsSentimentRadarData, Position, PortfolioData, AiTradeCardData, UpcomingHighImpactEvent } from '../types';
import { NewsSentimentRadarPill } from './NewsSentimentRadarPill';
import { HeaderWallet } from './HeaderWallet';
import { PortalPopover } from './PortalPopover';
import { PerpetualPairSelector } from './PerpetualPairSelector';
import { PWAInstallButton } from './PWAInstallButton';
import { 
  Bell, 
  Flame, 
  Zap, 
  Lock, 
  AlertTriangle, 
  Menu,
  ChevronRight,
  ChevronDown,
  Check,
  PanelLeftClose,
  PanelLeftOpen,
  Smartphone,
  ExternalLink,
  X,
  RefreshCw,
  Wallet,
  Minimize2,
  Maximize2,
  Sparkles,
  Radio,
} from 'lucide-react';
import { WsConnectionStatus } from '../hooks/useDeltaWebSocket';
import { usePortfolio } from '../context/PortfolioContext';
import { useLayoutPriority } from '../context/LayoutPriorityContext';
import { useGlobalTrading, normalizePairKey } from '../context/GlobalTradingContext';
import { getPnlSentiment } from '../utils/formatters';
import { useBrandLogo } from '../utils/brandLogo';
import { triggerGlobalCandleCacheReset } from '../utils/candleHistory';
import { clearDailyAnchorCandleCaches } from '../utils/dailyAnchorUtils';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

interface HeaderProps {
  currentTab: string;
  setCurrentTab: (tab: string) => void;
  onToggleSidebar?: () => void;
  isSidebarCollapsed?: boolean;
  onToggleCollapseSidebar?: () => void;
  tradingMode: TradingMode;
  setTradingMode: (mode: TradingMode) => void;
  unreadNotifications: number;
  openNotifications: () => void;
  openSettings: () => void;
  openKillSwitchModal: () => void;
  soundMuted: boolean;
  toggleSound: () => void;
  currency: 'USD' | 'INR';
  toggleCurrency?: () => void;
  onChangeCurrency?: (next: 'USD' | 'INR') => void;
  wsStatus: WsConnectionStatus;
  wsLatency: number;
  packetGap?: number;
  openWsModal: () => void;
  selectedSymbol?: string;
  setSelectedSymbol?: (sym: string) => void;
  markets?: Record<string, any>;
  currencyPrefix?: string;
  exchangeRate?: number;
  newsRadarData?: NewsSentimentRadarData | null;
  isNewsRadarLoading?: boolean;
  openNewsRadarModal?: () => void;
  volatilityThreshold24h?: number;
  breachingAssetsCount?: number;
  maxVolatilityPct?: number;
  openVolatilityModal?: () => void;
  isLiveApiAuthenticated?: boolean;
  isCheckingAuth?: boolean;
  lastTickTimestamp?: number;
  lastCandleTimestamp?: number;
  isServerLiveUnlocked?: boolean;
  positions?: Position[];
  portfolio?: PortfolioData;
  onRefreshWallet?: () => Promise<any> | void;
  onTopUpPaperWallet?: (amountUsd: number, mode?: 'ADD' | 'RESET') => void;
  onSelectBulletin?: (tradeSetup: AiTradeCardData, levelType?: string) => void;
  onOpenCopilot?: () => void;
  isCopilotOpen?: boolean;
  isLivePulseOpen?: boolean;
  onToggleLivePulse?: () => void;
  upcomingHighImpactEvent?: UpcomingHighImpactEvent | null;
}

export const Header: React.FC<HeaderProps> = React.memo(({
  currentTab,
  setCurrentTab,
  onToggleSidebar,
  isSidebarCollapsed = false,
  onToggleCollapseSidebar,
  tradingMode,
  setTradingMode,
  unreadNotifications,
  openNotifications,
  openSettings,
  currency,
  toggleCurrency,
  onChangeCurrency,
  wsStatus,
  wsLatency,
  openWsModal,
  selectedSymbol = 'BTCUSDT',
  setSelectedSymbol,
  markets = {},
  currencyPrefix = '$',
  exchangeRate = 1,
  newsRadarData,
  isNewsRadarLoading = false,
  openNewsRadarModal,
  maxVolatilityPct = 0,
  openVolatilityModal,
  isLiveApiAuthenticated = false,
  isCheckingAuth = false,
  lastTickTimestamp,
  isServerLiveUnlocked = false,
  positions,
  portfolio,
  onRefreshWallet,
  onTopUpPaperWallet,
  onOpenCopilot,
  isCopilotOpen = false,
  isLivePulseOpen = false,
  onToggleLivePulse,
  upcomingHighImpactEvent = null,
}) => {
  const [showLiveLockedTooltip, setShowLiveLockedTooltip] = useState<boolean>(false);
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [isPwaInstalled, setIsPwaInstalled] = useState<boolean>(false);
  const [showInstallPopover, setShowInstallPopover] = useState<boolean>(false);
  const installButtonRef = useRef<HTMLButtonElement | null>(null);
  const {
    layoutMode,
    effectiveCompact,
    hasActiveLivePosition,
    toggleCompactExpanded,
  } = useLayoutPriority();
  const { autoPilotByPair } = useGlobalTrading();
  const liveModeButtonRef = useRef<HTMLButtonElement | null>(null);
  const liveTooltipTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [isMobileSyncing, setIsMobileSyncing] = useState<boolean>(false);
  const { logoSrc, isCustomLogo } = useBrandLogo();
  const [mobileLogoError, setMobileLogoError] = useState<boolean>(false);

  useEffect(() => {
    setMobileLogoError(false);
  }, [logoSrc]);

  const updateLiveLockedCoords = useCallback(() => {}, []);

  useEffect(() => {
    const win = window as Window & { __deltaAiDeferredInstallPrompt?: BeforeInstallPromptEvent | null };
    const isStandalone =
      window.matchMedia('(display-mode: standalone)').matches ||
      (window.navigator as unknown as { standalone?: boolean }).standalone === true;
    setIsPwaInstalled(isStandalone);

    if (win.__deltaAiDeferredInstallPrompt) {
      setDeferredPrompt(win.__deltaAiDeferredInstallPrompt);
    }

    const handleBeforeInstallPrompt = (e: Event) => {
      e.preventDefault();
      const promptEvent = e as BeforeInstallPromptEvent;
      win.__deltaAiDeferredInstallPrompt = promptEvent;
      setDeferredPrompt(promptEvent);
    };

    const handleAppInstalled = () => {
      setIsPwaInstalled(true);
      win.__deltaAiDeferredInstallPrompt = null;
      setDeferredPrompt(null);
      setShowInstallPopover(false);
    };

    window.addEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
    window.addEventListener('appinstalled', handleAppInstalled);

    return () => {
      if (liveTooltipTimeoutRef.current) clearTimeout(liveTooltipTimeoutRef.current);
      window.removeEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
      window.removeEventListener('appinstalled', handleAppInstalled);
    };
  }, []);

  const handleInstallAppClick = async () => {
    const win = window as Window & { __deltaAiDeferredInstallPrompt?: BeforeInstallPromptEvent | null };
    const activePrompt = deferredPrompt || win.__deltaAiDeferredInstallPrompt;
    if (activePrompt) {
      try {
        await activePrompt.prompt();
        const { outcome } = await activePrompt.userChoice;
        win.__deltaAiDeferredInstallPrompt = null;
        setDeferredPrompt(null);
        if (outcome === 'accepted') {
          setIsPwaInstalled(true);
          setShowInstallPopover(false);
        }
        return;
      } catch {
        // Fall back to guided install popover if prompt cannot run in an embedded iframe
      }
    }
    setShowInstallPopover((prev) => !prev);
  };

  const {
    totalPortfolioNetPnlInr,
    totalPortfolioNetPnlUsd,
    totalPortfolioUnrealizedPnlUsd,
    todayReconciledRealizedUsd,
    todayReconciledFillsCount,
    todayReconciledWins,
    todayReconciledLosses,
    todayReconciledDateKey,
    totalEquity: ctxTotalEquity,
    syncNow: ctxSyncNow,
    isSyncingLive: ctxIsSyncingLive,
  } = usePortfolio();

  const isLiveUnverified = tradingMode === 'LIVE' && !isCheckingAuth && !isLiveApiAuthenticated;
  const mobileEquityUsd = isLiveUnverified ? 0 : (portfolio?.totalEquity ?? ctxTotalEquity ?? 0);
  const mobileWalletFormatted = `${currencyPrefix}${(mobileEquityUsd * exchangeRate).toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;

  const handleMobileSyncClick = async () => {
    if (isMobileSyncing || ctxIsSyncingLive) return;
    setIsMobileSyncing(true);
    try {
      clearDailyAnchorCandleCaches();
      triggerGlobalCandleCacheReset('header-sync');
      if (onRefreshWallet) {
        await onRefreshWallet();
      } else if (ctxSyncNow) {
        await ctxSyncNow();
      }
    } finally {
      setTimeout(() => setIsMobileSyncing(false), 450);
    }
  };

  // Ambient Volatility Regime
  const volRegime = useMemo(() => {
    const v = maxVolatilityPct || 0;
    if (v <= 2.2) return { label: 'CALM', color: 'text-[#10B981]', border: 'border-[#23324B]', bg: 'bg-[#0E1626]' };
    if (v <= 3.8) return { label: 'NORMAL', color: 'text-[#38BDF8]', border: 'border-[#38BDF8]/45', bg: 'bg-[#1B283E]' };
    if (v <= 5.5) return { label: 'ACTIVE', color: 'text-[#F59E0B]', border: 'border-[#23324B]', bg: 'bg-[#0E1626]' };
    return { label: 'EXPANDED', color: 'text-[#F87171]', border: 'border-[#23324B]', bg: 'bg-[#0E1626]' };
  }, [maxVolatilityPct]);

  const curMarket = markets[selectedSymbol] || markets['BTCUSD'] || markets['BTCUSDT'] || {
    symbol: selectedSymbol,
    markPrice: 81702.50,
    change24h: -0.68,
  };

  const livePrice = curMarket.markPrice || 81702.50;
  const change24h = curMarket.change24h ?? 0;

  // Breadcrumb mapping
  const breadcrumbLabels: Record<string, { module: string; sub: string }> = {
    dashboard: { module: 'Trading Desk', sub: 'Terminal' },
    terminal: { module: 'Trading Desk', sub: 'Terminal' },
    strategies: { module: 'Sniper Engine', sub: 'Perpetuals Engine' },
    'options-lab': { module: 'Options Lab', sub: 'CPR Multi-Leg Engine' },
    'ai-centre': { module: 'AI Command', sub: 'Strategy Consensus' },
    markets: { module: 'Markets & Risk', sub: 'Real-Time Feeds' },
    'performance-dashboard': { module: 'Performance Dashboard', sub: 'PnL & Risk' },
    performance: { module: 'Analytics & PnL', sub: 'Performance' },
    positions: { module: 'Positions & Fills', sub: 'Active Fills' },
    risk: { module: 'Risk Settings', sub: 'Drawdown Gates' },
  };

  const currentCrumb = breadcrumbLabels[currentTab] || { module: 'Trading Desk', sub: 'Overview' };

  return (
    <>
      {/* Compact Institutional Mobile Top App Bar (< 768px only) */}
      <header className="flex flex-col md:hidden sticky top-0 z-[60] w-full max-w-full bg-[#0E1626] border-b border-[#23324B] select-none">
        {/* Row 1: Drawer + Logo + Mode | Wallet + AI + Sync */}
        <div className="min-h-[50px] px-2 py-1 flex flex-nowrap items-center justify-between gap-1.5 min-w-0">
          {/* Left: Slide-Over Drawer Menu + Crisp DeltaAI Logo Mark + Compact Live/Sim Badge */}
          <div className="flex items-center gap-1.5 min-w-0 shrink">
            {onToggleSidebar && (
              <button
                type="button"
                onClick={onToggleSidebar}
                aria-label="Open Navigation Menu"
                title="Open Navigation Drawer"
                className="inline-flex items-center justify-center min-h-[44px] min-w-[44px] rounded-md border border-[#23324B] bg-[#141E30] text-[#E2E8F0] hover:text-[#38BDF8] hover:border-[#38BDF8]/60 transition cursor-pointer shrink-0"
              >
                <Menu className="w-4 h-4" />
              </button>
            )}
            <button
              type="button"
              onClick={() => setCurrentTab('dashboard')}
              className="flex items-center gap-1.5 min-h-[40px] pr-0.5 cursor-pointer shrink-0"
              aria-label="DeltaAI Trading Desk"
            >
              {!mobileLogoError && isCustomLogo && logoSrc ? (
                <div className="w-8 h-8 rounded-md bg-transparent border-0 overflow-hidden flex items-center justify-center shrink-0">
                  <img
                    src={logoSrc}
                    alt="DeltaAI Logo"
                    referrerPolicy="no-referrer"
                    onError={() => setMobileLogoError(true)}
                    className="w-full h-full object-contain bg-transparent rounded-md"
                  />
                </div>
              ) : (
                <div className="w-8 h-8 rounded-md bg-[#38BDF8] flex items-center justify-center shrink-0">
                  <span className="text-[#082F49] font-black text-xs font-mono">Δ</span>
                </div>
              )}
              <span className="font-display font-bold text-[14px] tracking-tight text-[#E2E8F0] whitespace-nowrap shrink-0">
                DeltaAI
              </span>
            </button>
            <span
              title={
                tradingMode === 'LIVE'
                  ? isLiveApiAuthenticated
                    ? 'LIVE Mode · API Authenticated'
                    : isCheckingAuth
                    ? 'LIVE Mode · Verifying API Credentials'
                    : 'LIVE Mode · API Key Required'
                  : 'PAPER Simulation Mode'
              }
              aria-label={tradingMode === 'LIVE' ? 'Live Trading Active' : 'Paper Trading Mode'}
              className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-[9px] font-mono font-bold uppercase tracking-wider shrink-0 ${
                tradingMode === 'LIVE'
                  ? isLiveApiAuthenticated || isCheckingAuth
                    ? 'bg-[#0E1626] border-[#23324B] text-[#10B981]'
                    : 'bg-[#0E1626] border-[#23324B] text-[#F59E0B]'
                  : 'bg-[#141E30] border-[#23324B] text-[#94A3B8]'
              }`}
            >
              <span
                className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                  tradingMode === 'LIVE'
                    ? isLiveApiAuthenticated || isCheckingAuth
                      ? 'bg-[#10B981]'
                      : 'bg-[#F59E0B]'
                    : 'bg-[#38BDF8]'
                }`}
              />
              <span className="hidden min-[390px]:inline">{tradingMode === 'LIVE' ? 'LIVE' : 'SIM'}</span>
            </span>
          </div>

          {/* Right: [Wallet] + [AI] Co-Pilot + 1-Tap [Sync] */}
          <div className="flex flex-nowrap items-center gap-1 ml-auto shrink-0">
            <button
              type="button"
              onClick={() => (isLiveUnverified ? openSettings() : setCurrentTab('positions'))}
              className={`inline-flex items-center gap-1 min-h-[44px] px-2 rounded-md border font-mono text-[11px] font-bold transition cursor-pointer max-w-[104px] min-[390px]:max-w-[132px] min-w-0 ${
                isLiveUnverified
                  ? 'border-[#23324B] bg-[#0E1626] text-[#F59E0B]'
                  : 'border-[#23324B] bg-[#141E30] text-[#E2E8F0]'
              }`}
              title={isLiveUnverified ? 'Connect API Keys in Settings' : 'Wallet Equity · Tap for Positions'}
            >
              <Wallet className="w-3.5 h-3.5 shrink-0 text-[#38BDF8]" />
              <span className="tabular-nums text-[#E2E8F0] truncate">{mobileWalletFormatted}</span>
            </button>

            {onOpenCopilot && (
              <button
                type="button"
                onClick={onOpenCopilot}
                aria-label={isCopilotOpen ? 'Close AI Co-Pilot' : 'Open AI Co-Pilot'}
                aria-expanded={isCopilotOpen}
                title="DeltaAI Co-Pilot"
                className="inline-flex items-center justify-center min-h-[44px] min-w-[40px] min-[390px]:min-w-[44px] rounded-md bg-[#38BDF8] hover:bg-[#7DD3FC] text-[#082F49] font-semibold shadow-none transition cursor-pointer shrink-0"
              >
                <Sparkles className="w-4 h-4" />
              </button>
            )}

            <button
              type="button"
              onClick={openNotifications}
              aria-label="Open Notifications"
              title="Trading & Macro Notifications"
              className={`relative inline-flex items-center justify-center min-h-[44px] min-w-[40px] min-[390px]:min-w-[44px] rounded-md border transition cursor-pointer shrink-0 ${
                unreadNotifications > 0
                  ? 'border-[#38BDF8]/50 bg-[#1B283E] text-[#38BDF8]'
                  : 'border-[#23324B] bg-[#141E30] text-[#94A3B8]'
              }`}
            >
              <Bell className="w-4 h-4" />
              {unreadNotifications > 0 && (
                <span className="absolute -top-1 -right-1 min-w-[16px] h-4 px-1 rounded-full bg-[#10B981] text-[#022C22] text-[9px] font-mono font-black flex items-center justify-center tabular-nums">
                  {unreadNotifications > 99 ? '99+' : unreadNotifications}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={handleMobileSyncClick}
              disabled={isMobileSyncing || ctxIsSyncingLive}
              aria-label="Sync Live Wallet & Candles"
              title="Sync Wallet, Positions & Live Candles"
              className="inline-flex items-center justify-center min-h-[44px] min-w-[40px] min-[390px]:min-w-[44px] rounded-md border border-[#23324B] bg-[#141E30] text-[#E2E8F0] hover:border-[#38BDF8]/60 transition cursor-pointer shrink-0 disabled:opacity-60"
            >
              <RefreshCw
                className={`w-4 h-4 ${isMobileSyncing || ctxIsSyncingLive ? 'animate-spin text-[#10B981]' : 'text-[#94A3B8]'}`}
              />
            </button>
          </div>
        </div>

        {/* Optional Mobile High-Impact Macro Warning Strip (when event is within 24h) */}
        {upcomingHighImpactEvent && (
          <button
            type="button"
            onClick={openNotifications}
            className={`w-full px-2.5 py-1 border-t flex items-center justify-center gap-1.5 text-[10px] font-mono font-bold tracking-wide cursor-pointer ${
              upcomingHighImpactEvent.status === 'LIVE' || upcomingHighImpactEvent.status === 'IMMINENT'
                ? 'bg-[#0E1626] border-[#23324B] text-[#F87171]'
                : 'bg-[#0E1626] border-[#23324B] text-[#F59E0B]'
            }`}
          >
            <AlertTriangle className="w-3 h-3 shrink-0" />
            <span className="truncate">{upcomingHighImpactEvent.badgeText}</span>
          </button>
        )}

        {/* Row 2: Wrapped Perpetual Pair Selector, Live Price Quote & Install Pill (Zero Horizontal Clip) */}
        <div className="px-2 py-1.5 border-t border-[#23324B] bg-[#060B14] flex flex-wrap items-center justify-between gap-1.5 min-w-0 max-w-full">
          <div className="flex items-center gap-1.5 shrink-0 whitespace-nowrap">
            {setSelectedSymbol ? (
              <PerpetualPairSelector
                selectedSymbol={selectedSymbol}
                onSelectSymbol={setSelectedSymbol}
                markets={markets}
                positions={positions}
                autoPilotByPair={autoPilotByPair}
                variant="header"
                isArmed={Boolean(autoPilotByPair[normalizePairKey(selectedSymbol)])}
                align="left"
              />
            ) : (
              <span className="text-xs font-bold text-[#E2E8F0] tracking-tight whitespace-nowrap">{selectedSymbol}</span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-1.5 font-mono tabular-nums">
            <span className="text-xs font-bold text-[#E2E8F0] tracking-tight whitespace-nowrap tabular-nums">
              ${livePrice.toLocaleString(undefined, {
                minimumFractionDigits: 2,
                maximumFractionDigits: livePrice > 10 ? 2 : 4,
              })}
            </span>
            <span
              className={`text-[11px] font-semibold whitespace-nowrap tabular-nums ${
                change24h >= 0 ? 'text-[#10B981]' : 'text-[#F87171]'
              }`}
            >
              {change24h >= 0 ? '+' : ''}{change24h.toFixed(2)}%
            </span>
            <PWAInstallButton />
          </div>
        </div>
      </header>

      {/* Desktop Header (>= 768px) */}
      <header className="hidden md:flex flex-col sticky top-0 z-[60] w-full max-w-full bg-[#0E1626] border-b border-[#23324B] px-3 py-1.5 gap-1.5 overflow-visible select-none">
        {/* Row 1: Breadcrumb + Pair Pill + Live Price & 24h % | Top-Right AI Co-Pilot + Bell */}
        <div className="flex flex-nowrap items-center justify-between gap-2.5 w-full shrink-0 min-w-0">
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 min-w-0 flex-1">
            {onToggleSidebar && (
              <button
                type="button"
                onClick={onToggleSidebar}
                aria-label="Open Navigation Menu"
                className="inline-flex items-center justify-center min-h-[44px] min-w-[44px] lg:min-h-0 lg:min-w-0 p-1.5 text-[#E2E8F0] hover:text-[#38BDF8] rounded-md bg-[#141E30] border border-[#23324B] lg:hidden cursor-pointer shrink-0"
                title="Toggle Sidebar"
              >
                <Menu className="w-4 h-4" />
              </button>
            )}

            {onToggleCollapseSidebar && isSidebarCollapsed && (
              <button
                onClick={onToggleCollapseSidebar}
                className="hidden lg:flex p-1.5 text-[#94A3B8] hover:text-[#38BDF8] rounded bg-[#141E30] hover:bg-[#1B283E] border border-[#23324B] transition-colors cursor-pointer shrink-0"
                title="Expand Sidebar"
              >
                <PanelLeftOpen className="w-3.5 h-3.5 text-[#38BDF8]" />
              </button>
            )}

            {/* Sub-Navigation Breadcrumb */}
            <div className="flex items-center gap-1.5 text-[12px] shrink-0 whitespace-nowrap">
              <span className="text-[#94A3B8] font-normal">{currentCrumb.module}</span>
              <span className="text-[#64748B]">/</span>
              <span className="text-[#E2E8F0] font-semibold">{currentCrumb.sub}</span>
            </div>

            {/* Pair Selector Pill */}
            {setSelectedSymbol ? (
              <PerpetualPairSelector
                selectedSymbol={selectedSymbol}
                onSelectSymbol={setSelectedSymbol}
                markets={markets}
                positions={positions}
                autoPilotByPair={autoPilotByPair}
                variant="header"
                isArmed={Boolean(autoPilotByPair[normalizePairKey(selectedSymbol)])}
                align="left"
              />
            ) : (
              <span className="text-xs font-bold text-[#E2E8F0] tracking-tight shrink-0 whitespace-nowrap px-2.5 h-8 flex items-center bg-[#141E30] border border-[#23324B] rounded">
                {selectedSymbol}
              </span>
            )}

            {/* Live Price & 24h % */}
            <div className="flex items-baseline gap-2 font-mono tabular-nums shrink-0 whitespace-nowrap pl-0.5">
              <span className="text-[14px] font-bold text-[#E2E8F0] tracking-tight tabular-nums">
                ${livePrice.toLocaleString(undefined, {
                  minimumFractionDigits: 2,
                  maximumFractionDigits: livePrice > 10 ? 2 : 4,
                })}
              </span>
              <span
                className={`text-[11.5px] font-medium tabular-nums ${
                  change24h >= 0 ? 'text-[#10B981]' : 'text-[#F87171]'
                }`}
              >
                {change24h >= 0 ? '+' : ''}{change24h.toFixed(2)}%
              </span>
            </div>
          </div>

          {/* Top-Right Corner: AI Co-Pilot + Notification Bell */}
          <div className="flex flex-nowrap items-center gap-1.5 ml-auto shrink-0">
            {onOpenCopilot && (
              <button
                type="button"
                onClick={onOpenCopilot}
                aria-expanded={isCopilotOpen}
                title="Open DeltaAI Strategy Co-Pilot"
                className="h-7 px-2.5 rounded font-semibold text-xs flex items-center gap-1.5 bg-[#38BDF8] hover:bg-[#7DD3FC] text-[#082F49] border border-[#38BDF8] shadow-none transition-colors cursor-pointer shrink-0 whitespace-nowrap"
              >
                <Sparkles className="w-3.5 h-3.5 shrink-0" />
                <span>AI Co-Pilot</span>
              </button>
            )}

            <button
              type="button"
              onClick={openNotifications}
              className={`relative h-7 w-7 rounded border flex items-center justify-center shrink-0 transition-colors cursor-pointer ${
                unreadNotifications > 0
                  ? 'bg-[#1B283E] border-[#38BDF8]/50 text-[#38BDF8]'
                  : 'bg-[#141E30] hover:bg-[#1B283E] border-[#23324B] text-[#94A3B8] hover:text-[#E2E8F0]'
              }`}
              title={`Notifications (${unreadNotifications} unread)`}
              aria-label="Open Notifications"
            >
              <Bell className="w-3.5 h-3.5 shrink-0" />
              {unreadNotifications > 0 && (
                <span className="absolute -top-1 -right-1 min-w-[14px] h-[14px] px-1 rounded-full bg-[#38BDF8] text-[#082F49] text-[8.5px] font-mono font-bold flex items-center justify-center tabular-nums">
                  {unreadNotifications > 99 ? '99+' : unreadNotifications}
                </span>
              )}
            </button>
          </div>
        </div>

        {/* Row 2: Net P&L + Wallet + Paper/Live + USD/INR + Sync + Install */}
        <div className="flex flex-wrap items-center gap-1.5 shrink-0 min-w-0 w-full">
          {/* Compact High-Impact Macro Warning Pill (when within 24h) */}
          {upcomingHighImpactEvent && (
            <button
              type="button"
              onClick={openNotifications}
              className={`h-7 px-2 rounded font-mono flex items-center gap-1.5 shrink-0 whitespace-nowrap tabular-nums border text-[11px] font-bold transition-all cursor-pointer ${
                upcomingHighImpactEvent.status === 'LIVE' || upcomingHighImpactEvent.status === 'IMMINENT'
                  ? 'bg-[#0E1626] border-[#23324B] text-[#F87171]'
                  : 'bg-[#0E1626] border-[#23324B] text-[#F59E0B]'
              }`}
              title={`${upcomingHighImpactEvent.title} (${new Date(upcomingHighImpactEvent.timestampMs).toLocaleString()}) — Click to inspect High-Impact Macro Alerts`}
            >
              <AlertTriangle
                className={`w-3 h-3 shrink-0 ${
                  upcomingHighImpactEvent.status === 'LIVE' || upcomingHighImpactEvent.status === 'IMMINENT'
                    ? 'text-[#F87171]'
                    : 'text-[#F59E0B]'
                }`}
              />
              <span>
                {upcomingHighImpactEvent.shortLabel}{' '}
                {upcomingHighImpactEvent.status === 'LIVE'
                  ? 'LIVE'
                  : upcomingHighImpactEvent.minutesUntil < 60
                  ? `${upcomingHighImpactEvent.minutesUntil}M`
                  : `${Math.floor(upcomingHighImpactEvent.minutesUntil / 60)}H`}
              </span>
            </button>
          )}

          {/* Net P&L Box */}
          {(() => {
            const netPnlSentiment = getPnlSentiment(totalPortfolioNetPnlUsd);
            const derivedInr = +(totalPortfolioNetPnlUsd * (exchangeRate || 85)).toFixed(2);
            const displayVal = currency === 'INR' ? derivedInr : totalPortfolioNetPnlUsd;
            const symPrefix = currency === 'INR' ? '₹' : '$';
            return (
              <div
                className="flex items-center gap-1.5 h-7 px-2.5 rounded bg-[#141E30] border border-[#23324B] shrink-0 whitespace-nowrap"
                title={`Reconciled TODAY LIVE (${todayReconciledDateKey || 'IST'}): Realized ${todayReconciledRealizedUsd >= 0 ? '+' : '-'}$${Math.abs(todayReconciledRealizedUsd).toFixed(2)} (${todayReconciledFillsCount} fills · ${todayReconciledWins}W/${todayReconciledLosses}L) + Floating ${totalPortfolioUnrealizedPnlUsd >= 0 ? '+' : '-'}$${Math.abs(totalPortfolioUnrealizedPnlUsd).toFixed(2)}`}
              >
                <span className="text-[11px] font-medium text-[#94A3B8]">Net P&amp;L</span>
                <span className={`font-mono tabular-nums text-[12px] font-bold ${netPnlSentiment.sign >= 0 ? 'text-[#10B981]' : 'text-[#F87171]'}`}>
                  {netPnlSentiment.sign > 0 ? '+' : netPnlSentiment.sign < 0 ? '-' : ''}
                  {symPrefix}
                  {Math.abs(displayVal).toLocaleString(undefined, {
                    minimumFractionDigits: 2,
                    maximumFractionDigits: 2,
                  })}
                </span>
              </div>
            );
          })()}

          {/* Header Wallet Pill + Popover */}
          <HeaderWallet
            tradingMode={tradingMode}
            isLiveApiAuthenticated={isLiveApiAuthenticated}
            isCheckingAuth={isCheckingAuth}
            portfolio={portfolio}
            positions={positions}
            currency={currency}
            toggleCurrency={toggleCurrency}
            onChangeCurrency={onChangeCurrency}
            currencyPrefix={currencyPrefix}
            exchangeRate={exchangeRate}
            openSettings={openSettings}
            onNavigatePositions={() => setCurrentTab('positions')}
            onRefreshWallet={onRefreshWallet}
            onTopUpPaperWallet={onTopUpPaperWallet}
          />

          {/* Paper / Live Trading Segmented Control */}
          <div className="inline-flex rounded bg-[#141E30] border border-[#23324B] p-0.5 shrink-0">
            <button
              type="button"
              onClick={() => setTradingMode('PAPER')}
              className={`px-2.5 py-1 rounded text-xs transition cursor-pointer whitespace-nowrap ${
                tradingMode === 'PAPER'
                  ? 'bg-[#0284C7] text-white font-bold shadow'
                  : 'text-[#94A3B8] hover:text-[#E2E8F0] font-medium'
              }`}
              title="Paper Demo Mode (Simulated Execution)"
            >
              Paper
            </button>
            <div className="relative inline-block">
              <button
                ref={liveModeButtonRef}
                type="button"
                onClick={() => {
                  if (!isServerLiveUnlocked) {
                    updateLiveLockedCoords();
                    setShowLiveLockedTooltip(true);
                    if (liveTooltipTimeoutRef.current) clearTimeout(liveTooltipTimeoutRef.current);
                    liveTooltipTimeoutRef.current = setTimeout(() => setShowLiveLockedTooltip(false), 3500);
                    return;
                  }
                  setTradingMode('LIVE');
                }}
                className={`px-2.5 py-1 rounded text-xs flex items-center gap-1 transition whitespace-nowrap ${
                  !isServerLiveUnlocked
                    ? 'text-[#64748B] cursor-not-allowed opacity-70'
                    : tradingMode === 'LIVE'
                    ? isLiveApiAuthenticated || isCheckingAuth
                      ? 'bg-[#10B981] text-[#022C22] font-bold cursor-pointer'
                      : 'bg-[#0E1626] text-[#F59E0B] border border-[#23324B] font-bold cursor-pointer'
                    : 'text-[#94A3B8] hover:text-[#E2E8F0] font-medium cursor-pointer'
                }`}
                title="Live India Mode (Delta Exchange India API)"
              >
                {!isServerLiveUnlocked && <Lock className="w-3 h-3 text-[#64748B] shrink-0" />}
                <span>Live</span>
              </button>

              <PortalPopover
                isOpen={showLiveLockedTooltip}
                onClose={() => setShowLiveLockedTooltip(false)}
                triggerRef={liveModeButtonRef}
                align="right"
                role="tooltip"
                ariaLabel="Server Live Gate Locked"
                className="panel-delta p-2.5 border-[#23324B] text-[11px] text-[#F59E0B] whitespace-nowrap flex items-center gap-1.5"
              >
                <AlertTriangle className="w-3.5 h-3.5 text-[#F59E0B] shrink-0" />
                <span>Server Live Gate Locked (Set DELTA_LIVE_TRADING_ENABLED=true in server .env)</span>
              </PortalPopover>
            </div>
          </div>

          {/* $ USD | ₹ INR Currency Segmented Control */}
          <div className="inline-flex rounded bg-[#141E30] border border-[#23324B] p-0.5 shrink-0 font-mono text-xs">
            <button
              type="button"
              onClick={() => {
                if (onChangeCurrency) onChangeCurrency('USD');
                else if (currency !== 'USD' && toggleCurrency) toggleCurrency();
              }}
              className={`px-2.5 py-1 rounded transition cursor-pointer whitespace-nowrap ${
                currency === 'USD'
                  ? 'bg-[#1B283E] text-[#E2E8F0] font-semibold'
                  : 'text-[#94A3B8] hover:text-[#E2E8F0] font-medium'
              }`}
              title="Display portfolio & PnL in US Dollars ($)"
            >
              $ USD
            </button>
            <button
              type="button"
              onClick={() => {
                if (onChangeCurrency) onChangeCurrency('INR');
                else if (currency !== 'INR' && toggleCurrency) toggleCurrency();
              }}
              className={`px-2.5 py-1 rounded transition cursor-pointer whitespace-nowrap ${
                currency === 'INR'
                  ? 'bg-[#1B283E] text-[#E2E8F0] font-semibold'
                  : 'text-[#94A3B8] hover:text-[#E2E8F0] font-medium'
              }`}
              title={`Display portfolio & PnL in Indian Rupees (₹ · 1 USD = ₹${exchangeRate})`}
            >
              ₹ INR
            </button>
          </div>

          {/* [Sync] Wallet, Positions & Live Candles Button */}
          <button
            type="button"
            onClick={handleMobileSyncClick}
            disabled={isMobileSyncing || ctxIsSyncingLive}
            title="Clear Candle Cache & Sync Live Market Data, Wallet & Positions"
            className="h-7 px-2.5 rounded bg-[#141E30] hover:bg-[#1B283E] border border-[#23324B] text-[#E2E8F0] text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer shrink-0 disabled:opacity-60"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 shrink-0 ${
                isMobileSyncing || ctxIsSyncingLive ? 'animate-spin text-[#10B981]' : 'text-[#94A3B8]'
              }`}
            />
            <span className="hidden lg:inline">Sync</span>
          </button>

          {/* In-App PWA Install Trigger (auto-hides when already installed in standalone mode) */}
          <PWAInstallButton />

          {/* Restore Live Pulse button when dismissed */}
          {onToggleLivePulse && !isLivePulseOpen && (
            <button
              type="button"
              onClick={onToggleLivePulse}
              aria-expanded={isLivePulseOpen}
              className="h-7 w-7 rounded-md border border-[#23324B] bg-[#141E30] hover:bg-[#1B283E] text-[#94A3B8] hover:text-[#38BDF8] flex items-center justify-center transition cursor-pointer shrink-0"
              title="Show Live Pulse News Ticker"
              aria-label="Show Live Pulse News Ticker"
            >
              <Radio className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </header>
    </>
  );
});

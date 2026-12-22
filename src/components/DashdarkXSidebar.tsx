import React, { useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  ChevronUp,
  Volume2,
  VolumeX,
  X,
  Key,
  Lock,
  Unlock,
  Copy,
  Check,
  Bell,
  Wifi,
  Flame,
  Globe,
  ShieldAlert,
} from 'lucide-react';
import { DeltaApiCredentials, TradingMode } from '../types';
import { useControlState } from '../context/ControlStateContext';
import { GoogleAuthWidget } from './GoogleAuthWidget';
import { copyToClipboard } from '../utils/clipboardUtils';
import { DELTA_NAV_ITEMS, DeltaNavId, resolveActiveNavId } from '../config/navigation';
import { DeltaBadge, DeltaButton } from './ui/DeltaSystem';
import { useBrandLogo } from '../utils/brandLogo';

export interface DashdarkXSidebarProps {
  currentTab: string;
  onSelectTab: (tab: string) => void;
  activeStrategySubTab?: 'SNIPER' | 'OPTIONS' | 'COMBINED';
  isSettingsOpen?: boolean;
  onOpenOptionsLab?: () => void;
  positionsCount?: number;
  isCollapsed: boolean;
  onToggleCollapse: () => void;
  isOpenMobile?: boolean;
  onCloseMobile?: () => void;
  onOpenSettings?: () => void;
  onOpenKillSwitch?: () => void;
  soundMuted?: boolean;
  onToggleSound?: () => void;
  wsStatus?: string;
  wsLatency?: number;
  apiCredentials?: DeltaApiCredentials;
  isLiveApiAuthenticated?: boolean;
  serverLiveGateEnabled?: boolean;
  currency?: 'USD' | 'INR';
  onChangeCurrency?: (next: 'USD' | 'INR') => void;
  tradingMode?: TradingMode;
  setTradingMode?: (mode: TradingMode) => void;
  isServerLiveUnlocked?: boolean;
  serverIp?: string;
  onOpenWsModal?: () => void;
  unreadNotifications?: number;
  onOpenNotifications?: () => void;
}

export type DeltaAISidebarProps = DashdarkXSidebarProps;

export const DashdarkXSidebar: React.FC<DashdarkXSidebarProps> = ({
  currentTab,
  onSelectTab,
  activeStrategySubTab = 'SNIPER',
  isSettingsOpen = false,
  onOpenOptionsLab,
  positionsCount = 0,
  isCollapsed,
  onToggleCollapse,
  isOpenMobile = false,
  onCloseMobile,
  onOpenSettings,
  onOpenKillSwitch,
  soundMuted = false,
  onToggleSound,
  wsStatus = 'CONNECTED',
  wsLatency = 12,
  apiCredentials,
  isLiveApiAuthenticated = false,
  serverLiveGateEnabled = false,
  currency = 'USD',
  onChangeCurrency,
  tradingMode = 'PAPER',
  setTradingMode,
  isServerLiveUnlocked = false,
  serverIp = '35.207.255.56',
  onOpenWsModal,
  unreadNotifications = 0,
  onOpenNotifications,
}) => {
  const [isAccountStackOpen, setIsAccountStackOpen] = useState(true);
  const [copiedMobileIp, setCopiedMobileIp] = useState(false);
  const { logoSrc, isCustomLogo } = useBrandLogo();
  const [logoImgError, setLogoImgError] = useState(false);

  React.useEffect(() => {
    setLogoImgError(false);
  }, [logoSrc]);

  const effectiveCollapsed = isOpenMobile ? false : isCollapsed;

  const { killSwitchActive, resetKillSwitch } = useControlState();
  const handleCopyMobileServerIp = async () => {
    if (!serverIp) return;
    await copyToClipboard(serverIp);
    setCopiedMobileIp(true);
    setTimeout(() => setCopiedMobileIp(false), 1800);
  };

  const activeNavId = resolveActiveNavId({
    currentTab,
    isSettingsOpen,
    activeStrategySubTab,
  });

  const handleNavClick = (navId: DeltaNavId) => {
    if (navId === 'settings') {
      if (onOpenSettings) onOpenSettings();
    } else if (navId === 'options-lab') {
      if (onOpenOptionsLab) {
        onOpenOptionsLab();
      } else {
        onSelectTab('options-lab');
      }
    } else {
      onSelectTab(navId);
    }
    if (onCloseMobile) onCloseMobile();
  };

  const handleTriggerSettingsModal = () => {
    if (onOpenSettings) onOpenSettings();
    if (onCloseMobile) onCloseMobile();
  };

  return (
    <>
      {/* Mobile Backdrop */}
      {isOpenMobile && (
        <div
          className="fixed inset-0 z-40 bg-[#060B14]/80 lg:hidden transition-opacity"
          onClick={onCloseMobile}
        />
      )}

      <aside
        className={`fixed top-0 bottom-0 left-0 z-50 bg-[#060B14] border-r border-[#23324B] flex flex-col justify-between transition-all duration-300 ease-in-out select-none pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] lg:pt-0 lg:pb-0 lg:static lg:z-30 shrink-0 max-lg:w-[275px] max-lg:max-w-[85vw] ${
          isOpenMobile ? 'translate-x-0' : '-translate-x-full lg:translate-x-0'
        } ${effectiveCollapsed ? 'lg:w-[64px]' : 'lg:w-56'}`}
      >
        {/* Top Header / Branding & Collapse Toggle */}
        <div className="px-3 py-2.5 border-b border-[#23324B] flex items-center justify-between min-h-[52px]">
          <div
            onClick={() => handleNavClick('dashboard')}
            className={`flex items-center gap-2.5 cursor-pointer ${
              effectiveCollapsed ? 'mx-auto' : ''
            }`}
            title="DeltaAI - Institutional Crypto Trading Platform"
          >
            {!logoImgError && isCustomLogo && logoSrc ? (
              <div className="w-8 h-8 rounded bg-transparent border-0 overflow-hidden flex items-center justify-center shrink-0">
                <img
                  src={logoSrc}
                  alt="DeltaAI Logo"
                  referrerPolicy="no-referrer"
                  onError={() => setLogoImgError(true)}
                  className="w-full h-full object-contain bg-transparent rounded"
                />
              </div>
            ) : (
              <div className="w-8 h-8 rounded bg-[#1B283E] border border-[#23324B] text-[#38BDF8] flex items-center justify-center shrink-0">
                <span className="text-[#38BDF8] font-black text-sm leading-none">⚡</span>
              </div>
            )}
            {!effectiveCollapsed && (
              <div className="flex items-center min-w-0">
                <span className="font-headline font-bold text-[16px] tracking-tight text-[#E2E8F0]">
                  DeltaAI
                </span>
              </div>
            )}
          </div>

          <div className="flex items-center gap-1">
            {onCloseMobile && (
              <button
                type="button"
                onClick={onCloseMobile}
                aria-label="Close Navigation Drawer"
                className="inline-flex items-center justify-center rounded-md border border-[#23324B] bg-[#141E30] text-[#E2E8F0] hover:text-[#38BDF8] min-h-[44px] min-w-[44px] lg:hidden cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            )}
            <button
              type="button"
              onClick={onToggleCollapse}
              className="hidden lg:inline-flex items-center justify-center w-7 h-7 rounded text-[#94A3B8] hover:text-[#E2E8F0] hover:bg-[#141E30] transition cursor-pointer"
              title={effectiveCollapsed ? 'Expand sidebar (224px)' : 'Collapse sidebar (64px)'}
            >
              {effectiveCollapsed ? (
                <ChevronRight className="w-3.5 h-3.5 text-[#38BDF8]" />
              ) : (
                <ChevronLeft className="w-3.5 h-3.5" />
              )}
            </button>
          </div>
        </div>

        {/* Canonical 10-Item Navigation Rail */}
        <div className="flex-1 overflow-y-auto px-2 py-2.5 space-y-1 custom-scrollbar font-sans">
          {DELTA_NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeNavId === item.id;
            const badgeText =
              item.id === 'positions'
                ? positionsCount > 0
                  ? `${positionsCount}`
                  : undefined
                : item.badge;

            return (
              <button
                key={item.id}
                type="button"
                onClick={() => handleNavClick(item.id)}
                title={effectiveCollapsed ? `${item.label}${badgeText ? ` (${badgeText})` : ''}` : undefined}
                aria-current={active ? 'page' : undefined}
                className={`w-full flex items-center rounded transition-colors duration-150 cursor-pointer group ${
                  effectiveCollapsed
                    ? 'justify-center min-h-[44px] lg:min-h-0 lg:h-9 px-2'
                    : 'justify-between min-h-[44px] lg:min-h-0 lg:h-9 px-2.5 text-[13px]'
                } ${
                  active
                    ? 'bg-[#1B283E] text-[#38BDF8] font-semibold'
                    : 'text-[#94A3B8] hover:text-[#E2E8F0] hover:bg-[#141E30]'
                }`}
              >
                <div className={`flex items-center ${effectiveCollapsed ? 'justify-center' : 'gap-2.5 min-w-0'}`}>
                  <Icon
                    className={`w-4 h-4 shrink-0 transition-colors ${
                      active
                        ? 'text-[#38BDF8]'
                        : 'text-[#94A3B8] group-hover:text-[#E2E8F0]'
                    }`}
                  />
                  {!effectiveCollapsed && (
                    <span className="whitespace-nowrap text-[13px] font-medium tracking-tight">
                      {item.label}
                    </span>
                  )}
                </div>

                {!effectiveCollapsed && badgeText && (
                  <div className="flex items-center shrink-0">
                    {item.id === 'positions' ? (
                      <span className="min-w-[20px] h-5 px-1.5 rounded-full bg-[#1B283E] text-[#E2E8F0] text-[10px] font-mono font-medium inline-flex items-center justify-center tabular-nums">
                        {badgeText}
                      </span>
                    ) : (
                      <span className="px-2 py-0.5 rounded-full bg-[#1B283E] text-[#10B981] text-[10px] font-semibold leading-none">
                        {badgeText}
                      </span>
                    )}
                  </div>
                )}
              </button>
            );
          })}

          {/* Mobile Drawer Quick Controls (< 1024px only) */}
          <div className="lg:hidden pt-2 mt-2 border-t border-[#23324B] space-y-2">
            <div className="px-1 text-[10px] font-mono font-bold uppercase tracking-wider text-[#94A3B8]">
              Terminal Controls
            </div>

            {setTradingMode && (
              <div className="grid grid-cols-2 gap-1.5 p-1 rounded-md bg-[#141E30] border border-[#23324B]">
                <DeltaButton
                  size="sm"
                  variant={tradingMode === 'PAPER' ? 'toggle-active' : 'secondary'}
                  onClick={() => {
                    setTradingMode('PAPER');
                    if (onCloseMobile) onCloseMobile();
                  }}
                >
                  Paper Mode
                </DeltaButton>
                <DeltaButton
                  size="sm"
                  variant={
                    !isServerLiveUnlocked
                      ? 'secondary'
                      : tradingMode === 'LIVE'
                      ? 'primary'
                      : 'secondary'
                  }
                  onClick={() => {
                    if (!isServerLiveUnlocked) {
                      handleTriggerSettingsModal();
                      return;
                    }
                    setTradingMode('LIVE');
                    if (onCloseMobile) onCloseMobile();
                  }}
                >
                  {isServerLiveUnlocked ? (
                    <Flame className="w-3.5 h-3.5" />
                  ) : (
                    <Lock className="w-3.5 h-3.5 text-[#94A3B8]" />
                  )}
                  <span>Live Mode</span>
                </DeltaButton>
              </div>
            )}

            {onChangeCurrency && (
              <div className="grid grid-cols-2 gap-1.5 p-1 rounded-md bg-[#141E30] border border-[#23324B]">
                <DeltaButton
                  size="sm"
                  variant={currency === 'USD' ? 'toggle-active' : 'secondary'}
                  onClick={() => onChangeCurrency('USD')}
                  className="font-mono"
                >
                  $ USD
                </DeltaButton>
                <DeltaButton
                  size="sm"
                  variant={currency === 'INR' ? 'toggle-active' : 'secondary'}
                  onClick={() => onChangeCurrency('INR')}
                  className="font-mono"
                >
                  ₹ INR
                </DeltaButton>
              </div>
            )}

            {onOpenNotifications && (
              <div className="grid grid-cols-1 gap-1.5">
                <DeltaButton
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    onOpenNotifications();
                    if (onCloseMobile) onCloseMobile();
                  }}
                  className="font-mono text-[#38BDF8]"
                >
                  <Bell className="w-3.5 h-3.5 text-[#38BDF8] shrink-0" />
                  <span>Alerts ({unreadNotifications})</span>
                </DeltaButton>
              </div>
            )}

            {serverIp && (
              <div className="px-2.5 py-2 rounded-md bg-[#0E1626] border border-[#23324B] flex items-center justify-between gap-2 text-[11px] font-mono">
                <div className="flex items-center gap-1.5 min-w-0">
                  <Globe className="w-3.5 h-3.5 text-[#38BDF8] shrink-0" />
                  <span className="text-[#94A3B8] shrink-0">IPv4:</span>
                  <span className="text-[#E2E8F0] font-bold truncate">{serverIp}</span>
                </div>
                <DeltaButton
                  size="sm"
                  variant="secondary"
                  onClick={handleCopyMobileServerIp}
                >
                  {copiedMobileIp ? (
                    <>
                      <Check className="w-3 h-3 text-[#10B981]" />
                      <span className="text-[#10B981]">Copied</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-3 h-3" />
                      <span>Copy</span>
                    </>
                  )}
                </DeltaButton>
              </div>
            )}
          </div>
        </div>

        {/* Bottom Docked Identity Card + Feed Live Status + Emergency Kill Switch */}
        <div className="p-3 border-t border-[#23324B] bg-[#060B14] space-y-2.5 pb-safe">
          {effectiveCollapsed ? (
            <GoogleAuthWidget openSettings={handleTriggerSettingsModal} isCollapsed />
          ) : (
            <GoogleAuthWidget openSettings={handleTriggerSettingsModal} />
          )}

          <div
            className={`flex items-center ${
              effectiveCollapsed ? 'flex-col gap-2' : 'justify-between px-1'
            }`}
          >
            <div
              className={`flex items-center gap-2 font-mono text-xs ${
                effectiveCollapsed ? 'justify-center' : ''
              }`}
              title={`Delta WebSocket Feed: ${wsStatus} (${wsLatency}ms)`}
            >
              <span
                className={`w-2 h-2 rounded-full shrink-0 ${
                  wsStatus === 'CONNECTED'
                    ? 'bg-[#10B981]'
                    : wsStatus === 'CONNECTING' || wsStatus === 'RECONNECTING'
                    ? 'bg-[#F59E0B]'
                    : 'bg-[#F87171]'
                }`}
              />
              {!effectiveCollapsed && (
                <>
                  <span className="font-bold tracking-wide text-[#10B981]">
                    {wsStatus === 'CONNECTED' ? 'FEED LIVE' : wsStatus}
                  </span>
                  <span className="text-[#64748B]">·</span>
                  <span className="text-[#94A3B8] tabular-nums">{wsLatency}ms</span>
                </>
              )}
            </div>

            {onToggleSound && (
              <button
                type="button"
                onClick={onToggleSound}
                className="p-1 rounded text-[#94A3B8] hover:text-[#E2E8F0] hover:bg-[#141E30] transition cursor-pointer"
                title={soundMuted ? 'Unmute terminal audio' : 'Mute terminal audio'}
              >
                {soundMuted ? (
                  <VolumeX className="w-3.5 h-3.5 text-[#94A3B8]" />
                ) : (
                  <Volume2 className="w-3.5 h-3.5 text-[#94A3B8]" />
                )}
              </button>
            )}
          </div>

          {onOpenKillSwitch && (
            <button
              type="button"
              onClick={() => {
                if (killSwitchActive && resetKillSwitch) {
                  resetKillSwitch();
                } else {
                  onOpenKillSwitch();
                }
                if (onCloseMobile) onCloseMobile();
              }}
              title={killSwitchActive ? 'Reset Kill Switch to re-enable Auto-Pilot' : 'Emergency Kill Switch: immediately flatten all open positions and cancel pending orders'}
              className={`w-full h-9 rounded inline-flex items-center justify-center gap-2 px-3 bg-[#141E30] hover:bg-[#1B283E] text-[#F87171] border border-[#F87171]/50 font-semibold text-xs tracking-wide shadow-none transition-colors cursor-pointer ${
                effectiveCollapsed ? '!px-0' : ''
              }`}
            >
              <ShieldAlert className="w-3.5 h-3.5 text-[#F87171] shrink-0" />
              {!effectiveCollapsed && (
                <span className="tracking-wide">
                  {killSwitchActive ? 'Reset Kill Switch' : 'Emergency Kill'}
                </span>
              )}
            </button>
          )}
        </div>
      </aside>
    </>
  );
};

export const DeltaAISidebar = DashdarkXSidebar;

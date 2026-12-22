import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AppNotification, NotificationCategory, UpcomingHighImpactEvent } from '../types';
import { MAX_BELL_NOTIFICATIONS } from '../utils/notificationGuard';
import {
  X,
  Bell,
  BellRing,
  CheckCheck,
  Trash2,
  Zap,
  ShieldAlert,
  Cpu,
  Info,
  Target,
  TrendingUp,
  AlertTriangle,
  Smartphone,
} from 'lucide-react';
import { checkPushClientStatus, subscribeToPushNotifications } from '../utils/pushNotificationClient';

type FilterTab = 'ALL' | 'EXECUTIONS' | 'LADDER' | 'MACRO';

interface NotificationCenterProps {
  isOpen: boolean;
  onClose: () => void;
  notifications: AppNotification[];
  upcomingHighImpactEvent?: UpcomingHighImpactEvent | null;
  onMarkAllAsRead: () => void;
  onClearAll: () => void;
  onNavigateToValidator?: () => void;
}

export function inferNotificationCategory(n: AppNotification): NotificationCategory {
  if (n.category === 'EXECUTIONS' || n.category === 'LADDER' || n.category === 'MACRO') {
    return n.category;
  }
  const text = `${n.title} ${n.message} ${n.macroBadge || ''}`.toUpperCase();
  if (
    n.macroBadge ||
    /\b(HIGH-IMPACT|FOMC|CPI|NFP|FED RATE|SEC|SPOT ETF|CRYPTO SHOCK|VOLATILITY SPIKE|FUNDING ANOMALY)\b/.test(text)
  ) {
    return 'MACRO';
  }
  if (
    n.rung ||
    /\b(STEP 0?[1-4]|TP1|TP2|TP3|TP4|BE STOP|BREAKEVEN|9-EMA RUNNER|RUNNER|LADDER)\b/.test(text)
  ) {
    return 'LADDER';
  }
  return 'EXECUTIONS';
}

export const NotificationCenter: React.FC<NotificationCenterProps> = ({
  isOpen,
  onClose,
  notifications,
  upcomingHighImpactEvent = null,
  onMarkAllAsRead,
  onClearAll,
  onNavigateToValidator,
}) => {
  const panelRef = useRef<HTMLDivElement | null>(null);
  const [activeFilter, setActiveFilter] = useState<FilterTab>('ALL');
  const [desktopPermission, setDesktopPermission] = useState<NotificationPermission | 'unsupported'>(() => {
    if (typeof window === 'undefined' || !('Notification' in window)) return 'unsupported';
    return window.Notification.permission;
  });
  const [isPushSubscribed, setIsPushSubscribed] = useState<boolean>(true);
  const [isEnablingPush, setIsEnablingPush] = useState<boolean>(false);

  useEffect(() => {
    if (!isOpen) return;
    if (typeof window !== 'undefined' && 'Notification' in window) {
      setDesktopPermission(window.Notification.permission);
    }
    checkPushClientStatus().then((st) => setIsPushSubscribed(st.subscribed)).catch(() => {});
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  const handleEnableAndroidPush = async () => {
    setIsEnablingPush(true);
    try {
      const res = await subscribeToPushNotifications();
      if (res.success) {
        setIsPushSubscribed(true);
      }
    } finally {
      setIsEnablingPush(false);
    }
  };

  const cappedNotifications = useMemo(
    () => notifications.slice(0, MAX_BELL_NOTIFICATIONS),
    [notifications]
  );

  const counts = useMemo(() => {
    let executions = 0;
    let ladder = 0;
    let macro = 0;
    for (const n of cappedNotifications) {
      const cat = inferNotificationCategory(n);
      if (cat === 'EXECUTIONS') executions += 1;
      else if (cat === 'LADDER') ladder += 1;
      else if (cat === 'MACRO') macro += 1;
    }
    return {
      ALL: cappedNotifications.length,
      EXECUTIONS: executions,
      LADDER: ladder,
      MACRO: macro,
    };
  }, [cappedNotifications]);

  const filteredNotifications = useMemo(() => {
    if (activeFilter === 'ALL') return cappedNotifications;
    return cappedNotifications.filter((n) => inferNotificationCategory(n) === activeFilter);
  }, [cappedNotifications, activeFilter]);

  const handleRequestDesktopPermission = async () => {
    if (typeof window === 'undefined' || !('Notification' in window)) return;
    try {
      const perm = await window.Notification.requestPermission();
      setDesktopPermission(perm);
    } catch {
      // Ignore permission prompt failures in sandboxed frames
    }
  };

  if (!isOpen || typeof document === 'undefined') return null;

  const getIcon = (n: AppNotification, cat: NotificationCategory) => {
    if (cat === 'MACRO') {
      return (
        <AlertTriangle
          className={`w-4 h-4 shrink-0 ${
            n.severity === 'CRITICAL' ? 'text-[#F87171]' : 'text-[#F59E0B]'
          }`}
        />
      );
    }
    if (cat === 'LADDER') {
      return <TrendingUp className="w-4 h-4 text-[#10B981] shrink-0" />;
    }
    switch (n.type) {
      case 'TRADE':
        return <Zap className="w-4 h-4 text-[#38BDF8] shrink-0" />;
      case 'RISK':
        return <ShieldAlert className="w-4 h-4 text-[#F87171] shrink-0" />;
      case 'AI':
        return <Cpu className="w-4 h-4 text-[#38BDF8] shrink-0" />;
      default:
        return <Info className="w-4 h-4 text-[#94A3B8] shrink-0" />;
    }
  };

  const filterTabs: { id: FilterTab; label: string }[] = [
    { id: 'ALL', label: 'All' },
    { id: 'EXECUTIONS', label: 'Executions' },
    { id: 'LADDER', label: 'Ladder' },
    { id: 'MACRO', label: 'High-Impact Macro' },
  ];

  return createPortal(
    <div className="fixed inset-0 z-[9999] flex justify-end">
      {/* Click-outside backdrop */}
      <div
        className="fixed inset-0 bg-[#060B14]/75"
        onClick={onClose}
        aria-hidden="true"
      />

      {/* Notification Menu / Drawer */}
      <div
        ref={panelRef}
        role="dialog"
        aria-label="Real-Time Trading & Macro Notifications"
        className="relative z-[10000] mt-[58px] mr-3 mb-3 max-h-[calc(100vh-70px)] w-full max-w-md panel-delta rounded-md border-[#23324B] flex flex-col overflow-hidden"
      >
        {/* Header */}
        <div className="panel-delta-header h-12 px-4">
          <div className="flex items-center gap-2 min-w-0">
            <Bell className="w-4 h-4 text-[#10B981] shrink-0" />
            <h2 className="panel-delta-title text-[#E2E8F0] normal-case tracking-normal truncate">
              Notification Engine
            </h2>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {!isPushSubscribed && (
              <button
                type="button"
                onClick={handleEnableAndroidPush}
                disabled={isEnablingPush}
                className="btn-delta-sm btn-secondary text-[10px] !px-2 text-[#38BDF8] border-[#38BDF8]/40"
                title="Enable Android & Desktop OS Push Notifications"
              >
                <Smartphone className="w-3 h-3" />
                <span>{isEnablingPush ? 'Enabling...' : 'Enable Push'}</span>
              </button>
            )}
            {desktopPermission === 'default' && (
              <button
                type="button"
                onClick={handleRequestDesktopPermission}
                className="btn-delta-sm btn-secondary text-[10px] !px-2 text-[#38BDF8] border-[#38BDF8]/40"
                title="Enable browser desktop and mobile alerts"
              >
                <BellRing className="w-3 h-3" />
                <span>Enable Alerts</span>
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="btn-delta-sm btn-secondary px-2"
              aria-label="Close notifications"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Upcoming High-Impact Macro Warning Banner (if within 24h) */}
        {upcomingHighImpactEvent && (
          <div
            className={`px-3.5 py-2 border-b flex items-center gap-2 text-[11px] font-mono ${
              upcomingHighImpactEvent.status === 'LIVE' || upcomingHighImpactEvent.status === 'IMMINENT'
                ? 'bg-[#0E1626] border-[#23324B] text-[#F87171]'
                : 'bg-[#0E1626] border-[#23324B] text-[#F59E0B]'
            }`}
          >
            <AlertTriangle
              className={`w-3.5 h-3.5 shrink-0 ${
                upcomingHighImpactEvent.status === 'LIVE' || upcomingHighImpactEvent.status === 'IMMINENT'
                  ? 'text-[#F87171]'
                  : 'text-[#F59E0B]'
              }`}
            />
            <div className="min-w-0 flex-1">
              <div className="font-bold tracking-tight truncate">
                {upcomingHighImpactEvent.badgeText}
              </div>
              <div className="text-[10px] opacity-80 truncate">
                {upcomingHighImpactEvent.title} · {new Date(upcomingHighImpactEvent.timestampMs).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
              </div>
            </div>
          </div>
        )}

        {/* Category Filter Tabs */}
        <div className="px-3 py-2 bg-[#0E1626] border-b border-[#23324B] flex items-center gap-1.5 overflow-x-auto">
          {filterTabs.map((tab) => {
            const isActive = activeFilter === tab.id;
            const count = counts[tab.id];
            const isMacroTab = tab.id === 'MACRO';
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveFilter(tab.id)}
                className={`px-2 py-1 rounded-md text-[10.5px] font-mono font-semibold whitespace-nowrap shrink-0 border transition cursor-pointer flex items-center gap-1 ${
                  isActive
                    ? isMacroTab
                      ? 'bg-[#0E1626] border-[#23324B] text-[#F59E0B]'
                      : 'bg-[#1B283E] border-[#38BDF8]/50 text-[#38BDF8]'
                    : 'bg-[#141E30] border-[#23324B] text-[#94A3B8] hover:text-[#E2E8F0] hover:border-[#38BDF8]/40'
                }`}
              >
                <span>{tab.label}</span>
                <span className="text-[9.5px] px-1 rounded bg-[#060B14] text-[#E2E8F0] tabular-nums">
                  {count}
                </span>
              </button>
            );
          })}
        </div>

        {/* Action Bar */}
        <div className="px-4 py-2 bg-[#060B14] border-b border-[#23324B] flex items-center justify-between text-xs text-[#94A3B8] font-mono-numbers">
          <span>
            {filteredNotifications.length} / {MAX_BELL_NOTIFICATIONS} persisted
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onMarkAllAsRead}
              className="btn-delta-sm btn-secondary"
              title="Mark all notifications as read"
            >
              <CheckCheck className="w-3.5 h-3.5" />
              <span>Mark All Read</span>
            </button>
            <button
              type="button"
              onClick={onClearAll}
              className="btn-delta-sm btn-danger"
              title="Clear all persisted notifications"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>Clear</span>
            </button>
          </div>
        </div>

        {/* Notification List */}
        <div className="flex-1 overflow-y-auto divide-y divide-[#23324B]/60 p-2 space-y-1 bg-[#0A101D]">
          {filteredNotifications.length === 0 ? (
            <div className="py-16 text-center text-[#64748B] text-xs px-4">
              {activeFilter === 'MACRO'
                ? 'No high-impact macro or crypto market shock warnings active. Only FOMC, CPI, NFP, SEC/ETF, BTC 15m volatility spikes (>= 2.5%), and extreme funding anomalies appear here.'
                : activeFilter === 'LADDER'
                ? 'No profit ladder milestones yet. STEP 01 Fee-Buffered BE, STEP 02 First Profit Lock, STEP 03 Mid Profit Ratchet, STEP 04 Target Floor, and RUNNER updates will appear here.'
                : 'No active alerts. Order fills, profit ladder steps, exits, and high-impact macro warnings across all pairs will appear here in real time.'}
            </div>
          ) : (
            filteredNotifications.map((n) => {
              const cat = inferNotificationCategory(n);
              const isConfluence = n.title.includes('CONFLUENCE') || n.message.includes('CONFLUENCE');
              const isCritical = n.severity === 'CRITICAL';
              const isWarning = n.severity === 'WARNING';

              return (
                <div
                  key={n.id}
                  className={`p-3 text-xs space-y-1.5 rounded-md border transition ${
                    cat === 'MACRO'
                      ? isCritical
                        ? 'bg-[#0E1626] border-[#23324B] text-[#E2E8F0]'
                        : 'bg-[#0E1626] border-[#23324B] text-[#E2E8F0]'
                      : n.read
                      ? 'bg-transparent border-transparent text-[#94A3B8]'
                      : 'bg-[#141E30] border-[#23324B] text-[#E2E8F0]'
                  }`}
                >
                  {/* Macro Warning Badge */}
                  {n.macroBadge && (
                    <div
                      className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded text-[10px] font-mono font-bold tracking-wide ${
                        isCritical
                          ? 'bg-[#0E1626] border border-[#23324B] text-[#F87171]'
                          : 'bg-[#0E1626] border border-[#23324B] text-[#F59E0B]'
                      }`}
                    >
                      <AlertTriangle className="w-3 h-3 shrink-0" />
                      <span>{n.macroBadge}</span>
                    </div>
                  )}

                  <div className="flex items-start gap-2">
                    <div className="mt-0.5">{getIcon(n, cat)}</div>
                    <span className="font-semibold text-[#E2E8F0] leading-snug flex-1">
                      {n.title}
                    </span>
                    <span className="text-[10px] text-[#64748B] ml-auto font-mono-numbers shrink-0">
                      {new Date(n.timestamp).toLocaleTimeString([], {
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    </span>
                  </div>

                  {/* Structured Meta Chips (Symbol / Rung / Strategy / USD & INR PnL) */}
                  {(n.symbol || n.rung || n.strategy || typeof n.pnlUsd === 'number') && (
                    <div className="flex flex-wrap items-center gap-1.5 pl-6">
                      {n.symbol && (
                        <span className="px-1.5 py-0.5 rounded bg-[#0E1626] border border-[#23324B] text-[10px] font-mono font-bold text-[#38BDF8]">
                          {n.symbol}
                        </span>
                      )}
                      {n.rung && (
                        <span className="px-1.5 py-0.5 rounded bg-[#1B283E] border border-[#23324B] text-[10px] font-mono font-bold text-[#10B981]">
                          {n.rung}
                        </span>
                      )}
                      {n.strategy && (
                        <span className="px-1.5 py-0.5 rounded bg-[#0E1626] border border-[#23324B] text-[10px] font-mono text-[#E2E8F0]">
                          {n.strategy}
                        </span>
                      )}
                      {typeof n.pnlUsd === 'number' && Number.isFinite(n.pnlUsd) && (
                        <span
                          className={`px-1.5 py-0.5 rounded text-[10px] font-mono font-bold tabular-nums border ${
                            n.pnlUsd >= 0
                              ? 'bg-[#0E1626] border-[#23324B] text-[#10B981]'
                              : isWarning || isCritical
                              ? 'bg-[#0E1626] border-[#23324B] text-[#F87171]'
                              : 'bg-[#0E1626] border-[#23324B] text-[#F87171]'
                          }`}
                        >
                          {n.pnlUsd >= 0 ? '+' : '-'}${Math.abs(n.pnlUsd).toFixed(2)} (
                          {n.pnlUsd >= 0 ? '+' : '-'}₹
                          {Math.abs(
                            typeof n.pnlInr === 'number' ? n.pnlInr : Math.round(n.pnlUsd * 85)
                          ).toLocaleString('en-IN')}
                          )
                        </span>
                      )}
                    </div>
                  )}

                  <p className="text-[11px] leading-relaxed text-[#94A3B8] pl-6">
                    {n.message}
                  </p>

                  {isConfluence && onNavigateToValidator && (
                    <div className="pl-6 pt-1">
                      <button
                        type="button"
                        onClick={() => {
                          onClose();
                          onNavigateToValidator();
                        }}
                        className="btn-delta-sm btn-primary"
                      >
                        <Target className="w-3 h-3" />
                        <span>Inspect Signal Validator</span>
                      </button>
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>,
    document.body
  );
};

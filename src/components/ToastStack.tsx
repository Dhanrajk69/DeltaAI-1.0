import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'framer-motion';
import {
  X,
  CheckCircle2,
  Zap,
  ShieldAlert,
  Cpu,
  Info,
  BellRing,
  Award,
} from 'lucide-react';
import { AppNotification } from '../types';

export const TOAST_AUTO_DISMISS_MS = 10_000;

export interface ToastItem {
  id: string;
  title: string;
  message: string;
  type: AppNotification['type'];
  timestamp: number;
  durationMs?: number;
  actionLabel?: string;
  onAction?: () => void;
}

interface ToastCardItemProps {
  toast: ToastItem;
  onDismiss: (id: string) => void;
}

const getToastVisuals = (toast: ToastItem) => {
  const combined = `${toast.title} ${toast.message}`.toLowerCase();
  const isGradeASignal =
    combined.includes('grade a') &&
    (combined.includes('signal') || combined.includes('alert') || combined.includes('setup'));
  const isSavedOrSynced =
    combined.includes('saved') ||
    combined.includes('synced') ||
    combined.includes('verified') ||
    combined.includes('connected') ||
    combined.includes('filled') ||
    combined.includes('executed') ||
    combined.includes('closed');
  const isVolatility = combined.includes('volatility breach');

  if (isGradeASignal) {
    return {
      borderClass: 'border-[#23324B]',
      iconWrapClass: 'bg-[#0E1626] border-[#23324B] text-[#F59E0B]',
      progressClass: 'bg-[#F59E0B]',
      icon: <Award className="w-4 h-4" aria-hidden="true" />,
    };
  }

  if (toast.type === 'RISK') {
    return {
      borderClass: 'border-[#23324B]',
      iconWrapClass: 'bg-[#0E1626] border-[#23324B] text-[#F87171]',
      progressClass: 'bg-[#F87171]',
      icon: isVolatility ? (
        <BellRing className="w-4 h-4" aria-hidden="true" />
      ) : (
        <ShieldAlert className="w-4 h-4" aria-hidden="true" />
      ),
    };
  }

  if (toast.type === 'TRADE') {
    return {
      borderClass: 'border-[#23324B]',
      iconWrapClass: 'bg-[#0E1626] border-[#23324B] text-[#10B981]',
      progressClass: 'bg-[#10B981]',
      icon: isSavedOrSynced ? (
        <CheckCircle2 className="w-4 h-4" aria-hidden="true" />
      ) : (
        <Zap className="w-4 h-4" aria-hidden="true" />
      ),
    };
  }

  if (toast.type === 'AI') {
    return {
      borderClass: 'border-[#38BDF8]/50',
      iconWrapClass: 'bg-[#1B283E] border-[#38BDF8]/45 text-[#38BDF8]',
      progressClass: 'bg-[#38BDF8]',
      icon: <Cpu className="w-4 h-4" aria-hidden="true" />,
    };
  }

  return {
    borderClass: isSavedOrSynced ? 'border-[#23324B]' : 'border-[#38BDF8]/45',
    iconWrapClass: isSavedOrSynced
      ? 'bg-[#0E1626] border-[#23324B] text-[#10B981]'
      : 'bg-[#1B283E] border-[#38BDF8]/45 text-[#38BDF8]',
    progressClass: isSavedOrSynced ? 'bg-[#10B981]' : 'bg-[#38BDF8]',
    icon: isSavedOrSynced ? (
      <CheckCircle2 className="w-4 h-4" aria-hidden="true" />
    ) : (
      <Info className="w-4 h-4" aria-hidden="true" />
    ),
  };
};

const ToastCardItem: React.FC<ToastCardItemProps> = ({ toast, onDismiss }) => {
  const durationMs = Math.min(TOAST_AUTO_DISMISS_MS, Math.max(1000, toast.durationMs ?? TOAST_AUTO_DISMISS_MS));
  const [isPaused, setIsPaused] = useState(false);
  const [progressPct, setProgressPct] = useState(100);

  const remainingMsRef = useRef<number>(durationMs);
  const startedAtRef = useRef<number>(0);
  const dismissedRef = useRef<boolean>(false);
  const onDismissRef = useRef(onDismiss);
  onDismissRef.current = onDismiss;

  useEffect(() => {
    if (isPaused || dismissedRef.current) return;

    const currentRemaining = remainingMsRef.current;
    if (currentRemaining <= 0) {
      dismissedRef.current = true;
      onDismissRef.current(toast.id);
      return;
    }

    startedAtRef.current = performance.now();

    // Guaranteed timeout so backgrounded tabs still dismiss strictly within 10s
    const timeoutId = window.setTimeout(() => {
      if (!dismissedRef.current) {
        dismissedRef.current = true;
        onDismissRef.current(toast.id);
      }
    }, currentRemaining);

    // Smooth 60fps progress bar countdown
    let rafId = 0;
    const tick = () => {
      if (dismissedRef.current) return;
      const elapsed = performance.now() - startedAtRef.current;
      const left = Math.max(0, currentRemaining - elapsed);
      setProgressPct((left / durationMs) * 100);
      if (left > 0) {
        rafId = window.requestAnimationFrame(tick);
      }
    };
    rafId = window.requestAnimationFrame(tick);

    return () => {
      window.clearTimeout(timeoutId);
      window.cancelAnimationFrame(rafId);
      const elapsed = performance.now() - startedAtRef.current;
      remainingMsRef.current = Math.max(0, currentRemaining - elapsed);
    };
  }, [isPaused, toast.id, durationMs]);

  const handleClose = () => {
    if (dismissedRef.current) return;
    dismissedRef.current = true;
    onDismiss(toast.id);
  };

  const visuals = getToastVisuals(toast);

  return (
    <motion.div
      layout
      role={toast.type === 'RISK' ? 'alert' : 'status'}
      aria-live={toast.type === 'RISK' ? 'assertive' : 'polite'}
      initial={{ opacity: 0, x: 24, y: -6, scale: 0.96 }}
      animate={{ opacity: 1, x: 0, y: 0, scale: 1 }}
      exit={{ opacity: 0, x: 24, scale: 0.95 }}
      transition={{ duration: 0.18, ease: 'easeOut' }}
      onMouseEnter={() => setIsPaused(true)}
      onMouseLeave={() => setIsPaused(false)}
      onFocus={() => setIsPaused(true)}
      onBlur={() => setIsPaused(false)}
      className={`pointer-events-auto relative overflow-hidden rounded-lg bg-[#141E30] border ${visuals.borderClass} shadow-none text-[#E2E8F0]`}
    >
      <div className="flex items-start gap-2.5 px-3.5 pt-3 pb-3.5">
        <div
          className={`w-7 h-7 rounded-md border flex items-center justify-center shrink-0 mt-0.5 ${visuals.iconWrapClass}`}
        >
          {visuals.icon}
        </div>

        <div className="min-w-0 flex-1">
          <div className="flex items-start justify-between gap-2">
            <span className="text-xs font-bold text-[#E2E8F0] leading-snug truncate">
              {toast.title}
            </span>
            <button
              type="button"
              onClick={handleClose}
              aria-label={`Close notification: ${toast.title}`}
              className="shrink-0 -mt-0.5 -mr-1 p-1 rounded-md text-[#94A3B8] hover:text-[#E2E8F0] hover:bg-[#1B283E] transition-colors cursor-pointer"
            >
              <X className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          </div>

          <p className="mt-1 text-[11px] text-[#94A3B8] leading-snug line-clamp-3 break-words">
            {toast.message}
          </p>

          {toast.actionLabel && toast.onAction && (
            <div className="mt-2 flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  toast.onAction?.();
                  handleClose();
                }}
                className="btn-delta-sm btn-secondary text-[10px]"
              >
                {toast.actionLabel}
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Subtle 10s countdown progress bar (pauses on hover) */}
      <div className="h-[2.5px] w-full bg-[#060B14] overflow-hidden">
        <div
          className={`h-full ${visuals.progressClass} transition-none`}
          style={{
            width: `${Math.max(0, Math.min(100, progressPct))}%`,
            opacity: isPaused ? 0.55 : 0.92,
          }}
        />
      </div>
    </motion.div>
  );
};

interface ToastStackProps {
  toasts: ToastItem[];
  onDismiss: (id: string) => void;
}

export const ToastStack: React.FC<ToastStackProps> = ({ toasts, onDismiss }) => {
  if (typeof document === 'undefined' || toasts.length === 0) return null;

  return createPortal(
    <div
      aria-label="Notifications"
      className="fixed top-16 right-4 z-[95] flex flex-col gap-2.5 w-80 sm:w-[360px] max-w-[calc(100vw-2rem)] pointer-events-none"
    >
      <AnimatePresence initial={false}>
        {toasts.map((toast) => (
          <ToastCardItem key={toast.id} toast={toast} onDismiss={onDismiss} />
        ))}
      </AnimatePresence>
    </div>,
    document.body
  );
};

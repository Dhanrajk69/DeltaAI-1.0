import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';

export interface PortalPopoverProps {
  isOpen: boolean;
  onClose: () => void;
  triggerRef: React.RefObject<HTMLElement | null>;
  align?: 'left' | 'right' | 'center';
  preferredSide?: 'bottom' | 'top';
  offset?: number;
  viewportPadding?: number;
  matchTriggerWidth?: boolean;
  role?: 'dialog' | 'menu' | 'listbox' | 'tooltip';
  ariaLabel?: string;
  id?: string;
  className?: string;
  pointerEventsNone?: boolean;
  closeOnOutsideClick?: boolean;
  closeOnEscape?: boolean;
  children: React.ReactNode;
}

interface PopoverPosition {
  top: number;
  left: number;
  maxHeight: number;
  minWidth?: number;
  resolvedSide: 'bottom' | 'top';
  ready: boolean;
}

export const PortalPopover: React.FC<PortalPopoverProps> = ({
  isOpen,
  onClose,
  triggerRef,
  align = 'left',
  preferredSide = 'bottom',
  offset = 8,
  viewportPadding = 8,
  matchTriggerWidth = false,
  role = 'dialog',
  ariaLabel,
  id,
  className = '',
  pointerEventsNone = false,
  closeOnOutsideClick = true,
  closeOnEscape = true,
  children,
}) => {
  const shouldReduceMotion = useReducedMotion();
  const panelRef = useRef<HTMLDivElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const [pos, setPos] = useState<PopoverPosition>({
    top: -9999,
    left: -9999,
    maxHeight: 520,
    resolvedSide: preferredSide,
    ready: false,
  });

  const updatePosition = useCallback(() => {
    if (typeof window === 'undefined') return;
    const triggerEl = triggerRef.current;
    if (!triggerEl) return;

    const triggerRect = triggerEl.getBoundingClientRect();
    const panelEl = panelRef.current;
    const vw = window.innerWidth;
    const vh = window.innerHeight;

    const measuredWidth = panelEl
      ? Math.max(panelEl.offsetWidth, panelEl.getBoundingClientRect().width)
      : matchTriggerWidth
      ? triggerRect.width
      : 280;
    const panelWidth = Math.min(measuredWidth, Math.max(120, vw - viewportPadding * 2));
    const measuredHeight = panelEl
      ? Math.max(panelEl.offsetHeight, panelEl.getBoundingClientRect().height)
      : 220;

    // Horizontal alignment + strict viewport clamping
    let rawLeft: number;
    if (align === 'right') {
      rawLeft = triggerRect.right - panelWidth;
    } else if (align === 'center') {
      rawLeft = triggerRect.left + triggerRect.width / 2 - panelWidth / 2;
    } else {
      rawLeft = triggerRect.left;
    }
    const clampedLeft = Math.min(
      Math.max(viewportPadding, rawLeft),
      Math.max(viewportPadding, vw - panelWidth - viewportPadding)
    );

    // Vertical auto-flipping when near bottom or top viewport edge
    const spaceBelow = Math.max(0, vh - triggerRect.bottom - offset - viewportPadding);
    const spaceAbove = Math.max(0, triggerRect.top - offset - viewportPadding);

    let resolvedSide: 'bottom' | 'top' = preferredSide;
    if (preferredSide === 'bottom') {
      if (measuredHeight > spaceBelow && spaceAbove > spaceBelow) {
        resolvedSide = 'top';
      }
    } else {
      if (measuredHeight > spaceAbove && spaceBelow > spaceAbove) {
        resolvedSide = 'bottom';
      }
    }

    const availableVertical = Math.max(120, resolvedSide === 'bottom' ? spaceBelow : spaceAbove);
    const effectiveHeight = Math.min(measuredHeight, availableVertical);

    let top: number;
    if (resolvedSide === 'bottom') {
      top = triggerRect.bottom + offset;
      if (top + effectiveHeight > vh - viewportPadding) {
        top = Math.max(viewportPadding, vh - viewportPadding - effectiveHeight);
      }
    } else {
      top = triggerRect.top - offset - effectiveHeight;
      if (top < viewportPadding) {
        top = viewportPadding;
      }
    }

    setPos({
      top: Math.round(top),
      left: Math.round(clampedLeft),
      maxHeight: Math.round(availableVertical),
      minWidth: matchTriggerWidth ? Math.round(triggerRect.width) : undefined,
      resolvedSide,
      ready: true,
    });
  }, [triggerRef, align, preferredSide, offset, viewportPadding, matchTriggerWidth]);

  // Measure immediately on open and whenever content resizes
  useLayoutEffect(() => {
    if (!isOpen) {
      setPos((prev) => (prev.ready ? { ...prev, ready: false } : prev));
      return;
    }

    updatePosition();
    const rafId = window.requestAnimationFrame(() => updatePosition());

    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined' && panelRef.current) {
      resizeObserver = new ResizeObserver(() => updatePosition());
      resizeObserver.observe(panelRef.current);
    }

    window.addEventListener('resize', updatePosition, { passive: true });
    // Capture phase catches scrolling inside nested overflow containers as well as window scroll
    window.addEventListener('scroll', updatePosition, true);

    return () => {
      window.cancelAnimationFrame(rafId);
      if (resizeObserver) resizeObserver.disconnect();
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
    };
  }, [isOpen, updatePosition]);

  // Escape key & outside-click dismissal
  useEffect(() => {
    if (!isOpen) return;

    const handlePointerDown = (e: MouseEvent | TouchEvent) => {
      if (!closeOnOutsideClick) return;
      const target = e.target as Node | null;
      if (!target) return;
      if (panelRef.current?.contains(target)) return;
      if (triggerRef.current?.contains(target)) return;
      onCloseRef.current();
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (closeOnEscape && e.key === 'Escape') {
        e.stopPropagation();
        onCloseRef.current();
      }
    };

    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('touchstart', handlePointerDown, { passive: true });
    document.addEventListener('keydown', handleKeyDown);

    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('touchstart', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen, closeOnOutsideClick, closeOnEscape, triggerRef]);

  if (typeof document === 'undefined') return null;

  const yOffset = pos.resolvedSide === 'top' ? 4 : -4;

  return createPortal(
    <AnimatePresence>
      {isOpen && (
        <motion.div
          ref={panelRef}
          id={id}
          role={role}
          aria-label={ariaLabel}
          initial={shouldReduceMotion ? { opacity: 0 } : { opacity: 0, y: yOffset, scale: 0.98 }}
          animate={{ opacity: pos.ready ? 1 : 0, y: 0, scale: 1 }}
          exit={shouldReduceMotion ? { opacity: 0 } : { opacity: 0, y: yOffset, scale: 0.98 }}
          transition={{ duration: shouldReduceMotion ? 0.06 : 0.15, ease: [0.16, 1, 0.3, 1] }}
          style={{
            position: 'fixed',
            top: `${pos.top}px`,
            left: `${pos.left}px`,
            maxHeight: `${pos.maxHeight}px`,
            minWidth: pos.minWidth ? `${pos.minWidth}px` : undefined,
            maxWidth: `calc(100vw - ${viewportPadding * 2}px)`,
          }}
          className={`z-[9999] overflow-y-auto ${pointerEventsNone ? 'pointer-events-none' : ''} ${className}`}
        >
          {children}
        </motion.div>
      )}
    </AnimatePresence>,
    document.body
  );
};

export const PortalDropdown = PortalPopover;
export default PortalPopover;

import React, { useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronUp } from 'lucide-react';
import { useLayoutPriority } from '../context/LayoutPriorityContext';

export interface CollapsibleTierPanelProps {
  /** Stable identifier for the Tier 3 diagnostic/setup panel */
  id: string;
  /** Primary title shown in the 1-line summary header */
  title: string;
  /** Optional small tier classification tag (e.g. "TIER 3 · SETUP" or "TIER 3 · DIAGNOSTIC") */
  tierLabel?: string;
  /** Optional icon rendered inside the header badge */
  icon?: React.ReactNode;
  /** Compact 1-line status summary rendered in the header bar */
  summary?: React.ReactNode;
  /** Optional extra controls rendered right next to the Expand/Collapse toggle */
  headerActions?: React.ReactNode;
  /** Accent border styling class when collapsed or expanded */
  accentClass?: string;
  /** Whether the panel starts expanded when no live position is active and layoutMode is AUTO */
  defaultExpandedWhenIdle?: boolean;
  /** Optional extra wrapper className */
  className?: string;
  /** Optional padding override for body wrapper */
  bodyClassName?: string;
  children: React.ReactNode;
}

export const CollapsibleTierPanel: React.FC<CollapsibleTierPanelProps> = ({
  id,
  title,
  tierLabel = 'TIER 3 · SETUP',
  icon,
  summary,
  headerActions,
  accentClass = 'border-[#23324B]',
  defaultExpandedWhenIdle = false,
  className = '',
  bodyClassName = '',
  children,
}) => {
  const {
    layoutMode,
    effectiveCompact,
    hasActiveLivePosition,
    syncGeneration,
    globalTargetExpanded,
  } = useLayoutPriority();

  const computeDefaultOpen = () => {
    if (layoutMode === 'COMPACT') return false;
    if (layoutMode === 'EXPANDED') return true;
    return hasActiveLivePosition ? false : defaultExpandedWhenIdle;
  };

  const [isOpen, setIsOpen] = useState<boolean>(computeDefaultOpen);
  const lastGenRef = useRef<number>(syncGeneration);
  const prevEffectiveCompactRef = useRef<boolean>(effectiveCompact);

  // Respond to global header toggles or live-position auto-collapse events
  useEffect(() => {
    if (syncGeneration !== lastGenRef.current) {
      lastGenRef.current = syncGeneration;
      if (globalTargetExpanded !== null) {
        setIsOpen(globalTargetExpanded);
      } else {
        setIsOpen(hasActiveLivePosition ? false : defaultExpandedWhenIdle);
      }
      prevEffectiveCompactRef.current = effectiveCompact;
      return;
    }

    // If effectiveCompact flips to true (e.g. a live position opened right after mount), auto-collapse
    if (!prevEffectiveCompactRef.current && effectiveCompact) {
      setIsOpen(false);
    }
    prevEffectiveCompactRef.current = effectiveCompact;
  }, [
    syncGeneration,
    globalTargetExpanded,
    effectiveCompact,
    hasActiveLivePosition,
    defaultExpandedWhenIdle,
  ]);

  return (
    <section
      data-tier-panel={id}
      className={`min-w-0 max-w-full rounded-lg border bg-[#141E30] transition-colors ${accentClass} ${className}`}
    >
      <div
        role="button"
        tabIndex={0}
        aria-expanded={isOpen}
        onClick={() => setIsOpen((prev) => !prev)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            setIsOpen((prev) => !prev);
          }
        }}
        className={`w-full flex flex-wrap items-center justify-between gap-2.5 px-4 py-2.5 cursor-pointer select-none transition-colors ${
          isOpen
            ? 'border-b border-[#23324B] bg-[#0E1626] rounded-t-lg'
            : 'rounded-lg'
        }`}
      >
        <div className="flex flex-wrap items-center gap-2.5 min-w-[220px] flex-1">
          {icon && (
            <div className="shrink-0 w-7 h-7 rounded-md bg-[#060B14] border border-[#23324B] flex items-center justify-center">
              {icon}
            </div>
          )}
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <span className="text-[11px] font-bold uppercase tracking-wider text-[#E2E8F0]">
              {title}
            </span>
            <span className="text-[9px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded bg-[#0E1626] border border-[#23324B] text-[#94A3B8]">
              {tierLabel}
            </span>
            {!isOpen && effectiveCompact && hasActiveLivePosition && layoutMode === 'AUTO' && (
              <span className="text-[9px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded bg-[#1B283E] border border-[#23324B] text-[#F59E0B]">
                Auto-Collapsed · Live Position
              </span>
            )}
          </div>
          {summary && (
            <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-mono text-[#94A3B8] min-w-0">
              {summary}
            </div>
          )}
        </div>

        <div
          className="flex items-center gap-2 shrink-0"
          onClick={(e) => e.stopPropagation()}
        >
          {headerActions}
          <button
            type="button"
            onClick={() => setIsOpen((prev) => !prev)}
            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md border text-[10px] font-bold uppercase tracking-wider transition-colors cursor-pointer ${
              isOpen
                ? 'bg-[#141E30] border-[#23324B] text-[#94A3B8] hover:text-[#E2E8F0] hover:border-[#38BDF8]/50'
                : 'bg-[#1B283E] border-[#38BDF8]/50 text-[#38BDF8] hover:bg-[#1B283E]/80'
            }`}
          >
            {isOpen ? (
              <>
                <ChevronUp className="w-3.5 h-3.5" />
                <span>Collapse</span>
              </>
            ) : (
              <>
                <ChevronDown className="w-3.5 h-3.5" />
                <span>Expand</span>
              </>
            )}
          </button>
        </div>
      </div>

      {isOpen && (
        <div className={`min-w-0 max-w-full ${bodyClassName}`}>
          {children}
        </div>
      )}
    </section>
  );
};

export default CollapsibleTierPanel;

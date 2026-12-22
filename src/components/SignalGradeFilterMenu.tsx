import React, { useState, useRef } from 'react';
import { Filter, Check, ChevronDown, RotateCcw } from 'lucide-react';
import { PortalPopover } from './PortalPopover';

export interface VisibleSignalGrades {
  A: boolean;
  B: boolean;
  C: boolean;
}

export interface SignalGradeCounts {
  A: number;
  B: number;
  C: number;
}

interface SignalGradeFilterMenuProps {
  visibleGrades: VisibleSignalGrades;
  onToggleGrade: (grade: keyof VisibleSignalGrades) => void;
  onResetAll: () => void;
  counts?: SignalGradeCounts;
}

const GRADE_OPTIONS: Array<{
  key: keyof VisibleSignalGrades;
  label: string;
  threshold: string;
  description: string;
  badgeClass: string;
  checkActiveClass: string;
}> = [
  {
    key: 'A',
    label: 'Grade A',
    threshold: 'A+ / A · ≥78%',
    description: 'High-conviction institutional confluence',
    badgeClass: 'bg-[#1B283E] border-[#23324B] text-[#10B981]',
    checkActiveClass: 'bg-[#0E1626] border-[#10B981] text-[#10B981]',
  },
  {
    key: 'B',
    label: 'Grade B',
    threshold: 'B+ / B · 55–77%',
    description: 'Moderate tactical confirmation setups',
    badgeClass: 'bg-[#1B283E] border-[#23324B] text-[#F59E0B]',
    checkActiveClass: 'bg-[#0E1626] border-[#F59E0B] text-[#F59E0B]',
  },
  {
    key: 'C',
    label: 'Grade C',
    threshold: 'C · <55%',
    description: 'Low-conviction watchlist / noise',
    badgeClass: 'bg-[#1B283E] border-[#23324B] text-[#94A3B8]',
    checkActiveClass: 'bg-[#1B283E] border-[#38BDF8] text-[#E2E8F0]',
  },
];

export const SignalGradeFilterMenu: React.FC<SignalGradeFilterMenuProps> = React.memo(({
  visibleGrades,
  onToggleGrade,
  onResetAll,
  counts,
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);

  const activeKeys = (['A', 'B', 'C'] as const).filter((k) => visibleGrades[k]);
  const isAllVisible = activeKeys.length === 3;
  const isFiltered = !isAllVisible;

  const summaryLabel = isAllVisible
    ? 'All Grades'
    : activeKeys.length === 0
    ? 'None'
    : activeKeys.join(' · ');

  return (
    <div className="relative">
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setIsOpen((prev) => !prev)}
        aria-expanded={isOpen}
        aria-haspopup="menu"
        aria-label={`Filter signals by grade (${summaryLabel})`}
        title="Toggle visibility of Grade A, Grade B, and Grade C signals"
        className={`h-7 px-2.5 rounded-md inline-flex items-center gap-1.5 font-semibold text-[10px] border transition-colors cursor-pointer whitespace-nowrap shrink-0 shadow-none ${
          isFiltered
            ? 'bg-[#1B283E] border-[#38BDF8]/50 text-[#38BDF8]'
            : isOpen
            ? 'bg-[#1B283E] border-[#38BDF8]/50 text-[#E2E8F0]'
            : 'bg-[#141E30] hover:bg-[#1B283E] border-[#23324B] text-[#94A3B8] hover:text-[#38BDF8]'
        }`}
      >
        <Filter className={`w-3 h-3 shrink-0 ${isFiltered ? 'text-[#38BDF8]' : 'text-[#94A3B8]'}`} />
        <span>Grades:</span>
        <span className="font-mono-numbers tabular-nums font-bold">{summaryLabel}</span>
        <ChevronDown
          className={`w-3 h-3 shrink-0 text-[#94A3B8] transition-transform duration-150 ${
            isOpen ? 'rotate-180 text-[#38BDF8]' : ''
          }`}
        />
      </button>

      <PortalPopover
        isOpen={isOpen}
        onClose={() => setIsOpen(false)}
        triggerRef={triggerRef}
        align="right"
        offset={6}
        role="menu"
        ariaLabel="Signal Grade Visibility Filter"
        className="w-64 rounded-lg bg-[#0E1626] border border-[#23324B] p-2 shadow-none"
      >
            <div className="flex items-center justify-between gap-2 px-1.5 pb-1.5 mb-1.5 border-b border-[#23324B]">
              <span className="text-[10px] font-bold uppercase tracking-wider text-[#E2E8F0] whitespace-nowrap">
                Signal Grade Filter
              </span>
              {isFiltered && (
                <button
                  type="button"
                  onClick={onResetAll}
                  className="inline-flex items-center gap-1 text-[10px] font-semibold text-[#38BDF8] hover:text-[#E2E8F0] transition-colors cursor-pointer whitespace-nowrap"
                >
                  <RotateCcw className="w-2.5 h-2.5" />
                  <span>Show All</span>
                </button>
              )}
            </div>

            <div className="space-y-1">
              {GRADE_OPTIONS.map((opt) => {
                const isChecked = visibleGrades[opt.key];
                const count = counts?.[opt.key] ?? 0;
                return (
                  <button
                    key={opt.key}
                    type="button"
                    role="menuitemcheckbox"
                    aria-checked={isChecked}
                    onClick={() => onToggleGrade(opt.key)}
                    className={`w-full text-left px-2 py-1.5 rounded-md border transition-colors flex items-start gap-2 cursor-pointer ${
                      isChecked
                        ? 'bg-[#141E30] border-[#23324B] hover:border-[#38BDF8]/45'
                        : 'bg-[#060B14] border-[#23324B]/60 opacity-60 hover:opacity-85'
                    }`}
                  >
                    <span
                      className={`mt-0.5 w-4 h-4 rounded border flex items-center justify-center shrink-0 transition-colors ${
                        isChecked
                          ? opt.checkActiveClass
                          : 'bg-[#060B14] border-[#23324B] text-transparent'
                      }`}
                    >
                      <Check className="w-3 h-3" />
                    </span>

                    <div className="flex-1 min-w-0">
                      <div className="flex items-center justify-between gap-1.5">
                        <span className="inline-flex items-center gap-1.5 min-w-0">
                          <span
                            className={`px-1.5 py-0.5 rounded text-[9.5px] font-bold border leading-none whitespace-nowrap ${opt.badgeClass}`}
                          >
                            {opt.label}
                          </span>
                          <span className="text-[10px] font-mono-numbers tabular-nums text-[#94A3B8] whitespace-nowrap truncate">
                            {opt.threshold}
                          </span>
                        </span>
                        <span className="text-[10px] font-mono-numbers tabular-nums font-bold text-[#94A3B8] shrink-0">
                          {count}
                        </span>
                      </div>
                      <p className="text-[10px] text-[#94A3B8] mt-0.5 leading-snug truncate">
                        {opt.description}
                      </p>
                    </div>
                  </button>
                );
              })}
            </div>
      </PortalPopover>
    </div>
  );
});

import React, { useState } from 'react';
import {
  MousePointer2,
  TrendingUp,
  Minus,
  Square,
  ArrowUpRight,
  ArrowDownRight,
  Undo2,
  Redo2,
  Trash2,
  Play,
  Pause,
  SkipBack,
  SkipForward,
  X,
  Save,
  Bookmark,
  Link2,
  Activity,
  ShieldAlert,
  History,
} from 'lucide-react';
import {
  type AnnotationDensity,
  type ChartDataHealthResult,
  type ChartDiagnosticEvent,
  type ChartDrawingTool,
  type ChartLayoutSnapshot,
  REPLAY_SPEEDS,
} from '../utils/chartEnhancements';
import { PortalPopover } from './PortalPopover';

/* ────────────────────────────── DATA HEALTH BADGE ────────────────────────────── */

export const ChartDataHealthBadge: React.FC<{
  health: ChartDataHealthResult;
  lastClosedBarTimeMs?: number | null;
  isReplayMode?: boolean;
}> = ({ health, lastClosedBarTimeMs, isReplayMode }) => {
  if (isReplayMode) {
    return (
      <span
        data-testid="chart-health-badge"
        className="inline-flex items-center gap-1 h-6 px-1.5 rounded border border-amber-500/60 bg-amber-500/15 text-amber-300 font-mono text-[9.5px] font-bold tracking-wide whitespace-nowrap shrink-0"
        title="Historical bar replay active — live trading disabled"
      >
        <span className="w-1.5 h-1.5 rounded-full bg-amber-400" />
        REPLAY
      </span>
    );
  }

  const closedLabel =
    typeof lastClosedBarTimeMs === 'number' && lastClosedBarTimeMs > 0
      ? `Last closed bar: ${new Date(lastClosedBarTimeMs).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}`
      : 'Awaiting closed bar';

  const styleMap: Record<ChartDataHealthResult['status'], { pill: string; dot: string }> = {
    LIVE: {
      pill: 'border-[#10B981]/40 bg-[#10B981]/10 text-[#34D399]',
      dot: 'bg-[#10B981]',
    },
    DELAYED: {
      pill: 'border-[#F59E0B]/50 bg-[#F59E0B]/10 text-[#FCD34D]',
      dot: 'bg-[#F59E0B]',
    },
    STALE: {
      pill: 'border-[#F87171]/60 bg-[#F87171]/15 text-[#FCA5A5]',
      dot: 'bg-[#F87171]',
    },
    DISCONNECTED: {
      pill: 'border-[#F87171]/70 bg-[#7F1D1D]/40 text-[#FCA5A5]',
      dot: 'bg-[#EF4444]',
    },
  };
  const s = styleMap[health.status];

  return (
    <span
      data-testid="chart-health-badge"
      className={`inline-flex items-center gap-1 h-6 px-1.5 rounded border font-mono text-[9.5px] font-bold tracking-wide whitespace-nowrap shrink-0 ${s.pill}`}
      title={`${health.reason} · ${closedLabel}`}
    >
      <span className={`w-1.5 h-1.5 rounded-full ${s.dot} ${health.status === 'LIVE' ? 'animate-pulse' : ''}`} />
      <span>{health.label}</span>
      {(health.status === 'DELAYED' || health.status === 'STALE') && (
        <span className="opacity-80">{health.packetAgeSec.toFixed(0)}s</span>
      )}
    </span>
  );
};

/* ────────────────────────────── DRAWING TOOLBAR STRIP ────────────────────────────── */

const DRAWING_TOOLS: { id: ChartDrawingTool; label: string; title: string; icon: React.ReactNode }[] = [
  { id: 'SELECT', label: 'Ptr', title: 'Select / Pan & Zoom (Esc)', icon: <MousePointer2 className="w-3 h-3" /> },
  { id: 'TRENDLINE', label: 'Line', title: 'Trendline (2 clicks)', icon: <TrendingUp className="w-3 h-3" /> },
  { id: 'HLINE', label: 'H-Ln', title: 'Horizontal Price Line (1 click)', icon: <Minus className="w-3 h-3" /> },
  { id: 'RANGE_BOX', label: 'Box', title: 'Measurement Range Box (2 clicks)', icon: <Square className="w-3 h-3" /> },
  { id: 'RR_LONG', label: 'L-RR', title: 'Long Risk/Reward Projection (2 clicks)', icon: <ArrowUpRight className="w-3 h-3" /> },
  { id: 'RR_SHORT', label: 'S-RR', title: 'Short Risk/Reward Projection (2 clicks)', icon: <ArrowDownRight className="w-3 h-3" /> },
];

export const ChartDrawingToolbar: React.FC<{
  activeTool: ChartDrawingTool;
  onSelectTool: (tool: ChartDrawingTool) => void;
  drawingCount: number;
  canRedo?: boolean;
  onUndo: () => void;
  onRedo?: () => void;
  onClearAll: () => void;
  onClose: () => void;
}> = ({ activeTool, onSelectTool, drawingCount, canRedo = false, onUndo, onRedo, onClearAll, onClose }) => {
  return (
    <div
      data-testid="chart-drawing-toolbar"
      className="flex flex-wrap items-center justify-between gap-1.5 bg-[#0E1626] border-b border-[#23324B] px-2.5 py-1 text-[10px] font-mono shrink-0"
    >
      <div className="flex flex-wrap items-center gap-1">
        {DRAWING_TOOLS.map((tool) => {
          const active = activeTool === tool.id;
          return (
            <button
              key={tool.id}
              type="button"
              onClick={() => onSelectTool(tool.id)}
              title={tool.title}
              className={`inline-flex items-center gap-1 px-2 py-1 rounded border transition cursor-pointer ${
                active
                  ? 'bg-[#38BDF8]/15 border-[#38BDF8]/60 text-[#38BDF8] font-bold'
                  : 'bg-[#141E30] border-[#23324B] text-[#94A3B8] hover:text-[#E2E8F0] hover:bg-[#1B283E]'
              }`}
            >
              {tool.icon}
              <span className="hidden sm:inline">{tool.label}</span>
            </button>
          );
        })}
      </div>

      <div className="flex items-center gap-1">
        <span className="text-[9.5px] text-[#64748B] mr-1">
          {activeTool === 'SELECT'
            ? `${drawingCount} saved`
            : activeTool === 'HLINE'
            ? 'Click chart to place'
            : 'Click start, then end'}
        </span>
        <button
          type="button"
          onClick={onUndo}
          disabled={drawingCount === 0}
          title="Undo last drawing"
          className="inline-flex items-center gap-1 px-1.5 py-1 rounded border border-[#23324B] bg-[#141E30] text-[#CBD5E1] hover:bg-[#1B283E] disabled:opacity-35 cursor-pointer disabled:cursor-not-allowed"
        >
          <Undo2 className="w-3 h-3" />
        </button>
        {onRedo && (
          <button
            type="button"
            onClick={onRedo}
            disabled={!canRedo}
            title="Redo drawing"
            className="inline-flex items-center gap-1 px-1.5 py-1 rounded border border-[#23324B] bg-[#141E30] text-[#CBD5E1] hover:bg-[#1B283E] disabled:opacity-35 cursor-pointer disabled:cursor-not-allowed"
          >
            <Redo2 className="w-3 h-3" />
          </button>
        )}
        <button
          type="button"
          onClick={onClearAll}
          disabled={drawingCount === 0}
          title="Clear drawings for this symbol"
          className="inline-flex items-center gap-1 px-1.5 py-1 rounded border border-[#23324B] bg-[#141E30] text-[#F87171] hover:bg-[#1B283E] disabled:opacity-35 cursor-pointer disabled:cursor-not-allowed"
        >
          <Trash2 className="w-3 h-3" />
        </button>
        <button
          type="button"
          onClick={onClose}
          title="Hide drawing toolbar"
          className="inline-flex items-center justify-center p-1 rounded text-[#94A3B8] hover:text-[#E2E8F0] cursor-pointer"
        >
          <X className="w-3 h-3" />
        </button>
      </div>
    </div>
  );
};

/* ────────────────────────────── ISOLATED BAR REPLAY BAR ────────────────────────────── */

export const ChartReplayBar: React.FC<{
  replayIndex: number;
  totalBars: number;
  isPlaying: boolean;
  speedMs: number;
  currentBarTimeMs?: number | null;
  onTogglePlay: () => void;
  onStepBack: () => void;
  onStepForward: () => void;
  onSeek: (idx: number) => void;
  onSpeedChange: (ms: number) => void;
  onExit: () => void;
}> = ({
  replayIndex,
  totalBars,
  isPlaying,
  speedMs,
  currentBarTimeMs,
  onTogglePlay,
  onStepBack,
  onStepForward,
  onSeek,
  onSpeedChange,
  onExit,
}) => {
  const minIdx = Math.min(15, Math.max(0, totalBars - 1));
  const maxIdx = Math.max(0, totalBars - 1);
  const timeStr =
    currentBarTimeMs && currentBarTimeMs > 0
      ? new Date(currentBarTimeMs).toLocaleString([], {
          month: 'short',
          day: '2-digit',
          hour: '2-digit',
          minute: '2-digit',
        })
      : '—';

  return (
    <div
      data-testid="chart-replay-bar"
      className="flex flex-wrap items-center justify-between gap-2 bg-[#1F1708] border-b border-amber-500/50 px-2.5 py-1.5 text-[10px] font-mono shrink-0"
    >
      <div className="flex items-center gap-2 min-w-0">
        <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-amber-500/20 border border-amber-500/60 text-amber-300 font-bold whitespace-nowrap">
          <ShieldAlert className="w-3 h-3 shrink-0" />
          REPLAY MODE · SIMULATED · LIVE TRADING DISABLED
        </span>
        <span className="hidden md:inline text-amber-100/80 whitespace-nowrap">{timeStr}</span>
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          onClick={onStepBack}
          disabled={replayIndex <= minIdx}
          title="Step Back (ArrowLeft)"
          className="p-1 rounded border border-amber-500/35 bg-[#141E30] text-amber-200 hover:bg-[#1B283E] disabled:opacity-35 cursor-pointer"
        >
          <SkipBack className="w-3 h-3" />
        </button>
        <button
          type="button"
          onClick={onTogglePlay}
          title="Play / Pause (Space)"
          className="inline-flex items-center gap-1 px-2 py-1 rounded border border-amber-500/50 bg-amber-500/20 text-amber-200 hover:bg-amber-500/30 font-bold cursor-pointer"
        >
          {isPlaying ? <Pause className="w-3 h-3" /> : <Play className="w-3 h-3" />}
          <span>{isPlaying ? 'Pause' : 'Play'}</span>
        </button>
        <button
          type="button"
          onClick={onStepForward}
          disabled={replayIndex >= maxIdx}
          title="Step Forward (ArrowRight)"
          className="p-1 rounded border border-amber-500/35 bg-[#141E30] text-amber-200 hover:bg-[#1B283E] disabled:opacity-35 cursor-pointer"
        >
          <SkipForward className="w-3 h-3" />
        </button>

        <input
          type="range"
          min={minIdx}
          max={maxIdx}
          value={Math.min(maxIdx, Math.max(minIdx, replayIndex))}
          onChange={(e) => onSeek(Number(e.target.value))}
          className="w-20 sm:w-28 accent-amber-400 cursor-pointer"
          aria-label="Replay bar position"
        />
        <span className="text-amber-200/90 tabular-nums whitespace-nowrap">
          {replayIndex + 1}/{totalBars}
        </span>

        <div className="inline-flex items-center rounded border border-amber-500/30 overflow-hidden">
          {REPLAY_SPEEDS.map((sp) => (
            <button
              key={sp.label}
              type="button"
              onClick={() => onSpeedChange(sp.ms)}
              className={`px-1.5 py-0.5 text-[9.5px] font-bold cursor-pointer ${
                speedMs === sp.ms
                  ? 'bg-amber-500/30 text-amber-200'
                  : 'bg-[#141E30] text-[#94A3B8] hover:text-[#E2E8F0]'
              }`}
            >
              {sp.label}
            </button>
          ))}
        </div>

        <button
          type="button"
          onClick={onExit}
          className="inline-flex items-center gap-1 px-2 py-1 rounded border border-[#F87171]/50 bg-[#7F1D1D]/40 text-[#FCA5A5] hover:bg-[#7F1D1D]/70 font-bold cursor-pointer"
        >
          <X className="w-3 h-3" />
          <span>Exit</span>
        </button>
      </div>
    </div>
  );
};

/* ─────────────────────────── WORKSPACE / LAYOUTS / DIAGNOSTICS POPOVER ─────────────────────────── */

export const ChartWorkspacePopover: React.FC<{
  isOpen: boolean;
  onClose: () => void;
  triggerRef: React.RefObject<HTMLElement | null>;
  annotationDensity: AnnotationDensity;
  onChangeDensity: (d: AnnotationDensity) => void;
  mtfSyncEnabled: boolean;
  onToggleMtfSync: () => void;
  layouts: ChartLayoutSnapshot[];
  onSaveLayout: (name: string) => void;
  onLoadLayout: (layout: ChartLayoutSnapshot) => void;
  onDeleteLayout: (id: string) => void;
  diagnostics: ChartDiagnosticEvent[];
  onClearDiagnostics: () => void;
}> = ({
  isOpen,
  onClose,
  triggerRef,
  annotationDensity,
  onChangeDensity,
  mtfSyncEnabled,
  onToggleMtfSync,
  layouts,
  onSaveLayout,
  onLoadLayout,
  onDeleteLayout,
  diagnostics,
  onClearDiagnostics,
}) => {
  const [layoutName, setLayoutName] = useState('');
  const [activeTab, setActiveTab] = useState<'WORKSPACE' | 'DIAGNOSTICS'>('WORKSPACE');

  const handleSave = () => {
    const trimmed = layoutName.trim() || `Layout ${layouts.length + 1}`;
    onSaveLayout(trimmed);
    setLayoutName('');
  };

  return (
    <PortalPopover
      isOpen={isOpen}
      onClose={onClose}
      triggerRef={triggerRef}
      align="right"
      offset={6}
      role="dialog"
      ariaLabel="Chart Workspace, Layouts & Diagnostics"
      className="w-80 bg-[#141E30] border border-[#23324B] rounded-md shadow-none p-2.5 text-[11px] font-sans"
    >
      <div className="flex items-center justify-between pb-1.5 border-b border-[#23324B] mb-2">
        <div className="inline-flex items-center gap-1">
          <button
            type="button"
            onClick={() => setActiveTab('WORKSPACE')}
            className={`px-2 py-1 rounded text-[10px] font-mono font-bold cursor-pointer ${
              activeTab === 'WORKSPACE'
                ? 'bg-[#38BDF8]/15 text-[#38BDF8] border border-[#38BDF8]/40'
                : 'text-[#94A3B8] hover:text-[#E2E8F0]'
            }`}
          >
            Workspace
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('DIAGNOSTICS')}
            className={`inline-flex items-center gap-1 px-2 py-1 rounded text-[10px] font-mono font-bold cursor-pointer ${
              activeTab === 'DIAGNOSTICS'
                ? 'bg-[#38BDF8]/15 text-[#38BDF8] border border-[#38BDF8]/40'
                : 'text-[#94A3B8] hover:text-[#E2E8F0]'
            }`}
          >
            <History className="w-3 h-3" />
            <span>Audit ({diagnostics.length})</span>
          </button>
        </div>
        <button type="button" onClick={onClose} className="text-[#94A3B8] hover:text-[#E2E8F0] cursor-pointer">
          <X className="w-3.5 h-3.5" />
        </button>
      </div>

      {activeTab === 'WORKSPACE' ? (
        <div className="space-y-2.5">
          {/* Annotation Density */}
          <div className="space-y-1">
            <div className="text-[9.5px] font-mono uppercase tracking-wider text-[#94A3B8] font-bold">
              Annotation Density (Declutter)
            </div>
            <div className="grid grid-cols-3 gap-1">
              {(['COMPACT', 'STANDARD', 'FULL'] as AnnotationDensity[]).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  onClick={() => onChangeDensity(mode)}
                  className={`px-2 py-1 rounded border font-mono text-[10px] font-bold cursor-pointer ${
                    annotationDensity === mode
                      ? 'bg-[#38BDF8]/15 border-[#38BDF8]/60 text-[#38BDF8]'
                      : 'bg-[#0E1626] border-[#23324B] text-[#94A3B8] hover:text-[#E2E8F0]'
                  }`}
                >
                  {mode}
                </button>
              ))}
            </div>
          </div>

          {/* Multi-Timeframe Crosshair Sync */}
          <div className="flex items-center justify-between bg-[#0E1626] border border-[#23324B] rounded px-2.5 py-1.5">
            <div className="flex items-center gap-1.5">
              <Link2 className="w-3.5 h-3.5 text-[#38BDF8]" />
              <div>
                <div className="text-[10.5px] font-semibold text-[#E2E8F0]">Multi-TF Sync</div>
                <div className="text-[9px] text-[#64748B]">Align crosshair across panes</div>
              </div>
            </div>
            <button
              type="button"
              onClick={onToggleMtfSync}
              className={`px-2 py-0.5 rounded border font-mono text-[10px] font-bold cursor-pointer ${
                mtfSyncEnabled
                  ? 'bg-[#10B981]/15 border-[#10B981]/60 text-[#34D399]'
                  : 'bg-[#141E30] border-[#23324B] text-[#94A3B8]'
              }`}
            >
              {mtfSyncEnabled ? 'ON' : 'OFF'}
            </button>
          </div>

          {/* Saved Chart Layouts */}
          <div className="space-y-1.5 pt-1 border-t border-[#23324B]">
            <div className="flex items-center gap-1 text-[9.5px] font-mono uppercase tracking-wider text-[#94A3B8] font-bold">
              <Bookmark className="w-3 h-3 text-[#38BDF8]" />
              <span>Saved Chart Layouts</span>
            </div>
            <div className="flex items-center gap-1">
              <input
                type="text"
                value={layoutName}
                onChange={(e) => setLayoutName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') handleSave();
                }}
                placeholder="Name current layout..."
                maxLength={32}
                className="flex-1 min-w-0 px-2 py-1 rounded bg-[#0E1626] border border-[#23324B] text-[#E2E8F0] text-[10.5px] placeholder-[#64748B] focus:outline-none focus:border-[#38BDF8]/60"
              />
              <button
                type="button"
                onClick={handleSave}
                className="inline-flex items-center gap-1 px-2 py-1 rounded bg-[#38BDF8]/15 border border-[#38BDF8]/60 text-[#38BDF8] hover:bg-[#38BDF8]/25 font-mono text-[10px] font-bold cursor-pointer shrink-0"
              >
                <Save className="w-3 h-3" />
                Save
              </button>
            </div>
            {layouts.length === 0 ? (
              <div className="text-[10px] text-[#64748B] py-1">No saved layouts yet.</div>
            ) : (
              <div className="max-h-36 overflow-y-auto space-y-1">
                {layouts.map((l) => (
                  <div
                    key={l.id}
                    className="flex items-center justify-between gap-1.5 px-2 py-1 rounded bg-[#0E1626] border border-[#23324B]"
                  >
                    <button
                      type="button"
                      onClick={() => onLoadLayout(l)}
                      className="flex-1 min-w-0 text-left cursor-pointer"
                      title={`Load ${l.name} (${l.timeframe} · ${l.annotationDensity})`}
                    >
                      <div className="text-[10.5px] font-semibold text-[#E2E8F0] truncate">{l.name}</div>
                      <div className="text-[9px] font-mono text-[#64748B]">
                        {l.timeframe} · {l.chartType} · {l.annotationDensity}
                      </div>
                    </button>
                    <button
                      type="button"
                      onClick={() => onDeleteLayout(l.id)}
                      className="p-1 text-[#94A3B8] hover:text-[#F87171] cursor-pointer"
                      title="Delete layout"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      ) : (
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="inline-flex items-center gap-1 text-[9.5px] font-mono uppercase text-[#94A3B8] font-bold">
              <Activity className="w-3 h-3 text-[#38BDF8]" />
              Chart Event Trail
            </span>
            <button
              type="button"
              onClick={onClearDiagnostics}
              disabled={diagnostics.length === 0}
              className="text-[9.5px] font-mono text-[#F87171] hover:underline disabled:opacity-40 cursor-pointer"
            >
              Clear
            </button>
          </div>
          {diagnostics.length === 0 ? (
            <div className="text-[10px] text-[#64748B] py-3 text-center">No events recorded yet.</div>
          ) : (
            <div className="max-h-56 overflow-y-auto space-y-1 font-mono text-[9.5px]">
              {diagnostics.map((ev) => (
                <div
                  key={ev.id}
                  className="px-2 py-1 rounded bg-[#0E1626] border border-[#23324B] flex items-start justify-between gap-2"
                >
                  <div className="min-w-0">
                    <span
                      className={`font-bold mr-1.5 ${
                        ev.severity === 'ERROR'
                          ? 'text-[#F87171]'
                          : ev.severity === 'WARN'
                          ? 'text-[#FCD34D]'
                          : 'text-[#38BDF8]'
                      }`}
                    >
                      {ev.category}
                    </span>
                    <span className="text-[#CBD5E1] break-words">{ev.message}</span>
                  </div>
                  <span className="text-[#64748B] shrink-0 tabular-nums">
                    {new Date(ev.timestamp).toLocaleTimeString([], {
                      hour: '2-digit',
                      minute: '2-digit',
                      second: '2-digit',
                    })}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </PortalPopover>
  );
};

import React, { useState, useMemo } from 'react';
import { ClosedTrade, TradeSentimentTag } from '../types';
import { usePortfolio } from '../context/PortfolioContext';
import { getSideColorClasses } from '../utils/themeColors';
import {
  BookOpen,
  Tag,
  Smile,
  Frown,
  CheckCircle,
  AlertTriangle,
  Flame,
  Save,
  Search,
  Filter,
  Calendar,
  DollarSign,
  TrendingUp,
  TrendingDown,
  Award,
  Zap,
  Clock,
  Sparkles,
  ChevronRight,
  ShieldCheck,
  Edit3,
  X,
  FileText
} from 'lucide-react';

interface TradeJournalProps {
  history?: ClosedTrade[];
  currencyPrefix?: string;
  exchangeRate?: number;
  isOpenModal?: boolean;
  onCloseModal?: () => void;
}

const AVAILABLE_SENTIMENT_TAGS: {
  tag: TradeSentimentTag;
  label: string;
  color: string;
  bg: string;
  border: string;
  description: string;
}[] = [
  {
    tag: 'DISCIPLINED',
    label: 'Disciplined',
    color: 'text-[#10B981]',
    bg: 'bg-[#0E1626]',
    border: 'border-[#23324B]',
    description: 'Executed strictly according to strategy plan & risk parameters',
  },
  {
    tag: 'SYSTEM_PLAY',
    label: 'System Play',
    color: 'text-[#38BDF8]',
    bg: 'bg-[#1B283E]',
    border: 'border-[#38BDF8]/40',
    description: 'Triggered by AI Command / Trading Intelligence signal',
  },
  {
    tag: 'PERFECT_EXECUTION',
    label: 'Perfect Execution',
    color: 'text-[#F59E0B]',
    bg: 'bg-[#0E1626]',
    border: 'border-[#23324B]',
    description: 'Flawless entry timing, scale-outs, and profit target completion',
  },
  {
    tag: 'EARLY_EXIT',
    label: 'Early Exit',
    color: 'text-[#F59E0B]',
    bg: 'bg-[#0E1626]',
    border: 'border-[#23324B]',
    description: 'Closed prematurely before structural target due to impatience',
  },
  {
    tag: 'FOMO',
    label: 'FOMO Entry',
    color: 'text-[#F87171]',
    bg: 'bg-[#0E1626]',
    border: 'border-[#23324B]',
    description: 'Chased an extended price move without waiting for pullback',
  },
  {
    tag: 'REVENGE',
    label: 'Revenge Trade',
    color: 'text-[#F87171]',
    bg: 'bg-[#0E1626]',
    border: 'border-[#23324B]',
    description: 'Emotional re-entry attempting to recover from previous loss',
  },
  {
    tag: 'CHOPPY_EXIT',
    label: 'Choppy Invalidation',
    color: 'text-[#94A3B8]',
    bg: 'bg-[#141E30]',
    border: 'border-[#23324B]',
    description: 'Exited due to regime change into sideways compression',
  },
  {
    tag: 'BULLISH',
    label: 'Bullish Continuation',
    color: 'text-[#10B981]',
    bg: 'bg-[#0E1626]',
    border: 'border-[#23324B]',
    description: 'High-conviction trend follower on upper momentum',
  },
  {
    tag: 'BEARISH',
    label: 'Bearish Breakdown',
    color: 'text-[#F87171]',
    bg: 'bg-[#0E1626]',
    border: 'border-[#23324B]',
    description: 'Short breakdown or rejection at resistance',
  },
];

const COMMON_TAGS = [
  '#trend_sr_breakout',
  '#cpr_narrow',
  '#vwap_bounce',
  '#ema_crossover',
  '#short_squeeze',
  '#liquidity_sweep',
  '#tp1_scalp',
  '#trailing_stop',
  '#news_volatility',
  '#options_hedge',
];

export const TradeJournal: React.FC<TradeJournalProps> = ({
  history: propHistory,
  currencyPrefix = '$',
  exchangeRate = 1,
  isOpenModal = false,
  onCloseModal,
}) => {
  const { history: contextHistory, updateTradeJournal, tradeJournalMap } = usePortfolio();
  const history = propHistory && propHistory.length > 0 ? propHistory : contextHistory;

  // Selected trade for editing/viewing
  const [selectedTradeId, setSelectedTradeId] = useState<string | null>(() => {
    return history.length > 0 ? history[0].id : null;
  });

  // Filter and search state
  const [searchQuery, setSearchQuery] = useState('');
  const [filterSentiment, setFilterSentiment] = useState<string>('ALL');
  const [filterPnl, setFilterPnl] = useState<'ALL' | 'WINS' | 'LOSSES'>('ALL');

  // Edit form state
  const [editNotes, setEditNotes] = useState('');
  const [editSentiment, setEditSentiment] = useState<TradeSentimentTag | undefined>(undefined);
  const [editLessons, setEditLessons] = useState('');
  const [editTags, setEditTags] = useState<string[]>([]);
  const [tagInput, setTagInput] = useState('');
  const [saveSuccess, setSaveSuccess] = useState(false);

  // Active selected trade object (merging journal metadata)
  const activeTrade = useMemo(() => {
    if (!selectedTradeId) return history[0] || null;
    const base = history.find((t) => t.id === selectedTradeId);
    if (!base) return history[0] || null;
    const journal = tradeJournalMap[base.id];
    return {
      ...base,
      notes: journal?.notes ?? base.notes,
      sentimentTag: journal?.sentimentTag ?? base.sentimentTag,
      tags: journal?.tags ?? base.tags,
      lessonLearned: journal?.lessonLearned ?? base.lessonLearned,
      journalUpdatedAt: journal?.journalUpdatedAt ?? base.journalUpdatedAt,
    };
  }, [selectedTradeId, history, tradeJournalMap]);

  // Sync form inputs when activeTrade changes
  React.useEffect(() => {
    if (activeTrade) {
      setEditNotes(activeTrade.notes || '');
      setEditSentiment(activeTrade.sentimentTag);
      setEditLessons(activeTrade.lessonLearned || '');
      setEditTags(activeTrade.tags || []);
      setSaveSuccess(false);
    }
  }, [activeTrade?.id]);

  // Filtered trade list
  const filteredTrades = useMemo(() => {
    return history
      .filter((t) => {
        const journal = tradeJournalMap[t.id];
        const notes = journal?.notes ?? t.notes ?? '';
        const sentiment = journal?.sentimentTag ?? t.sentimentTag;
        const tags = (journal?.tags ?? t.tags ?? []).join(' ');

        // Search query
        if (searchQuery) {
          const q = searchQuery.toLowerCase();
          const matchSym = t.symbol.toLowerCase().includes(q);
          const matchNotes = notes.toLowerCase().includes(q);
          const matchTags = tags.toLowerCase().includes(q);
          if (!matchSym && !matchNotes && !matchTags) return false;
        }

        // PnL Filter
        if (filterPnl === 'WINS' && t.realisedPnl <= 0) return false;
        if (filterPnl === 'LOSSES' && t.realisedPnl >= 0) return false;

        // Sentiment Filter
        if (filterSentiment !== 'ALL' && sentiment !== filterSentiment) {
          if (filterSentiment === 'UNTAGGED' && sentiment) return false;
          if (filterSentiment !== 'UNTAGGED') return false;
        }

        return true;
      })
      .sort((a, b) => b.closedAt - a.closedAt);
  }, [history, tradeJournalMap, searchQuery, filterPnl, filterSentiment]);

  // Overall Journal Metrics
  const journalStats = useMemo(() => {
    const total = history.length;
    let journaledCount = 0;
    let disciplinedCount = 0;
    let fomoRevengeCount = 0;

    history.forEach((t) => {
      const j = tradeJournalMap[t.id];
      const hasNotes = Boolean(j?.notes || t.notes);
      const sentiment = j?.sentimentTag || t.sentimentTag;
      if (hasNotes || sentiment) {
        journaledCount++;
      }
      if (sentiment === 'DISCIPLINED' || sentiment === 'SYSTEM_PLAY' || sentiment === 'PERFECT_EXECUTION') {
        disciplinedCount++;
      } else if (sentiment === 'FOMO' || sentiment === 'REVENGE') {
        fomoRevengeCount++;
      }
    });

    const journaledPct = total > 0 ? Math.round((journaledCount / total) * 100) : 0;
    const disciplineScore = journaledCount > 0 ? Math.round((disciplinedCount / journaledCount) * 100) : 100;

    return {
      total,
      journaledCount,
      journaledPct,
      disciplinedCount,
      fomoRevengeCount,
      disciplineScore,
    };
  }, [history, tradeJournalMap]);

  const handleSaveJournal = () => {
    if (!activeTrade) return;

    updateTradeJournal(activeTrade.id, {
      notes: editNotes.trim(),
      sentimentTag: editSentiment,
      tags: editTags,
      lessonLearned: editLessons.trim(),
    });

    setSaveSuccess(true);
    setTimeout(() => setSaveSuccess(false), 2500);
  };

  const handleAddTag = (tagToAdd: string) => {
    const clean = tagToAdd.trim().startsWith('#') ? tagToAdd.trim() : `#${tagToAdd.trim()}`;
    if (!editTags.includes(clean)) {
      setEditTags([...editTags, clean]);
    }
    setTagInput('');
  };

  const handleRemoveTag = (tagToRemove: string) => {
    setEditTags(editTags.filter((t) => t !== tagToRemove));
  };

  const content = (
    <div className="space-y-4 font-sans text-[#E2E8F0]">
      {/* 1. Header & KPI strip */}
      <div className="panel-delta p-3 sm:p-4">
        <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-[#23324B]">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-lg bg-[#1B283E] border border-[#38BDF8]/40 flex items-center justify-center text-[#38BDF8]">
              <BookOpen className="w-5 h-5" />
            </div>
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <h1 className="panel-delta-title text-[#E2E8F0]">
                  TRADE JOURNAL &amp; POST-TRADE PSYCHOLOGY
                </h1>
                <span className="badge-delta badge-delta-armed font-mono">
                  {journalStats.journaledCount} / {journalStats.total} LOGGED
                </span>
              </div>
              <p className="text-[11px] text-[#94A3B8] mt-0.5">
                Attach retrospective notes, execution tags, and behavioral psychology insights to closed trades.
              </p>
            </div>
          </div>

          {onCloseModal && (
            <button
              type="button"
              onClick={onCloseModal}
              className="btn-delta-sm btn-secondary w-8 px-0"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>

        {/* 4 Mini Metrics */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 mt-3 font-mono">
          <div className="p-2.5 rounded-md bg-[#141E30] border border-[#23324B] shadow-none">
            <span className="text-[10px] text-[#94A3B8] uppercase font-semibold">Journaled Depth</span>
            <div className="text-base font-bold text-[#E2E8F0] mt-0.5">
              {journalStats.journaledPct}%
            </div>
            <div className="text-[10px] text-[#94A3B8]">
              {journalStats.journaledCount} of {journalStats.total} closed
            </div>
          </div>

          <div className="p-2.5 rounded-md bg-[#141E30] border border-[#23324B] shadow-none">
            <span className="text-[10px] text-[#94A3B8] uppercase font-semibold">Discipline Index</span>
            <div className="text-base font-bold text-[#10B981] mt-0.5">
              {journalStats.disciplineScore}%
            </div>
            <div className="text-[10px] text-[#94A3B8]">
              {journalStats.disciplinedCount} disciplined executions
            </div>
          </div>

          <div className="p-2.5 rounded-md bg-[#141E30] border border-[#23324B] shadow-none">
            <span className="text-[10px] text-[#94A3B8] uppercase font-semibold">Emotional Deviations</span>
            <div className={`text-base font-bold mt-0.5 ${
              journalStats.fomoRevengeCount === 0 ? 'text-[#10B981]' : 'text-[#F87171]'
            }`}>
              {journalStats.fomoRevengeCount}
            </div>
            <div className="text-[10px] text-[#94A3B8]">FOMO / Revenge flags</div>
          </div>

          <div className="p-2.5 rounded-md bg-[#141E30] border border-[#23324B] shadow-none">
            <span className="text-[10px] text-[#94A3B8] uppercase font-semibold">Storage Engine</span>
            <div className="text-base font-bold text-[#38BDF8] mt-0.5">Unified Context</div>
            <div className="text-[10px] text-[#94A3B8]">Persistent Delta Cache</div>
          </div>
        </div>
      </div>

      {/* 2. Main Two-Column Master / Detail Layout */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* Left Column: Trade Selector & Filters (5 cols) */}
        <div className="lg:col-span-5 panel-delta p-3 space-y-3 flex flex-col max-h-[640px]">
          {/* Search & Filter Controls */}
          <div className="space-y-2">
            <div className="relative">
              <Search className="w-3.5 h-3.5 absolute left-2.5 top-2.5 text-[#94A3B8]" />
              <input
                type="text"
                placeholder="Search symbol, notes, or #tag..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-full h-9 pl-8 pr-3 bg-[#060B14] border border-[#23324B] rounded-md text-xs text-[#E2E8F0] placeholder-[#64748B] focus:outline-none focus:border-[#38BDF8]"
              />
            </div>

            <div className="flex items-center gap-1.5 flex-wrap text-xs">
              {/* PnL Filter */}
              <div className="flex gap-1">
                <button
                  type="button"
                  onClick={() => setFilterPnl('ALL')}
                  className={`btn-delta-sm ${
                    filterPnl === 'ALL' ? 'btn-toggle-active' : 'btn-secondary'
                  }`}
                >
                  All
                </button>
                <button
                  type="button"
                  onClick={() => setFilterPnl('WINS')}
                  className={`btn-delta-sm ${
                    filterPnl === 'WINS' ? 'btn-toggle-active' : 'btn-secondary'
                  }`}
                >
                  Wins
                </button>
                <button
                  type="button"
                  onClick={() => setFilterPnl('LOSSES')}
                  className={`btn-delta-sm ${
                    filterPnl === 'LOSSES' ? 'btn-danger' : 'btn-secondary'
                  }`}
                >
                  Losses
                </button>
              </div>

              {/* Sentiment dropdown */}
              <select
                value={filterSentiment}
                onChange={(e) => setFilterSentiment(e.target.value)}
                className="h-7 bg-[#060B14] border border-[#23324B] rounded-md px-2 text-[11px] text-[#E2E8F0] focus:outline-none focus:border-[#38BDF8]"
              >
                <option value="ALL">All Sentiments</option>
                <option value="UNTAGGED">Untagged</option>
                {AVAILABLE_SENTIMENT_TAGS.map((s) => (
                  <option key={s.tag} value={s.tag}>
                    {s.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Trade List Scroll Container */}
          <div className="flex-1 overflow-y-auto space-y-1.5 pr-1 font-mono text-xs">
            {filteredTrades.length === 0 ? (
              <div className="p-6 text-center text-[#64748B] text-xs border border-dashed border-[#23324B] rounded">
                No closed trades match filter. Execute trades or adjust filter criteria.
              </div>
            ) : (
              filteredTrades.map((trade) => {
                const isSelected = activeTrade?.id === trade.id;
                const journal = tradeJournalMap[trade.id];
                const sentiment = journal?.sentimentTag ?? trade.sentimentTag;
                const tagObj = AVAILABLE_SENTIMENT_TAGS.find((s) => s.tag === sentiment);
                const dateStr = new Date(trade.closedAt).toLocaleDateString([], {
                  month: 'short',
                  day: 'numeric',
                });
                const timeStr = new Date(trade.closedAt).toLocaleTimeString([], {
                  hour: '2-digit',
                  minute: '2-digit',
                });

                return (
                  <div
                    key={trade.id}
                    onClick={() => setSelectedTradeId(trade.id)}
                    className={`p-2.5 rounded-md border transition cursor-pointer flex items-center justify-between gap-2 ${
                      isSelected
                        ? 'bg-[#1B283E] border-[#38BDF8]'
                        : 'bg-[#060B14] border-[#23324B]'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className={`px-1.5 py-0.5 rounded text-[9px] font-bold ${getSideColorClasses(trade.side).badge}`}>
                          {trade.side}
                        </span>
                        <span className="font-bold text-[#E2E8F0] text-xs">{trade.symbol}</span>
                        <span className="text-[10px] text-[#64748B]">
                          {dateStr} {timeStr}
                        </span>
                      </div>

                      <div className="flex items-center gap-2 mt-1 text-[11px] text-[#94A3B8]">
                        <span>{trade.size} Lots</span>
                        <span>•</span>
                        <span>Entry: ${trade.entryPrice.toLocaleString()}</span>
                        <span>•</span>
                        <span>Exit: ${trade.exitPrice.toLocaleString()}</span>
                      </div>

                      {/* Display tag or journal pill if available */}
                      <div className="flex items-center gap-1 mt-1.5 flex-wrap">
                        {tagObj ? (
                          <span className={`px-1.5 py-0.2 rounded text-[9px] font-bold border ${tagObj.bg} ${tagObj.border} ${tagObj.color}`}>
                            {tagObj.label}
                          </span>
                        ) : (
                          <span className="px-1.5 py-0.2 rounded text-[9px] text-[#64748B] bg-[#141E30] border border-[#23324B]">
                            No Tag
                          </span>
                        )}
                        {(journal?.notes || trade.notes) && (
                          <span className="px-1.5 py-0.2 rounded text-[9px] text-[#38BDF8] bg-[#1B283E] border border-[#38BDF8]/40 flex items-center gap-0.5">
                            <FileText className="w-2.5 h-2.5" />
                            <span>Notes Logged</span>
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="text-right shrink-0">
                      <div
                        className={`font-bold text-xs ${
                          trade.realisedPnl > 0
                            ? 'text-[#10B981]'
                            : trade.realisedPnl < 0
                            ? 'text-[#F87171]'
                            : 'text-[#E2E8F0]'
                        }`}
                      >
                        {trade.realisedPnl > 0 ? '+' : trade.realisedPnl < 0 ? '-' : ''}
                        {currencyPrefix}
                        {Math.abs(trade.realisedPnl * exchangeRate).toFixed(2)}
                      </div>
                      <div
                        className={`text-[10px] ${
                          trade.pnlPercent > 0
                            ? 'text-[#10B981]/80'
                            : trade.pnlPercent < 0
                            ? 'text-[#F87171]/80'
                            : 'text-[#94A3B8]'
                        }`}
                      >
                        {trade.pnlPercent > 0 ? '+' : trade.pnlPercent < 0 ? '-' : ''}
                        {Math.abs(trade.pnlPercent).toFixed(2)}%
                      </div>
                      <ChevronRight className="w-3.5 h-3.5 text-[#64748B] ml-auto mt-1" />
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>

        {/* Right Column: Selected Trade Editor (7 cols) */}
        <div className="lg:col-span-7 panel-delta p-4 space-y-4">
          {activeTrade ? (
            <>
              {/* Trade Summary Banner */}
              <div className="p-3 rounded-md bg-[#141E30] border border-[#23324B] font-mono text-xs flex flex-wrap items-center justify-between gap-3 shadow-none">
                <div className="flex items-center gap-2">
                  <span className={`badge-delta ${
                    activeTrade.side === 'LONG' ? 'badge-delta-live' : 'badge-delta-danger'
                  }`}>
                    {activeTrade.side}
                  </span>
                  <span className="text-base font-extrabold text-[#E2E8F0]">{activeTrade.symbol}</span>
                  <span className="text-[11px] text-[#94A3B8]">
                    ID: {activeTrade.id.slice(0, 10)}
                  </span>
                </div>

                <div className="flex items-center gap-3">
                  <div>
                    <span className="text-[10px] text-[#64748B] uppercase">Realized P&L</span>
                    <div
                      className={`text-sm font-extrabold ${
                        activeTrade.realisedPnl > 0
                          ? 'text-[#10B981]'
                          : activeTrade.realisedPnl < 0
                          ? 'text-[#F87171]'
                          : 'text-[#E2E8F0]'
                      }`}
                    >
                      {activeTrade.realisedPnl > 0 ? '+' : activeTrade.realisedPnl < 0 ? '-' : ''}
                      {currencyPrefix}
                      {Math.abs(activeTrade.realisedPnl * exchangeRate).toFixed(2)} (
                      {activeTrade.pnlPercent > 0 ? '+' : activeTrade.pnlPercent < 0 ? '-' : ''}
                      {Math.abs(activeTrade.pnlPercent).toFixed(2)}%)
                    </div>
                  </div>

                  <div>
                    <span className="text-[10px] text-[#64748B] uppercase">Exit Reason</span>
                    <div className="text-xs font-semibold text-[#E2E8F0] truncate max-w-[140px]" title={activeTrade.reason}>
                      {activeTrade.reason || 'Manual / Target'}
                    </div>
                  </div>
                </div>
              </div>

              {/* 1. Sentiment Tag Selector */}
              <div className="space-y-1.5">
                <label className="text-xs font-bold text-[#E2E8F0] uppercase tracking-wider flex items-center gap-1.5">
                  <Smile className="w-3.5 h-3.5 text-[#38BDF8]" />
                  <span>Execution Psychology & Sentiment Tag</span>
                </label>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5">
                  {AVAILABLE_SENTIMENT_TAGS.map((s) => {
                    const isSelected = editSentiment === s.tag;
                    return (
                      <button
                        key={s.tag}
                        type="button"
                        onClick={() => setEditSentiment(isSelected ? undefined : s.tag)}
                        className={`p-2 rounded border text-left transition cursor-pointer ${
                          isSelected
                            ? `${s.bg} ${s.border} ${s.color} ring-1 ring-[#38BDF8] font-bold`
                            : 'bg-[#060B14] border-[#23324B] text-[#94A3B8] hover:border-[#38BDF8]/50 hover:text-[#E2E8F0]'
                        }`}
                        title={s.description}
                      >
                        <div className="text-xs flex items-center justify-between">
                          <span>{s.label}</span>
                          {isSelected && <CheckCircle className="w-3 h-3 text-[#38BDF8] shrink-0" />}
                        </div>
                        <div className="text-[9px] text-[#64748B] truncate mt-0.5">
                          {s.description}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* 2. Trade Reflection & Post-Mortem Notes */}
              <div className="space-y-1.5">
                <label className="text-xs font-bold text-[#E2E8F0] uppercase tracking-wider flex items-center gap-1.5">
                  <Edit3 className="w-3.5 h-3.5 text-[#38BDF8]" />
                  <span>Post-Trade Reflection & Tactical Notes</span>
                </label>
                <textarea
                  rows={4}
                  value={editNotes}
                  onChange={(e) => setEditNotes(e.target.value)}
                  placeholder="Record your execution thought process: Why was this entry taken? Was risk kept strictly under 0.50%? Did you hold for full TP1/TP2 or exit early?"
                  className="w-full p-2.5 bg-[#060B14] border border-[#23324B] rounded-md text-xs text-[#E2E8F0] placeholder-[#64748B] focus:outline-none focus:border-[#38BDF8] font-sans"
                />
              </div>

              {/* 3. Lessons Learned / Rule Reaffirmation */}
              <div className="space-y-1.5">
                <label className="text-xs font-bold text-[#E2E8F0] uppercase tracking-wider flex items-center gap-1.5">
                  <Award className="w-3.5 h-3.5 text-[#F59E0B]" />
                  <span>Key Rule or Discipline Lesson Learned</span>
                </label>
                <input
                  type="text"
                  value={editLessons}
                  onChange={(e) => setEditLessons(e.target.value)}
                  placeholder="e.g. Always verify 5m CPR width before market breakout orders."
                  className="w-full px-3 py-2 bg-[#060B14] border border-[#23324B] rounded text-xs text-[#E2E8F0] placeholder-[#64748B] focus:outline-none focus:border-[#F59E0B] font-sans"
                />
              </div>

              {/* 4. Categorical Tags */}
              <div className="space-y-1.5">
                <label className="text-xs font-bold text-[#E2E8F0] uppercase tracking-wider flex items-center gap-1.5">
                  <Tag className="w-3.5 h-3.5 text-[#38BDF8]" />
                  <span>Setup & Strategy Tags</span>
                </label>

                {/* Selected Tag Pills */}
                <div className="flex flex-wrap gap-1.5 min-h-[26px]">
                  {editTags.map((t) => (
                    <span
                      key={t}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#1B283E] border border-[#38BDF8]/40 text-[#38BDF8] text-xs font-mono"
                    >
                      <span>{t}</span>
                      <button
                        type="button"
                        onClick={() => handleRemoveTag(t)}
                        className="hover:text-[#F87171] cursor-pointer"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </span>
                  ))}
                </div>

                {/* Quick Add Common Tags */}
                <div className="flex flex-wrap gap-1.5 pt-1">
                  {COMMON_TAGS.map((t) => {
                    const exists = editTags.includes(t);
                    return (
                      <button
                        key={t}
                        type="button"
                        onClick={() => (exists ? handleRemoveTag(t) : handleAddTag(t))}
                        className={`btn-delta-sm font-mono ${
                          exists ? 'btn-toggle-active' : 'btn-secondary'
                        }`}
                      >
                        {t}
                      </button>
                    );
                  })}
                </div>

                {/* Custom tag input */}
                <div className="flex gap-2 pt-1">
                  <input
                    type="text"
                    value={tagInput}
                    onChange={(e) => setTagInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        if (tagInput.trim()) handleAddTag(tagInput);
                      }
                    }}
                    placeholder="Type custom #tag and press Enter..."
                    className="flex-1 h-9 px-2.5 bg-[#060B14] border border-[#23324B] rounded-md text-xs text-[#E2E8F0] placeholder-[#64748B] focus:outline-none focus:border-[#38BDF8] font-mono"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      if (tagInput.trim()) handleAddTag(tagInput);
                    }}
                    className="btn-delta btn-secondary"
                  >
                    Add Tag
                  </button>
                </div>
              </div>

              {/* Save Button & Status Banner */}
              <div className="pt-3 border-t border-[#23324B] flex items-center justify-between gap-3">
                {saveSuccess ? (
                  <div className="text-xs text-[#10B981] font-bold flex items-center gap-1.5">
                    <CheckCircle className="w-4 h-4 text-[#10B981]" />
                    <span>Journal Metadata Saved to Portfolio Context &amp; Local Storage</span>
                  </div>
                ) : (
                  <div className="text-[11px] text-[#64748B]">
                    Changes persist across platform sessions.
                  </div>
                )}

                <button
                  type="button"
                  onClick={handleSaveJournal}
                  className="btn-delta bg-[#38BDF8] hover:bg-[#7DD3FC] text-[#082F49] font-semibold border border-[#38BDF8] uppercase tracking-wider shadow-none"
                >
                  <Save className="w-3.5 h-3.5" />
                  <span>Save Journal Entry</span>
                </button>
              </div>
            </>
          ) : (
            <div className="p-12 text-center text-[#64748B]">
              Select a closed trade from the left column to view or attach journal metadata.
            </div>
          )}
        </div>
      </div>
    </div>
  );

  if (isOpenModal) {
    return (
      <div className="fixed inset-0 z-50 bg-[#0A101D]/85 flex items-center justify-center p-3 sm:p-5 overflow-y-auto">
        <div className="panel-delta max-w-5xl w-full max-h-[92vh] overflow-y-auto p-4 sm:p-5">
          {content}
        </div>
      </div>
    );
  }

  return content;
};

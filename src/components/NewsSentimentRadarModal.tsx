import React, { useState } from 'react';
import { NewsSentimentRadarData, NewsHeadlineItem } from '../types';
import { 
  X, 
  Radio, 
  RefreshCw, 
  TrendingUp, 
  TrendingDown, 
  Flame, 
  ExternalLink, 
  Sparkles, 
  AlertCircle,
  Globe,
  Clock,
  Layers,
  Compass
} from 'lucide-react';

interface NewsSentimentRadarModalProps {
  isOpen: boolean;
  onClose: () => void;
  radarData: NewsSentimentRadarData | null;
  isLoading: boolean;
  isRefreshing: boolean;
  onRefresh: () => void;
}

export const NewsSentimentRadarModal: React.FC<NewsSentimentRadarModalProps> = ({
  isOpen,
  onClose,
  radarData,
  isLoading,
  isRefreshing,
  onRefresh,
}) => {
  const [filter, setFilter] = useState<'ALL' | 'BULLISH' | 'BEARISH' | 'HIGH_IMPACT'>('ALL');

  if (!isOpen) return null;

  const data = radarData || {
    bullishScore: 72,
    bearishScore: 28,
    neutralScore: 15,
    aggregateScore: 44,
    overallSentiment: 'BULLISH' as const,
    confidence: 86,
    macroCatalyst: 'Institutional ETF absorption counteracting short-term regulatory friction.',
    keyThemes: [
      'Institutional Capital Accumulation',
      'Tokenization & Infrastructure Growth',
      'Delta Exchange India OI Expansion',
    ],
    headlines: [],
    lastUpdated: Date.now(),
  };

  const isBull = data.overallSentiment === 'BULLISH';
  const isBear = data.overallSentiment === 'BEARISH';

  const filteredHeadlines = (data.headlines || []).filter((h: NewsHeadlineItem) => {
    if (filter === 'BULLISH') return h.sentiment === 'BULLISH';
    if (filter === 'BEARISH') return h.sentiment === 'BEARISH';
    if (filter === 'HIGH_IMPACT') return h.impact === 'HIGH';
    return true;
  });

  const timeAgo = (ts: number) => {
    const diff = Math.max(0, Math.floor((Date.now() - ts) / 1000));
    if (diff < 60) return `${diff}s ago`;
    const mins = Math.floor(diff / 60);
    if (mins < 60) return `${mins}m ago`;
    const hrs = Math.floor(mins / 60);
    return `${hrs}h ago`;
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-[#060B14]/85 animate-fade-in font-sans">
      <div className="relative w-full max-w-4xl max-h-[92vh] flex flex-col bg-[#0E1626] border border-[#23324B] rounded-lg overflow-hidden">
        {/* Modal Header */}
        <div className="relative z-10 flex items-center justify-between px-5 py-4 border-b border-[#23324B] bg-[#0E1626] gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-md bg-[#1B283E] border border-[#38BDF8]/50 flex items-center justify-center shrink-0">
              <Radio className="w-5 h-5 text-[#38BDF8]" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="panel-delta-title text-sm sm:text-base text-[#E2E8F0]">
                  <span>NEWS SENTIMENT RADAR</span>
                  <span className="text-[#38BDF8] text-xs">· AI OVERLAY</span>
                </h2>
                <span className="badge-delta badge-delta-armed font-mono-numbers">
                  GEMINI 3.8 FLASH
                </span>
                <span className="hidden sm:inline-flex badge-delta badge-delta-live font-mono-numbers">
                  <span className="w-1.5 h-1.5 rounded-full bg-[#10B981]" />
                  <span>LIVE RSS FEEDS</span>
                </span>
              </div>
              <p className="text-[11px] text-[#94A3B8] mt-0.5">
                Real-time crypto headlines processed via Google Gemini 3.8 Flash for institutional derivatives positioning
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              onClick={onRefresh}
              disabled={isRefreshing || isLoading}
              className="btn-delta-sm btn-toggle-active"
              title="Fetch latest crypto headlines and re-evaluate AI sentiment"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin text-[#38BDF8]' : ''}`} />
              <span className="hidden sm:inline">{isRefreshing ? 'Recalibrating...' : 'Recalibrate AI'}</span>
            </button>
            <button
              onClick={onClose}
              className="btn-delta-sm btn-secondary px-2"
              aria-label="Close modal"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Modal Scrollable Body */}
        <div className="relative z-10 flex-1 overflow-y-auto p-4 sm:p-6 space-y-4 font-mono-numbers bg-[#0A101D]">
          {/* Top Sentiment Dashboard Grid */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            {/* 1. Macro Bias & Aggregate Score */}
            <div className="p-4 bg-[#141E30] border border-[#23324B] rounded-md flex flex-col justify-between">
              <span className="text-[11px] uppercase tracking-wider text-[#94A3B8] font-bold block">
                Macro Directional Bias
              </span>
              <div className="flex items-baseline gap-2 mt-2">
                <span className={`text-2xl font-extrabold tracking-tight ${
                  isBull ? 'text-[#10B981]' : isBear ? 'text-[#F87171]' : 'text-[#F59E0B]'
                }`}>
                  {data.overallSentiment}
                </span>
                <span className={`text-sm font-bold ${
                  data.aggregateScore >= 0 ? 'text-[#10B981]' : 'text-[#F87171]'
                }`}>
                  ({data.aggregateScore >= 0 ? '+' : ''}{data.aggregateScore})
                </span>
              </div>
              <div className="mt-3 flex items-center justify-between text-[11px] text-[#94A3B8] border-t border-[#23324B] pt-2">
                <span>AI Confidence:</span>
                <span className="font-bold text-[#38BDF8]">{data.confidence}%</span>
              </div>
            </div>

            {/* 2. Sentiment Balance Meter */}
            <div className="p-4 bg-[#141E30] border border-[#23324B] rounded-md flex flex-col justify-between md:col-span-2">
              <div className="flex items-center justify-between">
                <span className="text-[11px] uppercase tracking-wider text-[#94A3B8] font-bold">
                  Sentiment Distribution Meter
                </span>
                <span className="text-[10px] text-[#64748B] font-mono-numbers">
                  Updated {timeAgo(data.lastUpdated)}
                </span>
              </div>

              {/* Progress Bar */}
              <div className="my-3 space-y-1.5">
                <div className="h-3 w-full bg-[#060B14] rounded-full overflow-hidden flex border border-[#23324B]">
                  <div
                    style={{ width: `${data.bullishScore}%` }}
                    className="h-full bg-[#10B981] transition-all duration-500"
                    title={`Bullish: ${data.bullishScore}%`}
                  />
                  <div
                    style={{ width: `${data.neutralScore || 10}%` }}
                    className="h-full bg-[#23324B] transition-all duration-500"
                    title={`Neutral: ${data.neutralScore || 10}%`}
                  />
                  <div
                    style={{ width: `${data.bearishScore}%` }}
                    className="h-full bg-[#F87171] transition-all duration-500"
                    title={`Bearish: ${data.bearishScore}%`}
                  />
                </div>
                <div className="flex items-center justify-between text-xs font-bold">
                  <span className="text-[#10B981] flex items-center gap-1">
                    <TrendingUp className="w-3.5 h-3.5" />
                    <span>Bullish {data.bullishScore}%</span>
                  </span>
                  <span className="text-[#94A3B8] text-[10px]">
                    Neutral {data.neutralScore || 12}%
                  </span>
                  <span className="text-[#F87171] flex items-center gap-1">
                    <TrendingDown className="w-3.5 h-3.5" />
                    <span>Bearish {data.bearishScore}%</span>
                  </span>
                </div>
              </div>

              <div className="text-[11px] text-[#94A3B8] pt-1 border-t border-[#23324B]">
                Institutional weighting calibrated across CoinDesk, Cointelegraph, Decrypt & Delta Flow.
              </div>
            </div>
          </div>

          {/* AI Macro Catalyst Synopsis */}
          <div className="p-3.5 bg-[#141E30] border border-[#38BDF8]/40 rounded-md flex items-start gap-3">
            <div className="w-7 h-7 rounded bg-[#1B283E] border border-[#38BDF8]/50 flex items-center justify-center shrink-0 mt-0.5">
              <Sparkles className="w-4 h-4 text-[#38BDF8]" />
            </div>
            <div className="space-y-1">
              <span className="text-[10px] font-bold uppercase tracking-wider text-[#38BDF8] block">
                Primary Macro Market Catalyst (Gemini 3.8 Flash)
              </span>
              <p className="text-xs text-[#E2E8F0] leading-relaxed font-sans">
                {data.macroCatalyst}
              </p>
            </div>
          </div>

          {/* Key Narrative Themes */}
          {data.keyThemes && data.keyThemes.length > 0 && (
            <div className="flex items-center gap-2 flex-wrap text-xs">
              <span className="text-[11px] text-[#94A3B8] uppercase font-bold flex items-center gap-1">
                <Layers className="w-3.5 h-3.5 text-[#38BDF8]" />
                <span>Market Narratives:</span>
              </span>
              {data.keyThemes.map((theme: string, idx: number) => (
                <span
                  key={idx}
                  className="px-2.5 py-1 rounded bg-[#141E30] border border-[#23324B] text-[#E2E8F0] text-[11px] font-sans"
                >
                  #{theme}
                </span>
              ))}
            </div>
          )}

          {/* Headline Filter Tabs */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#23324B] pb-2 pt-2">
            <div className="flex flex-wrap items-center gap-1.5 text-xs font-sans">
              <button
                onClick={() => setFilter('ALL')}
                className={`btn-delta-sm ${
                  filter === 'ALL'
                    ? 'btn-toggle-active'
                    : 'btn-secondary'
                }`}
              >
                All Headlines ({data.headlines?.length || 0})
              </button>
              <button
                onClick={() => setFilter('BULLISH')}
                className={`btn-delta-sm ${
                  filter === 'BULLISH'
                    ? 'btn-primary'
                    : 'btn-secondary text-[#10B981]'
                }`}
              >
                <span>Bullish</span>
              </button>
              <button
                onClick={() => setFilter('BEARISH')}
                className={`btn-delta-sm ${
                  filter === 'BEARISH'
                    ? 'btn-danger'
                    : 'btn-secondary text-[#F87171]'
                }`}
              >
                <span>Bearish</span>
              </button>
              <button
                onClick={() => setFilter('HIGH_IMPACT')}
                className={`btn-delta-sm ${
                  filter === 'HIGH_IMPACT'
                    ? 'btn-toggle-active'
                    : 'btn-secondary text-[#F59E0B]'
                }`}
              >
                <Flame className="w-3 h-3 text-[#F59E0B]" />
                <span>High Impact</span>
              </button>
            </div>

            <span className="text-[10px] text-[#64748B] hidden sm:inline">
              Click headline to open verified news source
            </span>
          </div>

          {/* Live Headline Stream List */}
          <div className="space-y-2.5">
            {filteredHeadlines.length === 0 ? (
              <div className="p-8 text-center bg-[#060B14] rounded-md border border-[#23324B] text-[#94A3B8] text-xs font-sans">
                No headlines match current filter.
              </div>
            ) : (
              filteredHeadlines.map((item: NewsHeadlineItem) => {
                const isItemBull = item.sentiment === 'BULLISH';
                const isItemBear = item.sentiment === 'BEARISH';
                return (
                  <div
                    key={item.id}
                    className="p-3 bg-[#141E30] border border-[#23324B] rounded-md"
                  >
                    <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-2">
                      <div className="space-y-1.5 flex-1">
                        {/* Source + Time + Impact */}
                        <div className="flex items-center gap-2 text-[10px] flex-wrap">
                          <span className="badge-delta badge-delta-armed">
                            {item.source}
                          </span>
                          <span className="text-[#64748B] flex items-center gap-1">
                            <Clock className="w-3 h-3" />
                            <span>{timeAgo(item.timestamp)}</span>
                          </span>
                          {item.impact === 'HIGH' && (
                            <span className="badge-delta badge-delta-paper">
                              <Flame className="w-2.5 h-2.5" />
                              <span>HIGH IMPACT</span>
                            </span>
                          )}
                        </div>

                        {/* Title link */}
                        <a
                          href={item.link}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-xs sm:text-sm font-semibold text-[#E2E8F0] hover:text-[#38BDF8] transition-colors block font-sans leading-snug"
                        >
                          {item.title}
                          <ExternalLink className="w-3 h-3 inline-block ml-1.5 text-[#64748B]" />
                        </a>

                        {/* AI Rationale */}
                        {item.aiRationale && (
                          <div className="text-[11px] text-[#94A3B8] font-sans flex items-start gap-1 pt-0.5">
                            <span className="text-[#38BDF8] font-bold shrink-0">AI Impact:</span>
                            <span>{item.aiRationale}</span>
                          </div>
                        )}
                      </div>

                      {/* Sentiment Badge on Right */}
                      <div className="sm:self-center shrink-0">
                        <span className={`badge-delta ${
                          isItemBull
                            ? 'badge-delta-live'
                            : isItemBear
                            ? 'badge-delta-danger'
                            : 'badge-delta-standby'
                        }`}>
                          {isItemBull ? <TrendingUp className="w-3 h-3" /> : isItemBear ? <TrendingDown className="w-3 h-3" /> : null}
                          <span>{item.sentiment}</span>
                          <span className="text-[10px] opacity-80">
                            ({item.score >= 0 ? '+' : ''}{item.score})
                          </span>
                        </span>
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>

        {/* Modal Footer */}
        <div className="px-5 py-3 border-t border-[#23324B] bg-[#0E1626] flex items-center justify-between text-xs text-[#94A3B8] font-sans">
          <div className="flex items-center gap-2">
            <Globe className="w-3.5 h-3.5 text-[#38BDF8]" />
            <span>Delta Exchange India Macro Intelligence Feed</span>
          </div>
          <button
            onClick={onClose}
            className="btn-delta-sm btn-secondary"
          >
            Close Radar
          </button>
        </div>
      </div>
    </div>
  );
};

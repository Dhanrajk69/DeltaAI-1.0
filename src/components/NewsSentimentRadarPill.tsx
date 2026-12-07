import React from 'react';
import { NewsSentimentRadarData } from '../types';
import { Radio, TrendingUp, TrendingDown } from 'lucide-react';
import { useAiMatrixCorrelation } from '../context/AiMatrixCorrelationContext';

interface NewsSentimentRadarPillProps {
  radarData: NewsSentimentRadarData | null;
  isLoading: boolean;
  onOpenModal: () => void;
}

export const NewsSentimentRadarPill: React.FC<NewsSentimentRadarPillProps> = ({
  onOpenModal,
}) => {
  const { aiMatrixScore } = useAiMatrixCorrelation();
  const matrixScore = aiMatrixScore?.total ?? 140;
  const normalizedPct = Math.round((matrixScore - 90) / 0.9);
  const signedScore = Math.round((matrixScore - 90) * 0.8);
  const isBull = normalizedPct >= 0;
  const isBear = !isBull;

  return (
    <button
      type="button"
      onClick={onOpenModal}
      className={`btn-delta-sm font-mono-numbers shrink-0 max-w-full ${
        isBull
          ? 'bg-emerald-500/15 border border-emerald-500/40 hover:bg-emerald-500/25 text-emerald-300'
          : 'btn-danger'
      }`}
      title="Live News Sentiment Radar · Click to inspect crypto headlines and AI sentiment breakdown"
    >
      <div className="flex items-center gap-1">
        <Radio
          className={`w-3 h-3 sm:w-3.5 sm:h-3.5 shrink-0 ${
            isBull ? 'text-emerald-400' : 'text-rose-400'
          }`}
        />
        <span className="text-[11px] font-medium text-slate-300 hidden lg:inline">
          Sentiment
        </span>
      </div>

      <span className="text-slate-600 hidden lg:inline">·</span>

      <div className="flex items-center gap-1 whitespace-nowrap">
        {isBull ? (
          <TrendingUp className="w-3 h-3 text-emerald-400 shrink-0" />
        ) : (
          <TrendingDown className="w-3 h-3 text-rose-400 shrink-0" />
        )}

        <span className="font-semibold">
          {isBull ? `${normalizedPct}% Bull` : `${Math.abs(normalizedPct)}% Bear`}
        </span>

        <span className="text-[10px] text-slate-400 hidden sm:inline">
          ({signedScore >= 0 ? '+' : ''}{signedScore})
        </span>
      </div>
    </button>
  );
};

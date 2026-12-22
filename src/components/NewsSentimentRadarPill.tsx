import React from 'react';
import { NewsSentimentRadarData } from '../types';
import { Radio, TrendingUp, TrendingDown, Minus } from 'lucide-react';
import { useAiMatrixCorrelation } from '../context/AiMatrixCorrelationContext';

interface NewsSentimentRadarPillProps {
  radarData: NewsSentimentRadarData | null;
  isLoading: boolean;
  onOpenModal: () => void;
}

export const NewsSentimentRadarPill: React.FC<NewsSentimentRadarPillProps> = ({
  onOpenModal,
}) => {
  const {
    aiMatrixScore,
    directionalBias,
    signedDirectionalScore,
    directionalStrengthPct,
  } = useAiMatrixCorrelation();

  const isBull = directionalBias === 'BULLISH';
  const isBear = directionalBias === 'BEARISH';
  const isNeutral = directionalBias === 'NEUTRAL';
  const signedLabel =
    signedDirectionalScore > 0 ? `+${signedDirectionalScore}` : `${signedDirectionalScore}`;

  return (
    <button
      type="button"
      onClick={onOpenModal}
      className={`btn-delta-sm font-mono-numbers shrink-0 max-w-full ${
        isBull
          ? 'bg-[#0E1626] border border-[#23324B] hover:bg-[#1B283E] text-[#10B981]'
          : isBear
          ? 'bg-[#141E30] border border-[#23324B] hover:bg-[#141E30] text-[#F87171]'
          : 'bg-[#141E30] border border-[#23324B] hover:bg-[#1B283E] text-[#E2E8F0]'
      }`}
      title={`Unified Directional Bias: ${directionalBias} (${signedLabel}) · AI Matrix ${aiMatrixScore.total}/180 (${aiMatrixScore.grade}) · Click for News Sentiment Radar`}
    >
      <div className="flex items-center gap-1">
        <Radio
          className={`w-3 h-3 sm:w-3.5 sm:h-3.5 shrink-0 ${
            isBull ? 'text-[#10B981]' : isBear ? 'text-[#F87171]' : 'text-[#94A3B8]'
          }`}
        />
        <span className="text-[11px] font-medium text-[#E2E8F0] hidden lg:inline">
          Sentiment
        </span>
      </div>

      <span className="text-[#64748B] hidden lg:inline">·</span>

      <div className="flex items-center gap-1 whitespace-nowrap">
        {isBull ? (
          <TrendingUp className="w-3 h-3 text-[#10B981] shrink-0" />
        ) : isBear ? (
          <TrendingDown className="w-3 h-3 text-[#F87171] shrink-0" />
        ) : (
          <Minus className="w-3 h-3 text-[#94A3B8] shrink-0" />
        )}

        <span className="font-semibold">
          {isNeutral
            ? 'Neutral'
            : isBull
            ? `${directionalStrengthPct}% Bull`
            : `${directionalStrengthPct}% Bear`}
        </span>

        <span className="text-[10px] text-[#94A3B8] hidden sm:inline">
          ({signedLabel})
        </span>
      </div>
    </button>
  );
};

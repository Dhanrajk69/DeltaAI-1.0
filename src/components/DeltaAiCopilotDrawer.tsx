import React, { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import { motion, AnimatePresence, useReducedMotion } from 'framer-motion';
import {
  Sparkles,
  X,
  Send,
  Trash2,
  AlertTriangle,
  RefreshCw,
  ShieldCheck,
  ShieldAlert,
  Activity,
  ChevronRight,
  Bot,
  Loader2,
} from 'lucide-react';
import { useAiMatrixCorrelation } from '../context/AiMatrixCorrelationContext';
import type { UnifiedGatesResult } from '../utils/unifiedConfluence';
import { CopilotGlobalHealthView } from './CopilotGlobalHealthView';
import { CopilotPositionIntelligenceView } from './CopilotPositionIntelligenceView';
import { CopilotEventsIntelligenceView } from './CopilotEventsIntelligenceView';
import { CopilotQaView } from './CopilotQaView';
import { CopilotGovernanceView } from './CopilotGovernanceView';
import { CopilotWorkspaceOverview } from './CopilotWorkspaceOverview';
import { frontendHealthTracker } from '../utils/frontendHealthTracker';
import type { GlobalApplicationHealthSnapshot, HealthIssueStatus } from '../types/copilotHealth';
import type {
  CopilotEventNotificationPrefs,
  CopilotEventsIntelligencePayload,
  GlobalMarketScannerResult,
  PositionValidationBatchResponse,
} from '../types/copilotIntelligence';
import type {
  ApplicationQAReport,
  CopilotArchitectureSnapshot,
  CopilotOrchestratorResponse,
  CopilotSchedulerConfig,
  Part6RecommendationsPayload,
  PermittedGatewayToolId,
} from '../types/copilotGovernance';
import { authFetch } from '../services/firebaseClient';

export interface CopilotMessage {
  id: string;
  role: 'user' | 'model';
  text: string;
  timestamp: number;
  isError?: boolean;
  isRateLimited?: boolean;
}

export interface DeltaAiCopilotDrawerProps {
  markets: Record<string, any>;
  selectedSymbol: string;
  tradingMode: 'PAPER' | 'LIVE';
  portfolio?: {
    equity?: number;
    availableMargin?: number;
    usedMargin?: number;
    unrealizedPnl?: number;
    realizedPnlToday?: number;
  } | null;
  positions: any[];
  sniperCurrentSignal?: any;
  sniperActiveTrade?: any;
  cprConfluenceStatus?: {
    label?: string;
    tone?: string;
    isInsideVirginCpr?: boolean;
    isVirginCprDetected?: boolean;
    title?: string;
  } | null;
  cprStrengthMetric?: {
    ratio?: number;
    dailyRange?: number;
    cprWidth?: number;
    isCompressed?: boolean;
    stateLabel?: string;
  } | null;
  controlState?: {
    killSwitchActive?: boolean;
    killSwitchActive_paper?: boolean;
    killSwitchActive_live?: boolean;
    threeSlLocked?: boolean;
    sniperStrategyMode?: string;
    autoRegimeEnabled?: boolean;
    autoExecuteEnabled?: boolean;
  } | null;
  unifiedGates?: UnifiedGatesResult | null;
  wsStatus?: string;
  wsLatency?: number;
  wsLastTickTimestamp?: number;
  wsLastCandleTimestamp?: number;
  externalOpen?: boolean;
  onExternalOpenChange?: (open: boolean) => void;
}

const CONTEXT_CHIPS = [
  'Why are gates blocked right now?',
  'How is DeltaAI performing overall?',
  'Validate all my open positions',
  'Does the exchange SL match DeltaAI?',
  'Check all application errors',
  'What major market events are coming?',
  'Which instruments have good opportunities?',
  'Run a full system audit',
  'What improvements do you recommend?',
  'Should I trade perp or Iron Condor now?',
] as const;

function renderFormattedLine(line: string, lineKey: string): React.ReactNode {
  const parts = line.split(/(\*\*[^*]+\*\*)/g);
  return (
    <React.Fragment key={lineKey}>
      {parts.map((part, idx) => {
        if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
          return (
            <strong key={`${lineKey}-b-${idx}`} className="font-semibold text-[#E2E8F0]">
              {part.slice(2, -2)}
            </strong>
          );
        }
        return <React.Fragment key={`${lineKey}-t-${idx}`}>{part}</React.Fragment>;
      })}
    </React.Fragment>
  );
}

function CopilotMessageContent({ text }: { text: string }) {
  const lines = text.split('\n');
  return (
    <div className="space-y-1.5 text-[12px] leading-relaxed text-[#E2E8F0] break-words">
      {lines.map((rawLine, idx) => {
        const trimmed = rawLine.trim();
        if (!trimmed) {
          return <div key={`sp-${idx}`} className="h-1" />;
        }
        const bulletMatch = trimmed.match(/^[-*•]\s+(.*)$/);
        if (bulletMatch) {
          return (
            <div key={`li-${idx}`} className="flex items-start gap-1.5 pl-0.5">
              <span className="mt-1.5 h-1 w-1 shrink-0 rounded-full bg-[#38BDF8]" />
              <span className="flex-1">{renderFormattedLine(bulletMatch[1], `li-${idx}`)}</span>
            </div>
          );
        }
        const numberedMatch = trimmed.match(/^(\d+\.)\s+(.*)$/);
        if (numberedMatch) {
          return (
            <div key={`ol-${idx}`} className="flex items-start gap-1.5 pl-0.5">
              <span className="shrink-0 font-mono text-[11px] font-semibold text-[#38BDF8]">
                {numberedMatch[1]}
              </span>
              <span className="flex-1">{renderFormattedLine(numberedMatch[2], `ol-${idx}`)}</span>
            </div>
          );
        }
        return (
          <p key={`p-${idx}`} className="text-[#E2E8F0]">
            {renderFormattedLine(trimmed, `p-${idx}`)}
          </p>
        );
      })}
    </div>
  );
}

function formatCompactPrice(val?: number | null): string {
  if (typeof val !== 'number' || !Number.isFinite(val) || val <= 0) return '—';
  return `$${val.toLocaleString(undefined, {
    minimumFractionDigits: val >= 1000 ? 1 : 2,
    maximumFractionDigits: val >= 1000 ? 1 : 3,
  })}`;
}

export const DeltaAiCopilotDrawer: React.FC<DeltaAiCopilotDrawerProps> = ({
  markets,
  selectedSymbol,
  tradingMode,
  portfolio,
  positions,
  sniperCurrentSignal,
  sniperActiveTrade,
  cprConfluenceStatus,
  cprStrengthMetric,
  controlState,
  unifiedGates,
  wsStatus,
  wsLatency,
  wsLastTickTimestamp,
  wsLastCandleTimestamp,
  externalOpen,
  onExternalOpenChange,
}) => {
  const prefersReducedMotion = useReducedMotion();
  const [internalOpen, setInternalOpen] = useState(false);
  const isOpen = externalOpen !== undefined ? externalOpen : internalOpen;
  const setIsOpen = useCallback(
    (next: boolean | ((prev: boolean) => boolean)) => {
      const resolved = typeof next === 'function' ? next(isOpen) : next;
      if (onExternalOpenChange) {
        onExternalOpenChange(resolved);
      } else {
        setInternalOpen(resolved);
      }
    },
    [isOpen, onExternalOpenChange]
  );
  const [activeTab, setActiveTab] = useState<'CHAT' | 'WORKSPACE' | 'HEALTH' | 'POSITIONS' | 'EVENTS' | 'QA' | 'CONTROL'>('CHAT');
  const [workspaceMode, setWorkspaceMode] = useState<'LIVE' | 'PAPER'>(tradingMode);
  const [isWorkspaceSyncing, setIsWorkspaceSyncing] = useState(false);
  const [workspaceError, setWorkspaceError] = useState<string | null>(null);
  const [healthSnapshot, setHealthSnapshot] = useState<GlobalApplicationHealthSnapshot | null>(null);
  const [isHealthLoading, setIsHealthLoading] = useState(false);
  const [healthError, setHealthError] = useState<string | null>(null);
  const [positionValidation, setPositionValidation] = useState<PositionValidationBatchResponse | null>(null);
  const [marketScanner, setMarketScanner] = useState<GlobalMarketScannerResult | null>(null);
  const [isPositionsLoading, setIsPositionsLoading] = useState(false);
  const [positionsError, setPositionsError] = useState<string | null>(null);
  const [eventsIntelligence, setEventsIntelligence] = useState<CopilotEventsIntelligencePayload | null>(null);
  const [isEventsLoading, setIsEventsLoading] = useState(false);
  const [eventsError, setEventsError] = useState<string | null>(null);
  const [qaReport, setQaReport] = useState<ApplicationQAReport | null>(null);
  const [isQaLoading, setIsQaLoading] = useState(false);
  const [qaError, setQaError] = useState<string | null>(null);
  const [recommendationsData, setRecommendationsData] = useState<Part6RecommendationsPayload | null>(null);
  const [architectureData, setArchitectureData] = useState<CopilotArchitectureSnapshot | null>(null);
  const [isControlLoading, setIsControlLoading] = useState(false);
  const [controlError, setControlError] = useState<string | null>(null);
  const [messages, setMessages] = useState<CopilotMessage[]>([]);
  const [inputValue, setInputValue] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [rateLimitNotice, setRateLimitNotice] = useState<string | null>(null);
  const [lastFailedPrompt, setLastFailedPrompt] = useState<string | null>(null);

  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);

  const {
    aiMatrixScore,
    agentScores,
    totalMatrixScore,
    matrixMaxScore,
    tradeGrade,
    convictionPct,
    directionalBias,
    directionalSide,
    directionalStrengthLabel,
    correlatedSignal,
    lockedActiveSignal,
    signalValidity,
    riskEvaluation,
    dailyLossPct,
    consecutiveStopouts,
    isCircuitBreakerTripped,
    circuitBreakerReason,
    cuedPadSetup,
    maSlopeData,
  } = useAiMatrixCorrelation();

  const activeMarket = useMemo(() => {
    const direct = markets?.[selectedSymbol];
    if (direct) return direct;
    const base = selectedSymbol?.replace(/USDT$|USD$/i, '') || 'BTC';
    return markets?.[`${base}USDT`] || markets?.[`${base}USD`] || markets?.BTCUSDT || null;
  }, [markets, selectedSymbol]);

  const activeAdx15m = useMemo(() => {
    const adxVal =
      sniperCurrentSignal?.adx15m ??
      sniperCurrentSignal?.adx ??
      sniperCurrentSignal?.indicators?.adx15m ??
      sniperCurrentSignal?.indicators?.adx ??
      null;
    return typeof adxVal === 'number' && Number.isFinite(adxVal) ? Number(adxVal.toFixed(1)) : null;
  }, [sniperCurrentSignal]);

  const openPositionsSummary = useMemo(() => {
    const safeList = Array.isArray(positions) ? positions : [];
    const perpCount = safeList.filter(
      (p) => p?.contract_type !== 'call_options' && p?.contract_type !== 'put_options'
    ).length;
    const optionsCount = safeList.length - perpCount;
    return { total: safeList.length, perpCount, optionsCount };
  }, [positions]);

  // Initialize passive browser health tracking once
  useEffect(() => {
    frontendHealthTracker.initialize();
  }, []);

  // Keep passive client telemetry synced for drift comparison
  useEffect(() => {
    frontendHealthTracker.setContext({
      activeMode: tradingMode,
      selectedSymbol,
      displayedMarkPrice:
        typeof activeMarket?.markPrice === 'number' && Number.isFinite(activeMarket.markPrice)
          ? activeMarket.markPrice
          : null,
      displayedOpenPositionsCount: openPositionsSummary.total,
      wsClientStatus: wsStatus ?? null,
      wsLastTickMs: wsLastTickTimestamp ?? null,
      wsLastCandleMs: wsLastCandleTimestamp ?? null,
      wsLatencyMs: typeof wsLatency === 'number' && Number.isFinite(wsLatency) ? wsLatency : null,
    });
  }, [
    tradingMode,
    selectedSymbol,
    activeMarket?.markPrice,
    openPositionsSummary.total,
    wsStatus,
    wsLastTickTimestamp,
    wsLastCandleTimestamp,
    wsLatency,
  ]);

  const fetchGlobalHealth = useCallback(async () => {
    setIsHealthLoading(true);
    setHealthError(null);
    try {
      await frontendHealthTracker.syncWithBackend(true);
      const res = await authFetch('/api/copilot/health');
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.success || !data?.health) {
        throw new Error(data?.error || `Health endpoint returned HTTP ${res.status}`);
      }
      setHealthSnapshot(data.health);
    } catch (err: any) {
      setHealthError(err?.message || 'Unable to load global system health');
    } finally {
      setIsHealthLoading(false);
    }
  }, []);

  const handleUpdateIssueStatus = useCallback(
    async (issueId: string, status: HealthIssueStatus) => {
      const res = await authFetch('/api/copilot/health/issues/status', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ issueId, status }),
      });
      if (res.ok) {
        await fetchGlobalHealth();
      }
    },
    [fetchGlobalHealth]
  );

  const fetchPositionsAndScanner = useCallback(async () => {
    setIsPositionsLoading(true);
    setPositionsError(null);
    try {
      const [valRes, scanRes] = await Promise.all([
        authFetch(`/api/copilot/positions-validation?mode=${tradingMode}`),
        authFetch(`/api/copilot/market-scanner?mode=${tradingMode}`),
      ]);
      const valData = await valRes.json().catch(() => ({}));
      const scanData = await scanRes.json().catch(() => ({}));
      if (!valRes.ok || !valData?.success) {
        throw new Error(valData?.error || `Position validation returned HTTP ${valRes.status}`);
      }
      if (!scanRes.ok || !scanData?.success) {
        throw new Error(scanData?.error || `Market scanner returned HTTP ${scanRes.status}`);
      }
      setPositionValidation(valData.validation);
      setMarketScanner(scanData.scanner);
    } catch (err: any) {
      setPositionsError(err?.message || 'Unable to load position validation & market scanner');
    } finally {
      setIsPositionsLoading(false);
    }
  }, [tradingMode]);

  const fetchEventsIntelligence = useCallback(
    async (forceRefresh = false) => {
      setIsEventsLoading(true);
      setEventsError(null);
      try {
        const res = await authFetch(
          `/api/copilot/events-intelligence?mode=${tradingMode}&refresh=${forceRefresh ? 'true' : 'false'}`
        );
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data?.success || !data?.events) {
          throw new Error(data?.error || `Events intelligence returned HTTP ${res.status}`);
        }
        setEventsIntelligence(data.events);
      } catch (err: any) {
        setEventsError(err?.message || 'Unable to load macro calendar & market events');
      } finally {
        setIsEventsLoading(false);
      }
    },
    [tradingMode]
  );

  const handleUpdateEventPrefs = useCallback(
    async (patch: Partial<CopilotEventNotificationPrefs>) => {
      const res = await authFetch('/api/copilot/events-preferences', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      if (res.ok) {
        await fetchEventsIntelligence(false);
      }
    },
    [fetchEventsIntelligence]
  );

  const fetchQaReport = useCallback(async () => {
    setIsQaLoading(true);
    setQaError(null);
    try {
      const res = await authFetch(`/api/copilot/qa?mode=${tradingMode}`);
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.success || !data?.qa) {
        throw new Error(data?.error || `QA endpoint returned HTTP ${res.status}`);
      }
      setQaReport(data.qa);
    } catch (err: any) {
      setQaError(err?.message || 'Unable to run application QA audit');
    } finally {
      setIsQaLoading(false);
    }
  }, [tradingMode]);

  const fetchControlData = useCallback(async () => {
    setIsControlLoading(true);
    setControlError(null);
    try {
      const [recRes, archRes] = await Promise.all([
        authFetch(`/api/copilot/recommendations?mode=${tradingMode}`),
        authFetch(`/api/copilot/architecture?mode=${tradingMode}`),
      ]);
      const recData = await recRes.json().catch(() => ({}));
      const archData = await archRes.json().catch(() => ({}));
      if (!recRes.ok || !recData?.success) {
        throw new Error(recData?.error || `Recommendations returned HTTP ${recRes.status}`);
      }
      if (!archRes.ok || !archData?.success) {
        throw new Error(archData?.error || `Architecture returned HTTP ${archRes.status}`);
      }
      setRecommendationsData(recData.recommendations);
      setArchitectureData(archData.architecture);
    } catch (err: any) {
      setControlError(err?.message || 'Unable to load governance & architecture data');
    } finally {
      setIsControlLoading(false);
    }
  }, [tradingMode]);

  const handleProposeAction = useCallback(
    async (toolId: PermittedGatewayToolId, reason: string, params?: Record<string, unknown>) => {
      const res = await authFetch('/api/copilot/actions/propose', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ toolId, mode: tradingMode, reason, params }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.success) {
        setControlError(data?.message || data?.error || 'Action proposal blocked.');
      }
      await fetchControlData();
    },
    [tradingMode, fetchControlData]
  );

  const handleExecuteAction = useCallback(
    async (approvalId: string) => {
      const res = await authFetch('/api/copilot/actions/execute', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ approvalId, confirmed: true }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.success) {
        setControlError(data?.message || data?.error || 'Action execution failed.');
      }
      await fetchControlData();
    },
    [fetchControlData]
  );

  const handleRejectAction = useCallback(
    async (approvalId: string) => {
      await authFetch('/api/copilot/actions/reject', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ approvalId }),
      });
      await fetchControlData();
    },
    [fetchControlData]
  );

  const handleSaveSchedulerConfig = useCallback(
    async (patch: Partial<CopilotSchedulerConfig>) => {
      const res = await authFetch('/api/copilot/scheduler/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      if (!res.ok) {
        setControlError('Failed to save monitoring intervals.');
      }
      await fetchControlData();
    },
    [fetchControlData]
  );

  const fetchWorkspaceAll = useCallback(async (targetMode: 'LIVE' | 'PAPER') => {
    setIsWorkspaceSyncing(true);
    setWorkspaceError(null);
    try {
      await frontendHealthTracker.syncWithBackend(true);
      const [hRes, vRes, sRes, eRes, qRes, rRes, aRes] = await Promise.all([
        authFetch('/api/copilot/health'),
        authFetch(`/api/copilot/positions-validation?mode=${targetMode}`),
        authFetch(`/api/copilot/market-scanner?mode=${targetMode}`),
        authFetch(`/api/copilot/events-intelligence?mode=${targetMode}&refresh=false`),
        authFetch(`/api/copilot/qa?mode=${targetMode}`),
        authFetch(`/api/copilot/recommendations?mode=${targetMode}`),
        authFetch(`/api/copilot/architecture?mode=${targetMode}`),
      ]);
      const [hD, vD, sD, eD, qD, rD, aD] = await Promise.all([
        hRes.json().catch(() => ({})),
        vRes.json().catch(() => ({})),
        sRes.json().catch(() => ({})),
        eRes.json().catch(() => ({})),
        qRes.json().catch(() => ({})),
        rRes.json().catch(() => ({})),
        aRes.json().catch(() => ({})),
      ]);
      if (hRes.ok && hD?.health) setHealthSnapshot(hD.health);
      if (vRes.ok && vD?.validation) setPositionValidation(vD.validation);
      if (sRes.ok && sD?.scanner) setMarketScanner(sD.scanner);
      if (eRes.ok && eD?.events) setEventsIntelligence(eD.events);
      if (qRes.ok && qD?.qa) setQaReport(qD.qa);
      if (rRes.ok && rD?.recommendations) setRecommendationsData(rD.recommendations);
      if (aRes.ok && aD?.architecture) setArchitectureData(aD.architecture);
    } catch (err: any) {
      setWorkspaceError(err?.message || 'Unable to sync Global Intelligence workspace');
    } finally {
      setIsWorkspaceSyncing(false);
    }
  }, []);

  const handleWorkspaceModeChange = useCallback(
    (nextMode: 'LIVE' | 'PAPER') => {
      setWorkspaceMode(nextMode);
      // Clear mode-specific cached snapshots immediately to prevent visual cross-mode bleed
      setPositionValidation(null);
      setMarketScanner(null);
      setQaReport(null);
      setRecommendationsData(null);
      void fetchWorkspaceAll(nextMode);
    },
    [fetchWorkspaceAll]
  );

  const handleRunQuickAction = useCallback(
    async (query: string, _label: string): Promise<CopilotOrchestratorResponse | null> => {
      setWorkspaceError(null);
      try {
        const res = await authFetch('/api/copilot/orchestrate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ query, mode: workspaceMode }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data?.success || !data?.result) {
          throw new Error(data?.error || `Action returned HTTP ${res.status}`);
        }
        return data.result as CopilotOrchestratorResponse;
      } catch (err: any) {
        setWorkspaceError(err?.message || 'Quick action failed safely');
        return null;
      }
    },
    [workspaceMode]
  );

  useEffect(() => {
    if (!isOpen) return;
    if (activeTab === 'WORKSPACE') {
      void fetchWorkspaceAll(workspaceMode);
    } else if (activeTab === 'HEALTH') {
      void fetchGlobalHealth();
    } else if (activeTab === 'POSITIONS') {
      void fetchPositionsAndScanner();
    } else if (activeTab === 'EVENTS') {
      void fetchEventsIntelligence(false);
    } else if (activeTab === 'QA') {
      void fetchQaReport();
    } else if (activeTab === 'CONTROL') {
      void fetchControlData();
    }
  }, [
    isOpen,
    activeTab,
    workspaceMode,
    fetchWorkspaceAll,
    fetchGlobalHealth,
    fetchPositionsAndScanner,
    fetchEventsIntelligence,
    fetchQaReport,
    fetchControlData,
  ]);

  // Escape key dismissal
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsOpen(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, setIsOpen]);

  // Focus input on drawer open
  useEffect(() => {
    if (isOpen) {
      const timer = setTimeout(() => {
        inputRef.current?.focus();
      }, 120);
      return () => clearTimeout(timer);
    }
  }, [isOpen]);

  // Scroll to bottom on new message or loading change
  useEffect(() => {
    if (isOpen) {
      messagesEndRef.current?.scrollIntoView({ behavior: prefersReducedMotion ? 'auto' : 'smooth' });
    }
  }, [messages, isLoading, isOpen, prefersReducedMotion]);

  // Abort in-flight chat request on unmount
  useEffect(() => {
    return () => {
      abortControllerRef.current?.abort();
    };
  }, []);

  // Build strictly sanitized live telemetry snapshot ON DEMAND (zero background polling)
  const buildClientTelemetrySnapshot = useCallback(() => {
    const pickSafeMarket = (sym: string) => {
      const m = markets?.[sym];
      if (!m) return null;
      return {
        symbol: m.symbol || sym,
        markPrice: typeof m.markPrice === 'number' ? Number(m.markPrice.toFixed(4)) : null,
        change24hPct: typeof m.change24h === 'number' ? Number(m.change24h.toFixed(2)) : null,
        fundingRatePct: typeof m.fundingRate === 'number' ? Number(m.fundingRate.toFixed(4)) : null,
      };
    };

    const activeSignal = lockedActiveSignal || correlatedSignal || null;
    const safePositions = (Array.isArray(positions) ? positions : []).slice(0, 15).map((p) => {
      const isOption =
        p?.contract_type === 'call_options' ||
        p?.contract_type === 'put_options' ||
        /^(C|P)-/i.test(String(p?.symbol || ''));
      return {
        symbol: String(p?.symbol || ''),
        type: isOption ? (p?.contract_type || 'option') : 'perpetual',
        side: p?.side || (Number(p?.size || 0) >= 0 ? 'LONG' : 'SHORT'),
        size: Number(p?.size ?? p?.contracts ?? 0),
        entryPrice: Number(p?.entryPrice ?? p?.entry_price ?? 0),
        markPrice: Number(p?.markPrice ?? p?.mark_price ?? 0),
        stopLoss: p?.stopLoss ?? p?.stop_loss ?? null,
        takeProfit: p?.takeProfit ?? p?.take_profit ?? null,
        unrealizedPnl: Number(p?.unrealizedPnl ?? p?.unrealized_pnl ?? 0),
        leverage: p?.leverage ?? null,
        strikePrice: isOption ? (p?.strike_price ?? p?.strikePrice ?? null) : undefined,
        delta: isOption ? (p?.greeks?.delta ?? p?.delta ?? null) : undefined,
      };
    });

    const gateBlockReasons: string[] = [];
    if (controlState?.killSwitchActive) {
      gateBlockReasons.push(
        tradingMode === 'PAPER' ? 'Paper Kill Switch is ACTIVE' : 'Live Kill Switch is ACTIVE'
      );
    }
    if (controlState?.threeSlLocked) gateBlockReasons.push('3-SL Daily Lockout is ACTIVE');
    if (isCircuitBreakerTripped) {
      gateBlockReasons.push(circuitBreakerReason || 'Circuit breaker tripped');
    }
    if (riskEvaluation && !riskEvaluation.approved) {
      if (riskEvaluation.gateFailed) {
        gateBlockReasons.push(`Gate failed: ${riskEvaluation.gateFailed}`);
      }
      if (riskEvaluation.rejectionReason) {
        gateBlockReasons.push(String(riskEvaluation.rejectionReason));
      }
    }
    if (signalValidity && signalValidity.status === 'OVERDUE' && signalValidity.reason) {
      gateBlockReasons.push(`Signal validity (${signalValidity.status}): ${signalValidity.reason}`);
    }
    if (Array.isArray(sniperCurrentSignal?.gateFailures)) {
      gateBlockReasons.push(...sniperCurrentSignal.gateFailures);
    }

    const stagedEntry =
      cuedPadSetup?.price ??
      lockedActiveSignal?.entryPrice ??
      correlatedSignal?.entryPrice ??
      sniperCurrentSignal?.entryPrice ??
      null;
    const stagedSl =
      cuedPadSetup?.stopLoss ??
      lockedActiveSignal?.stopLoss ??
      correlatedSignal?.stopLoss ??
      sniperCurrentSignal?.stopLoss ??
      null;
    const stagedTp1 =
      cuedPadSetup?.takeProfit ??
      lockedActiveSignal?.tp1 ??
      correlatedSignal?.tp1 ??
      sniperCurrentSignal?.tp1 ??
      null;
    const stagedTp2 =
      lockedActiveSignal?.tp2 ?? correlatedSignal?.tp2 ?? sniperCurrentSignal?.tp2 ?? null;
    const stagedTp3 =
      lockedActiveSignal?.tp3 ?? correlatedSignal?.tp3 ?? sniperCurrentSignal?.tp3 ?? null;

    return {
      selectedSymbol,
      tradingMode,
      markets: {
        BTCUSDT: pickSafeMarket('BTCUSDT') || pickSafeMarket('BTCUSD'),
        ETHUSDT: pickSafeMarket('ETHUSDT') || pickSafeMarket('ETHUSD'),
        selected: activeMarket
          ? {
              symbol: activeMarket.symbol || selectedSymbol,
              markPrice: activeMarket.markPrice,
              change24hPct: activeMarket.change24h,
              fundingRatePct: activeMarket.fundingRate,
            }
          : null,
      },
      aiMatrix: {
        score: totalMatrixScore,
        maxScore: matrixMaxScore,
        compositeIndex: aiMatrixScore,
        grade: tradeGrade,
        convictionPct,
        directionalBias,
        directionalSide,
        strengthLabel: directionalStrengthLabel,
        agents: agentScores
          ? {
              trend: agentScores.trend,
              smartMoney: agentScores.smartMoney,
              options: agentScores.options,
              risk: agentScores.risk,
            }
          : null,
      },
      cpr: (() => {
        const cam = sniperCurrentSignal?.camarilla;
        const refMark =
          typeof activeMarket?.markPrice === 'number' && activeMarket.markPrice > 0
            ? activeMarket.markPrice
            : 0;
        const dailyRange =
          typeof cam?.range === 'number' && cam.range > 0
            ? cam.range
            : refMark > 0
            ? Number((refMark * 0.022).toFixed(2))
            : null;
        const rawCprWidth =
          typeof cam?.cprWidth === 'number' && cam.cprWidth > 0
            ? cam.cprWidth
            : dailyRange
            ? Number((dailyRange * 0.16).toFixed(2))
            : null;
        const computedRatio =
          cprStrengthMetric?.ratio ??
          (dailyRange && rawCprWidth
            ? Number((dailyRange / Math.max(rawCprWidth, dailyRange * 0.02)).toFixed(1))
            : null);
        const computedCompressed =
          cprStrengthMetric?.isCompressed ??
          (typeof computedRatio === 'number' ? computedRatio >= 5.5 : false);
        const computedState =
          cprStrengthMetric?.stateLabel ??
          (typeof computedRatio === 'number'
            ? computedCompressed
              ? 'Compressed'
              : 'Stretched'
            : null);
        const virgin = sniperCurrentSignal?.virginCpr;
        return {
          confluenceLabel:
            cprConfluenceStatus?.label ||
            virgin?.summary ||
            (cam?.cprRegime ? `${cam.cprRegime} CPR` : null),
          confluenceTone: cprConfluenceStatus?.tone || null,
          isInsideVirginCpr: Boolean(cprConfluenceStatus?.isInsideVirginCpr),
          hasVirginCprWarning: Boolean(virgin?.hasWarning),
          hasVirginCprConfluence: Boolean(virgin?.hasConfluence),
          strengthRatio: computedRatio,
          strengthState: computedState,
          isCompressed: computedCompressed,
          camarillaRegime: cam?.cprRegime || null,
          cprWidthRatioPct:
            typeof cam?.cprWidthRatio === 'number'
              ? Number((cam.cprWidthRatio * 100).toFixed(3))
              : null,
          pivot5m: sniperCurrentSignal?.cpr5m?.pivot ?? cam?.pivot ?? null,
          pivot4h: sniperCurrentSignal?.cpr4h?.pivot ?? null,
          tc: cam?.tc ?? null,
          bc: cam?.bc ?? null,
        };
      })(),
      indicators: {
        adx15m: activeAdx15m,
        maSlope15m: maSlopeData
          ? {
              slopePct: maSlopeData.slopePct,
              slopeFormatted: maSlopeData.slopeFormatted,
              direction: maSlopeData.direction,
              confidencePct: maSlopeData.confidencePct,
              signalAlignment: maSlopeData.signalAlignment,
            }
          : null,
        strategyMode: controlState?.sniperStrategyMode || sniperCurrentSignal?.strategyMode || null,
        autoRegimeEnabled: Boolean(controlState?.autoRegimeEnabled),
        autoExecuteEnabled: Boolean(controlState?.autoExecuteEnabled),
      },
      strategyGates: (() => {
        if (!unifiedGates) return null;
        const allPassed = Boolean(unifiedGates.allGatesPassed ?? unifiedGates.allPassed);
        const failedGates = (Array.isArray(unifiedGates.gates) ? unifiedGates.gates : [])
          .filter((g) => !g.passed)
          .map((g) => ({
            gate: `Gate ${g.index}`,
            id: g.id,
            label: g.label,
            status: g.status,
            readout: g.readout,
            detail: g.detail,
          }));
        const passedGates = (Array.isArray(unifiedGates.gates) ? unifiedGates.gates : [])
          .filter((g) => g.passed)
          .map((g) => ({
            gate: `Gate ${g.index}`,
            id: g.id,
            label: g.label,
            readout: g.readout,
          }));
        return {
          strategyId: unifiedGates.strategyId,
          strategyBadge: unifiedGates.strategyBadge,
          overallStatus: unifiedGates.overallStatus,
          allGatesPassed: allPassed,
          passedCount: unifiedGates.passedCount,
          totalGates: unifiedGates.totalCount,
          blockCode: unifiedGates.blockCode,
          blockReason: unifiedGates.blockReason,
          statusBannerLabel: unifiedGates.statusBannerLabel,
          failedGates,
          passedGates,
        };
      })(),
      accountSafety: (() => {
        const activeModeKillSwitch =
          tradingMode === 'LIVE'
            ? Boolean(controlState?.killSwitchActive_live ?? controlState?.killSwitchActive)
            : Boolean(controlState?.killSwitchActive_paper ?? controlState?.killSwitchActive);
        return {
          allClear:
            !activeModeKillSwitch &&
            !controlState?.threeSlLocked &&
            !isCircuitBreakerTripped &&
            riskEvaluation?.approved !== false,
          killSwitchActive: activeModeKillSwitch,
          threeSlLocked: Boolean(controlState?.threeSlLocked),
          circuitBreakerTripped: Boolean(isCircuitBreakerTripped),
          circuitBreakerReason: isCircuitBreakerTripped ? circuitBreakerReason || 'Circuit breaker tripped' : null,
          dailyLossPct,
          consecutiveStopouts,
          riskApproved: riskEvaluation?.approved ?? null,
          riskGateFailed: riskEvaluation?.gateFailed ?? null,
          riskRejectionReason: riskEvaluation?.rejectionReason ?? null,
        };
      })(),
      riskGates: {
        approved: riskEvaluation?.approved ?? null,
        gateFailed: riskEvaluation?.gateFailed ?? null,
        rejectionReason: riskEvaluation?.rejectionReason ?? null,
        maxDollarRisk: riskEvaluation?.maxDollarRisk ?? null,
        riskRewardRatio: riskEvaluation?.riskRewardRatio ?? null,
        killSwitchActive:
          tradingMode === 'LIVE'
            ? Boolean(controlState?.killSwitchActive_live ?? controlState?.killSwitchActive)
            : Boolean(controlState?.killSwitchActive_paper ?? controlState?.killSwitchActive),
        threeSlLocked: Boolean(controlState?.threeSlLocked),
        circuitBreakerTripped: Boolean(isCircuitBreakerTripped),
        dailyLossPct,
        consecutiveStopouts,
        strategyAllGatesPassed: unifiedGates
          ? Boolean(unifiedGates.allGatesPassed ?? unifiedGates.allPassed)
          : null,
        strategyPassedCount: unifiedGates?.passedCount ?? null,
        strategyTotalGates: unifiedGates?.totalCount ?? null,
        blockReasons: Array.from(new Set(gateBlockReasons.filter(Boolean))).slice(0, 12),
        signalValidity: signalValidity
          ? {
              status: signalValidity.status,
              driftPct: signalValidity.driftPct,
              isExpiredByTime: signalValidity.isExpiredByTime,
              isMissedEntryDrift: signalValidity.isMissedEntryDrift,
              isTargetOrStopBreached: signalValidity.isTargetOrStopBreached,
              reason: signalValidity.reason,
            }
          : null,
      },
      stagedSetup: {
        symbol: cuedPadSetup?.symbol || activeSignal?.symbol || selectedSymbol,
        side:
          cuedPadSetup?.side ||
          directionalSide ||
          lockedActiveSignal?.direction ||
          correlatedSignal?.side ||
          null,
        entryPrice: stagedEntry,
        stopLoss: stagedSl,
        tp1: stagedTp1,
        tp2: stagedTp2,
        tp3: stagedTp3,
        riskRewardRatio:
          correlatedSignal?.riskRewardRatio ??
          riskEvaluation?.riskRewardRatio ??
          sniperCurrentSignal?.riskRewardRatio ??
          null,
      },
      sniperActiveTrade: sniperActiveTrade
        ? {
            symbol: sniperActiveTrade.symbol,
            side: sniperActiveTrade.side,
            entryPrice: sniperActiveTrade.entryPrice,
            stopLoss: sniperActiveTrade.stopLoss,
            tp1: sniperActiveTrade.tp1,
            tp2: sniperActiveTrade.tp2,
            status: sniperActiveTrade.status,
          }
        : null,
      account: portfolio
        ? {
            equityUsd: portfolio.equity,
            availableMarginUsd: portfolio.availableMargin,
            usedMarginUsd: portfolio.usedMargin,
            unrealizedPnlUsd: portfolio.unrealizedPnl,
            realizedPnlTodayUsd: portfolio.realizedPnlToday,
          }
        : null,
      openPositions: safePositions,
    };
  }, [
    markets,
    selectedSymbol,
    tradingMode,
    activeMarket,
    totalMatrixScore,
    matrixMaxScore,
    aiMatrixScore,
    tradeGrade,
    convictionPct,
    directionalBias,
    directionalSide,
    directionalStrengthLabel,
    agentScores,
    cprConfluenceStatus,
    cprStrengthMetric,
    sniperCurrentSignal,
    activeAdx15m,
    maSlopeData,
    controlState,
    riskEvaluation,
    isCircuitBreakerTripped,
    circuitBreakerReason,
    dailyLossPct,
    consecutiveStopouts,
    signalValidity,
    cuedPadSetup,
    lockedActiveSignal,
    correlatedSignal,
    sniperActiveTrade,
    portfolio,
    positions,
    unifiedGates,
  ]);

  const sendMessage = useCallback(
    async (rawText: string) => {
      const trimmed = rawText.trim();
      if (!trimmed || isLoading) return;

      setRateLimitNotice(null);
      setLastFailedPrompt(null);
      setInputValue('');

      const userMsg: CopilotMessage = {
        id: `u-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        role: 'user',
        text: trimmed,
        timestamp: Date.now(),
      };

      const historyPayload = messages
        .filter((m) => !m.isError)
        .slice(-14)
        .map((m) => ({ role: m.role, text: m.text }));

      setMessages((prev) => [...prev, userMsg]);
      setIsLoading(true);

      abortControllerRef.current?.abort();
      const controller = new AbortController();
      abortControllerRef.current = controller;

      try {
        const clientTelemetry = buildClientTelemetrySnapshot();
        const res = await authFetch('/api/ai/chat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: controller.signal,
          body: JSON.stringify({
            message: trimmed,
            history: historyPayload,
            clientTelemetry,
          }),
        });

        const data = await res.json().catch(() => ({}));

        if (res.status === 429 || data?.code === 'RATE_LIMITED' || data?.code === '429 RATE_LIMIT') {
          const notice = data?.error || data?.detail || 'Free tier rate limit reached — retry in a few seconds';
          setRateLimitNotice(notice);
          setLastFailedPrompt(trimmed);
          setMessages((prev) => [
            ...prev,
            {
              id: `e-${Date.now()}`,
              role: 'model',
              text: notice,
              timestamp: Date.now(),
              isError: true,
              isRateLimited: true,
            },
          ]);
          return;
        }

        if (!res.ok || !data?.success || typeof data?.reply !== 'string') {
          const errDetail = data?.detail || data?.error;
          const errText =
            data?.code && errDetail
              ? `[${data.code}] ${errDetail}`
              : errDetail || 'Unable to get a response from DeltaAI Co-Pilot right now. Please retry.';
          setLastFailedPrompt(trimmed);
          setMessages((prev) => [
            ...prev,
            {
              id: `e-${Date.now()}`,
              role: 'model',
              text: errText,
              timestamp: Date.now(),
              isError: true,
            },
          ]);
          return;
        }

        setMessages((prev) => [
          ...prev,
          {
            id: `m-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            role: 'model',
            text: data.reply,
            timestamp: data.timestamp || Date.now(),
          },
        ]);
      } catch (err: any) {
        if (err?.name === 'AbortError') return;
        setLastFailedPrompt(trimmed);
        setMessages((prev) => [
          ...prev,
          {
            id: `e-${Date.now()}`,
            role: 'model',
            text: 'Connection interrupted while reaching DeltaAI Co-Pilot. Please retry.',
            timestamp: Date.now(),
            isError: true,
          },
        ]);
      } finally {
        setIsLoading(false);
      }
    },
    [isLoading, messages, buildClientTelemetrySnapshot]
  );

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      sendMessage(inputValue);
    }
  };

  const handleClearChat = () => {
    abortControllerRef.current?.abort();
    setIsLoading(false);
    setMessages([]);
    setRateLimitNotice(null);
    setLastFailedPrompt(null);
  };

  const strategyGatesSummary = useMemo(() => {
    if (!unifiedGates) return null;
    const allGatesPassed = Boolean(unifiedGates.allGatesPassed ?? unifiedGates.allPassed);
    const failedGates = (Array.isArray(unifiedGates.gates) ? unifiedGates.gates : []).filter(
      (g) => !g.passed
    );
    return {
      passedCount: unifiedGates.passedCount,
      totalGates: unifiedGates.totalCount,
      allGatesPassed,
      overallStatus: unifiedGates.overallStatus,
      failedGates,
      tooltip: allGatesPassed
        ? `All ${unifiedGates.totalCount}/${unifiedGates.totalCount} strategy gates passed`
        : `Blocked (${unifiedGates.passedCount}/${unifiedGates.totalCount}): ${failedGates
            .map((g) => `Gate ${g.index} ${g.readout}`)
            .join(' · ')}`,
    };
  }, [unifiedGates]);

  const modeKillSwitchActive =
    tradingMode === 'LIVE'
      ? Boolean(controlState?.killSwitchActive_live ?? controlState?.killSwitchActive)
      : Boolean(controlState?.killSwitchActive_paper ?? controlState?.killSwitchActive);

  const accountSafetyBlocked =
    modeKillSwitchActive ||
    Boolean(controlState?.threeSlLocked) ||
    Boolean(isCircuitBreakerTripped) ||
    riskEvaluation?.approved === false;

  const strategyGatesBlocked = Boolean(
    strategyGatesSummary && !strategyGatesSummary.allGatesPassed
  );

  const hasGateVerdict = Boolean(strategyGatesSummary);
  const gatesBlocked = accountSafetyBlocked || strategyGatesBlocked;
  const gatesPillLabel = !hasGateVerdict
    ? accountSafetyBlocked
      ? 'BLOCKED'
      : 'EVALUATING'
    : strategyGatesBlocked && strategyGatesSummary
    ? `BLOCKED (${strategyGatesSummary.passedCount}/${strategyGatesSummary.totalGates})`
    : accountSafetyBlocked
    ? 'BLOCKED'
    : `CLEAR (${strategyGatesSummary!.passedCount}/${strategyGatesSummary!.totalGates})`;
  const gatesPillToneClass = !hasGateVerdict
    ? accountSafetyBlocked
      ? 'text-[#F87171]'
      : 'text-[#94A3B8]'
    : strategyGatesSummary?.overallStatus === 'BLOCKED' || accountSafetyBlocked
    ? 'text-[#F87171]'
    : strategyGatesBlocked
    ? 'text-[#F59E0B]'
    : 'text-[#10B981]';
  const gatesPillTitle = [
    strategyGatesSummary?.tooltip || 'Awaiting Gate Engine verdict',
    accountSafetyBlocked ? `Account-level safety check active (${tradingMode})` : null,
  ]
    .filter(Boolean)
    .join(' | ');

  const biasToneClass =
    directionalSide === 'LONG'
      ? 'text-[#10B981]'
      : directionalSide === 'SHORT'
      ? 'text-[#F87171]'
      : 'text-[#94A3B8]';

  return (
    <>
      {/* Slide-Over 360px Drawer (Triggered cleanly from top Header [AI Co-Pilot] button) */}
      <AnimatePresence>
        {isOpen && (
          <>
            {/* Subtle Backdrop (click to close on mobile/desktop) */}
            <motion.div
              key="copilot-backdrop"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: prefersReducedMotion ? 0 : 0.16 }}
              onClick={() => setIsOpen(false)}
              className="fixed inset-0 z-[105] bg-[#060B14]/75"
              aria-hidden="true"
            />

            {/* Drawer Container */}
            <motion.aside
              key="copilot-drawer"
              role="dialog"
              aria-label="DeltaAI Co-Pilot"
              initial={prefersReducedMotion ? { opacity: 0 } : { x: 380, opacity: 0.7 }}
              animate={prefersReducedMotion ? { opacity: 1 } : { x: 0, opacity: 1 }}
              exit={prefersReducedMotion ? { opacity: 0 } : { x: 380, opacity: 0.7 }}
              transition={{ type: 'spring', stiffness: 340, damping: 32 }}
              className={`fixed top-2 bottom-2 right-2 sm:top-3 sm:bottom-3 sm:right-3 z-[110] w-[calc(100vw-16px)] ${
                activeTab === 'CHAT' ? 'sm:w-[360px]' : 'sm:w-[540px]'
              } flex flex-col rounded-md bg-[#0E1626] border border-[#23324B] overflow-hidden transition-[width] duration-150`}
            >
              {/* Header */}
              <div className="flex items-center justify-between gap-2 px-3.5 py-2.5 border-b border-[#23324B] bg-[#0E1626] shrink-0">
                <div className="flex items-center gap-2.5 min-w-0">
                  <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-[#1B283E] border border-[#38BDF8]/45 text-[#38BDF8]">
                    <Bot className="w-4 h-4" />
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <h2 className="text-[13px] font-display font-bold tracking-tight text-[#E2E8F0] truncate">
                        DeltaAI Co-Pilot
                      </h2>
                      <span className="rounded px-1.5 py-0.5 text-[9px] font-mono font-semibold uppercase tracking-wider bg-[#141E30] text-[#38BDF8] border border-[#23324B] shrink-0">
                        Global
                      </span>
                    </div>
                    <p className="text-[10px] text-[#94A3B8] truncate">
                      Desk analyst &amp; global system monitor
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-1 shrink-0">
                  {activeTab === 'CHAT' && messages.length > 0 && (
                    <button
                      type="button"
                      onClick={handleClearChat}
                      title="Clear conversation"
                      aria-label="Clear conversation"
                      className="flex min-h-[44px] min-w-[44px] sm:min-h-0 sm:min-w-0 sm:h-7 sm:w-7 items-center justify-center rounded-md border border-transparent text-[#94A3B8] hover:border-[#23324B] hover:bg-[#141E30] hover:text-[#E2E8F0] transition cursor-pointer"
                    >
                      <Trash2 className="w-4 h-4 sm:w-3.5 sm:h-3.5" />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setIsOpen(false)}
                    title="Close Co-Pilot (Esc)"
                    aria-label="Close Co-Pilot"
                    className="flex min-h-[44px] min-w-[44px] sm:min-h-0 sm:min-w-0 sm:h-7 sm:w-7 items-center justify-center rounded-md border border-transparent text-[#94A3B8] hover:border-[#23324B] hover:bg-[#141E30] hover:text-[#E2E8F0] transition cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              </div>

              {/* Segmented Navigation: Chat | Overview | Health | Positions | Events | QA | Control */}
              <div className="flex items-center gap-1 px-2.5 py-1.5 border-b border-[#23324B] bg-[#0A101D] shrink-0 overflow-x-auto no-scrollbar">
                <button
                  type="button"
                  onClick={() => setActiveTab('CHAT')}
                  className={`flex-1 py-1.5 px-2.5 rounded-md text-[11px] font-medium transition cursor-pointer whitespace-nowrap shrink-0 ${
                    activeTab === 'CHAT'
                      ? 'bg-[#141E30] text-[#38BDF8] border border-[#23324B]'
                      : 'text-[#94A3B8] hover:text-[#E2E8F0] border border-transparent'
                  }`}
                >
                  Chat
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab('WORKSPACE')}
                  className={`flex-1 py-1.5 px-2.5 rounded-md text-[11px] font-medium transition cursor-pointer whitespace-nowrap shrink-0 ${
                    activeTab === 'WORKSPACE'
                      ? 'bg-[#141E30] text-[#38BDF8] border border-[#23324B]'
                      : 'text-[#94A3B8] hover:text-[#E2E8F0] border border-transparent'
                  }`}
                >
                  Overview
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab('HEALTH')}
                  className={`flex-1 py-1.5 px-2.5 rounded-md text-[11px] font-medium transition cursor-pointer whitespace-nowrap shrink-0 flex items-center justify-center gap-1 ${
                    activeTab === 'HEALTH'
                      ? 'bg-[#141E30] text-[#38BDF8] border border-[#23324B]'
                      : 'text-[#94A3B8] hover:text-[#E2E8F0] border border-transparent'
                  }`}
                >
                  <span>Health</span>
                  {healthSnapshot && healthSnapshot.issueCounts.openTotal > 0 && (
                    <span
                      className={`font-mono text-[10px] tabular-nums ${
                        healthSnapshot.issueCounts.critical + healthSnapshot.issueCounts.high > 0
                          ? 'text-[#F87171]'
                          : 'text-[#F59E0B]'
                      }`}
                    >
                      ({healthSnapshot.issueCounts.openTotal})
                    </span>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab('POSITIONS')}
                  className={`flex-1 py-1.5 px-2.5 rounded-md text-[11px] font-medium transition cursor-pointer whitespace-nowrap shrink-0 ${
                    activeTab === 'POSITIONS'
                      ? 'bg-[#141E30] text-[#38BDF8] border border-[#23324B]'
                      : 'text-[#94A3B8] hover:text-[#E2E8F0] border border-transparent'
                  }`}
                >
                  Positions ({openPositionsSummary.total})
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab('EVENTS')}
                  className={`flex-1 py-1.5 px-2.5 rounded-md text-[11px] font-medium transition cursor-pointer whitespace-nowrap shrink-0 flex items-center justify-center gap-1 ${
                    activeTab === 'EVENTS'
                      ? 'bg-[#141E30] text-[#38BDF8] border border-[#23324B]'
                      : 'text-[#94A3B8] hover:text-[#E2E8F0] border border-transparent'
                  }`}
                >
                  <span>Events</span>
                  {eventsIntelligence && eventsIntelligence.alerts.length > 0 && (
                    <span className="font-mono text-[10px] tabular-nums text-[#F59E0B]">
                      ({eventsIntelligence.alerts.length})
                    </span>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab('QA')}
                  className={`flex-1 py-1.5 px-2.5 rounded-md text-[11px] font-medium transition cursor-pointer whitespace-nowrap shrink-0 ${
                    activeTab === 'QA'
                      ? 'bg-[#141E30] text-[#38BDF8] border border-[#23324B]'
                      : 'text-[#94A3B8] hover:text-[#E2E8F0] border border-transparent'
                  }`}
                >
                  QA
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab('CONTROL')}
                  className={`flex-1 py-1.5 px-2.5 rounded-md text-[11px] font-medium transition cursor-pointer whitespace-nowrap shrink-0 ${
                    activeTab === 'CONTROL'
                      ? 'bg-[#141E30] text-[#38BDF8] border border-[#23324B]'
                      : 'text-[#94A3B8] hover:text-[#E2E8F0] border border-transparent'
                  }`}
                >
                  Control
                </button>
              </div>

              {/* Compact Live Telemetry Context Strip (Zero Polling — purely reads cockpit state) */}
              <div className="grid grid-cols-[0.78fr_0.92fr_0.72fr_1.48fr] gap-1.5 px-3 py-2 border-b border-[#23324B] bg-[#060B14] text-[10px] shrink-0">
                <div className="rounded-md bg-[#141E30] border border-[#23324B] px-2 py-1 min-w-0">
                  <div className="text-[9px] uppercase tracking-wider text-[#94A3B8] truncate">
                    {selectedSymbol.replace(/USDT$/i, '')}
                  </div>
                  <div className="font-mono font-semibold text-[#E2E8F0] truncate">
                    {formatCompactPrice(activeMarket?.markPrice)}
                  </div>
                </div>
                <div className="rounded-md bg-[#141E30] border border-[#23324B] px-2 py-1 min-w-0">
                  <div className="text-[9px] uppercase tracking-wider text-[#94A3B8] truncate">
                    Matrix
                  </div>
                  <div className={`font-mono font-semibold truncate ${biasToneClass}`}>
                    {convictionPct}% {tradeGrade}
                  </div>
                </div>
                <div className="rounded-md bg-[#141E30] border border-[#23324B] px-2 py-1 min-w-0">
                  <div className="text-[9px] uppercase tracking-wider text-[#94A3B8] truncate">
                    15m ADX
                  </div>
                  <div className="font-mono font-semibold text-[#E2E8F0] truncate">
                    {activeAdx15m !== null ? activeAdx15m : '—'}
                  </div>
                </div>
                <div className="rounded-md bg-[#141E30] border border-[#23324B] px-2 py-1 min-w-0" title={gatesPillTitle || undefined}>
                  <div className="text-[9px] uppercase tracking-wider text-[#94A3B8] truncate">
                    Gates
                  </div>
                  <div
                    className={`flex items-center gap-1 font-mono font-semibold truncate ${gatesPillToneClass}`}
                  >
                    {gatesBlocked ? (
                      <ShieldAlert className="w-3 h-3 shrink-0" />
                    ) : (
                      <ShieldCheck className="w-3 h-3 shrink-0" />
                    )}
                    <span className="truncate">{gatesPillLabel}</span>
                  </div>
                </div>
              </div>

              {activeTab === 'WORKSPACE' ? (
                <CopilotWorkspaceOverview
                  workspaceMode={workspaceMode}
                  onWorkspaceModeChange={handleWorkspaceModeChange}
                  health={healthSnapshot}
                  positionValidation={positionValidation}
                  marketScanner={marketScanner}
                  eventsData={eventsIntelligence}
                  qaReport={qaReport}
                  recommendations={recommendationsData}
                  isLoading={isWorkspaceSyncing}
                  error={workspaceError}
                  onRefreshAll={() => void fetchWorkspaceAll(workspaceMode)}
                  onNavigateTab={(t) => setActiveTab(t)}
                  onRunQuickAction={handleRunQuickAction}
                />
              ) : activeTab === 'HEALTH' ? (
                <CopilotGlobalHealthView
                  health={healthSnapshot}
                  isLoading={isHealthLoading}
                  error={healthError}
                  activeUiMode={tradingMode}
                  onRefresh={fetchGlobalHealth}
                  onUpdateIssueStatus={handleUpdateIssueStatus}
                />
              ) : activeTab === 'POSITIONS' ? (
                <CopilotPositionIntelligenceView
                  validation={positionValidation}
                  scanner={marketScanner}
                  isLoading={isPositionsLoading}
                  error={positionsError}
                  activeUiMode={tradingMode}
                  onRefresh={fetchPositionsAndScanner}
                />
              ) : activeTab === 'EVENTS' ? (
                <CopilotEventsIntelligenceView
                  eventsData={eventsIntelligence}
                  isLoading={isEventsLoading}
                  error={eventsError}
                  activeUiMode={tradingMode}
                  onRefresh={fetchEventsIntelligence}
                  onUpdatePreferences={handleUpdateEventPrefs}
                />
              ) : activeTab === 'QA' ? (
                <CopilotQaView
                  qa={qaReport}
                  isLoading={isQaLoading}
                  error={qaError}
                  activeUiMode={tradingMode}
                  onRefresh={fetchQaReport}
                />
              ) : activeTab === 'CONTROL' ? (
                <CopilotGovernanceView
                  recommendations={recommendationsData}
                  architecture={architectureData}
                  isLoading={isControlLoading}
                  error={controlError}
                  activeUiMode={tradingMode}
                  onRefresh={fetchControlData}
                  onProposeAction={handleProposeAction}
                  onExecuteAction={handleExecuteAction}
                  onRejectAction={handleRejectAction}
                  onSaveSchedulerConfig={handleSaveSchedulerConfig}
                />
              ) : (
                <>
              {/* Scrollable Message Thread */}
              <div className="flex-1 overflow-y-auto px-3.5 py-3 space-y-3 scrollbar-thin">
                {messages.length === 0 ? (
                  <div className="flex flex-col justify-between h-full gap-4 py-1">
                    <div className="rounded-md bg-[#141E30] border border-[#23324B] p-3.5 space-y-2">
                      <div className="flex items-center gap-2 text-[#38BDF8] text-xs font-semibold">
                        <Activity className="w-3.5 h-3.5 shrink-0" />
                        <span>Live Cockpit Context Ready</span>
                      </div>
                      <p className="text-[11.5px] leading-relaxed text-[#E2E8F0]">
                        Ask anything about your active{' '}
                        <span className="font-mono text-[#38BDF8]">{selectedSymbol}</span> setup,
                        Risk Gates, 5M/4H CPR, or{' '}
                        <span className="font-mono text-[#38BDF8]">
                          {openPositionsSummary.total}
                        </span>{' '}
                        open position{openPositionsSummary.total === 1 ? '' : 's'}. Queries run
                        strictly on-demand with sanitized telemetry.
                      </p>
                    </div>

                    {/* 3 One-Tap Context Chips */}
                    <div className="space-y-2">
                      <div className="text-[10px] font-semibold uppercase tracking-wider text-[#94A3B8] px-0.5">
                        One-Tap Desk Prompts
                      </div>
                      <div className="flex flex-col gap-1.5">
                        {CONTEXT_CHIPS.map((chip) => (
                          <button
                            key={chip}
                            type="button"
                            disabled={isLoading}
                            onClick={() => sendMessage(chip)}
                            className="flex items-center justify-between gap-2 w-full text-left rounded-md border border-[#23324B] bg-[#141E30] hover:bg-[#1B283E] px-3 py-2.5 text-[12px] font-medium text-[#E2E8F0] hover:text-[#38BDF8] transition cursor-pointer disabled:opacity-50"
                          >
                            <span>{chip}</span>
                            <ChevronRight className="w-3.5 h-3.5 text-[#94A3B8] shrink-0" />
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                ) : (
                  <>
                    {messages.map((msg) => {
                      const isUser = msg.role === 'user';
                      return (
                        <div
                          key={msg.id}
                          className={`flex flex-col ${isUser ? 'items-end' : 'items-start'}`}
                        >
                          <div
                            className={`max-w-[92%] rounded-md px-3 py-2.5 ${
                              isUser
                                ? 'bg-[#1B283E] border border-[#38BDF8]/45 text-[#E2E8F0]'
                                : msg.isRateLimited
                                ? 'bg-[#0E1626] border border-[#23324B] text-[#F59E0B]'
                                : msg.isError
                                ? 'bg-[#0E1626] border border-[#23324B] text-[#F87171]'
                                : 'bg-[#141E30] border border-[#23324B] text-[#E2E8F0]'
                            }`}
                          >
                            {isUser ? (
                              <p className="text-[12px] leading-relaxed whitespace-pre-wrap break-words">
                                {msg.text}
                              </p>
                            ) : msg.isError ? (
                              <div className="flex items-start gap-2 text-[12px] leading-relaxed">
                                <AlertTriangle
                                  className={`w-3.5 h-3.5 mt-0.5 shrink-0 ${
                                    msg.isRateLimited ? 'text-[#F59E0B]' : 'text-[#F87171]'
                                  }`}
                                />
                                <span>{msg.text}</span>
                              </div>
                            ) : (
                              <CopilotMessageContent text={msg.text} />
                            )}
                          </div>
                          <span className="mt-1 px-1 text-[9px] font-mono text-[#94A3B8]">
                            {new Date(msg.timestamp).toLocaleTimeString([], {
                              hour: '2-digit',
                              minute: '2-digit',
                            })}
                          </span>
                        </div>
                      );
                    })}

                    {isLoading && (
                      <div className="flex items-start">
                        <div className="flex items-center gap-2 rounded-md bg-[#141E30] border border-[#23324B] px-3 py-2.5 text-[11.5px] text-[#38BDF8]">
                          <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                          <span>Analyzing live telemetry…</span>
                        </div>
                      </div>
                    )}
                    <div ref={messagesEndRef} />
                  </>
                )}
              </div>

              {/* Rate-Limit / Retry Notice Bar */}
              {(rateLimitNotice || lastFailedPrompt) && !isLoading && (
                <div className="mx-3 mb-2 flex items-center justify-between gap-2 rounded-md border border-[#23324B] bg-[#1B283E] px-2.5 py-2 text-[11px] text-[#F59E0B] shrink-0">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <AlertTriangle className="w-3.5 h-3.5 text-[#F59E0B] shrink-0" />
                    <span className="truncate">
                      {rateLimitNotice || 'Last message failed to send.'}
                    </span>
                  </div>
                  {lastFailedPrompt && (
                    <button
                      type="button"
                      onClick={() => sendMessage(lastFailedPrompt)}
                      className="flex items-center gap-1 rounded bg-[#141E30] hover:bg-[#1B283E] border border-[#23324B] px-2 py-1 text-[10px] font-semibold text-[#F59E0B] shrink-0 cursor-pointer transition"
                    >
                      <RefreshCw className="w-3 h-3" />
                      Retry
                    </button>
                  )}
                </div>
              )}

              {/* Compact Quick Chips Row when conversation is already active */}
              {messages.length > 0 && (
                <div className="flex items-center gap-1.5 px-3 pb-1.5 overflow-x-auto no-scrollbar shrink-0">
                  {CONTEXT_CHIPS.map((chip) => (
                    <button
                      key={`mini-${chip}`}
                      type="button"
                      disabled={isLoading}
                      onClick={() => sendMessage(chip)}
                      className="shrink-0 rounded-md border border-[#23324B] bg-[#141E30] hover:border-[#38BDF8]/50 hover:text-[#38BDF8] px-2 py-1 text-[10px] font-medium text-[#E2E8F0] transition cursor-pointer disabled:opacity-50 whitespace-nowrap"
                    >
                      {chip}
                    </button>
                  ))}
                </div>
              )}

              {/* Input Composer */}
              <div className="p-3 pt-2 pb-[max(0.75rem,env(safe-area-inset-bottom))] border-t border-[#23324B] bg-[#0E1626] shrink-0">
                <div className="flex items-end gap-2 rounded-md border border-[#23324B] bg-[#060B14] focus-within:border-[#38BDF8] px-2.5 py-2 transition">
                  <textarea
                    ref={inputRef}
                    rows={1}
                    value={inputValue}
                    onChange={(e) => setInputValue(e.target.value)}
                    onKeyDown={handleKeyDown}
                    disabled={isLoading}
                    maxLength={2000}
                    placeholder="Ask about gates, risk, or perps vs Iron Condor…"
                    className="flex-1 max-h-24 resize-none bg-transparent text-[13px] sm:text-[12px] text-[#E2E8F0] placeholder-[#94A3B8]/60 focus:outline-none leading-snug py-1"
                  />
                  <button
                    type="button"
                    disabled={isLoading || !inputValue.trim()}
                    onClick={() => sendMessage(inputValue)}
                    aria-label="Send message"
                    className="flex min-h-[44px] min-w-[44px] sm:min-h-0 sm:min-w-0 sm:h-7 sm:w-7 shrink-0 items-center justify-center rounded-md bg-[#38BDF8] hover:bg-[#7DD3FC] disabled:bg-[#141E30] disabled:text-[#94A3B8]/40 text-[#082F49] font-semibold transition cursor-pointer disabled:cursor-not-allowed"
                  >
                    {isLoading ? (
                      <Loader2 className="w-4 h-4 sm:w-3.5 sm:h-3.5 animate-spin" />
                    ) : (
                      <Send className="w-4 h-4 sm:w-3.5 sm:h-3.5" />
                    )}
                  </button>
                </div>
                <div className="mt-1.5 flex items-center justify-between text-[9.5px] text-[#94A3B8] px-0.5">
                  <span>Enter to send · Shift+Enter newline</span>
                  <span className="font-mono text-[#94A3B8]">{tradingMode} MODE</span>
                </div>
              </div>
                </>
              )}
            </motion.aside>
          </>
        )}
      </AnimatePresence>
    </>
  );
};

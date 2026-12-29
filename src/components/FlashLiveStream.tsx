import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import {
  MarketTicker,
  Position,
  PortfolioData,
  TradingMode,
  NewsSentimentRadarData,
  AiTradeCardData,
  PositionAdjustment,
} from '../types';
import { decodeHtmlEntities } from '../utils/formatters';
import { PortalPopover } from './PortalPopover';
import {
  Volume2,
  VolumeX,
  X,
  ExternalLink,
  Newspaper,
  BarChart3,
  AlertTriangle,
  CalendarClock,
  Flame,
  Globe,
  Landmark,
  TrendingUp,
  Unlock,
} from 'lucide-react';

export interface SynthesizedBulletin {
  id: string;
  category:
    | 'CAMARILLA'
    | 'CPR'
    | 'VWAP_EMA'
    | 'VPVR'
    | 'SENTIMENT'
    | 'HEADLINE'
    | 'MICROSTRUCTURE'
    | 'POSITION_AUDIT'
    | 'DISPLACEMENT';
  tag: string;
  badgeBg: string;
  badgeColor: string;
  headline: string;
  timestamp: number;
  isPriority?: boolean;
  targetPrice?: number;
  stopLoss?: number;
  tp1?: number;
  tp2?: number;
  symbol?: string;
  side?: 'LONG' | 'SHORT';
  levelType?:
    | 'H4'
    | 'H5'
    | 'L4'
    | 'CPR'
    | 'POC'
    | 'VWAP'
    | 'ENTRY'
    | 'SL'
    | 'TP1'
    | 'TP2'
    | 'BE_STOP';
  scalePct?: number;
  adjustmentRef?: PositionAdjustment;
  newsLink?: string;
  newsSource?: string;
  newsImpact?: 'HIGH' | 'MEDIUM' | 'LOW';
  isDeltaFeed?: boolean;
}

export interface FlashLiveStreamProps {
  markets: Record<string, MarketTicker>;
  positions: Position[];
  portfolio: PortfolioData;
  tradingMode?: TradingMode;
  selectedSymbol: string;
  currencyPrefix?: string;
  exchangeRate?: number;
  newsRadarData?: NewsSentimentRadarData | null;
  wsLatency?: number;
  lastTickTimestamp?: number;
  onSelectBulletin?: (tradeSetup: AiTradeCardData, levelType?: string) => void;
  onOpenNewsRadar?: () => void;
  soundAlertsEnabled?: boolean;
  onToggleSound?: () => void;
  sniperEngine?: any;
}

type MarketCatalystCategory = 'MACRO' | 'UNLOCK' | 'PROTOCOL' | 'CONFERENCE';

interface ApiCatalystEvent {
  id: string;
  title: string;
  category: MarketCatalystCategory;
  impact: 'HIGH' | 'MEDIUM' | 'LOW';
  timestampMs: number;
  pairs?: string[];
  summary?: string;
  source?: string;
  unlockPctSupply?: number;
  unlockUsdValue?: number;
}

interface PulseFeedItem {
  id: string;
  kind: 'NEWS' | 'CATALYST';
  iconKind: 'IMMINENT' | 'MACRO' | 'UNLOCK' | 'ETF' | 'PROTOCOL' | 'BREAKING_HIGH' | 'NEWS';
  tag: string;
  badgeBg: string;
  badgeColor: string;
  headline: string;
  fullText: string;
  summary?: string;
  source?: string;
  link?: string;
  impact?: 'HIGH' | 'MEDIUM' | 'LOW';
  sentiment?: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  timestamp: number;
  etaLabel?: string;
  pairs?: string[];
  isImminent?: boolean;
}

type DrawerFilter = 'ALL' | 'NEWS' | 'CATALYSTS';

const MARQUEE_DESKTOP_PX_PER_SEC = 60;
const MARQUEE_MOBILE_PX_PER_SEC = 48;
const MARQUEE_MIN_DURATION_SEC = 22;
const MARQUEE_WIDTH_DEADBAND_PX = 32;
const MAX_MARQUEE_HEADLINES = 5;
const MAX_MARQUEE_CATALYSTS = 3;

function formatCatalystEta(timestampMs: number, nowMs: number): string {
  const diffMs = timestampMs - nowMs;
  if (diffMs <= 0) return 'LIVE NOW';
  const totalMins = Math.max(1, Math.round(diffMs / 60000));
  if (totalMins < 60) return `in ${totalMins}m`;
  const totalHours = Math.floor(totalMins / 60);
  const remMins = totalMins % 60;
  if (totalHours < 24) {
    return remMins > 0 && totalHours < 6 ? `in ${totalHours}h ${remMins}m` : `in ${totalHours}h`;
  }
  const days = Math.floor(totalHours / 24);
  const remHours = totalHours % 24;
  return remHours > 0 && days < 3 ? `in ${days}d ${remHours}h` : `in ${days}d`;
}

function formatRelativePublished(timestampMs: number, nowMs: number): string {
  if (!timestampMs || !Number.isFinite(timestampMs) || timestampMs <= 0) return 'LIVE';
  const diffSec = Math.max(0, Math.floor((nowMs - timestampMs) / 1000));
  if (diffSec < 60) return 'Just now';
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  return `${days}d ago`;
}

function normalizeSourceBadge(rawSource?: string): string {
  const cleaned = decodeHtmlEntities(rawSource || '')
    .replace(/\s*\(.*?\)\s*/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return 'MARKET WIRE';
  if (/cointelegraph/i.test(cleaned)) return 'COINTELEGRAPH';
  if (/coindesk/i.test(cleaned)) return 'COINDESK';
  if (/decrypt/i.test(cleaned)) return 'DECRYPT';
  if (/blockworks/i.test(cleaned)) return 'BLOCKWORKS';
  if (/the block/i.test(cleaned)) return 'THE BLOCK';
  if (/reuters/i.test(cleaned)) return 'REUTERS';
  if (/bloomberg/i.test(cleaned)) return 'BLOOMBERG';
  if (/fed|fomc|bls|cpi/i.test(cleaned)) return 'MACRO WIRE';
  return cleaned.toUpperCase().slice(0, 16);
}

function cleanHeadlineText(raw?: string): string {
  return decodeHtmlEntities(raw || '')
    .replace(/^[\u{1F300}-\u{1FAFF}\u2600-\u27BF]+\s*/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function safeExternalUrl(rawUrl?: string): string | undefined {
  if (!rawUrl || typeof rawUrl !== 'string') return undefined;
  const trimmed = rawUrl.trim();
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return undefined;
}

function normalizePulseTitle(raw?: string): string {
  return cleanHeadlineText(raw)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizePulseUrl(rawUrl?: string): string {
  const safe = safeExternalUrl(rawUrl);
  if (!safe) return '';
  try {
    const parsed = new URL(safe);
    const cleanPath = parsed.pathname.replace(/\/+$/, '').toLowerCase();
    return `${parsed.hostname.toLowerCase().replace(/^www\./, '')}${cleanPath}`;
  } catch {
    return safe.split(/[?#]/)[0].replace(/\/+$/, '').toLowerCase();
  }
}

function renderPulseIcon(iconKind: PulseFeedItem['iconKind'], className = 'w-3 h-3 shrink-0') {
  switch (iconKind) {
    case 'IMMINENT':
      return <AlertTriangle className={`${className} text-[#F87171]`} />;
    case 'MACRO':
      return <Landmark className={`${className} text-[#F59E0B]`} />;
    case 'UNLOCK':
      return <Unlock className={`${className} text-[#F87171]`} />;
    case 'ETF':
      return <TrendingUp className={`${className} text-[#10B981]`} />;
    case 'PROTOCOL':
      return <Globe className={`${className} text-[#38BDF8]`} />;
    case 'BREAKING_HIGH':
      return <Flame className={`${className} text-[#F59E0B]`} />;
    default:
      return <Newspaper className={`${className} text-[#38BDF8]`} />;
  }
}

function getMarqueeTagColor(item: PulseFeedItem): string {
  if (item.isImminent) return 'text-[#F87171]';
  if (item.iconKind === 'ETF' || item.sentiment === 'BULLISH') return 'text-[#10B981]';
  if (item.iconKind === 'UNLOCK' || item.sentiment === 'BEARISH') return 'text-[#F87171]';
  if (item.impact === 'HIGH' || item.iconKind === 'MACRO' || item.iconKind === 'BREAKING_HIGH') {
    return 'text-[#F59E0B]';
  }
  return 'text-[#38BDF8]';
}

function getDrawerAccentBorder(item: PulseFeedItem): string {
  if (item.isImminent) return 'border-l-2 border-l-[#F87171]';
  if (item.iconKind === 'ETF' || item.sentiment === 'BULLISH') return 'border-l-2 border-l-[#10B981]/80';
  if (item.iconKind === 'UNLOCK' || item.sentiment === 'BEARISH') return 'border-l-2 border-l-[#F87171]/80';
  if (item.impact === 'HIGH' || item.iconKind === 'MACRO') return 'border-l-2 border-l-[#F59E0B]/80';
  return 'border-l-2 border-l-[#38BDF8]/50';
}

function buildCatalystItem(cat: ApiCatalystEvent, nowMs: number): PulseFeedItem {
  const diffMs = cat.timestampMs - nowMs;
  const isImminent = diffMs <= 2 * 60 * 60 * 1000 && diffMs >= -15 * 60 * 1000;
  const etaLabel = formatCatalystEta(cat.timestampMs, nowMs);
  const titleClean = cleanHeadlineText(cat.title);
  const isEtf = /\bETF\b|inflow|outflow/i.test(titleClean);

  let iconKind: PulseFeedItem['iconKind'] = 'MACRO';
  let tag = 'MACRO';
  let badgeBg = 'bg-[#0E1626] border-[#23324B]';
  let badgeColor = 'text-[#F59E0B] font-bold';

  if (isImminent) {
    iconKind = 'IMMINENT';
    tag = 'CATALYST <2H';
    badgeBg = 'bg-[#0E1626] border-[#23324B]';
    badgeColor = 'text-[#F87171] font-extrabold';
  } else if (isEtf) {
    iconKind = 'ETF';
    tag = 'ETF FLOWS';
    badgeBg = 'bg-[#0E1626] border-[#23324B]';
    badgeColor = 'text-[#10B981] font-bold';
  } else if (cat.category === 'UNLOCK') {
    iconKind = 'UNLOCK';
    tag = 'TOKEN UNLOCK';
    badgeBg = 'bg-[#0E1626] border-[#23324B]';
    badgeColor = 'text-[#F87171] font-bold';
  } else if (cat.category === 'PROTOCOL') {
    iconKind = 'PROTOCOL';
    tag = 'PROTOCOL';
    badgeBg = 'bg-[#1B283E] border-[#38BDF8]/40';
    badgeColor = 'text-[#38BDF8] font-bold';
  } else if (cat.category === 'CONFERENCE') {
    iconKind = 'MACRO';
    tag = 'CATALYST';
    badgeBg = 'bg-[#1B283E] border-[#38BDF8]/40';
    badgeColor = 'text-[#38BDF8] font-bold';
  } else {
    iconKind = 'MACRO';
    tag = /FOMC|CPI|NFP|FED|PCE/i.test(titleClean) ? 'MACRO · HIGH' : 'MACRO EVENT';
    badgeBg = 'bg-[#0E1626] border-[#23324B]';
    badgeColor = 'text-[#F59E0B] font-bold';
  }

  const pairNote = cat.pairs && cat.pairs.length > 0 ? ` (${cat.pairs.slice(0, 2).join(', ')})` : '';
  const trimmedTitle = titleClean.length > 74 ? `${titleClean.slice(0, 71).trimEnd()}…` : titleClean;

  return {
    id: `catalyst-${cat.id}`,
    kind: 'CATALYST',
    iconKind,
    tag,
    badgeBg,
    badgeColor,
    headline: `${trimmedTitle} · ${etaLabel}${pairNote}`,
    fullText: titleClean,
    summary: cat.summary ? cleanHeadlineText(cat.summary) : undefined,
    source: cat.source ? decodeHtmlEntities(cat.source) : 'Market Calendar',
    impact: cat.impact,
    timestamp: cat.timestampMs,
    etaLabel,
    pairs: cat.pairs,
    isImminent,
  };
}

export const FlashLiveStream: React.FC<FlashLiveStreamProps> = React.memo(
  ({ newsRadarData, onOpenNewsRadar, soundAlertsEnabled = false, onToggleSound }) => {
    const [isDrawerOpen, setIsDrawerOpen] = useState<boolean>(false);
    const [drawerFilter, setDrawerFilter] = useState<DrawerFilter>('ALL');
    const [nowClockMs, setNowClockMs] = useState<number>(() => Date.now());
    const [imminentCatalysts, setImminentCatalysts] = useState<ApiCatalystEvent[]>([]);
    const [upcomingCatalysts, setUpcomingCatalysts] = useState<ApiCatalystEvent[]>([]);

    const marqueeTriggerRef = useRef<HTMLDivElement | null>(null);
    const marqueeTrackRef = useRef<HTMLDivElement | null>(null);
    const marqueePrimaryLoopRef = useRef<HTMLDivElement | null>(null);
    const lastMeasuredWidthRef = useRef<number>(0);
    const lastAppliedDurationRef = useRef<number>(0);

    // Lightweight 60s clock to keep catalyst countdown ETAs fresh without price-tick churn
    useEffect(() => {
      const timer = setInterval(() => setNowClockMs(Date.now()), 60_000);
      return () => clearInterval(timer);
    }, []);

    // Poll upcoming market catalysts (FOMC, CPI, ETF flows, major token unlocks)
    useEffect(() => {
      let mounted = true;
      const pollCatalysts = async () => {
        try {
          const res = await fetch('/api/market/events', { cache: 'no-store' });
          if (!res.ok) return;
          const data = await res.json();
          if (!mounted || !data?.success) return;
          if (Array.isArray(data.highImpactWithin2h)) {
            setImminentCatalysts(data.highImpactWithin2h);
          }
          if (Array.isArray(data.events)) {
            setUpcomingCatalysts(data.events);
          }
        } catch {
          // Non-fatal background catalyst poll
        }
      };
      void pollCatalysts();
      const timer = setInterval(() => void pollCatalysts(), 3 * 60 * 1000);
      return () => {
        mounted = false;
        clearInterval(timer);
      };
    }, []);

    // Full normalized breaking market news list (for both marquee Top 5 & full drawer)
    const allNewsItems = useMemo<PulseFeedItem[]>(() => {
      const rawHeadlines = Array.isArray(newsRadarData?.headlines) ? newsRadarData.headlines : [];
      const fallbackTs = newsRadarData?.lastUpdated || nowClockMs;
      const seenTitles = new Set<string>();
      const seenUrls = new Set<string>();
      const out: PulseFeedItem[] = [];

      for (let idx = 0; idx < rawHeadlines.length; idx++) {
        const item = rawHeadlines[idx];
        const fullText = cleanHeadlineText(item?.title);
        if (!fullText) continue;
        const normKey = normalizePulseTitle(fullText).slice(0, 80);
        const safeLink = safeExternalUrl(item.link);
        const urlKey = normalizePulseUrl(safeLink);
        if (!normKey || seenTitles.has(normKey) || (urlKey && seenUrls.has(urlKey))) continue;
        seenTitles.add(normKey);
        if (urlKey) seenUrls.add(urlKey);

        const sourceBadge = normalizeSourceBadge(item.source);
        const isHigh = item.impact === 'HIGH';
        const isBull = item.sentiment === 'BULLISH';
        const isBear = item.sentiment === 'BEARISH';
        const isEtf = /\bETF\b|blackrock|fidelity|inflow|outflow/i.test(fullText);

        const badgeBg = isHigh
          ? 'bg-[#0E1626] border-[#23324B]'
          : isBull
          ? 'bg-[#0E1626] border-[#23324B]'
          : isBear
          ? 'bg-[#0E1626] border-[#23324B]'
          : 'bg-[#1B283E] border-[#23324B]';
        const badgeColor = isHigh
          ? 'text-[#F59E0B] font-bold'
          : isBull
          ? 'text-[#10B981] font-bold'
          : isBear
          ? 'text-[#F87171] font-bold'
          : 'text-[#38BDF8] font-bold';

        const conciseHeadline =
          fullText.length > 94 ? `${fullText.slice(0, 91).trimEnd()}…` : fullText;

        out.push({
          id: `news-${item.id || idx}-${normKey.slice(0, 16)}`,
          kind: 'NEWS',
          iconKind: isEtf ? 'ETF' : isHigh ? 'BREAKING_HIGH' : 'NEWS',
          tag: sourceBadge,
          badgeBg,
          badgeColor,
          headline: conciseHeadline,
          fullText,
          source: decodeHtmlEntities(item.source || 'Market Wire'),
          link: safeExternalUrl(item.link),
          impact: item.impact,
          sentiment: item.sentiment,
          timestamp: item.timestamp || fallbackTs,
        });
      }

      return out;
    }, [newsRadarData?.headlines, newsRadarData?.lastUpdated, nowClockMs]);

    // Full normalized upcoming catalyst list (imminent <2h first, then chronological upcoming)
    const allCatalystItems = useMemo<PulseFeedItem[]>(() => {
      const seenIds = new Set<string>();
      const combined: ApiCatalystEvent[] = [];

      const pushIfValid = (ev: ApiCatalystEvent) => {
        if (!ev?.id || seenIds.has(ev.id)) return;
        if (ev.timestampMs < nowClockMs - 15 * 60 * 1000) return;
        seenIds.add(ev.id);
        combined.push(ev);
      };

      for (const c of imminentCatalysts) pushIfValid(c);
      const sortedUpcoming = [...upcomingCatalysts].sort((a, b) => a.timestampMs - b.timestampMs);
      for (const c of sortedUpcoming) pushIfValid(c);

      const items = combined.map((cat) => buildCatalystItem(cat, nowClockMs));

      // Include live AI macro catalyst synopsis if present and distinct
      const macroSynopsis = cleanHeadlineText(newsRadarData?.macroCatalyst);
      if (macroSynopsis.length > 8) {
        const isEtfMacro = /\bETF\b|inflow|outflow/i.test(macroSynopsis);
        items.push({
          id: 'catalyst-macro-wire',
          kind: 'CATALYST',
          iconKind: isEtfMacro ? 'ETF' : 'MACRO',
          tag: isEtfMacro ? 'ETF FLOWS' : 'MACRO WIRE',
          badgeBg: isEtfMacro
            ? 'bg-[#0E1626] border-[#23324B]'
            : 'bg-[#1B283E] border-[#38BDF8]/40',
          badgeColor: isEtfMacro ? 'text-[#10B981] font-bold' : 'text-[#38BDF8] font-bold',
          headline: macroSynopsis.length > 86 ? `${macroSynopsis.slice(0, 83).trimEnd()}…` : macroSynopsis,
          fullText: macroSynopsis,
          source: 'Macro Desk Wire',
          impact: 'HIGH',
          timestamp: newsRadarData?.lastUpdated || nowClockMs,
        });
      }

      return items;
    }, [imminentCatalysts, upcomingCatalysts, newsRadarData?.macroCatalyst, newsRadarData?.lastUpdated, nowClockMs]);

    // LIVE PULSE marquee stream: ONLY upcoming high-impact catalysts + up to 5 latest breaking news headlines
    const marqueeItems = useMemo<PulseFeedItem[]>(() => {
      const imminentItems = allCatalystItems.filter((c) => c.isImminent).slice(0, 2);
      const highUpcomingCatalysts = allCatalystItems
        .filter((c) => !c.isImminent && c.impact === 'HIGH')
        .slice(0, Math.max(1, MAX_MARQUEE_CATALYSTS - imminentItems.length));

      const selectedCatalysts = [...imminentItems, ...highUpcomingCatalysts].slice(0, MAX_MARQUEE_CATALYSTS);
      const latestHeadlines = allNewsItems.slice(0, MAX_MARQUEE_HEADLINES);

      // Interleave catalysts and breaking headlines while deduplicating by title/URL
      const rawMerged: PulseFeedItem[] = [];
      if (selectedCatalysts[0]) rawMerged.push(selectedCatalysts[0]);
      if (latestHeadlines[0]) rawMerged.push(latestHeadlines[0]);
      if (latestHeadlines[1]) rawMerged.push(latestHeadlines[1]);
      if (selectedCatalysts[1]) rawMerged.push(selectedCatalysts[1]);
      if (latestHeadlines[2]) rawMerged.push(latestHeadlines[2]);
      if (latestHeadlines[3]) rawMerged.push(latestHeadlines[3]);
      if (selectedCatalysts[2]) rawMerged.push(selectedCatalysts[2]);
      if (latestHeadlines[4]) rawMerged.push(latestHeadlines[4]);

      const merged: PulseFeedItem[] = [];
      const seenMarqueeTitles = new Set<string>();
      const seenMarqueeUrls = new Set<string>();
      for (const entry of rawMerged) {
        const titleKey = normalizePulseTitle(entry.fullText || entry.headline).slice(0, 80);
        const urlKey = normalizePulseUrl(entry.link);
        if (!titleKey || seenMarqueeTitles.has(titleKey) || (urlKey && seenMarqueeUrls.has(urlKey))) {
          continue;
        }
        const prev = merged[merged.length - 1];
        if (prev && normalizePulseTitle(prev.fullText || prev.headline).slice(0, 80) === titleKey) {
          continue;
        }
        seenMarqueeTitles.add(titleKey);
        if (urlKey) seenMarqueeUrls.add(urlKey);
        merged.push(entry);
      }

      if (merged.length === 0) {
        merged.push({
          id: 'market-wire-sync',
          kind: 'NEWS',
          iconKind: 'NEWS',
          tag: 'MARKET WIRE',
          badgeBg: 'bg-[#1B283E] border-[#23324B]',
          badgeColor: 'text-[#38BDF8] font-bold',
          headline: 'Syncing live crypto breaking news & upcoming macro catalyst events…',
          fullText: 'Syncing live crypto breaking news & upcoming macro catalyst events…',
          source: 'Market Wire',
          timestamp: nowClockMs,
        });
      }

      return merged;
    }, [allCatalystItems, allNewsItems, nowClockMs]);

    const drawerItems = useMemo<PulseFeedItem[]>(() => {
      if (drawerFilter === 'NEWS') return allNewsItems;
      if (drawerFilter === 'CATALYSTS') return allCatalystItems;
      return [...allCatalystItems.filter((c) => c.isImminent), ...allNewsItems, ...allCatalystItems.filter((c) => !c.isImminent)];
    }, [drawerFilter, allNewsItems, allCatalystItems]);

    const activeImminentCatalyst = useMemo(
      () =>
        imminentCatalysts.find((cat) => {
          const diffMs = cat.timestampMs - nowClockMs;
          return diffMs <= 2 * 60 * 60 * 1000 && diffMs >= -15 * 60 * 1000;
        }) || null,
      [imminentCatalysts, nowClockMs]
    );

    const openNewsAndCatalystsDrawer = useCallback((initialFilter: DrawerFilter = 'ALL') => {
      setDrawerFilter(initialFilter);
      setIsDrawerOpen(true);
    }, []);

    // Dynamically lock marquee speed to pixels-per-second (~85px/s desktop, ~65px/s mobile)
    // directly on the track DOM node CSS custom property for silky 60fps GPU-accelerated scrolling
    const syncMarqueeSpeed = useCallback(() => {
      const primaryLoopEl = marqueePrimaryLoopRef.current;
      const trackEl = marqueeTrackRef.current;
      if (!primaryLoopEl || !trackEl) return;

      const measuredWidth = Math.round(
        primaryLoopEl.getBoundingClientRect().width || primaryLoopEl.scrollWidth
      );
      if (measuredWidth <= 0) return;

      const isMobile = typeof window !== 'undefined' && window.innerWidth < 768;
      const pxPerSec = isMobile ? MARQUEE_MOBILE_PX_PER_SEC : MARQUEE_DESKTOP_PX_PER_SEC;
      const nextDuration = Math.max(MARQUEE_MIN_DURATION_SEC, Math.round(measuredWidth / pxPerSec));

      const widthChangedSignificantly =
        Math.abs(measuredWidth - lastMeasuredWidthRef.current) >= MARQUEE_WIDTH_DEADBAND_PX;
      if (
        lastAppliedDurationRef.current === 0 ||
        (widthChangedSignificantly && nextDuration !== lastAppliedDurationRef.current) ||
        Math.abs(nextDuration - lastAppliedDurationRef.current) >= 2
      ) {
        lastMeasuredWidthRef.current = measuredWidth;
        lastAppliedDurationRef.current = nextDuration;
        trackEl.style.setProperty('--marquee-duration', `${nextDuration}s`);
      }
    }, []);

    useEffect(() => {
      syncMarqueeSpeed();
      const primaryLoopEl = marqueePrimaryLoopRef.current;
      if (!primaryLoopEl) return;

      let ro: ResizeObserver | null = null;
      if (typeof ResizeObserver !== 'undefined') {
        ro = new ResizeObserver(() => {
          syncMarqueeSpeed();
        });
        ro.observe(primaryLoopEl);
      }

      const handleResize = () => syncMarqueeSpeed();
      window.addEventListener('resize', handleResize);
      return () => {
        ro?.disconnect();
        window.removeEventListener('resize', handleResize);
      };
    }, [syncMarqueeSpeed, marqueeItems]);

    return (
      <div className="relative w-full">
        <div className="w-full h-8 pl-2.5 sm:pl-3 pr-0 flex items-center gap-2 text-xs select-none bg-transparent min-w-0">
          {/* Left: Live Pulse Anchor + Imminent <2H Catalyst Alert */}
          <div className="flex items-center gap-2 shrink-0 pr-2.5 border-r border-[#1E2C42]">
            <button
              type="button"
              onClick={() => openNewsAndCatalystsDrawer('ALL')}
              className="inline-flex items-center gap-1.5 font-mono font-bold text-[#E2E8F0] hover:text-[#38BDF8] text-[10px] sm:text-[10.5px] tracking-[0.08em] uppercase whitespace-nowrap cursor-pointer transition-colors leading-none"
              title="Open Live Market News & Catalysts"
            >
              <span
                className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                  activeImminentCatalyst
                    ? 'bg-[#F87171] animate-pulse'
                    : 'bg-[#10B981]'
                }`}
              />
              <span className="hidden min-[420px]:inline">Live</span>
              <span>Pulse</span>
            </button>

            {activeImminentCatalyst && (
              <button
                type="button"
                onClick={() => openNewsAndCatalystsDrawer('CATALYSTS')}
                title={`HIGH IMPACT catalyst within 2 hours: ${activeImminentCatalyst.title}`}
                className="inline-flex items-center gap-1 h-5 px-1.5 rounded border text-[9px] font-mono font-bold tracking-wide leading-none bg-[#F87171]/12 hover:bg-[#F87171]/20 border-[#F87171]/40 text-[#F87171] whitespace-nowrap shrink-0 cursor-pointer transition-colors"
              >
                <AlertTriangle className="w-2.5 h-2.5 shrink-0" />
                <span>&lt;2H</span>
              </button>
            )}
          </div>

          {/* Center: Bilateral-Faded Semantic Marquee */}
          <div className="flex items-center flex-1 min-w-0">
            <div
              ref={marqueeTriggerRef}
              role="button"
              tabIndex={0}
              onClick={() => openNewsAndCatalystsDrawer('ALL')}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  openNewsAndCatalystsDrawer('ALL');
                }
              }}
              title="Hover to pause · Click any headline or catalyst to open Market News & Catalysts"
              className="live-bulletin-marquee-viewport flex-1 min-w-[100px] h-7 flex items-center flex-nowrap whitespace-nowrap overflow-hidden cursor-pointer group"
            >
              <div
                ref={marqueeTrackRef}
                className="live-bulletin-marquee-track flex items-center flex-nowrap whitespace-nowrap text-[11.5px] hover:[animation-play-state:paused]"
              >
                {[0, 1].map((loopIdx) => (
                  <div
                    key={loopIdx}
                    ref={loopIdx === 0 ? marqueePrimaryLoopRef : undefined}
                    aria-hidden={loopIdx === 1 ? 'true' : undefined}
                    className="inline-flex items-center gap-0 shrink-0"
                  >
                    {marqueeItems.map((item) => {
                      const tagColor = getMarqueeTagColor(item);
                      const isProminent = item.isImminent || item.impact === 'HIGH';
                      const headlineDisplay =
                        item.etaLabel && item.headline.includes(` · ${item.etaLabel}`)
                          ? item.headline.replace(` · ${item.etaLabel}`, '')
                          : item.headline;
                      return (
                        <span
                          key={`marquee-${loopIdx}-${item.id}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            openNewsAndCatalystsDrawer(item.kind === 'CATALYST' ? 'CATALYSTS' : 'ALL');
                          }}
                          className="inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 pr-4 pl-1 group/item"
                        >
                          {renderPulseIcon(item.iconKind, 'w-3 h-3 shrink-0 opacity-90')}
                          <span
                            className={`font-mono text-[10px] font-bold tracking-[0.05em] uppercase leading-none ${tagColor}`}
                          >
                            {item.tag}
                          </span>
                          <span
                            className={`leading-none transition-colors group-hover/item:text-[#F8FAFC] ${
                              isProminent
                                ? 'text-[#E2E8F0] font-medium'
                                : 'text-[#CBD5E1] font-normal'
                            }`}
                          >
                            {headlineDisplay}
                          </span>
                          {item.etaLabel && (
                            <span
                              className={`font-mono text-[10px] font-semibold tabular-nums leading-none ${
                                item.isImminent ? 'text-[#F87171]' : 'text-[#F59E0B]'
                              }`}
                            >
                              {item.etaLabel}
                            </span>
                          )}
                          <span
                            className="ml-3 w-px h-3 bg-[#1E2C42] shrink-0"
                            aria-hidden="true"
                          />
                        </span>
                      );
                    })}
                  </div>
                ))}
              </div>
            </div>

            {onToggleSound && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onToggleSound();
                }}
                aria-label={soundAlertsEnabled ? 'Mute flash alerts' : 'Enable flash audio alerts'}
                className="h-8 w-8 inline-flex items-center justify-center border-l border-[#1E2C42] text-[#94A3B8] hover:text-[#E2E8F0] hover:bg-[#141E30] transition-colors cursor-pointer shrink-0"
                title={soundAlertsEnabled ? 'Mute flash alerts' : 'Enable flash audio alerts'}
              >
                {soundAlertsEnabled ? (
                  <Volume2 className="w-3.5 h-3.5 text-[#10B981]" />
                ) : (
                  <VolumeX className="w-3.5 h-3.5 text-[#64748B]" />
                )}
              </button>
            )}
          </div>
        </div>

        {/* Full Market News & Catalysts Drawer */}
        <PortalPopover
          isOpen={isDrawerOpen}
          onClose={() => setIsDrawerOpen(false)}
          triggerRef={marqueeTriggerRef}
          align="right"
          role="dialog"
          ariaLabel="Market News and Catalysts"
          className="w-[38rem] max-w-[calc(100vw-16px)] rounded-md bg-[#141E30] border border-[#23324B] p-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 mb-2.5 border-b border-[#23324B]">
            <div className="flex items-center gap-1.5 text-[11px] font-extrabold uppercase tracking-wider text-[#E2E8F0]">
              <span className="w-1.5 h-1.5 rounded-full bg-[#10B981]" />
              <span>Market News &amp; Catalysts</span>
            </div>

            <div className="flex flex-wrap items-center gap-1">
              <button
                type="button"
                onClick={() => setDrawerFilter('ALL')}
                className={`px-2 py-1 rounded text-[10px] font-semibold cursor-pointer border transition-colors ${
                  drawerFilter === 'ALL'
                    ? 'bg-[#38BDF8]/12 text-[#38BDF8] border-[#38BDF8]/45'
                    : 'bg-[#060B14] text-[#94A3B8] border-[#23324B] hover:text-[#E2E8F0]'
                }`}
              >
                All ({allNewsItems.length + allCatalystItems.length})
              </button>
              <button
                type="button"
                onClick={() => setDrawerFilter('NEWS')}
                className={`inline-flex items-center gap-1 px-2 py-1 rounded text-[10px] font-semibold cursor-pointer border transition-colors ${
                  drawerFilter === 'NEWS'
                    ? 'bg-[#10B981]/12 text-[#10B981] border-[#10B981]/45'
                    : 'bg-[#060B14] text-[#94A3B8] border-[#23324B] hover:text-[#E2E8F0]'
                }`}
              >
                <Newspaper className="w-2.5 h-2.5" />
                <span>Breaking News ({allNewsItems.length})</span>
              </button>
              <button
                type="button"
                onClick={() => setDrawerFilter('CATALYSTS')}
                className={`inline-flex items-center gap-1 px-2 py-1 rounded text-[10px] font-semibold cursor-pointer border transition-colors ${
                  drawerFilter === 'CATALYSTS'
                    ? 'bg-[#F59E0B]/12 text-[#F59E0B] border-[#F59E0B]/45'
                    : 'bg-[#060B14] text-[#94A3B8] border-[#23324B] hover:text-[#E2E8F0]'
                }`}
              >
                <CalendarClock className="w-2.5 h-2.5" />
                <span>Catalysts ({allCatalystItems.length})</span>
              </button>

              {onOpenNewsRadar && (
                <button
                  type="button"
                  onClick={() => {
                    setIsDrawerOpen(false);
                    onOpenNewsRadar();
                  }}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded bg-[#1B283E] hover:bg-[#23324B] border border-[#38BDF8]/40 text-[10px] font-semibold text-[#38BDF8] cursor-pointer transition-colors"
                  title="Open Full News Sentiment Radar"
                >
                  <BarChart3 className="w-2.5 h-2.5" />
                  <span>Radar</span>
                </button>
              )}

              <button
                type="button"
                onClick={() => setIsDrawerOpen(false)}
                className="ml-0.5 p-1 rounded text-[#94A3B8] hover:text-[#E2E8F0] hover:bg-[#1B283E] cursor-pointer transition-colors"
                aria-label="Close Market News and Catalysts drawer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          <div className="space-y-1.5 max-h-[22rem] overflow-y-auto pr-1">
            {drawerItems.length === 0 ? (
              <div className="py-8 text-center text-xs text-[#94A3B8]">
                No breaking headlines or upcoming catalysts available yet.
              </div>
            ) : (
              drawerItems.map((item) => (
                <div
                  key={`drawer-${item.id}`}
                  className={`w-full rounded-md bg-[#060B14] hover:bg-[#0B1322] border border-[#23324B] hover:border-[#334866] ${getDrawerAccentBorder(item)} p-2.5 flex items-start justify-between gap-2.5 transition-colors`}
                >
                  <button
                    type="button"
                    onClick={() => {
                      if (onOpenNewsRadar) {
                        setIsDrawerOpen(false);
                        onOpenNewsRadar();
                      }
                    }}
                    className="flex-1 min-w-0 text-left cursor-pointer"
                  >
                    <div className="flex items-center gap-1.5 flex-wrap mb-1">
                      {renderPulseIcon(item.iconKind, 'w-3 h-3 shrink-0')}
                      <span
                        className={`inline-flex items-center px-1.5 py-0.5 rounded border text-[9.5px] font-mono leading-none ${item.badgeBg} ${item.badgeColor}`}
                      >
                        {item.tag}
                      </span>
                      {item.impact === 'HIGH' && (
                        <span className="px-1.5 py-0.5 rounded text-[9px] font-mono font-bold bg-[#F87171]/12 text-[#F87171] border border-[#F87171]/35 leading-none">
                          HIGH IMPACT
                        </span>
                      )}
                      {item.etaLabel ? (
                        <span className="text-[10px] font-mono text-[#F59E0B] font-semibold tabular-nums">
                          {item.etaLabel}
                        </span>
                      ) : (
                        <span className="text-[10px] font-mono text-[#94A3B8] tabular-nums">
                          {formatRelativePublished(item.timestamp, nowClockMs)}
                        </span>
                      )}
                      {item.pairs && item.pairs.length > 0 && (
                        <span className="text-[9.5px] font-mono text-[#94A3B8]">
                          {item.pairs.slice(0, 3).join(' · ')}
                        </span>
                      )}
                    </div>
                    <p className="text-[11.5px] text-[#E2E8F0] leading-snug font-medium">
                      {item.fullText}
                    </p>
                    {item.summary && (
                      <p className="text-[10.5px] text-[#94A3B8] leading-snug mt-0.5">
                        {item.summary}
                      </p>
                    )}
                  </button>

                  {item.link && (
                    <a
                      href={item.link}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={(e) => e.stopPropagation()}
                      className="p-1.5 rounded-md bg-[#141E30] border border-[#23324B] hover:bg-[#1B283E] text-[#94A3B8] hover:text-[#38BDF8] transition-colors shrink-0"
                      title={`Read full article on ${item.source || 'source'}`}
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                    </a>
                  )}
                </div>
              ))
            )}
          </div>
        </PortalPopover>
      </div>
    );
  }
);
